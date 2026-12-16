import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { test, type TestContext } from '../context.ts'
import { actor, directory, plan, profile, store, target } from '../support.ts'
import { fakeClaude, type FakeReplies } from '../claude.ts'
import { binary } from './packed-cli.ts'
import { all, one, type Store } from '../../plugin/src/store.ts'
import { defaultServices, routeOf, saveServices } from '../../plugin/src/settings.ts'
import { authenticationHint } from '../../plugin/src/sessions.ts'
import { owe, owedCleanups } from '../../plugin/src/resets.ts'
import { openExploration } from '../../plugin/src/explorations.ts'
import { requestTurn } from '../../plugin/src/assistant.ts'
import { expiredTurnText, requestOf, turnWork } from '../../plugin/src/requests.ts'
import {
	cancelWork,
	claimBuiltinWork,
	claimWork,
	dispatchWork,
	endClaimProcesses,
	finishWork,
	hasOwnedProcesses,
	loadWork,
	releaseWork,
	settleWork,
	startRunnerOf,
	startWorkRunner,
	takeWork,
} from '../../plugin/src/work.ts'

type Env = Record<string, string | undefined>

function prepared(t: TestContext, replies: FakeReplies = { request: 'Done.' }) {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const host = fakeClaude(t, replies)
	const env: Env = { ...process.env, ...host.env, CHECKMATE_HARNESS: 'claude', CHECKMATE_ACTOR: 'oracle' }
	delete env.CHECKMATE_OWNER
	delete env.CHECKMATE_WORK
	return { workspace, opened, host, env }
}

// A turn in a new chat, or the next turn of chatId.
function turn(opened: Store, env: Env, text: string, chatId: string | null = null) {
	const requestId = requestTurn(opened, 'oracle', env, { text, context: { planId: null, record: null }, chatId })
	return { requestId, workId: turnWork(opened, requestId)!, chatId: requestOf(opened, requestId)!.conversation }
}

function refusalOf(action: () => unknown) {
	try {
		action()
	} catch (error) {
		return (error as Error).message
	}
	assert.fail('The action was not refused')
}

