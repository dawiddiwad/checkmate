import type { WriteTarget } from './store.ts'
import { requireWorkRecordsActive } from './record-work.ts'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import type { Reply, Store } from './store.ts'
import type { Actions, Work } from './types.ts'
import type { Harness } from './pi.ts'
import type { Env } from './sessions.ts'
import {
	all,
	canonical,
	closeStore,
	completed,
	digest,
	execute,
	isBusy,
	one,
	openReadOnlyStore,
	openStore,
	ulid,
	write,
} from './store.ts'
import { Refusal, requireChoice, requireCondition, requireText, requireWellFormed, validate } from './contracts.ts'
import {
	claimSecondsOf,
	defaultClaimSeconds,
	guardedTypes,
	humanClaimSecondsOf,
	isRouted,
	routeOf,
	sessionSecondsOf,
} from './settings.ts'
import type { Route } from './settings.ts'
import { checkmateScript, liveUi } from './sessions.ts'
import {
	oracleAcceptInput,
	oracleAnswerInput,
	oracleApproveInput,
	oracleCheck,
	oraclePermitInput,
	oracleTriageInput,
} from './oracle.ts'
import { endHeld, endOwned, ownerName, refreshOwned, startOwning, stopOwning } from './processes.ts'
import type { Ended } from './processes.ts'
import {
	endFailed,
	exploreCheck,
	exploreComplete,
	exploreInput,
	exploreNeeds,
	followCheck,
	followComplete,
	followInput,
	consumerOnly,
	sessionOnly,
	explorePaused,
	launchHarness,
	stopCancelled,
} from './explore-work.ts'
import { driveWork } from './explorers.ts'
import {
	executeCheck,
	executeComplete,
	executeInput,
	executeNeeds,
	noNeeds,
	planNeeds,
	planCheck,
	planComplete,
	planInput,
	reviseCheck,
	reviseComplete,
	reviseInput,
	setupCheck,
	setupComplete,
	setupInput,
	stageHarness,
	stageNotLocal,
} from './qa-work.ts'
import {
	buildCheck,
	buildComplete,
	buildInput,
	cleanupCheck,
	cleanupInput,
	deliverySubjects,
	fixCheck,
	fixComplete,
	fixInput,
	prepareCheck,
	prepareInput,
} from './factory-work.ts'
import { driveOracle, driveStage } from './launcher.ts'
import { driveTurn, turnCheck, turnComplete, turnHarness, turnInput, turnWaits } from './assistant.ts'
import { usageOf } from './sessions.ts'
import type { LeaseNeed } from './leases.ts'
import { claimLease, releaseLeasesOf, workLeases } from './leases.ts'
import { linkEnv, linkOfWork, resultLinks, reviseEndLink } from './links.ts'

export type WorkBody = Work
export type WorkType = {
	writes?: readonly string[]
	input: (value: unknown) => unknown
	check: (store: Store, work: WorkBody, reply: unknown, now: Date) => string[]
	complete?: (
		store: Store,
		work: WorkBody,
		reply: unknown,
		operationId: string,
		at: string
	) => Record<string, unknown>
	run?: (run: BuiltinRun) => Promise<void>
	cancelled?: (store: Store, work: WorkBody, operationId: string, at: string, writer: string, reason: string) => void
	// Runs in the transaction that records the failure, so the subject of the work ends with the work.
	failed?: (
		store: Store,
		work: WorkBody,
		operationId: string,
		at: string,
		reasons: string[],
		detail: Record<string, unknown>
	) => void
	// The harness that the request of this work fixed. Without it, the route gives the harness.
	harness?: (store: Store, work: WorkBody) => Harness | undefined
	// The reason why the built-in consumer cannot run this work, when its request did not prepare a local run.
	notLocal?: (store: Store, work: WorkBody) => string | undefined
	// The reason why only its host session or a person can claim this work.
	sessionOnly?: (store: Store, work: WorkBody) => string | undefined
	// True when the host session of this work waits for the oracle.
	paused?: (store: Store, work: WorkBody) => boolean
	// The reason why the built-in consumer cannot claim this work now. The claim write checks it again.
	notNow?: (store: Store, work: WorkBody, now: Date) => string | undefined
	// What the work needs before it can touch the target. A consumer asks for it with one lease call.
	// Undefined when the work touches no instance: it asks for no lease.
	needs?: (store: Store, work: WorkBody) => LeaseNeed | undefined
	// The records that the finish changes besides the subject of the work, so that their pages refresh.
	subjects?: (work: WorkBody) => string[]
}
export type BuiltinRun = {
	workspace: string
	work: WorkBody
	token: string
	consumer: string
	harness: Harness
	signal: AbortSignal
	env: Env
}
export type WorkTypes = Record<string, WorkType>
export const workTypes: WorkTypes = {
	'oracle.answer': {
		writes: ['gap answer'],
		input: oracleAnswerInput,
		check: oracleCheck,
		run: driveOracle,
	},
	'oracle.approve': {
		writes: ['plan approve', 'plan reject'],
		input: oracleApproveInput,
		check: oracleCheck,
		run: driveOracle,
	},
	'oracle.accept': {
		writes: ['result accept', 'result reject'],
		input: oracleAcceptInput,
		check: oracleCheck,
		run: driveOracle,
	},
	'oracle.triage': {
		writes: ['claim accept', 'claim reject'],
		input: oracleTriageInput,
		check: oracleCheck,
		run: driveOracle,
	},
	'oracle.permit': {
		writes: ['explore permit', 'request permit'],
		input: oraclePermitInput,
		check: oracleCheck,
		run: driveOracle,
	},
	'qa.explore': {
		writes: ['plan save', 'log', 'record'],

		input: exploreInput,
		check: exploreCheck,
		complete: exploreComplete,
		run: driveWork,
		cancelled: stopCancelled,
		failed: endFailed,
		harness: launchHarness,
		notLocal: consumerOnly,
		sessionOnly,
		paused: explorePaused,
		needs: exploreNeeds,
	},
	'qa.follow': {
		writes: ['log', 'record'],

		input: followInput,
		check: followCheck,
		complete: followComplete,
		run: driveWork,
		cancelled: stopCancelled,
		failed: endFailed,
		harness: launchHarness,
		notLocal: consumerOnly,
		sessionOnly,
		paused: explorePaused,
		needs: exploreNeeds,
	},
	'qa.setup': {
		writes: ['target save'],

		input: setupInput,
		check: setupCheck,
		complete: setupComplete,
		run: driveStage,
		harness: stageHarness,
		notLocal: stageNotLocal,
		needs: noNeeds,
	},
	'qa.plan': {
		writes: ['plan save', 'explore open', 'log'],

		input: planInput,
		check: planCheck,
		complete: planComplete,
		run: driveStage,
		harness: stageHarness,
		notLocal: stageNotLocal,
		needs: planNeeds,
	},
	'qa.revise': {
		writes: ['plan revise'],

		input: reviseInput,
		check: reviseCheck,
		complete: reviseComplete,
		run: driveStage,
		harness: stageHarness,
		notLocal: stageNotLocal,
		needs: noNeeds,
	},
	'qa.execute': {
		writes: ['run check', 'run close', 'run finding', 'run gap'],

		input: executeInput,
		check: executeCheck,
		complete: executeComplete,
		run: driveStage,
		harness: stageHarness,
		notLocal: stageNotLocal,
		needs: executeNeeds,
	},
	'factory.build': { input: buildInput, check: buildCheck, complete: buildComplete, subjects: deliverySubjects },
	'factory.fix': { input: fixInput, check: fixCheck, complete: fixComplete, subjects: deliverySubjects },
	'factory.prepare': { input: prepareInput, check: prepareCheck },
	'factory.cleanup': { input: cleanupInput, check: cleanupCheck },
	'assistant.turn': {
		input: turnInput,
		check: turnCheck,
		complete: turnComplete,
		run: driveTurn,
		harness: turnHarness,
		notNow: turnWaits,
	},
}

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
	spent: number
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
const claimEndSteps = [...terminalSteps, 'requeued']
const stepStatus: Record<string, string> = {
	requested: 'open',
	requeued: 'open',
	claimed: 'started',
	result: 'completed',
	failed: 'failed',
	expired: 'expired',
	cancelled: 'stopped',
	wait_ended: 'stopped',
}
// The steps that a work writes about itself. The other steps in work_events are the record steps of its
// subject: the events of an exploration or of a chat turn, written under the work.
export const workSteps = [...Object.keys(stepStatus), 'progress', 'unfenced', 'lease']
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

// The kind of record that the subject of a work type names. The subject of the other types is a marker or an
// asker, which their input names.
const subjectKinds: Record<string, string> = {
	'qa.setup': 'target',
	'qa.plan': 'plan',
	'qa.revise': 'plan',
	'qa.explore': 'plan',
	'qa.follow': 'plan',
	'qa.execute': 'run',
	'factory.build': 'plan',
	'factory.fix': 'plan',
	'oracle.answer': 'plan',
	'oracle.approve': 'plan',
	'oracle.triage': 'plan',
	'oracle.accept': 'run',
	'assistant.turn': 'chat',
}
const inputKinds: Array<[string, string]> = [
	['planId', 'plan'],
	['explorationId', 'exploration'],
	['runId', 'run'],
	['targetId', 'target'],
	['requestId', 'request'],
]

