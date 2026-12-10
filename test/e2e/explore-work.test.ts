import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { TestContext } from '../context.ts'
import { test, type SeededContext } from './seeded-workspace.ts'
import { directory, store } from '../support.ts'
import { binary, queryRows } from './packed-cli.ts'
import { fakeClaude, type FakeReplies } from '../claude.ts'
import { actor, target } from '../support.ts'
import { event, openTest } from '../explorations.ts'
import { addEvent, explorationEvents, explorationWork, openExploration } from '../../plugin/src/explorations.ts'
import { closeStore, completed, execute, openStore, write } from '../../plugin/src/store.ts'
import { openPlan } from '../../plugin/src/plans.ts'
import { startFollow, workItems } from '../../plugin/src/explorers.ts'
import { workSteps } from '../../plugin/src/work.ts'
import { endOwned } from '../../plugin/src/processes.ts'
import { hookChildArgs, owe, owedCleanups, settleCleanups } from '../../plugin/src/resets.ts'
import { defaultClaimSeconds, defaultServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'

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
async function prepared(t: SeededContext, replies: FakeReplies) {
	const workspace = directory(t)
	const ticket = 'The promotion quote is 240 PLN.\n'
	writeFileSync(join(workspace, 'ticket.md'), ticket)
	const host = fakeClaude(t, replies)
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = (...args: string[]) => command(workspace, env, args)
	const ok = async (...args: string[]) => {
		const result = await run(...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const query = (sql: string) => queryRows(workspace, sql) as Row[]
	await t.seed(workspace, ['explore'], async (seed, url) => {
		writeFileSync(join(seed, 'ticket.md'), ticket)
		const setup = await command(seed, env, [
			'setup',
			'--url',
			url,
			'--target',
			'shop',
			'--data',
			'environment',
			'--policy',
			'The test fixture keeps no records.',
		])
		assert.equal(setup.code, 0, setup.output)
		const plan = await command(seed, env, [
			'plan',
			'open',
			'cart',
			'--target',
			'shop',
			'--objective',
			'Test the quote.',
			'--source',
			'ticket.md',
		])
		assert.equal(plan.code, 0, plan.output)
	})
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
	const rows = workEvents(
		await query(
			`SELECT step, who, detail, operation_id FROM work_events WHERE work_id = '${started.workId}' ORDER BY rowid`
		)
	)
	// One log: the steps of the exploration are rows of its work, next to the steps of the work.
	assert.deepEqual(
		rows
			.filter((event) => !workSteps.includes(event.step))
			.map((event) => event.step)
			.slice(0, 2),
		['start', 'supervisor']
	)
	const events = rows.filter((event) => workSteps.includes(event.step))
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
		`SELECT status, operation_id FROM exploration_steps WHERE exploration_id = '${started.explorationId}' AND step = 'done'`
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
		"SELECT (SELECT count(*) FROM explorations) AS explorations, (SELECT count(*) FROM work WHERE type LIKE 'qa.%') AS works, (SELECT count(*) FROM exploration_steps WHERE step = 'supervisor') AS supervisors, (SELECT count(*) FROM operations WHERE command = 'work claim') AS claims"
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
		`SELECT operation_id FROM exploration_steps WHERE exploration_id = '${started.explorationId}' AND step = 'stop'`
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

test('A failed exploration turn publishes findings on both sides of a tool error', async ({ t }) => {
	const { env, start, ok } = await prepared(t, { rules: [rule] })
	const replay = join(directory(t), 'replay.mjs')
	writeFileSync(
		replay,
		`
		import { spawnSync } from 'node:child_process'
		import { appendFileSync } from 'node:fs'
		import { join } from 'node:path'
		export function replay(role) {
			if (role === 'recorder') return [{ kind: 'note', text: 'Recovered from the session.' }]
			const log = (entry) => appendFileSync(join(process.env.PLAYWRIGHT_MCP_OUTPUT_DIR, 'findings.jsonl'),
				JSON.stringify(entry) + '\\n')
			log({ kind: 'observation', saw: 'The first panel opened.' })
			const tool = spawnSync(process.execPath, ['-e', 'console.error("Control is no longer available"); process.exit(1)'],
				{ encoding: 'utf8' })
			log({ kind: 'note', area: 'Unchecked', text: 'The optional switch could not be checked. ' + tool.stderr.trim() })
			log({ kind: 'observation', saw: 'The second panel opened.' })
			throw Error(tool.stderr.trim())
		}
	`
	)
	Object.assign(env, { FAKE_CLAUDE_REPLAY: replay })
	const started = await start('b1')
	const receipt = await ok('work', 'wait', started.workId, '--timeout', '60')
	assert.equal(receipt.entries, 4)
	assert.equal(receipt.unchecked[0], 'The optional switch could not be checked. Control is no longer available')
	assert.match(receipt.reasons[1], /Control is no longer available/)
	const shown = await ok('explore', 'show', started.explorationId)
	assert.equal(shown.state, 'completed')
	assert.deepEqual(
		shown.observationEntries.map(({ saw }: { saw: string }) => saw),
		['The first panel opened.', 'The second panel opened.']
	)
	assert.equal(shown.notes[1].text, 'Recovered from the session.')
	const exported = await ok('export', 'exploration', started.explorationId, '--format', 'md')
	assert.match(exported.content, /The first panel opened/)
	assert.match(exported.content, /The second panel opened/)
	assert.match(exported.content, /The optional switch could not be checked/)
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
		`SELECT status, detail, operation_id FROM exploration_steps WHERE exploration_id = '${started.explorationId}' AND step = 'followed'`
	)
	const [result] = await query(
		`SELECT operation_id FROM work_events WHERE work_id = '${replies[0].workId}' AND step = 'result'`
	)
	assert.deepEqual([followed.status, followed.operation_id], ['completed', result.operation_id])
	assert.equal(JSON.parse(String(followed.detail)).recorded, 1)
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

// Stops a process at a time when it holds no write lock of the workspace. A process that is stopped inside a
// write keeps every other command waiting for the lock, also a read: each command opens the store with it.
async function stopOutsideWrite(workspace: string, pid: number) {
	for (;;) {
		process.kill(pid, 'SIGSTOP')
		while (!spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).stdout.startsWith('T'))
			await new Promise((resolve) => setTimeout(resolve, 10))
		if (writeLockFree(workspace)) return
		process.kill(pid, 'SIGCONT')
		await new Promise((resolve) => setTimeout(resolve, 20))
	}
}

function writeLockFree(workspace: string) {
	const db = new DatabaseSync(join(workspace, '.checkmate', 'checkmate.db'))
	try {
		db.exec('PRAGMA busy_timeout = 0')
		db.exec('BEGIN IMMEDIATE')
		db.exec('ROLLBACK')
		return true
	} catch {
		return false
	} finally {
		db.close()
	}
}

type Testing = Awaited<ReturnType<typeof prepared>>

// Waits for the testers on the condition, not on a time: a loaded machine starts them late. The wait ends
// early only when the work of the exploration ends first.
async function processes({ query, host }: Testing, explorationId: string, testers = 1) {
	// host.called() gives the calls since its last read, so the count adds up.
	let calls = 0
	const ended = () =>
		query(
			`SELECT e.step, e.detail FROM work w JOIN work_events e ON e.work_id = w.work_id
			WHERE w.body ->> '$.input.explorationId' = '${explorationId}'
			AND e.step IN ('result', 'failed', 'expired', 'cancelled')`
		)[0]
	while (calls < testers && !ended()) {
		calls += host.called().filter((call) => call.role === 'tester').length
		await new Promise((resolve) => setTimeout(resolve, 200))
	}
	calls += host.called().filter((call) => call.role === 'tester').length
	assert.equal(calls, testers, `The controlled testers did not start: ${JSON.stringify(ended())}`)
	const rows = await query(
		`SELECT step, explorer, detail FROM exploration_steps WHERE exploration_id = '${explorationId}' AND step IN ('supervisor', 'child') ORDER BY position`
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
			`SELECT count(*) AS n FROM exploration_steps WHERE exploration_id = '${explorationId}' AND step = 'stop' AND explorer IS NULL`
		)
	)[0].n
}

async function written(query: Testing['query'], explorationId: string, workId: string) {
	return (
		await query(
			`SELECT (SELECT count(*) FROM exploration_steps WHERE exploration_id = '${explorationId}') AS events, (SELECT count(*) FROM journal_entries) AS entries, (SELECT count(*) FROM work_events WHERE work_id = '${workId}') AS work`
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
	await stopOutsideWrite(ready.workspace, runner)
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
	await stopOutsideWrite(ready.workspace, runner)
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
	const recorder = Number(
		spawnSync('ps', ['-o', 'ppid=', '-p', String(recorderHost)], { encoding: 'utf8' }).stdout.trim()
	)
	assert.ok(recorder > 1, 'The recorder process was not found.')
	const [supervisor] = await query(
		`SELECT detail FROM exploration_steps WHERE exploration_id = '${started.explorationId}' AND step = 'supervisor'`
	)
	const runner = JSON.parse(String(supervisor.detail)).pid as number
	killed(t, [runner, recorder, recorderHost!])
	await ok('work', 'cancel', started.workId, '--reason', 'Wrong build.')
	const [child, grandchild, exited] = await gone([recorder, recorderHost!, runner])
	assert.ok(child <= exited && grandchild <= exited, 'The runner exited before the recorder was gone.')
	assert.equal((await ok('explore', 'status', started.explorationId)).state, 'stopped')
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
		`SELECT operation_id FROM exploration_steps WHERE exploration_id = '${started.explorationId}' AND step = 'stop' AND explorer IS NULL`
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
	await route({ consumer: 'builtin', claimSeconds: 8 })
	const started = await start('b1')
	const { runner, testers } = await processes(ready, started.explorationId)
	killed(t, [runner, testers.a1])
	const beats = () =>
		query(
			`SELECT at FROM work_events WHERE work_id = '${started.workId}' AND step = 'progress' AND json_array_length(detail, '$.items') = 0 ORDER BY rowid`
		).map((row) => Date.parse(String(row.at)))
	// Wait on the heartbeats, not on a time. A renewal every quarter, 2 s, keeps each gap under half the claim
	// also on a loaded machine; a renewal near the end of the claim does not.
	const first = beats().length
	await until(() => beats().length >= first + 3, 'The runner sent no heartbeat.', 120000)
	const gaps = beats()
		.slice(first)
		.map((at, index, all) => (index ? at - all[index - 1] : 0))
		.slice(1)
	assert.ok(
		gaps.every((gap) => gap < 4000),
		`Heartbeat gaps: ${gaps.join(', ')} ms`
	)
	const shown = await ok('work', 'show', started.workId)
	assert.equal(shown.state, 'claimed')
	assert.equal(shown.events[1].detail.claimSeconds, 8)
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
	const file = join(workspace, '.checkmate', 'runtime', 'owned', `${started.workId}.1`)
	mkdirSync(join(workspace, '.checkmate', 'runtime', 'owned'), { recursive: true })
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
	await stopOutsideWrite(ready.workspace, runner)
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

test('A bounded cleanup ends a command that ignores SIGTERM, and a second settler cannot run it while its owner is alive.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const ran = join(workspace, 'ran.txt')
	const timedOut = join(workspace, 'timed-out')
	const pid = join(workspace, 'cleanup.pid')
	// A shell sets its trap at once. A node hook sets its handler only after node starts, which can take longer
	// than the time limit on a loaded machine: the signal then ends the hook instead of being ignored.
	const hook = `trap 'touch "$1"' TERM; echo $$ > "$3"; echo ran >> "$2"; while :; do sleep 0.05; done`
	const reset = {
		owner: 'checkmate',
		cleanup: ['/bin/sh', '-c', hook, 'hook', timedOut, ran, pid],
		timeoutSeconds: 1,
	}
	owe(opened, 'x-1', reset as Parameters<typeof owe>[2], 'lease-1')
	const settle = `import { closeStore, openStore } from ${JSON.stringify(resolve('plugin/src/store.ts'))}
		import { settleCleanups } from ${JSON.stringify(resolve('plugin/src/resets.ts'))}
		import ${JSON.stringify(resolve('plugin/src/oracle.ts'))}
		const store = openStore(${JSON.stringify(workspace)})
		const failures = settleCleanups(store, ['x-1'])
		closeStore(store)
		console.log(JSON.stringify(failures))`
	const child = spawn(process.execPath, ['--input-type=module', '-e', settle], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_TEST_HOOK_GRACE_MS: '100' },
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	let output = ''
	child.stdout.on('data', (part) => (output += part))
	const owner = once(child, 'close')
	try {
		await until(() => existsSync(ran), 'The cleanup command did not start.')
		const failures = settleCleanups(opened, ['x-1'])
		assert.match(failures.join(' '), /^x-1: cleanup .* still runs: process \d+ runs it$/)
		await until(() => child.exitCode !== null, 'The cleanup did not return after its time limit.', 12000)
		const [code] = await owner
		assert.equal(code, 0)
		assert.ok(existsSync(timedOut), 'The cleanup command did not receive SIGTERM.')
		assert.match(output, /timed out after 1 seconds/)
		assert.equal(alive(Number(readFileSync(pid, 'utf8'))), false)
		assert.equal(owedCleanups(opened).length, 1)
	} finally {
		if (existsSync(pid)) {
			const running = Number(readFileSync(pid, 'utf8'))
			if (alive(running)) process.kill(running, 'SIGKILL')
		}
		await owner
	}
	assert.equal(readFileSync(ran, 'utf8'), 'ran\n')
})

test('A delayed cleanup helper skips a debt that recovery settled after its original owner died.', ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const command = ['/bin/sh', '-c', 'echo ran >> cleaned.log']
	const leaseId = 'lease-1'
	const token = 'orphan'
	owe(opened, 'x-1', { owner: 'checkmate', cleanup: command } as Parameters<typeof owe>[2], leaseId)
	const [debt] = owedCleanups(opened)
	execute(
		opened,
		"INSERT OR REPLACE INTO meta (key, value) VALUES ('cleanupOwed', ?)",
		JSON.stringify([{ ...debt, settling: { token, pid: 0, born: null } }])
	)
	assert.deepEqual(settleCleanups(opened, ['x-1']), [])
	assert.deepEqual(owedCleanups(opened), [])
	const stale = spawnSync(process.execPath, [binary, ...hookChildArgs], {
		cwd: workspace,
		encoding: 'utf8',
		input: JSON.stringify({
			phase: 'cleanup',
			workspace,
			command,
			marker: debt.marker,
			seconds: 1,
			token,
			leaseId,
		}),
	})
	assert.equal(stale.status, 0, stale.stderr)
	assert.equal(readFileSync(join(workspace, 'cleaned.log'), 'utf8'), 'ran\n')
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
		owed.push({ ...owed[0], id: 'x-2', leaseId: 'lease-2', command: ['false'] })
		db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('cleanupOwed', ?)").run(JSON.stringify(owed))`
	)
	const reset = { owner: 'checkmate', cleanup: [process.execPath, adds] } as Parameters<typeof owe>[2]
	owe(opened, 'x-1', reset, 'lease-1')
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
		`SELECT operation_id FROM exploration_steps WHERE exploration_id = '${failed.explorationId}' AND step = 'done'`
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

test('The events of an exploration are record steps in the log of its work: no other event table, no record step with the name of a work step, and no record with no work, and the files, stray, and stop entries give work items — an exploration that logs apart from its work.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	openPlan(opened, actor, {
		planId: 'p',
		target: 'checkout-local@1',
		request: { objective: 'Test the quote.', context: { sources: ['ticket.md'] } },
	})
	openExploration(opened, actor, { planId: 'p', build: 'b1', explorationId: 'x-0' })
	const tables = opened.db
		.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%events' ORDER BY name")
		.all()
		.map((row) => row.name)
	assert.deepEqual(tables, ['lease_events', 'work_events'])
	assert.throws(() => event(opened, 'x-0', { step: 'supervisor' }), /Exploration x-0 has no work/)
	closeStore(opened)
	const recorded = await command(workspace, process.env, [
		'record',
		'x-0',
		'--explorer',
		'a1',
		'--session',
		'00000000-0000-4000-8000-000000000000',
	])
	assert.equal(recorded.code, 1, recorded.output)
	assert.match(recorded.output, /Unknown command: record/i)
	const again = store(t, workspace)
	assert.deepEqual(explorationEvents(again, 'x-0'), [])
	openTest(again, 'p', 'x-1', 'b2')
	const workId = explorationWork(again, 'x-1')!
	for (const step of workSteps)
		assert.throws(
			() =>
				write(again, { actor, command: 'explore event', subject: 'x-1', input: { step } }, (id, at) => {
					addEvent(again, 'x-1', { step, explorer: null, status: 'completed', detail: {} }, id, at)
					return { reply: completed('x-1'), subjects: [] }
				}),
			new RegExp(`${step} is a step of the work, not a record step`)
		)
	assert.deepEqual(
		again.db
			.prepare('SELECT DISTINCT work_id FROM work_events WHERE step IN (?, ?)')
			.all('start', 'supervisor')
			.map((row) => row.work_id),
		[workId]
	)
	const item = (step: string, detail: Record<string, unknown> = {}) =>
		workItems({ step, explorer: 'a1', status: 'completed', detail })
	assert.deepEqual(item('files', { files: [{ name: 'report.md' }, { name: 'plan.md' }] }), [
		{ kind: 'activity', who: 'a1', text: 'Kept report.md, plan.md.' },
	])
	assert.deepEqual(item('stray', { names: ['browser-data'] }), [
		{ kind: 'activity', who: 'a1', text: 'New top-level files in the workspace: browser-data.' },
	])
	assert.deepEqual(item('stop'), [{ kind: 'step', step: 'stop', who: 'a1', status: 'skipped' }])
})

test('An external follow-up with a reason and no entries leaves its answers available to test', async ({ t }) => {
	const { workspace, env, ok, route, start } = await prepared(t, { rules: [rule], recorder: [question] })
	const { explorationId } = await start('b1')
	assert.equal((await ok('explore', 'wait', explorationId, '--timeout', '60')).state, 'completed')
	const [asked] = (await ok('status', 'cart')).questions
	await ok(
		'gap',
		'answer',
		'cart',
		asked.id,
		'--kind',
		'accept_assumption',
		'--value',
		'Yes.',
		'--rationale',
		'Pricing policy.'
	)
	await route({ consumer: 'external', name: 'ci' })
	const { workId } = await ok('explore', 'follow', explorationId)
	const { token } = await ok('work', 'claim', workId, '--consumer', 'ci')
	const finish = await command(
		workspace,
		env,
		['work', 'finish', '--token', token, '--reply'],
		JSON.stringify({ reason: 'The site was unavailable.' })
	)
	assert.equal(finish.code, 0, finish.output)
	assert.notEqual((await ok('explore', 'follow', explorationId)).workId, workId)
})

test('External work usage appears in the exploration and plan costs', async ({ t }) => {
	const { workspace, env, ok, route } = await prepared(t, { rules: [rule] })
	await route({ consumer: 'external', name: 'ci' })
	const { explorationId, workId } = await ok(
		'test',
		'fresh',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--level',
		'smoke'
	)
	const { token } = await ok('work', 'claim', workId, '--consumer', 'ci')
	const report = await command(
		workspace,
		env,
		['work', 'report', '--token', token, '--seq', '1', '--items'],
		JSON.stringify([{ kind: 'usage', costUsd: 0.125 }])
	)
	assert.equal(report.code, 0, report.output)
	assert.equal((await ok('explore', 'status', explorationId)).costUsd, 0.125)
	const listed = await ok('plan', 'list')
	assert.equal(listed.plans.find((plan: { planId: string }) => plan.planId === 'fresh').costUsd, 0.125)
})

test('Explore again keeps the preceding exploration tool and host arguments', async ({ t }) => {
	const { workspace, env, ok, query, start } = await prepared(t, { rules: [rule], recorder: [question] })
	const settings = await command(
		workspace,
		env,
		['services', 'save'],
		JSON.stringify({
			...defaultServices,
			next: { ...defaultServices.next, exploreAgain: { on: true, maxExplorations: 2 } },
		})
	)
	assert.equal(settings.code, 0, settings.output)
	const first = await start('b1', '--claude-arg=--model', '--claude-arg=fixture-model')
	await ok('work', 'wait', first.workId, '--timeout', '60')
	const launches = (await query("SELECT detail FROM exploration_steps WHERE step = 'start' ORDER BY position")).map(
		({ detail }) => JSON.parse(String(detail))
	)
	assert.equal(launches.length, 2)
	assert.deepEqual(launches[1].allow, launches[0].allow)
	assert.deepEqual(launches[1].context.claudeArgs, ['--model', 'fixture-model'])
	const [next] = await query(`SELECT work_id FROM work WHERE cause = '${first.workId}' AND type = 'qa.explore'`)
	await ok('work', 'wait', String(next.work_id), '--timeout', '60')
})