async function until(check: () => boolean, what: string, milliseconds = 20000) {
	const deadline = Date.now() + milliseconds
	while (Date.now() < deadline) {
		if (check()) return
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	throw Error(`${what} did not happen in time`)
}

function stateOf(opened: Store, requestId: string) {
	return requestOf(opened, requestId)!.state
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

function markerOf(workspace: string, workId: string) {
	return join(workspace, '.checkmate', 'runtime', 'runners', `${workId}.0`)
}

// Runs action as if the clock is seconds later. Only this process sees the later time.
function later<T>(seconds: number, action: () => T) {
	const Real = Date
	class Later extends Real {
		constructor(...args: unknown[]) {
			if (args.length) super(...(args as [string]))
			else super(Real.now() + seconds * 1000)
		}
		static now() {
			return Real.now() + seconds * 1000
		}
	}
	globalThis.Date = Later as DateConstructor
	try {
		return action()
	} finally {
		globalThis.Date = Real
	}
}

function command(workspace: string, env: Env, args: string[], input = '', through: string[] = []) {
	return new Promise<{ code: number | null; body: ReturnType<typeof JSON.parse>; output: string }>(
		(resolve, reject) => {
			const child = spawn(process.execPath, [...through, binary, ...args, '--workspace', workspace, '--json'], {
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

test('A1: a chat turn is one write of the request and its work, with one attempt, no deadline, and no route; a route for assistant.turn is refused, and a person cannot take or claim the work', async ({
	t,
}) => {
	const { opened, env } = prepared(t)
	const { requestId, workId, chatId } = turn(opened, env, 'What is open?')
	const asked = one<{ operation_id: string }>(
		opened,
		'SELECT operation_id FROM requests WHERE request_id = ?',
		requestId
	)!
	const work = one<{ operation_id: string; type: string; subject: string; dedupe_key: string; body: string }>(
		opened,
		'SELECT operation_id, type, subject, dedupe_key, body FROM work WHERE work_id = ?',
		workId
	)!
	assert.equal(work.operation_id, asked.operation_id)
	assert.deepEqual(
		[work.type, work.subject, work.dedupe_key],
		['assistant.turn', chatId, `assistant.turn:${requestId}`]
	)
	const body = JSON.parse(work.body)
	assert.deepEqual([body.attempts, body.deadlineSeconds, body.requestedBy], [1, null, 'oracle'])
	assert.deepEqual([body.input.requestId, body.input.chatId, body.input.harness], [requestId, chatId, 'claude'])
	assert.equal(
		refusalOf(() => routeOf(opened, 'assistant.turn')),
		'assistant.turn has no route. Core owns the assistant.'
	)
	assert.match(
		refusalOf(() =>
			saveServices(opened, actor, { ...defaultServices, types: { 'assistant.turn': { consumer: 'builtin' } } })
		),
		/assistant\.turn has no route/
	)
	assert.match(
		refusalOf(() => takeWork(opened, 'dana', { workId })),
		/Core owns the assistant/
	)
	assert.match(
		refusalOf(() => claimWork(opened, 'dana', { workId, consumer: 'dana', kind: 'human' })),
		/only its runner claims it/
	)
	assert.match(
		refusalOf(() => claimWork(opened, 'bot', { workId, consumer: 'bot' })),
		/only its runner claims it/
	)
	assert.deepEqual(
		all<{ step: string }>(opened, 'SELECT step FROM work_events WHERE work_id = ?', workId).map((row) => row.step),
		['requested']
	)
})

test('A2: the turn rule — with three turns claimed a fourth runner is refused and its marker is gone; two turns of one chat never run together; the later turn waits for the earlier one; dispatch starts the waiting turn when the rule passes', async ({
	t,
}) => {
	const { workspace, opened, env } = prepared(t)
	const running = [turn(opened, env, 'One.'), turn(opened, env, 'Two.'), turn(opened, env, 'Three.')]
	const tokens = running.map((item) => claimBuiltinWork(opened, item.workId).data.token as string)
	const fourth = turn(opened, env, 'Four.')
	assert.equal(startRunnerOf(opened, fourth.workId, env), null)
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, fourth.workId)),
		/Waiting: 3 chats are working, and up to 3 run at once\./
	)
	// A runner that a race started anyway is refused in the claim write, and it removes its marker.
	assert.equal(startWorkRunner(workspace, fourth.workId, 0, env), true)
	await until(() => !existsSync(markerOf(workspace, fourth.workId)), 'The refused runner removing its marker')
	assert.equal(loadWork(opened, fourth.workId, new Date()).state.state, 'requested')
	assert.equal(stateOf(opened, fourth.requestId), 'waiting')
	const log = join(workspace, '.checkmate', 'tmp', `work-${fourth.workId}.log`)
	await until(() => /Waiting: 3 chats are working/.test(readFileSync(log, 'utf8')), 'The runner logging its refusal')
	cancelWork(opened, 'oracle', { workId: fourth.workId, reason: 'Not needed.' })

	// Two turns of one chat: the second waits while the first runs, and it waits behind the first.
	const first = running[0]
	const second = turn(opened, env, 'One again.', first.chatId)
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, second.workId)),
		/Waiting for the turn before it in this chat to finish\./
	)
	const other = turn(opened, env, 'Other chat.')
	const otherNext = turn(opened, env, 'Other chat again.', other.chatId)
	finishWork(opened, 'assistant:claude', { token: tokens[1], reply: { answer: 'Two done.' } })
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, otherNext.workId)),
		/Waiting for the turn before it in this chat to finish\./
	)
	cancelWork(opened, 'oracle', { workId: other.workId, reason: 'Not needed.' })
	cancelWork(opened, 'oracle', { workId: otherNext.workId, reason: 'Not needed.' })

	// Dispatch starts nothing while the first turn runs, and starts the second turn when the first ends.
	assert.deepEqual(dispatchWork(opened, env, true).started, [])
	finishWork(opened, 'assistant:claude', { token: tokens[0], reply: { answer: 'One done.' } })
	assert.deepEqual(dispatchWork(opened, env, true).started, [second.workId])
	await until(() => stateOf(opened, second.requestId) === 'answered', 'The second turn answering')
	finishWork(opened, 'assistant:claude', { token: tokens[2], reply: { answer: 'Three done.' } })

	// A claim whose clock has passed still runs until its end is stored and no process of it is left.
	const expiring = turn(opened, env, 'Expiring.')
	claimBuiltinWork(opened, expiring.workId)
	const after = turn(opened, env, 'After it.', expiring.chatId)
	assert.match(
		later(200, () => refusalOf(() => claimBuiltinWork(opened, after.workId))),
		/Waiting for the turn before it in this chat to finish\./
	)
	assert.equal(
		later(200, () => settleWork(opened)),
		1
	)
	const record = join(workspace, '.checkmate', 'runtime', 'owned', `${expiring.workId}.1`)
	mkdirSync(dirname(record), { recursive: true })
	writeFileSync(record, '[]')
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, after.workId)),
		/Waiting for the turn before it in this chat to finish\./
	)
	rmSync(record)
	assert.equal(claimBuiltinWork(opened, after.workId).status, 'completed')
})