// The subjects of a work write. A work is work:<workId>. Each record that the work is about is
// work:<kind>:<id>, so a page that follows <kind>:<id> refreshes on the work, and a record change of
// <kind>:<id> stays apart from it.
export function workSubjects(body: Pick<WorkBody, 'workId' | 'type' | 'subject' | 'input'>) {
	const input = (body.input ?? {}) as Record<string, unknown>
	const records = [
		...(subjectKinds[body.type] ? [`${subjectKinds[body.type]}:${body.subject}`] : []),
		...inputKinds.flatMap(([field, kind]) => (typeof input[field] === 'string' ? [`${kind}:${input[field]}`] : [])),
	]
	const pages = {
		assistant: ['requests'],
		oracle: ['inbox', ...(body.type === 'oracle.permit' ? ['permissions'] : [])],
	}[workService(body.type)]
	return [...new Set([`work:${body.workId}`, ...records.map((record) => `work:${record}`), ...(pages ?? [])])]
}

const handOffs = ['taken_over', 'released']

function attemptLimit(body: WorkBody, kind: unknown) {
	return workService(body.type) === 'oracle' && kind === 'builtin' ? 1 : body.attempts
}

export function workState(body: WorkBody, events: WorkEvent[], now: Date): WorkState {
	const claims = events.filter((event) => event.step === 'claimed')
	const attempt = claims.length
	const handedOff = events.filter(
		(event) => event.step === 'requeued' && handOffs.includes(event.detail.cause as string)
	).length
	const spent = attempt - handedOff
	const terminal = events.find((event) => terminalSteps.includes(event.step))
	if (terminal) return { state: terminal.step as WorkState['state'], attempt, spent }
	if (
		body.deadlineSeconds !== null &&
		Date.parse(plusSeconds(body.requestedAt, body.deadlineSeconds)) <= now.getTime()
	)
		return { state: 'expired', attempt, spent, pending: 'expire-deadline' }
	const latest = claims.at(-1)
	if (!latest || events.slice(events.indexOf(latest)).some((event) => event.step === 'requeued'))
		return { state: 'requested', attempt, spent }
	const number = latest.detail.claim as number
	// The latest renewal decides. A paused session renews for the period of a person, its next step for
	// the session period.
	const renewed = events
		.filter((event) => event === latest || (event.step === 'progress' && event.detail.claim === number))
		.map((event) => event.detail.expiresAt as string)
		.at(-1)!
	// A lease with a time limit ends its claim at that limit. No report moves the claim past it.
	const limit = events
		.filter((event) => event.step === 'lease' && event.detail.claim === number && event.detail.limitAt)
		.map((event) => event.detail.limitAt as string)
		.sort()[0]
	const expiresAt = limit !== undefined && limit < renewed ? limit : renewed
	const claim = {
		attempt: number,
		consumer: latest.detail.consumer as string,
		kind: latest.detail.kind as string,
		expiresAt,
	}
	if (Date.parse(expiresAt) > now.getTime()) return { state: 'claimed', attempt, spent, claim }
	if (spent < attemptLimit(body, claim.kind)) return { state: 'requested', attempt, spent, claim, pending: 'requeue' }
	return { state: 'expired', attempt, spent, claim, pending: 'expire-claim' }
}

function workEvents(store: Store, workId: string): WorkEvent[] {
	return all<{ at: string; step: string; who: string | null; status: string; detail: string }>(
		store,
		`SELECT at, step, who, status, detail FROM work_events
		WHERE work_id = ? AND step IN (SELECT value FROM json_each(?)) ORDER BY rowid`,
		workId,
		JSON.stringify(workSteps)
	).map((row) => ({ ...row, detail: JSON.parse(row.detail) }))
}

export function stateOfWork(store: Store, workId: string, now = new Date()) {
	return loadWork(store, workId, now).state.state
}

export function loadWork(store: Store, workId: string, now: Date) {
	const row = one<{ sha256: string; body: string }>(store, 'SELECT sha256, body FROM work WHERE work_id = ?', workId)
	requireCondition(row, `Unknown work: ${workId}`)
	const body = JSON.parse(row.body) as WorkBody
	const events = workEvents(store, workId)
	return { body, sha256: row.sha256, events, state: workState(body, events, now) }
}

// Each event of a work goes through here. An event that ends a claim gives back the leases of the work in
// the same transaction: a result, a failure, an expiry, a cancel, and each requeue.
export function addEvent(
	store: Store,
	workId: string,
	event: Omit<WorkEvent, 'at' | 'status'> & { status?: string },
	operationId: string,
	at: string
) {
	const status = event.status ?? stepStatus[event.step]
	if (claimEndSteps.includes(event.step)) releaseLeasesOf(store, workId, event.step, operationId, at)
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
	if (terminalSteps.includes(event.step)) reviseEndLink(store, workId, operationId, at)
	return { at, step: event.step, who: event.who, status, detail: event.detail }
}

// A record step of the subject of a work: an entry of an exploration or of a chat turn. It shares the log of
// the work, so its name must not be a step that the work writes about itself.
export function addRecordEvent(
	store: Store,
	workId: string,
	event: { step: string; who: string | null; status: string; detail: Record<string, unknown> },
	operationId: string,
	at: string
) {
	if (workSteps.includes(event.step)) throw new Error(`${event.step} is a step of the work, not a record step.`)
	return addEvent(store, workId, event, operationId, at)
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

export function openDuplicate(store: Store, type: string, dedupeKey: string | null, now: Date) {
	if (dedupeKey === null) return undefined
	return all<{ work_id: string }>(
		store,
		'SELECT work_id FROM work WHERE dedupe_key = ? AND type = ? ORDER BY rowid',
		dedupeKey,
		type
	)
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
	const duplicate = openDuplicate(store, input.type, checked.dedupeKey, new Date(at))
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
	requireWorkRecordsActive(store, body)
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
): Reply {
	const reply = write(
		store,
		{ actor, command: 'work request', subject: String(input.subject), input },
		(operationId, at, writer) => {
			const { body, recorded } = insertWork(store, operationId, at, writer, input, types)
			const { state } = loadWork(store, body.workId, new Date(at))
			return {
				reply: completed(body.workId, { work: body, state: state.state, recorded }),
				subjects: recorded ? workSubjects(body) : [],
			}
		}
	)
	return { ...reply, data: { ...reply.data, runner: startRunnerOf(store, reply.subject, env) } }
}

type ClaimOf = (
	store: Store,
	body: WorkBody,
	attempt: number,
	at: string
) => { consumer: string; kind: string; claimSeconds: number; harness?: Harness; host?: string }

export function insertClaim(
	store: Store,
	workId: string,
	token: string,
	operationId: string,
	at: string,
	claimOf: ClaimOf
) {
	const work = writePending(store, workId, new Date(at), operationId, at)
	const { state } = work
	requireCondition(
		state.state === 'requested',
		state.state === 'claimed'
			? `Work ${workId} is claimed by ${state.claim!.consumer}.`
			: `Work ${workId} is ${state.state}. Only a requested work can be claimed.`
	)
	const { consumer, kind, claimSeconds, harness, host } = claimOf(store, work.body, state.attempt, at)
	const claim = state.attempt + 1
	const expiresAt = plusSeconds(at, claimSeconds)
	addEvent(
		store,
		workId,
		{
			step: 'claimed',
			who: consumer,
			detail: {
				claim,
				consumer,
				kind,
				tokenSha256: digest(token),
				...(host === undefined ? {} : { hostSha256: digest(host) }),
				claimSeconds,
				expiresAt,
			},
		},
		operationId,
		at
	)
	return {
		reply: completed(workId, {
			workId,
			type: work.body.type,
			subject: work.body.subject,
			consumer,
			...(harness ? { harness } : {}),
			claim,
			expiresAt,
			input: work.body.input,
		}),
		subjects: workSubjects(work.body),
	}
}

function requireBuiltinRoute(store: Store, body: WorkBody) {
	const route = routeOf(store, body.type)
	requireCondition(
		route.consumer === 'builtin',
		`Work ${body.workId} goes to the ${route.consumer} consumer. A built-in claim needs a built-in route.`
	)
	return route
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
			return insertClaim(store, input.workId, token, operationId, at, (store, body) => {
				requireCondition(
					isRouted(body.type),
					`Work type ${body.type} has no route. Core owns the assistant, and only its runner claims it.`
				)
				// Only the session path makes a session claim: it pins the host session and creates the mark record.
				requireCondition(
					kind !== 'session',
					'Only a host session makes a claim of the kind session.',
					'Run checkmate explore next <explorationId> in that session.'
				)
				if (kind === 'builtin') requireBuiltinRoute(store, body)
				const only = kind === 'human' ? undefined : workTypes[body.type]?.sessionOnly?.(store, body)
				requireCondition(!only, only ?? '')
				return {
					consumer: input.consumer,
					kind,
					claimSeconds:
						input.claimSeconds ??
						(kind === 'human' ? humanClaimSecondsOf(store, body.type) : claimSecondsOf(store, body.type)),
				}
			})
		}
	)
	return { ...reply, data: { ...reply.data, token } }
}

export function requireTakeable(type: string) {
	requireCondition(
		workService(type) !== 'oracle',
		`Work type ${type} is a decision. A person does not take it.`,
		'Decide it in Needs you. The decision takes the work.'
	)
	requireCondition(
		isRouted(type),
		`Work type ${type} has no route. Core owns the assistant, and a person does not take it.`
	)
}

