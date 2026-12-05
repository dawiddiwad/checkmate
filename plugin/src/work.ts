import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { closeSync, mkdirSync, openSync } from 'node:fs'
import { join } from 'node:path'
import type { Reply, Store } from './store.ts'
import type { Actions, Work } from './types.ts'
import type { Harness } from './pi.ts'
import type { Env } from './sessions.ts'
import { all, canonical, closeStore, completed, digest, execute, one, openStore, ulid, write } from './store.ts'
import { Refusal, requireChoice, requireCondition, requireText, requireWellFormed, validate } from './contracts.ts'
import { routeOf } from './settings.ts'
import { checkmateScript } from './sessions.ts'

export type WorkBody = Work
export type WorkType = {
	input: (value: unknown) => unknown
	check: (store: Store, work: WorkBody, reply: unknown) => string[]
	complete?: (store: Store, work: WorkBody, reply: unknown, operationId: string) => Record<string, unknown>
	run?: (run: BuiltinRun) => Promise<void>
}
export type BuiltinRun = { workspace: string; work: WorkBody; token: string; harness: Harness; env: Env }
export type WorkTypes = Record<string, WorkType>
export const workTypes: WorkTypes = {}

export type WorkEvent = {
	at: string
	step: string
	who: string | null
	status: string
	detail: Record<string, unknown>
}
export type WorkClaim = { attempt: number; consumer: string; kind: string; expiresAt: string }
export type WorkState = {
	state: 'requested' | 'claimed' | 'result' | 'failed' | 'expired' | 'cancelled'
	attempt: number
	claim?: WorkClaim
	pending?: 'requeue' | 'expire-claim' | 'expire-deadline'
}
export type WorkRequest = {
	type: string
	subject: string
	input: unknown
	cause?: string | null
	dedupeKey?: string | null
	deadlineSeconds?: number | null
	attempts?: number
}
type WorkItem = NonNullable<NonNullable<Actions['report_work']>['items']>[number]

export const workServices = ['qa', 'factory', 'oracle', 'assistant'] as const
export const consumerKinds = ['builtin', 'external', 'human', 'session'] as const
export const failCauses = [
	'agent_unavailable',
	'tool_unavailable',
	'resource_unavailable',
	'refused',
	'deadline',
] as const
const typePattern = /^(qa|factory|oracle|assistant)\.[a-z][a-z-]*$/
const terminalSteps = ['result', 'failed', 'expired', 'cancelled']
const stepStatus: Record<string, string> = {
	requested: 'open',
	requeued: 'open',
	claimed: 'started',
	result: 'completed',
	failed: 'failed',
	expired: 'expired',
	cancelled: 'stopped',
}
const activitySeconds = 2

function isInteger(value: unknown, min: number, max: number) {
	return Number.isInteger(value) && (value as number) >= min && (value as number) <= max
}

function plusSeconds(at: string, seconds: number) {
	return new Date(Date.parse(at) + seconds * 1000).toISOString()
}

export function workService(type: string) {
	return type.split('.')[0]
}

export function workState(body: WorkBody, events: WorkEvent[], now: Date): WorkState {
	const claims = events.filter((event) => event.step === 'claimed')
	const attempt = claims.length
	const terminal = events.find((event) => terminalSteps.includes(event.step))
	if (terminal) return { state: terminal.step as WorkState['state'], attempt }
	if (
		body.deadlineSeconds !== null &&
		Date.parse(plusSeconds(body.requestedAt, body.deadlineSeconds)) <= now.getTime()
	)
		return { state: 'expired', attempt, pending: 'expire-deadline' }
	const latest = claims.at(-1)
	if (!latest || events.slice(events.indexOf(latest)).some((event) => event.step === 'requeued'))
		return { state: 'requested', attempt }
	const number = latest.detail.claim as number
	const expiresAt = events
		.filter((event) => event === latest || (event.step === 'progress' && event.detail.claim === number))
		.map((event) => event.detail.expiresAt as string)
		.sort()
		.at(-1)!
	const claim = {
		attempt: number,
		consumer: latest.detail.consumer as string,
		kind: latest.detail.kind as string,
		expiresAt,
	}
	if (Date.parse(expiresAt) > now.getTime()) return { state: 'claimed', attempt, claim }
	if (attempt < body.attempts) return { state: 'requested', attempt, claim, pending: 'requeue' }
	return { state: 'expired', attempt, claim, pending: 'expire-claim' }
}

