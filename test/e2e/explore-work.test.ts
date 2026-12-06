import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { test, type TestContext } from '../context.ts'
import { actor, directory, store, target } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fakeClaude, type FakeReplies } from '../claude.ts'
import { fixture } from '../fixture.ts'
import { entries, openTest } from '../explorations.ts'
import { closeStore, completed, openStore, ulid, write } from '../../plugin/src/store.ts'
import { openPlan } from '../../plugin/src/plans.ts'
import { saveRules } from '../../plugin/src/rules.ts'
import { requestEnv, startFollow, workItems } from '../../plugin/src/explorers.ts'
import { endOwned } from '../../plugin/src/processes.ts'
import { dataRules, owe, owedCleanups, settleCleanups } from '../../plugin/src/resets.ts'
import { defaultClaimSeconds, defaultServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'
import { exploreCheck, followCheck, launchHarness } from '../../plugin/src/explore-work.ts'
import { insertWork, settleWork, showWork, type WorkBody } from '../../plugin/src/work.ts'

const rule = { text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }
const note = { kind: 'note', text: 'The quote page answered.' }
const question = { kind: 'question', id: 'Q1', question: 'Does the promotion replace the loyalty discount?' }

type Row = Record<string, string | number | null>

function command(workspace: string, env: NodeJS.ProcessEnv, args: string[], input = '') {
	return new Promise<{ code: number | null; body: ReturnType<typeof JSON.parse>; output: string }>(
		(resolve, reject) => {
			const child = spawn(process.execPath, [binary, ...args, '--workspace', workspace, '--json'], {
				cwd: workspace,
				env,
				timeout: 70000,
			})
			child.stdin.end(input)
			let output = ''
			let error = ''
			child.stdout.on('data', (part) => (output += part))
			child.stderr.on('data', (part) => (error += part))
			child.on('error', reject)
			child.on('close', (code) => {
				try {
					resolve({ code, body: JSON.parse(output), output: output + error })
				} catch {
					reject(Error(output + error))
				}
			})
		}
	)
}

// A workspace with a target on a local fixture and a plan whose ticket gives the rules. The host is a controlled fake.
async function prepared(t: TestContext, replies: FakeReplies) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, replies)
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = (...args: string[]) => command(workspace, env, args)
	const ok = async (...args: string[]) => {
		const result = await run(...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const query = async (sql: string) => (await ok('query', sql)).rows as Row[]
	await ok(
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.'
	)
	await ok('plan', 'open', 'cart', '--target', 'shop', '--objective', 'Test the quote.', '--source', 'ticket.md')
	const start = (build: string, ...more: string[]) =>
		ok('explore', 'start', 'cart', '--build', build, '--level', 'smoke', '--allow', 'Read', ...more)
	const route = async (qa: Services['qa']) => {
		const saved = await command(workspace, env, ['services', 'save'], JSON.stringify({ ...defaultServices, qa }))
		assert.equal(saved.code, 0, saved.output)
	}
	return { workspace, env, host, run, ok, query, start, route }
}

async function testerStarted(host: ReturnType<typeof fakeClaude>) {
	const deadline = Date.now() + 15000
	const calls: Array<{ role: string }> = []
	while (!calls.some((call) => call.role === 'tester') && Date.now() < deadline) {
		calls.push(...host.called())
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	assert.ok(
		calls.some((call) => call.role === 'tester'),
		'The controlled tester did not start.'
	)
}

type WorkEventRow = { step: string; who: string; operation_id: string; detail: ReturnType<typeof JSON.parse> }

function workEvents(rows: Row[]): WorkEventRow[] {
	return rows.map((row) => ({
		step: String(row.step),
		who: String(row.who),
		operation_id: String(row.operation_id),
		detail: JSON.parse(String(row.detail)),
	}))
}

test('Explore start requests qa.explore, and the supervisor claims, reports, and finishes it — no work record of an exploration, or a result apart from its done event.', async ({
	t,
}) => {
	const { ok, query, start } = await prepared(t, { rules: [rule], recorder: [note] })
	const started = await start('b1')
	assert.equal(started.recorded, true)
	const [work] = await query('SELECT work_id, type, subject, dedupe_key, body FROM work')
	assert.deepEqual(
		{ workId: work.work_id, type: work.type, subject: work.subject, dedupeKey: work.dedupe_key },
		{ workId: started.workId, type: 'qa.explore', subject: 'cart', dedupeKey: 'qa.explore:cart:b1' }
	)
	const body = JSON.parse(String(work.body))
	assert.deepEqual(body.input, {
		explorationId: started.explorationId,
		build: 'b1',
		instance: 'local',
		level: 'smoke',
		testers: 1,
	})
	assert.deepEqual([body.attempts, body.deadlineSeconds], [1, null])
	assert.equal((await ok('explore', 'wait', started.explorationId, '--timeout', '60')).state, 'completed')
	const events = workEvents(
		await query(
			`SELECT step, who, detail, operation_id FROM work_events WHERE work_id = '${started.workId}' ORDER BY rowid`
		)
	)
	assert.equal(events[0].step, 'requested')
	assert.deepEqual(
		[events[1].step, events[1].detail.kind, events[1].detail.consumer, events[1].detail.claimSeconds],
		['claimed', 'builtin', 'qa:claude', defaultClaimSeconds]
	)
	assert.equal(events.at(-1)!.step, 'result')
	const items = events.filter((event) => event.step === 'progress').flatMap((event) => event.detail.items)
	const reported = items.filter((item) => item.kind === 'step').map((item) => item.step)
	for (const step of ['launch', 'end', 'record']) assert.ok(reported.includes(step), `No step item for ${step}.`)
	assert.ok(items.some((item) => item.kind === 'process'))
	const [done] = await query(
		`SELECT status, operation_id FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'done'`
	)
	assert.deepEqual([done.status, done.operation_id], ['completed', events.at(-1)!.operation_id])
	const linked = await query('SELECT o.work_id FROM journal_entries j JOIN operations o ON o.id = j.operation_id')
	assert.ok(linked.length > 0)
	assert.deepEqual([...new Set(linked.map((row) => row.work_id))], [started.workId])
	const shown = await ok('explore', 'status', started.explorationId)
	assert.equal(shown.workId, started.workId)
})

test('A second start for the same plan and build while the first is open returns the first work — two explorations or two supervisors on one build.', async ({
	t,
}) => {
	const { ok, query, start } = await prepared(t, { rules: [rule], recorder: [note] })
	const replies = await Promise.all([start('b1'), start('b1')])
	assert.deepEqual(replies.map((reply) => reply.recorded).sort(), [false, true])
	const [first, second] = replies
	assert.deepEqual(
		[second.explorationId, second.workId, second.build, second.level],
		[first.explorationId, first.workId, 'b1', 'smoke']
	)
	assert.equal((await ok('explore', 'wait', first.explorationId, '--timeout', '60')).state, 'completed')
	const [counts] = await query(
		"SELECT (SELECT count(*) FROM explorations) AS explorations, (SELECT count(*) FROM work WHERE type LIKE 'qa.%') AS works, (SELECT count(*) FROM exploration_events WHERE step = 'supervisor') AS supervisors, (SELECT count(*) FROM operations WHERE command = 'work claim') AS claims"
	)
	assert.deepEqual(counts, { explorations: 1, works: 1, supervisors: 1, claims: 1 })
})

test('A stop of the whole exploration cancels its work in the same operation, and the next start requests a new work — a stopped exploration blocks its build.', async ({
	t,
}) => {
	const { ok, query, start, host } = await prepared(t, { rules: [rule], tester: '!sleep' })
	const started = await start('b1')
	await testerStarted(host)
	const stopped = await ok('explore', 'stop', started.explorationId, '--reason', 'Wrong build.')
	assert.equal(stopped.workId, started.workId)
	const [stop] = await query(
		`SELECT operation_id FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'stop'`
	)
	const [cancelled] = workEvents(
		await query(
			`SELECT who, detail, operation_id FROM work_events WHERE work_id = '${started.workId}' AND step = 'cancelled'`
		)
	)
	assert.equal(cancelled.operation_id, stop.operation_id)
	assert.deepEqual([cancelled.who, cancelled.detail.reason], ['oracle', 'Stopped by oracle: Wrong build.'])
	assert.equal((await ok('work', 'show', started.workId)).state, 'cancelled')
	host.reply({ rules: [rule], recorder: [note] })
	const again = await start('b1')
	assert.equal(again.recorded, true)
	assert.notEqual(again.workId, started.workId)
	assert.notEqual(again.explorationId, started.explorationId)
	assert.equal((await ok('explore', 'wait', again.explorationId, '--timeout', '60')).state, 'completed')
})

function atTime<T>(now: Date, call: () => T) {
	const Real = Date
	const shift = now.getTime() - Real.now()
	globalThis.Date = class extends Real {
		constructor(...values: ConstructorParameters<DateConstructor>) {
			if (values.length) super(...values)
			else super(Real.now() + shift)
		}
		static now() {
			return Real.now() + shift
		}
	} as DateConstructor
	try {
		return call()
	} finally {
		globalThis.Date = Real
	}
}

test('A supervisor killed with SIGKILL stops renewing its claim: the work expires after the claim window and is not run again.', async ({
	t,
}) => {
	const { workspace, query, start, host } = await prepared(t, { rules: [rule], tester: '!sleep' })
	const started = await start('b1')
	await testerStarted(host)
	const [supervisor] = await query(
		`SELECT detail FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'supervisor'`
	)
	process.kill(JSON.parse(String(supervisor.detail)).pid, 'SIGKILL')
	const opened = openStore(workspace)
	t.after(() => {
		if (opened.db.isOpen) closeStore(opened)
	})
	const claimed = showWork(opened, started.workId).data
	assert.equal(claimed.state, 'claimed')
	const after = new Date(Date.parse((claimed.claim as { expiresAt: string }).expiresAt) + 1000)
	const late = showWork(opened, started.workId, after).data
	assert.deepEqual([late.state, late.pending], ['expired', 'expire-claim'])
	assert.equal(
		atTime(after, () => settleWork(opened)),
		1
	)
	const events = showWork(opened, started.workId, after).data.events as Array<{ step: string; detail: object }>
	assert.deepEqual(events.at(-1), { ...events.at(-1), step: 'expired', detail: { limit: 'claim', claim: 1 } })
	assert.ok(!events.some((event) => event.step === 'requeued'))
})

test('An exploration that records no session fails its work as agent_unavailable — a failed host reads as a finished work.', async ({
	t,
}) => {
	const { run, ok, start } = await prepared(t, { rules: [rule], tester: '!fail' })
	const started = await start('b1')
	const waited = await run('explore', 'wait', started.explorationId, '--timeout', '60')
	assert.equal(waited.code, 1, waited.output)
	assert.deepEqual([waited.body.state, waited.body.reason], ['failed', 'No explorer session was recorded.'])
	const shown = await ok('work', 'show', started.workId)
	const failed = shown.events.at(-1)
	assert.deepEqual(
		[shown.state, failed.detail.cause, failed.detail.reasons],
		['failed', 'agent_unavailable', ['No explorer session was recorded.']]
	)
})

test('A finish without rules is refused and the work fails as refused, while the recorded entries stay — an exploration of a plan with sources completes with no rules.', async ({
	t,
}) => {
	const { run, ok, query, start, host } = await prepared(t, {
		rules: 'No rules.',
		'rules-repair': 'Still no rules.',
		recorder: [note],
	})
	const started = await start('b1')
	const waited = await run('explore', 'wait', started.explorationId, '--timeout', '60')
	assert.equal(waited.code, 1, waited.output)
	const refusal =
		'Plan cart has no rules. Derive the rules from its sources, then finish again. A consumer that cannot save rules gives the reason in the reply as rulesReason.'
	assert.deepEqual([waited.body.state, waited.body.reason], ['failed', refusal])
	assert.equal(host.called().filter((call) => call.role === 'rules').length, 2, 'The repair round asks again.')
	const shown = await ok('work', 'show', started.workId)
	const failed = shown.events.at(-1)
	assert.deepEqual([shown.state, failed.detail.cause, failed.detail.reasons], ['failed', 'refused', [refusal]])
	const kept = await query(`SELECT kind FROM journal_entries WHERE exploration_id = '${started.explorationId}'`)
	assert.deepEqual(
		kept.map((row) => row.kind),
		['note']
	)
})

test('A follow-up requests qa.follow, a second request while it runs returns it, and its followed event is in the result operation.', async ({
	t,
}) => {
	const { ok, query, start, host } = await prepared(t, { rules: [rule], recorder: [question] })
	const started = await start('b1')
	assert.equal((await ok('explore', 'wait', started.explorationId, '--timeout', '60')).state, 'completed')
	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	host.reply({ recorder: [{ kind: 'note', text: 'The answer holds.' }] })
	const follow = () => ok('explore', 'follow', started.explorationId, '--allow', 'Read')
	const replies = await Promise.all([follow(), follow()])
	assert.deepEqual(replies.map((reply) => reply.recorded).sort(), [false, true])
	assert.equal(replies[0].workId, replies[1].workId)
	assert.equal((await ok('explore', 'wait', started.explorationId, '--timeout', '60')).follow, 'completed')
	const [work] = await query(`SELECT type, body FROM work WHERE work_id = '${replies[0].workId}'`)
	const [answer] = await query("SELECT entry_id FROM journal_entries WHERE kind = 'answer'")
	assert.equal(work.type, 'qa.follow')
	assert.deepEqual(JSON.parse(String(work.body)).input, {
		explorationId: started.explorationId,
		answers: [`oracle/${answer.entry_id}`],
	})
	const [followed] = await query(
		`SELECT status, detail, operation_id FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'followed'`
	)
	const [result] = await query(
		`SELECT operation_id FROM work_events WHERE work_id = '${replies[0].workId}' AND step = 'result'`
	)
	assert.deepEqual([followed.status, followed.operation_id], ['completed', result.operation_id])
	assert.equal(JSON.parse(String(followed.detail)).recorded, 1)
})

async function startUi(t: TestContext, workspace: string, env: NodeJS.ProcessEnv) {
	const server = spawn(binary, ['ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		env,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	t.after(async () => {
		if (server.exitCode === null) server.kill('SIGTERM')
		await Promise.race([once(server, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))])
	})
	const [data] = (await once(server.stdout, 'data')) as [Buffer]
	return JSON.parse(data.toString()).url as string
}

test('The plan page starts a test as qa.explore work, and a second start of the same build while it runs is refused as in progress.', async ({
	t,
}) => {
	const { workspace, env, ok, query, host } = await prepared(t, { rules: [rule], tester: '!sleep' })
	const url = await startUi(t, workspace, env)
	const page = await (await fetch(new URL('/plans/cart', url))).text()
	const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1]
	assert(csrf)
	const submit = () =>
		fetch(new URL('/plans/cart/test', url), {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', origin: new URL(url).origin },
			body: new URLSearchParams({ csrf, actor: 'oracle', build: 'b1', level: 'smoke', rules: 'Read' }),
			redirect: 'manual',
		})
	const first = await submit()
	assert.equal(first.status, 303, await first.text())
	const [work] = await query("SELECT type, body FROM work WHERE type = 'qa.explore'")
	const explorationId = JSON.parse(String(work.body)).input.explorationId
	assert.equal(first.headers.get('location'), `/explorations/${explorationId}`)
	await testerStarted(host)
	const second = await submit()
	assert.equal(second.status, 422)
	assert.match(await second.text(), new RegExp(`A test of cart is in progress: ${explorationId}`))
	assert.equal((await query('SELECT count(*) AS n FROM work'))[0].n, 1)
	await ok('explore', 'stop', explorationId)
})