export function takeWork(store: Store, actor: string | undefined, input: { workId: string; over?: number }): Reply {
	requireWellFormed(
		input.over === undefined || isInteger(input.over, 1, Number.MAX_SAFE_INTEGER),
		'over must be a whole number of 1 or more.'
	)
	const token = randomBytes(24).toString('base64url')
	const reply = write(
		store,
		{ actor, command: 'work take', subject: input.workId, input },
		(operationId, at, writer) => {
			const { body, state } = writePending(store, input.workId, new Date(at), operationId, at)
			requireTakeable(body.type)
			if (state.state === 'claimed') {
				requireCondition(
					input.over === state.claim!.attempt,
					`Work ${input.workId} is claimed by ${state.claim!.consumer}.`,
					'Load the page again. Then take the work over.'
				)
				requireCondition(
					body.type !== 'qa.execute' || claimLease(store, body.workId, state.claim!.attempt) !== 'granted',
					`Work ${input.workId} is already executing run ${body.subject} with a lease.`,
					`Cancel the work, then run checkmate run resume ${body.subject}.`
				)
				addEvent(
					store,
					input.workId,
					{
						step: 'requeued',
						who: null,
						detail: { claim: state.claim!.attempt, cause: 'taken_over', by: writer },
					},
					operationId,
					at
				)
			}
			return insertClaim(store, input.workId, token, operationId, at, (store, body) => ({
				consumer: writer,
				kind: 'human',
				claimSeconds: humanClaimSecondsOf(store, body.type),
			}))
		}
	)
	return { ...reply, data: { ...reply.data, token } }
}

export function claimBuiltinWork(store: Store, workId: string, startedFor?: number) {
	const token = randomBytes(24).toString('base64url')
	const reply = write(
		store,
		{
			actor: 'checkmate:work',
			command: 'work claim',
			subject: workId,
			input: { workId, kind: 'builtin', attempt: startedFor ?? null },
		},
		(operationId, at) => {
			return insertClaim(store, workId, token, operationId, at, (store, body, attempt, at) => {
				requireCondition(
					startedFor === undefined || startedFor === attempt,
					`Work ${workId} has ${attempt} claims. This runner was started after ${startedFor} claims.`,
					'Checkmate starts a runner for the current attempt.'
				)
				if (!isRouted(body.type)) return coreClaim(store, body, at)
				const route = requireBuiltinRoute(store, body)
				const notLocal = workTypes[body.type]?.notLocal?.(store, body)
				requireCondition(!notLocal, notLocal ?? '')
				const harness = workTypes[body.type]?.harness?.(store, body) ?? route.harness
				return {
					consumer:
						workService(body.type) === 'oracle'
							? `oracle:built-in-ai-${harness}`
							: `${workService(body.type)}:${harness}`,
					kind: 'builtin',
					claimSeconds: route.claimSeconds,
					harness,
				}
			})
		}
	)
	return { ...reply, data: { ...reply.data, token } }
}

// Core runs the work that has no route, such as a chat turn. The rule of its type says when it can run,
// at the time of the claim write.
function coreClaim(store: Store, body: WorkBody, at: string) {
	const type = workTypes[body.type]
	requireCondition(type?.run, `Work type ${body.type} has no route and no built-in consumer in this version.`)
	const waits = type.notNow?.(store, body, new Date(at))
	requireCondition(!waits, waits ?? '')
	const harness = type.harness?.(store, body) ?? 'claude'
	return {
		consumer: `${workService(body.type)}:${harness}`,
		kind: 'builtin',
		claimSeconds: defaultClaimSeconds,
		harness,
	}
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

// The claim that a token was given for, also after the claim has ended.
export function tokenClaim(store: Store, token: string) {
	const event = claimedEvent(store, token)
	return event ? { workId: event.work_id, claim: (JSON.parse(event.detail) as { claim: number }).claim } : undefined
}

export function liveClaim(store: Store, token: string, now = new Date()) {
	const event = claimedEvent(store, token)
	requireCondition(event, 'The claim token is not known.')
	const detail = JSON.parse(event.detail) as {
		claim: number
		consumer: string
		claimSeconds: number
		hostSha256?: string
	}
	const { body, state } = loadWork(store, event.work_id, now)
	requireCondition(
		state.state === 'claimed' && state.claim?.attempt === detail.claim,
		`The claim of ${event.work_id} is not live: ${state.state === 'claimed' ? 'another claim holds the work' : state.state}.`
	)
	return {
		body,
		claim: {
			...state.claim!,
			claimSeconds: detail.claimSeconds,
			tokenSha256: digest(token),
			hostSha256: detail.hostSha256,
		},
	}
}

export function requireClaimNumber(store: Store, token: string, expected: number, at: string) {
	const { body, claim } = liveClaim(store, token, new Date(at))
	requireCondition(
		claim.attempt === expected,
		`This form is for claim ${expected} of ${body.workId}. Claim ${claim.attempt} holds the work now.`,
		'Load the page again. Then send the form again.'
	)
	return body.workId
}

export function guardWorkWrites(store: Store, token: string) {
	store.work = (at) => liveClaim(store, token, new Date(at)).body.workId
}

export function guardWrites(store: Store, env: Env) {
	const token = env.CHECKMATE_WORK
	if (token === undefined) return
	guardWorkWrites(store, token)
	store.authorize = (at, operation) => {
		const { body, claim } = liveClaim(store, token, new Date(at))
		if (body.type === 'assistant.turn') return
		requireCondition(
			workTypes[body.type]?.writes?.includes(operation.command) && ownWrite(store, body, operation),
			`The claim token is for work ${body.workId}. It cannot write ${operation.command} for ${operation.subject}.`
		)
		if (workService(body.type) === 'oracle' && claim.kind === 'builtin')
			requireCondition(operation.actor?.trim() === claim.consumer, `Record this decision as ${claim.consumer}.`)
	}
}

function ownWrite(store: Store, work: WorkBody, operation: WriteTarget) {
	// The Oracle decision checks the exact dedupe key of the wait inside the same write.
	if (workService(work.type) === 'oracle') return true
	const { explorationId, build, instance } = work.input as {
		explorationId?: string
		build?: string
		instance?: string
	}
	if (operation.command === 'log' || operation.command === 'record') {
		if (work.type !== 'qa.plan') return operation.subject === explorationId
		return Boolean(
			one(
				store,
				`SELECT 1 FROM explorations x JOIN operations o ON o.id = x.operation_id
			  WHERE x.exploration_id = ? AND o.work_id = ?`,
				operation.subject,
				work.workId
			)
		)
	}
	if (operation.command === 'explore open') {
		const input = operation.input as { build: string; instance?: string }
		return operation.subject === work.subject && input.build === build && input.instance === instance
	}
	return operation.subject === work.subject
}

// The open work of a QA type for a subject.
export function openQaWork(store: Store, type: string, subject: string, at: string) {
	return openDuplicate(store, type, `${type}:${subject}`, new Date(at))?.body.workId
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

export function reportWork(
	store: Store,
	actor: string | undefined,
	input: NonNullable<Actions['report_work']>,
	seconds?: number,
	finalOracleReport = false
) {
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
			const now = new Date(at)
			const saved = finalOracleReport && tokenClaim(store, input.token)
			if (saved) {
				const { body, events, state } = loadWork(store, saved.workId, now)
				const claim = saved.claim
				const runner = builtinOracleClaim(body, events, claim)
				requireCondition(runner && !oracleReported(events, claim), 'The Oracle work cannot report again.')
				requireCondition(
					items.every((item) => item.kind === 'step' || item.kind === 'usage'),
					'The last Oracle report can only record the worker step and usage.'
				)
				addEvent(
					store,
					body.workId,
					{
						step: 'progress',
						who: runner.who,
						status: 'reported',
						detail: {
							claim,
							seq: input.seq,
							items,
							final: true,
							...(state.claim?.attempt === claim ? { expiresAt: state.claim.expiresAt } : {}),
						},
					},
					operationId,
					at
				)
				return { reply: completed(body.workId, { recorded: true }), subjects: workSubjects(body) }
			}
			const { body, claim } = liveClaim(store, input.token, now)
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
			const expiresAt = plusSeconds(at, seconds ?? claim.claimSeconds)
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
				reply: completed(body.workId, {
					...answer,
					// A lease with a time limit can end the claim before the renewed time.
					expiresAt: loadWork(store, body.workId, new Date(at)).state.claim!.expiresAt,
					recorded: true,
					items: kept,
				}),
				subjects: workSubjects(body),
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
			const reasons = types[body.type].check(store, body, reply, new Date(at))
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
			const extra = types[body.type].complete?.(store, body, reply, operationId, at) ?? {}
			const detail = { claim: claim.attempt, tokenSha256: claim.tokenSha256, reply, completed: extra }
			addEvent(store, body.workId, { step: 'result', who: claim.consumer, detail }, operationId, at)
			return {
				reply: completed(body.workId, finishedData(body, detail, true)),
				subjects: [...workSubjects(body), ...(types[body.type].subjects?.(body) ?? [])],
				after: () => resultLinks(store, body, extra, operationId, at),
			}
		}
	)
}

// detail is what a built-in consumer knows about the failure. It goes to the failed step of the work type.
export function recordWorkFailure(
	store: Store,
	body: WorkBody,
	claim: ReturnType<typeof liveClaim>['claim'],
	cause: (typeof failCauses)[number],
	reasons: string[],
	operationId: string,
	at: string,
	detail: Record<string, unknown> = {}
) {
	addEvent(
		store,
		body.workId,
		{
			step: 'failed',
			who: claim.consumer,
			detail: { claim: claim.attempt, tokenSha256: claim.tokenSha256, cause, reasons },
		},
		operationId,
		at
	)
	workTypes[body.type]?.failed?.(store, body, operationId, at, reasons, detail)
}