function workEvents(store: Store, workId: string): WorkEvent[] {
	return all<{ at: string; step: string; who: string | null; status: string; detail: string }>(
		store,
		'SELECT at, step, who, status, detail FROM work_events WHERE work_id = ? ORDER BY rowid',
		workId
	).map((row) => ({ ...row, detail: JSON.parse(row.detail) }))
}

function loadWork(store: Store, workId: string, now: Date) {
	const row = one<{ sha256: string; body: string }>(store, 'SELECT sha256, body FROM work WHERE work_id = ?', workId)
	requireCondition(row, `Unknown work: ${workId}`)
	const body = JSON.parse(row.body) as WorkBody
	const events = workEvents(store, workId)
	return { body, sha256: row.sha256, events, state: workState(body, events, now) }
}

function addEvent(
	store: Store,
	workId: string,
	event: Omit<WorkEvent, 'at' | 'status'> & { status?: string },
	operationId: string,
	at: string
) {
	const status = event.status ?? stepStatus[event.step]
	execute(
		store,
		'INSERT INTO work_events (work_id, at, step, who, status, detail, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
		workId,
		at,
		event.step,
		event.who,
		status,
		canonical(event.detail),
		operationId
	)
	return { at, step: event.step, who: event.who, status, detail: event.detail }
}

function writePending(store: Store, workId: string, now: Date, operationId: string, at: string) {
	const { state } = loadWork(store, workId, now)
	if (state.pending === 'requeue')
		addEvent(
			store,
			workId,
			{ step: 'requeued', who: null, detail: { claim: state.claim!.attempt, cause: 'claim_expired' } },
			operationId,
			at
		)
	if (state.pending === 'expire-claim')
		addEvent(
			store,
			workId,
			{ step: 'expired', who: null, detail: { limit: 'claim', claim: state.claim!.attempt } },
			operationId,
			at
		)
	if (state.pending === 'expire-deadline')
		addEvent(store, workId, { step: 'expired', who: null, detail: { limit: 'deadline' } }, operationId, at)
	return loadWork(store, workId, now)
}

function requestInput(store: Store, input: WorkRequest, types: WorkTypes) {
	requireWellFormed(
		typeof input.type === 'string' && typePattern.test(input.type),
		`Invalid work type: ${String(input.type)}. Use <qa|factory|oracle|assistant>.<name>.`
	)
	requireCondition(Object.hasOwn(types, input.type), `Work type ${input.type} is not known.`)
	requireText(input.subject, 'work subject')
	requireWellFormed(input.subject.length <= 200, 'The work subject has more than 200 characters.')
	const cause = input.cause ?? null
	if (cause !== null)
		requireCondition(one(store, 'SELECT 1 FROM work WHERE work_id = ?', cause), `Unknown cause work: ${cause}`)
	const deadlineSeconds = input.deadlineSeconds ?? null
	requireWellFormed(
		deadlineSeconds === null || isInteger(deadlineSeconds, 1, 2592000),
		'deadlineSeconds must be a whole number from 1 to 2592000, or null.'
	)
	const attempts = input.attempts ?? 2
	requireWellFormed(isInteger(attempts, 1, 10), 'attempts must be a whole number from 1 to 10.')
	const dedupeKey = input.dedupeKey ?? null
	if (dedupeKey !== null) requireText(dedupeKey, 'dedupe key')
	return { cause, deadlineSeconds, attempts, dedupeKey }
}