test('Each exploration event maps to its work items — telemetry with a wrong status or a process with no start time.', () => {
	const item = (step: string, status: string, detail: Record<string, unknown> = {}, explorer: string | null = 'a1') =>
		workItems({ step, explorer, status, detail })
	assert.deepEqual(item('supervisor', 'started', { pid: 42, born: 1700 }, null), [
		{ kind: 'process', pid: 42, born: '1700' },
	])
	assert.deepEqual(item('child', 'started', { pid: 43 }), [])
	assert.deepEqual(item('launch', 'started'), [{ kind: 'step', step: 'launch', who: 'a1', status: 'started' }])
	assert.deepEqual(item('rules', 'skipped', {}, null), [{ kind: 'step', step: 'rules', status: 'skipped' }])
	assert.deepEqual(item('end', 'completed', { costUsd: 0.25, observedModels: ['haiku'], durationMs: 9 }), [
		{ kind: 'step', step: 'end', who: 'a1', status: 'completed' },
		{ kind: 'usage', costUsd: 0.25, observedModels: ['haiku'] },
	])
	assert.deepEqual(item('record', 'interrupted', { costPartial: true, modelFallback: 'haiku' }), [
		{ kind: 'step', step: 'record', who: 'a1', status: 'failed' },
		{ kind: 'usage', costPartial: true, modelFallback: 'haiku' },
	])
	assert.deepEqual(item('follow-turn', 'operational_error'), [
		{ kind: 'step', step: 'follow-turn', who: 'a1', status: 'failed' },
	])
	assert.deepEqual(item('activity', 'started', { activity: `study:\n${'x'.repeat(600)}` }), [
		{ kind: 'activity', who: 'a1', text: `study: ${'x'.repeat(493)}` },
	])
	for (const step of ['start', 'files', 'stray', 'stop', 'done', 'follow', 'followed'])
		assert.deepEqual(item(step, 'completed'), [], `${step} gives no item`)
})