export function failWork(
	store: Store,
	actor: string | undefined,
	input: NonNullable<Actions['fail_work']>,
	detail: Record<string, unknown> = {}
) {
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
			recordWorkFailure(store, body, claim, cause, input.reasons, operationId, at, detail)
			return {
				reply: completed(body.workId, {
					workId: body.workId,
					state: 'failed',
					failure: { cause, reasons: input.reasons },
					recorded: true,
				}),
				subjects: workSubjects(body),
			}
		}
	)
}

function releasedOfToken(store: Store, token: string) {
	const event = claimedEvent(store, token)
	if (!event) return undefined
	const { claim } = JSON.parse(event.detail) as { claim: number }
	const released = one(
		store,
		`SELECT 1 FROM work_events WHERE work_id = ? AND step = 'requeued'
			AND detail ->> '$.cause' = 'released' AND detail ->> '$.claim' = ?`,
		event.work_id,
		claim
	)
	return released ? event.work_id : undefined
}

export function releaseWork(store: Store, actor: string | undefined, input: { token: string; reason?: string }) {
	const reason = input.reason?.trim() || null
	requireWellFormed(
		reason === null || (!/[\r\n]/.test(reason) && reason.length <= 500),
		'A release reason is one line of at most 500 characters.'
	)
	const workId = tokenWork(store, input.token)
	return write(
		store,
		{ actor, command: 'work release', subject: workId ?? 'work', input: { reason } },
		(operationId, at) => {
			const released = releasedOfToken(store, input.token)
			if (released)
				return {
					reply: completed(released, { workId: released, state: 'requested', recorded: false }),
					subjects: [],
				}
			const { body, claim } = liveClaim(store, input.token, new Date(at))
			if (body.type === 'qa.execute') {
				insertCancel(store, operationId, at, claim.consumer, {
					workId: body.workId,
					reason: reason ?? 'The tester released the claim.',
				})
				return {
					reply: completed(body.workId, { workId: body.workId, state: 'cancelled', recorded: true }),
					subjects: workSubjects(body),
				}
			}
			addEvent(
				store,
				body.workId,
				{
					step: 'requeued',
					who: claim.consumer,
					detail: { claim: claim.attempt, cause: 'released', by: claim.consumer, reason },
				},
				operationId,
				at
			)
			return {
				reply: completed(body.workId, { workId: body.workId, state: 'requested', recorded: true }),
				subjects: workSubjects(body),
			}
		}
	)
}

export function insertCancel(
	store: Store,
	operationId: string,
	at: string,
	writer: string,
	input: NonNullable<Actions['cancel_work']>
) {
	const { body, state } = loadWork(store, input.workId, new Date(at))
	if (state.state === 'cancelled') return { body, claim: null, recorded: false }
	requireCondition(
		!terminalSteps.includes(state.state),
		`Work ${body.workId} is ${state.state}. Only a work that is not finished can be cancelled.`
	)
	const claim = state.state === 'claimed' ? state.claim!.attempt : null
	const oracleFallback =
		workService(body.type) === 'oracle' && state.state === 'claimed' && state.claim!.kind === 'builtin'
	addEvent(
		store,
		body.workId,
		{
			step: 'cancelled',
			who: writer,
			detail: { reason: input.reason, claim, ...(oracleFallback ? { oracleFallback } : {}) },
		},
		operationId,
		at
	)
	if (Object.hasOwn(workTypes, body.type))
		workTypes[body.type].cancelled?.(store, body, operationId, at, writer, input.reason)
	return { body, claim, recorded: true }
}

// A person frees the target of a host session that cannot confirm that its agents ended.
export function unfenceWork(store: Store, actor: string | undefined, workId: string, reason: string) {
	requireText(reason, 'unfence reason')
	const fences = openFences(store, workId)
	requireCondition(fences.length, `Work ${workId} has no fenced session claim.`)
	for (const fence of fences) unfence(store, actor, fence, 'person', reason)
	return completed(workId, { workId, claims: fences.map((fence) => fence.claim) })
}

export function cancelWork(store: Store, actor: string | undefined, input: NonNullable<Actions['cancel_work']>) {
	requireText(input.reason, 'cancel reason')
	return write(store, { actor, command: 'work cancel', subject: input.workId, input }, (operationId, at, writer) => {
		const { body, claim, recorded } = insertCancel(store, operationId, at, writer, input)
		if (!recorded)
			return {
				reply: completed(body.workId, { workId: body.workId, state: 'cancelled', recorded: false }),
				subjects: [],
			}
		return {
			reply: completed(body.workId, { workId: body.workId, state: 'cancelled', claim, recorded: true }),
			subjects: workSubjects(body),
		}
	})
}

function writeCancelled(
	store: Store,
	workId: string,
	state: WorkState,
	operationId: string,
	at: string,
	who: string,
	reason: string
) {
	const claim = state.state === 'claimed' ? state.claim!.attempt : null
	addEvent(store, workId, { step: 'cancelled', who, detail: { reason, claim } }, operationId, at)
	return claim
}

export function withdrawWork(
	store: Store,
	workId: string,
	operationId: string,
	at: string,
	actor: string,
	reason: string
) {
	const { body, state } = writePending(store, workId, new Date(at), operationId, at)
	if (terminalSteps.includes(state.state)) return null
	writeCancelled(store, workId, state, operationId, at, actor, reason)
	return { workId, subject: body.subject }
}

function requireRoutedDecision(store: Store, type: string, claim: WorkClaim) {
	if (!guardedTypes.includes(type) || claim.kind === 'human') return
	const route = routeOf(store, type)
	requireCondition(
		route.consumer === claim.kind && (route.consumer !== 'external' || route.name === claim.consumer),
		`${type} is guarded. Its route is ${route.consumer}, so ${claim.consumer} cannot decide it.`,
		`Give ${type} its own route in Settings > Services, or decide with no claim token, as a person.`
	)
}

export type Wait = { type: string; key: string }

export function waitOf(type: string, ...identity: Array<string | number>): Wait {
	return { type, key: `${type}:${digest(canonical(identity))}` }
}

export function requireDecisionClaim(store: Store, at: string, wait: Wait) {
	const under = store.work?.(at)
	if (under === undefined) return
	const held = loadWork(store, under, new Date(at))
	if (held.body.type === 'assistant.turn') return
	if (held.body.type === wait.type && held.body.dedupeKey === wait.key) {
		const claim = held.state.claim!
		requireRoutedDecision(store, wait.type, claim)
		return claim
	}
	throw new Refusal(
		'prohibited',
		`The claim token is for work ${under}. It cannot decide another wait.`,
		'Claim the work of this decision, or decide with no claim token.'
	)
}

export function decideWait(store: Store, operationId: string, at: string, actor: string, command: string, wait: Wait) {
	requireDecisionClaim(store, at, wait)
	const work = latestWork(store, wait, new Date(at))
	if (work?.state === 'requested' || work?.state === 'claimed')
		return decideWork(store, work.workId, operationId, at, actor, { command })
}

export function decideWork(
	store: Store,
	workId: string,
	operationId: string,
	at: string,
	actor: string,
	reply: unknown
) {
	const { body, events, state } = writePending(store, workId, new Date(at), operationId, at)
	requireCondition(
		state.state === 'requested' || state.state === 'claimed',
		`Work ${workId} is ${state.state}. Only an open work takes a decision.`
	)
	if (store.work?.(at) === workId) {
		requireRoutedDecision(store, body.type, state.claim!)
		const claimed = events.findLast((event) => event.step === 'claimed')!
		const detail = { claim: state.claim!.attempt, tokenSha256: claimed.detail.tokenSha256, reply, completed: {} }
		addEvent(store, workId, { step: 'result', who: state.claim!.consumer, detail }, operationId, at)
		return { workId, subject: body.subject }
	}
	if (state.state === 'claimed')
		addEvent(
			store,
			workId,
			{ step: 'requeued', who: null, detail: { claim: state.claim!.attempt, cause: 'taken_over', by: actor } },
			operationId,
			at
		)
	const claim = state.attempt + 1
	addEvent(
		store,
		workId,
		{
			step: 'claimed',
			who: actor,
			detail: { claim, consumer: actor, kind: 'human', tokenSha256: null, claimSeconds: 0, expiresAt: at },
		},
		operationId,
		at
	)
	addEvent(
		store,
		workId,
		{ step: 'result', who: actor, detail: { claim, tokenSha256: null, reply, completed: {} } },
		operationId,
		at
	)
	return { workId, subject: body.subject }
}

export type OpenWork = {
	workId: string
	type: string
	subject: string
	dedupeKey: string | null
	input: unknown
	requestedAt: string
	claim: WorkClaim | null
}

export function openWork(store: Store, service: string, now = new Date()): OpenWork[] {
	return unfinishedWork(store, service)
		.map((workId) => loadWork(store, workId, now))
		.filter(({ state }) => state.state === 'requested' || state.state === 'claimed')
		.map(({ body, state }) => ({
			workId: body.workId,
			type: body.type,
			subject: body.subject,
			dedupeKey: body.dedupeKey,
			input: body.input,
			requestedAt: body.requestedAt,
			claim: state.state === 'claimed' ? state.claim! : null,
		}))
}

// The ID of the latest work of a wait. It reads no body, so a work that cannot be read still names its ID.
export function waitWorkId(store: Store, wait: Wait) {
	return (
		one<{ work_id: string }>(
			store,
			'SELECT work_id FROM work WHERE dedupe_key = ? AND type = ? ORDER BY rowid DESC LIMIT 1',
			wait.key,
			wait.type
		)?.work_id ?? null
	)
}

