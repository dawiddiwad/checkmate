import type { ModelCost } from './costs.ts'
import { costOf } from './sessions.ts'
import type { Store } from './store.ts'
import type { Stamp } from './stamps.ts'
import type { Harness } from './pi.ts'
import type { WorkAssistantTurn, WorkAssistantTurnReply } from './types.ts'
import { randomUUID } from 'node:crypto'
import { all, canonical, completed, execute, one, write } from './store.ts'
import { requireCondition, requireText, requireWellFormed, unusedId } from './contracts.ts'
import { insertWork, loadWork, workSubjects, workUsage } from './work.ts'

export const requestStates = ['waiting', 'running', 'answered', 'failed', 'stopped', 'interrupted'] as const
export type RequestState = (typeof requestStates)[number]
export type RequestContext = {
	planId: string | null
	record: { kind: string; id: string } | null
	page?: 'plans' | 'runs' | 'activity' | 'chats'
	planRevision?: number
	planChat?: true
}
export type RequestSelection = {
	harness: Harness
	model: string | null
	provider: string | null
	effort: string | null
	modelId: string | null
}
export type RequestChange = { text: string; command: string; subject: string; at: string; href: string | null }
export type Proposal = {
	id: string
	command: string
	argv: string[]
	stdin: string | null
	description: string
	fields: ProposalField[]
	stamps: Stamp[]
	at: string
	decision: { decision: 'confirmed' | 'dismissed'; by: string; at: string } | null
	// The command used the proposal in this write. Its result can still be unknown.
	ran: { operationId: string; at: string } | null
	result: {
		code: number | null
		status: string
		reasons: string[]
		subject: string | null
		workId: string | null
		at: string
	} | null
}
export type ProposalField = { label: string; value: string }
export type ProposalInput = {
	command: string
	argv: string[]
	stdin: string | null
	description: string
	// The fields and the stamps, read inside the write that keeps the proposal.
	bind: () => { fields: ProposalField[]; stamps: Stamp[] }
}
export type RequestRecord = RequestSelection & {
	id: string
	workId: string
	text: string
	context: RequestContext
	asker: string
	conversation: string
	askedAt: string
	state: RequestState
	sessionId: string | null
	activity: Array<{ at: string; line: string }>
	reply: string | null
	observedModels: string[]
	costUsd: number | null
	costPartial: boolean
	startedAt: string | null
	endedAt: string | null
	reason: string | null
	hint: string | null
	denials: string[]
	changes: RequestChange[]
	proposals: Proposal[]
	read: boolean
}
export type Conversation = { sessionId: string; startedAt: string }

export const maxRequestText = 4000
export const requestAuthor = 'checkmate'
const chatIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const endStates: RequestState[] = ['answered', 'failed', 'stopped', 'interrupted']
const unreadStates: RequestState[] = ['answered', 'failed']

type EventRow = { request_id: string; at: string; step: string; status: string; detail: string }
const recordSteps = ['session', 'activity', 'read', 'proposal', 'proposal-decided', 'proposal-run', 'proposal-result']
type AskRow = {
	request_id: string
	text: string
	context: string
	asker: string
	conversation: string
	asked_at: string
	explicit_chat: number | null
}

const askRows = `SELECT r.*, json_type(o.arguments, '$.chatId') = 'null' AS explicit_chat
FROM requests r JOIN operations o ON o.id = r.operation_id`

export function screenText(context: RequestContext) {
	const parts = [
		...(context.planId ? [`plan ${context.planId}${context.planRevision ? `@${context.planRevision}` : ''}`] : []),
		...(context.record ? [`${context.record.kind} ${context.record.id}`] : []),
	]
	return parts.length ? parts.join(' and ') : context.page ? `the ${context.page} page` : null
}

export function requestActor(person: string, requestId: string) {
	return `${person} via request ${requestId}`
}

export function isRequestId(store: Store, id: string) {
	return one(store, 'SELECT 1 FROM requests WHERE request_id = ?', id) !== undefined
}

export function currentConversation(store: Store): Conversation | null {
	const row = one<{ value: string }>(
		store,
		"SELECT value FROM workspace_settings WHERE name = 'conversation' ORDER BY rowid DESC LIMIT 1"
	)
	return row ? (JSON.parse(row.value) as Conversation) : null
}

