import assert from 'node:assert/strict'
import { execFile, spawn, spawnSync } from 'node:child_process'
import { createInterface } from 'node:readline'
import { once } from 'node:events'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from '../context.ts'
import { fakeClaude } from '../claude.ts'
import { binary, stopProcess } from './packed-cli.ts'
import {
	actor,
	approved,
	begin,
	candidate,
	check,
	cli,
	directory,
	evidenceFile,
	json,
	plan,
	revised,
	store,
	target,
} from '../support.ts'
import { coupon, done, ended, launched, openTest, stacks } from '../explorations.ts'
import { explorationWork } from '../../plugin/src/explorations.ts'
import { asking, bash, allOf, openOf, plainBody, waitOpen } from '../permissions.ts'
import { all, completed, digest, one, write, type Store } from '../../plugin/src/store.ts'
import { answerGap, approvePlan, openPlan, patchPlan } from '../../plugin/src/plans.ts'
import { acceptResult, checkAssertion, closeTest, finishRun, rejectResult } from '../../plugin/src/runs.ts'
import {
	claimBuiltinWork,
	claimWork,
	failWork,
	guardWorkWrites,
	guardWrites,
	reportWork,
	requestWork,
	showWork,
} from '../../plugin/src/work.ts'
import { defaultServices, saveRequestModel, saveServices } from '../../plugin/src/settings.ts'
import { acceptWait, currentAnswerWait, approveWait, permitWait, triageWait } from '../../plugin/src/oracle.ts'
import { promotePlan } from '../../plugin/src/promotion.ts'
import {
	decidePermission,
	openPermissions,
	permissionClosedCause,
	permissionOf,
	requestPermission,
} from '../../plugin/src/permissions.ts'
import { changesAfter, inbox, needsYou } from '../../plugin/src/views.ts'
import { askRequest, turnWork } from '../../plugin/src/requests.ts'
import { startUi } from '../../plugin/src/ui/server.ts'
import { claudeOracleToolName, oracleServer, toolName } from '../../plugin/src/tool-names.ts'
import { planRequest } from '../support.ts'

type Event = { step: string; who: string | null; detail: Record<string, unknown>; operation_id: string }

function works(opened: Store, key: string) {
	return all<{ work_id: string }>(opened, 'SELECT work_id FROM work WHERE dedupe_key = ? ORDER BY rowid', key).map(
		(row) => row.work_id
	)
}

function approveKey(opened: Store, revision: number) {
	const row = one<{ sha256: string }>(
		opened,
		"SELECT sha256 FROM plan_revisions WHERE plan_id = 'checkout' AND revision = ?",
		revision
	)!
	return approveWait('checkout', revision, row.sha256).key
}

function latest(opened: Store, key: string) {
	const found = works(opened, key).at(-1)
	assert(found, `No work for ${key}`)
	return found
}

function events(opened: Store, workId: string): Event[] {
	return all<Event & { detail: string }>(
		opened,
		'SELECT step, who, detail, operation_id FROM work_events WHERE work_id = ? ORDER BY rowid',
		workId
	).map((row) => ({ ...row, detail: JSON.parse(row.detail) }))
}

function steps(opened: Store, workId: string) {
	return events(opened, workId).map((event) => event.step)
}

function operationOf(opened: Store, command: string) {
	return one<{ id: string }>(
		opened,
		"SELECT id FROM operations WHERE command = ? AND status = 'completed' ORDER BY rowid DESC",
		command
	)!.id
}

function noChange(opened: Store) {
	write(opened, { actor, command: 'test nothing', subject: 'nothing', input: {} }, () => ({
		reply: completed('nothing'),
		subjects: [],
	}))
}

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function planned(t: Parameters<typeof store>[0]) {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	return { workspace, opened }
}

function answer(workspace: string, gapId: string, env: Record<string, string> = {}) {
	return cli(
		workspace,
		['gap', 'answer', 'checkout', gapId, '--kind', 'defer', '--value', 'Not in scope.', '--rationale', 'Scope.'],
		undefined,
		env
	)
}

function recordPassingRun(opened: Store, runId: string, build: string) {
	begin(opened, runId, ['T1'], build)
	check(opened, runId, 'T1.A1', 'passed', { observed: '400 PLN' })
	checkAssertion(opened, actor, {
		runId,
		testId: 'T1',
		assertionId: 'A2',
		observed: '1',
		evidence: [{ file: evidenceFile(opened, runId, 'items.txt', '1 item') }],
	})
	closeTest(opened, actor, { runId, testId: 'T1' })
}

function passRun(opened: Store, runId: string, build: string) {
	recordPassingRun(opened, runId, build)
	finishRun(opened, actor, { runId, completion: 'completed', cleanup: 'completed', cleanupReason: 'Closed.' })
}

function finishedPlan(t: Parameters<typeof store>[0]) {
	const { workspace, opened } = planned(t)
	revised(opened)
	approved(opened)
	return { workspace, opened }
}

function explored(t: Parameters<typeof store>[0]) {
	const { workspace, opened } = planned(t)
	openTest(opened, 'checkout', 'x-1', 'b1')
	launched(opened, 'x-1', 'a1')
	return { workspace, opened }
}

const exec = promisify(execFile)
const decisionReason = 'The recorded evidence supports this decision.'
const oracleFailure = 'The built-in AI Oracle ended without recording a decision.'

function routeBuiltin(opened: Store, type: string, harness: 'claude' | 'pi' = 'claude') {
	saveServices(opened, actor, {
		...defaultServices,
		types: { [type]: { consumer: 'builtin', confirmed: 'ai-oracle', harness } },
	})
}

function oracleHost(t: TestContext, subject: string, commands: string[][], harness: 'claude' | 'pi' = 'claude') {
	return fakeClaude(
		t,
		{
			oracle: { run: commands, response: { status: 'completed', subject, reasons: [] } },
			piUsage: 0.125,
			models: [{ provider: 'fixture', id: 'oracle-small' }],
		},
		harness
	)
}

async function packedWork(workspace: string, env: NodeJS.ProcessEnv, ...args: string[]) {
	const result = await exec(process.execPath, [binary, 'work', ...args, '--json', '--workspace', workspace], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, ...env },
	})
	return JSON.parse(result.stdout)
}

