import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from '../context.ts'
import { directory, endProcessesIn, root } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fixture } from '../fixture.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'

type Row = Record<string, string | number | null>

const planBody = {
	requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' }],
	tests: [
		{
			id: 'T1',
			title: 'Quote',
			requirementIds: ['R1'],
			capability: 'http',
			operations: ['read_catalog'],
			dependsOn: [],
			preconditions: [],
			action: 'Read the quote.',
			assertions: [
				{
					id: 'A1',
					check: 'The quote is 240.',
					checkKind: 'deterministic',
					observe: 'the quote',
					expected: '240',
				},
			],
		},
	],
	gaps: [],
}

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

// A workspace with a target on a local fixture and an opened plan. The workers are the fake host qa-host.mjs.
async function prepared(t: TestContext) {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240.\n')
	const app = await fixture()
	t.after(() => app.close())
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	copyFileSync(join(root, 'test/e2e/qa-host.mjs'), join(bin, 'claude'))
	chmodSync(join(bin, 'claude'), 0o755)
	const log = join(directory(t), 'workers.jsonl')
	const pidFile = join(directory(t), 'worker.pid')
	const env: NodeJS.ProcessEnv = {
		...process.env,
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'claude',
		QA_LOG: log,
		QA_PID: pidFile,
	}
	const run = (args: string[], input = '', extra: NodeJS.ProcessEnv = {}) =>
		command(workspace, { ...env, ...extra }, args, input)
	const ok = async (args: string[], input = '', extra: NodeJS.ProcessEnv = {}) => {
		const result = await run(args, input, extra)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const query = async (sql: string) => (await ok(['query', sql])).rows as Row[]
	const route = (qa: Services['qa']) => ok(['services', 'save'], JSON.stringify({ ...defaultServices, qa }))
	// A plan with one approved test and a begun run of it, written by the person, not by a work.
	const runReady = async () => {
		await ok(['plan', 'save', 'ticket'], JSON.stringify(planBody))
		await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run it.'])
		await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'b1', '--tests', 'T1'])
	}
	// The worker that sleeps: its process ID, once it runs.
	const sleeper = async () => {
		const deadline = Date.now() + 30000
		while (!existsSync(pidFile) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 50))
		assert(existsSync(pidFile), 'The worker did not start.')
		const pid = Number(readFileSync(pidFile, 'utf8'))
		rmSync(pidFile)
		return pid
	}
	const workers = () =>
		existsSync(log)
			? readFileSync(log, 'utf8')
					.trim()
					.split('\n')
					.map((line) => JSON.parse(line) as { role: string; work: string })
			: []
	await ok(['setup', '--url', app.baseUrl, '--target', 'shop', '--operations', 'read_catalog'])
	await ok([
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md',
	])
	return { workspace, env, run, ok, query, route, runReady, sleeper, workers }
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

async function ended(pid: number) {
	const deadline = Date.now() + 20000
	while (alive(pid) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 100))
	return !alive(pid)
}

// The operations that the work wrote between its claim and its end.
async function underClaim(query: (sql: string) => Promise<Row[]>, workId: string) {
	return query(
		`SELECT o.command, o.work_id FROM operations o WHERE o.rowid > (SELECT p.rowid FROM operations p JOIN work_events e ON e.operation_id = p.id WHERE e.work_id = '${workId}' AND e.step = 'claimed')
			AND o.rowid < (SELECT p.rowid FROM operations p JOIN work_events e ON e.operation_id = p.id WHERE e.work_id = '${workId}' AND e.step = 'result') ORDER BY o.rowid`
	)
}