function insertConversation(store: Store, operationId: string, at: string) {
	const conversation: Conversation = { sessionId: randomUUID(), startedAt: at }
	execute(
		store,
		"INSERT INTO workspace_settings (name, value, operation_id) VALUES ('conversation', ?, ?)",
		canonical(conversation),
		operationId
	)
	return conversation
}

export function startConversation(store: Store, actor: string | undefined) {
	return write(store, { actor, command: 'request conversation', subject: 'conversation', input: null }, (id, at) => ({
		reply: completed('conversation', { ...insertConversation(store, id, at) }),
		subjects: ['requests', 'settings'],
	}))
}

function conversationHarness(store: Store, sessionId: string) {
	const row = one<{ harness: string }>(
		store,
		`SELECT w.body ->> '$.input.harness' AS harness FROM work w JOIN requests r ON w.dedupe_key = 'assistant.turn:' || r.request_id
		WHERE r.conversation = ? ORDER BY w.rowid DESC LIMIT 1`,
		sessionId
	)
	return row ? (row.harness === 'pi' ? 'pi' : 'claude') : null
}

// The work of a chat turn. Its dedupe key links the request to the work.
export function turnKey(requestId: string) {
	return `assistant.turn:${requestId}`
}

export function turnWork(store: Store, requestId: string) {
	return one<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE dedupe_key = ? AND type = 'assistant.turn' ORDER BY rowid DESC LIMIT 1",
		turnKey(requestId)
	)?.work_id
}

export function addRequestEvent(
	store: Store,
	requestId: string,
	event: { step: string; status: string; detail: Record<string, unknown> },
	operationId: string,
	at: string
) {
	execute(
		store,
		'INSERT INTO request_events (request_id, at, step, status, detail, operation_id) VALUES (?, ?, ?, ?, ?, ?)',
		requestId,
		at,
		event.step,
		event.status,
		canonical(event.detail),
		operationId
	)
}

export function askRequest(
	store: Store,
	actor: string | undefined,
	input: Partial<RequestSelection> & {
		text: string
		context: RequestContext
		chatId?: string | null
	}
) {
	const text = requireText(input.text, 'request text')
	requireWellFormed(
		text.length <= maxRequestText,
		`The request has more than ${maxRequestText} characters.`,
		'Make the text shorter.'
	)
	return write(store, { actor, command: 'request ask', subject: 'requests', input }, (operationId, at, who) => {
		const requestId = unusedId(
			'R',
			all<{ request_id: string }>(store, 'SELECT request_id FROM requests').map((row) => row.request_id)
		)
		const harness = input.harness ?? 'claude'
		let chatId: string
		let context = input.context
		if (input.chatId) {
			requireWellFormed(chatIdPattern.test(input.chatId), 'Invalid chat ID.')
			const initial = one<AskRow>(
				store,
				`${askRows} WHERE r.conversation = ? ORDER BY r.rowid LIMIT 1`,
				input.chatId
			)
			requireWellFormed(initial, `Unknown chat: ${input.chatId}`)
			chatId = input.chatId
			const original = JSON.parse(initial.context) as RequestContext
			requireWellFormed(
				(!context.planChat && !original.planChat) ||
					(context.planChat === true && Boolean(initial.explicit_chat) && context.planId === original.planId),
				'The chat belongs to a different context.'
			)
			context = original
		} else if (input.chatId === null) {
			validateChatContext(store, context)
			chatId = randomUUID()
		} else {
			requireWellFormed(!context.planChat, 'Start a new chat for the plan.')
			const current = currentConversation(store)
			const previous = current && conversationHarness(store, current.sessionId)
			chatId = (
				current && (!previous || previous === harness) ? current : insertConversation(store, operationId, at)
			).sessionId
		}
		execute(
			store,
			'INSERT INTO requests (request_id, text, context, asker, conversation, asked_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
			requestId,
			text,
			canonical(context),
			who,
			chatId,
			at,
			operationId
		)
		const { model = null, provider = null, effort = null, modelId = null } = input
		const turn: WorkAssistantTurn = { requestId, chatId, harness, model, provider, effort, modelId }
		const { body } = insertWork(store, operationId, at, who, {
			type: 'assistant.turn',
			subject: chatId,
			input: turn,
			dedupeKey: turnKey(requestId),
			attempts: 1,
			deadlineSeconds: null,
		})
		return {
			reply: completed(requestId, { requestId, workId: body.workId }),
			subjects: [`request:${requestId}`, `chat:${chatId}`, 'requests', 'chats', ...workSubjects(body)],
		}
	}).data.requestId as string
}

