import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { defaultActor, requestOfEnv } from './actor.ts'
import { actionInput, actionRecovery, dispatchAction, type ActionName } from './actions.ts'
import { actionOfTool, toolName } from './tool-names.ts'
import type { Actions } from './types.ts'
import { Refusal, refused, requireCondition } from './contracts.ts'
import { explorationStatus } from './explorers.ts'
import { settleEnded } from './cleanups.ts'
import { guardWrites, liveClaim, readWait, settleWork, startLinkedRunners } from './work.ts'
import { decisionCommands } from './oracle.ts'
import { requestQaWork, requestedQaWork } from './qa-work.ts'
import { checkmateScript, pluginRoot, type Env } from './sessions.ts'
import {
	authorizeBeforeEffects,
	busyReason,
	closeStore,
	isBusy,
	openReadOnlyStore,
	openStore,
	completed,
	type Reply,
	type Store,
} from './store.ts'

const readActions: ActionName[] = [
	'list_targets',
	'show_target',
	'read_plan_request',
	'read_pending',
	'test_status',
	'read_run',
	'status',
	'inbox',
]

const roles: Record<string, ActionName[]> = {
	setup: ['show_target'],
	plan: ['read_plan_request', 'show_target', 'save_plan'],
	revise: ['read_pending', 'revise_plan'],
	execute: ['show_target', 'read_run', 'record_check', 'close_test', 'record_finding', 'record_gap'],
	probe: ['show_target', 'record_finding'],
	explorer: [],
	clerk: [],
	oracle: ['oracle_command'],
}

const workerWrites = new Set<ActionName>([
	'save_plan',
	'revise_plan',
	'record_check',
	'close_test',
	'record_finding',
	'record_gap',
	'finish_run',
])

const workActions = new Set<ActionName>([
	'list_work',
	'show_work',
	'next_work',
	'claim_work',
	'report_work',
	'finish_work',
	'fail_work',
	'cancel_work',
	'lease_resource',
	'release_resource',
	'list_leases',
])

function allowed(name: ActionName, env: Env) {
	const role = env.CHECKMATE_TOOL_ROLE
	if (name === 'oracle_command') return role === 'oracle'
	if (workActions.has(name)) return false
	return role === undefined ? !workerWrites.has(name) : (roles[role] ?? []).includes(name)
}

export function childActionTools(role: string) {
	return roles[role] ?? []
}

const oracleReads = [
	'inbox',
	'status',
	'log',
	'plan request',
	'plan show',
	'plan pending',
	'run show',
	'explore show',
	'explore permissions',
	'claim list',
]

function runOracleCommand(store: Store, argv: string[], env: Env) {
	const { body, claim } = liveClaim(store, env.CHECKMATE_WORK ?? '')
	requireCondition(
		claim.kind === 'builtin' && Object.hasOwn(decisionCommands, body.type),
		'This tool needs a built-in Oracle claim.'
	)
	const name = ['inbox', 'status', 'log'].includes(argv[0]) ? argv[0] : argv.slice(0, 2).join(' ')
	requireCondition(
		oracleReads.includes(name) || decisionCommands[body.type].includes(name),
		`The Oracle for ${body.type} cannot run ${name}.`
	)
	requireCondition(!argv.some((word) => /^--workspace(?:=|$)/.test(word)), 'The Oracle tool uses its own workspace.')
	requireCondition(!argv.some((word) => /^--actor(?:=|$)/.test(word)), `Record this decision as ${claim.consumer}.`)
	const result = spawnSync(
		process.execPath,
		[checkmateScript(), ...argv.filter((word) => word !== '--json'), '--json'],
		{
			cwd: store.workspace,
			env: { ...env, CHECKMATE_ACTOR: claim.consumer, CLAUDE_PROJECT_DIR: undefined },
			encoding: 'utf8',
			timeout: 15_000,
			maxBuffer: 8 * 1024 * 1024,
		}
	)
	if (result.error) throw result.error
	return JSON.parse(result.stdout)
}

type Schema = { $ref?: string; description?: string; properties?: Record<string, Schema> }

function schemaFiles() {
	const files = new Map<string, Schema>()
	return (name: string) => {
		const cached = files.get(name)
		if (cached) return cached
		const parsed = JSON.parse(readFileSync(join(pluginRoot, 'contracts', name), 'utf8')) as Schema
		files.set(name, parsed)
		return parsed
	}
}

function inlineSchema(value: unknown, file: string, read: ReturnType<typeof schemaFiles>): unknown {
	if (Array.isArray(value)) return value.map((entry) => inlineSchema(entry, file, read))
	if (!value || typeof value !== 'object') return value
	const node = value as Schema
	if (node.$ref) {
		const [path, pointer] = node.$ref.split('#')
		const nextFile = path || file
		let target = read(nextFile)
		for (const key of (pointer ?? '').split('/').filter(Boolean)) target = (target as Record<string, Schema>)[key]
		return inlineSchema(target, nextFile, read)
	}
	return Object.fromEntries(
		Object.entries(value)
			.filter(([key]) => !['$id', '$schema', 'definitions'].includes(key))
			.map(([key, entry]) => [key, inlineSchema(entry, file, read)])
	)
}