function openDuplicate(store: Store, dedupeKey: string | null, now: Date) {
	if (dedupeKey === null) return undefined
	return all<{ work_id: string }>(store, 'SELECT work_id FROM work WHERE dedupe_key = ? ORDER BY rowid', dedupeKey)
		.map((row) => loadWork(store, row.work_id, now))
		.find((work) => !terminalSteps.includes(work.state.state))
}

export function insertWork(
	store: Store,
	operationId: string,
	at: string,
	actor: string,
	input: WorkRequest,
	types: WorkTypes = workTypes
): { body: WorkBody; recorded: boolean } {
	const checked = requestInput(store, input, types)
	const duplicate = openDuplicate(store, checked.dedupeKey, new Date(at))
	if (duplicate) return { body: duplicate.body, recorded: false }
	const body = validate('work', {
		workId: ulid(),
		type: input.type,
		subject: input.subject,
		input: types[input.type].input(input.input),
		cause: checked.cause,
		dedupeKey: checked.dedupeKey,
		requestedBy: actor,
		requestedAt: at,
		deadlineSeconds: checked.deadlineSeconds,
		attempts: checked.attempts,
	})
	const sha256 = digest(canonical(body))
	execute(
		store,
		'INSERT INTO work (work_id, type, subject, cause, dedupe_key, sha256, body, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		body.workId,
		body.type,
		body.subject,
		body.cause,
		body.dedupeKey,
		sha256,
		canonical(body),
		operationId
	)
	addEvent(store, body.workId, { step: 'requested', who: actor, detail: { sha256 } }, operationId, at)
	return { body, recorded: true }
}

export function requestWork(
	store: Store,
	actor: string | undefined,
	input: WorkRequest,
	types: WorkTypes = workTypes,
	env: Env = process.env
) {
	const reply = write(
		store,
		{ actor, command: 'work request', subject: String(input.subject), input },
		(operationId, at, writer) => {
			const { body, recorded } = insertWork(store, operationId, at, writer, input, types)
			const { state } = loadWork(store, body.workId, new Date(at))
			return {
				reply: completed(body.workId, { work: body, state: state.state, recorded }),
				subjects: recorded ? [body.workId, body.subject] : [],
			}
		}
	)
	if (reply.data.recorded) dispatchWork(store, reply.subject, env)
	return reply
}

export function claimWork(store: Store, actor: string | undefined, input: NonNullable<Actions['claim_work']>): Reply {
	const kind = requireChoice(input.kind ?? 'external', consumerKinds, 'consumer kind')
	requireText(input.consumer, 'consumer')
	requireWellFormed(input.consumer.length <= 100, 'The consumer name has more than 100 characters.')
	requireWellFormed(
		input.claimSeconds === undefined || isInteger(input.claimSeconds, 1, 86400),
		'claimSeconds must be a whole number from 1 to 86400.'
	)
	const token = randomBytes(24).toString('base64url')
	const reply = write(
		store,
		{ actor, command: 'work claim', subject: input.workId, input: { ...input, kind } },
		(operationId, at) => {
			const work = writePending(store, input.workId, new Date(at), operationId, at)
			const { state } = work
			const claimSeconds = input.claimSeconds ?? routeOf(store, work.body.type).claimSeconds
			requireCondition(
				state.state === 'requested',
				state.state === 'claimed'
					? `Work ${input.workId} is claimed by ${state.claim!.consumer}.`
					: `Work ${input.workId} is ${state.state}. Only a requested work can be claimed.`
			)
			const claim = state.attempt + 1
			const expiresAt = plusSeconds(at, claimSeconds)
			addEvent(
				store,
				input.workId,
				{
					step: 'claimed',
					who: input.consumer,
					detail: {
						claim,
						consumer: input.consumer,
						kind,
						tokenSha256: digest(token),
						claimSeconds,
						expiresAt,
					},
				},
				operationId,
				at
			)
			return {
				reply: completed(input.workId, {
					workId: input.workId,
					type: work.body.type,
					subject: work.body.subject,
					claim,
					expiresAt,
					input: work.body.input,
				}),
				subjects: [input.workId, work.body.subject],
			}
		}
	)
	return { ...reply, data: { ...reply.data, token } }
}