test('A2: only the review UI starts a chat turn — a work write of the CLI dispatches other work but leaves a waiting turn waiting', async ({
	t,
}) => {
	const { workspace, opened, env } = prepared(t)
	const waiting = turn(opened, env, 'Wait for the review UI.')
	const other = turn(opened, env, 'Another chat.')
	const cancelled = await command(workspace, env, ['work', 'cancel', other.workId, '--reason', 'Not needed.'])
	assert.equal(cancelled.code, 0, cancelled.output)
	assert.equal(existsSync(markerOf(workspace, waiting.workId)), false, 'The CLI started a runner for a chat turn.')
	assert.equal(stateOf(opened, waiting.requestId), 'waiting')
})

test('A2: a consumer that asks for the next work gets routed work, not a waiting chat turn', async ({ t }) => {
	const { workspace, opened, env } = prepared(t)
	target(opened)
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'external', name: 'bot-a' } })
	const waiting = turn(opened, env, 'Wait for the review UI.')
	const requested = await command(workspace, env, ['qa', 'setup', 'checkout-local'])
	assert.equal(requested.code, 0, requested.output)
	const next = await command(workspace, env, ['work', 'next'])
	assert.equal(next.code, 0, next.output)
	assert.equal(next.body.work?.type, 'qa.setup', next.output)
	assert.equal(stateOf(opened, waiting.requestId), 'waiting')
})