export function actionToolDefinitions(env: Env = process.env) {
	const file = 'actions.schema.json'
	const read = schemaFiles()
	return Object.entries(read(file).properties ?? {}).flatMap(([key, schema]) => {
		const name = key as ActionName
		if (!allowed(name, env)) return []
		const { description, ...input } = schema
		return [
			{
				name: toolName(name),
				description: description ?? name,
				inputSchema: inlineSchema(input, file, read),
			},
		]
	})
}

// A tool call with the input fields to give. TypeScript checks the tool and the fields against the action schema.
function call<Name extends ActionName>(name: Name, ...fields: Array<keyof NonNullable<Actions[Name]> & string>) {
	return `${toolName(name)} with ${fields.join(', ')}`
}

type NextAction = { action: ActionName; instruction: string }

const untilFinished = `The exploration is finished only when ${toolName('next_tester_steps')} returns finished.`
const nextSteps: NextAction = {
	action: 'next_tester_steps',
	instruction: `Call ${call('next_tester_steps', 'explorationId')} and dispatch its actions with the Agent tool. A session exploration runs only when you dispatch its steps. ${untilFinished}`,
}
const stepDone: NextAction = {
	action: 'tester_step_done',
	instruction: `When a started agent finishes, call ${call('tester_step_done', 'explorationId', 'name', 'step', 'agentId')}. Then call ${call('next_tester_steps', 'explorationId')} again. ${untilFinished}`,
}
const stepsStarted: NextAction = {
	action: 'tester_steps_started',
	instruction: `Dispatch these actions with the Agent tool. Then call ${call('tester_steps_started', 'explorationId', 'names')} with the names that you started.`,
}
const leaseWait = (seconds: number): NextAction => ({
	action: 'next_tester_steps',
	instruction: `The test waits for a lease. Start no agent. Wait ${seconds} seconds, then call ${call('next_tester_steps', 'explorationId')} again. ${untilFinished}`,
})
const finished: NextAction = {
	action: 'test_status',
	instruction: `The exploration is finished. Call ${call('test_status', 'explorationId', 'report')} with report true.`,
}
const processWait: NextAction = {
	action: 'test_status',
	instruction: `Call ${call('test_status', 'explorationId', 'waitSeconds')} until the exploration ends or needs a decision.`,
}

// The replies of the exploration flow name the next CLI command. A host session calls tools,
// so it gets the next tool instead, and a step reply says that only the step ended.
function hostReply(store: Store, name: ActionName, reply: Reply): Reply | undefined {
	const id = reply.data.explorationId
	if (typeof id !== 'string') return
	const status = () => explorationStatus(store, id)
	const done = reply.status === 'completed'
	const answered = (next: NextAction) => ({
		...next,
		instruction: `Get the answer from the person. Then call ${toolName(next.action)}. ${untilFinished}`,
	})
	let next: NextAction | undefined
	let data = reply.data
	if (name === 'next_tester_steps' && done) {
		const [first] = reply.data.actions as Array<{ action: string; retryAfterSeconds?: number }>
		next =
			first.action === 'finished'
				? finished
				: first.retryAfterSeconds !== undefined
					? leaseWait(first.retryAfterSeconds)
					: first.action === 'wait'
						? stepDone
						: stepsStarted
	} else if (name === 'tester_steps_started' && done) next = stepDone
	else if (name === 'tester_step_done' && done) {
		const { event, state, ...rest } = reply.data
		data = { ...rest, stepEvent: event, stepState: state, explorationState: status().state }
		next = {
			action: 'next_tester_steps',
			instruction: `This records one step of ${String(reply.data.name)}. The exploration is not finished. Call ${call('next_tester_steps', 'explorationId')} now. ${untilFinished}`,
		}
	} else if ((name === 'start_test' || name === 'follow_test') && done)
		next = status().path === 'session' ? nextSteps : processWait
	else if (name === 'pause_test' && done) next = answered(status().path === 'session' ? nextSteps : processWait)
	else if (name === 'test_status' && reply.data.outcome === 'timeout') next = processWait
	else if (name === 'test_status' && reply.status === 'needs_decision' && status().paused)
		next = answered(status().path === 'session' ? nextSteps : processWait)
	if (!next) return
	const { next: _commands, ...rest } = data
	const { hint: _hint, ...envelope } = reply
	return { ...envelope, data: { ...rest, nextAction: next } }
}

export function actionOutput(reply: Reply) {
	const { data, ...envelope } = reply
	return { ...envelope, ...data }
}

