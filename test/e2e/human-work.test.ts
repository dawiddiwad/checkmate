import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { actor, directory, endProcessesIn, store } from '../support.ts'
import { all, closeStore, openStore, type Store } from '../../plugin/src/store.ts'
import { defaultServices, humanClaimSeconds, saveServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'
import {
	claimBuiltinWork,
	claimWork,
	dispatchWork,
	failWork,
	finishWork,
	guardWorkWrites,
	releaseWork,
	reportWork,
	requestWork,
	settleWork,
	takeWork,
	workDetail,
	type WorkTypes,
} from '../../plugin/src/work.ts'
import { startUi } from '../../plugin/src/ui/server.ts'
import { claimTokenPath, forgetClaimToken } from '../../plugin/src/ui/work-claims.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

const sample = { input: (value: unknown) => value, check: () => [] }
const types: WorkTypes = {
	'factory.build': {
		input: (value) => value,
		check: (_store, _work, reply) =>
			(reply as { build?: string } | null)?.build ? [] : ['The reply needs the build ID.'],
	},
	'qa.explore': {
		input: (value) => value,
		check: (_store, _work, reply) =>
			(reply as { reason?: string } | null)?.reason ? [] : ['Record a journal entry, or give a reason for none.'],
	},
	'qa.sample': sample,
	'oracle.answer': sample,
	'assistant.sample': sample,
}

function services(change: Partial<Services>): Services {
	return { ...defaultServices, ...change }
}

function request(opened: Store, type = 'factory.build', subject = 'SHOP-12') {
	const reply = requestWork(opened, actor, { type, subject, input: { ticket: subject } }, types)
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return reply.subject
}

function steps(opened: Store, workId: string) {
	return all<{ step: string; who: string | null; detail: string }>(
		opened,
		'SELECT step, who, detail FROM work_events WHERE work_id = ? ORDER BY rowid',
		workId
	).map((row) => ({ step: row.step, who: row.who, detail: JSON.parse(row.detail) as Record<string, unknown> }))
}

function stepNames(opened: Store, workId: string) {
	return steps(opened, workId).map((event) => event.step)
}

function refusalOf(action: () => unknown) {
	try {
		action()
	} catch (error) {
		return (error as Error).message
	}
	assert.fail('The action was not refused')
}

function take(opened: Store, workId: string, who = 'dana', over?: number) {
	const reply = takeWork(opened, who, { workId, over })
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return reply.data as { token: string; claim: number; expiresAt: string }
}

function claimSeconds(opened: Store, workId: string) {
	return steps(opened, workId).findLast((event) => event.step === 'claimed')!.detail.claimSeconds
}

async function ui(t: TestContext, workspace: string) {
	const started = await startUi({ workspace, workTypes: types })
	t.after(() => started.close())
	return started.url
}

function cookieOf(who: string) {
	return { cookie: `checkmate_actor=${encodeURIComponent(who)}` }
}

async function getPage(url: string, path: string, who = 'dana') {
	const response = await fetch(new URL(path, url), { headers: cookieOf(who) })
	return { status: response.status, text: await response.text() }
}

async function postForm(url: string, path: string, fields: Record<string, string>, who = 'dana') {
	const page = await getPage(url, path.replace(/\/[a-z]+$/, ''), who)
	const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(page.text)![1]
	const response = await fetch(new URL(path, url), {
		method: 'POST',
		headers: { ...cookieOf(who), 'content-type': 'application/x-www-form-urlencoded' },
		body: new URLSearchParams({ csrf, ...fields }),
		redirect: 'manual',
	})
	return { status: response.status, location: response.headers.get('location'), text: await response.text() }
}

function prepared(t: TestContext) {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	return { workspace, opened }
}

async function browserPage(t: TestContext, url: string, who = 'dana') {
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: who, url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'work page errors'))
	return page
}

test('H1: two takes of one requested work give one claim, and the second take writes no event', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened)
	const other = openStore(workspace)
	t.after(() => closeStore(other))
	const first = takeWork(opened, 'dana', { workId })
	const second = refusalOf(() => takeWork(other, 'erin', { workId }))
	assert.equal(first.status, 'completed')
	assert.equal(second, `Work ${workId} is claimed by dana.`)
	const claimed = steps(opened, workId).filter((event) => event.step === 'claimed')
	assert.deepEqual(
		claimed.map((event) => [event.who, event.detail.kind, event.detail.consumer]),
		[['dana', 'human', 'dana']]
	)
})