function assertOracleDecision(opened: Store, workId: string, command: string, harness = 'claude') {
	const steps = events(opened, workId)
	const decision = steps.find((event) => event.step === 'result')!
	assert.equal(decision.who, `oracle:built-in-ai-${harness}`)
	assert.deepEqual(
		{
			...one<Record<string, string>>(
				opened,
				'SELECT command, status, actor, work_id FROM operations WHERE id = ?',
				decision.operation_id
			),
		},
		{ command, status: 'completed', actor: decision.who, work_id: workId }
	)
	assert.equal(steps.filter((event) => event.step === 'claimed').length, 1)
	const last = steps.at(-1)!
	assert.equal(last.step, 'progress')
	const usage = (last.detail.items as Array<{ kind: string; costUsd?: number; observedModels?: string[] }>).find(
		(item) => item.kind === 'usage'
	)
	assert.equal(usage?.costUsd, harness === 'pi' ? 0.125 : 0.25)
	if (harness === 'pi') assert.deepEqual(usage?.observedModels, ['fixture/oracle-small'])
}

test('The built-in Oracle answers an exploration question on Pi under its own work', async ({ t }) => {
	const { workspace, opened } = explored(t)
	ended(opened, 'x-1', 'a1', [coupon])
	done(opened, 'x-1')
	const workId = latest(opened, currentAnswerWait(opened, 'checkout', 'a1/Q1').key)
	routeBuiltin(opened, 'oracle.answer', 'pi')
	saveRequestModel(opened, actor, 'fixture/oracle-small', 'pi')
	const argumentsFor = (gapId: string) => [
		'gap',
		'answer',
		'checkout',
		gapId,
		'--kind',
		'clarify',
		'--value',
		'Sale items are excluded.',
		'--source',
		'brief#promotion',
		'--rationale',
		decisionReason,
	]
	const host = oracleHost(
		t,
		'checkout',
		[argumentsFor('G1'), [...argumentsFor('a1/Q1'), '--actor', 'operator'], argumentsFor('a1/Q1')],
		'pi'
	)
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	assertOracleDecision(opened, workId, 'gap answer', 'pi')
	assert.match(host.answers().join('\n'), /cannot decide another wait/)
	assert.match(host.answers().join('\n'), /Record this decision as oracle:built-in-ai-pi/)
	assert.equal(
		one(
			opened,
			"SELECT 1 FROM decisions d JOIN operations o ON o.id = d.operation_id WHERE d.gap_id = 'G1' AND o.work_id = ?",
			workId
		),
		undefined
	)
	assert.equal(
		inbox(opened).gaps.some((gap) => gap.gapId === 'a1/Q1'),
		false
	)
	const [call] = host.called().filter((call) => call.role === 'oracle')
	assert.equal(call.args[call.args.indexOf('--model') + 1], 'fixture/oracle-small')
})

test('The built-in Oracle approves the pinned revision on Claude Code under its own work', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, approveKey(opened, 1))
	const sha256 = inbox(opened).plans[0].sha256
	routeBuiltin(opened, 'oracle.approve')
	saveRequestModel(opened, actor, 'oracle-small')
	const host = oracleHost(t, 'checkout', [
		['plan', 'approve', 'checkout@1', '--expect-sha', sha256, '--rationale', decisionReason],
	])
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	assertOracleDecision(opened, workId, 'plan approve')
	const [call] = host.called()
	assert.equal(call.args[call.args.indexOf('--model') + 1], 'oracle-small')
	assert.match(call.prompt, /checkout@1/)
	assert.match(call.prompt, /Do not visit or act on the target/)
	assert.deepEqual(inbox(opened).plans, [])
})

test('The built-in Oracle accepts a run under its own work', async ({ t }) => {
	const { workspace, opened } = finishedPlan(t)
	passRun(opened, 'run-1', 'build-1')
	const workId = latest(opened, acceptWait('run-1').key)
	const sha256 = inbox(opened).results[0].sha256
	routeBuiltin(opened, 'oracle.accept')
	const host = oracleHost(t, 'run-1', [
		['result', 'accept', 'run-1', '--expect-sha', sha256, '--rationale', decisionReason],
	])
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	assertOracleDecision(opened, workId, 'result accept')
	assert.deepEqual(inbox(opened).results, [])
})

test('The built-in Oracle triages a suspected defect under its own work', async ({ t }) => {
	const { workspace, opened } = explored(t)
	ended(opened, 'x-1', 'a1', [stacks])
	done(opened, 'x-1')
	const workId = latest(opened, triageWait('checkout', 'a1/D1').key)
	routeBuiltin(opened, 'oracle.triage')
	const host = oracleHost(t, 'checkout', [['claim', 'reject', 'checkout', 'a1/D1', '--rationale', decisionReason]])
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	assertOracleDecision(opened, workId, 'claim reject')
	assert.deepEqual(inbox(opened).claims, [])
})

async function packedUi(t: TestContext, workspace: string, env: NodeJS.ProcessEnv) {
	const server = spawn(process.execPath, [binary, 'ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, ...env },
		stdio: ['ignore', 'pipe', 'inherit'],
	})
	t.after(() => stopProcess(server))
	const lines = createInterface({ input: server.stdout })
	const [line] = await once(lines, 'line')
	return { url: (JSON.parse(line) as { url: string }).url }
}

test('The UI dispatches the built-in Oracle to allow one permission under its own work', async ({ t }) => {
	const { workspace, opened } = explored(t)
	routeBuiltin(opened, 'oracle.permit')
	const host = oracleHost(t, 'x-1', [
		['explore', 'permit', 'x-1', 'P1', '--always'],
		['explore', 'permit', 'x-1', 'P1', '--allow', '--reason', decisionReason],
	])
	const ui = await packedUi(t, workspace, host.env)
	const request = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'curl http://127.0.0.1/' },
		suggestions: [],
		cwd: workspace,
	})
	assert.equal(request.id, 'P1')
	const permit = latest(opened, permitWait('x-1', 'P1').key)
	const result = await packedWork(workspace, host.env, 'wait', permit, '--timeout', '10').catch((error) =>
		JSON.parse(error.stdout)
	)
	assert.equal(result.state, 'result', JSON.stringify({ reasons: result.reasons, commands: host.answers() }))
	assertOracleDecision(opened, permit, 'explore permit')
	assert.match(host.answers().join('\n'), /can decide only this tool call/)
	assert.equal(permissionOf(opened, 'x-1', 'P1')?.decision?.reason, decisionReason)
	const workPage = await fetch(new URL(`/work/${permit}`, ui.url))
	assert.equal(workPage.status, 200)
	assert.match(await workPage.text(), /Finished by oracle:built-in-ai-claude/)

	host.reply({ oracle: { response: { status: 'completed', subject: 'x-1', reasons: [] } } })
	const next = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'curl http://127.0.0.1/next' },
		suggestions: [],
		cwd: workspace,
	})
	const undecided = latest(opened, permitWait('x-1', next.id).key)
	const failed = await packedWork(workspace, host.env, 'wait', undecided, '--timeout', '10').catch((error) =>
		JSON.parse(error.stdout)
	)
	assert.equal(failed.state, 'failed')
	assert.deepEqual(needsYou(opened).items.find((item) => item.workId === undecided)?.failure?.reasons, [
		oracleFailure,
	])
	assert.equal(
		cli(workspace, ['explore', 'permit', 'x-1', next.id, '--deny', '--reason', 'Operator decision.']).code,
		0
	)
	assert.equal(permissionOf(opened, 'x-1', next.id)?.decision?.by, actor)
})

