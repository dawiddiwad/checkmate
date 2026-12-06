import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import type { Browser } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { directory, endProcessesIn, plan, revised, store, target } from '../support.ts'
import { fakeClaude } from '../claude.ts'
import { all, type Store } from '../../plugin/src/store.ts'
import { requestOf } from '../../plugin/src/requests.ts'
import { startUi } from '../../plugin/src/ui/server.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

const postForm = `fetch(process.argv[1], {
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' },
	body: process.argv[2],
	redirect: 'manual',
}).then(async (reply) => process.stdout.write(JSON.stringify({ status: reply.status, text: await reply.text() })))`

const viaParent = `const { spawnSync } = require('node:child_process')
const env = { ...process.env }
delete env.CHECKMATE_OWNER
const child = spawnSync(process.execPath, ['-e', process.argv[1], ...process.argv.slice(2)], { env, encoding: 'utf8' })
process.stdout.write(child.stdout)`

// A post from a process with the owner mark of a claim, or from an unmarked child of such a process.
function postFromClaim(nested: boolean, url: string, form: string) {
	const env = { ...process.env, CHECKMATE_OWNER: 'f'.repeat(32) }
	const args = nested ? ['-e', viaParent, postForm, url, form] : ['-e', postForm, url, form]
	const child = spawn(process.execPath, args, { env, timeout: 20000 })
	let output = ''
	let error = ''
	child.stdout.on('data', (part) => (output += part))
	child.stderr.on('data', (part) => (error += part))
	return new Promise<{ status: number; text: string }>((resolve, reject) =>
		child.on('close', () => (output ? resolve(JSON.parse(output)) : reject(Error(error || 'No reply.'))))
	)
}