test('H2: a take over names the claim it replaces, and the old token can write nothing after it', async ({ t }) => {
	const { opened } = prepared(t)
	const workId = request(opened)
	const bot = claimWork(opened, actor, { workId, consumer: 'bot', kind: 'external' }).data.token as string
	assert.match(
		refusalOf(() => takeWork(opened, 'dana', { workId })),
		/is claimed by bot/
	)
	assert.match(
		refusalOf(() => takeWork(opened, 'dana', { workId, over: 2 })),
		/is claimed by bot/
	)
	assert.deepEqual(stepNames(opened, workId), ['requested', 'claimed'])
	const mine = take(opened, workId, 'dana', 1)
	const events = steps(opened, workId)
	assert.deepEqual(
		events
			.slice(2)
			.map((event) => [event.step, event.detail.cause ?? event.detail.kind, event.detail.by ?? event.who]),
		[
			['requeued', 'taken_over', 'dana'],
			['claimed', 'human', 'dana'],
		]
	)
	assert.equal(mine.claim, 2)
	const dead = /The claim of .* is not live: another claim holds the work/
	assert.match(
		refusalOf(() => reportWork(opened, 'bot', { token: bot, seq: 1 })),
		dead
	)
	assert.match(
		refusalOf(() => finishWork(opened, 'bot', { token: bot, reply: { build: 'b' } }, types)),
		dead
	)
	assert.match(
		refusalOf(() => failWork(opened, 'bot', { token: bot, cause: 'refused', reasons: ['No.'] })),
		dead
	)
	assert.match(
		refusalOf(() => releaseWork(opened, 'bot', { token: bot })),
		dead
	)
	assert.match(
		refusalOf(() => guardWorkWrites(opened, bot)),
		dead
	)
	assert.equal(steps(opened, workId).length, 4)

	const expiring = request(opened, 'factory.build', 'SHOP-13')
	claimWork(opened, actor, { workId: expiring, consumer: 'bot', kind: 'external', claimSeconds: 1 })
	await new Promise((resolve) => setTimeout(resolve, 1100))
	take(opened, expiring, 'dana', 1)
	assert.deepEqual(
		steps(opened, expiring).map((event) => [event.step, event.detail.cause ?? event.who]),
		[
			['requested', actor],
			['claimed', 'bot'],
			['requeued', 'claim_expired'],
			['claimed', 'dana'],
		]
	)
})

test('H3: a give back returns the work, a repeat is not recorded, and the token is dead after it', async ({ t }) => {
	const { opened } = prepared(t)
	const workId = request(opened)
	const { token } = take(opened, workId)
	const released = releaseWork(opened, 'dana', { token, reason: 'Back after lunch.' })
	assert.deepEqual(released.data, { workId, state: 'requested', recorded: true })
	assert.equal(workDetail(opened, workId).state, 'requested')
	const last = steps(opened, workId).at(-1)!
	assert.deepEqual(
		[last.step, last.detail.cause, last.detail.by, last.detail.reason],
		['requeued', 'released', 'dana', 'Back after lunch.']
	)
	assert.equal(releaseWork(opened, 'dana', { token }).data.recorded, false)
	assert.equal(steps(opened, workId).length, 3)
	assert.match(
		refusalOf(() => reportWork(opened, 'dana', { token, seq: 1 })),
		/is not live: requested/
	)
	const operation = all<{ arguments: string }>(
		opened,
		"SELECT arguments FROM operations WHERE command = 'work release'"
	)
	assert.ok(operation.every((row) => !row.arguments.includes(token)))
	assert.equal(claimWork(opened, actor, { workId, consumer: 'bot', kind: 'external' }).status, 'completed')
})