export function latestWork(store: Store, wait: Wait, now = new Date()) {
	const workId = waitWorkId(store, wait)
	if (!workId) return undefined
	const { events, state } = loadWork(store, workId, now)
	const failed = events.find((event) => event.step === 'failed')
	const cancelled = events.find((event) => event.step === 'cancelled' && event.detail.oracleFallback === true)
	return {
		workId,
		state: state.state,
		claim: state.state === 'claimed' ? state.claim! : null,
		failure: failed
			? { by: failed.who, reasons: failed.detail.reasons as string[] }
			: cancelled
				? { by: cancelled.who, reasons: [String(cancelled.detail.reason)] }
				: null,
		waitEnded: events.some((event) => event.step === 'wait_ended'),
	}
}

export type KeptWork = {
	workId: string
	type: string
	subject: string
	dedupeKey: string
	state: WorkState['state'] | 'unreadable'
	input: unknown
}

const keptWhere = `type IN (SELECT value FROM json_each(?)) AND dedupe_key IS NOT NULL
	AND NOT EXISTS (SELECT 1 FROM work_events e WHERE e.work_id = w.work_id
		AND (e.step IN ('result', 'wait_ended') OR (e.step = 'cancelled' AND coalesce(e.detail ->> '$.oracleFallback', 0) = 0)))`

// The kept work of these types. With plan IDs, only the readable work whose input names one of the plans.
export function keptWork(store: Store, types: string[], now: Date, planIds?: string[]): KeptWork[] {
	const plans = planIds ? JSON.stringify(planIds) : null
	return all<{ work_id: string; type: string; subject: string; dedupe_key: string }>(
		store,
		`SELECT work_id, type, subject, dedupe_key FROM work w WHERE ${keptWhere}
			AND (? IS NULL OR (json_valid(body) AND body ->> '$.input.planId' IN (SELECT value FROM json_each(?))))
			ORDER BY rowid`,
		JSON.stringify(types),
		plans,
		plans
	).map((row) => {
		const kept = { workId: row.work_id, type: row.type, subject: row.subject, dedupeKey: row.dedupe_key }
		try {
			const { body, state } = loadWork(store, row.work_id, now)
			return { ...kept, state: state.state, input: body.input }
		} catch {
			return { ...kept, state: 'unreadable' as const, input: null }
		}
	})
}

// The keys of these that kept work of these types holds. It reads no body, so unreadable work holds its key too.
export function heldKeys(store: Store, types: string[], keys: string[]) {
	return new Set(
		all<{ dedupe_key: string }>(
			store,
			`SELECT dedupe_key FROM work w WHERE ${keptWhere} AND dedupe_key IN (SELECT value FROM json_each(?))`,
			JSON.stringify(types),
			JSON.stringify(keys)
		).map((row) => row.dedupe_key)
	)
}

export function endWait(store: Store, workId: string, operationId: string, at: string) {
	addEvent(store, workId, { step: 'wait_ended', who: null, detail: {} }, operationId, at)
}

const unfinishedWhere = `NOT EXISTS (SELECT 1 FROM work_events e
	WHERE e.work_id = w.work_id AND e.step IN ('result', 'failed', 'expired', 'cancelled'))`

function unfinishedWork(store: Store, service?: string) {
	const unfinished = `${unfinishedWhere} ORDER BY rowid`
	const rows =
		service === undefined
			? all<{ work_id: string }>(store, `SELECT work_id FROM work w WHERE ${unfinished}`)
			: all<{ work_id: string }>(
					store,
					`SELECT work_id FROM work w WHERE type BETWEEN ? AND ? AND ${unfinished}`,
					`${service}.`,
					`${service}/`
				)
	return rows.map((row) => row.work_id)
}

function readableWork(store: Store, workId: string, now: Date) {
	try {
		return [loadWork(store, workId, now)]
	} catch {
		return []
	}
}

function pendingWork(store: Store, now: Date, service?: string) {
	return unfinishedWork(store, service)
		.flatMap((workId) => readableWork(store, workId, now))
		.filter((work) => work.state.pending)
		.map((work) => work.body)
}

export function settlePending(store: Store, operationId: string, at: string, service?: string) {
	const pending = pendingWork(store, new Date(at), service)
	for (const body of pending) writePending(store, body.workId, new Date(at), operationId, at)
	return pending
}

export function settleWork(store: Store, actor = 'checkmate:work') {
	if (!pendingWork(store, new Date()).length) return 0
	const reply = write(store, { actor, command: 'work settle', subject: 'work', input: {} }, (operationId, at) => {
		const settled = settlePending(store, operationId, at)
		return {
			reply: completed('work', { settled: settled.map((body) => body.workId) }),
			subjects: [...new Set(settled.flatMap(workSubjects))],
		}
	})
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
		spent: state.spent,
		claim: state.state === 'claimed' ? state.claim : null,
		pending: state.pending ?? null,
		runner: runnerOf(store.workspace, workId, state),
		hostSession: hostSessionState(store, workId, now),
		link: linkOfWork(store, workId) ?? null,
		events: events.map(shownEvent),
		leases: workLeases(store, workId),
	})
}

type UsageItem = { observedModels?: string[]; costUsd?: number; costPartial?: boolean; modelFallback?: string }

// The usage that the consumer reported in the progress of a work, joined over its calls.
export function workUsage(store: Store, workId: string) {
	const items = all<{ item: string }>(
		store,
		`SELECT i.value AS item FROM work_events e, json_each(e.detail, '$.items') i
			WHERE e.work_id = ? AND e.step = 'progress' AND i.value ->> '$.kind' = 'usage' ORDER BY e.rowid, i.key`,
		workId
	).map((row) => JSON.parse(row.item) as UsageItem)
	const fallback = items.findLast((item) => item.modelFallback)?.modelFallback
	return { ...usageOf(items), ...(fallback ? { modelFallback: fallback } : {}) }
}

// The reply of a wait on a work that has ended, or undefined while it is open.
function endedWorkReply(store: Store, workId: string, now = new Date()): Reply | undefined {
	const { body, events, state } = loadWork(store, workId, now)
	const data = { workId, type: body.type, subject: body.subject, state: state.state }
	if (state.state === 'result') {
		const detail = events.find((event) => event.step === 'result')!.detail as {
			reply: { reasons?: unknown } | null
			completed: Record<string, unknown>
		}
		const reasons = Array.isArray(detail.completed.notReady)
			? detail.completed.notReady
			: Array.isArray(detail.reply?.reasons)
				? detail.reply.reasons
				: Array.isArray(detail.completed.unchecked)
					? detail.completed.unchecked
					: []
		return {
			...completed(workId, { ...data, ...detail.completed, ...workUsage(store, workId) }),
			reasons: reasons as string[],
		}
	}
	if (state.state === 'failed') {
		const failed = events.find((event) => event.step === 'failed')!.detail as { cause: string; reasons: string[] }
		return {
			status: failed.cause === 'deadline' ? 'interrupted' : 'operational_error',
			subject: workId,
			reasons: failed.reasons,
			data: { ...data, cause: failed.cause, ...workUsage(store, workId) },
		}
	}
	if (state.state === 'cancelled') {
		const cancelled = events.find((event) => event.step === 'cancelled')!
		return {
			status: 'interrupted',
			subject: workId,
			reasons: [`${cancelled.who ?? 'A person'} cancelled work ${workId}: ${String(cancelled.detail.reason)}`],
			data: { ...data, ...workUsage(store, workId) },
		}
	}
	if (state.state === 'expired') {
		const consumer = state.claim?.consumer ?? events.findLast((event) => event.step === 'claimed')?.who
		return {
			status: 'interrupted',
			subject: workId,
			reasons: [
				consumer
					? `Work ${workId} expired: the claim of ${consumer} ended with no result.`
					: `Work ${workId} expired before a consumer claimed it.`,
			],
			data: { ...data, ...workUsage(store, workId) },
		}
	}
	return undefined
}

// The reply of a wait on a work whose runner stopped before it claimed. No wait ends this state.
function strandedWorkReply(store: Store, workId: string): Reply | undefined {
	const { body, state } = loadWork(store, workId, new Date())
	const runner = runnerOf(store.workspace, workId, state)
	if (runner?.state !== 'stranded') return undefined
	return {
		status: 'operational_error',
		subject: workId,
		reasons: [strandedText(workId)],
		hint: `Run ${runner.recovery}.`,
		data: { workId, type: body.type, subject: body.subject, state: state.state, runner: runner.state },
	}
}

function runningWorkReply(store: Store, workId: string, seconds: number): Reply {
	const { body, state } = loadWork(store, workId, new Date())
	return {
		status: 'running',
		subject: workId,
		reasons: [`Work ${workId} is ${state.state} after ${seconds} seconds.`],
		hint: `Run checkmate work wait ${workId} again.`,
		data: { workId, type: body.type, subject: body.subject, state: state.state, ...workUsage(store, workId) },
	}
}

// The runner ends the processes of a claim after it stores the end of the claim. A wait gives the end
// when they are gone, so that the next request is not refused for them. It gives a live runner this long.
// Then the wait ends them itself: their runner is gone.
const processEndMilliseconds = 10000

export type WaitClock = { until: number; endedAt?: number }

// One read of a wait: the reply when the wait is over, else undefined. A wait is over at an end of the
// work, at a stranded runner, and at its time limit. At an end, it stores an expiry that only the clock
// knows.
export function readWait(store: Store, workId: string, seconds: number, clock: WaitClock): Reply | undefined {
	const now = Date.now()
	if (!endedWorkReply(store, workId))
		return (
			strandedWorkReply(store, workId) ??
			(now >= clock.until ? runningWorkReply(store, workId, seconds) : undefined)
		)
	if (clock.endedAt === undefined) settleWork(store)
	clock.endedAt ??= now
	if (!hasOwnedProcesses(store, workId)) return endedWorkReply(store, workId)
	if (now < Math.min(clock.until, clock.endedAt + processEndMilliseconds)) return undefined
	endLostProcesses(store, workId)
	return endedWorkReply(store, workId)
}