test('An Oracle that exits without a decision fails once and leaves the wait in Needs you', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)
	routeBuiltin(opened, 'oracle.answer')
	const host = oracleHost(t, 'checkout', [])
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'failed')
	assert.equal(host.called().length, 1)
	const ui = await packedUi(t, workspace, host.env)
	const review = await fetch(new URL('/plans/checkout@1/gaps/G1', ui.url))
	assert.equal(review.status, 200)
	assert.match(await review.text(), /The built-in AI Oracle ended without recording a decision/)
	assert.equal(latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key), workId)
	assert.deepEqual(needsYou(opened).items.find((item) => item.workId === workId)?.failure?.reasons, [oracleFailure])
	assert.equal(answer(workspace, 'G1').code, 0)
	assert.equal(
		inbox(opened).gaps.some((gap) => gap.gapId === 'G1'),
		false
	)
})

test('Both Oracle hosts expose only reads and the decision tool, which refuses another type of decision', async ({
	t,
}) => {
	for (const harness of ['claude', 'pi'] as const) {
		const { workspace, opened } = planned(t)
		const workId = latest(opened, approveKey(opened, 1))
		routeBuiltin(opened, 'oracle.approve', harness)
		const host = oracleHost(
			t,
			'checkout',
			[
				['status', 'checkout'],
				[
					'gap',
					'answer',
					'checkout',
					'G1',
					'--kind',
					'defer',
					'--value',
					'Later',
					'--rationale',
					decisionReason,
				],
				['plan', 'approve', 'checkout@1', '--rationale', decisionReason],
			],
			harness
		)
		assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
		const [call] = host.called().filter((call) => call.role === 'oracle')
		const args = call.args as string[]
		assert.equal(
			args[args.indexOf('--tools') + 1],
			harness === 'claude' ? 'Read' : `read,${toolName('oracle_command')}`
		)
		if (harness === 'claude') {
			assert(args.includes('--strict-mcp-config'))
			assert.deepEqual(Object.keys(JSON.parse(args[args.indexOf('--mcp-config') + 1]).mcpServers), [oracleServer])
			assert.deepEqual(
				args.flatMap((arg, index) => (arg === '--allowedTools' ? [args[index + 1]] : [])),
				['Read', claudeOracleToolName()]
			)
		}
		const [read, refused] = host.answers().map((line) => JSON.parse(line))
		assert.equal(read.status, 'completed')
		assert.match(refused.reasons.join(' '), /cannot run gap answer/)
		assert(inbox(opened).gaps.some((gap) => gap.gapId === 'G1'))
	}
})

test('A second answer to an exploration question names the first Oracle and writes no answer', async ({ t }) => {
	const { workspace, opened } = explored(t)
	ended(opened, 'x-1', 'a1', [coupon])
	done(opened, 'x-1')
	const workId = latest(opened, currentAnswerWait(opened, 'checkout', 'a1/Q1').key)
	routeBuiltin(opened, 'oracle.answer')
	const host = oracleHost(t, 'checkout', [
		['gap', 'answer', 'checkout', 'a1/Q1', '--kind', 'defer', '--value', 'Later', '--rationale', decisionReason],
	])
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	const person = answer(workspace, 'a1/Q1')
	assert.equal(person.code, 1)
	assert.match(person.output, /already answered by oracle:built-in-ai-claude/)
	assert.equal(all(opened, "SELECT 1 FROM journal_entries WHERE kind = 'answer'").length, 1)
})

test('Cancelling a built-in Oracle claim leaves the original wait for a person', async ({ t }) => {
	const { workspace, opened } = planned(t)
	routeBuiltin(opened, 'oracle.answer')
	const wait = currentAnswerWait(opened, 'checkout', 'G1')
	const workId = latest(opened, wait.key)
	claimBuiltinWork(opened, workId)
	const host = oracleHost(t, 'checkout', [])
	assert.equal(
		(await packedWork(workspace, host.env, 'cancel', workId, '--reason', 'Operator will answer.')).state,
		'cancelled'
	)
	assert.deepEqual(works(opened, wait.key), [workId])
	assert.deepEqual(needsYou(opened).items.find((item) => item.workId === workId)?.failure?.reasons, [
		'Operator will answer.',
	])
	assert.equal(answer(workspace, 'G1').code, 0)
	assert(!inbox(opened).gaps.some((gap) => gap.gapId === 'G1'))
})

test('A CLI plan save dispatches the confirmed approval route with no UI', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	openPlan(opened, actor, { planId: 'checkout', target: 'checkout-local@1', request: planRequest() })
	routeBuiltin(opened, 'oracle.approve')
	const host = oracleHost(t, 'checkout', [['plan', 'approve', 'checkout@1', '--rationale', decisionReason]])
	const save = spawnSync(process.execPath, [binary, 'plan', 'save', 'checkout'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, ...host.env },
		input: JSON.stringify(candidate()),
		encoding: 'utf8',
	})
	assert.equal(save.status, 0, save.stdout + save.stderr)
	const workId = latest(opened, approveKey(opened, 1))
	assert.equal((await packedWork(workspace, host.env, 'wait', workId, '--timeout', '10')).state, 'result')
	assertOracleDecision(opened, workId, 'plan approve')
})

test('A built-in Oracle gap answer requests its linked QA revision', async ({ t }) => {
	const { workspace, opened } = planned(t)
	saveServices(opened, actor, {
		...defaultServices,
		qa: { consumer: 'external', name: 'reviser' },
		types: { 'oracle.answer': { consumer: 'builtin', confirmed: 'ai-oracle', harness: 'claude' } },
		next: { ...defaultServices.next, reviseAfterAnswer: true },
	})
	const workId = latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)
	const host = oracleHost(t, 'checkout', [
		['gap', 'answer', 'checkout', 'G1', '--kind', 'defer', '--value', 'Later', '--rationale', decisionReason],
	])
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	assertOracleDecision(opened, workId, 'gap answer')
	const link = one<{ work_id: string | null; reason: string | null; type: string | null }>(
		opened,
		'SELECT l.work_id, l.reason, w.type FROM work_links l LEFT JOIN work w USING (work_id) WHERE l.cause = ?',
		workId
	)!
	assert.equal(link.reason, null)
	assert(link.work_id)
	assert.equal(link.type, 'qa.revise')
	assert.equal(events(opened, link.work_id)[0].operation_id, operationOf(opened, 'gap answer'))
})

