import type { RecordKey } from './record-state.ts'
import type { Store } from './store.ts'
import type { WorkBody } from './work.ts'
import type { RunRequest } from './runs.ts'
import { requireCondition } from './contracts.ts'
import { requireActive, recordId, setRecordUsage, setRecordWriterCheck } from './record-state.ts'
import { explorationState } from './explorers.ts'
import { runningExploration } from './views.ts'
import { all, one } from './store.ts'
import { loadWork, workSubjects } from './work.ts'

export function workRecords(store: Store, body: WorkBody): RecordKey[] {
	const input = body.input as Record<string, unknown>
	const subjects = workSubjects(body)
	const keys: RecordKey[] = []
	for (const subject of subjects) {
		const [, kind, id] = subject.split(':')
		if (!id) continue
		if (kind === 'plan' || kind === 'target') keys.push({ kind, id })
		const execution =
			kind === 'run'
				? one<{ plan_id: string; target_id: string; instance_id: string; request: string }>(
						store,
						'SELECT * FROM runs WHERE run_id = ?',
						id
					)
				: kind === 'exploration'
					? one<{ plan_id: string; target_id: string; instance_id: string }>(
							store,
							'SELECT * FROM explorations WHERE exploration_id = ?',
							id
						)
					: undefined
		if (execution)
			keys.push(
				{ kind: 'plan', id: execution.plan_id },
				{ kind: 'target', id: execution.target_id },
				{ kind: 'instance', id: execution.instance_id, targetId: execution.target_id }
			)
		if (execution && 'request' in execution) {
			const request = JSON.parse(String(execution.request)) as RunRequest
			for (const { targetId, instanceId } of Object.values(request.environments).flatMap(Object.values))
				keys.push({ kind: 'target', id: targetId }, { kind: 'instance', id: instanceId, targetId })
		}
	}
	const plan = keys.some((key) => key.kind === 'target') ? undefined : keys.find((key) => key.kind === 'plan')
	const target = plan
		? one<{ target_id: string }>(store, 'SELECT target_id FROM current_plan_requests WHERE plan_id = ?', plan.id)
				?.target_id
		: undefined
	if (target) keys.push({ kind: 'target', id: target })
	const targetId = typeof input.targetId === 'string' ? input.targetId : target
	const instance = input.instanceId ?? input.instance
	if (targetId && typeof instance === 'string') keys.push({ kind: 'instance', id: instance, targetId })
	return keys
}

export function requireWorkRecordsActive(store: Store, body: WorkBody) {
	for (const key of workRecords(store, body)) requireActive(store, key)
}

export function workOnRecord(store: Store, key: RecordKey, at: string) {
	return all<{ work_id: string }>(store, 'SELECT work_id FROM work WHERE json_valid(body)').flatMap(({ work_id }) => {
		const work = loadWork(store, work_id, new Date(at))
		return workRecords(store, work.body).some((item) => item.kind === key.kind && recordId(item) === recordId(key))
			? [work]
			: []
	})
}

setRecordUsage(
	(store, key, at) =>
		workOnRecord(store, key, at)
			.filter(({ state }) => state.state === 'requested' || state.state === 'claimed')
			.map(({ body, state }) => ({ workId: body.workId, type: body.type, state: state.state })),
	(store, key) => {
		const rows = all<{ exploration_id: string }>(
			store,
			`SELECT exploration_id FROM explorations WHERE ${key.kind === 'plan' ? 'plan_id' : 'target_id'} = ?
			AND (? IS NULL OR instance_id = ?)`,
			key.targetId ?? key.id,
			key.targetId ? key.id : null,
			key.targetId ? key.id : null
		)
		return rows
			.map(({ exploration_id }) => exploration_id)
			.filter((id) => runningExploration.includes(explorationState(store, id)))
	}
)

setRecordWriterCheck((store, key, at) => {
	const own = store.work?.(at)
	const writes = {
		plan: ['qa.plan', 'qa.revise', 'oracle.answer', 'oracle.approve'],
		target: ['qa.setup'],
		instance: ['factory.build', 'factory.fix'],
	}[key.kind]
	const writer = workOnRecord(store, key, at).find(
		({ body, state }) => body.workId !== own && state.state === 'claimed' && writes.includes(body.type)
	)
	requireCondition(
		!writer,
		`${writer?.state.claim?.consumer} holds claim ${writer?.body.workId} on ${recordId(key)}.`,
		`End it with checkmate work cancel ${writer?.body.workId} --reason "<why>".`
	)
})