function validateChatContext(store: Store, context: RequestContext) {
	requireWellFormed(!context.planChat || context.planId, 'A plan chat needs a plan.')
	if (context.page)
		requireWellFormed(['plans', 'runs', 'activity', 'chats'].includes(context.page), 'Unknown chat context page.')
	if (context.planId)
		requireWellFormed(
			one(store, 'SELECT 1 FROM plan_requests WHERE plan_id = ?', context.planId),
			`Unknown plan: ${context.planId}`
		)
	if (context.planRevision !== undefined)
		requireWellFormed(
			context.planId &&
				one(
					store,
					'SELECT 1 FROM plan_revisions WHERE plan_id = ? AND revision = ?',
					context.planId,
					context.planRevision
				),
			`Unknown plan revision: ${context.planId}@${context.planRevision}`
		)
	const { record } = context
	if (!record) return
	const query =
		record.kind === 'run'
			? 'SELECT plan_id, plan_revision FROM runs WHERE run_id = ?'
			: record.kind === 'exploration'
				? 'SELECT plan_id, plan_revision FROM explorations WHERE exploration_id = ?'
				: null
	requireWellFormed(query, `Unknown chat context kind: ${record.kind}`)
	const found = one<{ plan_id: string; plan_revision: number | null }>(store, query, record.id)
	requireWellFormed(found, `Unknown ${record.kind}: ${record.id}`)
	requireWellFormed(!context.planId || found.plan_id === context.planId, 'The chat context has a different plan.')
	requireWellFormed(
		context.planRevision === undefined || found.plan_revision === context.planRevision,
		'The chat context has a different plan revision.'
	)
}

export function recordRequestEvent(
	store: Store,
	requestId: string,
	event: { step: string; status: string; detail: Record<string, unknown> },
	options: { actor?: string; subjects: string[] }
) {
	return write(
		store,
		{
			actor: options.actor ?? requestAuthor,
			command: `request ${event.step}`,
			subject: requestId,
			input: { status: event.status },
		},
		(operationId, at) => {
			addRequestEvent(store, requestId, event, operationId, at)
			return { reply: completed(requestId), subjects: options.subjects }
		}
	)
}

export function addRequestActivity(store: Store, requestId: string, line: string) {
	recordRequestEvent(
		store,
		requestId,
		{ step: 'activity', status: 'started', detail: { line } },
		{ subjects: [`request:${requestId}`] }
	)
}

export function markRequestRead(store: Store, actor: string | undefined, requestId: string) {
	return write(store, { actor, command: 'request read', subject: requestId, input: null }, (operationId, at) => {
		addRequestEvent(store, requestId, { step: 'read', status: 'read', detail: {} }, operationId, at)
		return { reply: completed(requestId), subjects: [`request:${requestId}`, 'requests'] }
	})
}

const turnStates: Record<string, RequestState> = {
	requested: 'waiting',
	claimed: 'running',
	result: 'answered',
	failed: 'failed',
	cancelled: 'stopped',
	expired: 'interrupted',
}
export const expiredTurnText = 'The runner of this turn stopped before the turn ended.'