test('A route change replaces a live built-in approval in the settings write', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const key = approveKey(opened, 1)
	const old = latest(opened, key)
	routeBuiltin(opened, 'oracle.approve')
	const route = { ...defaultServices, types: { 'oracle.approve': { consumer: 'external', name: 'reviewer' } } }
	const host = fakeClaude(t, {
		oracle: {
			before: [
				{
					argv: ['services', 'save', '--actor', 'operator'],
					env: { CHECKMATE_WORK: null },
					stdin: JSON.stringify(route),
				},
			],
			run: [['plan', 'approve', 'checkout@1', '--rationale', decisionReason]],
			response: { status: 'completed', subject: 'checkout', reasons: [] },
		},
	})
	await packedWork(workspace, host.env, 'run', old)
	const fresh = latest(opened, key)
	assert.notEqual(fresh, old)
	const cancelled = events(opened, old).find((event) => event.step === 'cancelled')
	assert(cancelled)
	assert.equal(cancelled.operation_id, operationOf(opened, 'setting set'))
	assert.equal(events(opened, fresh)[0].operation_id, cancelled.operation_id)
	assert.equal((await packedWork(workspace, host.env, 'claim', fresh, '--consumer', 'reviewer')).claim, 1)
	assert.deepEqual(steps(opened, fresh), ['requested', 'claimed'])
})

test('A CLI run finish dispatches the built-in result Oracle with no UI', async ({ t }) => {
	const { workspace, opened } = finishedPlan(t)
	recordPassingRun(opened, 'run-1', 'build-1')
	routeBuiltin(opened, 'oracle.accept')
	const host = oracleHost(t, 'run-1', [['result', 'accept', 'run-1', '--rationale', decisionReason]])
	const finish = spawnSync(
		process.execPath,
		[
			binary,
			'run',
			'finish',
			'run-1',
			'--completion',
			'completed',
			'--cleanup',
			'completed',
			'--cleanup-reason',
			'Closed.',
		],
		{ cwd: workspace, env: { ...process.env, CHECKMATE_ACTOR: actor, ...host.env }, encoding: 'utf8' }
	)
	assert.equal(finish.status, 0, finish.stdout + finish.stderr)
	const workId = latest(opened, acceptWait('run-1').key)
	assert(
		showWork(opened, workId).data.runner || steps(opened, workId).includes('claimed'),
		'Oracle runner did not start'
	)
	assert.equal((await packedWork(workspace, host.env, 'wait', workId, '--timeout', '10')).state, 'result')
	assertOracleDecision(opened, workId, 'result accept')
})

test('An Oracle host records its usage when a person decides first', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, approveKey(opened, 1))
	routeBuiltin(opened, 'oracle.approve')
	const host = fakeClaude(t, {
		oracle: {
			before: [
				{
					argv: ['plan', 'approve', 'checkout@1', '--actor', 'operator', '--rationale', decisionReason],
					env: { CHECKMATE_WORK: null },
				},
			],
			response: { status: 'completed', subject: 'checkout', reasons: [] },
		},
	})
	assert.equal((await packedWork(workspace, host.env, 'run', workId)).state, 'result')
	assert.equal(events(opened, workId).find((event) => event.step === 'result')?.who, 'operator')
	assert.equal((await packedWork(workspace, host.env, 'wait', workId, '--timeout', '10')).costUsd, 0.25)
	assert.equal(events(opened, workId).at(-1)?.who, 'oracle:built-in-ai-claude')
})

test('An expired built-in Oracle claim leaves its permission open until the request deadline', async ({ t }) => {
	const { workspace, opened } = explored(t)
	const ui = await packedUi(t, workspace, oracleHost(t, 'x-1', []).env)
	routeBuiltin(opened, 'oracle.permit')
	const made = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'ls' },
		suggestions: [],
	})
	const workId = latest(opened, permitWait('x-1', made.id).key)
	claimBuiltinWork(opened, workId)
	closeWork(opened, workId, 'expired')
	assert.equal(openPermissions(opened)[0]?.work.workId, workId)
	assert.equal(
		permissionClosedCause(opened, permissionOf(opened, 'x-1', made.id)!, new Date(made.deadline!)),
		'timeout'
	)
	assert.equal((await fetch(new URL(`/permissions/x-1/${made.id}`, ui.url))).status, 200)
	const decision = cli(workspace, ['explore', 'permit', 'x-1', made.id, '--deny', '--reason', 'Operator decision.'])
	assert.equal(decision.code, 0, decision.output)
	assert.equal(permissionOf(opened, 'x-1', made.id)?.decision?.by, actor)
})

test('A person takes over the answer work that another consumer holds, and the old token dies', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)
	const held = claimWork(opened, actor, { workId, consumer: 'bot-a' })
	const token = held.data.token as string
	assert.equal(answer(workspace, 'G1').code, 0)
	const list = events(opened, workId)
	assert.deepEqual(
		list.map((event) => event.step),
		['requested', 'claimed', 'requeued', 'claimed', 'result']
	)
	assert.deepEqual(list[2].detail, { claim: 1, cause: 'taken_over', by: actor })
	assert.deepEqual([list[3].detail.claim, list[3].detail.kind, list[4].who], [2, 'human', actor])
	assert.throws(() => reportWork(opened, actor, { token, seq: 1 }), /is not live: result/)
})

test('A wait that ends with no decision cancels its work, and a rejected plan leaves the inbox', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const first = latest(opened, approveKey(opened, 1))
	revised(opened)
	const revise = operationOf(opened, 'plan revise')
	const cancelled = events(opened, first).at(-1)!
	assert.deepEqual([cancelled.step, cancelled.operation_id], ['cancelled', revise])
	assert.equal(cancelled.detail.reason, 'The wait ended with no decision under this work.')
	const second = latest(opened, approveKey(opened, 2))
	assert.deepEqual([events(opened, second)[0].step, events(opened, second)[0].operation_id], ['requested', revise])
	const rejected = cli(workspace, ['plan', 'reject', 'checkout@2', '--rationale', 'Missing the refund case.'])
	assert.equal(rejected.code, 0, rejected.output)
	assert.deepEqual(steps(opened, second), ['requested', 'claimed', 'result'])
	assert.deepEqual(inbox(opened).plans, [])
	assert.equal(
		needsYou(opened).items.some((item) => item.kind === 'plan'),
		false
	)
})