// Waits for the end of a work without blocking the event loop.
async function waitForWork(workspace: string, workId: string, seconds: number): Promise<Reply> {
	const clock = { until: Date.now() + seconds * 1000 }
	for (;;) {
		const store = openStore(workspace)
		try {
			const reply = readWait(store, workId, seconds, clock)
			if (reply) return reply
		} finally {
			closeStore(store)
		}
		await new Promise((resolve) => setTimeout(resolve, 500))
	}
}

export async function callActionTool(tool: string, input: unknown, workspace: string, env: Env) {
	const name = actionOfTool(tool)
	if (!allowed(name, env) || !actionToolDefinitions(env).some((definition) => definition.name === tool))
		return actionOutput(
			actionRecovery(
				workerWrites.has(name) && env.CHECKMATE_TOOL_ROLE === undefined ? 'request_work' : name,
				refused(
					'rejected',
					tool,
					new Refusal(
						'prohibited',
						'This tool is unavailable in this Checkmate role.',
						workerWrites.has(name)
							? 'Request the QA work of this stage.'
							: 'Choose a tool that is exposed to this session.'
					)
				)
			)
		)
	let store
	try {
		const supplied = input as { planId?: unknown; runId?: unknown } | null
		const bound = env.CHECKMATE_TOOL_SUBJECT
		if (bound && (supplied?.runId ?? supplied?.planId ?? bound) !== bound)
			return actionOutput(
				actionRecovery(name, refused('rejected', tool, Error(`This session is assigned to ${bound}.`)))
			)
		const test = env.CHECKMATE_TOOL_TEST
		const suppliedTest = (input as { testId?: unknown } | null)?.testId
		if (test && suppliedTest !== undefined && suppliedTest !== test)
			return actionOutput(
				actionRecovery(name, refused('rejected', tool, Error(`This session is assigned to test ${test}.`)))
			)
		const parsed = actionInput(name, input)
		store = readActions.includes(name)
			? openReadOnlyStore(workspace)
			: openStore(workspace, env.CHECKMATE_WORK !== undefined)
		store.via = requestOfEnv(env)
		if (!readActions.includes(name)) guardWrites(store, env)
		if (name === 'oracle_command')
			return runOracleCommand(store, (parsed as NonNullable<Actions['oracle_command']>).argv, env)
		if (name === 'request_work') {
			const { waitSeconds, workId: earlier, ...request } = parsed as NonNullable<Actions['request_work']>
			const requested = earlier
				? requestedQaWork(store, earlier, request.type, request.subject)
				: requestQaWork(
						store,
						defaultActor(workspace, env),
						{ ...request, allow: [], claudeArgs: [], nativeTools: true },
						env
					)
			closeStore(store)
			store = undefined
			const { workId, recorded, route } = requested.data as { workId: string; recorded: boolean; route: string }
			const builtin = route === 'builtin'
			const waited = await waitForWork(workspace, workId, waitSeconds ?? (builtin ? 3600 : 0))
			// The request of a work for another consumer is a handoff. It is not the result of the stage.
			const reply: Reply =
				waited.status === 'running' && !builtin
					? {
							...waited,
							reasons: [`Work ${workId} waits for the ${route} consumer. Checkmate does not run it.`],
							hint: 'Report the handoff and the work ID. Then stop.',
						}
					: waited
			return actionOutput(actionRecovery(name, { ...reply, data: { ...reply.data, workId, recorded, route } }))
		}
		if (name === 'test_status') {
			const { explorationId, waitSeconds } = parsed as NonNullable<Actions['test_status']>
			if (waitSeconds !== undefined) {
				const status = explorationStatus(store, explorationId)
				if (
					status.path === 'session' &&
					!status.paused &&
					!['completed', 'failed', 'stopped', 'interrupted', 'open'].includes(status.state)
				)
					return actionOutput(
						completed(explorationId, {
							...status,
							nextAction: nextSteps,
						})
					)
			}
		}
		if (name === 'begin_run' || name === 'start_test') {
			const { planId, runId } = parsed as { planId?: string; runId?: string }
			authorizeBeforeEffects(store, {
				command: name === 'begin_run' ? 'run begin' : 'explore start',
				subject: runId ?? planId ?? name,
			})
			settleEnded(store)
			settleWork(store)
		}
		const reply = dispatchAction(store, name, parsed as NonNullable<Actions[typeof name]>, {
			actor: defaultActor(workspace, env),
			env,
		})
		if (name === 'answer_gap' && reply.status === 'completed') startLinkedRunners(store, env)
		const hosted = hostReply(store, name, reply)
		return actionOutput(hosted ?? actionRecovery(name, reply))
	} catch (error) {
		const reply: Reply = isBusy(error)
			? { status: 'operational_error', subject: tool, reasons: [busyReason], data: {} }
			: refused('rejected', tool, error)
		return actionOutput(actionRecovery(name, reply))
	} finally {
		if (store) closeStore(store)
	}
}