export function waitWork(store: Store, workId: string, seconds: number): Reply {
	const clock = { until: Date.now() + seconds * 1000 }
	for (;;) {
		const reply = readWait(store, workId, seconds, clock)
		if (reply) return reply
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
	}
}

export function checkWork(store: Store, workId: string, reply: unknown, types: WorkTypes = workTypes) {
	const now = new Date()
	const { body } = loadWork(store, workId, now)
	if (!Object.hasOwn(types, body.type)) return { known: false, reasons: [] }
	try {
		return { known: true, reasons: types[body.type].check(store, body, reply, now) }
	} catch (error) {
		return { known: true, reasons: [error instanceof Error ? error.message : String(error)] }
	}
}

export type WorkDetail = ReturnType<typeof workDetail>

// A test in a host session goes to that session, whatever the QA route names.
function shownRoute(
	store: Store,
	body: WorkBody
): Route | { key: string; consumer: 'session'; claimSeconds: number; harness?: never; name?: never } | null {
	if (!isRouted(body.type)) return null
	if (workTypes[body.type]?.sessionOnly?.(store, body))
		return { key: 'qa', consumer: 'session', claimSeconds: sessionSecondsOf(store) }
	return routeOf(store, body.type)
}

export function workDetail(store: Store, workId: string, now = new Date()) {
	const { body, events, state } = loadWork(store, workId, now)
	const live = state.state === 'claimed' ? state.claim! : null
	const claimed = live && events.find((event) => event.step === 'claimed' && event.detail.claim === live.attempt)
	const reports = live
		? events.filter((event) => event.step === 'progress' && event.detail.claim === live.attempt)
		: []
	const route = shownRoute(store, body)
	const kind = events.findLast((event) => event.step === 'claimed')?.detail.kind ?? route?.consumer
	return {
		work: body,
		state: state.state,
		attempt: state.attempt,
		spent: state.spent,
		attemptLimit: attemptLimit(body, kind),
		earlierRunner: earlierRunner(store.workspace, workId, state),
		route,
		claim: live && {
			...live,
			claimedAt: claimed!.at,
			claimSeconds: claimed!.detail.claimSeconds as number,
		},
		runner: runnerOf(store.workspace, workId, state),
		hostSession: hostSessionState(store, workId, now),
		link: linkOfWork(store, workId) ?? null,
		events: events.map(shownEvent),
		lastReport: reports.at(-1)?.at ?? null,
		nextSeq: Math.max(0, ...reports.map((event) => event.detail.seq as number)) + 1,
	}
}

// The state of the host session of a work, so that a person tells a paused session, a silent one, an expired
// one, and a fenced one apart. Null when no session claim is live or fenced.
export type HostSession = { state: 'paused' | 'silent' | 'expired' | 'fenced'; since: string; text: string }

export function hostSessionState(store: Store, workId: string, now = new Date()): HostSession | null {
	const fence = openFences(store, workId).at(-1)
	if (fence) {
		const until = plusSeconds(fence.endedAt, fence.seconds)
		return {
			state: fence.cause === 'expired' ? 'expired' : 'fenced',
			since: fence.endedAt,
			text: `The session claim ended: ${fence.cause}. Its leases stay held until the host session confirms that its agents ended, or until ${until}. To free them now: checkmate work unfence ${workId} --reason "<why>".`,
		}
	}
	const { body, events, state } = loadWork(store, workId, now)
	if (state.claim?.kind !== 'session') return null
	if (state.state !== 'claimed')
		return {
			state: 'expired',
			since: state.claim.expiresAt,
			text: `The host session made no call before ${state.claim.expiresAt}. The claim is expired.`,
		}
	if (workTypes[body.type]?.paused?.(store, body))
		return {
			state: 'paused',
			since: events.at(-1)!.at,
			text: `Paused. The test waits for the oracle. The claim runs until ${state.claim.expiresAt}.`,
		}
	return {
		state: 'silent',
		since: events.at(-1)!.at,
		text: `The host session made its last call at ${events.at(-1)!.at}. The claim expires at ${state.claim.expiresAt} unless it calls again.`,
	}
}