test('Accepting a result finishes its accept work, and rejecting a claim finishes its triage work', async ({ t }) => {
	const { workspace, opened } = finishedPlan(t)
	passRun(opened, 'run-1', 'build-1')
	const accept = latest(opened, acceptWait('run-1').key)
	assert.deepEqual(events(opened, accept)[0].detail.sha256 !== undefined, true)
	const accepted = cli(workspace, ['result', 'accept', 'run-1', '--rationale', 'Looks right.'])
	assert.equal(accepted.code, 0, accepted.output)
	assert.deepEqual(steps(opened, accept), ['requested', 'claimed', 'result'])
	openTest(opened, 'checkout', 'x-1', 'b1')
	launched(opened, 'x-1', 'a1')
	ended(opened, 'x-1', 'a1', [stacks])
	done(opened, 'x-1')
	const triage = latest(opened, triageWait('checkout', 'a1/D1').key)
	const rejected = cli(workspace, ['claim', 'reject', 'checkout', 'a1/D1', '--rationale', 'Intended.'])
	assert.equal(rejected.code, 0, rejected.output)
	assert.deepEqual(steps(opened, triage), ['requested', 'claimed', 'result'])
	assert.deepEqual(events(opened, triage).at(-1)!.detail.reply, { command: 'claim reject' })
	assert.deepEqual(inbox(opened).claims, [])
})

test('A held permission request is oracle.permit work: a permit finishes it, a close or a cancel ends it', async ({
	t,
}) => {
	const { workspace, opened } = explored(t)
	launched(opened, 'x-1', 'a2')
	launched(opened, 'x-1', 'a3')
	const ui = await startUi({ workspace, holdMilliseconds: 1500 })
	t.after(() => ui.close())
	const allowed = asking(ui, workspace, 'x-1', 'a1', bash('curl http://127.0.0.1/'))
	await waitOpen(workspace, 1)
	const permit = latest(opened, permitWait('x-1', 'P1').key)
	assert.deepEqual(
		JSON.parse(one<{ body: string }>(opened, 'SELECT body FROM work WHERE work_id = ?', permit)!.body)
			.deadlineSeconds,
		2
	)
	// The permit work names the work of the test that asks as its cause.
	assert.equal(
		one<{ cause: string }>(opened, 'SELECT cause FROM work WHERE work_id = ?', permit)!.cause,
		explorationWork(opened, 'x-1')
	)
	const decided = cli(workspace, ['explore', 'permit', 'x-1', 'P1', '--allow'])
	assert.equal(decided.code, 0, decided.output)
	assert.deepEqual(await allowed, { status: 200, body: plainBody('{"behavior":"allow"}') })
	assert.deepEqual(steps(opened, permit), ['requested', 'claimed', 'result'])
	assert.deepEqual(events(opened, permit).at(-1)!.detail.reply, { command: 'explore permit', decision: 'allow' })

	const timedOut = await asking(ui, workspace, 'x-1', 'a2', bash('curl http://127.0.0.1/slow'))
	assert.deepEqual(timedOut, { status: 200, body: '' })
	assert.equal(permissionOf(opened, 'x-1', 'P2')?.decision?.cause, 'timeout')
	assert.equal(steps(opened, latest(opened, permitWait('x-1', 'P2').key)).at(-1), 'expired')

	const withdrawn = asking(ui, workspace, 'x-1', 'a3', bash('curl http://127.0.0.1/other'))
	await waitOpen(workspace, 1)
	const cancel = cli(workspace, [
		'work',
		'cancel',
		latest(opened, permitWait('x-1', 'P3').key),
		'--reason',
		'No one.',
	])
	assert.equal(cancel.code, 0, cancel.output)
	assert.deepEqual(await withdrawn, { status: 200, body: '' })
	assert.deepEqual(
		allOf(workspace, 'x-1').map((item) => [item.decision?.kind, item.decision?.cause]),
		[
			['allow', null],
			['closed', 'timeout'],
			['closed', 'withdrawn'],
		]
	)
	assert.deepEqual(openOf(workspace), [])
})

test('A permission decision after the deadline of its work is refused as a timeout', async ({ t }) => {
	const { opened } = explored(t)
	const made = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'ls' },
		suggestions: [],
		holdSeconds: 1,
	})
	await sleep(1100)
	assert.throws(
		() => decidePermission(opened, actor, { askerId: 'x-1', requestId: made.id, decision: 'allow' }),
		/closed because no answer in 10 minutes/
	)
	assert.equal(permissionOf(opened, 'x-1', made.id)?.decision, null)
	assert.deepEqual(openPermissions(opened), [])
})

function closeWork(opened: Store, workId: string, step: 'expired' | 'cancelled') {
	opened.db
		.prepare(
			`INSERT INTO work_events (work_id, at, step, who, status, detail, operation_id)
			SELECT work_id, at, ?, NULL, 'stopped', '{}', operation_id FROM work_events WHERE work_id = ? LIMIT 1`
		)
		.run(step, workId)
}

test('A claim token for one wait cannot decide another wait whose work is failed, expired, ended, or missing', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	patchGap(opened, refundLimit)
	const held = claimWork(opened, actor, {
		workId: latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key),
		consumer: 'bot-a',
	})
	const env = { CHECKMATE_WORK: held.data.token as string }
	failed(opened, currentAnswerWait(opened, 'checkout', 'G2').key, 'bot-b')
	closeWork(opened, latest(opened, currentAnswerWait(opened, 'checkout', 'G3').key), 'cancelled')
	closeWork(opened, latest(opened, approveKey(opened, 1)), 'expired')
	const refusals = [
		answer(workspace, 'G2', env),
		answer(workspace, 'G3', env),
		cli(workspace, ['plan', 'approve', 'checkout@1', '--rationale', 'Reviewed.'], undefined, env),
		cli(workspace, ['plan', 'reject', 'checkout@1', '--rationale', 'No.'], undefined, env),
	]
	for (const refused of refusals) {
		assert.notEqual(refused.code, 0, refused.output)
		assert.match(refused.output, /The claim token is for work .* It cannot (decide another wait|write plan)/)
	}
	assert.equal(one(opened, 'SELECT 1 FROM decisions'), undefined)
	assert.equal(one(opened, 'SELECT 1 FROM approvals'), undefined)
	const person = answer(workspace, 'G2')
	assert.equal(person.code, 0, person.output)
})