async function until(check: () => boolean, what: string, milliseconds = 20000) {
	const deadline = Date.now() + milliseconds
	while (Date.now() < deadline) {
		if (check()) return
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	throw Error(`${what} did not happen in time`)
}

function proposalEvents(opened: Store) {
	return all<{ step: string; status: string; id: string }>(
		opened,
		"SELECT step, status, detail ->> '$.id' AS id FROM request_events WHERE step GLOB 'proposal*' ORDER BY rowid"
	).map((row) => ({ ...row }))
}

function operations(opened: Store, command: string) {
	return all<{ actor: string; status: string; work_id: string | null }>(
		opened,
		'SELECT actor, status, work_id FROM operations WHERE command = ? ORDER BY rowid',
		command
	).map((row) => ({ ...row }))
}

// A rationale and an input with characters that change the direction of text.
const bidiRationale = 'Explore \u202Efirst.'
const servicesInput = '{"qa":{"consumer":"human"}}\n\u2066Saved by the assistant.'

// A plan at revision 2 that waits for approval, and a chat turn whose assistant proposes its approval, a mode
// change, and new services from its input. The review UI runs in this process, with the variables of a claim
// that has ended.
async function proposed(t: TestContext) {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	revised(opened)
	const host = fakeClaude(t, {
		request: {
			run: [
				['plan', 'approve', 'checkout@2', '--rationale', 'The person reviewed revision 2.'],
				['plan', 'mode', 'checkout', 'exploratory', '--rationale', bidiRationale],
				{ argv: ['services', 'save'], stdin: servicesInput },
			],
			result: 'I proposed the approval of checkout@2 and a change to exploratory mode.',
		},
	})
	const env: Record<string, string | undefined> = { ...process.env, ...host.env, CHECKMATE_HARNESS: 'claude' }
	const ui = await startUi({
		workspace,
		env: { ...env, CHECKMATE_OWNER: 'd'.repeat(32), CHECKMATE_WORK: 'ended-claim', CHECKMATE_REQUEST: 'R9' },
	})
	t.after(() => ui.close())
	const at = (path: string) => new URL(path, ui.url).href
	const headers = { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' }
	const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(await (await fetch(at('/chats'), { headers })).text())![1]
	const post = (path: string, fields: Record<string, string> = {}) =>
		fetch(at(path), { method: 'POST', redirect: 'manual', headers, body: new URLSearchParams({ csrf, ...fields }) })
	const asked = await post('/chats', { text: 'Approve the plan and switch it to exploratory mode.' })
	assert.equal(asked.status, 303, await asked.text())
	const chat = asked.headers.get('location')!
	await until(() => requestOf(opened, 'R1')?.state === 'answered', 'The answer of the turn')
	return { workspace, opened, ui, at, csrf, post, chat }
}

test('A7: a proposal is decided once — two confirms run one child, a dismissed proposal cannot be confirmed, the confirmed command runs as the person, a process of a claim cannot send a form, and an unchecked process cannot decide', async ({
	t,
}) => {
	const { opened, at, csrf, post, chat } = await proposed(t)
	const turn = requestOf(opened, 'R1')!
	assert.deepEqual(
		turn.proposals.map((item) => [item.id, item.argv.join(' '), item.stdin]),
		[
			['P1', 'plan approve checkout@2 --rationale The person reviewed revision 2.', null],
			['P2', `plan mode checkout exploratory --rationale ${bidiRationale}`, null],
			['P3', 'services save', servicesInput],
		]
	)
	assert.deepEqual(operations(opened, 'plan approve'), [])

	// A process of a claim, or a child of one, cannot send a form of the review UI. Nothing is written.
	assert.equal(spawnSync('lsof', ['-v']).error, undefined, 'This test needs lsof.')
	const requests = () => all(opened, 'SELECT request_id FROM requests').length
	const writes = () => all(opened, "SELECT id FROM operations WHERE status = 'completed'").length
	const before = { events: proposalEvents(opened), requests: requests(), writes: writes() }
	const refusals: Array<[string, Record<string, string>]> = [
		['/requests/R1/proposals/P1/confirm', {}],
		['/requests/R1/proposals/P2/dismiss', {}],
		['/requests/R1/stop', { reason: 'Enough.' }],
		[`${chat}/turns`, { text: 'Approve it now.' }],
		['/chats', { text: 'Approve it now.' }],
		['/plans/checkout@2', { verdict: 'approve', rationale: 'Reviewed.' }],
		['/settings/services', { 'qa.consumer': 'human' }],
	]
	for (const [path, fields] of refusals)
		for (const nested of [false, true]) {
			const refused = await postFromClaim(nested, at(path), new URLSearchParams({ csrf, ...fields }).toString())
			assert.equal(refused.status, 422, `${path} ${refused.text}`)
			assert.match(
				refused.text,
				/A process of a claim cannot send a form of the review UI\. Nothing is recorded\./
			)
		}
	assert.deepEqual({ events: proposalEvents(opened), requests: requests(), writes: writes() }, before)

	// When Checkmate cannot check the process that sent the form, it does not decide a proposal.
	const path = process.env.PATH
	process.env.PATH = ''
	try {
		for (const decision of ['confirm', 'dismiss']) {
			const unchecked = await post(`/requests/R1/proposals/P1/${decision}`, { return: chat })
			assert.equal(unchecked.status, 422)
			assert.match(
				await unchecked.text(),
				/Checkmate could not check the process that sent this form, so it does not decide the proposal\./
			)
		}
	} finally {
		process.env.PATH = path
	}
	assert.deepEqual(proposalEvents(opened), before.events)

	// The proposals of a turn are confirmed in order.
	const early = await post('/requests/R1/proposals/P2/confirm', { return: chat })
	assert.equal(early.status, 422)
	assert.match(await early.text(), /Decide P1 first\. Nothing is run\./)
	assert.deepEqual(proposalEvents(opened), before.events)

	// Two confirms at once: one decides, the other is refused, and one child runs.
	const [first, second] = await Promise.all([
		post('/requests/R1/proposals/P1/confirm', { return: chat }),
		post('/requests/R1/proposals/P1/confirm', { return: chat }),
	])
	const replies = [
		{ status: first.status, text: await first.text() },
		{ status: second.status, text: await second.text() },
	].sort((a, b) => a.status - b.status)
	assert.deepEqual(
		replies.map((reply) => reply.status),
		[303, 422]
	)
	assert.match(replies[1].text, /Proposal P1 is confirmed by oracle\. Nothing is run\./)
	await until(
		() => proposalEvents(opened).some((event) => event.step === 'proposal-result' && event.id === 'P1'),
		'The result of P1'
	)
	assert.deepEqual(
		proposalEvents(opened)
			.filter((event) => event.id === 'P1')
			.map((event) => [event.step, event.status]),
		[
			['proposal', 'open'],
			['proposal-decided', 'confirmed'],
			['proposal-result', 'completed'],
		]
	)
	// The person ran the command, not the assistant: the write has the person and no work.
	assert.deepEqual(operations(opened, 'plan approve'), [{ actor: 'oracle', status: 'completed', work_id: null }])

	// A dismissed proposal is not run, and a later confirm is refused.
	assert.equal((await post('/requests/R1/proposals/P2/dismiss', { return: chat })).status, 303)
	const late = await post('/requests/R1/proposals/P2/confirm', { return: chat })
	assert.equal(late.status, 422)
	assert.match(await late.text(), /Proposal P2 is dismissed by oracle\. Nothing is run\./)
	assert.deepEqual(operations(opened, 'plan mode'), [])
	assert.deepEqual(
		requestOf(opened, 'R1')!.proposals.map((item) => [
			item.id,
			item.decision?.decision,
			item.result?.status ?? null,
		]),
		[
			['P1', 'confirmed', 'completed'],
			['P2', 'dismissed', null],
			['P3', undefined, null],
		]
	)
})

test('A7: the chat shows each proposal under Proposed, you decide, with Confirm and Dismiss until a person decides it', async ({
	t,
}) => {
	const { ui, chat, opened, post } = await proposed(t)
	// A proposal is dismissed while an earlier one waits: only a confirm keeps the order.
	assert.equal((await post('/requests/R1/proposals/P2/dismiss', { return: chat })).status, 303)
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(10000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url: ui.url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	await page.goto(new URL(chat, ui.url).href)
	const block = page.locator('[data-chat-proposals]')
	assert.match(await block.innerText(), /Proposed, you decide/)
	assert.equal(await block.getByRole('button', { name: 'Confirm' }).count(), 2)
	assert.equal(await block.getByRole('button', { name: 'Dismiss' }).count(), 2)
	// The input of a proposal shows in full, and no character changes the direction of the text.
	assert.equal(await page.locator('[data-proposal-stdin]').innerText(), servicesInput.replace('\u2066', '\uFFFD'))
	const content = await page.content()
	assert.doesNotMatch(content, /[\u202E\u2066]/)
	assert.match(content, /Explore \uFFFDfirst\./)
	await block.getByRole('button', { name: 'Confirm' }).first().click()
	await until(() => requestOf(opened, 'R1')!.proposals[0].result !== null, 'The result of the confirmed proposal')
	await page.reload()
	await page.locator('[data-proposal-result]').first().waitFor()
	assert.match(
		await page.locator('[data-proposal-result]').first().innerText(),
		/Confirmed by oracle .*\. The command completed\./
	)
	assert.equal(await block.getByRole('button', { name: 'Confirm' }).count(), 1)
	assert.deepEqual(errors, [])
})