function claimedEvent(store: Store, token: string) {
	return one<{ work_id: string; detail: string }>(
		store,
		"SELECT work_id, detail FROM work_events WHERE step = 'claimed' AND detail ->> '$.tokenSha256' = ?",
		digest(token)
	)
}

export function tokenWork(store: Store, token: string | undefined) {
	return token === undefined ? undefined : claimedEvent(store, token)?.work_id
}

export function liveClaim(store: Store, token: string, now = new Date()) {
	const event = claimedEvent(store, token)
	requireCondition(event, 'The claim token is not known.')
	const detail = JSON.parse(event.detail) as { claim: number; consumer: string; claimSeconds: number }
	const { body, state } = loadWork(store, event.work_id, now)
	requireCondition(
		state.state === 'claimed' && state.claim?.attempt === detail.claim,
		`The claim of ${event.work_id} is not live: ${state.state === 'claimed' ? 'another claim holds the work' : state.state}.`
	)
	return {
		body,
		claim: { ...state.claim!, claimSeconds: detail.claimSeconds, tokenSha256: digest(token) },
	}
}

export function guardWorkWrites(store: Store, token: string) {
	liveClaim(store, token)
	store.work = (at) => liveClaim(store, token, new Date(at)).body.workId
}

function lastActivity(store: Store, workId: string, who: string) {
	return one<{ at: string }>(
		store,
		`SELECT e.at FROM work_events e, json_each(e.detail, '$.items') i
			WHERE e.work_id = ? AND e.step = 'progress' AND i.value ->> '$.kind' = 'activity'
			AND coalesce(i.value ->> '$.who', e.who) = ? ORDER BY e.rowid DESC LIMIT 1`,
		workId,
		who
	)?.at
}

function throttled(store: Store, workId: string, who: string, at: string) {
	const last = lastActivity(store, workId, who)
	return last !== undefined && Date.parse(at) - Date.parse(last) < activitySeconds * 1000
}

function keptItems(store: Store, workId: string, consumer: string, items: WorkItem[], at: string) {
	const reported = new Set<string>()
	return items.filter((item) => {
		if (item.kind !== 'activity') return true
		const who = item.who ?? consumer
		if (reported.has(who)) return false
		reported.add(who)
		return !throttled(store, workId, who, at)
	})
}

export function reportWork(store: Store, actor: string | undefined, input: NonNullable<Actions['report_work']>) {
	requireWellFormed(isInteger(input.seq, 1, Number.MAX_SAFE_INTEGER), 'seq must be a whole number of 1 or more.')
	const items = input.items ?? []
	for (const item of items)
		if (item.kind === 'activity')
			requireWellFormed(
				/^[^\r\n]*\S[^\r\n]*$/.test(item.text) && item.text.length <= 500,
				'An activity text is one line of at most 500 characters.'
			)
	const workId = tokenWork(store, input.token)
	return write(
		store,
		{ actor, command: 'work report', subject: workId ?? 'work', input: { seq: input.seq, items: input.items } },
		(operationId, at) => {
			const { body, claim } = liveClaim(store, input.token, new Date(at))
			requireCondition(
				claim.kind === 'builtin' || !items.some((item) => item.kind === 'process'),
				'A process item needs a built-in consumer.'
			)
			const highest = one<{ seq: number | null }>(
				store,
				"SELECT max(detail ->> '$.seq') AS seq FROM work_events WHERE work_id = ? AND step = 'progress' AND detail ->> '$.claim' = ?",
				body.workId,
				claim.attempt
			)?.seq
			const answer = { workId: body.workId, claim: claim.attempt, seq: input.seq }
			if (highest !== null && highest !== undefined && input.seq <= highest)
				return {
					reply: completed(body.workId, {
						...answer,
						expiresAt: claim.expiresAt,
						recorded: false,
						items: [],
					}),
					subjects: [],
				}
			const expiresAt = plusSeconds(at, claim.claimSeconds)
			const kept = keptItems(store, body.workId, claim.consumer, items, at)
			addEvent(
				store,
				body.workId,
				{
					step: 'progress',
					who: claim.consumer,
					status: 'reported',
					detail: { claim: claim.attempt, seq: input.seq, expiresAt, items: kept },
				},
				operationId,
				at
			)
			return {
				reply: completed(body.workId, { ...answer, expiresAt, recorded: true, items: kept }),
				subjects: [body.workId, body.subject],
			}
		}
	)
}