// The state of a turn is the state of its work.
function turnOf(store: Store, requestId: string, now: Date) {
	const workId = turnWork(store, requestId)
	requireCondition(workId, `Chat turn ${requestId} has no work.`)
	const { body, events, state } = loadWork(store, workId, now)
	const selection = body.input as WorkAssistantTurn
	const terminal = events.find((event) => ['result', 'failed', 'cancelled', 'expired'].includes(event.step))
	const reply = state.state === 'result' ? (terminal!.detail.reply as WorkAssistantTurnReply) : null
	const reasons = state.state === 'failed' ? (terminal!.detail.reasons as string[]) : []
	const reason =
		state.state === 'failed'
			? reasons[0]
			: state.state === 'cancelled'
				? String(terminal!.detail.reason)
				: state.state === 'expired'
					? expiredTurnText
					: null
	return {
		workId,
		selection,
		state: turnStates[state.state],
		startedAt: events.find((event) => event.step === 'claimed')?.at ?? null,
		endedAt: terminal?.at ?? (state.state === 'expired' ? (state.claim?.expiresAt ?? null) : null),
		reply: reply?.answer ?? null,
		denials: reply?.denials ?? [],
		reason,
		hint: reasons[1] ?? null,
		usage: workUsage(store, workId),
	}
}

function proposalsOf(events: EventRow[]): Proposal[] {
	return events
		.filter((event) => event.step === 'proposal')
		.map((event) => {
			const detail = JSON.parse(event.detail) as Omit<Proposal, 'at' | 'decision' | 'result' | 'stdin'> & {
				stdin?: string
			}
			const of = (step: string) =>
				events.find(
					(item) => item.step === step && (JSON.parse(item.detail) as { id: string }).id === detail.id
				)
			const decided = of('proposal-decided')
			const ran = of('proposal-run')
			const result = of('proposal-result')
			const outcome = result
				? (JSON.parse(result.detail) as Omit<NonNullable<Proposal['result']>, 'at' | 'status'>)
				: null
			return {
				id: detail.id,
				command: detail.command,
				argv: detail.argv,
				stdin: detail.stdin ?? null,
				description: detail.description,
				fields: detail.fields ?? [],
				stamps: detail.stamps ?? [],
				at: event.at,
				decision: decided
					? {
							decision: decided.status as 'confirmed' | 'dismissed',
							by: (JSON.parse(decided.detail) as { by: string }).by,
							at: decided.at,
						}
					: null,
				ran: ran
					? { operationId: (JSON.parse(ran.detail) as { operationId: string }).operationId, at: ran.at }
					: null,
				result:
					result && outcome
						? {
								code: outcome.code,
								status: result.status,
								reasons: outcome.reasons,
								subject: outcome.subject,
								workId: outcome.workId ?? null,
								at: result.at,
							}
						: null,
			}
		})
}

function recordOf(store: Store, ask: AskRow, events: EventRow[], now = new Date()): RequestRecord {
	const turn = turnOf(store, ask.request_id, now)
	const session = events.findLast((event) => event.step === 'session')
	const recorded = session ? (JSON.parse(session.detail) as { sessionId?: string }) : null
	const { selection, usage } = turn
	const ended = endStates.includes(turn.state)
	return {
		id: ask.request_id,
		workId: turn.workId,
		text: ask.text,
		context: JSON.parse(ask.context) as RequestContext,
		asker: ask.asker,
		conversation: ask.conversation,
		harness: selection.harness,
		model: selection.model,
		provider: selection.provider,
		effort: selection.effort,
		modelId:
			selection.modelId ??
			(selection.provider && selection.model ? `${selection.provider}/${selection.model}` : selection.model),
		askedAt: ask.asked_at,
		state: turn.state,
		sessionId: recorded?.sessionId ?? null,
		activity: events
			.filter((event) => event.step === 'activity')
			.map((event) => ({ at: event.at, line: (JSON.parse(event.detail) as { line: string }).line })),
		reply: turn.reply,
		observedModels: usage.observedModels ?? [],
		costUsd: usage.costUsd ?? null,
		costPartial: usage.costPartial === true,
		startedAt: turn.startedAt,
		endedAt: turn.endedAt,
		reason: turn.reason,
		hint: turn.hint,
		denials: turn.denials,
		changes: ended ? changesOf(store, ask.request_id) : [],
		proposals: proposalsOf(events),
		read: events.some((event) => event.step === 'read'),
	}
}