function exploreWork(explorationId: string): WorkBody {
	return {
		workId: ulid(),
		type: 'qa.explore',
		subject: 'checkout',
		input: { explorationId, build: 'b1', instance: 'local', level: 'smoke', testers: 1 },
		cause: null,
		dedupeKey: null,
		requestedBy: actor,
		requestedAt: new Date().toISOString(),
		deadlineSeconds: null,
		attempts: 1,
	}
}

test('The completion checks of qa.explore and qa.follow refuse a plan with no rules and an exploration or follow-up with no entry and no reason.', ({
	t,
}) => {
	const opened = store(t)
	writeFileSync(join(opened.workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	target(opened)
	openPlan(opened, actor, {
		planId: 'checkout',
		target: 'checkout-local@1',
		request: { objective: 'Test the quote.', context: { sources: ['ticket.md'] } },
	})
	openTest(opened, 'checkout', 'x-1', 'b1')
	const work = exploreWork('x-1')
	assert.deepEqual(exploreCheck(opened, work, null), [
		'Plan checkout has no rules. Derive the rules from its sources, then finish again. A consumer that cannot save rules gives the reason in the reply as rulesReason.',
		'Exploration x-1 has no journal entry. Record an entry, or give the reason in the reply.',
	])
	// A person on the work page cannot save rules for a plan with no revision. The reasons finish the work.
	assert.deepEqual(exploreCheck(opened, work, { reason: 'Nothing found.', rulesReason: 'No rule editor.' }), [])
	write(opened, { actor, command: 'rules', subject: 'checkout', input: {} }, (operationId) => {
		saveRules(
			opened,
			operationId,
			'checkout',
			[{ id: 'R1', text: rule.text, source: 'ticket.md', area: 'Promotion' }],
			'derived'
		)
		return { reply: completed('checkout'), subjects: [] }
	})
	assert.deepEqual(exploreCheck(opened, work, { reason: 'The testers found nothing to record.' }), [])
	assert.deepEqual(exploreCheck(opened, work, { reason: ' ' }), [
		'Exploration x-1 has no journal entry. Record an entry, or give the reason in the reply.',
	])
	// An entry that another work or no work logged does not count for this work.
	entries(opened, 'x-1', 'a1', [note])
	assert.deepEqual(exploreCheck(opened, work, null), [
		'Exploration x-1 has no journal entry. Record an entry, or give the reason in the reply.',
	])
	opened.work = () => work.workId
	entries(opened, 'x-1', 'a1', [{ kind: 'note', text: 'The quote holds.' }])
	opened.work = undefined
	assert.deepEqual(exploreCheck(opened, work, null), [])
	const followed = write(
		opened,
		{ actor, command: 'work request', subject: 'checkout', input: {} },
		(operationId, at) => {
			const { body } = insertWork(opened, operationId, at, actor, {
				type: 'qa.follow',
				subject: 'checkout',
				input: { explorationId: 'x-1', answers: ['oracle/A1'] },
			})
			return { reply: completed(body.workId, { work: body }), subjects: [body.workId] }
		}
	).data.work as WorkBody
	const refusal = 'The follow-up of x-1 has no journal entry. Record an entry, or give the reason in the reply.'
	assert.deepEqual(followCheck(opened, followed, { skipped: [] }), [refusal])
	assert.deepEqual(followCheck(opened, followed, { reason: 'Both sessions were skipped.' }), [])
	opened.work = () => followed.workId
	entries(opened, 'x-1', 'a1', [{ kind: 'note', text: 'The answer holds.' }])
	opened.work = undefined
	assert.deepEqual(followCheck(opened, followed, null), [])
})

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

async function until(done: () => boolean | Promise<boolean>, message: string | (() => string), milliseconds = 20000) {
	const deadline = Date.now() + milliseconds
	while (!(await done())) {
		assert.ok(Date.now() < deadline, typeof message === 'string' ? message : message())
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
}

async function gone(pids: number[], milliseconds = 20000) {
	const ended = new Map<number, number>()
	await until(
		() => {
			for (const pid of pids) if (!ended.has(pid) && !alive(pid)) ended.set(pid, Date.now())
			return ended.size === pids.length
		},
		() => `Processes still alive: ${pids.filter(alive).join(', ')}`,
		milliseconds
	)
	return pids.map((pid) => ended.get(pid)!)
}

function killed(t: TestContext, pids: number[]) {
	t.after(() => {
		for (const pid of pids.filter(alive)) {
			try {
				process.kill(pid, 'SIGKILL')
			} catch {}
		}
	})
}

type Testing = Awaited<ReturnType<typeof prepared>>

async function processes({ query, host }: Testing, explorationId: string, testers = 1) {
	const deadline = Date.now() + 20000
	let calls = 0
	while (calls < testers && Date.now() < deadline) {
		calls += host.called().filter((call) => call.role === 'tester').length
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	assert.equal(calls, testers, 'The controlled testers did not start.')
	const rows = await query(
		`SELECT step, explorer, detail FROM exploration_events WHERE exploration_id = '${explorationId}' AND step IN ('supervisor', 'child') ORDER BY rowid`
	)
	const pid = (row: Row | undefined) => JSON.parse(String(row!.detail)).pid as number
	return {
		runner: pid(rows.find((row) => row.step === 'supervisor')),
		testers: Object.fromEntries(
			Array.from({ length: testers }, (_, index) => `a${index + 1}`).map((name) => [
				name,
				pid(rows.findLast((row) => row.step === 'child' && row.explorer === name)),
			])
		),
	}
}

async function wholeStops(query: Testing['query'], explorationId: string) {
	return (
		await query(
			`SELECT count(*) AS n FROM exploration_events WHERE exploration_id = '${explorationId}' AND step = 'stop' AND explorer IS NULL`
		)
	)[0].n
}

async function written(query: Testing['query'], explorationId: string, workId: string) {
	return (
		await query(
			`SELECT (SELECT count(*) FROM exploration_events WHERE exploration_id = '${explorationId}') AS events, (SELECT count(*) FROM journal_entries) AS entries, (SELECT count(*) FROM work_events WHERE work_id = '${workId}') AS work`
		)
	)[0]
}

test('A work cancel ends the tester and then the runner, and the exploration is stopped with one stop event — a harness that outlives a cancelled work.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { ok, query, start } = ready
	const started = await start('b1')
	assert.equal(started.runner, 'started')
	const { runner, testers } = await processes(ready, started.explorationId)
	killed(t, [runner, testers.a1])
	assert.equal((await ok('work', 'cancel', started.workId, '--reason', 'Wrong build.')).state, 'cancelled')
	const before = await written(query, started.explorationId, started.workId)
	const [tester, supervisor] = await gone([testers.a1, runner])
	assert.ok(tester <= supervisor, 'The runner exited before its tester was gone.')
	const shown = await ok('explore', 'status', started.explorationId)
	assert.deepEqual([shown.state, shown.reason], ['stopped', 'Stopped by oracle: Wrong build.'])
	assert.equal(await wholeStops(query, started.explorationId), 1)
	assert.equal((await ok('work', 'show', started.workId)).state, 'cancelled')
	assert.deepEqual(await written(query, started.explorationId, started.workId), before)
})

test('An expired claim makes the runner end its tester and exit, the exploration reads interrupted, and a new start requests a new work — a runner that keeps testing after its claim expired.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { ok, start, route, host } = ready
	await route({ consumer: 'builtin', claimSeconds: 3 })
	const started = await start('b1')
	const { runner, testers } = await processes(ready, started.explorationId)
	killed(t, [runner, testers.a1])
	process.kill(runner, 'SIGSTOP')
	try {
		await until(
			async () => (await ok('work', 'show', started.workId)).state === 'expired',
			'The claim did not expire.'
		)
	} finally {
		process.kill(runner, 'SIGCONT')
	}
	await gone([testers.a1, runner])
	const shown = await ok('explore', 'status', started.explorationId)
	assert.deepEqual(
		[shown.state, shown.reason],
		['interrupted', 'The claim of the test expired: its consumer stopped before the end.']
	)
	host.reply({ rules: [rule], recorder: [note] })
	const again = await start('b1')
	assert.deepEqual([testers.a1, runner].filter(alive), [])
	assert.equal(again.recorded, true)
	assert.notEqual(again.workId, started.workId)
	assert.notEqual(again.explorationId, started.explorationId)
	assert.equal((await ok('work', 'show', started.workId)).state, 'expired')
	assert.equal((await ok('explore', 'wait', again.explorationId, '--timeout', '60')).state, 'completed')
})

test('A new start ends the processes of an expired work that still live before it starts — two harnesses of one plan at once.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { ok, start, route, host } = ready
	await route({ consumer: 'builtin', claimSeconds: 2 })
	const started = await start('b1')
	const { runner, testers } = await processes(ready, started.explorationId)
	killed(t, [runner, testers.a1])
	process.kill(runner, 'SIGSTOP')
	await until(async () => (await ok('work', 'show', started.workId)).state === 'expired', 'The claim did not expire.')
	assert.ok(alive(runner) && alive(testers.a1))
	host.reply({ rules: [rule], recorder: [note] })
	const again = await start('b1')
	assert.deepEqual([runner, testers.a1].filter(alive), [])
	assert.equal(again.recorded, true)
	assert.equal((await ok('explore', 'wait', again.explorationId, '--timeout', '60')).state, 'completed')
})

test('A work cancel during the record ends the recorder and its host before the runner exits — a recorder that outlives the cancelled work.', async ({
	t,
}) => {
	const { ok, query, start, host } = await prepared(t, { rules: [rule], recorder: '!sleep' })
	const started = await start('b1')
	let recorderHost: number | undefined
	await until(() => {
		recorderHost ??= host.called().find((call) => call.role === 'recorder')?.pid
		return recorderHost !== undefined
	}, 'The controlled recorder did not start.')
	const listed = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout
	const recorder = Number(
		listed
			.split('\n')
			.find((line) => line.includes(` record ${started.explorationId} `))
			?.trim()
			.split(/\s+/)[0]
	)
	assert.ok(recorder > 1, 'The recorder process was not found.')
	const [supervisor] = await query(
		`SELECT detail FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'supervisor'`
	)
	const runner = JSON.parse(String(supervisor.detail)).pid as number
	killed(t, [runner, recorder, recorderHost!])
	await ok('work', 'cancel', started.workId, '--reason', 'Wrong build.')
	const [child, grandchild, exited] = await gone([recorder, recorderHost!, runner])
	assert.ok(child <= exited && grandchild <= exited, 'The runner exited before the recorder was gone.')
	assert.equal((await ok('explore', 'status', started.explorationId)).state, 'stopped')
})

test('A QA route that is not built-in starts no runner: the exploration waits in starting, and a manual work run is refused — a built-in run of work routed elsewhere.', async ({
	t,
}) => {
	const { workspace, run, ok, query, start, route } = await prepared(t, { rules: [rule], recorder: [note] })
	await route({ consumer: 'human' })
	const started = await start('b1')
	assert.equal(started.recorded, true)
	assert.equal(started.runner, null)
	assert.deepEqual(started.next, [`checkmate work show ${started.workId}`])
	await new Promise((resolve) => setTimeout(resolve, 1000))
	const runners = join(workspace, '.checkmate', 'tmp', 'runners')
	assert.deepEqual(existsSync(runners) ? readdirSync(runners) : [], [])
	const listed = spawnSync('ps', ['-axo', 'command='], { encoding: 'utf8' }).stdout
	assert.ok(!listed.includes(`work run ${started.workId}`), 'A runner process started.')
	assert.equal((await ok('explore', 'status', started.explorationId)).state, 'starting')
	assert.equal((await ok('work', 'show', started.workId)).state, 'requested')
	assert.equal((await query("SELECT count(*) AS n FROM exploration_events WHERE step = 'supervisor'"))[0].n, 0)
	const manual = await run('work', 'run', started.workId)
	assert.equal(manual.code, 1, manual.output)
	assert.match(manual.body.reasons.join(' '), /goes to the human consumer\. A built-in claim needs a built-in route/)
	assert.equal((await ok('work', 'show', started.workId)).state, 'requested')
	// The start prepared nothing for a local run. A later built-in route does not make this work a local test.
	await route({ consumer: 'builtin' })
	assert.deepEqual(existsSync(runners) ? readdirSync(runners) : [], [])
	const routed = await run('work', 'run', started.workId)
	assert.equal(routed.code, 1, routed.output)
	assert.match(routed.body.reasons.join(' '), /was requested for a consumer that is not built in/)
	assert.equal((await ok('work', 'show', started.workId)).state, 'requested')
})

test('A harness that the QA route names wins over the environment of the requester — a claim that names one harness while the other runs.', async ({
	t,
}) => {
	const { workspace, route } = await prepared(t, { rules: [rule], recorder: [note] })
	const opened = openStore(workspace)
	t.after(() => closeStore(opened))
	assert.equal(requestEnv(opened, { CHECKMATE_HARNESS: 'pi' }, 'qa.explore').CHECKMATE_HARNESS, 'pi')
	assert.equal(requestEnv(opened, {}, 'qa.explore').CHECKMATE_HARNESS, undefined)
	await route({ consumer: 'builtin', harness: 'pi' })
	assert.equal(requestEnv(opened, { CHECKMATE_HARNESS: 'claude' }, 'qa.explore').CHECKMATE_HARNESS, 'pi')
	assert.equal(requestEnv(opened, {}, 'qa.explore').CHECKMATE_HARNESS, 'pi')
})

test('A stop of one tester of two keeps the work claimed; the stop of the second ends the exploration as stopped and cancels the work — a tester stop that cancels the whole test.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { ok, query, start } = ready
	const started = await start('b1', '--explorers', '2')
	const { runner, testers } = await processes(ready, started.explorationId, 2)
	killed(t, [runner, testers.a1, testers.a2])
	await ok('explore', 'stop', started.explorationId, '--explorer', 'a1', '--reason', 'Enough.')
	await gone([testers.a1])
	assert.equal((await ok('work', 'show', started.workId)).state, 'claimed')
	assert.ok(alive(testers.a2) && alive(runner))
	await ok('explore', 'stop', started.explorationId, '--explorer', 'a2', '--reason', 'Enough.')
	await gone([testers.a2, runner])
	const shown = await ok('explore', 'status', started.explorationId)
	assert.deepEqual([shown.state, shown.reason], ['stopped', 'Stopped by oracle: Enough.'])
	const work = await ok('work', 'show', started.workId)
	assert.equal(work.state, 'cancelled')
	assert.equal(work.events.at(-1).detail.reason, 'Enough.')
	// The stop of the exploration and the cancel of the work are one transaction.
	const stops = await query(
		`SELECT operation_id FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'stop' AND explorer IS NULL`
	)
	const cancels = await query(
		`SELECT operation_id FROM work_events WHERE work_id = '${started.workId}' AND step = 'cancelled'`
	)
	assert.deepEqual(stops, cancels)
	assert.equal(stops.length, 1)
})