test('Q1: each write of a qa.plan and a qa.execute work is under its claim, and a write with the token of a cancelled work is refused and writes nothing.', async ({
	t,
}) => {
	const { ok, run, query, sleeper, workers } = await prepared(t)
	const planned = await ok(['qa', 'plan', 'ticket', '--build', 'b1', '--wait', '60'])
	assert.equal(planned.status, 'completed', JSON.stringify(planned))
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run it.'])
	await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'b1', '--tests', 'T1'])
	const executed = await ok(['qa', 'execute', 'run-1', '--wait', '60'])
	assert.deepEqual([executed.status, executed.completion], ['completed', 'completed'], JSON.stringify(executed))
	for (const [work, commands] of [
		[planned.workId, ['plan save']],
		[executed.workId, ['run check', 'run close']],
	] as const) {
		const rows = await underClaim(query, work)
		for (const name of commands)
			assert.ok(
				rows.some((row) => row.command === name),
				`${name} is not between the claim and the end of ${work}: ${JSON.stringify(rows)}`
			)
		assert.deepEqual([...new Set(rows.map((row) => row.work_id))], [work], JSON.stringify(rows))
	}
	const [finish] = await query(
		"SELECT o.command, o.work_id FROM results r JOIN operations o ON o.id = r.operation_id WHERE r.run_id = 'run-1'"
	)
	assert.deepEqual(finish, { command: 'work finish', work_id: executed.workId })
	// A worker that still has its token after the cancel of its work cannot write.
	await ok(['run', 'begin', 'run-2', 'ticket@1', '--build', 'b2', '--tests', 'T1'])
	const requested = await ok(['qa', 'execute', 'run-2'], '', { QA_MODE: 'sleep' })
	const pid = await sleeper()
	const token = workers().findLast((worker) => worker.role === 'execute')!.work
	await ok(['work', 'cancel', requested.workId, '--reason', 'Wrong build.'])
	const [before] = await query('SELECT count(*) AS n FROM operations')
	const late = await run(['run', 'check', 'run-2', 'T1', 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200', {
		CHECKMATE_WORK: token,
	})
	assert.equal(late.code, 1, late.output)
	assert.match(late.output, /is not live: cancelled/)
	const [after] = await query('SELECT count(*) AS n FROM operations')
	assert.equal(after.n, before.n)
	assert.deepEqual(await query("SELECT * FROM assertion_results WHERE run_id = 'run-2'"), [])
	assert.ok(await ended(pid), 'The worker of the cancelled work still runs.')
})

test('Q2: a worker that says completed and saved nothing fails its work as refused, and a plan save outside the work does not let the work finish.', async ({
	t,
}) => {
	const { ok, run, query, route } = await prepared(t)
	const liar = await run(['qa', 'plan', 'ticket', '--build', 'b1', '--wait', '60'], '', { QA_MODE: 'lie' })
	assert.equal(liar.code, 1, liar.output)
	assert.deepEqual([liar.body.status, liar.body.state, liar.body.cause], ['operational_error', 'failed', 'refused'])
	assert.match(liar.body.reasons.join(' '), /No plan save for ticket is recorded under work /)
	assert.deepEqual(await query('SELECT plan_id FROM plan_revisions'), [])
	// A person claims the work. A save under no work is not a save of this work.
	await route({ consumer: 'human' })
	const requested = await ok(['qa', 'plan', 'ticket', '--build', 'b1'])
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
	await ok(['plan', 'save', 'ticket'], JSON.stringify(planBody))
	const finish = await run(['work', 'finish'], '', { CHECKMATE_WORK: claimed.token })
	assert.equal(finish.code, 1, finish.output)
	assert.match(finish.output, new RegExp(`No plan save for ticket is recorded under work ${requested.workId}`))
	assert.equal((await ok(['work', 'show', requested.workId])).state, 'claimed')
})