function eventsByRequest(store: Store, where: string, parameters: string[], activity = true) {
	const found = new Map<string, EventRow[]>()
	const steps = activity ? recordSteps : ['session']
	for (const row of all<EventRow>(
		store,
		`SELECT request_id, at, step, status, detail FROM request_events
		WHERE step IN (SELECT value FROM json_each(?)) ${where} ORDER BY rowid`,
		JSON.stringify(steps),
		...parameters
	)) {
		const list = found.get(row.request_id) ?? []
		list.push(row)
		found.set(row.request_id, list)
	}
	return found
}

export function requestOf(store: Store, requestId: string) {
	const ask = one<AskRow>(store, `${askRows} WHERE r.request_id = ?`, requestId)
	return ask
		? recordOf(store, ask, eventsByRequest(store, 'AND request_id = ?', [requestId]).get(requestId) ?? [])
		: null
}

export function allRequests(store: Store) {
	const events = eventsByRequest(store, '', [])
	return all<AskRow>(store, `${askRows} ORDER BY r.rowid`).map((ask) =>
		recordOf(store, ask, events.get(ask.request_id) ?? [])
	)
}

export type Chat = ModelCost & { id: string; planId: string | null; context: RequestContext; turns: RequestRecord[] }

function chatFromTurns(first: AskRow, turns: RequestRecord[]): Chat {
	const calls = turns
		.filter((turn) => turn.startedAt)
		.map((turn) => (turn.costUsd === null ? {} : { costUsd: turn.costUsd, costPartial: turn.costPartial }))
	const { costUsd, costPartial } = costOf(calls)
	const context = turns[0].context
	return {
		id: first.conversation,
		planId: first.explicit_chat ? context.planId : null,
		context,
		turns,
		costUsd: costUsd ?? null,
		costPartial: costPartial ?? false,
	}
}

export function chatOf(store: Store, id: string): Chat | null {
	if (!chatIdPattern.test(id)) return null
	const asks = all<AskRow>(store, `${askRows} WHERE r.conversation = ? ORDER BY r.rowid`, id)
	if (!asks.length) return null
	const events = eventsByRequest(
		store,
		'AND request_id IN (SELECT request_id FROM requests WHERE conversation = ?)',
		[id]
	)
	return chatFromTurns(
		asks[0],
		asks.map((ask) => recordOf(store, ask, events.get(ask.request_id) ?? []))
	)
}

export function listedChats(store: Store, planId?: string): Chat[] {
	return readChats(store, planId, true)
}

export function planChatsForCosts(store: Store, planId?: string) {
	return readChats(store, planId ?? null, false)
}

function readChats(store: Store, planId: string | null | undefined, activity: boolean): Chat[] {
	const firstAsks = `${askRows}
		WHERE r.rowid IN (SELECT min(rowid) FROM requests GROUP BY conversation)
		AND json_extract(r.context, '$.planId') IS NOT NULL
		AND json_type(o.arguments, '$.chatId') = 'null'${typeof planId !== 'string' ? '' : " AND json_extract(r.context, '$.planId') = ?"}`
	const scoped = planId !== undefined
	const parameters = typeof planId === 'string' ? [planId] : []
	const conversations = `SELECT conversation FROM (${firstAsks})`
	const asks = all<AskRow>(
		store,
		`${askRows}${scoped ? ` WHERE r.conversation IN (${conversations})` : ''} ORDER BY r.rowid`,
		...parameters
	)
	const events = eventsByRequest(
		store,
		scoped ? `AND request_id IN (SELECT request_id FROM requests WHERE conversation IN (${conversations}))` : '',
		parameters,
		activity
	)
	const chats = new Map<string, { first: AskRow; turns: RequestRecord[] }>()
	for (const ask of asks) {
		const chat = chats.get(ask.conversation) ?? { first: ask, turns: [] }
		chat.turns.push(recordOf(store, ask, events.get(ask.request_id) ?? []))
		chats.delete(ask.conversation)
		chats.set(ask.conversation, chat)
	}
	return [...chats.values()].reverse().map(({ first, turns }) => chatFromTurns(first, turns))
}

export function chatHistory(turns: RequestRecord[]) {
	const entries: string[] = []
	let remaining = 12_000
	for (const turn of turns.slice(-8).reverse()) {
		if (!isEnded(turn)) continue
		const entry = JSON.stringify({
			request: turn.text.slice(0, 2_000),
			state: turn.state,
			reply: turn.reply?.slice(0, 2_000) ?? null,
			changes: turn.changes.slice(0, 10).map((change) => change.text.slice(0, 120)),
		})
		if (entry.length + 1 > remaining) break
		entries.unshift(entry)
		remaining -= entry.length + 1
	}
	return entries.join('\n')
}

