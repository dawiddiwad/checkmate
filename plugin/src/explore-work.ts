import type { Store } from './store.ts'
import type { WorkQaExplore, WorkQaFollow } from './types.ts'
import type { WorkBody, WorkState } from './work.ts'
import type { Harness } from './pi.ts'
import type { LeaseNeed } from './leases.ts'
import { stateOfWork } from './work.ts'
import type { ExplorationEvent } from './explorations.ts'
import { all, one } from './store.ts'
import { validate } from './contracts.ts'
import { addEvent, explorationEvents } from './explorations.ts'
import { explorationRow } from './journal.ts'
import { rulesNeeded } from './rules.ts'
import { findingsRunId } from './findingsRun.ts'
import { targetRevision } from './targets.ts'
import { pauseOf, startOf, stopOf } from './explorers.ts'

type Reply = Record<string, unknown> | null

function text(reply: unknown, field: string) {
	const value = (reply as Reply)?.[field]
	return typeof value === 'string' && value.trim() ? value : undefined
}

function texts(reply: unknown, fields: string[]) {
	return Object.fromEntries(fields.flatMap((field) => (text(reply, field) ? [[field, text(reply, field)]] : [])))
}

export function journalEntryCount(store: Store, explorationId: string) {
	return one<{ n: number }>(
		store,
		'SELECT count(*) AS n FROM journal_entries WHERE exploration_id = ?',
		explorationId
	)!.n
}

export function workEntryCount(store: Store, explorationId: string, workId: string) {
	return one<{ n: number }>(
		store,
		'SELECT count(*) AS n FROM journal_entries j JOIN operations o ON o.id = j.operation_id WHERE j.exploration_id = ? AND o.work_id = ?',
		explorationId,
		workId
	)!.n
}

function recordedCount(events: ExplorationEvent[]) {
	return events.filter((item) => item.step === 'record' && item.status === 'completed').length
}

// The state of the work of each phase of an exploration. A phase ends as its work ends: the work is the
// one record of failure, cancel and expiry.
export type PhaseWork = { explore?: WorkState['state']; follow?: WorkState['state'] }

export function phaseWork(store: Store, explorationId: string, now = new Date()): PhaseWork {
	const latest = (type: string) =>
		one<{ work_id: string }>(
			store,
			"SELECT work_id FROM work WHERE type = ? AND body ->> '$.input.explorationId' = ? ORDER BY rowid DESC LIMIT 1",
			type,
			explorationId
		)?.work_id
	const explore = latest('qa.explore')
	const follow = latest('qa.follow')
	return {
		...(explore ? { explore: stateOfWork(store, explore, now) } : {}),
		...(follow ? { follow: stateOfWork(store, follow, now) } : {}),
	}
}

// A start for a consumer that is not built in planned no local run: it checked no host, no tool rules,
// and prepared no data. The built-in consumer does not run it, also when the route changes later. A test
// in a host session is the work of that session: the session claims it with its first step.
export function consumerOnly(store: Store, work: WorkBody) {
	const { explorationId } = work.input as Partial<WorkQaExplore | WorkQaFollow>
	if (typeof explorationId !== 'string') return undefined
	const events = explorationEvents(store, explorationId)
	if (startOf(events)?.path === 'session')
		return `Work ${work.workId} waits for its host session. The built-in consumer does not run a test of a session. Run checkmate explore next ${explorationId} in that session, or cancel the work.`
	const plan = work.type === 'qa.follow' ? events.findLast((item) => item.step === 'follow')?.detail : startOf(events)
	return plan?.path === 'consumer'
		? `Work ${work.workId} was requested for a consumer that is not built in. The built-in consumer cannot run it. Cancel it, then start a new test.`
		: undefined
}

// A test in a host session is the work of that session. Only the session claims it, or a person takes it.
export function sessionOnly(store: Store, work: WorkBody) {
	const { explorationId } = work.input as Partial<WorkQaExplore | WorkQaFollow>
	if (typeof explorationId !== 'string' || startOf(explorationEvents(store, explorationId))?.path !== 'session')
		return undefined
	return `Work ${work.workId} is the work of a test in a host session. Only that session claims it, with checkmate explore next ${explorationId}. A person can take it.`
}

// A paused test waits for the oracle. Its host session makes no call until the oracle answers.
export function explorePaused(store: Store, work: WorkBody) {
	const { explorationId } = work.input as Partial<WorkQaExplore | WorkQaFollow>
	return typeof explorationId === 'string' && pauseOf(explorationEvents(store, explorationId)) !== null
}

// The harness that the start of the exploration fixed. A follow-up resumes the sessions of that harness.
export function launchHarness(store: Store, work: WorkBody): Harness | undefined {
	const { explorationId } = work.input as WorkQaExplore | WorkQaFollow
	return startOf(explorationEvents(store, explorationId))?.context?.harness
}

// An exploration needs a slot of its instance and the accounts of its testers. Its grant prepares the data.
export function exploreNeeds(store: Store, work: WorkBody): LeaseNeed {
	const { explorationId } = work.input as WorkQaExplore | WorkQaFollow
	const row = explorationRow(store, explorationId)
	return {
		targetId: row.target_id,
		instanceId: row.instance_id,
		build: row.build,
		testers: startOf(explorationEvents(store, explorationId))?.explorers ?? 1,
		markerId: explorationId,
		prepares: true,
		reset: targetRevision(store, row.target_id, row.target_revision).profile.reset,
		rules: targetRevision(store, row.target_id, row.target_revision).profile.leases ?? {},
	}
}