test('A claim token for one wait cannot decide the result of another wait', async ({ t }) => {
	const { opened } = finishedPlan(t)
	passRun(opened, 'run-1', 'b1')
	closeWork(opened, latest(opened, acceptWait('run-1').key), 'expired')
	const other = requestWork(opened, actor, {
		type: 'oracle.answer',
		subject: 'checkout',
		input: { planId: 'checkout', gapId: 'G9' },
	}).subject
	guardWorkWrites(opened, claimWork(opened, actor, { workId: other, consumer: 'bot-a' }).data.token as string)
	const sha256 = one<{ sha256: string }>(opened, "SELECT sha256 FROM results WHERE run_id = 'run-1'")!.sha256
	assert.throws(
		() => acceptResult(opened, actor, { runId: 'run-1', expectSha256: sha256, rationale: 'Passed.' }),
		/It cannot decide another wait/
	)
	assert.throws(
		() => rejectResult(opened, actor, { runId: 'run-1', expectSha256: sha256, rationale: 'No.' }),
		/It cannot decide another wait/
	)
	assert.equal(one(opened, "SELECT 1 FROM approvals WHERE subject_kind = 'result'"), undefined)
})

test('A QA claim token cannot decide guarded or unguarded Oracle waits', async ({ t }) => {
	const { opened } = planned(t)
	const sample = { input: (value: unknown) => value, check: () => [] }
	const other = requestWork(
		opened,
		actor,
		{ type: 'qa.sample', subject: 'checkout', input: {} },
		{ 'qa.sample': sample }
	)
	const token = claimWork(opened, actor, { workId: other.subject, consumer: 'qa:claude', kind: 'external' })
	guardWorkWrites(opened, token.data.token as string)
	assert.throws(
		() => approvePlan(opened, actor, { reference: 'checkout@1', rationale: 'Reviewed.' }),
		/It cannot decide another wait/
	)
	assert.equal(one(opened, 'SELECT 1 FROM approvals'), undefined)
	assert.throws(
		() =>
			answerGap(opened, actor, {
				planId: 'checkout',
				gapId: 'G2',
				kind: 'defer',
				value: 'Later.',
				rationale: 'Scope.',
			}),
		/It cannot decide another wait/
	)
	opened.work = undefined
	assert.deepEqual(steps(opened, latest(opened, currentAnswerWait(opened, 'checkout', 'G2').key)), ['requested'])
	assert.deepEqual(steps(opened, other.subject), ['requested', 'claimed'])
})

test('Two waits whose names could be read as one name get their own keys and their own work', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const longPlan = `p${'l'.repeat(95)}`
	const longTester = 'a'.repeat(450)
	plan(opened, longPlan)
	openTest(opened, longPlan, 'x-long', 'b1')
	launched(opened, 'x-long', longTester)
	ended(opened, 'x-long', longTester, [{ kind: 'question', id: 'Q1', question: 'What is the refund window?' }])
	done(opened, 'x-long')
	const long = inbox(opened).gaps.find((gap) => gap.planId === longPlan && gap.explorationId === 'x-long')!
	const twin = digest(`${longPlan}:${long.gapId}`)
	const full = candidate()
	plan(opened, 'sha256', { ...full, gaps: full.gaps.map((gap) => (gap.id === 'G2' ? { ...gap, id: twin } : gap)) })
	const listed = inbox(opened)
	assert.deepEqual(listed.problems, [])
	const waits = [...listed.gaps, ...listed.plans]
	assert.equal(new Set(waits.map((wait) => wait.key)).size, waits.length)
	assert.equal(new Set(waits.map((wait) => wait.work.workId)).size, waits.length)
	const other = listed.gaps.find((gap) => gap.planId === 'sha256' && gap.gapId === twin)!
	assert.notEqual(other.work.workId, long.work.workId)
	const token = claimWork(opened, actor, { workId: long.work.workId, consumer: 'bot-a' }).data.token as string
	const refused = cli(
		workspace,
		['gap', 'answer', 'sha256', twin, '--kind', 'defer', '--value', 'Not in scope.', '--rationale', 'Scope.'],
		undefined,
		{ CHECKMATE_WORK: token }
	)
	assert.notEqual(refused.code, 0, refused.output)
	assert.deepEqual(steps(opened, other.work.workId), ['requested'])
})

test('A write derives only the waits of the plans that it changes, and a change that the reconcile cannot place derives every wait', ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const key = currentAnswerWait(opened, 'checkout', 'G1').key
	const first = latest(opened, key)
	// A change made outside Checkmate records no scope, so only a derivation of checkout sees it.
	const outside = new DatabaseSync(join(workspace, '.checkmate/checkmate.db'))
	outside
		.prepare(
			`INSERT INTO work_events (work_id, at, step, who, status, detail, operation_id)
			SELECT work_id, ?, 'cancelled', NULL, 'stopped', '{}', operation_id FROM work WHERE work_id = ?`
		)
		.run(new Date().toISOString(), first)
	outside.close()
	plan(opened, 'other')
	assert.deepEqual(works(opened, key), [first])
	target(opened, { targetId: 'another-target' })
	assert.equal(works(opened, key).length, 2)
})

test('A cancel of an oracle work requests new work for its open wait in the same write', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const key = currentAnswerWait(opened, 'checkout', 'G1').key
	const first = latest(opened, key)
	const cancelled = cli(workspace, ['work', 'cancel', first, '--reason', 'Not now.'])
	assert.equal(cancelled.code, 0, cancelled.output)
	const [, second] = works(opened, key)
	assert.ok(second, 'The open wait must get new work.')
	assert.deepEqual(steps(opened, second), ['requested'])
	assert.deepEqual(
		inbox(opened)
			.gaps.filter((gap) => gap.planId === 'checkout' && gap.gapId === 'G1')
			.map((gap) => gap.work.workId),
		[second]
	)
})

test('Each write names the work that it changes: a decision that ends the work, and a requeue by the clock', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	// The subjects of the last change, as the live refresh of the review UI reads them.
	const lastChange = () => changesAfter(opened, 0).at(-1)!.subjects
	const workId = latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)
	const expiresAt = claimWork(opened, actor, { workId, consumer: 'bot-a', claimSeconds: 1 }).data.expiresAt as string
	while (Date.now() <= Date.parse(expiresAt)) await sleep(50)
	noChange(opened)
	assert.deepEqual(steps(opened, workId).slice(-1), ['requeued'])
	assert.ok(lastChange().includes(`work:${workId}`))
	assert.equal(answer(workspace, 'G1').code, 0)
	assert.deepEqual(steps(opened, workId).slice(-1), ['result'])
	assert.ok(lastChange().includes(`work:${workId}`))
})