export function isUnread(request: RequestRecord) {
	return unreadStates.includes(request.state) && !request.read
}

export function isEnded(request: RequestRecord) {
	return endStates.includes(request.state)
}

export function requestStatus(store: Store) {
	const requests = allRequests(store)
	const unread = requests.filter(isUnread)
	const running = requests.find((request) => request.state === 'running')
	const firstUnread = unread.at(-1)
	return {
		running: running?.id ?? null,
		runningChat: running?.conversation ?? null,
		waiting: requests.filter((request) => request.state === 'waiting').length,
		unread: unread.length,
		firstUnread: firstUnread?.id ?? null,
		firstUnreadChat: firstUnread?.conversation ?? null,
	}
}

export function listedRequests(store: Store) {
	const requests = allRequests(store).reverse()
	return [...requests.filter(isUnread), ...requests.filter((request) => !isUnread(request))]
}

type ChangeRow = {
	at: string
	command: string
	arguments: string
	subjects: string
	subject: string
	response: string
}

const recordPaths: Record<string, string> = {
	plan: '/plans/',
	run: '/runs/',
	exploration: '/explorations/',
	target: '/settings/targets/',
}

function removedText(removed: unknown) {
	const found = removed as { requirements?: string[]; tests?: string[] } | undefined
	const parts = [...(found?.requirements ?? []), ...(found?.tests ?? [])]
	return parts.length ? `, removed ${parts.join(', ')}` : ''
}

function describeChange(command: string, subject: string, input: Record<string, unknown>, removed?: unknown) {
	const named = (ids: unknown) =>
		Array.isArray(ids) ? ids.map((id) => `${subject}/${String(id)}`).join(', ') : subject
	if (command === 'claim handoff') return `requested a Factory fix of ${named(input.claimIds)}`
	if (command === 'gap answer') return `answered ${subject}/${String(input.gapId)} with "${String(input.value)}"`
	if (command === 'claim accept') return `accepted ${subject}/${String(input.claimId)}`
	if (command === 'claim reject') return `rejected ${subject}/${String(input.claimId)}`
	if (command === 'plan edit') return `edited plan ${subject}`
	if (command === 'plan save') return `saved plan ${subject}`
	if (command === 'plan revise') return `revised plan ${subject}${removedText(removed)}`
	if (command === 'plan open') return `opened plan ${subject}`
	if (command === 'setting set') return `changed the setting ${subject}`
	return `${command} ${subject}`
}

// The writes of a turn are the operations under its work. The bookkeeping of the turn is not a change.
const turnWrites = `work_id = ? AND command NOT GLOB 'work *' AND command NOT GLOB 'lease *' AND command NOT GLOB 'request *'`

export function operationCountOf(store: Store, requestId: string) {
	return one<{ count: number }>(
		store,
		`SELECT count(*) AS count FROM operations WHERE ${turnWrites}`,
		turnWork(store, requestId) ?? ''
	)!.count
}

// What a proposal does, in words. The text that the assistant gives never joins it: a proposed answer is a
// field of its own.
export function proposalDescription(command: string, subject: string, input: Record<string, unknown>) {
	if (command === 'gap answer') return `answer ${subject}/${String(input.gapId)}`
	return describeChange(command, subject, input)
}

export function changesOf(store: Store, requestId: string): RequestChange[] {
	return summarizeChanges(
		all<ChangeRow>(
			store,
			`SELECT at, command, arguments, subjects, response, json_extract(response, '$.subject') AS subject
		FROM operations
		WHERE ${turnWrites} AND (status = 'completed' OR json_extract(response, '$.data.revision') IS NOT NULL)
		ORDER BY rowid`,
			turnWork(store, requestId) ?? ''
		).map((row) => {
			const record = (JSON.parse(row.subjects) as string[])
				.map((subject) => /^(plan|run|exploration|target):(.+)$/.exec(subject))
				.find((found) => found)
			const subject = record ? record[2] : row.subject
			const data = (JSON.parse(row.response) as { data?: { removed?: unknown } }).data
			const input = JSON.parse(row.arguments) as Record<string, unknown>
			return {
				text: describeChange(row.command, subject, input, data?.removed),
				command: row.command,
				subject,
				at: row.at,
				href: record ? `${recordPaths[record[1]]}${subject}` : null,
			}
		})
	)
}