test('H6: a person keeps a claim 8 hours, or the claim time of a human route', async ({ t }) => {
	const { opened } = prepared(t)
	const factory = request(opened)
	take(opened, factory)
	assert.equal(claimSeconds(opened, factory), humanClaimSeconds)
	saveServices(
		opened,
		actor,
		services({ factory: { consumer: 'human', claimSeconds: 3600 }, qa: { consumer: 'human' } })
	)
	const routed = request(opened, 'factory.build', 'SHOP-13')
	take(opened, routed)
	assert.equal(claimSeconds(opened, routed), 3600)
	const explicit = request(opened, 'factory.build', 'SHOP-14')
	claimWork(opened, actor, { workId: explicit, consumer: 'dana', kind: 'human', claimSeconds: 60 })
	assert.equal(claimSeconds(opened, explicit), 60)
	const built = request(opened, 'qa.sample')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin', claimSeconds: 300 } }))
	claimWork(opened, actor, { workId: built, consumer: 'dana', kind: 'human' })
	assert.equal(claimSeconds(opened, built), humanClaimSeconds)
})

test('H7: a take refuses oracle work and work that core owns, and writes no claim', async ({ t }) => {
	const { opened } = prepared(t)
	const oracle = request(opened, 'oracle.answer')
	const assistant = request(opened, 'assistant.sample', 'chat-1')
	assert.match(
		refusalOf(() => takeWork(opened, 'dana', { workId: oracle })),
		/is a decision/
	)
	assert.match(
		refusalOf(() => takeWork(opened, 'dana', { workId: assistant })),
		/Core owns the assistant/
	)
	assert.deepEqual(stepNames(opened, oracle), ['requested'])
	assert.deepEqual(stepNames(opened, assistant), ['requested'])
})

test('Activity lists open work with its mark and holder, and sends decisions to Needs you', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const waiting = request(opened)
	const held = request(opened, 'factory.build', 'SHOP-13')
	claimWork(opened, actor, { workId: held, consumer: 'bot', kind: 'external' })
	const oracle = request(opened, 'oracle.answer')
	const url = await ui(t, workspace)
	const page = await browserPage(t, url)
	await page.goto(new URL('/activity', url).href)
	const rows = page.getByRole('table', { name: 'Open work' }).locator('tbody tr')
	await rows.first().waitFor()
	assert.equal(await rows.count(), 2)
	const first = rows.nth(0)
	assert.match(
		await first.innerText(),
		new RegExp(`Waits for a person[\\s\\S]*${waiting}[\\s\\S]*factory\\.build · SHOP-12`)
	)
	assert.match(await first.innerText(), /route: human/)
	assert.match(await rows.nth(1).innerText(), /Taken[\s\S]*bot · requested .* · last report .* ago · expires in/)
	assert.equal(await page.locator(`[data-key="work:${oracle}"]`).count(), 0)
	assert.match(await page.locator('main').innerText(), /1 decision waits in Needs you\./)
	assert.match(await page.locator('.sc-metric', { hasText: 'open work' }).innerText(), /2\s*open work/)
	await page.keyboard.press('ArrowDown')
	await page.keyboard.press('Enter')
	await page.waitForURL(new URL(`/work/${held}`, url).href)
})

test('Take a work in the UI, report on it, and finish it after a refused finish', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened, 'qa.explore')
	const url = await ui(t, workspace)
	const page = await browserPage(t, url)
	await page.goto(new URL(`/work/${workId}`, url).href)
	assert.match(await page.locator('main').innerText(), /This work waits for a person\./)
	await page.keyboard.press('1')
	await page.getByRole('heading', { name: 'Report progress' }).waitFor()
	const file = claimTokenPath(workspace, workId)
	assert.equal(statSync(file).mode & 0o777, 0o600)
	assert.match(await page.locator('main').innerText(), /The completion check still needs:\s*Record a journal entry/)
	assert.match(
		await page.locator('main').innerText(),
		new RegExp(`CHECKMATE_WORK="\\$\\(cat \\.checkmate/claims/${workId}\\)"`)
	)
	const before = workDetail(opened, workId).claim!.expiresAt
	await new Promise((resolve) => setTimeout(resolve, 20))
	await page.getByLabel('What you are doing').fill('Testing the checkout form')
	await page.getByRole('button', { name: '1: Report' }).click()
	await page.getByRole('cell', { name: 'Testing the checkout form' }).waitFor()
	assert.ok(workDetail(opened, workId).claim!.expiresAt > before)

	await page.getByRole('button', { name: '2: Finish work' }).click()
	await page.getByRole('button', { name: 'Finish work' }).last().click()
	await page.getByText('The completion check refused the finish.').waitFor()
	assert.equal(workDetail(opened, workId).state, 'claimed')
	assert.ok(existsSync(file))
	await page.getByLabel('Reason for no journal entry').fill('The build did not start.')
	await page.getByRole('button', { name: '2: Finish work' }).click()
	await page.getByRole('button', { name: 'Finish work' }).last().click()
	await page.getByRole('heading', { name: 'Outcome' }).waitFor()
	assert.equal(workDetail(opened, workId).state, 'result')
	assert.deepEqual(steps(opened, workId).at(-1)!.detail.reply, { reason: 'The build did not start.' })
	assert.equal(existsSync(file), false)
	assert.match(await page.locator('main').innerText(), /Finished by dana/)
})