test('The runner renews the claim every quarter of the route claim length — a heartbeat that lets a short claim expire.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { ok, query, start, route } = ready
	await route({ consumer: 'builtin', claimSeconds: 4 })
	const started = await start('b1')
	const { runner, testers } = await processes(ready, started.explorationId)
	killed(t, [runner, testers.a1])
	const empty = async () =>
		(
			await query(
				`SELECT count(*) AS n FROM work_events WHERE work_id = '${started.workId}' AND step = 'progress' AND json_array_length(detail, '$.items') = 0`
			)
		)[0].n as number
	const first = await empty()
	await new Promise((resolve) => setTimeout(resolve, 6000))
	assert.ok((await empty()) - first >= 2, 'Fewer than two reports with no items in 6 seconds.')
	const shown = await ok('work', 'show', started.workId)
	assert.equal(shown.state, 'claimed')
	assert.equal(shown.events[1].detail.claimSeconds, 4)
	await ok('explore', 'stop', started.explorationId)
})

// The tests below hold the invariants of process ownership and of the end state. Each one fails on the code
// before the fix that it names.

const processesModule = resolve('plugin/src/processes.ts')

// Starts a plain node process that prints one JSON line and then stays. Returns the line.
async function plain(t: TestContext, script: string, detached = true) {
	const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
		detached,
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	const [line] = (await once(child.stdout!, 'data')) as [Buffer]
	const printed = JSON.parse(String(line)) as Record<string, number>
	killed(t, [child.pid!, ...Object.values(printed)])
	return { ...printed, pid: child.pid! } as Record<string, number> & { pid: number }
}

