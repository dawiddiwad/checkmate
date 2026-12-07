import type { Store } from './store.ts'
import { all, one } from './store.ts'
import { requireCondition } from './contracts.ts'

export type RecordKind = 'plan' | 'target' | 'instance'
export type RecordKey = { kind: RecordKind; id: string; targetId?: string }

export let requireNoRecordWriter: (store: Store, key: RecordKey, at: string) => void
export let relatedWork: (
	store: Store,
	key: RecordKey,
	at: string
) => Array<{ workId: string; type: string; state: string }>
export let relatedExplorations: (store: Store, key: RecordKey) => string[]

export function setRecordWriterCheck(check: typeof requireNoRecordWriter) {
	requireNoRecordWriter = check
}
export function setRecordUsage(work: typeof relatedWork, explorations: typeof relatedExplorations) {
	relatedWork = work
	relatedExplorations = explorations
}

export function recordId(key: RecordKey) {
	return key.kind === 'instance' ? `${key.targetId}/${key.id}` : key.id
}

export function archived(store: Store, key: RecordKey) {
	return (
		one<{ archived: number }>(
			store,
			'SELECT archived FROM record_archives WHERE kind = ? AND record_id = ? ORDER BY rowid DESC LIMIT 1',
			key.kind,
			recordId(key)
		)?.archived === 1
	)
}

export function requireActive(store: Store, key: RecordKey) {
	requireCondition(!archived(store, key), `${key.kind} ${recordId(key)} is archived.`)
}

export function archivedRecords(store: Store, kind?: RecordKind) {
	return all<{ kind: RecordKind; record_id: string }>(
		store,
		'SELECT kind, record_id FROM archived_records WHERE ? IS NULL OR kind = ? ORDER BY kind, record_id',
		kind ?? null,
		kind ?? null
	).map(({ kind, record_id }) => ({ kind, id: record_id }))
}

export function recordEffects(store: Store, kind: 'plan' | 'target', id: string, at: string, instanceId?: string) {
	const by = kind === 'plan' ? 'plan_id' : 'target_id'
	const key: RecordKey = instanceId ? { kind: 'instance', id: instanceId, targetId: id } : { kind, id }
	const work = relatedWork(store, key, at)
	const usesStep =
		kind === 'target'
			? `OR EXISTS (
		SELECT 1 FROM json_each(r.request, '$.environments') t, json_each(t.value) s
		WHERE s.value ->> '$.targetId' = ? AND (? IS NULL OR s.value ->> '$.instanceId' = ?)
	)`
			: ''
	const scope = [id, instanceId ?? null, instanceId ?? null]
	const runs = all<{ run_id: string }>(
		store,
		`SELECT r.run_id FROM runs r WHERE ((r.${by} = ? AND (? IS NULL OR r.instance_id = ?)) ${usesStep})
		AND NOT EXISTS (SELECT 1 FROM results s WHERE s.run_id = r.run_id)`,
		...scope,
		...(usesStep ? scope : [])
	).map((row) => row.run_id)
	const reservations = all<{ lease_id: string; granted: number }>(
		store,
		`SELECT l.lease_id, EXISTS (SELECT 1 FROM lease_events g WHERE g.lease_id = l.lease_id AND g.step = 'granted') AS granted
		FROM leases l JOIN work w ON w.work_id = l.work_id
		WHERE (${
			kind === 'plan'
				? `(w.body ->> '$.input.planId' = ? OR w.subject = ? OR EXISTS
				(SELECT 1 FROM runs r WHERE r.plan_id = ? AND r.run_id = w.body ->> '$.input.runId'))`
				: 'l.target_id = ?'
		} OR w.work_id IN (SELECT value FROM json_each(?)))
		AND (? IS NULL OR l.instance_id = ?)
		AND NOT EXISTS (SELECT 1 FROM lease_events e WHERE e.lease_id = l.lease_id AND e.step IN ('released', 'refused'))`,
		...(kind === 'plan' ? [id, id, id] : [id]),
		JSON.stringify(work.map(({ workId }) => workId)),
		instanceId ?? null,
		instanceId ?? null
	)
	return {
		runs,
		work,
		explorations: relatedExplorations(store, key),
		leases: reservations.filter(({ granted }) => granted).map(({ lease_id }) => lease_id),
		waitingLeases: reservations.filter(({ granted }) => !granted).map(({ lease_id }) => lease_id),
	}
}
