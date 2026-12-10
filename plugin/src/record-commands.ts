import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { requireChoice, requireCondition, requireIdentifier } from './contracts.ts'
import { recordFolders } from './record-folders.ts'
import { explorationState } from './explorers.ts'
import { runningExploration } from './views.ts'
import { planClaims } from './journal.ts'
import { decisionKinds } from './plans.ts'
import { instanceHolds } from './leases.ts'
import { archived, recordId } from './record-state.ts'
import type { RecordKey } from './record-state.ts'
import { workOnRecord } from './record-work.ts'
import { loadWork } from './work.ts'
import type { WorkBody } from './work.ts'
import { all, completed, deleteRecords, deleteUnreferencedOperations, execute, one, write } from './store.ts'
import type { Store } from './store.ts'

const kinds = ['plan', 'target', 'instance'] as const
type RecordInput = { kind: string; id: string; targetId?: string }
type Instance = { target_id: string; instance_id: string }

function checkedKey(store: Store, input: RecordInput): RecordKey {
	const kind = requireChoice(input.kind, kinds, 'record kind')
	const id = requireIdentifier(input.id, `${kind} ID`)
	if (kind === 'instance') {
		const targetId = requireIdentifier(input.targetId, 'target ID')
		requireCondition(
			one(store, 'SELECT 1 FROM instances WHERE target_id = ? AND instance_id = ?', targetId, id),
			`Unknown instance ${targetId}/${id}.`
		)
		return { kind, id, targetId }
	}
	const table = kind === 'plan' ? 'plan_requests' : 'target_requests'
	requireCondition(one(store, `SELECT 1 FROM ${table} WHERE ${kind}_id = ?`, id), `Unknown ${kind} ${id}.`)
	return { kind, id }
}

function instancesOf(store: Store, key: RecordKey) {
	if (key.kind === 'plan') return []
	if (key.kind === 'instance') return [{ target_id: key.targetId!, instance_id: key.id }]
	return all<Instance>(store, 'SELECT target_id, instance_id FROM instances WHERE target_id = ?', key.id)
}

function workEndCommand(body: WorkBody) {
	const input = body.input as Record<string, unknown>
	switch (body.type) {
		case 'oracle.answer':
			return `checkmate gap answer ${input.planId} ${input.gapId} --kind defer --value "<condition>" --rationale "<why>"`
		case 'oracle.approve':
			return `checkmate plan reject ${input.planId}@${input.revision} --rationale "<why>"`
		case 'oracle.accept':
			return `checkmate result reject ${input.runId} --rationale "<why>"`
		case 'oracle.triage':
			return `checkmate claim reject ${input.planId} ${input.claimId} --rationale "<why>"`
		default:
			return `checkmate work cancel ${body.workId} --reason "<why>"`
	}
}

function requireIdle(store: Store, key: RecordKey, at: string, archiving = false) {
	const own = store.work?.(at)
	const open = workOnRecord(store, key, at).find(
		({ body, state }) =>
			body.workId !== own &&
			(state.state === 'requested' || state.state === 'claimed') &&
			!(archiving && state.state === 'requested' && body.type.startsWith('oracle.'))
	)
	requireCondition(
		!open,
		`Work ${open?.body.workId} (${open?.body.type}) is ${open?.state.state}${open?.state.claim ? ` by ${open.state.claim.consumer}` : ''} on ${recordId(key)}.`,
		open &&
			`End it with ${workEndCommand(open.body)}.${
				open.body.type === 'oracle.answer' ? ` Accepted --kind values: ${decisionKinds.join(', ')}.` : ''
			}`
	)
	const instances = instancesOf(store, key)
	const workIds = key.kind === 'plan' ? workOnRecord(store, key, at).map(({ body }) => body.workId) : undefined
	const holds =
		key.kind === 'plan'
			? instanceHolds(store, undefined, undefined, new Date(at), workIds)
			: instances.flatMap(({ target_id, instance_id }) =>
					instanceHolds(store, target_id, instance_id, new Date(at))
				)
	requireCondition(!holds.length, holds.join(' '))
}

export function archiveRecord(store: Store, actor: string | undefined, input: RecordInput & { archived: boolean }) {
	const verb = input.archived ? 'archive' : 'unarchive'
	return write(store, { actor, command: `${input.kind} ${verb}`, subject: input.id, input }, (operationId, at) => {
		const key = checkedKey(store, input)
		const id = recordId(key)
		const recorded = archived(store, key) !== input.archived
		if (recorded) {
			if (input.archived) requireIdle(store, key, at, true)
			execute(
				store,
				'INSERT INTO record_archives VALUES (?, ?, ?, ?)',
				key.kind,
				id,
				Number(input.archived),
				operationId
			)
		}
		return {
			reply: completed(id, { archived: input.archived, recorded }),
			subjects: recorded
				? [`${key.kind}:${id}`, ...(key.targetId ? [`target:${key.targetId}`] : []), 'inbox']
				: [],
		}
	})
}