const stays = 'setInterval(() => {}, 1000)'
// Each test has its own owner mark, as each claim has.
const newMark = () => randomBytes(16).toString('hex')

// The start time of a process, as ps gives it.
function bornOf(pid: number) {
	const listed = spawnSync('ps', ['-p', String(pid), '-o', 'lstart='], {
		encoding: 'utf8',
		env: { ...process.env, LC_ALL: 'C' },
	})
	return Date.parse(listed.stdout)
}

test('The end of a claim signals only a process that the claim started: not a sibling in the group of the runner, not a process with the mark in its arguments, not a recorded process without the mark, and nothing when the processes cannot be listed — a teardown that signals a foreign process.', async ({
	t,
}) => {
	const file = join(directory(t), 'owned', 'W1.1')
	const mark = newMark()
	// One job, one process group: a sibling, a decoy with the mark in its arguments, and the runner of a claim.
	// The runner starts one child with the owner mark.
	const runner = `import(${JSON.stringify(processesModule)}).then(({ startOwning, ownerEnv }) => {
		startOwning(${JSON.stringify(file)}, '${mark}')
		const child = require('node:child_process').spawn(process.execPath, ['-e', '${stays}'], { stdio: 'ignore', env: { ...process.env, ...ownerEnv() } })
		console.log(JSON.stringify({ child: child.pid }))
		${stays}
	})`
	const job = await plain(
		t,
		`import { spawn } from 'node:child_process'
		const node = (script, ...args) => spawn(process.execPath, ['-e', script, ...args], { stdio: ['ignore', 'pipe', 'inherit'] })
		const sibling = node('${stays}')
		const decoy = node('${stays}', 'CHECKMATE_OWNER=${mark}')
		const runner = node(${JSON.stringify(runner)})
		runner.stdout.once('data', (line) =>
			console.log(JSON.stringify({ ...JSON.parse(String(line)), sibling: sibling.pid, decoy: decoy.pid, runner: runner.pid }))
		)
		${stays}`
	)
	// The runner ends as a manual runner does: it has no mark, and its children stay.
	process.kill(job.runner, 'SIGTERM')
	await gone([job.runner])
	// The record gets the sibling as a process that the runner saw. It has no mark, so that is no proof.
	const born = bornOf(job.sibling)
	writeFileSync(file, JSON.stringify({ owner: mark, seen: [{ pid: job.sibling, born, command: 'node' }] }))

	// Without ps, the processes are not known. Nothing gets a signal and the record stays.
	const path = process.env.PATH
	process.env.PATH = '/nonexistent'
	let blind: ReturnType<typeof endOwned>
	try {
		blind = endOwned(file, 500)
	} finally {
		process.env.PATH = path
	}
	assert.match(blind.unknown ?? '', /ps .* failed/)
	assert.ok(existsSync(file) && alive(job.child), 'A process ended while the processes were not known.')

	assert.deepEqual(endOwned(file, 500), { left: [], unproven: [{ pid: job.sibling, command: 'node' }] })
	await gone([job.child], 3000)
	assert.deepEqual([job.pid, job.sibling, job.decoy].filter(alive), [job.pid, job.sibling, job.decoy])
	// The record stays while a process that the runner saw is alive.
	assert.ok(existsSync(file))
})