function terminalOfToken(store: Store, step: 'result' | 'failed', token: string) {
	return one<{ work_id: string; detail: string }>(
		store,
		"SELECT work_id, detail FROM work_events WHERE step = ? AND detail ->> '$.tokenSha256' = ?",
		step,
		digest(token)
	)
}

function finishedData(
	body: WorkBody,
	detail: { reply: unknown; completed: Record<string, unknown> },
	recorded: boolean
) {
	return {
		workId: body.workId,
		type: body.type,
		subject: body.subject,
		state: 'result',
		reply: detail.reply,
		completed: detail.completed,
		recorded,
	}
}

export function finishWork(
	store: Store,
	actor: string | undefined,
	input: NonNullable<Actions['finish_work']>,
	types: WorkTypes = workTypes
) {
	const workId = tokenWork(store, input.token)
	return write(
		store,
		{ actor, command: 'work finish', subject: workId ?? 'work', input: { reply: input.reply ?? null } },
		(operationId, at) => {
			const finished = terminalOfToken(store, 'result', input.token)
			if (finished) {
				const { body } = loadWork(store, finished.work_id, new Date(at))
				return {
					reply: completed(body.workId, finishedData(body, JSON.parse(finished.detail), false)),
					subjects: [],
				}
			}
			const { body, claim } = liveClaim(store, input.token, new Date(at))
			requireCondition(
				Object.hasOwn(types, body.type),
				`Work type ${body.type} has no completion check in this version.`
			)
			const reply = input.reply ?? null
			const reasons = types[body.type].check(store, body, reply)
			if (reasons.length)
				return {
					reply: {
						status: 'rejected',
						subject: body.workId,
						reasons,
						data: { workId: body.workId, claim: claim.attempt, recorded: false },
					},
					subjects: [],
				}
			const extra = types[body.type].complete?.(store, body, reply, operationId) ?? {}
			const detail = { claim: claim.attempt, tokenSha256: claim.tokenSha256, reply, completed: extra }
			addEvent(store, body.workId, { step: 'result', who: claim.consumer, detail }, operationId, at)
			return {
				reply: completed(body.workId, finishedData(body, detail, true)),
				subjects: [body.workId, body.subject],
			}
		}
	)
}

export function failWork(store: Store, actor: string | undefined, input: NonNullable<Actions['fail_work']>) {
	const cause = requireChoice(input.cause, failCauses, 'failure cause')
	requireWellFormed(
		Array.isArray(input.reasons) && input.reasons.length >= 1 && input.reasons.length <= 10,
		'Give 1 to 10 reasons.'
	)
	for (const reason of input.reasons) requireText(reason, 'failure reason')
	const workId = tokenWork(store, input.token)
	return write(
		store,
		{ actor, command: 'work fail', subject: workId ?? 'work', input: { cause, reasons: input.reasons } },
		(operationId, at) => {
			const failed = terminalOfToken(store, 'failed', input.token)
			if (failed) {
				const detail = JSON.parse(failed.detail) as { cause: string; reasons: string[] }
				return {
					reply: completed(failed.work_id, {
						workId: failed.work_id,
						state: 'failed',
						failure: { cause: detail.cause, reasons: detail.reasons },
						recorded: false,
					}),
					subjects: [],
				}
			}
			const { body, claim } = liveClaim(store, input.token, new Date(at))
			addEvent(
				store,
				body.workId,
				{
					step: 'failed',
					who: claim.consumer,
					detail: { claim: claim.attempt, tokenSha256: claim.tokenSha256, cause, reasons: input.reasons },
				},
				operationId,
				at
			)
			return {
				reply: completed(body.workId, {
					workId: body.workId,
					state: 'failed',
					failure: { cause, reasons: input.reasons },
					recorded: true,
				}),
				subjects: [body.workId, body.subject],
			}
		}
	)
}