test('Fail, give back, and stop a work from its page', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const failing = request(opened)
	const released = request(opened, 'factory.build', 'SHOP-13')
	const stopped = request(opened, 'factory.build', 'SHOP-14')
	const url = await ui(t, workspace)
	for (const workId of [failing, released])
		assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)

	const fields = { cause: 'tool_unavailable', reasons: 'The build server is down.\nNo shell on the host.' }
	const asked = await postForm(url, `/work/${failing}/fail`, { ...fields, claim: '1', verdict: 'fail' })
	assert.equal(asked.status, 200)
	assert.match(asked.text, /Checkmate records that .* failed, with this cause and these reasons/)
	assert.equal(workDetail(opened, failing).state, 'claimed')
	const failed = await postForm(url, `/work/${failing}/fail`, { ...fields, claim: '1', confirmed: '1' })
	assert.equal(failed.status, 303)
	const last = steps(opened, failing).at(-1)!
	assert.deepEqual(
		[last.step, last.who, last.detail.cause, last.detail.reasons],
		['failed', 'dana', 'tool_unavailable', ['The build server is down.', 'No shell on the host.']]
	)
	assert.equal(existsSync(claimTokenPath(workspace, failing)), false)
	assert.match((await getPage(url, `/work/${failing}`)).text, /dana failed this work, [\s\S]*No tool available/)

	assert.equal(
		(await postForm(url, `/work/${released}/release`, { claim: '1', reason: 'Wrong person.' })).status,
		303
	)
	assert.equal(workDetail(opened, released).state, 'requested')
	assert.equal(existsSync(claimTokenPath(workspace, released)), false)
	assert.match((await getPage(url, `/work/${released}`)).text, /given back by dana: Wrong person\./)

	assert.equal((await postForm(url, `/work/${stopped}/stop`, { reason: '' })).status, 422)
	assert.equal((await postForm(url, `/work/${stopped}/stop`, { reason: 'Not needed now.' })).status, 303)
	const stop = steps(opened, stopped).at(-1)!
	assert.deepEqual([stop.step, stop.who, stop.detail.reason], ['cancelled', 'dana', 'Not needed now.'])
})

test('Take over a work that an external consumer holds, and its token is refused after it', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened)
	const bot = claimWork(opened, actor, { workId, consumer: 'bot', kind: 'external' }).data.token as string
	const url = await ui(t, workspace)
	const page = await browserPage(t, url)
	await page.goto(new URL(`/work/${workId}`, url).href)
	assert.match(await page.locator('main').innerText(), /bot has this work\. The claim ends/)
	assert.equal(await page.getByRole('button', { name: '2: Finish work' }).count(), 0)
	await page.getByRole('button', { name: '1: Take over' }).click()
	await page.getByText('Take this work over from bot? Their claim ends.').waitFor()
	await page.getByRole('button', { name: 'Take over' }).last().click()
	await page.getByRole('heading', { name: 'Report progress' }).waitFor()
	assert.match(
		refusalOf(() => reportWork(opened, 'bot', { token: bot, seq: 1 })),
		/is not live/
	)
	assert.equal(workDetail(opened, workId).claim!.consumer, 'dana')
})