test('A claim decision of one plan changes no claim of a plan whose ID matches it as a pattern', async ({ t }) => {
	const { workspace, opened } = planned(t)
	for (const [planId, explorationId] of [
		['QA_1', 'x-1'],
		['QAX1', 'x-2'],
	]) {
		plan(opened, planId)
		openTest(opened, planId, explorationId, 'b1')
		launched(opened, explorationId, 'a1')
		ended(opened, explorationId, 'a1', [stacks])
		done(opened, explorationId)
	}
	const kept = latest(opened, triageWait('QA_1', 'a1/D1').key)
	const rejected = cli(workspace, ['claim', 'reject', 'QAX1', 'a1/D1', '--rationale', 'Intended.'])
	assert.equal(rejected.code, 0, rejected.output)
	assert.deepEqual(
		inbox(opened).claims.map((claim) => claim.planId),
		['QA_1']
	)
	assert.deepEqual(steps(opened, kept), ['requested'])
})

test('A plan whose latest revision is not valid JSON changes nothing for another plan', async ({ t }) => {
	const { workspace, opened } = planned(t)
	plan(opened, 'broken')
	const kept = latest(opened, currentAnswerWait(opened, 'broken', 'G1').key)
	opened.db.exec('DROP TRIGGER plan_revisions_update')
	opened.db.exec("UPDATE plan_revisions SET body = '{' WHERE plan_id = 'broken'")
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)), [
		'requested',
		'claimed',
		'result',
	])
	openTest(opened, 'checkout', 'x-1', 'b1')
	launched(opened, 'x-1', 'a1')
	ended(opened, 'x-1', 'a1', [{ kind: 'question', id: 'Q1', question: 'What is the refund window?' }])
	done(opened, 'x-1')
	const asked = inbox(opened).gaps.find((gap) => gap.explorationId === 'x-1')!
	assert.deepEqual(steps(opened, asked.work.workId), ['requested'])
	assert.deepEqual(steps(opened, kept), ['requested'])
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.deepEqual(
		listed.body.plans.map((item: { planId: string; revision: number }) => `${item.planId}@${item.revision}`),
		['checkout@1']
	)
	assert.equal(listed.body.problems.length, 1)
	assert.equal(listed.body.problems[0].planId, 'broken')
	assert.match(cli(workspace, ['inbox']).output, /broken\tproblem\t/)
	// The save of another plan does not read the broken plan.
	assert.equal(plan(opened, 'fresh').data.revision, 1)
})

test('An oracle work that cannot be read changes nothing for another wait, and the inbox names it', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const key = currentAnswerWait(opened, 'checkout', 'G2').key
	opened.db.exec('DROP TRIGGER work_update')
	opened.db.prepare("UPDATE work SET body = '{' WHERE dedupe_key = ?").run(key)
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)), [
		'requested',
		'claimed',
		'result',
	])
	assert.equal(works(opened, key).length, 1)
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.equal(listed.body.plans.length, 1)
	assert.deepEqual(listed.body.gaps, [])
	assert.equal(listed.body.problems.length, 1)
	assert.match(listed.body.problems[0].reason, /^Question G2 has oracle work that cannot be read\./)
})

test('A plan whose waits cannot be derived does not block other writes, keeps its work, and shows as a problem', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	plan(opened, 'broken')
	const kept = latest(opened, currentAnswerWait(opened, 'broken', 'G1').key)
	opened.db.exec('DROP TRIGGER plan_revisions_update')
	opened.db.exec("UPDATE plan_revisions SET body = json_set(body, '$.gaps', json('null')) WHERE plan_id = 'broken'")
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, latest(opened, currentAnswerWait(opened, 'checkout', 'G1').key)), [
		'requested',
		'claimed',
		'result',
	])
	assert.deepEqual(steps(opened, kept), ['requested'])
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.deepEqual(
		listed.body.gaps.map((gap: { planId: string; gapId: string }) => `${gap.planId}:${gap.gapId}`),
		['checkout:G2']
	)
	assert.equal(listed.body.problems.length, 1)
	assert.equal(listed.body.problems[0].planId, 'broken')
	assert.match(cli(workspace, ['inbox']).output, /broken\tproblem\t/)
	assert.equal(needsYou(opened).problems.length, 1)
})

function failed(opened: Store, key: string, consumer = 'bot-a') {
	const workId = latest(opened, key)
	const token = claimWork(opened, actor, { workId, consumer }).data.token as string
	failWork(opened, actor, { token, cause: 'refused', reasons: ['The source does not say.'] })
	return workId
}

test('A failed oracle work is not requested again: the inbox says what happened, and a person decides the wait', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const workId = failed(opened, currentAnswerWait(opened, 'checkout', 'G1').key)
	noChange(opened)
	assert.deepEqual(works(opened, currentAnswerWait(opened, 'checkout', 'G1').key), [workId])
	const waiting = inbox(opened).gaps.find((gap) => gap.gapId === 'G1')!
	assert.deepEqual(
		[waiting.work.state, waiting.work.failure],
		['failed', { by: 'bot-a', reasons: ['The source does not say.'] }]
	)
	assert.match(
		cli(workspace, ['inbox']).output,
		/checkout@1\/G1\tgap\t.*\tbot-a failed this work: The source does not say\. Decide it yourself or change its route\./
	)
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.equal(one<{ n: number }>(opened, "SELECT count(*) AS n FROM decisions WHERE gap_id = 'G1'")!.n, 1)
	assert.deepEqual(steps(opened, workId), ['requested', 'claimed', 'failed', 'wait_ended'])
	assert.equal(events(opened, workId).at(-1)!.operation_id, operationOf(opened, 'gap answer'))
	assert.equal(
		inbox(opened).gaps.some((gap) => gap.gapId === 'G1'),
		false
	)
	assert.doesNotMatch(cli(workspace, ['inbox']).output, /G1/)
})

function patchGap(opened: Store, gap: object | null) {
	const reply = patchPlan(opened, actor, { reference: 'checkout', patch: { gaps: { G3: gap } } })
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
}

const refundLimit = {
	severity: 'blocking',
	requirementIds: ['R3'],
	testIds: ['T3'],
	question: 'Is there a refund limit?',
	consequence: 'The refund total cannot be asserted.',
}

test('A wait that opens again after its failed work ended gets new work, and the inbox shows no old failure', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	patchGap(opened, refundLimit)
	const key = currentAnswerWait(opened, 'checkout', 'G3').key
	const old = failed(opened, key)
	patchGap(opened, null)
	assert.deepEqual(steps(opened, old), ['requested', 'claimed', 'failed', 'wait_ended'])
	assert.deepEqual(works(opened, key), [old])
	patchGap(opened, { ...refundLimit, question: 'Is there a refund limit for each order?' })
	const fresh = latest(opened, currentAnswerWait(opened, 'checkout', 'G3').key)
	assert.notEqual(fresh, old)
	assert.deepEqual(steps(opened, fresh), ['requested'])
	const waiting = inbox(opened).gaps.find((gap) => gap.gapId === 'G3')!
	assert.deepEqual([waiting.work.workId, waiting.work.state, waiting.work.failure], [fresh, 'requested', null])
	assert.doesNotMatch(cli(workspace, ['inbox']).output, /failed this work/)
	const token = claimWork(opened, actor, { workId: fresh, consumer: 'bot-b' }).data.token as string
	const answered = answer(workspace, 'G3', { CHECKMATE_WORK: token })
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, fresh), ['requested', 'claimed', 'result'])
})