type Selection = { table: string; where: string; values: string[] }

function deletion(store: Store, key: RecordKey, at: string) {
	const instances = instancesOf(store, key)
	if (key.kind === 'target') {
		const historical = all<{ plan_id: string }>(
			store,
			`SELECT p.plan_id FROM current_plan_requests p
			WHERE p.target_id != ? AND (
				EXISTS (SELECT 1 FROM plan_requests r WHERE r.plan_id = p.plan_id AND r.target_id = ?)
				OR EXISTS (SELECT 1 FROM plan_request_edits e WHERE e.plan_id = p.plan_id AND e.target_id = ?)
				OR EXISTS (SELECT 1 FROM plan_revisions r WHERE r.plan_id = p.plan_id AND r.body ->> '$.target.targetId' = ?)
			) ORDER BY p.plan_id`,
			key.id,
			key.id,
			key.id,
			key.id
		)
		requireCondition(
			!historical.length,
			`Target ${key.id} is in the history of plans ${historical.map(({ plan_id }) => plan_id).join(', ')}.`,
			'Archive the target, or delete those plans before deleting the target.'
		)
	}
	const plans =
		key.kind === 'plan'
			? [key.id]
			: key.kind === 'target'
				? all<{ plan_id: string }>(
						store,
						'SELECT plan_id FROM current_plan_requests WHERE target_id = ?',
						key.id
					).map((row) => row.plan_id)
				: []
	const selections: Selection[] = []
	const select = (tables: string[], where: string, ...values: string[]) => {
		for (const table of tables) selections.push({ table, where, values })
	}
	const byIds = (tables: string[], column: string, ids: string[]) => {
		if (ids.length) select(tables, `${column} IN (SELECT value FROM json_each(?))`, JSON.stringify(ids))
	}
	const scope =
		key.kind === 'instance'
			? 'target_id = ? AND instance_id = ?'
			: key.kind === 'target'
				? 'target_id = ? OR plan_id IN (SELECT value FROM json_each(?))'
				: 'plan_id = ?'
	const values =
		key.kind === 'instance'
			? [key.targetId!, key.id]
			: key.kind === 'target'
				? [key.id, JSON.stringify(plans)]
				: [key.id]
	const stepped =
		key.kind === 'plan'
			? ''
			: ` OR EXISTS (
		SELECT 1 FROM json_each(runs.request, '$.environments') t, json_each(t.value) s
		WHERE s.value ->> '$.targetId' = ?${key.kind === 'instance' ? " AND s.value ->> '$.instanceId' = ?" : ''}
	)`
	const extra = key.kind === 'plan' ? [] : key.kind === 'target' ? [key.id] : [key.targetId!, key.id]
	const runs = all<{ run_id: string }>(
		store,
		`SELECT run_id FROM runs WHERE ${scope}${stepped}`,
		...values,
		...extra
	).map((row) => row.run_id)
	const explorations = all<{ exploration_id: string }>(
		store,
		`SELECT exploration_id FROM explorations WHERE ${scope}`,
		...values
	).map((row) => row.exploration_id)
	const affected = [key, ...plans.map((id): RecordKey => ({ kind: 'plan', id }))]
	const rootWork = [
		...new Set(affected.flatMap((item) => workOnRecord(store, item, at).map(({ body }) => body.workId))),
	]
	const work = all<{ work_id: string }>(
		store,
		`WITH RECURSIVE tree(id) AS (
		SELECT value FROM json_each(?) UNION SELECT w.work_id FROM work w JOIN tree t ON w.cause = t.id
	) SELECT id AS work_id FROM tree`,
		JSON.stringify(rootWork)
	).map((row) => row.work_id)
	const leases = all<{ lease_id: string }>(
		store,
		'SELECT lease_id FROM leases WHERE work_id IN (SELECT value FROM json_each(?))',
		JSON.stringify(work)
	).map((row) => row.lease_id)
	const blobs = all<{ sha256: string }>(
		store,
		`SELECT sha256 FROM evidence WHERE run_id IN (SELECT value FROM json_each(?))
		UNION SELECT f.value ->> '$.sha256' FROM work_events e, json_each(e.detail, '$.files') f
		WHERE e.step = 'files' AND e.work_id IN (SELECT value FROM json_each(?))`,
		JSON.stringify(runs),
		JSON.stringify(work)
	).map((row) => row.sha256)
	select(
		['plan_promotions'],
		'plan_id IN (SELECT value FROM json_each(?)) OR run_id IN (SELECT value FROM json_each(?)) OR exploration_id IN (SELECT value FROM json_each(?))',
		JSON.stringify(plans),
		JSON.stringify(runs),
		JSON.stringify(explorations)
	)
	byIds(
		[
			'assertion_corrections',
			'assertion_results',
			'outcomes',
			'run_step_outcomes',
			'run_attempts',
			'evidence',
			'findings',
			'run_gaps',
			'results',
		],
		'run_id',
		runs
	)
	select(
		['approvals'],
		"subject_kind = 'result' AND subject_id IN (SELECT value FROM json_each(?))",
		JSON.stringify(runs)
	)
	byIds(['journal_entries'], 'exploration_id', explorations)
	byIds(['lease_events'], 'lease_id', leases)
	byIds(['leases', 'work_events'], 'work_id', work)
	select(
		['work_links'],
		'work_id IN (SELECT value FROM json_each(?)) OR cause IN (SELECT value FROM json_each(?)) OR plan_id IN (SELECT value FROM json_each(?))',
		JSON.stringify(work),
		JSON.stringify(work),
		JSON.stringify(plans)
	)
	select(
		['approvals'],
		"subject_kind = 'claim' AND substr(subject_id, 1, instr(subject_id, ':') - 1) IN (SELECT value FROM json_each(?))",
		JSON.stringify(plans)
	)
	const journalPlans = all<{ plan_id: string }>(
		store,
		'SELECT DISTINCT plan_id FROM explorations WHERE exploration_id IN (SELECT value FROM json_each(?))',
		JSON.stringify(explorations)
	).map(({ plan_id }) => plan_id)
	const claims = journalPlans
		.filter((id) => !plans.includes(id))
		.flatMap((planId) =>
			planClaims(store, planId)
				.filter((claim) => explorations.includes(claim.explorationId))
				.map((claim) => `${planId}:${claim.id}`)
		)
	select(
		['approvals'],
		"subject_kind = 'claim' AND subject_id IN (SELECT value FROM json_each(?))",
		JSON.stringify(claims)
	)
	byIds(['runs'], 'run_id', runs)
	byIds(['explorations'], 'exploration_id', explorations)
	select(
		['approvals'],
		"subject_kind = 'plan' AND substr(subject_id, 1, instr(subject_id, '@') - 1) IN (SELECT value FROM json_each(?))",
		JSON.stringify(plans)
	)
	byIds(
		[
			'decisions',
			'plan_revisions',
			'plan_rules',
			'plan_modes',
			'plan_builds',
			'plan_request_edits',
			'plan_requests',
		],
		'plan_id',
		plans
	)
	for (const { target_id, instance_id } of instances) {
		select(
			[
				'resource_edits',
				'resource_retirements',
				'resources',
				'instance_edits',
				'instance_builds',
				'instance_retirements',
				'instances',
			],
			'target_id = ? AND instance_id = ?',
			target_id,
			instance_id
		)
		select(['record_archives'], "kind = 'instance' AND record_id = ?", `${target_id}/${instance_id}`)
	}
	select(
		['record_archives'],
		"kind = 'plan' AND record_id IN (SELECT value FROM json_each(?))",
		JSON.stringify(plans)
	)
	if (key.kind === 'target') {
		select(['profiles', 'target_request_corrections', 'target_requests'], 'target_id = ?', key.id)
		select(['record_archives'], "kind = 'target' AND record_id = ?", key.id)
	}
	byIds(['work'], 'work_id', work)
	const operations = [
		...new Set([
			...selections
				.filter(({ table }) => table !== 'run_attempts')
				.flatMap(({ table, where, values }) =>
					all<{ operation_id: string }>(
						store,
						`SELECT operation_id FROM ${table} WHERE ${where}`,
						...values
					).map(({ operation_id }) => operation_id)
				),
			...all<{ id: string }>(
				store,
				'SELECT id FROM operations WHERE work_id IN (SELECT value FROM json_each(?))',
				JSON.stringify(work)
			).map(({ id }) => id),
		]),
	]
	byIds(['work_event_costs'], 'source_operation_id', operations)
	const files = recordFolders(store.workspace)
		.filter(
			(folder) =>
				!recordExists(store, folder) ||
				{ run: runs, exploration: explorations, work }[folder.owner].includes(folder.id)
		)
		.map(({ path }) => path)
	return { selections, files, plans, runs, explorations, work, leases, blobs, affected, instances, operations }
}