test('H5: the UI uses a kept token only for the person that the claim names', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened)
	const url = await ui(t, workspace)
	assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)
	assert.ok(existsSync(claimTokenPath(workspace, workId)))
	const other = await getPage(url, `/work/${workId}`, 'erin')
	assert.match(other.text, /dana has this work/)
	assert.match(other.text, /1: Take over/)
	assert.doesNotMatch(other.text, /Finish work/)
	const before = steps(opened, workId).length
	const refused = await postForm(url, `/work/${workId}/finish`, { reply: '{"build":"b-2"}' }, 'erin')
	assert.equal(refused.status, 422)
	assert.match(refused.text, /You hold no claim of .* in this browser/)
	assert.equal(steps(opened, workId).length, before)

	chmodSync(claimTokenPath(workspace, workId), 0o644)
	const shared = await getPage(url, `/work/${workId}`)
	assert.match(shared.text, /1: Take over/)
	assert.doesNotMatch(shared.text, /Finish work/)
})

test('An oracle work links to Needs you and cannot be taken from its page', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened, 'oracle.answer')
	const url = await ui(t, workspace)
	const page = await getPage(url, `/work/${workId}`)
	assert.match(page.text, /This work is a decision\. Decide it in\s*<a href="\/">Needs you<\/a>/)
	assert.doesNotMatch(page.text, /Take this work/)
	assert.doesNotMatch(page.text, /Stop this work/)
	const refused = await postForm(url, `/work/${workId}/take`, {})
	assert.equal(refused.status, 422)
	assert.match(refused.text, /is a decision/)
	assert.deepEqual(stepNames(opened, workId), ['requested'])
	assert.equal((await getPage(url, '/work/01JUNKNOWN0000000000000000')).status, 404)
})

test('A work type with no form takes its reply as JSON and refuses text that is not JSON', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened)
	const url = await ui(t, workspace)
	assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)
	const mine = await getPage(url, `/work/${workId}`)
	assert.match(mine.text, /Checkmate has no form for factory\.build yet/)
	assert.match(mine.text, /Reply as JSON/)
	const before = steps(opened, workId).length
	const invalid = await postForm(url, `/work/${workId}/finish`, { claim: '1', reply: '{"build":' })
	assert.equal(invalid.status, 422)
	assert.match(invalid.text, /The reply is not valid JSON/)
	assert.match(invalid.text, /\{&quot;build&quot;:<\/textarea>/)
	assert.equal(steps(opened, workId).length, before)
	const empty = await postForm(url, `/work/${workId}/finish`, { claim: '1', reply: '' })
	assert.equal(empty.status, 422)
	assert.match(empty.text, /The reply needs the build ID\./)
	const done = await postForm(url, `/work/${workId}/finish`, { claim: '1', reply: '{"build":"b-2"}' })
	assert.equal(done.status, 303)
	assert.deepEqual(steps(opened, workId).at(-1)!.detail.reply, { build: 'b-2' })
})

test('A stale form of an earlier claim cannot report on, finish, fail, or give back the replacement claim', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened)
	const url = await ui(t, workspace)
	assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)
	assert.equal((await postForm(url, `/work/${workId}/release`, { claim: '1' })).status, 303)
	assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)
	const before = steps(opened, workId).length
	const posts: Array<[string, Record<string, string>]> = [
		['report', { seq: '1', text: 'Testing the checkout form' }],
		['finish', { reply: '{"build":"b-2"}' }],
		['fail', { cause: 'tool_unavailable', reasons: 'The build server is down.', confirmed: '1' }],
		['release', { reason: 'Wrong person.' }],
	]
	for (const [action, fields] of posts) {
		const stale = await postForm(url, `/work/${workId}/${action}`, { ...fields, claim: '1' })
		assert.equal(stale.status, 422, action)
		assert.match(stale.text, new RegExp(`This form is for claim 1 of ${workId}\\. Claim 2 holds the work now\\.`))
	}
	const unnamed = await postForm(url, `/work/${workId}/finish`, { reply: '{"build":"b-2"}' })
	assert.equal(unnamed.status, 422)
	assert.equal(steps(opened, workId).length, before)
	assert.deepEqual([workDetail(opened, workId).state, workDetail(opened, workId).claim!.attempt], ['claimed', 2])

	const reported = await postForm(url, `/work/${workId}/report`, { ...posts[0][1], claim: '2' })
	assert.equal(reported.status, 303)
	const finished = await postForm(url, `/work/${workId}/finish`, { ...posts[1][1], claim: '2' })
	assert.equal(finished.status, 303)
	assert.deepEqual(stepNames(opened, workId).slice(before), ['progress', 'result'])
})