test('Q3: a request for a route that is not built in fixes no launch and starts no runner, and the built-in consumer never runs it; a built-in request reserves its runner.', async ({
	t,
}) => {
	const { workspace, ok, run, query, route, runReady } = await prepared(t)
	await runReady()
	const runners = join(workspace, '.checkmate', 'tmp', 'runners')
	const markers = () => (existsSync(runners) ? readdirSync(runners) : [])
	for (const consumer of ['human', 'external'] as const) {
		await route(consumer === 'human' ? { consumer } : { consumer, name: 'bot' })
		const allowed = await run(['qa', 'execute', 'run-1', '--allow', 'Read'])
		assert.equal(allowed.code, 1, allowed.output)
		assert.match(allowed.output, new RegExp(`goes to the ${consumer} consumer\\. --allow`))
	}
	const requested = await ok(['qa', 'execute', 'run-1'])
	assert.deepEqual(
		[requested.recorded, requested.route, requested.runner, requested.next],
		[true, 'external', null, [`checkmate work show ${requested.workId}`]]
	)
	const [work] = await query(`SELECT body FROM work WHERE work_id = '${requested.workId}'`)
	assert.deepEqual(JSON.parse(String(work.body)).input, { runId: 'run-1', attempt: 1 })
	assert.deepEqual(markers(), [])
	await route({ consumer: 'builtin' })
	const refused = await run(['work', 'run', requested.workId])
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.output, /was requested for a consumer that is not built in/)
	assert.equal((await ok(['work', 'show', requested.workId])).state, 'requested')
	await ok(['work', 'cancel', requested.workId, '--reason', 'Request it again.'])
	// Built in: the request fixes the launch and reserves the runner of attempt 0.
	const builtin = await ok(['qa', 'execute', 'run-1', '--allow', 'Read', '--allow', 'Bash'], '', { QA_MODE: 'sleep' })
	assert.deepEqual([builtin.recorded, builtin.route, builtin.runner], [true, 'builtin', 'started'])
	assert.deepEqual(markers(), [`${builtin.workId}.0`])
	const [stored] = await query(`SELECT body FROM work WHERE work_id = '${builtin.workId}'`)
	assert.deepEqual(JSON.parse(String(stored.body)).input.launch, {
		harness: 'claude',
		allow: ['Read', 'Bash'],
		claudeArgs: [],
		nativeTools: false,
	})
	await ok(['work', 'cancel', builtin.workId, '--reason', 'Done.'])
})

test('Q3: with no --allow, a Claude worker gets the tester rules of the workspace.', async ({ t }) => {
	const { ok, query, runReady } = await prepared(t)
	await runReady()
	const requested = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	const [stored] = await query(`SELECT body FROM work WHERE work_id = '${requested.workId}'`)
	const { allow } = JSON.parse(String(stored.body)).input.launch as { allow: string[] }
	for (const rule of ['Read', 'Bash']) assert.ok(allow.includes(rule), JSON.stringify(allow))
	await ok(['work', 'cancel', requested.workId, '--reason', 'Done.'])
})

test('Q4: a second request for the same subject returns the open work and starts no second runner.', async ({ t }) => {
	const { workspace, ok, query, runReady, sleeper } = await prepared(t)
	await runReady()
	const first = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	await sleeper()
	const second = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	assert.deepEqual([second.workId, second.recorded, second.runner], [first.workId, false, null])
	assert.deepEqual(readdirSync(join(workspace, '.checkmate', 'tmp', 'runners')), [`${first.workId}.0`])
	const [counts] = await query(
		"SELECT (SELECT count(*) FROM work WHERE type = 'qa.execute') AS works, (SELECT count(*) FROM work_events WHERE step = 'claimed') AS claims"
	)
	assert.deepEqual(counts, { works: 1, claims: 1 })
	await ok(['work', 'cancel', first.workId, '--reason', 'Done.'])
})

