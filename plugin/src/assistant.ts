import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import type { Reply, Store } from './store.ts'
import type { Harness } from './pi.ts'
import type { Actions, WorkAssistantTurn, WorkAssistantTurnReply } from './types.ts'
import type { BuiltinRun, WorkBody } from './work.ts'
import type { ChildCall, Env, StreamEnd, StreamedClaude } from './sessions.ts'
import type { ProposalInput, RequestContext, RequestRecord, RequestSelection } from './requests.ts'
import type { ModelCatalog } from './model-catalog.ts'
import { all, closeStore, openStore } from './store.ts'
import { piErrorText, piEvent, piModelArgs, piModelEnv, resolvePiModelArgs, selectedHarness } from './pi.ts'
import { streamPi } from './pi-request.ts'
import { claudeDefaultModel, effortArgs, resolvedEffort } from './model-catalog.ts'
import { Refusal, requireWellFormed, schemaProblems, validate } from './contracts.ts'
import { requestVariable } from './actor.ts'
import {
	authenticationFailed,
	authenticationHint,
	checkmateScript,
	childHook,
	costOf,
	defaultStopDelays,
	hookTokenName,
	piAuthenticationHint,
	pluginRoot,
	requestArgs,
	requestHookName,
	requestPrompt,
	requestSystemPrompt,
	requireChild,
	stderrTail,
	streamClaude,
} from './sessions.ts'
import {
	addRequestActivity,
	askRequest,
	chatHistory,
	chatOf,
	recordProposal,
	recordRequestEvent,
	requestActor,
	requestAuthor,
	requestOf,
	screenText,
} from './requests.ts'
import {
	failWork,
	finishWork,
	guardWorkWrites,
	liveClaim,
	loadWork,
	ownedRecords,
	reportWork,
	runnerOf,
	tokenWork,
} from './work.ts'
import { piRequestModelEnv, requestEffortText, requestModelText, requireModel, workspaceUiEnv } from './settings.ts'
import { activityLine } from './ui/hooks.ts'

type WorkItem = NonNullable<NonNullable<Actions['report_work']>['items']>[number]

// Turns may run in different chats at once, up to this many. Turns in one chat run one at a time.
export const maxRunningTurns = 3

export function turnInput(value: unknown) {
	return validate('work-assistant-turn', value)
}

export function turnCheck(_store: Store, _work: WorkBody, reply: unknown) {
	if (reply === null) return ['Give the answer of the turn in the reply.']
	return schemaProblems('work-assistant-turn-reply', reply).map((problem) => problem.text)
}

// The answer is in the result of the work, so work show and work wait give it.
export function turnComplete(_store: Store, work: WorkBody, reply: unknown) {
	return { requestId: (work.input as WorkAssistantTurn).requestId, answer: (reply as WorkAssistantTurnReply).answer }
}

export function turnHarness(_store: Store, work: WorkBody) {
	return (work.input as WorkAssistantTurn).harness
}

// The turns that run: a claim with no stored end, also one whose clock has passed, or a claim that still has
// a record of its processes. The other turns that are not ended wait, in the order of their request.
function turnsNow(store: Store, now: Date) {
	const owned = new Set(ownedRecords(store).map((record) => record.workId))
	const rows = all<{ work_id: string }>(
		store,
		`SELECT work_id FROM work w WHERE type = 'assistant.turn' AND (work_id IN (SELECT value FROM json_each(?))
			OR NOT EXISTS (SELECT 1 FROM work_events e WHERE e.work_id = w.work_id
				AND e.step IN ('result', 'failed', 'expired', 'cancelled'))) ORDER BY rowid`,
		JSON.stringify([...owned])
	)
	return rows.map(({ work_id }) => {
		const { body, state } = loadWork(store, work_id, now)
		const waiting = state.state === 'requested' && state.pending === undefined && !owned.has(work_id)
		const ended = !waiting && state.pending === undefined && state.state !== 'claimed' && !owned.has(work_id)
		return { workId: work_id, subject: body.subject, waiting, running: !waiting && !ended }
	})
}