test('A3: the state of a turn follows its work — answered, failed with a reason and a hint, stopped, and interrupted by an expired claim; a second attempt never runs, and no state event is written', async ({
	t,
}) => {
	const { workspace, opened, host, env } = prepared(t, {
		request: {
			result: 'The plan has two open gaps.',
			tools: [{ name: 'Read', input: { file_path: 'ticket.md' } }],
		},
	})
	const answered = turn(opened, env, 'What is open?')
	assert.equal(stateOf(opened, answered.requestId), 'waiting')
	assert.equal(startRunnerOf(opened, answered.workId, env), 'started')
	await until(() => stateOf(opened, answered.requestId) === 'answered', 'The answer')
	assert.equal(requestOf(opened, answered.requestId)!.reply, 'The plan has two open gaps.')
	const shown = await command(workspace, env, ['work', 'show', answered.workId])
	assert.equal(shown.body.state, 'result', shown.output)
	assert.equal(shown.body.events.at(-1).detail.reply.answer, 'The plan has two open gaps.')
	assert.equal(requestOf(opened, answered.requestId)!.activity.length, 1)
	assert.equal(
		shown.body.events.flatMap((event: { detail: { items?: Array<{ kind: string }> } }) =>
			(event.detail.items ?? []).filter((item) => item.kind === 'activity')
		).length,
		0
	)
	const waited = await command(workspace, env, ['work', 'wait', answered.workId, '--timeout', '5'])
	assert.deepEqual([waited.code, waited.body.answer], [0, 'The plan has two open gaps.'], waited.output)

	host.reply({ request: { isError: true, result: 'Invalid API key. Authentication error.' } })
	const failed = turn(opened, env, 'Again.', answered.chatId)
	startRunnerOf(opened, failed.workId, env)
	await until(() => stateOf(opened, failed.requestId) === 'failed', 'The failure')
	const failure = requestOf(opened, failed.requestId)!
	assert.match(failure.reason!, /^claude ended with an error: Invalid API key\. Authentication error\./)
	assert.equal(failure.hint, authenticationHint)

	host.reply({ request: '!hang' })
	const stopped = turn(opened, env, 'Wait for me.', answered.chatId)
	// The failed turn runs until its runner removes the record of its processes.
	await until(() => !hasOwnedProcesses(opened, failed.workId), 'The failed turn removing its record')
	startRunnerOf(opened, stopped.workId, env)
	await until(() => host.answers().includes('hanging'), 'The host starting')
	assert.equal(stateOf(opened, stopped.requestId), 'running')
	cancelWork(opened, 'oracle', { workId: stopped.workId, reason: 'Stopped by you.' })
	assert.equal(stateOf(opened, stopped.requestId), 'stopped')
	assert.equal(requestOf(opened, stopped.requestId)!.reason, 'Stopped by you.')

	// The runner is killed, so nothing keeps the claim. When the claim expires, the turn is interrupted.
	const lost = turn(opened, env, 'And again.', answered.chatId)
	await until(() => startRunnerOf(opened, lost.workId, env) === 'started', 'The runner of the lost turn starting')
	await until(() => loadWork(opened, lost.workId, new Date()).state.state === 'claimed', 'The claim of the lost turn')
	await until(() => host.answers().filter((line) => line === 'hanging').length === 2, 'The second host starting')
	const runner = (JSON.parse(readFileSync(markerOf(workspace, lost.workId), 'utf8')) as { pid: number }).pid
	process.kill(runner, 'SIGKILL')
	await until(() => !alive(runner), 'The runner ending')
	assert.equal(stateOf(opened, lost.requestId), 'running')
	assert.equal(
		later(200, () => settleWork(opened)),
		1
	)
	const interrupted = requestOf(opened, lost.requestId)!
	assert.equal(interrupted.state, 'interrupted')
	assert.equal(interrupted.reason, expiredTurnText)
	assert.deepEqual(dispatchWork(opened, env, true).started, [])
	assert.equal(all(opened, "SELECT 1 FROM work_events WHERE work_id = ? AND step = 'claimed'", lost.workId).length, 1)
	endClaimProcesses(opened, lost.workId, 1)
	assert.deepEqual(
		all(opened, "SELECT 1 FROM turn_steps WHERE step IN ('state', 'stop')"),
		[],
		'A turn wrote a state of its own.'
	)
})

