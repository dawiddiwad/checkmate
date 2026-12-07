import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { requireChoice, requireCondition, requireIdentifier } from './contracts.ts'
import { workFolder } from './explorations.ts'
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

function requireIdle(store: Store, key: RecordKey, at: string) {
	const own = store.work?.(at)
	const open = workOnRecord(store, key, at).find(
		({ body, state }) => body.workId !== own && (state.state === 'requested' || state.state === 'claimed')
	)
	requireCondition(
		!open,
		`Work ${open?.body.workId} (${open?.body.type}) is ${open?.state.state}${open?.state.claim ? ` by ${open.state.claim.consumer}` : ''} on ${recordId(key)}.`,
		open && `End it with ${workEndCommand(open.body)}.`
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
			if (input.archived) requireIdle(store, key, at)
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
	const plans =
		key.kind === 'plan'
			? [key.id]
			: key.kind === 'target'
				? all<{ plan_id: string }>(
						store,
						`SELECT plan_id FROM plan_requests WHERE target_id = ?
			UNION SELECT plan_id FROM plan_request_edits WHERE target_id = ?`,
						key.id,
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
	const runs = all<{ run_id: string }>(store, `SELECT run_id FROM runs WHERE ${scope}`, ...values).map(
		(row) => row.run_id
	)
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
			'run_attempts',
			'evidence',
			'findings',
			'run_gaps',
			'results',
		],
		'run_id',
		runs
	)
	byIds(['approvals'], 'subject_id', runs)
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
	const files = [...new Set([...runs, ...explorations, ...work])]
		.map((id) => workFolder(requireIdentifier(id, 'work directory')))
		.filter((path) => existsSync(join(store.workspace, path)))
	return { selections, files, plans, runs, explorations, work, leases, blobs, affected, instances, operations }
}

export function deleteRecord(store: Store, actor: string | undefined, input: RecordInput & { confirm?: string }) {
	const staged: Array<{ from: string; to: string }> = []
	let quarantine: string | undefined
	try {
		const reply = recordDeletion(store, actor, input, (operationId, files) => {
			if (!files.length) return
			quarantine = join(store.workspace, '.checkmate', 'tmp', `deleted-${operationId}`)
			mkdirSync(quarantine, { recursive: true })
			for (const [index, path] of files.entries()) {
				const from = join(store.workspace, path)
				const to = join(quarantine, String(index))
				renameSync(from, to)
				staged.push({ from, to })
			}
		})
		if (quarantine) {
			try {
				rmSync(quarantine, { recursive: true, force: true })
			} catch (error) {
				reply.reasons.push(`The database records were deleted. Could not clear ${quarantine}: ${String(error)}`)
			}
		}
		return reply
	} catch (error) {
		for (const { from, to } of staged.reverse()) renameSync(to, from)
		if (quarantine) rmSync(quarantine, { recursive: true, force: true })
		throw error
	}
}

function recordDeletion(
	store: Store,
	actor: string | undefined,
	input: RecordInput & { confirm?: string },
	moveFiles: (operationId: string, files: string[]) => void
) {
	return write(store, { actor, command: `${input.kind} delete`, subject: input.id, input }, (operationId, at) => {
		const key = checkedKey(store, input)
		const id = recordId(key)
		requireCondition(input.confirm === undefined || input.confirm === key.id, `Confirm with --confirm ${key.id}.`)
		const { selections, affected, blobs, operations, ...inventory } = deletion(store, key, at)
		const dryRun = input.confirm === undefined
		const rows: Record<string, number> = {}
		for (const { table, where, values } of selections) {
			const count = one<{ count: number }>(
				store,
				`SELECT count(*) AS count FROM ${table} WHERE ${where}`,
				...values
			)!.count
			if (count) rows[table] = (rows[table] ?? 0) + count
		}
		if (!dryRun) {
			for (const item of affected) requireIdle(store, item, at)
			for (const workId of inventory.work) {
				const { body, state } = loadWork(store, workId, new Date(at))
				requireCondition(
					state.state !== 'requested' && state.state !== 'claimed',
					`Work ${workId} (${body.type}) is ${state.state}${state.claim ? ` by ${state.claim.consumer}` : ''}.`,
					`End it with ${workEndCommand(body)}.`
				)
			}
			const holds = instanceHolds(store, undefined, undefined, new Date(at), inventory.work)
			requireCondition(!holds.length, holds.join(' '))
		}
		const after = dryRun
			? undefined
			: () => {
					deleteRecords(store, () => {
						// Work can reference a parent that is also in the selection.
						store.db.exec('PRAGMA defer_foreign_keys = ON')
						for (const { table, where, values } of selections)
							execute(store, `DELETE FROM ${table} WHERE ${where}`, ...values)
						execute(
							store,
							`DELETE FROM blobs WHERE sha256 IN (SELECT value FROM json_each(?))
						AND sha256 NOT IN (SELECT sha256 FROM evidence)
						AND NOT EXISTS (SELECT 1 FROM work_events e, json_each(e.detail, '$.files') f
							WHERE e.step = 'files' AND f.value ->> '$.sha256' = blobs.sha256)`,
							JSON.stringify(blobs)
						)
						deleteUnreferencedOperations(store, operations)
					})
					moveFiles(operationId, inventory.files)
				}
		return {
			reply: completed(id, { dryRun, ...inventory, rows, operations, ...(dryRun ? { confirm: key.id } : {}) }),
			after,
			subjects: dryRun ? [] : [`${key.kind}:${id}`, ...(key.targetId ? [`target:${key.targetId}`] : []), 'inbox'],
		}
	})
}