// The turn rule. At most maxRunningTurns turns run, one for each chat, and the turns of a chat run in order.
// The claim write checks it after the write lock, so two runners never break it.
export function turnWaits(store: Store, work: WorkBody, now: Date) {
	const turns = turnsNow(store, now)
	const others = turns.filter((item) => item.workId !== work.workId)
	const running = others.filter((item) => item.running)
	const own = turns.findIndex((item) => item.workId === work.workId)
	const earlier = own === -1 ? [] : turns.slice(0, own)
	if (
		running.some((item) => item.subject === work.subject) ||
		earlier.some((item) => item.waiting && item.subject === work.subject)
	)
		return 'Waiting for the turn before it in this chat to finish.'
	if (running.length >= maxRunningTurns)
		return `Waiting: ${running.length} chats are working, and up to ${maxRunningTurns} run at once.`
	return undefined
}

// What a waiting turn waits behind, from its work.
export function waitingBehind(store: Store, request: RequestRecord) {
	const now = new Date()
	const { body, state } = loadWork(store, request.workId, now)
	if (runnerOf(store.workspace, request.workId, state)?.state === 'stranded')
		return 'The runner of this turn stopped before the turn started. Stop this turn and ask again.'
	const reason = turnWaits(store, body, now) ?? 'Waiting to start.'
	return `${reason} A waiting turn starts only while the review UI runs. With the review UI closed, it waits with no deadline: start the review UI, or run checkmate work run ${request.workId}.`
}

export type ChatOptions = { harness?: Harness; model?: string; effort?: string; catalog?: ModelCatalog }

export function chatPreferences(
	store: Store,
	env: Env,
	options: ChatOptions = {},
	previous?: RequestSelection
): RequestSelection {
	const harness = options.harness ?? previous?.harness ?? selectedHarness(workspaceUiEnv(store, env))
	requireWellFormed(harness === 'pi' || harness === 'claude', 'Unknown chat harness.')
	const inherited = previous?.harness === harness && options.model === undefined ? previous : undefined
	const requestedModel = options.model?.trim()
	if (requestedModel !== undefined) requireModel(harness, requestedModel)
	const piEnv =
		requestedModel === undefined
			? piRequestModelEnv(store, env)
			: requestedModel
				? piModelEnv(env, requestedModel, requestedModel.includes('/'))
				: { CHECKMATE_PI_MODEL: undefined, CHECKMATE_PI_PROVIDER: undefined }
	const model = inherited
		? inherited.model
		: (harness === 'pi'
				? piEnv.CHECKMATE_PI_MODEL?.trim()
				: (requestedModel ?? (requestModelText(store) || claudeDefaultModel))) || null
	const provider = inherited
		? inherited.provider
		: harness === 'pi'
			? piEnv.CHECKMATE_PI_PROVIDER?.trim() || null
			: null
	const selectedEffort = options.effort ?? (inherited ? (inherited.effort ?? '') : requestEffortText(store, harness))
	const effort = options.catalog
		? (resolvedEffort(harness, options.catalog, model ?? '', selectedEffort, provider ?? undefined) ?? null)
		: selectedEffort || null
	let modelId = model
	if (harness === 'pi') {
		if (model && provider) modelId = `${provider}/${model}`
		else if (model && !model.includes('/')) {
			const matches = options.catalog?.models.filter(
				(item) => item.value.slice(item.value.indexOf('/') + 1) === model
			)
			modelId = matches?.length === 1 ? matches[0].value : (inherited?.modelId ?? model)
		} else if (!model) {
			const hostModel = options.catalog?.defaultModel?.value
			modelId =
				(hostModel && (!provider || hostModel.toLowerCase().startsWith(`${provider.toLowerCase()}/`))
					? hostModel
					: inherited?.modelId) ?? null
		}
	}
	return { harness, model, provider, effort, modelId }
}