test('The record of a killed runner lets another process end a detached descendant that started and lost its parent between two scans. A recorded descendant without the mark gets no signal, is reported, and keeps the record until it is gone — a descendant that survives recovery, or a record that goes while a process lives.', async ({
	t,
}) => {
	const file = join(directory(t), 'owned', 'W1.1')
	const mark = newMark()
	// fast starts a detached process and exits at once: no scan of the runner sees it under its parent.
	// keeper starts a detached process with an empty environment and stays: two scans record that process.
	const detach = (env: string) =>
		`const detached = require('node:child_process').spawn(process.execPath, ['-e', '${stays}'], { detached: true, stdio: 'ignore'${env} }); detached.unref(); console.log(String(detached.pid))`
	const runner = await plain(
		t,
		`import { spawn } from 'node:child_process'
		import { once } from 'node:events'
		import { startOwning, ownerEnv, refreshOwned } from ${JSON.stringify(processesModule)}
		startOwning(${JSON.stringify(file)}, '${mark}')
		const node = (script) => spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, ...ownerEnv() } })
		const fast = node(${JSON.stringify(detach(''))})
		const keeper = node(${JSON.stringify(`${detach(', env: {}')}; ${stays}`)})
		const [[marked], [bare]] = await Promise.all([once(fast.stdout, 'data'), once(keeper.stdout, 'data')])
		refreshOwned()
		console.log(JSON.stringify({ marked: Number(marked), bare: Number(bare), keeper: keeper.pid }))
		${stays}`
	)
	process.kill(runner.pid, 'SIGKILL')
	process.kill(runner.keeper, 'SIGKILL')
	await gone([runner.pid, runner.keeper])
	assert.ok(alive(runner.marked) && alive(runner.bare), 'The detached processes did not outlive the runner.')
	const first = endOwned(file, 500)
	assert.deepEqual(
		[first.left, first.unproven.map((item) => item.pid), first.unknown],
		[[], [runner.bare], undefined]
	)
	await gone([runner.marked], 3000)
	assert.ok(alive(runner.bare) && existsSync(file), 'A process without the mark got a signal, or its record went.')
	process.kill(runner.bare, 'SIGKILL')
	await gone([runner.bare])
	assert.deepEqual(endOwned(file, 500), { left: [], unproven: [] })
	assert.equal(existsSync(file), false)
})

test('A list of processes that leaves out a process of the claim ends nothing and keeps the record — a record that goes while its process lives.', async ({
	t,
}) => {
	const folder = directory(t)
	const file = join(folder, 'owned', 'W1.1')
	const mark = newMark()
	const runner = await plain(
		t,
		`import { spawn } from 'node:child_process'
		import { startOwning, ownerEnv, refreshOwned } from ${JSON.stringify(processesModule)}
		startOwning(${JSON.stringify(file)}, '${mark}')
		const child = spawn(process.execPath, ['-e', '${stays}'], { stdio: 'ignore', env: { ...process.env, ...ownerEnv() } })
		setTimeout(() => {
			refreshOwned()
			console.log(JSON.stringify({ child: child.pid }))
		}, 300)
		${stays}`
	)
	process.kill(runner.pid, 'SIGKILL')
	await gone([runner.pid])
	// This ps gives each line of the real ps but the line of the child, and exits 0.
	const real = spawnSync('which', ['ps'], { encoding: 'utf8' }).stdout.trim()
	writeFileSync(join(folder, 'ps'), `#!/bin/sh\n${real} "$@" | grep -v "^ *${runner.child} "\n`, { mode: 0o755 })
	const path = process.env.PATH
	process.env.PATH = `${folder}:${path}`
	let partial: ReturnType<typeof endOwned>
	try {
		partial = endOwned(file, 500)
	} finally {
		process.env.PATH = path
	}
	assert.deepEqual([partial.left, partial.unproven], [[], []])
	assert.match(partial.unknown ?? '', new RegExp(`does not show ${runner.child}`))
	assert.ok(alive(runner.child) && existsSync(file), 'A partial list ended a process or removed the record.')
	assert.deepEqual(endOwned(file, 500), { left: [], unproven: [] })
	await gone([runner.child], 3000)
	assert.equal(existsSync(file), false)
})

test('A record for a claim that the work never had is reported and left: its processes get no signal — a planted record that ends a process.', async ({
	t,
}) => {
	const { workspace, run, ok, start, route } = await prepared(t, { rules: [rule], recorder: [note] })
	await route({ consumer: 'human' })
	const started = await start('b1')
	assert.equal((await ok('work', 'show', started.workId)).state, 'requested')
	const mark = newMark()
	const child = spawn(process.execPath, ['-e', stays], {
		stdio: 'ignore',
		env: { ...process.env, CHECKMATE_OWNER: mark },
	})
	killed(t, [child.pid!])
	const file = join(workspace, '.checkmate', 'tmp', 'owned', `${started.workId}.1`)
	mkdirSync(join(workspace, '.checkmate', 'tmp', 'owned'), { recursive: true })
	writeFileSync(file, JSON.stringify({ owner: mark, seen: [] }))
	const recovered = await run('work', 'recover')
	assert.equal(recovered.code, 0, recovered.output)
	assert.match(
		recovered.body.reasons.join(' '),
		/names claim 1 of work \S+, which does not exist\. Checkmate left the record/
	)
	assert.ok(alive(child.pid!) && existsSync(file), 'A record of no claim ended a process.')
})

test('A follow-up that the UI starts waits for the end of a test of the plan whose claim only the clock has expired: the expiry is stored and the old processes end first — a follow-up next to the tester of an expired claim.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], recorder: [question] })
	const { workspace, env, ok, start, route, host } = ready
	await route({ consumer: 'builtin', claimSeconds: 2 })
	const first = await start('b1')
	assert.equal((await ok('explore', 'wait', first.explorationId, '--timeout', '60')).state, 'completed')
	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	host.reply({ rules: [rule], tester: '!sleep' })
	// The calls of the first test are read here, so the next read gives the calls of the second test.
	host.called()
	const second = await start('b2')
	const { runner, testers } = await processes(ready, second.explorationId)
	killed(t, [runner, testers.a1])
	process.kill(runner, 'SIGSTOP')
	// A read shows the expiry and stores nothing.
	await until(
		async () => (await ok('work', 'show', second.workId)).pending === 'expire-claim',
		'The claim did not expire.'
	)
	assert.ok(alive(runner) && alive(testers.a1))
	host.reply({ recorder: [note] })
	// The review UI calls this function in its own process.
	const opened = openStore(workspace)
	t.after(() => closeStore(opened))
	const followed = startFollow(
		opened,
		'oracle',
		{ explorationId: first.explorationId, allow: [], claudeArgs: [] },
		env
	)
	assert.equal(followed.status, 'completed', followed.reasons.join(' '))
	assert.deepEqual([runner, testers.a1].filter(alive), [])
	assert.equal((await ok('work', 'show', second.workId)).pending, null)
	assert.equal((await ok('explore', 'wait', first.explorationId, '--timeout', '60')).follow, 'completed')
})