export function cancelWork(store: Store, actor: string | undefined, input: NonNullable<Actions['cancel_work']>) {
	requireText(input.reason, 'cancel reason')
	return write(store, { actor, command: 'work cancel', subject: input.workId, input }, (operationId, at, writer) => {
		const { body, state } = loadWork(store, input.workId, new Date(at))
		if (state.state === 'cancelled')
			return {
				reply: completed(body.workId, { workId: body.workId, state: state.state, recorded: false }),
				subjects: [],
			}
		requireCondition(
			!terminalSteps.includes(state.state),
			`Work ${body.workId} is ${state.state}. Only a work that is not finished can be cancelled.`
		)
		const claim = state.state === 'claimed' ? state.claim!.attempt : null
		addEvent(
			store,
			body.workId,
			{ step: 'cancelled', who: writer, detail: { reason: input.reason, claim } },
			operationId,
			at
		)
		return {
			reply: completed(body.workId, { workId: body.workId, state: 'cancelled', claim, recorded: true }),
			subjects: [body.workId, body.subject],
		}
	})
}

function unfinishedWork(store: Store) {
	return all<{ work_id: string }>(
		store,
		`SELECT work_id FROM work w WHERE NOT EXISTS (SELECT 1 FROM work_events e
			WHERE e.work_id = w.work_id AND e.step IN ('result', 'failed', 'expired', 'cancelled')) ORDER BY rowid`
	).map((row) => row.work_id)
}

export function settleWork(store: Store, actor = 'checkmate:work', env: Env = process.env) {
	const now = new Date()
	const pending = unfinishedWork(store).filter((workId) => loadWork(store, workId, now).state.pending)
	if (!pending.length) return 0
	const reply = write(store, { actor, command: 'work settle', subject: 'work', input: {} }, (operationId, at) => {
		const states = unfinishedWork(store).map((workId) => ({
			workId,
			pending: loadWork(store, workId, new Date(at)).state.pending,
		}))
		const settled = states.filter((work) => work.pending).map((work) => work.workId)
		const requeued = states.filter((work) => work.pending === 'requeue').map((work) => work.workId)
		for (const workId of settled) writePending(store, workId, new Date(at), operationId, at)
		return { reply: completed('work', { settled, requeued }), subjects: settled }
	})
	for (const workId of reply.data.requeued as string[]) dispatchWork(store, workId, env)
	return (reply.data.settled as string[]).length
}

function shownEvent(event: WorkEvent): WorkEvent {
	const { tokenSha256: _token, ...detail } = event.detail
	return { ...event, detail }
}

export function showWork(store: Store, workId: string, now = new Date()) {
	const { body, sha256, events, state } = loadWork(store, workId, now)
	return completed(workId, {
		workId,
		work: body,
		sha256,
		state: state.state,
		attempt: state.attempt,
		claim: state.state === 'claimed' ? state.claim : null,
		pending: state.pending ?? null,
		events: events.map(shownEvent),
	})
}

function allWork(store: Store) {
	return all<{ work_id: string }>(store, 'SELECT work_id FROM work ORDER BY rowid').map((row) => row.work_id)
}

function listed(store: Store, workIds: string[], now: Date) {
	return workIds.map((workId) => {
		const { body, state } = loadWork(store, workId, now)
		const claim = state.state === 'claimed' ? state.claim : undefined
		return {
			row: {
				workId: body.workId,
				type: body.type,
				subject: body.subject,
				state: state.state,
				attempt: state.attempt,
				consumer: claim?.consumer ?? null,
				expiresAt: claim?.expiresAt ?? null,
				requestedAt: body.requestedAt,
			},
			body,
		}
	})
}