test('Q5: a person finishes qa.execute through the CLI — a finish with an open test is refused and keeps the claim, and the accepted finish writes the run result and the result event in one operation.', async ({
	t,
}) => {
	const { ok, run, query, route, runReady } = await prepared(t)
	await runReady()
	await route({ consumer: 'human' })
	const requested = await ok(['qa', 'execute', 'run-1'])
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
	const token = { CHECKMATE_WORK: claimed.token }
	await ok(['run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200: 240', token)
	const count = async () =>
		(
			await query(
				`SELECT (SELECT count(*) FROM work_events WHERE work_id = '${requested.workId}') AS events, (SELECT count(*) FROM results) AS results, (SELECT count(*) FROM operations WHERE status = 'completed') AS writes`
			)
		)[0]
	const before = await count()
	const early = await run(['work', 'finish'], '', token)
	assert.equal(early.code, 1, early.output)
	assert.match(early.output, /Run run-1 has selected tests with no outcome: T1\./)
	assert.deepEqual(await count(), before)
	assert.equal((await ok(['work', 'show', requested.workId])).state, 'claimed')
	await ok(['run', 'close', 'run-1', 'T1'], '', token)
	const finished = await ok(['work', 'finish'], '', token)
	assert.equal(finished.state, 'result')
	const [result] = await query(
		`SELECT r.operation_id AS run, e.operation_id AS work FROM results r, work_events e WHERE r.run_id = 'run-1' AND e.work_id = '${requested.workId}' AND e.step = 'result'`
	)
	assert.equal(result.run, result.work)
	const [operation] = await query(`SELECT command, work_id FROM operations WHERE id = '${result.run}'`)
	assert.deepEqual(operation, { command: 'work finish', work_id: requested.workId })
	const waited = await ok(['work', 'wait', requested.workId, '--timeout', '5'])
	assert.deepEqual([waited.status, waited.completion, waited.runId], ['completed', 'completed', 'run-1'])
	// A person reports no tool session, so the cleanup takes the default.
	const [body] = await query("SELECT json_extract(body, '$.cleanup') AS cleanup FROM results WHERE run_id = 'run-1'")
	assert.deepEqual(JSON.parse(String(body.cleanup)), {
		status: 'not_applicable',
		reason: 'The consumer reported no tool session.',
	})
	assert.ok((await ok(['run', 'show', 'run-1'])).result, 'The run has no result.')
})

test('Q6 and Q7: a cancel ends the worker of a built-in qa.execute and leaves the run open for a resume; an expired claim ends the work with no second attempt.', async ({
	t,
}) => {
	const { workspace, ok, run, query, route, runReady, sleeper } = await prepared(t)
	await runReady()
	const requested = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	const pid = await sleeper()
	await ok(['work', 'cancel', requested.workId, '--reason', 'Wrong build.'])
	assert.ok(await ended(pid), 'The worker of the cancelled work still runs.')
	const waited = await run(['work', 'wait', requested.workId, '--timeout', '30'])
	assert.deepEqual([waited.code, waited.body.status], [1, 'interrupted'], waited.output)
	assert.deepEqual(await query("SELECT run_id FROM results WHERE run_id = 'run-1'"), [])
	assert.equal((await ok(['run', 'resume', 'run-1'])).attempt, 2)
	const again = await ok(['qa', 'execute', 'run-1', '--wait', '60'])
	assert.deepEqual([again.status, again.completion, again.recorded], ['completed', 'completed', true])
	assert.notEqual(again.workId, requested.workId)
	// The runner is killed, so no heartbeat keeps the claim. The claim expires and the work ends.
	await ok(['run', 'begin', 'run-2', 'ticket@1', '--build', 'b2', '--tests', 'T1'])
	await route({ consumer: 'builtin', claimSeconds: 3 })
	const lost = await ok(['qa', 'execute', 'run-2'], '', { QA_MODE: 'sleep' })
	const child = await sleeper()
	const marker = join(workspace, '.checkmate', 'tmp', 'runners', `${lost.workId}.0`)
	const runner = (JSON.parse(readFileSync(marker, 'utf8')) as { pid: number }).pid
	process.kill(runner, 'SIGKILL')
	const expired = (await run(['work', 'wait', lost.workId, '--timeout', '30'])).body
	assert.equal(expired.status, 'interrupted', JSON.stringify(expired))
	assert.equal(expired.state, 'expired')
	assert.match(expired.reasons.join(' '), /expired: the claim of qa:claude ended with no result/)
	// A work command stores the expiry, starts no second attempt, and ends the processes of the claim.
	await ok(['work', 'recover'])
	assert.ok(await ended(child), 'The worker of the expired claim still runs.')
	const steps = await query(`SELECT step FROM work_events WHERE work_id = '${lost.workId}' ORDER BY rowid`)
	assert.equal(steps.filter((row) => row.step === 'claimed').length, 1)
	assert.equal((await ok(['work', 'show', lost.workId])).state, 'expired')
	assert.deepEqual(await query("SELECT run_id FROM results WHERE run_id = 'run-2'"), [])
})

test('qa.plan: a planner that sees a defect at once opens an exploration and logs it; the result names the exploration, and the claim is listed.', async ({
	t,
}) => {
	const { ok, query } = await prepared(t)
	const planned = await ok(['qa', 'plan', 'ticket', '--build', 'b1', '--wait', '60'], '', { QA_MODE: 'explore' })
	assert.deepEqual([planned.status, planned.build, planned.instance], ['completed', 'b1', 'local'])
	const explorations = await query('SELECT exploration_id FROM explorations')
	assert.deepEqual(planned.explorationIds, [explorations[0].exploration_id])
	const claims = await ok(['claim', 'list', 'ticket'])
	assert.equal(claims.claims.length, 1, JSON.stringify(claims))
	assert.match(JSON.stringify(claims.claims[0]), /The quote is 220/)
})

async function mcpCalls(workspace: string, env: NodeJS.ProcessEnv, calls: Array<[name: string, arguments_: object]>) {
	const child = spawn(process.execPath, [binary, 'mcp'], {
		cwd: workspace,
		env: { ...env, CLAUDE_PROJECT_DIR: workspace },
		timeout: 70000,
	})
	const requests = [
		{ method: 'initialize', params: { protocolVersion: '2025-06-18' } },
		{ method: 'tools/list' },
		...calls.map(([name, arguments_]) => ({ method: 'tools/call', params: { name, arguments: arguments_ } })),
	]
	child.stdin.end(
		requests.map((request, index) => JSON.stringify({ jsonrpc: '2.0', id: index + 1, ...request })).join('\n') +
			'\n'
	)
	let output = ''
	child.stdout.on('data', (bytes) => (output += bytes))
	const [exit] = await once(child, 'close')
	assert.equal(exit, 0, output)
	return output
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
}

test('request_work requests the stage and returns the wait reply; a second call returns the same open work; a worker session does not get the tool.', async ({
	t,
}) => {
	const { workspace, env, ok, runReady, sleeper } = await prepared(t)
	await runReady()
	const request = ['checkmate_request_work', { type: 'qa.execute', subject: 'run-1', waitSeconds: 1 }] as [
		string,
		object,
	]
	const [, inventory, first, second] = await mcpCalls(workspace, { ...env, QA_MODE: 'sleep' }, [request, request])
	const names = inventory.result.tools.map((tool: { name: string }) => tool.name)
	assert.ok(names.includes('checkmate_request_work'))
	const [running, again] = [first, second].map((reply) => reply.result.structuredContent)
	assert.deepEqual([running.status, running.state, running.recorded], ['running', 'claimed', true])
	assert.deepEqual([again.status, again.workId, again.recorded], ['running', running.workId, false])
	await sleeper()
	await ok(['work', 'cancel', running.workId, '--reason', 'Wrong worker.'])
	await ok(['run', 'resume', 'run-1'])
	const [, , done] = await mcpCalls(workspace, env, [
		['checkmate_request_work', { type: 'qa.execute', subject: 'run-1', waitSeconds: 60 }],
	])
	const result = done.result.structuredContent
	assert.deepEqual(
		[result.status, result.type, result.state, result.completion, result.recorded],
		['completed', 'qa.execute', 'result', 'completed', true],
		JSON.stringify(result)
	)
	const [, workerInventory] = await mcpCalls(workspace, { ...env, CHECKMATE_TOOL_ROLE: 'execute' }, [])
	assert.ok(
		!workerInventory.result.tools.some((tool: { name: string }) => tool.name === 'checkmate_request_work'),
		'A worker session got the tool that requests QA work.'
	)
})

test('work wait says running at its time limit with exit code 0, and interrupted after a cancel.', async ({ t }) => {
	const { ok, run, runReady, sleeper } = await prepared(t)
	await runReady()
	const requested = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	await sleeper()
	const running = await run(['work', 'wait', requested.workId, '--timeout', '1'])
	assert.equal(running.code, 0, running.output)
	assert.deepEqual([running.body.status, running.body.state], ['running', 'claimed'])
	assert.equal(running.body.hint, `Run checkmate work wait ${requested.workId} again.`)
	await ok(['work', 'cancel', requested.workId, '--reason', 'Wrong build.'])
	const cancelled = await run(['work', 'wait', requested.workId, '--timeout', '30'])
	assert.equal(cancelled.code, 1, cancelled.output)
	assert.deepEqual([cancelled.body.status, cancelled.body.state], ['interrupted', 'cancelled'])
	assert.match(cancelled.body.reasons.join(' '), /oracle cancelled work .*: Wrong build\./)
})