export function openWorkDetails(store: Store, now = new Date()) {
	const open = unfinishedWork(store)
		.flatMap((workId) => readableWork(store, workId, now))
		.filter(({ state }) => state.state === 'requested' || state.state === 'claimed')
	return {
		decisions: open.filter(({ body }) => workService(body.type) === 'oracle').length,
		open: open
			.filter(({ body }) => workService(body.type) !== 'oracle')
			.map(({ body }) => workDetail(store, body.workId, now)),
	}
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
				lease: claim ? claimLease(store, workId, claim.attempt) : null,
				requestedAt: body.requestedAt,
				runner: runnerOf(store.workspace, workId, state)?.state ?? null,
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

// The first requested work that a consumer can claim. The HTTP route gives which types it owns.
export function nextWork(
	store: Store,
	filter: NonNullable<Actions['next_work']>,
	now = new Date(),
	owns: (type: string) => boolean = () => true,
	types: WorkTypes = workTypes
) {
	if (filter.service !== undefined) requireChoice(filter.service, workServices, 'service')
	const found = listed(store, unfinishedWork(store), now).find(
		({ row, body }) =>
			row.state === 'requested' &&
			// No consumer claims a type that has no route, such as a chat turn.
			isRouted(row.type) &&
			owns(row.type) &&
			!types[row.type]?.sessionOnly?.(store, body) &&
			(filter.service === undefined || workService(row.type) === filter.service) &&
			(!filter.types?.length || filter.types.includes(row.type))
	)
	return found ? { ...found.row, input: found.body.input } : null
}

const strandedSeconds = 30
const ownedRefreshTicks = 2
const ownerOfName = 'CHECKMATE_OWNER_OF'

function runnersFolder(workspace: string) {
	return join(workspace, '.checkmate', 'runtime', 'runners')
}

function markerPath(workspace: string, workId: string, attempt: number) {
	return join(runnersFolder(workspace), `${workId}.${attempt}`)
}

function processAlive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

export type RunnerState = {
	attempt: number
	pid: number | null
	startedAt: string
	state: 'starting' | 'stranded'
	recovery: string
}

export function runnerOf(workspace: string, workId: string, state: WorkState): RunnerState | null {
	if (state.state !== 'requested') return null
	const path = markerPath(workspace, workId, state.attempt)
	const file = statSync(path, { throwIfNoEntry: false })
	if (!file) return null
	let pid: number | null = null
	try {
		pid = (JSON.parse(readFileSync(path, 'utf8')) as { pid: number }).pid
	} catch {}
	const old = Date.now() - file.mtimeMs > strandedSeconds * 1000
	const stranded = pid === null ? old : !processAlive(pid)
	return {
		attempt: state.attempt,
		pid,
		startedAt: file.mtime.toISOString(),
		state: stranded ? 'stranded' : 'starting',
		recovery: `checkmate work run ${workId}`,
	}
}

function markerPid(path: string) {
	try {
		return (JSON.parse(readFileSync(path, 'utf8')) as { pid: number }).pid
	} catch {
		return null
	}
}

export function earlierRunner(workspace: string, workId: string, state: WorkState) {
	const before = state.state === 'claimed' ? state.claim!.attempt - 1 : state.attempt
	let names: string[]
	try {
		names = readdirSync(runnersFolder(workspace))
	} catch {
		return null
	}
	for (const name of names) {
		const [id, attempt] = name.split('.')
		if (id !== workId || !/^[0-9]+$/.test(attempt ?? '') || Number(attempt) >= before) continue
		const pid = markerPid(join(runnersFolder(workspace), name))
		if (pid !== null && processAlive(pid)) return pid
	}
	return null
}

export function earlierRunnerText(workId: string, pid: number) {
	return `The runner of an earlier claim of ${workId} still runs (process ${pid}). It can still act on the target until it ends.`
}

// Takes the right to start the runner of one attempt. Only one process gets it.
export function reserveRunner(workspace: string, workId: string, attempt: number) {
	mkdirSync(runnersFolder(workspace), { recursive: true })
	try {
		closeSync(openSync(markerPath(workspace, workId, attempt), 'wx'))
		return true
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST') return false
		throw error
	}
}

export function releaseRunner(workspace: string, workId: string, attempt: number) {
	rmSync(markerPath(workspace, workId, attempt), { force: true })
}

// Starts the runner of one attempt. A requester that reserved the runner in its request transaction
// passes reserved, so the runner always starts in the environment of the requester.
export function startWorkRunner(workspace: string, workId: string, attempt: number, env: Env, reserved = false) {
	if (!reserved && !reserveRunner(workspace, workId, attempt)) return false
	const marker = markerPath(workspace, workId, attempt)
	try {
		const folder = join(workspace, '.checkmate', 'tmp')
		mkdirSync(folder, { recursive: true })
		const log = openSync(join(folder, `work-${workId}.log`), 'a')
		try {
			const child = spawn(
				process.execPath,
				[checkmateScript(), 'work', 'run', workId, '--attempt', String(attempt), '--workspace', workspace],
				{
					cwd: workspace,
					// The runner gets the owner mark of its claim at its start, so the runner is a proven
					// process of the claim too.
					env: {
						...env,
						CHECKMATE_WORK: undefined,
						[ownerName]: randomBytes(16).toString('hex'),
						[ownerOfName]: `${workId}.${attempt}`,
					},
					detached: true,
					stdio: ['ignore', log, log],
				}
			)
			// A requester that could not start its runner keeps the reservation. So no other process starts
			// the runner in another environment: the work is stranded, and a person runs it.
			child.once('error', () => reserved || rmSync(marker, { force: true }))
			if (child.pid !== undefined) writeFileSync(marker, JSON.stringify({ pid: child.pid }))
			child.unref()
		} finally {
			closeSync(log)
		}
	} catch (error) {
		if (!reserved) rmSync(marker, { force: true })
		throw error
	}
	return true
}

function builtinState(store: Store, workId: string, now: Date) {
	const { body, state } = loadWork(store, workId, now)
	if (state.state !== 'requested') return undefined
	if (!isRouted(body.type)) {
		const type = workTypes[body.type]
		return type?.run && !type.notNow?.(store, body, now) ? state : undefined
	}
	if (workTypes[body.type]?.notLocal?.(store, body)) return undefined
	return routeOf(store, body.type).consumer === 'builtin' ? state : undefined
}

// Links and Oracle waits request work inside a record write without reserving a runner.
// The process that made the write can start them after commit. The UI also dispatches Oracle work.
export function startDeferredRunners(store: Store, env: Env) {
	const launch = linkEnv(env)
	const rows = all<{ work_id: string }>(
		store,
		`SELECT DISTINCT w.work_id FROM work_links l JOIN work w ON w.work_id = l.work_id WHERE ${unfinishedWhere}`
	)
	for (const row of rows) startRunnerOf(store, row.work_id, launch)
	if (!liveUi(store.workspace)) dispatchWork(store, launch, false, 'oracle')
}

export function startRunnerOf(store: Store, workId: string, env: Env, reserved = false) {
	const state = builtinState(store, workId, new Date())
	if (state === undefined) return null
	const earlier = earlierRunner(store.workspace, workId, state)
	if (earlier !== null) return `waiting: ${earlierRunnerText(workId, earlier)}`
	try {
		return startWorkRunner(store.workspace, workId, state.attempt, env, reserved) ? 'started' : 'running'
	} catch (error) {
		// A reserved runner keeps its reservation, so no other process starts it. A person starts it.
		const next = reserved
			? `Run checkmate work run ${workId}.`
			: 'The next work command or the review UI starts it.'
		return `not started: ${(error as Error).message}. ${next}`
	}
}

// Starts the runners of the work that is due. A chat turn runs in the environment of the review UI, so only
// the review UI passes turns.
export function dispatchWork(store: Store, env: Env, turns = false, service?: string) {
	const started: string[] = []
	const failed: string[] = []
	const stranded: string[] = []
	const now = new Date()
	for (const workId of unfinishedWork(store, service)) {
		const [work] = readableWork(store, workId, now)
		if (!work || (!turns && !isRouted(work.body.type))) continue
		const runner = startRunnerOf(store, workId, env)
		if (runner === 'started') started.push(workId)
		else if (runner?.startsWith('not started')) failed.push(`${workId}: ${runner}`)
		else if (runner === 'running' && isStranded(store, workId)) stranded.push(workId)
	}
	return { started, failed, stranded }
}

function isStranded(store: Store, workId: string) {
	return runnerOf(store.workspace, workId, loadWork(store, workId, new Date()).state)?.state === 'stranded'
}

export function strandedText(workId: string) {
	return `Work ${workId} waits: its runner stopped before it claimed. Run checkmate work run ${workId}.`
}

function ownedFolder(workspace: string) {
	return join(workspace, '.checkmate', 'runtime', 'owned')
}

// Whether a claim has ended for good: the work has a stored end, a stored requeue, or a later claim.
// An expiry that only the clock shows is no end: a report that holds the write lock can still renew the
// claim. settleWork stores the expiry under the write lock. Undefined when the work never had the claim.
function claimEnded(store: Store, workId: string, claim: number) {
	if (!one(store, 'SELECT 1 FROM work WHERE work_id = ?', workId)) return undefined
	const { state, events } = loadWork(store, workId, new Date())
	const claims = events.filter((event) => event.step === 'claimed').map((event) => event.detail.claim as number)
	if (!claims.includes(claim)) return undefined
	if (claim !== claims.at(-1)) return true
	return state.pending === undefined && state.state !== 'claimed'
}

function builtinOracleClaim(body: WorkBody, events: WorkEvent[], claim: number) {
	if (workService(body.type) !== 'oracle') return undefined
	return events.find(
		(event) => event.step === 'claimed' && event.detail.claim === claim && event.detail.kind === 'builtin'
	)
}

function oracleReported(events: WorkEvent[], claim: number) {
	return events.some(
		(event) => event.step === 'progress' && event.detail.claim === claim && event.detail.final === true
	)
}

function oracleReporting(store: Store, workId: string, claim: number) {
	const now = new Date()
	const { body, events } = loadWork(store, workId, now)
	if (!builtinOracleClaim(body, events, claim)) return false
	const decision = events.find((event) => event.step === 'result' && Number(event.detail.claim) >= claim)
	return decision && now.getTime() < Date.parse(decision.at) + 30_000 && !oracleReported(events, claim)
}

export type ClaimProcesses = Ended & {
	workId: string
	claim: number
	// Set when the record names a claim that never existed. Checkmate leaves such a record.
	stray?: string
}

// The one function that ends the processes of a claim. It ends nothing until the exact claim has a
// stored end. Each caller goes through it: the runner of the claim, a stop, a start, the review UI, and
// checkmate work recover.
export function endClaimProcesses(store: Store, workId: string, claim: number, runnerFinished = false): ClaimProcesses {
	const none = { workId, claim, left: [], unproven: [] }
	const ended = claimEnded(store, workId, claim)
	if (ended === undefined)
		return { ...none, stray: `The record names claim ${claim} of work ${workId}, which does not exist.` }
	if (!ended) return none
	if (!runnerFinished && oracleReporting(store, workId, claim)) return none
	const keep = openFences(store, workId).some((fence) => fence.claim === claim)
	const file = join(ownedFolder(store.workspace), `${workId}.${claim}`)
	return { ...none, ...endOwned(file, undefined, undefined, keep) }
}

// A claim of a host session that ended with no result of the session: a cancel, an expiry, or a take-over.
// The agents of the host can still act on the target, so the leases of the claim stay held, and the record
// of its mark stays for the next step of that session. The fence ends with an unfenced event: the session
// confirms that its marked processes are gone, one more session period passes with no marked process, or
// a person frees it. A result or a failure of the session is its own statement that the phase ended.
export type Fence = { workId: string; claim: number; cause: string; endedAt: string; seconds: number }

export function openFences(store: Store, workId?: string): Fence[] {
	const claims = all<{ work_id: string; detail: string }>(
		store,
		`SELECT work_id, detail FROM work_events WHERE step = 'claimed' AND detail ->> '$.kind' = 'session'
			AND (? IS NULL OR work_id = ?) ORDER BY rowid`,
		workId ?? null,
		workId ?? null
	)
	return claims.flatMap((row) => {
		const detail = JSON.parse(row.detail) as { claim: number; claimSeconds: number }
		const events = workEvents(store, row.work_id)
		const start = events.findIndex((event) => event.step === 'claimed' && event.detail.claim === detail.claim)
		const after = events.slice(start + 1)
		if (after.some((event) => event.step === 'unfenced' && event.detail.claim === detail.claim)) return []
		const end = after.find(
			(event) =>
				['result', 'failed', 'cancelled', 'expired', 'claimed'].includes(event.step) ||
				(event.step === 'requeued' && event.detail.claim === detail.claim)
		)
		if (!end || end.step === 'result' || end.step === 'failed') return []
		const cause =
			end.step === 'requeued' ? String(end.detail.cause) : end.step === 'claimed' ? 'taken_over' : end.step
		return [{ workId: row.work_id, claim: detail.claim, cause, endedAt: end.at, seconds: detail.claimSeconds }]
	})
}

export const fenceCauses = ['acknowledged', 'period', 'person'] as const

// Ends the fence of one claim. The write checks the fence again, and for the period, the time after the
// write lock. Then the record of the mark goes when no marked process is left.
export function unfence(
	store: Store,
	actor: string | undefined,
	fence: Pick<Fence, 'workId' | 'claim'>,
	cause: (typeof fenceCauses)[number],
	reason?: string
) {
	const { workId, claim } = fence
	const guard = store.work
	store.work = (at) => (cause === 'person' ? guard?.(at) : undefined) ?? workId
	let reply: Reply
	try {
		reply = write(
			store,
			{
				actor,
				command: 'work unfence',
				subject: workId,
				input: { workId, claim, cause, reason: reason ?? null },
			},
			(operationId, at, writer) => {
				const open = openFences(store, workId).find((item) => item.claim === claim)
				requireCondition(open, `Claim ${claim} of work ${workId} has no open fence.`)
				if (cause === 'period')
					requireCondition(
						Date.parse(open.endedAt) + open.seconds * 1000 <= Date.parse(at),
						`The fence of claim ${claim} of work ${workId} is younger than one session period.`
					)
				addEvent(
					store,
					workId,
					{
						step: 'unfenced',
						who: writer,
						status: 'completed',
						detail: { claim, cause, ...(reason ? { reason } : {}) },
					},
					operationId,
					at
				)
				const { body } = loadWork(store, workId, new Date(at))
				return {
					reply: completed(workId, { workId, claim, cause }),
					subjects: [...workSubjects(body), 'leases'],
				}
			}
		)
	} finally {
		store.work = guard
	}
	endClaimProcesses(store, workId, claim)
	return reply
}

// The fences that one more session period has passed since their stored end, with no marked process left.
export function settleFences(store: Store) {
	const now = Date.now()
	for (const fence of openFences(store)) {
		if (Date.parse(fence.endedAt) + fence.seconds * 1000 > now) continue
		if (isLost(endClaimProcesses(store, fence.workId, fence.claim))) continue
		try {
			unfence(store, 'checkmate:work', fence, 'period')
		} catch (error) {
			if (!(error instanceof Refusal)) throw error
		}
	}
}

export function ownedRecords(store: Store) {
	const folder = ownedFolder(store.workspace)
	if (!existsSync(folder)) return []
	return readdirSync(folder).flatMap((name) => {
		const [, workId, claim] = /^([^.]+)\.(\d+)$/.exec(name) ?? []
		return workId ? [{ workId, claim: Number(claim) }] : []
	})
}

function isLost(item: ClaimProcesses) {
	return Boolean(item.left.length || item.unproven.length || item.unknown)
}

// Ends the processes of each claim that has ended for good. A live claim is never touched. Give a work
// to end only the processes of its claims. Returns each claim that still has a process, whose processes
// are not known, or whose record is stray. An expiry that is not stored yet is no end: call settleWork
// first.
export function endLostProcesses(store: Store, only?: string): ClaimProcesses[] {
	return ownedRecords(store)
		.filter((record) => only === undefined || record.workId === only)
		.map((record): ClaimProcesses => {
			try {
				return endClaimProcesses(store, record.workId, record.claim)
			} catch (error) {
				if (isBusy(error)) throw error
				return { ...record, left: [], unproven: [], unknown: (error as Error).message }
			}
		})
		.filter((item) => isLost(item) || item.stray)
}

// The claims that hold a new test: a claim that is not live and still has its record of processes. The
// processes of such a claim are not known to be gone. A fenced claim keeps its record on purpose: its
// leases hold its target, so it holds no other test. This reads only, so a write can call it.
export function heldByProcesses(store: Store) {
	const fences = openFences(store)
	return ownedRecords(store).filter((record) => {
		if (fences.some((fence) => fence.workId === record.workId && fence.claim === record.claim)) return false
		const ended = claimEnded(store, record.workId, record.claim)
		if (ended === undefined) return false
		if (ended) return true
		// A claim that the clock has expired holds the test until its expiry is stored.
		return loadWork(store, record.workId, new Date()).state.pending !== undefined
	})
}

// True when a claim of the work still has a record of processes: they are not proven to have ended.
export function hasOwnedProcesses(store: Store, workId: string) {
	return ownedRecords(store).some((record) => record.workId === workId)
}

export function lostText(lost: ClaimProcesses[]) {
	return lost
		.map((item) =>
			[
				item.left.length ? `processes ${item.left.join(', ')} of ${item.workId} are still alive` : '',
				...item.unproven.map(
					({ pid, command }) =>
						`process ${pid} (${command}) was a process of ${item.workId}, but Checkmate cannot prove it now, so it sent no signal. End it by hand`
				),
				item.unknown ? `the processes of ${item.workId} are not known: ${item.unknown}` : '',
				item.stray ? `${item.stray} Checkmate left the record` : '',
			]
				.filter(Boolean)
				.join('; ')
		)
		.join('. ')
}

export function isHeld(lost: ClaimProcesses[]) {
	return lost.some(isLost)
}

function withStore<T>(workspace: string, use: (store: Store) => T) {
	const store = openStore(workspace)
	try {
		return use(store)
	} finally {
		closeStore(store)
	}
}

function claimLive(workspace: string, token: string) {
	const store = openReadOnlyStore(workspace)
	try {
		liveClaim(store, token)
		return true
	} catch (error) {
		if (error instanceof Refusal) return false
		throw error
	} finally {
		closeStore(store)
	}
}

function failBuiltin(
	workspace: string,
	consumer: string,
	token: string,
	reason: string,
	cause: 'agent_unavailable' | 'refused'
) {
	withStore(workspace, (store) => {
		try {
			failWork(store, consumer, { token, cause, reasons: [reason] })
		} catch (error) {
			if (!(error instanceof Refusal)) throw error
		}
	})
}

function claimForRun(workspace: string, workId: string, env: Env, attempt: number | undefined) {
	try {
		const reply = withStore(workspace, (store) => {
			guardWrites(store, env)
			return claimBuiltinWork(store, workId, attempt)
		})
		const data = reply.data as { consumer: string; harness: Harness; token: string; claim: number }
		const body = withStore(workspace, (store) => loadWork(store, workId, new Date()).body)
		return { ...data, body }
	} catch (error) {
		if (error instanceof Refusal && attempt !== undefined && env.CHECKMATE_WORK === undefined)
			rmSync(markerPath(workspace, workId, attempt), { force: true })
		throw error
	}
}

export async function runWork(
	workspace: string,
	workId: string,
	env: Env,
	types: WorkTypes = workTypes,
	stopSeconds = 10,
	attempt?: number
) {
	const { consumer, harness, body, token, claim } = claimForRun(workspace, workId, env, attempt)
	// The dispatcher gave this runner the owner mark of the claim. A runner that a person starts makes one.
	const owner =
		attempt !== undefined && env[ownerOfName] === `${workId}.${attempt}` && env[ownerName]
			? env[ownerName]
			: randomBytes(16).toString('hex')
	// The record exists before the first child starts, and each child gets the owner mark.
	startOwning(join(ownedFolder(workspace), `${workId}.${claim}`), owner)
	const over = () => {
		try {
			return withStore(workspace, (store) => {
				settleWork(store)
				return claimEnded(store, workId, claim) === true
			})
		} catch (error) {
			if (!isBusy(error)) console.error(`Could not read the claim of ${workId}: ${(error as Error).message}`)
			return false
		}
	}
	// The run stops only after the end of the claim is stored. Then this process ends the children that
	// it holds.
	const controller = new AbortController()
	controller.signal.addEventListener('abort', () => endHeld())
	const fail = (reason: string, cause: 'agent_unavailable' | 'refused' = 'agent_unavailable') => {
		try {
			failBuiltin(workspace, consumer, token, reason, cause)
		} catch (error) {
			console.error(`Could not fail ${workId}: ${(error as Error).message}`)
		}
	}
	// A stop signal to the runner: it stores the end of its claim first, and the run then stops as after
	// any other end. If the end cannot be stored, the runner ends only the children that it holds.
	const onSignal = (signal: NodeJS.Signals) => {
		fail(`The runner got ${signal}.`)
		if (over()) return controller.abort()
		console.error(`The claim of ${workId} has no stored end. The runner ends only the children that it holds.`)
		endHeld()
		setTimeout(() => process.exit(143), 7000)
	}
	process.on('SIGTERM', onSignal)
	process.on('SIGINT', onSignal)
	const run = Object.hasOwn(types, body.type) ? types[body.type].run : undefined
	if (!run) fail(`Work type ${body.type} has no built-in consumer in this version.`)
	else {
		let ticks = 0
		const watch = setInterval(() => {
			try {
				if (ticks++ % ownedRefreshTicks === 0) refreshOwned()
				// An error of the read ends nothing.
				if (
					!claimLive(workspace, token) &&
					over() &&
					!withStore(workspace, (store) => oracleReporting(store, workId, claim))
				)
					controller.abort()
			} catch (error) {
				if (!isBusy(error)) console.error(`Could not watch ${workId}: ${(error as Error).message}`)
			}
		}, 1000)
		const stopped = new Promise<void>((resolve) =>
			controller.signal.addEventListener('abort', () => setTimeout(resolve, stopSeconds * 1000).unref())
		)
		try {
			await Promise.race([
				run({
					workspace,
					work: body,
					token,
					consumer,
					harness,
					signal: controller.signal,
					// No child is the runner of the claim, so no child gets the name of the claim.
					env: {
						...env,
						CHECKMATE_WORK: token,
						CHECKMATE_HARNESS: harness,
						[ownerName]: owner,
						[ownerOfName]: undefined,
					},
				}),
				stopped,
			])
		} catch (error) {
			fail(error instanceof Error ? error.message : String(error))
		} finally {
			clearInterval(watch)
		}
		// A run that returns with a live claim wrote no end. The runner fails the work, so the claim ends
		// before any of its processes is ended.
		if (!over()) {
			if (workService(body.type) === 'oracle')
				fail('The built-in AI Oracle ended without recording a decision.', 'refused')
			else fail('The built-in consumer ended without a result.')
		}
	}
	process.off('SIGTERM', onSignal)
	process.off('SIGINT', onSignal)
	// The processes of a claim are ended only after the claim has ended for good. If that is not known,
	// they stay, and the record stays for the next work command or start.
	if (over()) {
		controller.abort()
		const ended = withStore(workspace, (store) => endClaimProcesses(store, workId, claim, true))
		if (isLost(ended)) console.error(lostText([ended]))
	} else console.error(`The claim of ${workId} has no stored end. Its processes were not ended.`)
	stopOwning()
	// The finish of the work can trigger links and Oracle waits. Start the new runners after teardown.
	try {
		withStore(workspace, (store) => startDeferredRunners(store, env))
	} catch (error) {
		if (!isBusy(error)) console.error(`Could not start the deferred work: ${(error as Error).message}`)
	}
	return withStore(workspace, (store) => showWork(store, workId))
}
