import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { Browser } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { actor, directory, endProcessesIn, plan, profile, revised, store, target } from '../support.ts'
import { fakeClaude } from '../claude.ts'
import { all, type Store } from '../../plugin/src/store.ts'
import { decideProposal, requestOf } from '../../plugin/src/requests.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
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

const servicesInput = '{"qa":{"consumer":"human"}}\n'
const approve = ['plan', 'approve', 'checkout@2', '--rationale', 'The person reviewed revision 2.']
const mode = ['plan', 'mode', 'checkout', 'exploratory', '--rationale', 'Explore first.']
type Run = Array<string[] | { argv: string[]; stdin?: string }>

// A plan at revision 2 that waits for approval, and a chat turn whose assistant proposes its approval, a mode
// change, and new services from its input, and tries a mode change with a character that changes the direction
// of text. The review UI runs in this process. The environment that it gives to its children has the variables
// of a claim that has ended, and the confirmed command runs without them.
async function proposed(
	t: TestContext,
	run: Run = [
		approve,
		mode,
		{ argv: ['services', 'save'], stdin: servicesInput },
		['plan', 'mode', 'checkout', 'plan', '--rationale', 'Plan ‮first.'],
	]
) {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	revised(opened)
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'external', name: 'ci' } })
	const host = fakeClaude(t, { request: { run, result: 'I proposed the steps.' } })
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
	return { workspace, opened, ui, at, csrf, post, chat, host }
}

test('A7: a proposal is decided once and in order — two confirms run one child, a later proposal waits for the earlier one, a dismissed proposal cannot be confirmed, the confirmed command runs as the person, a process of a claim cannot send a form, and a proposal with a hidden character is refused', async ({
	t,
}) => {
	const { opened, at, csrf, post, chat, host } = await proposed(t)
	const turn = requestOf(opened, 'R1')!
	assert.deepEqual(
		turn.proposals.map((item) => [item.id, item.argv, item.stdin]),
		[
			['P1', approve, null],
			['P2', mode, null],
			['P3', ['services', 'save'], servicesInput],
		]
	)
	const said = host.answers().filter((line) => line.startsWith('said '))
	assert.match(
		JSON.parse(said[3].slice('said '.length)),
		/The proposal has a control character or a character that changes the direction of text\./
	)
	assert.deepEqual(operations(opened, 'plan approve'), [])

	// A process of a claim, or a child of one, cannot send a form of the review UI. Nothing is written.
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
				/Only a person sends a form of the review UI\. Process \d+ has CHECKMATE_OWNER in its environment/
			)
		}
	assert.deepEqual({ events: proposalEvents(opened), requests: requests(), writes: writes() }, before)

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
			['proposal-run', 'ran'],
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

test('A7: a form from a sender that Checkmate cannot check is refused, whatever the form, and nothing is written', async ({
	t,
}) => {
	const { workspace, opened, chat } = await proposed(t)
	const workId = all<{ work_id: string }>(opened, "SELECT work_id FROM work WHERE type != 'assistant.turn'")[0]
		.work_id
	const writes = () => all(opened, "SELECT id FROM operations WHERE status = 'completed'").length
	const before = { events: proposalEvents(opened), writes: writes() }
	const forms: Array<[string, Record<string, string>]> = [
		['/settings/services', { 'qa.consumer': 'human' }],
		['/plans/checkout@2', { verdict: 'approve', rationale: 'Reviewed.' }],
		[`/work/${workId}/stop`, { reason: 'Not needed.' }],
		[`/work/${workId}/take`, {}],
		['/requests/R1/proposals/P1/confirm', { return: chat }],
	]
	// A second review UI of the workspace, started with an lsof that does not exist. The CSRF token is valid.
	// Only the check of the sender fails.
	const ui = await startUi({ workspace, env: { ...process.env, CHECKMATE_LSOF: '/missing/lsof' } })
	t.after(() => ui.close())
	const headers = { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' }
	const page = await (await fetch(new URL('/chats', ui.url), { headers })).text()
	const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(page)![1]
	const refused: Array<{ status: number; text: string }> = []
	for (const [form, fields] of forms) {
		const reply = await fetch(new URL(form, ui.url), {
			method: 'POST',
			redirect: 'manual',
			headers,
			body: new URLSearchParams({ csrf, ...fields }),
		})
		refused.push({ status: reply.status, text: await reply.text() })
	}
	for (const [index, reply] of refused.entries()) {
		assert.equal(reply.status, 422, `${forms[index][0]} ${reply.text}`)
		assert.match(reply.text, /Checkmate could not check the process that sent this form: lsof did not run/)
		assert.match(reply.text, /Install lsof, then send the form again\. Nothing is recorded\./)
	}
	assert.deepEqual({ events: proposalEvents(opened), writes: writes() }, before)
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
	assert.match(await block.innerText(), /Proposed, you decide/i)
	assert.equal(await block.getByRole('button', { name: 'Confirm' }).count(), 2)
	assert.equal(await block.getByRole('button', { name: 'Dismiss' }).count(), 2)
	// The input of a proposal shows as it is stored, and the command runs that input.
	assert.equal(await page.locator('[data-proposal-stdin]').textContent(), servicesInput)
	// The browser of the person sends the form: Checkmate finds it and its parents, and none is an agent.
	await block.getByRole('button', { name: 'Confirm' }).first().click()
	await until(() => requestOf(opened, 'R1')!.proposals[0].result !== null, 'The result of the confirmed proposal')
	await page.reload()
	await page.locator('[data-proposal-result]').first().waitFor()
	assert.match(
		await page.locator('[data-proposal-result]').first().innerText(),
		/Confirmed by oracle .*\. The command completed\./i
	)
	assert.equal(await block.getByRole('button', { name: 'Confirm' }).count(), 1)
	assert.deepEqual(errors, [])
})

test('A7: a confirmed proposal that requests work keeps its work ID, and the chat links to the work', async ({ t }) => {
	const setup = ['qa', 'setup', profile().targetId]
	const { opened, post, chat, at } = await proposed(t, [setup])
	assert.equal((await post('/requests/R1/proposals/P1/confirm', { return: chat })).status, 303)
	await until(() => requestOf(opened, 'R1')!.proposals[0].result !== null, 'The result of P1')
	const { result } = requestOf(opened, 'R1')!.proposals[0]
	const work = all<{ work_id: string }>(opened, "SELECT work_id FROM work WHERE type = 'qa.setup'")
	assert.equal(work.length, 1, JSON.stringify(result))
	assert.equal(result!.workId, work[0].work_id)
	const page = await (await fetch(at(chat), { headers: { cookie: 'checkmate_actor=oracle' } })).text()
	assert.ok(page.includes(`href="/work/${work[0].work_id}"`), 'The chat has no link to the work.')
})

test('A7: a confirmed proposal with no child and no use is started by the review UI, and runs once', async ({ t }) => {
	const { opened } = await proposed(t)
	// The confirm is stored, and the review UI that wrote it stopped before it started the child.
	decideProposal(opened, 'oracle', 'R1', 'P1', 'confirmed', () => undefined)
	await until(() => requestOf(opened, 'R1')!.proposals[0].result !== null, 'The result of the recovered P1', 10000)
	const [first] = requestOf(opened, 'R1')!.proposals
	assert.equal(first.result!.status, 'completed', JSON.stringify(first.result))
	assert.ok(first.ran, 'P1 has no proposal-run event.')
	assert.deepEqual(operations(opened, 'plan approve'), [{ actor: 'oracle', status: 'completed', work_id: null }])
})