function recordExists(store: Store, folder: ReturnType<typeof recordFolders>[number]) {
	const definitions = {
		run: ['runs', 'run_id'],
		exploration: ['explorations', 'exploration_id'],
		work: ['work', 'work_id'],
	}
	const [table, column] = definitions[folder.owner]
	return Boolean(one(store, 'SELECT 1 FROM ' + table + ' WHERE ' + column + ' = ?', folder.id))
}

export function removeOrphanRecordFolders(store: Store, paths?: string[]) {
	const removed: string[] = []
	for (const folder of recordFolders(store.workspace)) {
		if ((paths && !paths.includes(folder.path)) || recordExists(store, folder)) continue
		rmSync(join(store.workspace, folder.path), { recursive: true, force: true })
		removed.push(folder.path)
	}
	return removed
}

function applyRemoval(store: Store, removal: ReturnType<typeof deletion>) {
	return deleteRecords(store, () => {
		store.db.exec('PRAGMA defer_foreign_keys = ON')
		const rows: Record<string, number> = {}
		for (const { table, where, values } of removal.selections) {
			const removed = store.db.prepare('DELETE FROM ' + table + ' WHERE ' + where).run(...values).changes
			if (removed) rows[table] = (rows[table] ?? 0) + Number(removed)
		}
		const blobs = all<{ sha256: string }>(
			store,
			'DELETE FROM blobs WHERE sha256 IN (SELECT value FROM json_each(?)) AND sha256 NOT IN (SELECT sha256 FROM evidence) ' +
				"AND NOT EXISTS (SELECT 1 FROM work_events e, json_each(e.detail, '$.files') f WHERE e.step = 'files' " +
				"AND f.value ->> '$.sha256' = blobs.sha256) RETURNING sha256",
			JSON.stringify(removal.blobs)
		).map(({ sha256 }) => sha256)
		const operations = deleteUnreferencedOperations(store, removal.operations)
		if (blobs.length) rows.blobs = blobs.length
		if (operations.length) rows.operations = operations.length
		return { rows, operations, blobs }
	})
}