test('A runner that is killed during the record leaves a recorder and its host; the next start ends both before it requests the work — a replacement tester next to an orphaned recorder.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], recorder: '!sleep' })
	const { ok, query, start, route, host } = ready
	await route({ consumer: 'builtin', claimSeconds: 2 })
	const started = await start('b1')
	let recorderHost: number | undefined
	await until(() => {
		recorderHost ??= host.called().find((call) => call.role === 'recorder')?.pid
		return recorderHost !== undefined
	}, 'The controlled recorder did not start.')
	const listed = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout
	const recorder = Number(
		listed
			.split('\n')
			.find((line) => line.includes(` record ${started.explorationId} `))
			?.trim()
			.split(/\s+/)[0]
	)
	assert.ok(recorder > 1, 'The recorder process was not found.')
	const [supervisor] = await query(
		`SELECT detail FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'supervisor'`
	)
	const runner = JSON.parse(String(supervisor.detail)).pid as number
	killed(t, [runner, recorder, recorderHost!])
	process.kill(runner, 'SIGKILL')
	await gone([runner])
	assert.ok(alive(recorder) && alive(recorderHost!), 'The recorder did not outlive the runner.')
	await until(async () => (await ok('work', 'show', started.workId)).state === 'expired', 'The claim did not expire.')
	assert.equal((await ok('explore', 'status', started.explorationId)).state, 'interrupted')
	host.reply({ rules: [rule], recorder: [note] })
	const again = await start('b1')
	assert.deepEqual([recorder, recorderHost!].filter(alive), [])
	assert.equal(again.recorded, true)
	assert.equal((await ok('explore', 'wait', again.explorationId, '--timeout', '60')).state, 'completed')
})

test('A start for another plan ends no process of a live claim, and a second build of a plan with a running test is refused — a cleanup that ends the processes of another claim.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { run, ok, start } = ready
	const started = await start('b1')
	const { runner, testers } = await processes(ready, started.explorationId)
	killed(t, [runner, testers.a1])
	await ok('plan', 'open', 'other', '--target', 'shop', '--objective', 'Test the quote.', '--source', 'ticket.md')
	const other = await ok('explore', 'start', 'other', '--build', 'b1', '--level', 'smoke', '--allow', 'Read')
	const second = await processes(ready, other.explorationId)
	killed(t, [second.runner, second.testers.a1])
	assert.ok(alive(runner) && alive(testers.a1), 'The start of another plan ended a live claim.')
	assert.equal((await ok('work', 'show', started.workId)).state, 'claimed')
	const build = await run('explore', 'start', 'cart', '--build', 'b2', '--level', 'smoke', '--allow', 'Read')
	assert.equal(build.code, 1, build.output)
	assert.match(build.body.reasons.join(' '), /has a running test: work .* One test of a plan runs at a time/)
	await ok('work', 'cancel', other.workId, '--reason', 'Done.')
	await gone([second.runner, second.testers.a1])
	assert.ok(alive(runner) && alive(testers.a1), 'The cancel of one work ended the processes of another.')
	await ok('work', 'cancel', started.workId, '--reason', 'Done.')
	await gone([runner, testers.a1])
})

test('One plan runs one test at a time: a follow-up is refused while an exploration of the plan runs, and an exploration is refused while a follow-up runs — an exploration and a follow-up together on one plan.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], recorder: [question] })
	const { run, ok, start, host } = ready
	const first = await start('b1')
	assert.equal((await ok('explore', 'wait', first.explorationId, '--timeout', '60')).state, 'completed')
	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	// The record of the processes of a claim goes when the processes have ended.
	const ended = (workId: string) =>
		until(
			() => !existsSync(join(ready.workspace, '.checkmate', 'tmp', 'owned', `${workId}.1`)),
			`The processes of ${workId} did not end.`
		)
	const busy = /Plan cart has a running test: work (\S+)\. One test of a plan runs at a time/
	host.reply({ rules: [rule], tester: '!sleep' })
	const second = await start('b2')
	await testerStarted(host)
	const follow = await run('explore', 'follow', first.explorationId, '--allow', 'Read')
	assert.equal(follow.code, 1, follow.output)
	assert.equal(busy.exec(follow.body.reasons.join(' '))?.[1], second.workId)
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
	await ended(second.workId)

	host.reply({ recorder: '!sleep' })
	const followed = await ok('explore', 'follow', first.explorationId, '--allow', 'Read')
	const third = await run('explore', 'start', 'cart', '--build', 'b3', '--level', 'smoke', '--allow', 'Read')
	assert.equal(third.code, 1, third.output)
	assert.equal(busy.exec(third.body.reasons.join(' '))?.[1], followed.workId)
	await ok('work', 'cancel', followed.workId, '--reason', 'Done.')
	await ended(followed.workId)
})

test('A read ends no process. The recover command and a late stop end the processes of a claim that ended, and only those — a killed runner whose processes stay until the next test.', async ({
	t,
}) => {
	const ready = await prepared(t, { rules: [rule], tester: '!sleep' })
	const { run, ok, start, route } = ready
	await route({ consumer: 'builtin', claimSeconds: 2 })
	const expired = async (workId: string) =>
		until(async () => (await ok('work', 'show', workId)).state === 'expired', 'The claim did not expire.')

	const stopped = await start('b1')
	const first = await processes(ready, stopped.explorationId)
	killed(t, [first.runner, first.testers.a1])
	process.kill(first.runner, 'SIGKILL')
	await expired(stopped.workId)
	assert.equal((await ok('explore', 'status', stopped.explorationId)).state, 'interrupted')
	assert.ok(alive(first.testers.a1), 'A read ended a process.')
	// The stop is too late to change the exploration. It still ends the processes.
	const stop = await run('explore', 'stop', stopped.explorationId, '--reason', 'Late.')
	assert.equal(stop.code, 1, stop.output)
	assert.match(stop.body.reasons.join(' '), /is interrupted\. Only a running exploration can stop/)
	await gone([first.testers.a1], 3000)

	await ok('plan', 'open', 'other', '--target', 'shop', '--objective', 'Test the quote.', '--source', 'ticket.md')
	const other = await ok('explore', 'start', 'other', '--build', 'b1', '--level', 'smoke', '--allow', 'Read')
	const second = await processes(ready, other.explorationId)
	killed(t, [second.runner, second.testers.a1])
	// The claim is live: the recover command touches nothing.
	assert.deepEqual((await ok('work', 'recover')).lost, [])
	assert.ok(alive(second.runner) && alive(second.testers.a1), 'The recover command ended a live claim.')
	process.kill(second.runner, 'SIGKILL')
	await expired(other.workId)
	assert.ok(alive(second.testers.a1), 'A read ended a process.')
	assert.deepEqual((await ok('work', 'recover')).lost, [])
	await gone([second.testers.a1], 3000)
})

test('One process owns a cleanup command while it can still run: a second settler starts no second command and reports it, also when the command ignores its stop signal after its time limit — a cleanup command that runs twice.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const ran = join(workspace, 'ran.txt')
	const hook = join(workspace, 'hook.mjs')
	// The command ignores SIGTERM and stays for 4 seconds. Its time limit is 1 second.
	writeFileSync(
		hook,
		`import { appendFileSync } from 'node:fs'
		process.on('SIGTERM', () => {})
		appendFileSync(${JSON.stringify(ran)}, 'ran\\n')
		await new Promise((resolve) => setTimeout(resolve, 4000))`
	)
	const reset = { owner: 'checkmate', cleanup: [process.execPath, hook], timeoutSeconds: 1 }
	owe(opened, 'x-1', reset as Parameters<typeof owe>[2])
	const settle = `import { closeStore, openStore } from ${JSON.stringify(resolve('plugin/src/store.ts'))}
		import { settleCleanups } from ${JSON.stringify(resolve('plugin/src/resets.ts'))}
		import ${JSON.stringify(resolve('plugin/src/oracle.ts'))}
		const store = openStore(${JSON.stringify(workspace)})
		const failures = settleCleanups(store, ['x-1'])
		closeStore(store)
		console.log(JSON.stringify(failures))`
	const settler = () => {
		const child = spawn(process.execPath, ['--input-type=module', '-e', settle], {
			stdio: ['ignore', 'pipe', 'inherit'],
		})
		let output = ''
		child.stdout.on('data', (part) => (output += part))
		return once(child, 'close').then(() => JSON.parse(output) as string[])
	}
	const owner = settler()
	await until(() => existsSync(ran), 'The cleanup command did not start.')
	// While the command runs, and again after the time limit plus 1.5 seconds, while it still runs.
	const same = await settler()
	await new Promise((resolve) => setTimeout(resolve, 2500))
	const late = await settler()
	for (const failures of [same, late])
		assert.match(failures.join(' '), /^x-1: cleanup .* still runs: process \d+ runs it$/)
	assert.equal(readFileSync(ran, 'utf8'), 'ran\n')
	assert.equal(owedCleanups(opened).length, 1)
	await owner
	assert.equal(readFileSync(ran, 'utf8'), 'ran\n')
})