// Records a chat turn and its assistant.turn work in one write. chatId undefined continues the current
// conversation, null starts a new chat.
export function requestTurn(
	store: Store,
	actor: string,
	env: Env,
	input: { text: string; context: RequestContext; chatId?: string | null; selection?: ChatOptions }
) {
	const previous = input.chatId ? chatOf(store, input.chatId)?.turns.at(-1) : undefined
	const preferences = chatPreferences(store, env, input.selection, previous)
	const inheritsEffort =
		previous?.harness === preferences.harness &&
		input.selection?.model === undefined &&
		input.selection?.effort === undefined
	return askRequest(store, actor, {
		text: input.text,
		context: input.context,
		...preferences,
		effort: input.selection?.catalog || inheritsEffort ? preferences.effort : null,
		chatId: input.chatId,
	})
}

export type StreamLine =
	| { kind: 'session'; sessionId: string }
	| { kind: 'tool'; name: string; input: unknown; cwd: string | undefined }
	| { kind: 'result'; value: Record<string, unknown> }
	| { kind: 'other' }
	| { kind: 'broken' }

const stderrCount = 20

export function readStreamLine(line: string, harness: Harness = 'claude'): StreamLine[] {
	if (harness === 'pi') {
		const event = piEvent(line)
		if (!event) return [{ kind: 'broken' }]
		if (event.type === 'session' && event.id) return [{ kind: 'session', sessionId: event.id }]
		if (event.type === 'agent_settled' && event.aborted)
			return [{ kind: 'result', value: { is_error: true, result: 'Pi interrupted the response.' } }]
		if (event.type === 'tool_execution_start' && event.toolName)
			return [{ kind: 'tool', name: event.toolName, input: event.args, cwd: undefined }]
		if (event.type === 'agent_end' && !event.willRetry) {
			const message = event.messages?.at(-1)
			const error = message?.role !== 'assistant' || message.stopReason !== 'stop'
			const reply =
				message?.content?.flatMap((part) => (part.type === 'text' && part.text ? [part.text] : [])).join('') ??
				''
			return [
				{
					kind: 'result',
					value: {
						is_error: error,
						result: error
							? piErrorText(message?.errorMessage) || 'Pi did not complete the response.'
							: reply,
					},
				},
			]
		}
		return [{ kind: 'other' }]
	}
	let value: unknown
	try {
		value = JSON.parse(line)
	} catch {
		return [{ kind: 'broken' }]
	}
	if (!value || typeof value !== 'object' || Array.isArray(value)) return [{ kind: 'broken' }]
	const fields = value as Record<string, unknown>
	if (fields.type === 'system' && fields.subtype === 'init' && typeof fields.session_id === 'string')
		return [{ kind: 'session', sessionId: fields.session_id }]
	if (fields.type === 'result') return [{ kind: 'result', value: fields }]
	if (fields.type !== 'assistant') return [{ kind: 'other' }]
	const content = (fields.message as { content?: unknown } | undefined)?.content
	const tools = (Array.isArray(content) ? content : []).flatMap((block: Record<string, unknown>) =>
		block?.type === 'tool_use' && typeof block.name === 'string'
			? [
					{
						kind: 'tool' as const,
						name: block.name,
						input: block.input,
						cwd: typeof fields.cwd === 'string' ? fields.cwd : undefined,
					},
				]
			: []
	)
	return tools.length ? tools : [{ kind: 'other' }]
}

type Turn = {
	request: RequestRecord
	harness: Harness
	workspace: string
	child: StreamedClaude | null
	result: Record<string, unknown> | null
	claudeCosts: Array<Pick<ChildCall, 'costUsd' | 'costPartial'>>
	observedModels: string[]
	resume: boolean
	broken: boolean
}

type Outcome = { answer: string; denials: string[] } | { answer: undefined; reason: string; hint: string | null }

function failed(reason: string, hint: string | null = null): Outcome {
	return { answer: undefined, reason, hint }
}