test('A4: the host of a turn has the owner mark and the claim token; its writes carry the work and are saved this turn; a write with an unknown token is refused', async ({
	t,
}) => {
	const patch = JSON.stringify({ tests: { T1: { title: 'Order total' } } })
	const edit = ['plan', 'edit', 'checkout@1', '--patch', '--rationale', 'Rename T1.']
	const next = ['plan', 'edit', 'checkout@2', '--patch', '--rationale', 'Rename T1 again.']
	const { opened, host, env } = prepared(t, {
		request: {
			run: [
				{ argv: edit, stdin: patch },
				{ argv: next, stdin: patch, env: { CHECKMATE_WORK: 'unknown' } },
			],
			result: 'Renamed T1.',
		},
	})
	target(opened)
	plan(opened)
	const asked = turn(opened, env, 'Rename T1.')
	startRunnerOf(opened, asked.workId, env)
	await until(() => stateOf(opened, asked.requestId) === 'answered', 'The answer')
	const call = host.called().find((item: { role: string }) => item.role === 'request')
	assert.ok(call.env.includes('CHECKMATE_OWNER'), call.env.join(' '))
	assert.ok(call.env.includes('CHECKMATE_WORK'), call.env.join(' '))
	assert.deepEqual(
		host.answers().filter((line) => line.startsWith('ran ')),
		[`ran ${edit.join(' ')} 0`, `ran ${next.join(' ')} 1`]
	)
	const said = host.answers().filter((line) => line.startsWith('said '))
	assert.match(JSON.parse(said[1].slice('said '.length)), /The claim token is not known./)
	assert.deepEqual(
		all<{ status: string; work_id: string | null }>(
			opened,
			"SELECT status, work_id FROM operations WHERE command = 'plan edit' AND status = 'completed'"
		).map((row) => ({ ...row })),
		[{ status: 'completed', work_id: asked.workId }]
	)
	const changes = requestOf(opened, asked.requestId)!.changes
	assert.equal(changes.length, 1, JSON.stringify(changes))
	assert.match(JSON.stringify(changes[0]), /checkout/)
})

test('A5: a stop cancels the turn before any process ends, then ends the host and its detached marked child and removes the record; a process in the same group without the mark stays', async ({
	t,
}) => {
	const { workspace, opened, host, env } = prepared(t, { request: { spawn: true, hang: true } })
	const asked = turn(opened, env, 'Work for a while.')
	startRunnerOf(opened, asked.workId, env)
	await until(() => host.answers().includes('hanging'), 'The host starting')
	const runner = (JSON.parse(readFileSync(markerOf(workspace, asked.workId), 'utf8')) as { pid: number }).pid
	const [, marked, sibling] = host
		.answers()
		.find((line) => line.startsWith('spawned '))!
		.split(' ')
		.map(Number)
	const hostPid = (host.called().find((item: { role: string }) => item.role === 'request') as { pid: number }).pid
	t.after(() => {
		for (const pid of [marked, sibling, hostPid])
			try {
				process.kill(pid, 'SIGKILL')
			} catch {}
	})
	const record = join(workspace, '.checkmate', 'runtime', 'owned', `${asked.workId}.1`)
	assert.ok(existsSync(record), 'The claim has no record of its processes.')
	cancelWork(opened, 'oracle', { workId: asked.workId, reason: 'Stopped by you.' })
	await until(() => !alive(hostPid) && !alive(marked) && !alive(runner), 'The runner and its marked processes ending')
	assert.ok(host.answers().includes('signalled cancelled=1'), host.answers().join('\n'))
	assert.equal(stateOf(opened, asked.requestId), 'stopped')
	// The runner saw the child of the host, which has no mark. It gets no signal, and the record stays for it.
	assert.ok(alive(sibling), 'A process without the mark ended: a group signal was used.')
	process.kill(sibling, 'SIGKILL')
	await until(() => !alive(sibling), 'The unmarked child ending')
	const ended = endClaimProcesses(opened, asked.workId, 1)
	assert.deepEqual([ended.left, ended.unproven], [[], []])
	assert.equal(ended.unknown, undefined)
	assert.equal(existsSync(record), false, 'The record of the claim stays.')
})