// The Saved-this-turn list shows record changes. Test progress is not one, and the findings of one run count as one line.
export function summarizeChanges(changes: RequestChange[]): RequestChange[] {
	const counts = new Map<string, number>()
	for (const change of changes)
		if (change.command === 'run finding') counts.set(change.subject, (counts.get(change.subject) ?? 0) + 1)
	const summary: RequestChange[] = []
	for (const change of changes) {
		if (change.command === 'run check' || change.command === 'run close') continue
		if (change.command !== 'run finding') {
			summary.push(change)
			continue
		}
		if (summary.some((item) => item.command === 'run finding' && item.subject === change.subject)) continue
		const count = counts.get(change.subject) ?? 1
		summary.push({
			...change,
			text: `recorded ${count} ${count === 1 ? 'finding' : 'findings'} in ${change.subject}`,
		})
	}
	return summary
}

export function requestStopped(store: Store, requestId: string) {
	return requestOf(store, requestId)?.state === 'stopped'
}

const maxProposalInput = 64 * 1024
// A control character, other than a newline and a tab, or a character that changes the direction of text.
// It could hide or reorder what the person reads before they confirm.
// eslint-disable-next-line no-control-regex
const hiddenCharacter = /[\u0000-\u0008\u000B-\u001F\u007F-\u009F؜‎‏‪-‮⁦-⁩]/

function proposalEvents(store: Store, requestId: string) {
	return all<EventRow>(
		store,
		`SELECT request_id, at, step, status, detail FROM request_events
		WHERE request_id = ? AND step GLOB 'proposal*' ORDER BY rowid`,
		requestId
	)
}

// A proposal has ended when it is dismissed or has a result.
function proposalEnded(proposal: Proposal) {
	return proposal.decision?.decision === 'dismissed' || proposal.result !== null
}

// The first earlier proposal of the turn that has not ended, as a reason.
function earlierOpen(proposals: Proposal[], proposal: Proposal) {
	const earlier = proposals.slice(0, proposals.indexOf(proposal)).find((item) => !proposalEnded(item))
	if (!earlier) return undefined
	return earlier.decision ? `${earlier.id} still runs.` : `Decide ${earlier.id} first.`
}

// The assistant does not run a command of a person. One write under the claim of its turn keeps the command
// as a proposal, with the stamps of the records that it acts on, and the person confirms it in the chat.
export function recordProposal(store: Store, actor: string, requestId: string, proposal: ProposalInput) {
	requireWellFormed(
		proposal.stdin === null || Buffer.byteLength(proposal.stdin) <= maxProposalInput,
		`The standard input of the proposal has more than ${maxProposalInput} bytes.`,
		'Make the input shorter.'
	)
	requireWellFormed(
		Buffer.byteLength(JSON.stringify(proposal.argv)) <= maxProposalInput,
		`The arguments of the proposal have more than ${maxProposalInput} bytes.`,
		'Make the arguments shorter.'
	)
	requireWellFormed(
		![...proposal.argv, proposal.stdin ?? ''].some((part) => hiddenCharacter.test(part)),
		'The proposal has a control character or a character that changes the direction of text.',
		'Write the command in plain text, with no such character.'
	)
	return write(
		store,
		{ actor, command: 'request proposal', subject: requestId, input: { command: proposal.command } },
		(operationId, at) => {
			const id = `P${proposalsOf(proposalEvents(store, requestId)).length + 1}`
			const { stdin, bind, ...rest } = proposal
			const { fields, stamps } = bind()
			addRequestEvent(
				store,
				requestId,
				{
					step: 'proposal',
					status: 'open',
					detail: { id, ...rest, fields, stamps, ...(stdin === null ? {} : { stdin }) },
				},
				operationId,
				at
			)
			return {
				reply: completed(requestId, { requestId, proposalId: id }),
				subjects: [`request:${requestId}`, 'requests'],
			}
		}
	)
}