test('Ctrl+Enter in the Finish form asks before it finishes, and a live report does not break the confirmation', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	const explore = request(opened, 'qa.explore')
	const sampled = request(opened, 'qa.sample', 'SHOP-13')
	const url = await ui(t, workspace)
	const page = await browserPage(t, url)
	const dialog = page.locator('dialog[open]')
	await page.goto(new URL(`/work/${explore}`, url).href)
	await page.keyboard.press('1')
	await page.getByRole('heading', { name: 'Report progress' }).waitFor()
	const reason = page.getByLabel('Reason for no journal entry')
	await reason.fill('The build did not start.')
	await reason.press('Control+Enter')
	await dialog.waitFor()
	assert.match(await dialog.innerText(), new RegExp(`Finish ${explore}\\?`))
	assert.equal(workDetail(opened, explore).state, 'claimed')
	const before = steps(opened, explore).length
	await page.keyboard.press('Escape')
	await page.getByText('Nothing is recorded.').waitFor()
	assert.equal(await dialog.count(), 0)
	assert.equal(workDetail(opened, explore).state, 'claimed')
	assert.equal(steps(opened, explore).length, before)
	await reason.press('Control+Enter')
	await page.getByRole('button', { name: 'Finish work' }).last().click()
	await page.getByRole('heading', { name: 'Outcome' }).waitFor()
	assert.equal(workDetail(opened, explore).state, 'result')

	await page.goto(new URL(`/work/${sampled}`, url).href)
	await page.keyboard.press('1')
	await page.getByRole('heading', { name: 'Report progress' }).waitFor()
	await page.getByLabel('Reply as JSON').press('Control+Enter')
	await dialog.waitFor()
	const token = readFileSync(claimTokenPath(workspace, sampled), 'utf8').trim()
	reportWork(opened, 'dana', { token, seq: 1, items: [{ kind: 'activity', text: 'Checked from a shell' }] })
	await page.getByRole('cell', { name: 'Checked from a shell' }).waitFor()
	await page.locator('[data-live-stale]', { hasText: `${sampled} changed. Review it before you send.` }).waitFor()
	assert.equal(await dialog.count(), 1)
	await page.getByRole('button', { name: 'Finish work' }).last().click()
	await page.getByRole('heading', { name: 'Outcome' }).waitFor()
	assert.equal(workDetail(opened, sampled).state, 'result')
})

test('After a take over, the runner of the earlier claim blocks Finish and a new runner until its process ends', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	const workId = request(opened, 'qa.sample')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	claimBuiltinWork(opened, workId, 0)
	const runner = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
	t.after(() => runner.kill())
	const runners = join(workspace, '.checkmate', 'tmp', 'runners')
	mkdirSync(runners, { recursive: true })
	writeFileSync(join(runners, `${workId}.0`), JSON.stringify({ pid: runner.pid }))
	const url = await ui(t, workspace)
	assert.equal((await postForm(url, `/work/${workId}/take`, { over: '1' })).status, 303)
	assert.equal(workDetail(opened, workId).earlierRunner, runner.pid)
	const page = await getPage(url, `/work/${workId}`)
	assert.match(
		page.text,
		new RegExp(`The runner of an earlier claim of ${workId} still runs \\(process ${runner.pid}\\)\\.`)
	)
	assert.doesNotMatch(page.text, /Finish work/)
	const before = steps(opened, workId).length
	const refused = await postForm(url, `/work/${workId}/finish`, { claim: '2', reply: '' })
	assert.equal(refused.status, 409)
	assert.match(refused.text, /Nothing is recorded\. Finish after it ends\./)
	assert.equal(steps(opened, workId).length, before)
	const reported = await postForm(url, `/work/${workId}/report`, { claim: '2', seq: '1', text: 'Waiting' })
	assert.equal(reported.status, 303)

	assert.equal((await postForm(url, `/work/${workId}/release`, { claim: '2' })).status, 303)
	assert.equal(workDetail(opened, workId).state, 'requested')
	assert.deepEqual(dispatchWork(opened, process.env).started, [])
	assert.equal(existsSync(join(runners, `${workId}.2`)), false)

	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	runner.kill()
	await once(runner, 'exit')
	assert.equal(workDetail(opened, workId).earlierRunner, null)
	assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)
	assert.match((await getPage(url, `/work/${workId}`)).text, /2: Finish work/)
})