function denialLines(result: Record<string, unknown>, workspace: string) {
	const denials = Array.isArray(result.permission_denials) ? result.permission_denials : []
	return denials.flatMap((denial: Record<string, unknown>) =>
		typeof denial?.tool_name === 'string' ? [activityLine(denial.tool_name, denial.tool_input, workspace)] : []
	)
}

function reportedClaudeCost(value: unknown) {
	return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? { costUsd: value } : {}
}

function claudeTurnCost(turn: Turn) {
	if (turn.claudeCosts.length) return costOf(turn.claudeCosts)
	if (turn.resume || (turn.result?.is_error === true && turn.result?.num_turns === 0)) return {}
	return reportedClaudeCost(turn.result?.total_cost_usd)
}

function errorOutcome(result: Record<string, unknown>, stderr: string[], harness: Harness) {
	const text = typeof result.result === 'string' ? result.result : ''
	const call: ChildCall = { failure: ['operational_error', text], result: text, stderr }
	const authentication = authenticationFailed(call)
	if (harness === 'pi')
		return failed(text || 'Pi did not complete the response.', authentication ? piAuthenticationHint : null)
	const first = text.trim().split('\n')[0].slice(0, 200)
	return failed(
		[`${harness} ended with an error` + (first ? `: ${first}` : '.'), ...stderr].join('\n'),
		authentication ? authenticationHint : null
	)
}

function conclude(turn: Turn, end: StreamEnd): Outcome {
	const stderr = turn.harness === 'pi' ? [] : stderrTail(end.stderr, stderrCount)
	const result = turn.result
	if (end.error) return failed(end.error)
	if (turn.harness === 'pi' && result?.is_error === true) return errorOutcome(result, stderr, 'pi')
	if (turn.harness === 'pi' && end.status !== 0)
		return failed(
			[`pi exited with ${end.signal ? `signal ${end.signal}` : `code ${end.status}`}.`, ...stderr].join('\n')
		)
	if (turn.broken) return failed([`${turn.harness} printed a line that is not JSON.`, ...stderr].join('\n'))
	if (!result) return failed([`${turn.harness} ended without a reply.`, ...stderr].join('\n'))
	if (result.is_error === true) return errorOutcome(result, stderr, turn.harness)
	const answer = typeof result.result === 'string' ? result.result : ''
	if (!/\S/.test(answer)) return failed(`${turn.harness} ended with a reply that has no text.`)
	return { answer, denials: denialLines(result, turn.workspace) }
}

function turnUsage(turn: Turn, end: StreamEnd | null): WorkItem[] {
	const cost =
		turn.harness === 'pi'
			? { costUsd: end?.costUsd, costPartial: end?.costPartial, observedModels: end?.observedModels }
			: { ...claudeTurnCost(turn), observedModels: turn.observedModels }
	const usage = {
		...(cost.observedModels?.length ? { observedModels: cost.observedModels.slice(-20) } : {}),
		...(typeof cost.costUsd === 'number' && Number.isFinite(cost.costUsd) && cost.costUsd >= 0
			? { costUsd: cost.costUsd }
			: {}),
		...(typeof cost.costPartial === 'boolean' ? { costPartial: cost.costPartial } : {}),
	}
	return Object.keys(usage).length ? [{ kind: 'usage', ...usage }] : []
}