test('A6: a chat turn changes the plan mode and cancels work directly, while a consumer token cannot cancel other work', async ({
	t,
}) => {
	const { opened, workspace, env } = prepared(t)
	target(opened)
	plan(opened)
	openExploration(opened, actor, { planId: 'checkout', build: 'build-1', explorationId: 'x-1' })
	writeFileSync(join(workspace, 'ticket.md'), 'Use stored tests.\n')
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const setup = await command(workspace, env, ['qa', 'setup', 'checkout-local'])
	assert.equal(setup.code, 0, setup.output)
	const claimed = await command(workspace, env, ['work', 'claim', setup.body.workId, '--consumer', 'qa'])
	assert.equal(claimed.code, 0, claimed.output)
	const asked = turn(opened, env, 'Use plan mode and stop the other chat.')
	const other = turn(opened, env, 'Wait for the operator.')
	const mode = ['plan', 'mode', 'checkout', 'plan', '--rationale', 'Use stored tests.']
	const stop = ['work', 'cancel', other.workId, '--reason', 'The operator stopped the turn.']
	const consumer = { ...env, CHECKMATE_WORK: claimed.body.token as string }
	const consumerWrites = [
		mode,
		stop,
		['work', 'cancel', setup.body.workId, '--reason', 'The consumer stops its own work.'],
		['work', 'claim', other.workId, '--consumer', 'qa'],
		['work', 'run', other.workId],
		['work', 'recover'],
		['work', 'unfence', other.workId, '--reason', 'The consumer frees a fence.'],
		['qa', 'setup', 'checkout-local'],
		['qa', 'plan', 'checkout', '--build', 'build-1'],
		['qa', 'revise', 'checkout'],
		['qa', 'execute', 'run-1'],
		['factory', 'build', 'checkout'],
		['factory', 'fix', 'checkout'],
		['claim', 'handoff', 'checkout', 'D1'],
		['services', 'save'],
		['plan', 'promote', 'checkout@1', '--build', 'build-1', '--rationale', 'Stable.'],
		['plan', 'approve', 'checkout@1', '--rationale', 'Stable.'],
		['plan', 'reject', 'checkout@1', '--rationale', 'Unstable.'],
		['test', 'checkout', '--source', 'ticket.md'],
		['explore', 'start', 'checkout', '--build', 'build-1'],
		['explore', 'follow', 'x-1'],
		['explore', 'stop', 'x-1', '--reason', 'Enough.'],
		['run', 'begin', 'run-1', 'checkout@1', '--build', 'build-1'],
		['run', 'resume', 'run-1'],
		['run', 'permanent', 'run-2', 'checkout', '--build', 'build-1'],
		['scope', 'drop', 'checkout', 'R1', '--source', 'ticket.md', '--rationale', 'Out of scope.'],
		['harvest', 'x-1'],
		['cleanup', 'run-1'],
		['cleanup', 'run-1', '--forget'],
		['target', 'lease', 'set', 'checkout-local', 'slot', '--per', 'work'],
		['target', 'lease', 'remove', 'checkout-local', 'slot'],
		['target', 'instance', 'add', 'checkout-local', 'other', '--entry', 'web=http://127.0.0.1:9'],
		['target', 'save', 'another-target'],
	]
	for (const args of consumerWrites) {
		const input = args.includes('--entry')
			? ''
			: JSON.stringify(
					args[0] === 'target' && args[1] === 'save'
						? profile({ targetId: 'another-target' })
						: defaultServices
				)
		const refused = await command(workspace, consumer, args, input)
		assert.equal(refused.code, 1, `${args.join(' ')}: ${refused.output}`)
		assert.match(refused.body.reasons.join(' '), /The claim token is for work .* It cannot write /)
	}
	assert.equal(
		(await command(workspace, consumer, ['target', 'save', 'checkout-local'], JSON.stringify(profile()))).code,
		0
	)
	assert.equal(stateOf(opened, other.requestId), 'waiting')

	const turnHost = fakeClaude(t, {
		request: { run: [mode, stop], result: 'Plan mode set. The other chat was stopped.' },
	})
	startRunnerOf(opened, asked.workId, { ...env, ...turnHost.env })
	await until(() => stateOf(opened, asked.requestId) === 'answered', 'The answer')
	assert.deepEqual(
		turnHost.answers().filter((line) => line.startsWith('ran ')),
		[`ran ${mode.join(' ')} 0`, `ran ${stop.join(' ')} 0`]
	)
	assert.equal(stateOf(opened, other.requestId), 'stopped')
	assert.deepEqual(
		all<{ command: string; actor: string; work_id: string }>(
			opened,
			"SELECT command, actor, work_id FROM operations WHERE status = 'completed' AND command IN ('plan mode', 'work cancel') ORDER BY rowid"
		).map((row) => ({ ...row })),
		[
			{ command: 'plan mode', actor: `oracle via request ${asked.requestId}`, work_id: asked.workId },
			{ command: 'work cancel', actor: `oracle via request ${asked.requestId}`, work_id: asked.workId },
		]
	)
	assert.match(requestOf(opened, asked.requestId)!.changes[0].text, /plan mode checkout/)
})