function requestWithAttempts(opened: Store, attempts: number, subject: string) {
	const reply = requestWork(opened, actor, { type: 'factory.build', subject, input: {}, attempts }, types)
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return reply.subject
}

async function expire(opened: Store) {
	await new Promise((resolve) => setTimeout(resolve, 1100))
	settleWork(opened)
}

function causes(opened: Store, workId: string) {
	return steps(opened, workId).map((event) => `${event.step}:${event.detail.cause ?? ''}`)
}

test('A take over and a give back use no attempt, and an expired claim does', async ({ t }) => {
	const { opened } = prepared(t)
	saveServices(
		opened,
		actor,
		services({ factory: { consumer: 'human', claimSeconds: 1 }, qa: { consumer: 'human' } })
	)

	const given = requestWithAttempts(opened, 1, 'SHOP-12')
	releaseWork(opened, 'dana', { token: take(opened, given).token })
	const next = claimWork(opened, actor, { workId: given, consumer: 'bot', kind: 'external', claimSeconds: 60 })
	finishWork(opened, 'bot', { token: next.data.token as string, reply: { build: 'b-2' } }, types)
	const detail = workDetail(opened, given)
	assert.deepEqual([detail.state, detail.attempt, detail.spent], ['result', 2, 1])

	const takenOver = requestWithAttempts(opened, 1, 'SHOP-13')
	claimWork(opened, actor, { workId: takenOver, consumer: 'bot', kind: 'external', claimSeconds: 60 })
	take(opened, takenOver, 'dana', 1)
	await expire(opened)
	assert.deepEqual(causes(opened, takenOver), [
		'requested:',
		'claimed:',
		'requeued:taken_over',
		'claimed:',
		'expired:',
	])

	const twice = requestWithAttempts(opened, 2, 'SHOP-14')
	releaseWork(opened, 'dana', { token: take(opened, twice).token })
	claimWork(opened, actor, { workId: twice, consumer: 'bot', kind: 'external', claimSeconds: 1 })
	await expire(opened)
	assert.deepEqual([workDetail(opened, twice).state, workDetail(opened, twice).spent], ['requested', 1])
	claimWork(opened, actor, { workId: twice, consumer: 'bot', kind: 'external', claimSeconds: 1 })
	await expire(opened)
	assert.deepEqual(causes(opened, twice), [
		'requested:',
		'claimed:',
		'requeued:released',
		'claimed:',
		'requeued:claim_expired',
		'claimed:',
		'expired:',
	])
})

test('A token file that cannot be removed does not fail a stop that is recorded', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	const stopped = request(opened)
	const kept = request(opened, 'factory.build', 'SHOP-13')
	const url = await ui(t, workspace)
	for (const workId of [stopped, kept]) assert.equal((await postForm(url, `/work/${workId}/take`, {})).status, 303)
	rmSync(claimTokenPath(workspace, stopped))
	mkdirSync(claimTokenPath(workspace, stopped))
	assert.equal((await postForm(url, `/work/${stopped}/stop`, { reason: 'Not needed now.' })).status, 303)
	assert.equal(workDetail(opened, stopped).state, 'cancelled')

	const file = claimTokenPath(workspace, kept)
	forgetClaimToken(workspace, kept, 'other-token')
	assert.ok(existsSync(file))
	forgetClaimToken(workspace, kept, readFileSync(file, 'utf8').trim())
	assert.equal(existsSync(file), false)
})