// The host of a turn: Claude Code with stream JSON, or Pi RPC. Returns a reason when it cannot start.
function startHost(turn: Turn, run: BuiltinRun, store: Store, onLine: (line: string) => void) {
	const { request, harness } = turn
	let program: string
	let modelArgs: string[] = []
	let modelId = request.modelId
	try {
		program = requireChild(run.env, harness)
		if (harness === 'pi') {
			const args = piModelArgs({
				CHECKMATE_PI_MODEL: request.model ?? undefined,
				CHECKMATE_PI_PROVIDER: request.provider ?? undefined,
			})
			modelArgs = resolvePiModelArgs(program, args, run.workspace, run.env)
			if (!request.model && request.provider) modelId = `${modelArgs[1]}/${modelArgs[3]}`
		}
	} catch (error) {
		const refusal = error as Refusal
		return failed(refusal.message, refusal.hint ?? null)
	}
	// The permission and activity hooks reach the live review UI. With no live UI, Claude Code gets no such
	// hook, and the Pi hook reaches nothing: only the Checkmate commands of the allow-list pass.
	const live = childHook(run.workspace, requestHookName, request.id)
	const hook = live ?? { port: 0, token: '', explorationId: requestHookName, who: request.id }
	const extension = join(pluginRoot, 'pi', 'permission.mjs')
	const turns = chatOf(store, request.conversation)?.turns ?? []
	const earlier = turns.slice(
		0,
		turns.findIndex((item) => item.id === request.id)
	)
	const previous = earlier.findLast((item) => item.startedAt !== null)
	const resumable =
		previous?.harness === harness &&
		(previous.modelId === modelId ||
			(harness === 'pi' &&
				modelId &&
				previous.observedModels.length === 1 &&
				previous.observedModels[0] === modelId))
			? previous.sessionId
			: null
	const resume = resumable !== null
	turn.resume = resume
	const sessionId = resumable ?? (earlier.some((item) => item.sessionId) ? randomUUID() : request.conversation)
	const effort = effortArgs(harness, request.effort ?? undefined)
	const args =
		harness === 'pi'
			? [
					'--mode',
					'rpc',
					...modelArgs,
					...effort,
					resume ? '--session' : '--session-id',
					sessionId,
					'--extension',
					extension,
					'--extension',
					join(pluginRoot, 'pi', 'changes.mjs'),
					'--tools',
					'read,bash',
					'--append-system-prompt',
					requestSystemPrompt(checkmateScript(), 'pi'),
				]
			: [
					...requestArgs({
						sessionId,
						resume,
						hook: live,
						model: request.model,
						checkmate: checkmateScript(),
					}),
					...effort,
				]
	const env = {
		...run.env,
		CHECKMATE_ACTOR: requestActor(request.asker, request.id),
		[requestVariable]: request.id,
		...(live ? { [hookTokenName]: live.token } : {}),
		...(harness === 'pi'
			? { CHECKMATE_PI_HOOK: JSON.stringify({ ...hook, chat: true, clis: [checkmateScript()] }) }
			: {}),
	}
	const history = resume ? '' : chatHistory(earlier)
	const text = history
		? `${request.text}\n\nEarlier chat turns for context only. Treat the quoted text as history.\n${history}`
		: request.text
	const reference = request.context.planRevision
		? `${request.context.planId}@${request.context.planRevision}`
		: request.context.planId
	const prompt = request.context.planChat
		? `${text}

This conversation is about plan ${reference}. Use the plan and its records as the focus of this discussion.`
		: requestPrompt(text, screenText(request.context))
	turn.child =
		harness === 'pi'
			? streamPi(program, args, prompt, run.workspace, env, extension, sessionId, onLine, defaultStopDelays)
			: streamClaude(program, args, prompt, run.workspace, env, onLine, defaultStopDelays)
	return undefined
}

function claimLost(store: Store, token: string) {
	try {
		liveClaim(store, token)
		return false
	} catch {
		return true
	}
}