test('A9: expired and released turn tokens cannot write settings or retry a cleanup', async ({ t }) => {
	const { opened, workspace, env } = prepared(t)
	target(opened)
	plan(opened)
	const marker = join(workspace, 'cleanup-ran')
	owe(
		opened,
		'run-old',
		{
			owner: 'environment',
			command: null,
			policy: { text: 'Fixture data.' },
			cleanup: [process.execPath, '-e', `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'done')`],
		},
		'lease-old'
	)
	const expired = turn(opened, env, 'Expire.')
	const expiredToken = claimBuiltinWork(opened, expired.workId).data.token as string
	later(200, () => settleWork(opened))
	const released = turn(opened, env, 'Release.')
	const releasedToken = claimBuiltinWork(opened, released.workId).data.token as string
	releaseWork(opened, actor, { token: releasedToken })
	for (const token of [expiredToken, releasedToken]) {
		for (const args of [
			['plan', 'mode', 'checkout', 'plan', '--rationale', 'Use stored tests.'],
			['target', 'lease', 'set', 'checkout-local', 'slot', '--per', 'work'],
			['cleanup', 'run-old'],
			['cleanup', 'run-old', '--forget'],
		]) {
			const refused = await command(workspace, { ...env, CHECKMATE_WORK: token }, args)
			assert.equal(refused.code, 1, refused.output)
			assert.match(refused.body.reasons.join(' '), /is not live/)
		}
	}
	assert.deepEqual(
		owedCleanups(opened).map((debt) => debt.id),
		['run-old']
	)
	assert.equal(existsSync(marker), false)
	const live = turn(opened, env, 'Retry cleanup.')
	const liveToken = claimBuiltinWork(opened, live.workId).data.token as string
	const done = await command(workspace, { ...env, CHECKMATE_WORK: liveToken }, ['cleanup', 'run-old'])
	assert.equal(done.code, 0, done.output)
	assert.deepEqual(owedCleanups(opened), [])
	assert.equal(readFileSync(marker, 'utf8'), 'done')
	assert.equal(
		one<{ work_id: string }>(
			opened,
			"SELECT work_id FROM operations WHERE command = 'cleanup retry' AND status = 'completed'"
		)?.work_id,
		live.workId
	)
})

test('A refused explicit-token work command does not settle another expired claim', async ({ t }) => {
	const { workspace, opened, env } = prepared(t)
	const earlier = turn(opened, env, 'Wait for expiry.')
	claimBuiltinWork(opened, earlier.workId)
	opened.db.exec('DROP TRIGGER work_events_update')
	opened.db
		.prepare(
			"UPDATE work_events SET detail = json_set(detail, '$.expiresAt', '2000-01-01T00:00:00.000Z') WHERE work_id = ? AND step = 'claimed'"
		)
		.run(earlier.workId)
	const refused = await command(workspace, env, ['work', 'report', '--token', 'x'.repeat(32), '--seq', '1'])
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.body.reasons.join(' '), /claim token is not known/i)
	assert.equal(
		one(opened, "SELECT 1 FROM work_events WHERE work_id = ? AND step = 'expired'", earlier.workId),
		undefined
	)
})