test('A cleanup that settles keeps a debt that another process added while its command ran — a stale list that erases the debt of a new test.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	// The cleanup command of x-1 adds the debt of x-2 from its own process, as a start of a new test does.
	const adds = join(workspace, 'adds.mjs')
	writeFileSync(
		adds,
		`import { DatabaseSync } from 'node:sqlite'
		const db = new DatabaseSync(${JSON.stringify(join(workspace, '.checkmate', 'checkmate.db'))})
		const owed = JSON.parse(db.prepare("SELECT value FROM meta WHERE key = 'cleanupOwed'").get().value)
		owed.push({ ...owed[0], id: 'x-2', command: ['false'] })
		db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('cleanupOwed', ?)").run(JSON.stringify(owed))`
	)
	const reset = { owner: 'checkmate', cleanup: [process.execPath, adds] } as Parameters<typeof owe>[2]
	owe(opened, 'x-1', reset)
	assert.deepEqual(settleCleanups(opened, ['x-1']), [])
	assert.deepEqual(
		owedCleanups(opened).map((item) => item.id),
		['x-2']
	)
	// Nothing to settle changes nothing.
	settleCleanups(opened, ['x-9'])
	assert.equal(owedCleanups(opened).length, 1)
})

test('A QA route to an external consumer needs no local host: a new test requests the work, and the exploration shows how the claim of the consumer ended — an expired external claim that still reads starting.', async ({
	t,
}) => {
	const { workspace, env, ok, query, route } = await prepared(t, { rules: [rule] })
	await route({ consumer: 'external', name: 'ci' })
	// No claude and no pi are on this PATH, and no harness is named.
	const bare = { ...env, PATH: '/usr/bin:/bin', CHECKMATE_HARNESS: undefined }
	const request = async (planId: string) => {
		const result = await command(workspace, bare, [
			'test',
			planId,
			'--source',
			'ticket.md',
			'--build',
			'b1',
			'--level',
			'smoke',
			'--mode',
			'exploratory',
		])
		assert.equal(result.code, 0, result.output)
		assert.deepEqual([result.body.recorded, result.body.runner, result.body.path], [true, null, 'consumer'])
		return result.body as { explorationId: string; workId: string }
	}
	const state = async (id: string) => {
		const shown = await ok('explore', 'status', id)
		return [shown.state, shown.reason]
	}
	const claim = async (workId: string, seconds: string) =>
		(await ok('work', 'claim', workId, '--consumer', 'ci', '--kind', 'external', '--seconds', seconds)).token

	const expired = await request('fresh')
	assert.deepEqual(await state(expired.explorationId), ['starting', null])
	await claim(expired.workId, '1')
	assert.deepEqual(await state(expired.explorationId), ['testing', null])
	await until(async () => (await ok('work', 'show', expired.workId)).state === 'expired', 'The claim did not expire.')
	assert.deepEqual(await state(expired.explorationId), [
		'interrupted',
		'The claim of the test expired: its consumer stopped before the end.',
	])
	const stop = await command(workspace, env, ['explore', 'stop', expired.explorationId, '--reason', 'Late.'])
	assert.equal(stop.code, 1, stop.output)
	assert.match(stop.body.reasons.join(' '), /is interrupted\. Only a running exploration can stop/)
	assert.equal((await ok('work', 'show', expired.workId)).state, 'expired')

	const failed = await request('fresh')
	const token = await claim(failed.workId, '60')
	await ok('work', 'fail', '--token', token, '--cause', 'tool_unavailable', '--reason', 'The browser did not start.')
	assert.deepEqual(await state(failed.explorationId), ['failed', 'The browser did not start.'])
	// The failed step of the exploration and the failure of the work are one transaction.
	const done = await query(
		`SELECT operation_id FROM exploration_events WHERE exploration_id = '${failed.explorationId}' AND step = 'done'`
	)
	const failure = await query(
		`SELECT operation_id FROM work_events WHERE work_id = '${failed.workId}' AND step = 'failed'`
	)
	assert.deepEqual(done, failure)
	assert.equal(done.length, 1)

	const cancelled = await request('fresh')
	await claim(cancelled.workId, '60')
	await ok('work', 'cancel', cancelled.workId, '--reason', 'Wrong build.')
	assert.deepEqual(await state(cancelled.explorationId), ['stopped', 'Stopped by oracle: Wrong build.'])
})

test('An external consumer gets the facts of the prepare command from its lease, and the harness of a claim is the one that the start fixed — a consumer that trusts a reset that did not run.', async ({
	t,
}) => {
	const { workspace, ok, query, start, route } = await prepared(t, { rules: [rule], tester: '!sleep' })
	const started = await start('b1')
	await route({ consumer: 'builtin', harness: 'pi' })
	const opened = openStore(workspace)
	t.after(() => closeStore(opened))
	const body = showWork(opened, started.workId).data.work as WorkBody
	assert.equal(launchHarness(opened, body), 'claude')
	await ok('work', 'cancel', started.workId, '--reason', 'Done.')

	writeFileSync(
		join(workspace, 'prepare.mjs'),
		"import { appendFileSync } from 'node:fs'\nappendFileSync('prepared.log', process.env.CHECKMATE_MARKER + '\\n')\nconsole.log('user=alice')\n"
	)
	await ok('setup', '--target', 'shop', '--reset', `${process.execPath} prepare.mjs`)
	await route({ consumer: 'external', name: 'ci' })
	const external = await start('b2')
	assert.equal(existsSync(join(workspace, 'prepared.log')), false, 'The start ran the prepare command.')
	const { token } = await ok('work', 'claim', external.workId, '--consumer', 'ci', '--kind', 'external')
	const lease = await ok('lease', 'request', '--token', token)
	assert.deepEqual([lease.lease, lease.facts], ['granted', 'user=alice'])
	assert.equal(readFileSync(join(workspace, 'prepared.log'), 'utf8'), `${lease.marker}\n`)
	const again = await ok('lease', 'request', '--token', token)
	assert.deepEqual([again.lease, again.facts, again.recorded], ['granted', 'user=alice', false])
	assert.equal(readFileSync(join(workspace, 'prepared.log'), 'utf8').split('\n').length, 2)
	const [stored] = await query(
		`SELECT e.detail FROM lease_events e JOIN leases l ON l.lease_id = e.lease_id WHERE l.work_id = '${external.workId}' AND e.step = 'prepared'`
	)
	assert.equal(JSON.parse(String(stored.detail)).facts, 'user=alice')
	assert.match(
		dataRules(workspace, { owner: 'checkmate', command: ['x'] }, 'M1')[0],
		/Checkmate resets the test data/
	)
	await ok('work', 'cancel', external.workId, '--reason', 'Done.')
})