export function exploreInput(value: unknown) {
	return validate('work-qa-explore', value)
}

export function exploreCheck(store: Store, work: WorkBody, reply: unknown) {
	const { explorationId } = work.input as WorkQaExplore
	const planId = explorationRow(store, explorationId).plan_id
	return [
		...(rulesNeeded(store, planId) && !text(reply, 'rulesReason')
			? [
					`Plan ${planId} has no rules. Derive the rules from its sources, then finish again. A consumer that cannot save rules gives the reason in the reply as rulesReason.`,
				]
			: []),
		...(!workEntryCount(store, explorationId, work.workId) && !text(reply, 'reason')
			? [`Exploration ${explorationId} has no journal entry. Record an entry, or give the reason in the reply.`]
			: []),
	]
}

function uncheckedNotes(store: Store, explorationId: string, workId: string) {
	return all<{ text: string }>(
		store,
		`SELECT j.body ->> '$.text' AS text FROM journal_entries j JOIN operations o ON o.id = j.operation_id
		WHERE j.exploration_id = ? AND o.work_id = ? AND j.kind = 'note' AND j.body ->> '$.area' = 'Unchecked'
		ORDER BY j.rowid`,
		explorationId,
		workId
	).map(({ text }) => text)
}

function incompleteTurns(events: ExplorationEvent[]) {
	return events.flatMap(({ step, explorer, status, detail }) =>
		(step === 'end' || step === 'follow-turn') && status !== 'completed' && typeof detail.reason === 'string'
			? [`${explorer} could not finish the ${detail.turn ?? 'follow-up'}: ${detail.reason}`]
			: []
	)
}

export function exploreComplete(store: Store, work: WorkBody, reply: unknown, operationId: string, at: string) {
	const { explorationId } = work.input as WorkQaExplore
	const events = explorationEvents(store, explorationId)
	const runId = findingsRunId(explorationId)
	const findingsRun = one(store, 'SELECT 1 FROM runs WHERE run_id = ?', runId) ? runId : null
	const unchecked = [...uncheckedNotes(store, explorationId, work.workId), ...incompleteTurns(events)]
	if (!stopOf(events))
		addEvent(
			store,
			explorationId,
			{
				step: 'done',
				explorer: null,
				status: 'completed',
				detail: {
					recorded: recordedCount(events),
					unchecked,
					...(findingsRun ? { findingsRun } : {}),
					...texts(reply, ['findingsReason', 'revisionReason', 'reason', 'rulesReason']),
				},
			},
			operationId,
			at
		)
	return { explorationId, entries: journalEntryCount(store, explorationId), findingsRun, unchecked }
}

export function followInput(value: unknown) {
	return validate('work-qa-follow', value)
}

export function followCheck(store: Store, work: WorkBody, reply: unknown) {
	const { explorationId } = work.input as WorkQaFollow
	return !workEntryCount(store, explorationId, work.workId) && !text(reply, 'reason')
		? [`The follow-up of ${explorationId} has no journal entry. Record an entry, or give the reason in the reply.`]
		: []
}

export function followComplete(store: Store, work: WorkBody, reply: unknown, operationId: string, at: string) {
	const { explorationId, answers } = work.input as WorkQaFollow
	const events = explorationEvents(store, explorationId)
	const entries = workEntryCount(store, explorationId, work.workId)
	const skipped = (reply as Reply)?.skipped
	const unchecked = [
		...uncheckedNotes(store, explorationId, work.workId),
		...(Array.isArray(skipped) ? skipped.filter((item) => typeof item === 'string') : []),
	]
	if (!stopOf(events))
		addEvent(
			store,
			explorationId,
			{
				step: 'followed',
				explorer: null,
				status: 'completed',
				detail: {
					recorded: recordedCount(events.slice(events.findLastIndex((item) => item.step === 'follow') + 1)),
					answers: entries ? answers : [],
					...texts(reply, ['reason']),
					skipped: unchecked,
				},
			},
			operationId,
			at
		)
	return { explorationId, entries, unchecked }
}

// A cancel of the work stops the exploration in the same transaction. The stop command writes its own
// stop step first, with the tester and the reason of the person.
export function stopCancelled(
	store: Store,
	work: WorkBody,
	operationId: string,
	at: string,
	writer: string,
	reason: string
) {
	const { explorationId } = work.input as WorkQaExplore | WorkQaFollow
	if (stopOf(explorationEvents(store, explorationId))) return
	addEvent(
		store,
		explorationId,
		{ step: 'stop', explorer: null, status: 'completed', detail: { actor: writer, reason } },
		operationId,
		at
	)
}

// A failure of the work ends the phase of the exploration in the same transaction.
export function endFailed(
	store: Store,
	work: WorkBody,
	operationId: string,
	at: string,
	reasons: string[],
	detail: Record<string, unknown>
) {
	const { explorationId } = work.input as WorkQaExplore | WorkQaFollow
	addEvent(
		store,
		explorationId,
		{
			step: work.type === 'qa.follow' ? 'followed' : 'done',
			explorer: null,
			status: 'failed',
			detail: { reason: reasons.join(' '), ...detail },
		},
		operationId,
		at
	)
}