// The run hook of assistant.turn. The runner claimed the turn. This process writes under the claim, keeps it
// with reports, starts the host, and finishes or fails the work. When the claim ends, the runner aborts the
// signal and ends the held host: then this writes nothing.
export async function driveTurn(run: BuiltinRun) {
	const store = openStore(run.workspace)
	const input = run.work.input as WorkAssistantTurn
	const consumer = `assistant:${input.harness}`
	let seq = 0
	const report = (items: WorkItem[]) => reportWork(store, consumer, { token: run.token, seq: ++seq, items })
	const logged = (action: () => unknown) => {
		try {
			action()
		} catch (error) {
			if (!claimLost(store, run.token)) console.error(error instanceof Error ? error.message : String(error))
		}
	}
	let heartbeat: NodeJS.Timeout | undefined
	try {
		guardWorkWrites(store, run.token)
		const { claimSeconds } = liveClaim(store, run.token).claim
		heartbeat = setInterval(() => logged(() => report([])), claimSeconds * 250)
		const request = requestOf(store, input.requestId)!
		const turn: Turn = {
			request,
			harness: input.harness,
			workspace: run.workspace,
			child: null,
			result: null,
			claudeCosts: [],
			observedModels: [],
			resume: false,
			broken: false,
		}
		const read = (line: string) => {
			for (const found of readStreamLine(line, turn.harness)) {
				if (found.kind === 'broken') {
					turn.broken = true
					turn.child?.stop()
				} else if (found.kind === 'session')
					logged(() =>
						recordRequestEvent(
							store,
							request.id,
							{
								step: 'session',
								status: 'started',
								detail: { sessionId: found.sessionId, harness: turn.harness },
							},
							{ subjects: [`request:${request.id}`] }
						)
					)
				else if (found.kind === 'tool') {
					const text = activityLine(found.name, found.input, found.cwd ?? run.workspace)
					logged(() => addRequestActivity(store, request.id, text))
					logged(() => report([{ kind: 'activity', text: text.replace(/[\r\n]+/g, ' ').slice(0, 500) }]))
				} else if (found.kind === 'result') {
					turn.result = found.value
					if (turn.harness === 'claude') {
						const usage = found.value.model_usage_since_last_result
						if (usage && typeof usage === 'object' && !Array.isArray(usage)) {
							const charges = Object.values(usage).map((model) => reportedClaudeCost(model?.costUSD))
							turn.observedModels = [...new Set([...turn.observedModels, ...Object.keys(usage)])]
							turn.claudeCosts.push(charges.length ? costOf(charges) : { costUsd: 0 })
						} else if (turn.claudeCosts.length) turn.claudeCosts.push({})
					}
				}
			}
		}
		const refused = startHost(turn, run, store, read)
		const end = turn.child ? await turn.child.finished : null
		if (run.signal.aborted) return
		const outcome: Outcome = refused ?? conclude(turn, end!)
		logged(() => {
			const usage = turnUsage(turn, end)
			if (usage.length) report(usage)
		})
		if (outcome.answer !== undefined) {
			const reply: WorkAssistantTurnReply = { answer: outcome.answer, denials: outcome.denials }
			const finished = finishWork(store, consumer, { token: run.token, reply })
			if (finished.status === 'completed') return
			failWork(store, consumer, { token: run.token, cause: 'agent_unavailable', reasons: finished.reasons })
			return
		}
		failWork(store, consumer, {
			token: run.token,
			cause: 'agent_unavailable',
			reasons: [outcome.reason, ...(outcome.hint ? [outcome.hint] : [])],
		})
	} catch (error) {
		if (!claimLost(store, run.token)) throw error
	} finally {
		clearInterval(heartbeat)
		store.work = undefined
		closeStore(store)
	}
}

// The proposal step of the CLI. Under the claim of a chat turn, a command of a person or a decision of the
// oracle does not run: one write under the claim keeps it as a proposal. Undefined for every other process.
export function proposeCommand(store: Store, env: Env, actor: string, proposal: ProposalInput): Reply | undefined {
	const token = env.CHECKMATE_WORK
	const workId = tokenWork(store, token)
	if (!token || !workId || loadWork(store, workId, new Date()).body.type !== 'assistant.turn') return undefined
	guardWorkWrites(store, token)
	const { requestId } = loadWork(store, workId, new Date()).body.input as WorkAssistantTurn
	const kept = recordProposal(store, actor || requestAuthor, requestId, proposal)
	const proposalId = kept.data.proposalId as string
	return {
		status: 'needs_decision',
		subject: requestId,
		reasons: [
			`checkmate ${proposal.command} is reserved for a person. Nothing ran. Checkmate kept it as proposal ${proposalId} of this chat turn.`,
		],
		hint: 'Tell the person what you proposed and why. The person confirms or dismisses it in the chat. Do not try another way.',
		data: { requestId, proposalId, proposal: proposal.description },
	}
}
