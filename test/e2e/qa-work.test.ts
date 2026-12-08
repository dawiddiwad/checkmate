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
import { test, type SeededContext } from './seeded-workspace.ts'
import { directory, plan as supportPlan, root, store, target } from '../support.ts'
import { binary, fixtureCommand, queryRows } from './packed-cli.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'
import { closeStore, openStore } from '../../plugin/src/store.ts'
import { fixture } from '../fixture.ts'
import { toolName } from '../../plugin/src/tool-names.ts'
import { requestQaWork } from '../../plugin/src/qa-work.ts'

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

			body: 'Read the quote.',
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

const gap = {
	id: 'G1',
	severity: 'blocking',
	status: 'open',
	requirementIds: ['R1'],
	testIds: ['T1'],
	question: 'Does the promotion stack with loyalty?',
	consequence: 'No expected quote total.',
	decisionId: null,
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
async function prepared(t: SeededContext, reset?: string, data: string[] = []) {
	const workspace = directory(t)
	const ticket = 'The quote is 240.\n'
	writeFileSync(join(workspace, 'ticket.md'), ticket)
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	copyFileSync(join(root, 'test/e2e/qa-host.mjs'), join(bin, 'claude'))
	chmodSync(join(bin, 'claude'), 0o755)
	const state = directory(t)
	const log = join(state, 'workers.jsonl')
	const pidFile = join(state, 'worker.pid')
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
	const query = (sql: string) => queryRows(workspace, sql) as Row[]
	const seed = (args: string[], input = '') => fixtureCommand(workspace, env, args, input)
	const route = (qa: Services['qa']) => seed(['services', 'save'], JSON.stringify({ ...defaultServices, qa }))
	// A plan with one approved test and a begun run of it, written by the person, not by a work.
	const runReady = async () => {
		seed(['plan', 'save', 'ticket'], JSON.stringify(planBody))
		seed(['plan', 'approve', 'ticket@1', '--rationale', 'Run it.'])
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
					.map((line) => JSON.parse(line) as { role: string; work: string; prompt: string })
			: []
	// Another work holds the slot of shop/local: a person claims a qa.plan of the plan other and takes its lease.
	const holdSlot = async () => {
		await ok([
			'plan',
			'open',
			'other',
			'--target',
			'shop',
			'--objective',
			'Check the list.',
			'--source',
			'ticket.md',
			'--mode',
			'plan',
		])
		await route({ consumer: 'human' })
		const holder = await ok(['qa', 'plan', 'other', '--build', 'b1'])
		const { token } = await ok(['work', 'claim', holder.workId, '--consumer', 'ada', '--kind', 'human'])
		assert.equal((await ok(['lease', 'request', '--token', token])).lease, 'granted')
		await route({ consumer: 'builtin' })
		return holder.workId as string
	}
	const activities = async (workId: string) =>
		(
			await query(
				`SELECT i.value ->> '$.text' AS text FROM work_events e, json_each(e.detail, '$.items') i WHERE e.work_id = '${workId}' AND e.step = 'progress'`
			)
		).map((row) => String(row.text))
	const leaseSteps = async (workId: string) =>
		(
			await query(
				`SELECT e.step FROM leases l JOIN lease_events e ON e.lease_id = l.lease_id WHERE l.work_id = '${workId}' ORDER BY e.rowid`
			)
		).map((row) => String(row.step))
	await t.seed(workspace, ['qa', reset ?? '', ...data], async (seed, url) => {
		writeFileSync(join(seed, 'ticket.md'), ticket)
		const setup = await command(seed, env, [
			'setup',
			'--url',
			url,
			'--target',
			'shop',
			'--operations',
			'read_catalog',
			...(reset ? ['--reset', reset] : []),
			...data,
		])
		assert.equal(setup.code, 0, setup.output)
		const plan = await command(seed, env, [
			'plan',
			'open',
			'ticket',
			'--target',
			'shop@1',
			'--objective',
			'Check the quote.',
			'--source',
			'ticket.md',
			'--mode',
			'plan',
		])
		assert.equal(plan.code, 0, plan.output)
	})
	return {
		workspace,
		env,
		run,
		ok,
		query,
		route,
		runReady,
		sleeper,
		workers,
		holdSlot,
		activities,
		leaseSteps,
	}
}

async function until(done: () => boolean | Promise<boolean>, message: string, milliseconds = 30000) {
	const deadline = Date.now() + milliseconds
	while (!(await done())) {
		assert.ok(Date.now() < deadline, message)
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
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
function underClaim(query: (sql: string) => Row[], workId: string) {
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
	assert.equal(after.n, Number(before.n) + 1)
	assert.deepEqual(
		await query("SELECT status, work_id FROM operations WHERE command = 'run check' ORDER BY rowid DESC LIMIT 1"),
		[{ status: 'rejected', work_id: null }]
	)
	assert.deepEqual(await query("SELECT * FROM assertion_results WHERE run_id = 'run-2'"), [])
	assert.ok(await ended(pid), 'The worker of the cancelled work still runs.')
})

test('An execute tool error preserves recorded assertions and runs the next test', async ({ t }) => {
	const { ok } = await prepared(t)
	const first = planBody.tests[0]
	const steps = ['read', 'open', 'review'].map((id, index) => ({
		id,
		body: first.body,
		assertions: [
			{ ...first.assertions[0], id: `A${index + 1}` },
			...(index === 0
				? [{ ...first.assertions[0], id: 'A4', check: 'The subtotal is 240.', observe: 'the subtotal' }]
				: []),
		],
	}))
	await ok(
		['plan', 'save', 'ticket'],
		JSON.stringify({
			...planBody,
			tests: [
				{ ...first, assertions: [], steps },
				{ ...first, id: 'T2' },
			],
		})
	)
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run both tests.'])
	await ok(['run', 'begin', 'partial', 'ticket@1', '--build', 'b1', '--tests', 'T1,T2'])
	const { workId } = await ok(['qa', 'execute', 'partial'], '', { QA_MODE: 'tool-error' })
	const receipt = await ok(['work', 'wait', workId, '--timeout', '60'])
	assert.equal(receipt.completion, 'completed_with_errors')
	assert.match(receipt.reasons.join(' '), /T1.open.*Control is no longer available/)
	const { tests } = await ok(['run', 'show', 'partial'])
	assert.deepEqual(
		tests.map(({ outcome }: { outcome: string }) => outcome),
		['failed', 'passed']
	)
	assert.deepEqual(
		tests[0].steps.map(({ outcome }: { outcome: string }) => outcome),
		['failed', 'error', 'not_run']
	)
	assert.deepEqual(
		tests[0].assertions.map(({ result }: { result: string }) => result),
		['passed', 'failed', 'not_checked', 'not_checked']
	)
	assert.equal(receipt.coverage, 'partial')
	const { content } = await ok(['export', 'run', 'partial', '--format', 'json'])
	const exported = JSON.parse(content).result
	assert.equal(exported.tests[0].assertions[0].result, 'passed')
	assert.equal(exported.findings[0].assertionIds[0], 'T1.A4')
	assert.equal(tests[0].steps[1].evidence.length, 1)
})

test('The launcher retries a failed browser start and reopens a closed session once', async ({ t }) => {
	const { env, ok, runReady, workspace } = await prepared(t)
	const browser = join(workspace, 'bin', 'playwright-cli')
	const calls = join(workspace, 'browser-calls')
	writeFileSync(
		browser,
		`#!/usr/bin/env node
		const { appendFileSync, existsSync, readFileSync } = require('node:fs')
		const path = process.env.QA_BROWSER_CALLS
		const command = process.argv[3]
		const previous = existsSync(path) ? readFileSync(path, 'utf8') : ''
		appendFileSync(path, command + '\\n')
		if (command === 'open' && previous === '') {
			console.error('Browser failed to launch')
			process.exit(1)
		}
		if (command === 'snapshot' && !previous.includes('snapshot')) {
			console.log("The browser 'fixture' is not open, please run open first")
			process.exit(1)
		}
	`,
		{ mode: 0o755 }
	)
	await runReady()
	const { workId } = await ok(['qa', 'execute', 'run-1'], '', {
		PATH: env.PATH,
		QA_MODE: 'browser-retry',
		QA_BROWSER_CALLS: calls,
	})
	assert.equal((await ok(['work', 'wait', workId, '--timeout', '60'])).completion, 'completed')
	assert.deepEqual(readFileSync(calls, 'utf8').trim().split('\n').slice(0, 5), [
		'open',
		'open',
		'snapshot',
		'open',
		'snapshot',
	])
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
	await ok(['plan', 'save', 'ticket'], JSON.stringify(planBody))
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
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
	const runners = join(workspace, '.checkmate', 'runtime', 'runners')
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
	await ok(['run', 'resume', 'run-1'])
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

test('Q4: a second request for the same subject returns the open work and starts no second runner.', async ({ t }) => {
	const { workspace, ok, query, runReady, sleeper } = await prepared(t)
	await runReady()
	const first = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	await sleeper()
	const second = await ok(['qa', 'execute', 'run-1'], '', { QA_MODE: 'sleep' })
	assert.deepEqual([second.workId, second.recorded, second.runner], [first.workId, false, null])
	assert.deepEqual(readdirSync(join(workspace, '.checkmate', 'runtime', 'runners')), [`${first.workId}.0`])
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
	assert.match(early.output, /Run run-1 has selected tests with no outcome under work \w+: T1\./)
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
	const marker = join(workspace, '.checkmate', 'runtime', 'runners', `${lost.workId}.0`)
	const runner = (JSON.parse(readFileSync(marker, 'utf8')) as { pid: number }).pid
	process.kill(runner, 'SIGKILL')
	const expired = (await run(['work', 'wait', lost.workId, '--timeout', '5'])).body
	assert.equal(expired.status, 'interrupted', JSON.stringify(expired))
	assert.equal(expired.state, 'expired')
	assert.match(expired.reasons.join(' '), /expired: the claim of qa:claude ended with no result/)
	// The wait stored the expiry, started no second attempt, and ended the processes of the claim.
	assert.ok(await ended(child), 'The worker of the expired claim still runs.')
	const steps = await query(`SELECT step FROM work_events WHERE work_id = '${lost.workId}' ORDER BY rowid`)
	assert.equal(steps.filter((row) => row.step === 'claimed').length, 1)
	assert.equal((await ok(['work', 'show', lost.workId])).state, 'expired')
	assert.deepEqual(await query("SELECT run_id FROM results WHERE run_id = 'run-2'"), [])
})

test('qa.plan and qa.revise: each worker reads its brief file, names no skill, and writes as claude:qa.plan or claude:qa.revise.', async ({
	t,
}) => {
	const { ok, query, workers } = await prepared(t)
	const planned = await ok(['qa', 'plan', 'ticket', '--build', 'b1', '--wait', '60'])
	assert.equal(planned.status, 'completed', JSON.stringify(planned))
	await ok([
		'plan',
		'open',
		'second',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md',
	])
	await ok(['plan', 'save', 'second'], JSON.stringify({ ...planBody, gaps: [gap] }))
	await ok([
		'gap',
		'answer',
		'second',
		'G1',
		'--kind',
		'clarify',
		'--value',
		'Yes.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.',
	])
	const revised = await ok(['qa', 'revise', 'second', '--wait', '60'])
	assert.equal(revised.status, 'completed', JSON.stringify(revised))
	for (const [role, brief] of [
		['plan', 'qa-plan.md'],
		['revise', 'qa-revise.md'],
	]) {
		const { prompt } = workers().find((worker) => worker.role === role)!
		assert.ok(prompt.includes(join('references', brief)), prompt)
		assert.doesNotMatch(prompt, /skill/i)
	}
	assert.deepEqual(
		await query(
			`SELECT command, actor FROM operations WHERE work_id IN ('${planned.workId}', '${revised.workId}') AND command IN ('plan save', 'plan revise') ORDER BY rowid`
		),
		[
			{ command: 'plan save', actor: 'claude:qa.plan' },
			{ command: 'plan revise', actor: 'claude:qa.revise' },
		]
	)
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

test('request_work requests the stage and returns the wait reply; a second call returns the same open work; a call with the work ID waits for that work and requests nothing; another route is a handoff; a worker session does not get the tool.', async ({
	t,
}) => {
	const { workspace, env, ok, query, route, runReady, sleeper } = await prepared(t)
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
	const [, , waited] = await mcpCalls(workspace, env, [
		['checkmate_request_work', { type: 'qa.execute', subject: 'run-1', workId: running.workId, waitSeconds: 30 }],
	])
	const ended = waited.result.structuredContent
	assert.deepEqual([ended.status, ended.workId, ended.recorded], ['interrupted', running.workId, false])
	assert.deepEqual(await query('SELECT count(*) AS works FROM work'), [{ works: 1 }])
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
	await ok(['run', 'begin', 'run-2', 'ticket@1', '--build', 'b2', '--tests', 'T1'])
	await route({ consumer: 'human' })
	const [, , other] = await mcpCalls(workspace, env, [
		['checkmate_request_work', { type: 'qa.execute', subject: 'run-2' }],
	])
	const handoff = other.result.structuredContent
	assert.deepEqual([handoff.status, handoff.route, handoff.recorded], ['running', 'human', true])
	assert.match(handoff.reasons.join(' '), /waits for the human consumer\. Checkmate does not run it\./)
	const [, workerInventory] = await mcpCalls(workspace, { ...env, CHECKMATE_TOOL_ROLE: 'execute' }, [])
	assert.ok(
		!workerInventory.result.tools.some((tool: { name: string }) => tool.name === 'checkmate_request_work'),
		'A worker session got the tool that requests QA work.'
	)
})

const check = ['run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-']

test('Q2: while a qa.execute work is open, a write to its run from outside the work is refused, and the work cannot finish on it.', async ({
	t,
}) => {
	const { ok, run, query, route, runReady } = await prepared(t)
	await runReady()
	await route({ consumer: 'human' })
	const requested = await ok(['qa', 'execute', 'run-1'])
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
	const token = { CHECKMATE_WORK: claimed.token }
	const outside = await run(check, 'HTTP 200: 240')
	assert.equal(outside.code, 1, outside.output)
	assert.match(outside.output, new RegExp(`Run run-1 is under work ${requested.workId}\\.`))
	assert.deepEqual(await query("SELECT test_id FROM assertion_results WHERE run_id = 'run-1'"), [])
	const early = await run(['work', 'finish'], '', token)
	assert.equal(early.code, 1, early.output)
	await ok(check, 'HTTP 200: 240', token)
	await ok(['run', 'close', 'run-1', 'T1'], '', token)
	assert.equal((await ok(['work', 'finish'], '', token)).state, 'result')
})

test('Q5 and Q7: run finish and run resume are refused while a qa.execute work is open, also with its token; after a cancel the run is started, and a person finishes it as interrupted.', async ({
	t,
}) => {
	const { ok, run, query, route, runReady } = await prepared(t)
	await runReady()
	await route({ consumer: 'human' })
	const requested = await ok(['qa', 'execute', 'run-1'])
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
	const token = { CHECKMATE_WORK: claimed.token }
	await ok(check, 'HTTP 200: 240', token)
	await ok(['run', 'close', 'run-1', 'T1'], '', token)
	const cleanup = ['--cleanup', 'not_applicable', '--cleanup-reason', 'No tool session was opened.']
	const finish = ['run', 'finish', 'run-1', '--completion', 'completed', ...cleanup]
	for (const [words, env] of [
		[finish, token],
		[finish, {}],
		[['run', 'resume', 'run-1'], token],
		[['run', 'resume', 'run-1'], {}],
	] as Array<[string[], NodeJS.ProcessEnv]>) {
		const refused = await run(words, '', env)
		assert.equal(refused.code, 1, refused.output)
		assert.match(
			refused.output,
			env === token ? /It cannot write run/ : new RegExp(`Run run-1 is under work ${requested.workId}\\.`)
		)
	}
	assert.deepEqual(await query("SELECT run_id FROM results WHERE run_id = 'run-1'"), [])
	await ok(['work', 'cancel', requested.workId, '--reason', 'Wrong build.'])
	assert.equal((await ok(['run', 'show', 'run-1'])).state, 'started')
	const { body: interrupted } = await run([
		'run',
		'finish',
		'run-1',
		'--completion',
		'interrupted',
		'--cause',
		'host_stopped',
		'--reason',
		'The work was cancelled.',
		...cleanup,
	])
	assert.equal(interrupted.completion, 'interrupted', JSON.stringify(interrupted))
})

test('Q6: the reset before a test is a held child with the token and the mark of the claim, and the claim stays live while it runs.', async ({
	t,
}) => {
	const { workspace, ok, route, query } = await prepared(t, 'node reset.mjs')
	const seen = join(workspace, 'reset.json')
	const release = join(workspace, 'reset.done')
	// The reset of the runner takes longer than the claim time. The reset of run begin has no mark and ends at once.
	writeFileSync(
		join(workspace, 'reset.mjs'),
		`import { existsSync, writeFileSync } from 'node:fs'
if (process.env.CHECKMATE_OWNER) {
	writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ work: process.env.CHECKMATE_WORK ?? null }))
	while (!existsSync(${JSON.stringify(release)})) await new Promise((resolve) => setTimeout(resolve, 50))
}
`
	)
	await ok(['plan', 'save', 'ticket'], JSON.stringify(planBody))
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run it.'])
	await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'b1', '--tests', 'T1'])
	await route({ consumer: 'builtin', claimSeconds: 3 })
	const started = await ok(['qa', 'execute', 'run-1'])
	await until(() => existsSync(seen), 'The reset did not start.')
	await until(
		() =>
			query(
				`SELECT 1 FROM work_events p JOIN work_events c USING (work_id)
			WHERE p.work_id = '${started.workId}' AND p.step = 'progress' AND c.step = 'claimed'
				AND p.at > json_extract(c.detail, '$.expiresAt')`
			).length > 0,
		'The claim was not renewed past its original expiry during reset.',
		10000
	)
	writeFileSync(release, '')
	const done = await ok(['work', 'wait', started.workId, '--timeout', '60'])
	assert.deepEqual([done.status, done.completion], ['completed', 'completed'], JSON.stringify(done))
	const { work } = JSON.parse(readFileSync(seen, 'utf8')) as { work: string | null }
	assert.ok(work, 'The reset got no claim token.')
	const steps = await query(`SELECT step FROM work_events WHERE work_id = '${done.workId}' ORDER BY rowid`)
	assert.equal(steps.at(-1)!.step, 'result')
})

test('Q9: a wait on a work whose runner stopped before it claimed returns at once with the recovery command.', async ({
	t,
}) => {
	const { workspace, env, run, runReady } = await prepared(t)
	await runReady()
	const opened = openStore(workspace)
	const requested = requestQaWork(
		opened,
		'oracle',
		{ type: 'qa.execute', subject: 'run-1', allow: [], claudeArgs: [], nativeTools: false },
		{ ...env, NODE_OPTIONS: '--require=/nonexistent/checkmate-stop.cjs' }
	)
	closeStore(opened)
	const workId = String(requested.data.workId)
	const started = Date.now()
	const waited = await run(['work', 'wait', workId, '--timeout', '40'])
	assert.ok(Date.now() - started < 30000, 'The wait did not return before its time limit.')
	assert.equal(waited.code, 1, waited.output)
	assert.deepEqual(
		[waited.body.status, waited.body.state, waited.body.runner],
		['operational_error', 'requested', 'stranded']
	)
	assert.match(waited.body.reasons.join(' '), /its runner stopped before it claimed/)
	assert.equal(waited.body.hint, `Run checkmate work run ${workId}.`)
})

// Each run of the reset command is one line: hook when the grant of a lease ran it, plain otherwise.
const resetScript = `import { appendFileSync } from 'node:fs'
appendFileSync('resets.log', (process.env.CHECKMATE_HOOK ? 'hook ' : 'plain ') + process.env.CHECKMATE_MARKER + '\\n')
`

test('A qa.execute work waits under its claim while another work holds the slot of its instance, and starts its tester when the slot is free; run begin runs no reset, and the grant runs the reset of the run under the slot — two runs that erase the data of each other.', async ({
	t,
}) => {
	const { workspace, ok, runReady, workers, holdSlot, activities, leaseSteps } = await prepared(t, 'node reset.mjs')
	writeFileSync(join(workspace, 'reset.mjs'), resetScript)
	await runReady()
	const holder = await holdSlot()
	const requested = await ok(['qa', 'execute', 'run-1'])
	const waits = `Waits for a lease. Work ${holder} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${holder} --reason "<why>".`
	await until(
		async () => (await activities(requested.workId)).includes(waits),
		'The work did not report that it waits for a lease.'
	)
	assert.equal((await ok(['work', 'show', requested.workId])).state, 'claimed')
	const board = await ok(['lease', 'list'])
	assert.deepEqual(
		[board.held, board.waiting].map((items: Array<{ workId: string }>) => items.map((item) => item.workId)),
		[[holder], [requested.workId]]
	)
	assert.deepEqual(workers(), [], 'A tester started while another work held the slot.')
	assert.equal(existsSync(join(workspace, 'resets.log')), false, 'A reset ran while another work held the slot.')
	await ok(['work', 'cancel', holder, '--reason', 'Done.'])
	const done = await ok(['work', 'wait', requested.workId, '--timeout', '60'])
	assert.deepEqual([done.status, done.completion], ['completed', 'completed'], JSON.stringify(done))
	assert.ok(
		workers().some((worker) => worker.role === 'execute'),
		'The tester did not start.'
	)
	// The slot is free once the settler proves the prepare hook of the grant gone.
	await until(async () => (await ok(['lease', 'list'])).held.length === 0, 'The slot stayed held.')
	const steps = await leaseSteps(requested.workId)
	assert.ok(steps.includes('granted'), JSON.stringify(steps))
	assert.ok(steps.includes('preparing') && steps.includes('prepared'), JSON.stringify(steps))
	const resets = readFileSync(join(workspace, 'resets.log'), 'utf8').trim().split('\n')
	assert.match(resets[0], /^hook qa-.+-run-run-1-[A-Z0-9]{26}$/, resets.join('\n'))
})

test('A qa.execute work names its leased account in the brief of each tester; with no free account of a required kind the work fails as resource_unavailable.', async ({
	t,
}) => {
	const { workspace, env, ok, run, runReady, workers } = await prepared(t)
	await ok(['target', 'lease', 'set', 'shop', 'account', '--per', 'tester'])
	await ok(['target', 'resource', 'add', 'shop', 'local', 'account', 'acc1'])
	await runReady()
	const [, , reply] = await mcpCalls(workspace, env, [
		['checkmate_request_work', { type: 'qa.execute', subject: 'run-1', waitSeconds: 60 }],
	])
	const done = reply.result.structuredContent
	assert.deepEqual([done.status, done.completion], ['completed', 'completed'], JSON.stringify(done))
	const testers = workers().filter((worker) => ['execute', 'probe'].includes(worker.role))
	assert.deepEqual([...new Set(testers.map((worker) => worker.role))].sort(), ['execute', 'probe'])
	for (const tester of testers)
		assert.match(tester.prompt, /Leased account: acc1\. Use only this account\./, tester.role)
	await ok(['target', 'resource', 'retire', 'shop', 'local', 'account', 'acc1'])
	await ok(['run', 'begin', 'run-2', 'ticket@1', '--build', 'b2', '--tests', 'T1'])
	const refused = await run(['qa', 'execute', 'run-2', '--wait', '60'])
	assert.equal(refused.code, 1, refused.output)
	assert.deepEqual([refused.body.state, refused.body.cause], ['failed', 'resource_unavailable'], refused.output)
	assert.match(refused.body.reasons.join(' '), /needs 1 of the kind account/)
})

test('A qa.plan work waits under its claim while another work holds the slot of its instance, and plans when the slot is free.', async ({
	t,
}) => {
	const { ok, workers, holdSlot, activities, leaseSteps } = await prepared(t, 'node reset.mjs')
	const holder = await holdSlot()
	const requested = await ok(['qa', 'plan', 'ticket', '--build', 'b1'])
	await until(
		async () =>
			(await activities(requested.workId)).includes(
				`Waits for a lease. Work ${holder} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${holder} --reason "<why>".`
			),
		'The work did not report that it waits for a lease.'
	)
	assert.deepEqual(workers(), [], 'A QA worker started while another work held the slot.')
	await ok(['work', 'cancel', holder, '--reason', 'Done.'])
	const done = await ok(['work', 'wait', requested.workId, '--timeout', '60'])
	assert.equal(done.status, 'completed', JSON.stringify(done))
	const steps = await leaseSteps(requested.workId)
	assert.ok(steps.includes('granted') && !steps.includes('preparing'), JSON.stringify(steps))
})

// The prepare and the cleanup of a run log their start and end, so an overlap shows in data.log. A reset
// before a test, which the runner runs with no hook, logs test-reset.
const dataScript = (phase: string) => `import { appendFileSync } from 'node:fs'
const marker = process.env.CHECKMATE_MARKER
if ('${phase}' === 'prepare' && !process.env.CHECKMATE_HOOK) appendFileSync('data.log', 'test-reset ' + marker + '\\n')
else {
	appendFileSync('data.log', '${phase}-start ' + marker + '\\n')
	await new Promise((resolve) => setTimeout(resolve, 400))
	appendFileSync('data.log', '${phase}-end ' + marker + '\\n')
}
`

const dataLog = (workspace: string) =>
	existsSync(join(workspace, 'data.log')) ? readFileSync(join(workspace, 'data.log'), 'utf8').trim().split('\n') : []

test('A hook-free account limit blocks hand-driven run records until qa.execute holds its lease.', async ({ t }) => {
	const { ok, run, route, runReady, holdSlot } = await prepared(t)
	await ok(['target', 'lease', 'set', 'shop', 'account', '--per', 'work'])
	await ok(['target', 'resource', 'add', 'shop', 'local', 'account', 'one'])
	await runReady()
	const holder = await holdSlot()
	const args = ['run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-']
	const outside = await run(args, 'HTTP 200: 240')
	assert.equal(outside.code, 1, outside.output)
	assert.match(outside.output, /requires a ready lease/)
	await route({ consumer: 'human' })
	const work = await ok(['qa', 'execute', 'run-1'])
	const { token } = await ok(['work', 'claim', work.workId, '--consumer', 'ada', '--kind', 'human'])
	const env = { CHECKMATE_WORK: token }
	assert.equal((await ok(['lease', 'request'], '', env)).lease, 'waiting')
	const unleased = await run(args, 'HTTP 200: 240', env)
	assert.equal(unleased.code, 1, unleased.output)
	assert.match(unleased.output, /requires a ready lease/)
	await ok(['work', 'cancel', holder, '--reason', 'The account is free.'])
	assert.equal((await ok(['lease', 'request'], '', env)).lease, 'granted')
	await ok(args, 'HTTP 200: 240', env)
})

test('A run that a person drives by hand on a target with a reset command records a test only under the claim of its qa.execute work with its lease: run begin prepares nothing, the grant prepares, the cleanup runs after the release, and the next work after a cancel prepares again and owes again — a run that tests on data that another holder resets, or on data that its cleanup removed.', async ({
	t,
}) => {
	const { workspace, ok, run, route, runReady } = await prepared(t, 'node prepare.mjs', [
		'--cleanup',
		'node cleanup.mjs',
	])
	writeFileSync(join(workspace, 'prepare.mjs'), dataScript('prepare'))
	writeFileSync(join(workspace, 'cleanup.mjs'), dataScript('cleanup'))
	await runReady()
	assert.deepEqual(dataLog(workspace), [], 'run begin ran a hook.')
	const outside = await run(['run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200')
	assert.equal(outside.code, 1, outside.output)
	assert.match(outside.output, /A test of the run is recorded only under a claim that holds that lease\./)
	await route({ consumer: 'human' })
	const requested = await ok(['qa', 'execute', 'run-1'])
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
	const token = { CHECKMATE_WORK: claimed.token }
	const unleased = await run(
		['run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-'],
		'HTTP 200',
		token
	)
	assert.equal(unleased.code, 1, unleased.output)
	assert.equal((await ok(['lease', 'request'], '', token)).lease, 'granted')
	assert.deepEqual(
		dataLog(workspace).map((line) => line.split(' ')[0]),
		['prepare-start', 'prepare-end'],
		'The grant did not run the prepare.'
	)
	await ok(['run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200: 240', token)
	await ok(['run', 'close', 'run-1', 'T1'], '', token)
	// The cancel runs the cleanup, so the next qa.execute prepares again and owes a new cleanup.
	await ok(['work', 'cancel', requested.workId, '--reason', 'Take it again.'])
	const again = await ok(['qa', 'execute', 'run-1'])
	const second = await ok(['work', 'claim', again.workId, '--consumer', 'ada', '--kind', 'human'])
	const resumed = { CHECKMATE_WORK: second.token }
	assert.equal((await ok(['lease', 'request'], '', resumed)).lease, 'granted')
	await ok(['work', 'finish'], '', resumed)
	const lines = dataLog(workspace)
	assert.deepEqual(
		lines.map((line) => line.split(' ')[0]),
		[
			'prepare-start',
			'prepare-end',
			'cleanup-start',
			'cleanup-end',
			'prepare-start',
			'prepare-end',
			'cleanup-start',
			'cleanup-end',
		],
		lines.join('\n')
	)
	const markers = lines.map((line) => line.split(' ')[1])
	assert.equal(new Set(markers).size, 1, lines.join('\n'))
})

// A prepare in /bin/sh: macOS hides its environment, so its hook mark cannot be read. With trap, it exits 0 on
// SIGTERM, or it ignores SIGTERM.
const shellPrepare = (trap: string) => `trap '${trap}' TERM
echo $$ > prepare.pid
while :; do sleep 1; done
`

test('A built-in qa.execute whose /bin/sh prepare exits 0 when it is stopped at its time limit: the prepare is ended through the process that the runner started, the work fails as resource_unavailable, and the slot is free once no process of the hook lives.', async ({
	t,
}) => {
	const { workspace, ok, run, runReady } = await prepared(t, '/bin/sh prepare.sh', ['--hook-timeout', '1'])
	writeFileSync(join(workspace, 'prepare.sh'), shellPrepare('exit 0'))
	await runReady()
	const requested = await ok(['qa', 'execute', 'run-1'])
	const done = await run(['work', 'wait', requested.workId, '--timeout', '60'])
	assert.deepEqual([done.body.state, done.body.cause], ['failed', 'resource_unavailable'], done.output)
	assert.match(done.body.reasons.join(' '), /timed out after 1 seconds/)
	assert.equal(await ended(Number(readFileSync(join(workspace, 'prepare.pid'), 'utf8'))), true)
	await until(async () => (await ok(['lease', 'list'])).held.length === 0, 'The slot stayed held.')
})

test('A lease request of a person whose /bin/sh prepare ignores SIGTERM: at its time limit the prepare is ended, the request is refused, and the slot is free.', async ({
	t,
}) => {
	const { workspace, ok, run, route, runReady } = await prepared(t, '/bin/sh prepare.sh', ['--hook-timeout', '1'])
	writeFileSync(join(workspace, 'prepare.sh'), shellPrepare(''))
	await runReady()
	await route({ consumer: 'human' })
	const requested = await ok(['qa', 'execute', 'run-1'])
	const claimed = await ok(['work', 'claim', requested.workId, '--consumer', 'ada', '--kind', 'human'])
	const refused = await run(['lease', 'request'], '', { CHECKMATE_WORK: claimed.token })
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.body.reasons.join(' '), /timed out after 1 seconds/)
	assert.equal(alive(Number(readFileSync(join(workspace, 'prepare.pid'), 'utf8'))), false)
	assert.deepEqual((await ok(['lease', 'list'])).held, [])
})

test('Two built-in qa.execute works of two runs on one instance with a reset and a cleanup command: the second prepare starts only after the cleanup of the first run ended, also after the profile changed to data that the environment owns — two runs that erase the data of each other.', async ({
	t,
}) => {
	const { workspace, ok, runReady } = await prepared(t, 'node prepare.mjs', ['--cleanup', 'node cleanup.mjs'])
	writeFileSync(join(workspace, 'prepare.mjs'), dataScript('prepare'))
	writeFileSync(join(workspace, 'cleanup.mjs'), dataScript('cleanup'))
	await runReady()
	await ok(['run', 'begin', 'run-2', 'ticket@1', '--build', 'b1', '--tests', 'T1'])
	// Both runs keep the profile that they are pinned to: the grant decides from it, not from the new profile.
	await ok(['setup', '--target', 'shop', '--data', 'environment', '--policy', 'The data is reset by hand.'])
	const first = await ok(['qa', 'execute', 'run-1'])
	const second = await ok(['qa', 'execute', 'run-2'])
	for (const work of [first, second]) {
		const done = await ok(['work', 'wait', work.workId, '--timeout', '90'])
		assert.deepEqual([done.status, done.completion], ['completed', 'completed'], JSON.stringify(done))
	}
	const hooks = () => dataLog(workspace).filter((line) => !line.startsWith('test-reset '))
	await until(() => hooks().includes(`cleanup-end ${hooks()[4]?.split(' ')[1]}`), hooks().join('\n'))
	const lines = hooks()
	const runOf = (line: string) => line.split(' ')[1]
	assert.equal(lines.length, 8, lines.join('\n'))
	const firstRun = runOf(lines[0])
	assert.deepEqual(
		lines.map((line) => `${line.split(' ')[0]} ${runOf(line) === firstRun ? 'first' : 'second'}`),
		[
			'prepare-start first',
			'prepare-end first',
			'cleanup-start first',
			'cleanup-end first',
			'prepare-start second',
			'prepare-end second',
			'cleanup-start second',
			'cleanup-end second',
		],
		lines.join('\n')
	)
})

test('Plan mode changes while a run has requested or claimed execution and names the pinned run', async ({ t }) => {
	const { ok, query, route, runReady } = await prepared(t)
	await runReady()
	await route({ consumer: 'external', name: 'runner' })
	const { workId } = await ok(['qa', 'execute', 'run-1'])
	const change = ['plan', 'mode', 'ticket', 'exploratory', '--rationale', 'Explore first.']
	const requested = await ok(change)
	assert.deepEqual(requested.pinned.runs, ['run-1'])
	await ok(['work', 'claim', workId, '--consumer', 'runner'])
	const claimed = await ok(['plan', 'mode', 'ticket', 'plan', '--rationale', 'Run the plan first.'])
	assert.deepEqual(claimed.pinned.runs, ['run-1'])
	assert.deepEqual(await query('SELECT mode FROM plan_modes ORDER BY rowid'), [
		{ mode: 'exploratory' },
		{ mode: 'plan' },
	])
})

test('A native setup with an unknown claim refuses before probing a version or the target', async ({ t }) => {
	const workspace = directory(t)
	store(t, workspace)
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	const mark = join(workspace, 'version')
	writeFileSync(
		join(bin, 'playwright-cli'),
		`#!/bin/sh
touch "${mark}"
printf '1.0.0\n'
`,
		{ mode: 0o755 }
	)
	const web = await fixture()
	t.after(() => web.close())
	const [, , result] = await mcpCalls(
		workspace,
		{
			...process.env,
			PATH: `${bin}${delimiter}${process.env.PATH}`,
			CHECKMATE_WORK: 'unknown-claim',
		},
		[[toolName('setup'), { url: web.baseUrl + '/quote', targetId: 'shop' }]]
	)
	assert.match(result.result.structuredContent.reasons.join(' '), /claim token is not known/i)
	assert.equal(existsSync(mark), false)
	assert.equal(web.actions(), 0)
})

test('A native gap answer starts the linked QA revision without a review UI', async ({ t }) => {
	const { workspace, env, ok, query } = await prepared(t)
	const opened = store(t, workspace)
	target(opened)
	supportPlan(opened)
	await ok(
		['services', 'save'],
		JSON.stringify({ ...defaultServices, next: { ...defaultServices.next, reviseAfterAnswer: true } })
	)
	const [, , result] = await mcpCalls(workspace, env, [
		[
			toolName('answer_gap'),
			{
				planId: 'checkout',
				gapId: 'G1',
				kind: 'defer',
				value: 'Out of scope.',
				rationale: 'Scope.',
			},
		],
	])
	assert.equal(result.result.structuredContent.status, 'completed', JSON.stringify(result))
	const [work] = await query("SELECT work_id FROM work WHERE type = 'qa.revise'")
	assert.ok(work)
	const shown = await ok(['work', 'show', String(work.work_id)])
	assert.ok(shown.runner || shown.state !== 'requested', JSON.stringify(shown))
	if (shown.state === 'requested' || shown.state === 'claimed')
		await ok(['work', 'cancel', String(work.work_id), '--reason', 'The test verified dispatch.'])
})