// A person decides a proposal once, and confirms the proposals of a turn in order. The decision, the order,
// and the stamps are read after the write lock. stampChange gives the first change of a stamp.
export function decideProposal(
	store: Store,
	actor: string | undefined,
	requestId: string,
	proposalId: string,
	decision: 'confirmed' | 'dismissed',
	stampChange: (proposal: Proposal) => string | undefined
) {
	const reply = write(
		store,
		{
			actor,
			command: `request ${decision === 'confirmed' ? 'confirm' : 'dismiss'}`,
			subject: requestId,
			input: { proposalId },
		},
		(operationId, at, who) => {
			const proposals = proposalsOf(proposalEvents(store, requestId))
			const proposal = proposals.find((item) => item.id === proposalId)
			requireCondition(proposal, `Chat turn ${requestId} has no proposal ${proposalId}.`)
			requireCondition(
				!proposal.decision,
				`Proposal ${proposalId} is ${proposal.decision?.decision} by ${proposal.decision?.by}. Nothing is run.`
			)
			if (decision === 'confirmed') {
				const open = earlierOpen(proposals, proposal)
				requireCondition(!open, `${open} Nothing is run.`)
				const changed = stampChange(proposal)
				requireCondition(!changed, changed ?? '')
			}
			addRequestEvent(
				store,
				requestId,
				{ step: 'proposal-decided', status: decision, detail: { id: proposalId, by: who } },
				operationId,
				at
			)
			return {
				reply: completed(requestId, {
					requestId,
					proposal: { ...proposal, decision: { decision, by: who, at } },
				}),
				subjects: [`request:${requestId}`, 'requests'],
			}
		}
	)
	return reply.data.proposal as Proposal
}

// The confirmed command uses its proposal in its first write, after the write lock: the proposal is confirmed
// and not used before, each earlier proposal of the turn has ended, and check finds no difference. The event
// proposal-run is in the same write, so a proposal runs once.
export function useProposal(
	store: Store,
	requestId: string,
	proposalId: string,
	operationId: string,
	at: string,
	check: (proposal: Proposal) => string | undefined
) {
	const proposals = proposalsOf(proposalEvents(store, requestId))
	const proposal = proposals.find((item) => item.id === proposalId)
	requireCondition(proposal, `Chat turn ${requestId} has no proposal ${proposalId}.`)
	requireCondition(
		proposal.decision?.decision === 'confirmed',
		`Proposal ${proposalId} is not confirmed. Nothing is run.`
	)
	requireCondition(!proposal.ran, `Proposal ${proposalId} ran already, in operation ${proposal.ran?.operationId}.`)
	const open = earlierOpen(proposals, proposal)
	requireCondition(!open, `${open} Nothing is run.`)
	const changed = check(proposal)
	requireCondition(!changed, changed ?? '')
	addRequestEvent(
		store,
		requestId,
		{ step: 'proposal-run', status: 'ran', detail: { id: proposalId, operationId } },
		operationId,
		at
	)
}

// The confirmed proposals that have no result yet, in each chat turn.
export function unfinishedProposals(store: Store) {
	const ids = all<{ request_id: string }>(
		store,
		"SELECT DISTINCT request_id FROM request_events WHERE step = 'proposal-decided' AND status = 'confirmed'"
	).map((row) => row.request_id)
	return ids.flatMap((requestId) =>
		proposalsOf(proposalEvents(store, requestId))
			.filter((proposal) => proposal.decision?.decision === 'confirmed' && proposal.result === null)
			.map((proposal) => ({ requestId, proposal }))
	)
}

export function recordProposalResult(
	store: Store,
	requestId: string,
	proposalId: string,
	result: { code: number | null; status: string; reasons: string[]; subject: string | null; workId: string | null }
) {
	const { status, ...detail } = result
	return recordRequestEvent(
		store,
		requestId,
		{ step: 'proposal-result', status, detail: { id: proposalId, ...detail } },
		{ subjects: [`request:${requestId}`, 'requests'] }
	)
}