function removalInventory(store: Store, removal: ReturnType<typeof deletion>) {
	store.db.exec('SAVEPOINT deletion_inventory')
	try {
		return applyRemoval(store, removal)
	} finally {
		store.db.exec('ROLLBACK TO deletion_inventory; RELEASE deletion_inventory')
	}
}

function requireDeletable(store: Store, removal: ReturnType<typeof deletion>, at: string) {
	const started = removal.runs.find((runId) => !one(store, 'SELECT 1 FROM results WHERE run_id = ?', runId))
	requireCondition(
		!started,
		'Run ' + started + ' is started.',
		'End it with checkmate run finish ' +
			started +
			' --completion interrupted --cause host_stopped --reason "<why>" --cleanup not_applicable --cleanup-reason "<why>".'
	)
	const running = removal.explorations.find((id) => runningExploration.includes(explorationState(store, id)))
	requireCondition(
		!running,
		'Exploration ' + running + ' is running.',
		'End it with checkmate explore stop ' + running + ' --reason "<why>".'
	)
	for (const item of removal.affected) requireIdle(store, item, at)
	for (const workId of removal.work) {
		const { body, state } = loadWork(store, workId, new Date(at))
		requireCondition(
			state.state !== 'requested' && state.state !== 'claimed',
			'Work ' + workId + ' (' + body.type + ') is ' + state.state + '.',
			'End it with ' + workEndCommand(body) + '.'
		)
	}
	const holds = instanceHolds(store, undefined, undefined, new Date(at), removal.work)
	requireCondition(!holds.length, holds.join(' '))
}

export function recoverFolders(store: Store, paths?: string[]) {
	store.db.exec('BEGIN IMMEDIATE')
	try {
		return removeOrphanRecordFolders(store, paths)
	} finally {
		store.db.exec('COMMIT')
	}
}

export function deleteRecord(store: Store, actor: string | undefined, input: RecordInput & { confirm?: string }) {
	if (input.confirm === undefined) {
		store.db.exec('BEGIN IMMEDIATE')
		try {
			const key = checkedKey(store, input)
			const removal = deletion(store, key, new Date().toISOString())
			const { selections, affected, operations, blobs, ...inventory } = removal
			return completed(recordId(key), {
				dryRun: true,
				confirm: key.id,
				...inventory,
				...removalInventory(store, removal),
			})
		} finally {
			store.db.exec('ROLLBACK')
		}
	}
	const reply = write(
		store,
		{ actor, command: input.kind + ' delete', subject: input.id, input },
		(_operationId, at) => {
			const key = checkedKey(store, input)
			requireCondition(input.confirm === key.id, 'Confirm with --confirm ' + key.id + '.')
			const removal = deletion(store, key, at)
			requireDeletable(store, removal, at)
			const { selections, affected, operations, blobs, ...inventory } = removal
			return {
				reply: completed(recordId(key), { dryRun: false, ...inventory, ...removalInventory(store, removal) }),
				after: () => {
					applyRemoval(store, removal)
				},
				subjects: [...affected.map((item) => item.kind + ':' + recordId(item)), 'inbox'],
			}
		}
	)
	try {
		if (reply.status === 'completed') recoverFolders(store, reply.data.files as string[])
	} catch (error) {
		reply.reasons.push('Records were deleted. Run checkmate work recover to retry file removal: ' + String(error))
	}
	return reply
}