test('A plan that changes after its approval work failed gets new approval work for the new content', async ({ t }) => {
	const { opened } = planned(t)
	const before = approveKey(opened, 1)
	const old = failed(opened, before)
	patchGap(opened, refundLimit)
	const after = approveKey(opened, 2)
	assert.notEqual(after, before)
	assert.deepEqual(steps(opened, old), ['requested', 'claimed', 'failed', 'wait_ended'])
	const waiting = inbox(opened).plans[0]
	assert.deepEqual(
		[waiting.work.workId, waiting.work.state, waiting.work.failure],
		[latest(opened, after), 'requested', null]
	)
})

test('A guarded approval follows its own route, and a consumer claim cannot promote a plan', async ({ t }) => {
	const { opened } = planned(t)
	const key = approveKey(opened, 1)
	const approve = () => approvePlan(opened, actor, { reference: 'checkout@1', rationale: 'Reviewed.' })
	const held = claimWork(opened, actor, { workId: latest(opened, key), consumer: 'bot-a' })
	guardWrites(opened, { CHECKMATE_WORK: held.data.token as string })
	assert.throws(approve, /oracle.approve is guarded. Its route is human/)
	assert.equal(one(opened, "SELECT 1 FROM approvals WHERE subject_kind = 'plan'"), undefined)
	assert.throws(
		() =>
			promotePlan(opened, actor, { reference: 'checkout@1', runId: 'run-1', build: 'b1', rationale: 'Passed.' }),
		/It cannot write plan promote/
	)
	opened.work = undefined
	opened.authorize = undefined
	saveServices(opened, actor, {
		...defaultServices,
		types: { 'oracle.approve': { consumer: 'external', name: 'bot-b' } },
	})
	guardWorkWrites(opened, held.data.token as string)
	assert.throws(approve, /The claim of .* is not live: cancelled/)
	opened.work = undefined
	const wrong = claimWork(opened, actor, { workId: latest(opened, key), consumer: 'bot-a' })
	guardWorkWrites(opened, wrong.data.token as string)
	assert.throws(approve, /Its route is external, so bot-a cannot decide it/)
	opened.work = undefined
	saveServices(opened, actor, {
		...defaultServices,
		types: { 'oracle.approve': { consumer: 'external', name: 'bot-a' } },
	})
	const right = claimWork(opened, actor, { workId: latest(opened, key), consumer: 'bot-a' })
	guardWorkWrites(opened, right.data.token as string)
	approve()
	opened.work = undefined
	assert.deepEqual(steps(opened, latest(opened, key)), ['requested', 'claimed', 'result'])
})

test('A store opens only when the oracle work rule is loaded', async ({ t }) => {
	const script = "import('./plugin/src/store.ts').then((store) => store.openStore(process.argv[1]))"
	const opened = spawnSync(process.execPath, ['-e', script, directory(t)], { encoding: 'utf8' })
	assert.notEqual(opened.status, 0)
	assert.match(opened.stderr, /No oracle work rule is loaded/)
})

test('A route change requests fresh approval work for an open wait whose work failed', async ({ t }) => {
	const { opened, workspace } = planned(t)
	const key = approveKey(opened, 1)
	const old = failed(opened, key)
	const route = { ...defaultServices, types: { 'oracle.approve': { consumer: 'external', name: 'reviewer' } } }
	const saved = cli(workspace, ['services', 'save'], route)
	assert.equal(saved.code, 0, saved.output)
	const fresh = latest(opened, key)
	assert.notEqual(fresh, old)
	assert.deepEqual(steps(opened, fresh), ['requested'])
	assert.deepEqual(steps(opened, old), ['requested', 'claimed', 'failed', 'wait_ended'])
})

test('An external permission Stop ends the asking exploration or chat in the decision write', async ({ t }) => {
	const { opened, workspace } = explored(t)
	saveServices(opened, actor, {
		...defaultServices,
		oracle: { consumer: 'external', name: 'reviewer' },
	})
	const ui = await startUi({ workspace })
	t.after(() => ui.close())
	const chat = askRequest(opened, actor, { text: 'Read the ticket.', context: { planId: null, record: null } })
	const turn = turnWork(opened, chat)!
	claimBuiltinWork(opened, turn)
	const exploration = explorationWork(opened, 'x-1')!
	for (const [asker, owner] of [
		['x-1', exploration],
		[chat, turn],
	]) {
		const permission = requestPermission(opened, {
			askerId: asker,
			who: 'worker',
			tool: 'Bash',
			input: { command: 'true' },
			suggestions: [],
		})
		const permit = latest(opened, permitWait(asker, permission.id).key)
		const token = claimWork(opened, actor, { workId: permit, consumer: 'reviewer' }).data.token as string
		const stop = cli(workspace, ['explore', 'permit', asker, permission.id, '--stop'], undefined, {
			CHECKMATE_WORK: token,
		})
		assert.equal(stop.code, 0, stop.output)
		assert.equal(showWork(opened, owner).data.state, 'cancelled')
		assert.equal(steps(opened, permit).at(-1), 'result')
		assert.equal(
			events(opened, owner).find((event) => event.step === 'cancelled')!.operation_id,
			events(opened, permit).at(-1)!.operation_id
		)
	}
})

test('Needs you stays available and names an unreadable Oracle wait alongside healthy waits', async ({ t }) => {
	const { workspace, opened } = explored(t)
	const permission = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'true' },
		suggestions: [],
	})
	const permit = permitWait('x-1', permission.id).key
	const approval = approveKey(opened, 1)
	opened.db.exec('DROP TRIGGER work_update')
	opened.db.prepare("UPDATE work SET body = '{' WHERE dedupe_key IN (?, ?)").run(approval, permit)
	const ui = await startUi({ workspace })
	t.after(() => ui.close())
	const response = await fetch(ui.url)
	assert.equal(response.status, 200)
	const page = await response.text()
	assert.match(page, /Plan checkout@1 has oracle work that cannot be read/)
	assert.match(page, /Permission x-1\/P1 has oracle work that cannot be read/)
	assert.match(page, /Answer 2 blocking questions/)
	assert.deepEqual(
		needsYou(opened)
			.items.filter((item) => item.group === 'blocking')
			.map((item) => item.id),
		['G1', 'G2']
	)
})