export function listWork(store: Store, filter: NonNullable<Actions['list_work']>, now = new Date()) {
	if (filter.service !== undefined) requireChoice(filter.service, workServices, 'service')
	return listed(store, filter.open ? unfinishedWork(store) : allWork(store), now)
		.map(({ row }) => row)
		.filter(
			(row) =>
				(!filter.open || !terminalSteps.includes(row.state)) &&
				(filter.service === undefined || workService(row.type) === filter.service) &&
				(filter.subject === undefined || row.subject === filter.subject)
		)
}

export function nextWork(store: Store, filter: NonNullable<Actions['next_work']>, now = new Date()) {
	if (filter.service !== undefined) requireChoice(filter.service, workServices, 'service')
	const found = listed(store, unfinishedWork(store), now).find(
		({ row }) =>
			row.state === 'requested' &&
			(filter.service === undefined || workService(row.type) === filter.service) &&
			(!filter.types?.length || filter.types.includes(row.type))
	)
	return found ? { ...found.row, input: found.body.input } : null
}

export function startWorkRunner(workspace: string, workId: string, env: Env) {
	const folder = join(workspace, '.checkmate', 'tmp')
	mkdirSync(folder, { recursive: true })
	const log = openSync(join(folder, `work-${workId}.log`), 'a')
	const child = spawn(process.execPath, [checkmateScript(), 'work', 'run', workId, '--workspace', workspace], {
		cwd: workspace,
		env,
		detached: true,
		stdio: ['ignore', log, log],
	})
	child.unref()
	closeSync(log)
}

export function dispatchWork(store: Store, workId: string, env: Env) {
	const work = one<{ type: string }>(store, 'SELECT type FROM work WHERE work_id = ?', workId)
	requireCondition(work, `Unknown work: ${workId}`)
	if (routeOf(store, work.type).consumer === 'builtin') startWorkRunner(store.workspace, workId, env)
}

function claimBuiltin(workspace: string, workId: string, env: Env) {
	const store = openStore(workspace)
	try {
		settleWork(store, 'checkmate:work', env)
		const work = one<{ type: string }>(store, 'SELECT type FROM work WHERE work_id = ?', workId)
		requireCondition(work, `Unknown work: ${workId}`)
		const route = routeOf(store, work.type)
		requireCondition(
			route.consumer === 'builtin',
			`Work ${workId} goes to the ${route.consumer} consumer. Only a work with a built-in route has a runner.`
		)
		const consumer = `${workService(work.type)}:${route.harness}`
		const reply = claimWork(store, consumer, {
			workId,
			consumer,
			kind: 'builtin',
			claimSeconds: route.claimSeconds,
		})
		const body = loadWork(store, workId, new Date()).body
		return { consumer, harness: route.harness!, body, token: reply.data.token as string }
	} finally {
		closeStore(store)
	}
}

function failBuiltin(workspace: string, consumer: string, token: string, reason: string) {
	const store = openStore(workspace)
	try {
		failWork(store, consumer, { token, cause: 'agent_unavailable', reasons: [reason] })
	} catch (error) {
		if (!(error instanceof Refusal)) throw error
	} finally {
		closeStore(store)
	}
}

export async function runWork(workspace: string, workId: string, env: Env, types: WorkTypes = workTypes) {
	const { consumer, harness, body, token } = claimBuiltin(workspace, workId, env)
	const run = Object.hasOwn(types, body.type) ? types[body.type].run : undefined
	if (!run)
		failBuiltin(workspace, consumer, token, `Work type ${body.type} has no built-in consumer in this version.`)
	else
		try {
			await run({
				workspace,
				work: body,
				token,
				harness,
				env: { ...env, CHECKMATE_WORK: token, CHECKMATE_HARNESS: harness },
			})
		} catch (error) {
			failBuiltin(workspace, consumer, token, error instanceof Error ? error.message : String(error))
		}
	const store = openStore(workspace)
	try {
		return showWork(store, workId)
	} finally {
		closeStore(store)
	}
}
