import { spawn } from 'node:child_process'
import type { Profile, Resource } from './types.ts'
import type { Reply, Store } from './store.ts'
import type { HookResult } from './resets.ts'
import type { WorkBody } from './work.ts'
import { all, canonical, completed, execute, one, ulid, write } from './store.ts'
import { Refusal, requireCondition, requireIdentifier, validate } from './contracts.ts'
import type { InstanceRecord } from './targets.ts'
import { findInstance, instanceList, slotKind, targetRevision } from './targets.ts'
import type { HookOwner } from './resets.ts'
import {
	endHook,
	gateCleanups,
	hookOpen,
	hookOwner,
	hookSeconds,
	markerFor,
	openHooks,
	owe,
	owedCleanups,
	ownerLives,
	startHook,
	runHook,
	runHookInChild,
} from './resets.ts'
import { settleEnded } from './cleanups.ts'
import { hold, ownerEnv, signalHeld } from './processes.ts'
import { checkmateScript } from './sessions.ts'
import {
	addEvent as addWorkEvent,
	endLostProcesses,
	hostSessionState,
	insertCancel,
	insertWork,
	liveClaim,
	loadWork,
	openDuplicate,
	openFences,
	ownedRecords,
	recordWorkFailure,
	settleFences,
	settlePending,
	settleWork,
	tokenWork,
	withdrawWork,
	workSubjects,
	workTypes,
} from './work.ts'
import { cleanupKey, prepareKey, requireFactoryRoute } from './factory-work.ts'
import { recordEffects, requireNoRecordWriter } from './record-state.ts'

export type LeaseNeed = {
	targetId: string
	instanceId: string
	build: string
	testers: number
	markerId: string
	marker?: string
	prepares: boolean
	reset: Profile['reset']
	rules?: Profile['leases']
	roles?: LeaseRole[]
	also?: LeaseNeed[]
}
export type LeaseRole = { testId: string; label: string; kind: string }

export const leaseRetrySeconds = 5
export const leasesSubject = 'leases'

const leasesActor = 'checkmate:leases'

type Step = { at: string; operationId: string; detail: Record<string, unknown> } | null
// The prepare command of a grant, frozen at the grant on its slot lease.
type FrozenPrepare = { command: string[]; seconds: number }
export type Lease = {
	leaseId: string
	workId: string
	claim: number
	targetId: string
	instanceId: string
	kind: string
	markerId: string
	order: number
	requested: Step
	granted: Step
	// The latest owner of the prepare command of this grant.
	preparing: Step
	prepared: Step
	// The prepare command of an owner ended with no prepared target.
	prepare_failed: Step
	released: Step
	refused: Step
}
export type LeaseState = 'waiting' | 'granted' | 'released' | 'refused'
type Request = Pick<Lease, 'workId' | 'claim' | 'targetId' | 'instanceId' | 'markerId'>
type Unit = { kind: string; count: number }
type OpenCleanup = { workId: string; state: string }
type Hold = {
	lease: Lease
	why: 'held' | 'prepare' | 'fence' | 'processes' | 'cleanup' | 'factory'
	detail?: string
	// The open factory.cleanup work of a Factory grant, or null when none is requested.
	cleanup?: OpenCleanup | null
	fenceUntil?: number
	// The factory.prepare work of a live Factory grant with no prepared data.
	prepare?: PrepareWork
}
type PrepareWork = { workId: string; state: string; ended: boolean }

const steps = ['requested', 'granted', 'preparing', 'prepared', 'prepare_failed', 'released', 'refused'] as const
const stepColumns = steps
	.map(
		(step) =>
			`(SELECT json_object('at', e.at, 'operationId', e.operation_id, 'detail', json(e.detail)) FROM lease_events e
				WHERE e.lease_id = l.lease_id AND e.step = '${step}' ORDER BY e.rowid DESC LIMIT 1) AS ${step}`
	)
	.join(', ')
const has = (step: string) =>
	`EXISTS (SELECT 1 FROM lease_events e WHERE e.lease_id = l.lease_id AND e.step = '${step}')`
const waitingRows = `NOT ${has('granted')} AND NOT ${has('released')} AND NOT ${has('refused')}`

type LeaseRow = {
	position: number
	lease_id: string
	work_id: string
	claim: number
	target_id: string
	instance_id: string
	kind: string
	marker_id: string
} & Record<(typeof steps)[number], string | null>

function leases(store: Store, where: string, ...parameters: Array<string | number | null>): Lease[] {
	return all<LeaseRow>(
		store,
		`SELECT l.rowid AS position, l.lease_id, l.work_id, l.claim, l.target_id, l.instance_id, l.kind,
			l.marker_id, ${stepColumns} FROM leases l WHERE ${where} ORDER BY l.rowid`,
		...parameters
	).map((row) => ({
		leaseId: row.lease_id,
		workId: row.work_id,
		claim: row.claim,
		targetId: row.target_id,
		instanceId: row.instance_id,
		kind: row.kind,
		markerId: row.marker_id,
		order: row.position,
		requested: row.requested ? JSON.parse(row.requested) : null,
		granted: row.granted ? JSON.parse(row.granted) : null,
		preparing: row.preparing ? JSON.parse(row.preparing) : null,
		prepared: row.prepared ? JSON.parse(row.prepared) : null,
		prepare_failed: row.prepare_failed ? JSON.parse(row.prepare_failed) : null,
		released: row.released ? JSON.parse(row.released) : null,
		refused: row.refused ? JSON.parse(row.refused) : null,
	}))
}

export function leaseState(lease: Lease): LeaseState {
	if (lease.refused) return 'refused'
	if (lease.released) return 'released'
	return lease.granted ? 'granted' : 'waiting'
}

function addEvent(
	store: Store,
	leaseId: string,
	step: (typeof steps)[number],
	detail: Record<string, unknown>,
	operationId: string,
	at: string
) {
	execute(
		store,
		'INSERT INTO lease_events (lease_id, at, step, detail, operation_id) VALUES (?, ?, ?, ?, ?)',
		leaseId,
		at,
		step,
		canonical(detail),
		operationId
	)
}

export type ResourceRecord = {
	targetId: string
	instanceId: string
	kind: string
	resourceId: string
	references: string[]
	facts: string | null
	retired: boolean
}

export function resourceList(store: Store, targetId: string, instanceId?: string): ResourceRecord[] {
	return all<{ instance_id: string; kind: string; resource_id: string; body: string; retired: number }>(
		store,
		`SELECT r.instance_id, r.kind, r.resource_id, coalesce(
			(SELECT e.body FROM resource_edits e WHERE e.target_id = r.target_id AND e.instance_id = r.instance_id
				AND e.kind = r.kind AND e.resource_id = r.resource_id ORDER BY e.rowid DESC LIMIT 1), r.body) AS body,
			EXISTS (SELECT 1 FROM resource_retirements x
				WHERE x.target_id = r.target_id AND x.instance_id = r.instance_id AND x.kind = r.kind
				AND x.resource_id = r.resource_id) AS retired
			FROM resources r WHERE r.target_id = ? AND (? IS NULL OR r.instance_id = ?) ORDER BY r.rowid`,
		targetId,
		instanceId ?? null,
		instanceId ?? null
	).map((row) => {
		const body = JSON.parse(row.body) as Resource
		return {
			targetId,
			instanceId: row.instance_id,
			kind: row.kind,
			resourceId: row.resource_id,
			references: body.references ?? [],
			facts: body.facts ?? null,
			retired: Boolean(row.retired),
		}
	})
}

function pool(store: Store, targetId: string, instanceId: string, kind: string) {
	return resourceList(store, targetId, instanceId).filter((item) => item.kind === kind && !item.retired)
}

export type ResourceInput = { targetId: string; instanceId: string; kind: string; resourceId: string }

export function editResource(store: Store, actor: string | undefined, input: ResourceInput & { resource: unknown }) {
	return write(
		store,
		{ actor, command: 'target resource edit', subject: input.targetId, input },
		(operationId, at) => {
			const { targetId, instanceId, kind, resourceId } = input

			requireCondition(
				one(
					store,
					'SELECT 1 FROM resources WHERE target_id = ? AND instance_id = ? AND kind = ? AND resource_id = ?',
					targetId,
					instanceId,
					kind,
					resourceId
				),
				`Unknown resource ${targetId}/${instanceId}/${kind}/${resourceId}.`
			)
			requireCondition(
				input.resource && typeof input.resource === 'object' && !Array.isArray(input.resource),
				'Give a resource patch object.'
			)
			const current = resourceList(store, targetId, instanceId).find(
				(item) => item.kind === kind && item.resourceId === resourceId
			)!
			const { kind: renameKind, resourceId: renameId, ...fields } = input.resource as Record<string, unknown>
			const nextKind = renameKind === undefined ? kind : requireIdentifier(renameKind, 'resource kind')
			const nextId = renameId === undefined ? resourceId : requireIdentifier(renameId, 'resource ID')
			const rename = nextKind !== kind || nextId !== resourceId
			if (rename) {
				const held = holds(store, { targetId, instanceId }, new Date(at)).find(
					({ lease }) => lease.kind === kind && lease.granted?.detail.resourceId === resourceId
				)
				requireCondition(!held, held ? holdText(held) : '')
				requireCondition(
					nextKind !== slotKind,
					`The kind ${slotKind} is the slot of an instance. Use another kind.`
				)
				requireCondition(
					!resourceList(store, targetId, instanceId).some(
						(item) => item.kind === nextKind && item.resourceId === nextId
					),
					`Resource ${targetId}/${instanceId}/${nextKind}/${nextId} already exists. Choose a new ID.`
				)
			} else requireNoRecordWriter(store, { kind: 'instance', id: instanceId, targetId }, at)
			const body = canonical(
				validate(
					'resource',
					Object.fromEntries(
						Object.entries({
							references: current.references,
							facts: current.facts,
							...fields,
						}).filter(([, value]) => value !== null)
					)
				)
			)
			if (rename) {
				if (!current.retired)
					execute(
						store,
						'INSERT INTO resource_retirements VALUES (?, ?, ?, ?, ?)',
						targetId,
						instanceId,
						kind,
						resourceId,
						operationId
					)
				execute(
					store,
					'INSERT INTO resources VALUES (?, ?, ?, ?, ?, ?)',
					targetId,
					instanceId,
					nextKind,
					nextId,
					body,
					operationId
				)
			} else
				execute(
					store,
					'INSERT INTO resource_edits VALUES (?, ?, ?, ?, ?, ?)',
					targetId,
					instanceId,
					kind,
					resourceId,
					body,
					operationId
				)
			return {
				reply: completed(`${targetId}/${instanceId}/${nextKind}/${nextId}`, {
					kind: nextKind,
					resourceId: nextId,
					pinned: recordEffects(store, 'target', targetId, at, instanceId),
				}),
				subjects: [`target:${targetId}`, leasesSubject],
			}
		}
	)
}

// A resource record holds names, facts, and references to host secrets. It never holds a secret.
export function addResource(
	store: Store,
	actor: string | undefined,
	input: ResourceInput & { resource: unknown }
): Reply {
	return write(store, { actor, command: 'target resource add', subject: input.targetId, input }, (operationId) => {
		const instance = findInstance(store, input.targetId, input.instanceId)
		const kind = requireIdentifier(input.kind, 'resource kind')
		const resourceId = requireIdentifier(input.resourceId, 'resource ID')
		const subject = `${input.targetId}/${input.instanceId}/${kind}/${resourceId}`
		requireCondition(kind !== slotKind, `The kind ${slotKind} is the slot of an instance. Use another kind.`)
		requireCondition(!instance.retired, `Instance ${input.targetId}/${input.instanceId} is retired.`)
		const body = canonical(validate('resource', input.resource))
		const existing = resourceList(store, input.targetId, input.instanceId).find(
			(item) => item.kind === kind && item.resourceId === resourceId
		)
		if (existing) {
			requireCondition(!existing.retired, `Resource ${subject} is retired. Use a new resource ID.`)
			const stored = one<{ body: string }>(
				store,
				'SELECT body FROM resources WHERE target_id = ? AND instance_id = ? AND kind = ? AND resource_id = ?',
				input.targetId,
				input.instanceId,
				kind,
				resourceId
			)!.body
			requireCondition(
				stored === body,
				`Resource ${subject} exists. A resource does not change. Retire it and use a new resource ID.`
			)
			return { reply: completed(subject, { kind, resourceId, recorded: false }), subjects: [] }
		}
		execute(
			store,
			'INSERT INTO resources (target_id, instance_id, kind, resource_id, body, operation_id) VALUES (?, ?, ?, ?, ?, ?)',
			input.targetId,
			input.instanceId,
			kind,
			resourceId,
			body,
			operationId
		)
		return {
			reply: completed(subject, { kind, resourceId, recorded: true }),
			subjects: [`target:${input.targetId}`, leasesSubject],
		}
	})
}

// A retired resource is not granted again. A work that holds it keeps it until its lease ends.
export function retireResource(store: Store, actor: string | undefined, input: ResourceInput): Reply {
	return write(store, { actor, command: 'target resource retire', subject: input.targetId, input }, (operationId) => {
		const subject = `${input.targetId}/${input.instanceId}/${input.kind}/${input.resourceId}`
		const existing = resourceList(store, input.targetId, input.instanceId).find(
			(item) => item.kind === input.kind && item.resourceId === input.resourceId
		)
		requireCondition(
			existing,
			`Unknown resource: ${subject}. Run checkmate target resource list ${input.targetId}.`
		)
		if (existing.retired) return { reply: completed(subject, { recorded: false }), subjects: [] }
		execute(
			store,
			'INSERT INTO resource_retirements (target_id, instance_id, kind, resource_id, operation_id) VALUES (?, ?, ?, ?, ?)',
			input.targetId,
			input.instanceId,
			input.kind,
			input.resourceId,
			operationId
		)
		return { reply: completed(subject, { recorded: true }), subjects: [`target:${input.targetId}`, leasesSubject] }
	})
}

// How many works can use the instance at one time. A reset by a command, or by Factory, erases the data
// of other works, so such an instance has one slot. Null means no limit.
export function slotsOf(reset: Profile['reset'], declared: number | null): number | null {
	if (reset?.owner === 'factory') return 1
	if (reset?.owner === 'checkmate' && (reset.command || reset.cleanup)) return 1
	return declared
}

// Each instance with the slots that Checkmate counts under a data reset.
export function withSlots(reset: Profile['reset'], instances: InstanceRecord[]) {
	return instances.map((instance) => ({ ...instance, effectiveSlots: slotsOf(reset, instance.slots) }))
}

// The instances of a target with their slots under the latest profile.
export function instanceSlots(store: Store, targetId: string) {
	const latest = one<{ body: string }>(
		store,
		'SELECT body FROM profiles WHERE target_id = ? ORDER BY revision DESC LIMIT 1',
		targetId
	)
	return withSlots(latest ? (JSON.parse(latest.body) as Profile).reset : undefined, instanceList(store, targetId))
}

// The largest tester count that the account pools of the instance can serve.
export function testerLimit(store: Store, targetId: string, instanceId: string) {
	const rules = Object.entries(targetRevision(store, targetId).profile.leases ?? {})
	const sizes = rules
		.filter(([, rule]) => rule.per === 'tester')
		.map(([kind]) => pool(store, targetId, instanceId, kind).length)
		.filter((size) => size > 0)
	return sizes.length ? Math.min(...sizes) : Infinity
}

// The units that the work asks for, and each reason why Checkmate can never grant them as the target is
// configured now.
function roleSlots(roles: LeaseRole[], kind: string) {
	const counts = new Map<string, number>()
	const slots: LeaseRole[][] = []
	for (const role of roles) {
		if (role.kind !== kind) continue
		const index = counts.get(role.testId) ?? 0
		;(slots[index] ??= []).push(role)
		counts.set(role.testId, index + 1)
	}
	return slots
}

function planOf(store: Store, need: LeaseNeed) {
	const profile = targetRevision(store, need.targetId).profile
	const instance = findInstance(store, need.targetId, need.instanceId)
	const where = `${need.targetId}/${need.instanceId}`
	const refusals: string[] = []
	if (instance.retired) refusals.push(`Instance ${where} is retired.`)
	const units: Unit[] = [{ kind: slotKind, count: 1 }]
	const limits: number[] = []
	const rules = need.rules ?? profile.leases
	const kinds = new Set([...Object.keys(rules ?? {}), ...(need.roles ?? []).map(({ kind }) => kind)])
	for (const kind of kinds) {
		const rule = rules?.[kind]
		const size = pool(store, need.targetId, need.instanceId, kind).length
		const roles = roleSlots(need.roles ?? [], kind).length
		const count = Math.max(roles, rule?.per === 'tester' ? Math.max(1, need.testers) : 1)
		if (!size && !rule?.required && !roles) continue
		if (size < count) {
			refusals.push(
				`The work needs ${count} of the kind ${kind}, and instance ${where} has ${size}. Add one: checkmate target resource add ${need.targetId} ${need.instanceId} ${kind} <id>.`
			)
			continue
		}
		units.push({ kind, count })
		if (rule?.maxSeconds !== undefined) limits.push(rule.maxSeconds)
	}
	return { rules, units, refusals, maxSeconds: limits.length ? Math.min(...limits) : null }
}

// Why the prepare command of a grant can still touch the data: its hook has a record, or its owner lives
// and has stored no end. Undefined when it cannot. Only the slot lease of a grant has a prepare command.
function prepareLives(store: Store, slot: Lease) {
	if (hookOpen(store.workspace, slot.leaseId, 'prepare')) return 'its processes are not proven gone'
	const owner = slot.preparing?.detail as HookOwner | undefined
	const ended = !owner || slot.prepared || slot.prepare_failed?.detail.token === owner.token
	return !ended && ownerLives(owner) ? `process ${owner.pid} runs it` : undefined
}

// A function, because the modules of the hooks and of the leases load each other.
const openPrepare =
	() => `EXISTS (SELECT 1 FROM leases s JOIN lease_events p ON p.lease_id = s.lease_id AND p.step = 'preparing'
	WHERE s.work_id = l.work_id AND s.claim = l.claim AND s.kind = '${slotKind}'
	AND NOT EXISTS (SELECT 1 FROM lease_events d WHERE d.lease_id = s.lease_id AND d.step = 'prepared'))`

// A grant whose data Factory prepares and cleans. Its debt is its factory.cleanup work: the grant is unsettled until
// such a work has a result or a cancel. Functions, because the modules of the work and of the leases load each other.
const factoryGrant = (slot: string) =>
	`EXISTS (SELECT 1 FROM lease_events g WHERE g.lease_id = ${slot}.lease_id AND g.step = 'granted'
		AND g.detail ->> '$.reset' = 'factory')`
const unsettled = (slot: string) =>
	`NOT EXISTS (SELECT 1 FROM work w JOIN work_events e ON e.work_id = w.work_id
		WHERE w.type = 'factory.cleanup' AND w.dedupe_key = 'factory.cleanup:' || ${slot}.lease_id
		AND e.step IN ('result', 'cancelled'))`

function isFactoryGrant(slot: Lease) {
	return slot.granted?.detail.reset === 'factory'
}

function factoryUnsettled(store: Store, slot: Lease) {
	if (!isFactoryGrant(slot)) return false
	return Boolean(one(store, `SELECT 1 FROM leases s WHERE s.lease_id = ? AND ${unsettled('s')}`, slot.leaseId))
}

// The latest factory.prepare work of a Factory grant.
function latestPrepare(store: Store, slot: Lease) {
	return one<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE type = 'factory.prepare' AND dedupe_key = ? ORDER BY rowid DESC LIMIT 1",
		prepareKey(slot.leaseId)
	)?.work_id
}

// The factory.prepare work of a Factory grant that has no prepared data yet, with its state. It has ended when it
// can give no prepared data: the next lease request of the holder then gives the grant back.
function prepareWork(store: Store, slot: Lease, now: Date): PrepareWork | undefined {
	if (!isFactoryGrant(slot) || slot.prepared) return undefined
	const workId = latestPrepare(store, slot)
	if (!workId) return undefined
	const { events, state } = loadWork(store, workId, now)
	const reply = events.find((event) => event.step === 'result')?.detail.reply as { status?: string } | undefined
	const open = state.state === 'requested' || state.state === 'claimed'
	return { workId, state: state.state, ended: !open && reply?.status !== 'completed' }
}

// The open factory.cleanup work of a Factory grant, or null.
function openCleanup(store: Store, slot: Lease, now: Date): OpenCleanup | null {
	const open = openDuplicate(store, 'factory.cleanup', cleanupKey(slot.leaseId), now)
	return open ? { workId: open.body.workId, state: open.state.state } : null
}

// Two leases of one claim are of one grant when one write granted them.
function sameGrant(a: Lease, b: Lease) {
	return a.granted?.operationId === b.granted?.operationId
}

// The slot lease of the grant of a lease. It names the grant: the hook and the debt of a grant have its ID.
function slotOf(store: Store, lease: Lease) {
	if (lease.kind === slotKind) return lease
	return claimLeases(store, lease.workId, lease.claim).find(
		(other) => other.kind === slotKind && sameGrant(other, lease) && sameInstance(other, lease)
	)
}

// The one rule of a free resource. A lease holds its resource until its grant has fully ended: it has a
// stored release, the prepare hook of the grant cannot touch the data, the processes of its claim are
// proven gone, the grant owes no cleanup, and Factory has cleaned the data of a Factory grant. A debt has
// the ID of its own grant, so a later grant, also one for the same data, waits for it.
function holds(store: Store, instance?: { targetId: string; instanceId: string }, now = new Date()): Hold[] {
	const records = ownedRecords(store)
	const fences = openFences(store)
	const debts = owedCleanups(store).map((item) => item.leaseId)
	const named = [...debts, ...openHooks(store.workspace, 'prepare')]
	const rows = leases(
		store,
		`(? IS NULL OR (l.target_id = ? AND l.instance_id = ?)) AND ${has('granted')}
			AND (NOT ${has('released')} OR l.work_id IN (SELECT value FROM json_each(?)) OR ${openPrepare()}
			OR EXISTS (SELECT 1 FROM leases s WHERE s.work_id = l.work_id AND s.claim = l.claim
				AND s.lease_id IN (SELECT value FROM json_each(?)))
			OR EXISTS (SELECT 1 FROM leases s WHERE s.work_id = l.work_id AND s.claim = l.claim
				AND s.kind = '${slotKind}' AND ${factoryGrant('s')} AND ${unsettled('s')}))`,
		instance?.targetId ?? null,
		instance?.targetId ?? null,
		instance?.instanceId ?? null,
		JSON.stringify([...records, ...fences].map((record) => record.workId)),
		JSON.stringify(named)
	)
	return rows.flatMap((lease): Hold[] => {
		const slot = slotOf(store, lease)
		if (!lease.released) return [{ lease, why: 'held', prepare: slot && prepareWork(store, slot, now) }]
		const fence = fences.find((item) => item.workId === lease.workId && item.claim === lease.claim)
		if (fence)
			return [
				{
					lease,
					why: 'fence',
					detail: fence.cause,
					fenceUntil: Date.parse(fence.endedAt) + fence.seconds * 1000,
				},
			]
		const prepare = slot && prepareLives(store, slot)
		if (prepare) return [{ lease, why: 'prepare', detail: prepare }]
		if (records.some((record) => record.workId === lease.workId && record.claim === lease.claim))
			return [{ lease, why: 'processes' }]
		if (slot && debts.includes(slot.leaseId)) return [{ lease, why: 'cleanup' }]
		if (slot && factoryUnsettled(store, slot))
			return [{ lease, why: 'factory', cleanup: openCleanup(store, slot, now) }]
		return []
	})
}

// Why the data of a grant is in use, so its cleanup must not start: its lease is not released, its
// prepare hook can still touch the data, or the processes of its claim are not proven gone. The cleanup
// settler calls this in the write that takes the debt, after the write lock. A claim that only the clock
// has expired still holds its lease: checkmate work recover stores the expiry.
export function leaseInUse(store: Store, leaseId: string): string | undefined {
	const slot = leases(store, 'l.lease_id = ?', leaseId)[0]
	if (!slot) return undefined
	if (!slot.released && !slot.refused)
		return `work ${slot.workId} holds a lease on the data of ${slot.markerId}. Wait for the work, or stop it: checkmate work cancel ${slot.workId} --reason "<why>". Then run checkmate work recover.`
	const prepare = prepareLives(store, slot)
	if (prepare)
		return `the prepare command of work ${slot.workId} can still run: ${prepare}. Run checkmate work recover.`
	if (openFences(store, slot.workId).some((fence) => fence.claim === slot.claim))
		return `the host session of work ${slot.workId} has not confirmed that its agents ended. To free it now: checkmate work unfence ${slot.workId} --reason "<why>".`
	if (ownedRecords(store).some((record) => record.workId === slot.workId && record.claim === slot.claim))
		return `the processes of work ${slot.workId} are not proven gone. Run checkmate work recover.`
	return undefined
}

gateCleanups(leaseInUse)

// Ends the processes of each prepare hook that has ended, through the one function that ends processes.
// A prepare hook has ended when its lease has ended, or when its owner is gone and stored no end. The
// hook of a live grant with a prepared target stays: its processes belong to the grant.
export function endLostHooks(store: Store) {
	for (const key of openHooks(store.workspace, 'prepare')) {
		const slot = leases(store, 'l.lease_id = ?', key)[0]
		const owner = slot?.preparing?.detail as HookOwner | undefined
		const live = slot && leaseState(slot) === 'granted' && (slot.prepared || (owner && ownerLives(owner)))
		if (!live) endHook(store.workspace, key, 'prepare')
	}
}

function resourceText(lease: Lease) {
	return lease.kind === slotKind
		? `a slot of ${lease.targetId}/${lease.instanceId}`
		: `${lease.kind} ${String(lease.granted?.detail.resourceId)} of ${lease.targetId}/${lease.instanceId}`
}

function holdText({ lease, why, detail, cleanup, prepare }: Hold) {
	if (why === 'factory')
		return cleanup
			? `Work ${lease.workId} gave back ${resourceText(lease)}, and Factory has not cleaned the data of ${lease.markerId}: work ${cleanup.workId} (factory.cleanup) is ${cleanup.state}. Factory finishes it. A person can take it in the review UI, or drop the cleanup: checkmate work cancel ${cleanup.workId} --reason "<why>".`
			: `Work ${lease.workId} gave back ${resourceText(lease)}, and the Factory cleanup of ${lease.markerId} is not requested yet. Run checkmate work recover.`
	if (why === 'held' && prepare?.ended)
		return `Work ${lease.workId} holds ${resourceText(lease)}. It waits for Factory to prepare the data: work ${prepare.workId} (factory.prepare) ended as ${prepare.state}. The next lease request of work ${lease.workId} gives the slot back. To free it now: checkmate work cancel ${lease.workId} --reason "<why>".`
	if (why === 'held' && prepare)
		return `Work ${lease.workId} holds ${resourceText(lease)}. It waits for Factory to prepare the data: work ${prepare.workId} (factory.prepare) is ${prepare.state}.`
	if (why === 'held')
		return `Work ${lease.workId} holds ${resourceText(lease)}. Wait for the work, or stop it: checkmate work cancel ${lease.workId} --reason "<why>".`
	if (why === 'fence')
		return `Work ${lease.workId} gave back ${resourceText(lease)}, but the host session has not confirmed that its agents ended. The claim ended: ${detail}. The next step of that session confirms it, or the hold ends one session period after the end. To free it now: checkmate work unfence ${lease.workId} --reason "<why>".`
	if (why === 'prepare')
		return `Work ${lease.workId} gave back ${resourceText(lease)}, but its prepare command can still run: ${detail}. Run checkmate work recover.`
	if (why === 'processes')
		return `Work ${lease.workId} gave back ${resourceText(lease)}, but its processes are not proven gone. Run checkmate work recover.`
	return `Work ${lease.workId} gave back ${resourceText(lease)}, but the cleanup of ${lease.markerId} is owed. Run checkmate work recover. If the cleanup command fails, correct it and run checkmate cleanup ${lease.markerId}, or drop the debt: checkmate cleanup ${lease.markerId} --forget.`
}

// What holds an instance now, one sentence for each hold. A delivery does not redeploy an instance that is held.
export function instanceHolds(store: Store, targetId?: string, instanceId?: string, now?: Date, workIds?: string[]) {
	return holds(store, targetId && instanceId ? { targetId, instanceId } : undefined, now)
		.filter(({ lease }) => workIds === undefined || workIds.includes(lease.workId))
		.map(holdText)
}

function sameRequest(a: Pick<Lease, 'workId' | 'claim'>, b: Pick<Lease, 'workId' | 'claim'>) {
	return a.workId === b.workId && a.claim === b.claim
}

function sameInstance(a: Pick<Lease, 'targetId' | 'instanceId'>, b: Pick<Lease, 'targetId' | 'instanceId'>) {
	return a.targetId === b.targetId && a.instanceId === b.instanceId
}

export function instanceRequiresLease(store: Store, targetId: string, instanceId: string, profile: Profile) {
	const instance = findInstance(store, targetId, instanceId)
	return (
		slotsOf(profile.reset, instance.slots) !== null ||
		Object.keys(profile.leases ?? {}).length > 0 ||
		holds(store, { targetId, instanceId }).some(
			({ lease }) => lease.kind !== slotKind || typeof lease.granted?.detail.slots === 'number'
		)
	)
}

// The requests that wait on one instance, oldest first.
function queue(store: Store, targetId: string, instanceId: string) {
	const waiting = leases(store, `l.target_id = ? AND l.instance_id = ? AND ${waitingRows}`, targetId, instanceId)
	return waiting.filter((lease, index) => waiting.findIndex((other) => sameRequest(other, lease)) === index)
}

type Grant = { kind: string; resourceId: string | null }

// The slots of an instance now: the profile of now, and each slot hold that keeps the slots that its grant
// stored. So a grant with one slot holds the instance alone until it is settled, also after a profile change.
function slotCapacity(store: Store, own: Request, reset: Profile['reset'], held: Hold[]) {
	const declared = findInstance(store, own.targetId, own.instanceId).slots
	const limits = [
		slotsOf(reset, declared),
		slotsOf(targetRevision(store, own.targetId).profile.reset, declared),
		...held.filter((hold) => hold.lease.kind === slotKind).map((hold) => hold.lease.granted!.detail.slots),
	].filter((limit) => typeof limit === 'number')
	return limits.length ? Math.min(...limits) : null
}

// Decides one waiting request against the stored state: the oldest request on the instance goes first,
// and it gets each unit that it asked for, or none.
function availability(
	store: Store,
	own: Request,
	units: Unit[],
	reset: Profile['reset'],
	now: number
): { grant: Grant[]; slots: number | null } | { wait: string[]; position: number; recoverable: boolean } {
	const waiting = queue(store, own.targetId, own.instanceId)
	const ahead = waiting.slice(
		0,
		Math.max(
			0,
			waiting.findIndex((lease) => sameRequest(lease, own))
		)
	)
	if (ahead.length)
		return {
			wait: ahead.map((lease) => `Work ${lease.workId} asked first and waits.`),
			position: ahead.length + 1,
			recoverable: false,
		}
	const held = holds(store, own, new Date(now))
	const slots = slotCapacity(store, own, reset, held)
	const reasons: string[] = []
	const blocking: Hold[] = []
	const grant: Grant[] = []
	for (const unit of units) {
		const busy = held.filter((hold) => hold.lease.kind === unit.kind)
		if (unit.kind === slotKind) {
			if (slots !== null && busy.length >= slots) blocking.push(...busy)
			else grant.push({ kind: slotKind, resourceId: null })
			continue
		}
		const free = pool(store, own.targetId, own.instanceId, unit.kind)
			.map((item) => item.resourceId)
			.filter((id) => !busy.some((hold) => hold.lease.granted?.detail.resourceId === id))
		if (free.length >= unit.count)
			grant.push(...free.slice(0, unit.count).map((id) => ({ kind: unit.kind, resourceId: id })))
		else if (busy.length) blocking.push(...busy)
		else
			reasons.push(
				`Instance ${own.targetId}/${own.instanceId} has ${free.length} of the kind ${unit.kind}, and the work needs ${unit.count}.`
			)
	}
	if (!reasons.length && !blocking.length) return { grant, slots }
	return {
		wait: [...new Set([...blocking.map(holdText), ...reasons])],
		position: 1,
		// A hold that is not a live lease ends when the recovery ends the processes and runs the cleanup. The
		// recovery does not do the open cleanup work of Factory.
		recoverable: blocking.some((hold) =>
			hold.why === 'fence' ? hold.fenceUntil! <= now : hold.why !== 'held' && !hold.cleanup
		),
	}
}

function unitsOf(rows: Lease[]): Unit[] {
	const kinds = [...new Set(rows.map((lease) => lease.kind))]
	return kinds.map((kind) => ({ kind, count: rows.filter((lease) => lease.kind === kind).length }))
}

function claimLeases(store: Store, workId: string, claim: number) {
	return leases(store, 'l.work_id = ? AND l.claim = ?', workId, claim)
}

// The lease of a live claim: granted when it holds its resources, waiting when its request waits.
export function claimLease(store: Store, workId: string, claim: number): 'granted' | 'waiting' | null {
	const states = claimLeases(store, workId, claim).map(leaseState)
	if (states.includes('granted')) return 'granted'
	return states.includes('waiting') ? 'waiting' : null
}

// True when a claim of the work holds a slot of the instance that it can use now: granted, not released, and
// with its prepare ended when the grant has one. A write under the claim reads it after the write lock.
export function readySlot(store: Store, workId: string, targetId: string, instanceId: string) {
	return leases(
		store,
		'l.work_id = ? AND l.kind = ? AND l.target_id = ? AND l.instance_id = ?',
		workId,
		slotKind,
		targetId,
		instanceId
	).some((slot) => {
		if (leaseState(slot) !== 'granted') return false
		const prepares = isFactoryGrant(slot) || Boolean(slot.granted!.detail.prepare)
		return !prepares || Boolean(slot.prepared)
	})
}

function latestSlot(store: Store, markerId: string) {
	return leases(
		store,
		`l.marker_id = ? AND l.kind = ? AND ${has('granted')} AND
		EXISTS (SELECT 1 FROM work w WHERE w.work_id = l.work_id AND w.type IN ('qa.explore', 'qa.follow'))`,
		markerId,
		slotKind
	).at(-1)
}

export type ClaimInstance = { workId: string; claim: number; targetId: string; instanceId: string }

function grantedSlot(store: Store, key: ClaimInstance) {
	return claimLeases(store, key.workId, key.claim).find(
		(lease) => lease.kind === slotKind && sameInstance(lease, key) && leaseState(lease) === 'granted'
	)
}

export function grantContext(store: Store, key: ClaimInstance) {
	const slot = grantedSlot(store, key)
	if (!slot) return undefined
	return {
		marker: slot.granted!.detail.marker as string,
		facts: slot.prepared?.detail.facts as string | undefined,
	}
}

export function runGrantContext(
	store: Store,
	workId: string | undefined,
	runId: string,
	instance: Pick<ClaimInstance, 'targetId' | 'instanceId'>,
	at: string
) {
	if (!workId) return undefined
	const { body, state } = loadWork(store, workId, new Date(at))
	if (body.type !== 'qa.execute' || body.subject !== runId || state.state !== 'claimed' || !state.claim)
		return undefined
	return grantContext(store, { ...instance, workId, claim: state.claim.attempt })
}

// What the work needs, or undefined when it touches no instance and asks for no lease.
export function workNeed(store: Store, body: WorkBody) {
	return Object.hasOwn(workTypes, body.type) ? workTypes[body.type].needs?.(store, body) : undefined
}

function needOf(store: Store, body: WorkBody): LeaseNeed {
	const need = workNeed(store, body)
	requireCondition(need, `Work ${body.workId} of the type ${body.type} asks for no resource.`)
	return need
}

function resourceOf(lease: Lease) {
	const resourceId = (lease.granted?.detail.resourceId ?? null) as string | null
	const record = lease.granted?.detail.resource as Pick<ResourceRecord, 'references' | 'facts'> | undefined
	const roles = (lease.granted?.detail.roles ?? []) as LeaseRole[]
	return {
		leaseId: lease.leaseId,
		kind: lease.kind,
		resourceId,
		references: record?.references ?? [],
		facts: record?.facts ?? null,
		roles,
		targetId: lease.targetId,
		instanceId: lease.instanceId,
	}
}

// The prepare command that this caller owns now and must run: its grant, its owner token, and the command.
type Prepare = FrozenPrepare & { leaseId: string; token: string; marker: string }

function grantData(body: WorkBody, rows: Lease[], need: LeaseNeed) {
	const slot = rows.find((lease) => lease.kind === slotKind && sameInstance(lease, need))!
	return {
		workId: body.workId,
		claim: slot.claim,
		targetId: need.targetId,
		instanceId: need.instanceId,
		marker: slot.granted!.detail.marker as string,
		leases: rows.map(resourceOf),
		...(need.also?.length
			? {
					instances: rows
						.filter((lease) => lease.kind === slotKind)
						.map((lease) => ({
							targetId: lease.targetId,
							instanceId: lease.instanceId,
							marker: lease.granted?.detail.marker,
							facts: lease.prepared?.detail.facts ?? '',
						})),
				}
			: {}),
		facts: (slot.prepared?.detail.facts as string | undefined) ?? '',
		limitAt: (slot.granted!.detail.limitAt as string | null) ?? null,
	}
}

// The reply for a claim that holds its leases. The work can use the target only when the reply says
// granted. When the grant has a prepare command that did not run, one caller becomes its owner in this
// write and gets prepare: it runs the command and records the end. Each other caller gets preparing while
// the command of that owner can still run. The command is the one that the grant froze.
function heldReply(
	store: Store,
	body: WorkBody,
	rows: Lease[],
	need: LeaseNeed,
	recorded: boolean,
	operationId: string,
	at: string
): Reply {
	const data = grantData(body, rows, need)
	const slot = rows.find(
		(lease) =>
			lease.kind === slotKind && !lease.prepared && (isFactoryGrant(lease) || lease.granted?.detail.prepare)
	)
	if (!slot) return completed(body.workId, { lease: 'granted', ...data, prepare: null, recorded })
	if (isFactoryGrant(slot) && !slot.prepared)
		return factoryPrepared(store, body, rows, slot, data, recorded, operationId, at)
	const frozen = slot.granted!.detail.prepare as FrozenPrepare | null
	if (!frozen || slot.prepared) return completed(body.workId, { lease: 'granted', ...data, prepare: null, recorded })
	const lives = prepareLives(store, slot)
	if (lives) {
		const owner = slot.preparing?.detail as HookOwner | undefined
		const running = Boolean(owner && ownerLives(owner))
		return completed(body.workId, {
			lease: 'preparing',
			...data,
			waitsFor: [
				running
					? `The prepare command of this grant runs now: ${lives}.`
					: `An earlier prepare command of this grant stored no end: ${lives}. Run checkmate work recover.`,
			],
			position: 1,
			// The recovery ends the processes of a hook whose owner is gone. Then the next request runs the command.
			recoverable: !running,
			retryAfterSeconds: leaseRetrySeconds,
			recorded,
		})
	}
	const owner = hookOwner()
	addEvent(store, slot.leaseId, 'preparing', owner, operationId, at)
	const prepare: Prepare = {
		...frozen,
		leaseId: slot.leaseId,
		token: owner.token,
		marker: slot.granted!.detail.marker as string,
	}
	return completed(body.workId, { lease: 'preparing', ...data, prepare, recorded: true })
}

// Why the factory.prepare work of a grant ended with no prepared data.
function prepareEnd(workId: string, state: string, events: Array<{ step: string; detail: Record<string, unknown> }>) {
	const end = events.find((event) => event.step === state)?.detail ?? {}
	if (state === 'result')
		return `Factory could not prepare the data (work ${workId}): ${String((end.reply as { reason?: string }).reason)}`
	if (state === 'failed')
		return `Factory could not prepare the data (work ${workId}): ${(end.reasons as string[]).join(' ')}`
	if (state === 'cancelled') return `Work ${workId} (factory.prepare) was cancelled: ${String(end.reason)}`
	return `Work ${workId} (factory.prepare) expired before Factory prepared the data.`
}

// The reply for a Factory grant that has no prepared data yet. It reads the factory.prepare work of the grant. A
// result with prepared data stores the facts. Any other end stores the failure and gives the leases of the grant
// back. This is the only place that stores the end of the prepare of a Factory grant.
function factoryPrepared(
	store: Store,
	body: WorkBody,
	rows: Lease[],
	slot: Lease,
	data: ReturnType<typeof grantData>,
	recorded: boolean,
	operationId: string,
	at: string
): Reply {
	const workId = latestPrepare(store, slot)!
	const { events, state } = loadWork(store, workId, new Date(at))
	if (state.state === 'requested' || state.state === 'claimed')
		return completed(body.workId, {
			lease: 'preparing',
			...data,
			waitsFor: [`Factory prepares the data: work ${workId} (factory.prepare) is ${state.state}.`],
			position: 1,
			recoverable: false,
			retryAfterSeconds: leaseRetrySeconds,
			recorded,
		})
	const reply = events.find((event) => event.step === 'result')?.detail.reply as
		{ status: string; facts?: string } | undefined
	if (state.state === 'result' && reply?.status === 'completed') {
		const facts = reply.facts ?? ''
		addEvent(store, slot.leaseId, 'prepared', { facts, work: workId }, operationId, at)
		const held = claimLeases(store, slot.workId, slot.claim).filter((lease) => sameGrant(lease, slot))
		return heldReply(store, body, held, needOf(store, body), true, operationId, at)
	}
	const reason = prepareEnd(workId, state.state, events)
	addEvent(store, slot.leaseId, 'prepare_failed', { reason, work: workId }, operationId, at)
	releaseRows(
		store,
		rows.filter((lease) => sameGrant(lease, slot)),
		'prepare_failed',
		operationId,
		at,
		[reason]
	)
	return {
		status: 'rejected',
		subject: body.workId,
		reasons: [reason],
		hint: `Factory prepares the data of this target. Read work ${workId}, then start the work again.`,
		data: { workId: body.workId, lease: 'refused', recorded: true },
	}
}

// Asks Factory to prepare the data of a grant. The work has the resources of the grant that are not the slot.
function requestPrepare(
	store: Store,
	body: WorkBody,
	need: LeaseNeed,
	slotId: string,
	marker: string,
	grant: Grant[],
	operationId: string,
	at: string
) {
	requireFactoryRoute(store, 'factory.prepare')
	insertWork(store, operationId, at, leasesActor, {
		type: 'factory.prepare',
		subject: need.markerId,
		input: {
			targetId: need.targetId,
			instanceId: need.instanceId,
			marker,
			leaseId: slotId,
			resources: grant.flatMap((item) =>
				item.kind === slotKind ? [] : [{ kind: item.kind, resourceId: item.resourceId! }]
			),
		},
		cause: body.workId,
		dedupeKey: prepareKey(slotId),
		deadlineSeconds: null,
		attempts: 2,
	})
}

function plusSeconds(at: string, seconds: number) {
	return new Date(Date.parse(at) + seconds * 1000).toISOString()
}

// One write decides the request of a claim: granted, waiting, or refused. The caller holds the write lock,
// has read the claim as live at the time of the write, and has stored each expiry.
function decideRequest(
	store: Store,
	body: WorkBody,
	claim: ReturnType<typeof liveClaim>['claim'],
	operationId: string,
	at: string
): Reply {
	const need = needOf(store, body)
	const needs = [need, ...(need.also ?? [])]
	const reasons = needs.flatMap((group) => {
		const instance = findInstance(store, group.targetId, group.instanceId)
		return instance.build !== null && instance.build !== group.build
			? [
					'Instance ' +
						group.targetId +
						'/' +
						group.instanceId +
						' serves build ' +
						instance.build +
						'. This work needs build ' +
						group.build +
						'.',
				]
			: []
	})
	if (reasons.length) {
		recordWorkFailure(store, body, claim, 'resource_unavailable', reasons, operationId, at)
		return {
			status: 'rejected',
			subject: body.workId,
			reasons,
			data: { workId: body.workId, claim: claim.attempt, lease: 'refused', state: 'failed', recorded: true },
		}
	}
	const mine = claimLeases(store, body.workId, claim.attempt)
	const granted = mine.filter((lease) => leaseState(lease) === 'granted')
	if (granted.length) return heldReply(store, body, granted, need, false, operationId, at)
	const plans = needs.map((group) => ({ group, plan: planOf(store, group) }))
	let waiting = mine.filter((lease) => leaseState(lease) === 'waiting')
	if (
		waiting.length &&
		plans.some(
			({ group, plan }) =>
				canonical(unitsOf(waiting.filter((lease) => sameInstance(lease, group)))) !== canonical(plan.units)
		)
	) {
		for (const lease of waiting)
			addEvent(store, lease.leaseId, 'released', { cause: 'need_changed' }, operationId, at)
		waiting = []
	}
	if (!waiting.length) {
		for (const { group, plan } of plans)
			for (const unit of plan.units) {
				const roles = roleSlots(group.roles ?? [], unit.kind)
				for (let index = 0; index < unit.count; index++) {
					const leaseId = ulid()
					execute(
						store,
						'INSERT INTO leases (lease_id, work_id, claim, target_id, instance_id, kind, marker_id, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
						leaseId,
						body.workId,
						claim.attempt,
						group.targetId,
						group.instanceId,
						unit.kind,
						group.markerId,
						operationId
					)
					addEvent(
						store,
						leaseId,
						'requested',
						{
							consumer: claim.consumer,
							...(roles[index] ? { roles: roles[index] } : {}),
						},
						operationId,
						at
					)
				}
			}
		waiting = claimLeases(store, body.workId, claim.attempt).filter((lease) => leaseState(lease) === 'waiting')
	}
	const answer = { workId: body.workId, claim: claim.attempt, targetId: need.targetId, instanceId: need.instanceId }
	const refusals = plans.flatMap(({ plan }) => plan.refusals)
	if (refusals.length) {
		for (const lease of waiting) addEvent(store, lease.leaseId, 'refused', { reasons: refusals }, operationId, at)
		return {
			status: 'rejected',
			subject: body.workId,
			reasons: refusals,
			data: { ...answer, lease: 'refused', recorded: true },
		}
	}
	// All requests entered their queues in this write or one earlier write. No group can hold resources
	// until the entire request is first in its queues and fits on every instance.
	const decisions = plans.map(({ group, plan }) => ({
		group,
		plan,
		decision: availability(
			store,
			{ ...group, workId: body.workId, claim: claim.attempt },
			plan.units,
			group.reset,
			Date.parse(at)
		),
	}))
	const waits = decisions.flatMap(({ decision }) => ('wait' in decision ? [decision] : []))
	if (waits.length)
		return completed(body.workId, {
			...answer,
			lease: 'waiting',
			position: Math.max(...waits.map(({ position }) => position)),
			waitsFor: [...new Set(waits.flatMap(({ wait }) => wait))],
			recoverable: waits.some(({ recoverable }) => recoverable),
			retryAfterSeconds: leaseRetrySeconds,
		})
	const limits = decisions.flatMap(({ plan }) => (plan.maxSeconds === null ? [] : [plan.maxSeconds]))
	const limitAt = limits.length ? plusSeconds(at, Math.min(...limits)) : null
	for (const { group, plan, decision } of decisions) {
		if ('wait' in decision) throw Error('A waiting request cannot be granted.')
		grantGroup(
			store,
			body,
			group,
			waiting.filter((lease) => sameInstance(lease, group)),
			plan.rules,
			decision.grant,
			decision.slots,
			limitAt,
			operationId,
			at
		)
	}
	addWorkEvent(
		store,
		body.workId,
		{
			step: 'lease',
			who: claim.consumer,
			status: 'granted',
			detail: { claim: claim.attempt, leases: waiting.map((lease) => lease.leaseId), limitAt },
		},
		operationId,
		at
	)
	const held = claimLeases(store, body.workId, claim.attempt).filter((lease) => leaseState(lease) === 'granted')
	return heldReply(store, body, held, need, true, operationId, at)
}

function grantGroup(
	store: Store,
	body: WorkBody,
	need: LeaseNeed,
	rows: Lease[],
	rules: Profile['leases'],
	grants: Grant[],
	slots: number | null,
	limitAt: string | null,
	operationId: string,
	at: string
) {
	const marker = need.marker ?? markerFor(store, need.markerId)
	const { reset } = need
	const factory = need.prepares && reset?.owner === 'factory'
	const prepare: FrozenPrepare | null =
		need.prepares && reset?.command && !factory ? { command: reset.command, seconds: hookSeconds(reset) } : null
	const left = [...grants]
	const resources = resourceList(store, need.targetId, need.instanceId)
	for (const lease of rows) {
		const index = left.findIndex((grant) => grant.kind === lease.kind)
		const [grant] = left.splice(index, 1)
		const resource = resources.find(
			({ kind, resourceId }) => kind === grant.kind && resourceId === grant.resourceId
		)
		const roles = lease.requested?.detail.roles
		const detail =
			lease.kind === slotKind
				? { resourceId: null, marker, limitAt, prepare, slots, ...(factory ? { reset: 'factory' } : {}) }
				: {
						resourceId: grant.resourceId,
						perTester: rules?.[lease.kind]?.per === 'tester',
						implicit: Boolean(rules?.[lease.kind]),
						resource: { references: resource?.references ?? [], facts: resource?.facts ?? null },
						...(roles ? { roles } : {}),
					}
		addEvent(store, lease.leaseId, 'granted', detail, operationId, at)
	}
	// The cleanup debt belongs to the slot that prepared the instance.
	const slotId = rows.find((lease) => lease.kind === slotKind)!.leaseId
	if (factory) requestPrepare(store, body, need, slotId, marker, grants, operationId, at)
	else if (need.prepares) owe(store, need.markerId, reset, slotId, marker)
}

export function recover(store: Store) {
	settleWork(store)
	settleFences(store)
	endLostProcesses(store)
	settleEnded(store)
}

// Asks for the resources of a claimed work. The reply is granted, waiting, preparing, or refused. A
// preparing reply with prepare set makes the caller the one owner of the prepare command of that grant:
// leaseResources and awaitLease run it and record its end.
export function requestLeases(store: Store, actor: string | undefined, input: { token: string }): Reply {
	const workId = tokenWork(store, input.token)
	return write(
		store,
		{ actor, command: 'lease request', subject: workId ?? 'work', input: {} },
		(operationId, at) => {
			const { body, claim } = liveClaim(store, input.token, new Date(at))
			const settled = settlePending(store, operationId, at)
			const reply = decideRequest(store, body, claim, operationId, at)
			const changed = reply.data.recorded === true || settled.length > 0
			return {
				reply,
				subjects: changed
					? [...new Set([...workSubjects(body), ...settled.flatMap(workSubjects), leasesSubject])]
					: [],
			}
		}
	)
}

// The work of the token, when the token is of the live claim that holds this lease.
function heldBy(store: Store, token: string, slot: Lease, at: string) {
	try {
		const { body, claim } = liveClaim(store, token, new Date(at))
		return body.workId === slot.workId && claim.attempt === slot.claim ? body : undefined
	} catch {
		return undefined
	}
}

function refusedPrepare(workId: string, reasons: string[]): Reply {
	return {
		status: 'rejected',
		subject: workId,
		reasons,
		hint: 'Run the prepare command by hand, read its output, and fix it. Then start the work again.',
		data: { workId, lease: 'refused', recorded: true },
	}
}

// Records the end of the prepare command of one grant. Only the owner of that prepare records it, and
// only for the grant that it took. A command that failed gives the leases of the grant back. A command
// that ended after its grant was released is recorded as ended, and nothing else changes: the work did
// not get a prepared target. The record is bookkeeping of the grant, so the end is stored also when the
// claim is gone.
export function recordPrepared(
	store: Store,
	actor: string | undefined,
	input: { token: string },
	prepare: Pick<Prepare, 'leaseId' | 'token'>,
	result: HookResult
): Reply {
	const workId = tokenWork(store, input.token)
	// The write guard of a consumer refuses each write of a claim that is gone. This write must pass then
	// too: without the stored end, the slot waits on this owner. So the write checks the owner token and
	// the claim itself.
	const guard = store.work
	store.work = undefined
	try {
		return write(
			store,
			{ actor, command: 'lease prepare', subject: workId ?? 'work', input: { ok: result.ok } },
			recordEnd
		)
	} finally {
		store.work = guard
	}

	function recordEnd(operationId: string, at: string) {
		const slot = leases(store, 'l.lease_id = ?', prepare.leaseId)[0]
		requireCondition(slot, `Unknown lease: ${prepare.leaseId}`)
		requireCondition(
			slot.preparing?.detail.token === prepare.token && slot.prepare_failed?.detail.token !== prepare.token,
			`Another process owns the prepare command of work ${slot.workId} now.`
		)
		const grant = claimLeases(store, slot.workId, slot.claim).filter((lease) => sameGrant(lease, slot))
		const subjects = [slot.workId, leasesSubject]
		const fail = (reason: string) =>
			addEvent(store, slot.leaseId, 'prepare_failed', { token: prepare.token, reason }, operationId, at)
		if (slot.released) {
			fail(result.ok ? 'The grant ended before the prepare command ended.' : result.reason)
			return {
				reply: refusedPrepare(slot.workId, [
					`Work ${slot.workId} holds no lease now. Its grant ended while the prepare command ran.`,
				]),
				subjects,
			}
		}
		const failed = (reason: string) => {
			fail(reason)
			releaseRows(store, grant, 'prepare_failed', operationId, at, [reason])
			return { reply: refusedPrepare(slot.workId, [reason]), subjects }
		}
		if (!result.ok) return failed(result.reason)
		// A renamed or replaced route cannot receive the grant. Keep the end of the hook durable.
		try {
			guard?.(at)
		} catch (error) {
			if (!(error instanceof Refusal)) throw error
			return failed(error.message)
		}
		const body = heldBy(store, input.token, slot, at)
		if (!body) {
			fail('The claim ended before the prepare command ended.')
			return {
				reply: refusedPrepare(slot.workId, [`The claim of ${slot.workId} is not live now.`]),
				subjects,
			}
		}
		addEvent(store, slot.leaseId, 'prepared', { token: prepare.token, facts: result.stdout }, operationId, at)
		const rows = claimLeases(store, slot.workId, slot.claim).filter((lease) => leaseState(lease) === 'granted')
		return {
			reply: heldReply(store, body, rows, needOf(store, body), true, operationId, at),
			subjects: [...workSubjects(body), leasesSubject],
		}
	}
}

// The lease call of a consumer that is one command: the CLI. It waits for the prepare command before the
// reply. A server must not use this call: it stops the process while a command runs.
export function leaseResources(store: Store, actor: string | undefined, input: { token: string }): Reply {
	// The claim is checked before the recovery, which can run commands.
	liveClaim(store, input.token)
	recover(store)
	let reply = requestLeases(store, actor, input)
	while (reply.status === 'completed' && reply.data.prepare) {
		const prepare = reply.data.prepare as Prepare
		startHook(store.workspace, prepare.leaseId, 'prepare', prepare.token)
		const result = runHookInChild({ ...prepare, workspace: store.workspace, phase: 'prepare' })
		reply = endOfPrepare(store, prepare, recordPrepared(store, actor, input, prepare, result))
	}
	return reply
}

// The owner of a prepare hook that gave no prepared target ends the processes of the hook itself: the
// command has returned in this process, and the grant has no use for them.
function endOfPrepare(store: Store, prepare: Prepare, reply: Reply) {
	if (reply.status !== 'completed') endHook(store.workspace, prepare.leaseId, 'prepare')
	return reply
}

export type LeaseGrant = {
	marker: string
	facts: string
	leases: Array<{
		leaseId: string
		kind: string
		resourceId: string | null
		references: string[]
		facts: string | null
	}>
}

// The recovery in a child process. A built-in consumer that waits keeps its claim with its reports while
// the child ends lost processes and runs an owed cleanup command. The review UI server uses it too, so
// no command stops the server.
export function recoverInChild(workspace: string, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const child = spawn(process.execPath, [checkmateScript(), 'work', 'recover', '--workspace', workspace], {
			cwd: workspace,
			stdio: 'ignore',
			env: { ...process.env, ...ownerEnv(), CHECKMATE_WORK: undefined },
		})
		hold(child)
		const stop = () => signalHeld(child, 'SIGTERM')
		signal.addEventListener('abort', stop, { once: true })
		const end = () => {
			signal.removeEventListener('abort', stop)
			resolve()
		}
		child.once('error', end)
		child.once('close', end)
	})
}

function sleep(milliseconds: number, signal: AbortSignal) {
	return new Promise<void>((resolve) => {
		const timer = setTimeout(done, milliseconds)
		function done() {
			clearTimeout(timer)
			signal.removeEventListener('abort', done)
			resolve()
		}
		signal.addEventListener('abort', done, { once: true })
	})
}

// One lease request that does not stop the process: the prepare command runs as a child, and the process
// serves its other callers in that time. inWrite runs each of the two writes, so a server can set its
// write guard for one write only.
export async function leaseStep(
	store: Store,
	actor: string | undefined,
	input: { token: string; signal: AbortSignal },
	inWrite: (write: () => Reply) => Reply = (write) => write()
): Promise<Reply> {
	let reply = inWrite(() => requestLeases(store, actor, input))
	while (reply.status === 'completed' && reply.data.prepare) {
		const prepare = reply.data.prepare as Prepare
		startHook(store.workspace, prepare.leaseId, 'prepare', prepare.token)
		const result = await runHook(
			'prepare',
			store.workspace,
			prepare.command,
			prepare.marker,
			input.signal,
			prepare.seconds,
			prepare.token,
			prepare.leaseId
		)
		reply = endOfPrepare(
			store,
			prepare,
			inWrite(() => recordPrepared(store, actor, input, prepare, result))
		)
	}
	return reply
}

// The one call of a built-in consumer: it returns when the work holds each resource that it needs and the
// target is prepared. While the work waits, waiting gets the reasons, and the consumer keeps its claim
// with its own reports. A refusal comes back as reasons: the consumer fails its work with them.
export async function awaitLease(
	store: Store,
	actor: string | undefined,
	input: { token: string; signal: AbortSignal; waiting?: (waitsFor: string[], position: number) => void }
): Promise<{ grant: LeaseGrant } | { refused: string[] }> {
	for (;;) {
		input.signal.throwIfAborted()
		const reply = await leaseStep(store, actor, input)
		if (reply.status !== 'completed') return { refused: reply.reasons }
		if (reply.data.lease === 'granted') return { grant: reply.data as unknown as LeaseGrant }
		input.waiting?.(reply.data.waitsFor as string[], reply.data.position as number)
		if (reply.data.recoverable) await recoverInChild(store.workspace, input.signal)
		await sleep(leaseRetrySeconds * 1000, input.signal)
	}
}

// The one place that releases granted leases. The open factory.prepare work of a released Factory grant ends
// with the grant, in the same transaction.
function releaseRows(store: Store, rows: Lease[], cause: string, operationId: string, at: string, reasons?: string[]) {
	const open = rows.filter((lease) => !lease.released && !lease.refused)
	for (const lease of open) {
		addEvent(store, lease.leaseId, 'released', reasons ? { cause, reasons } : { cause }, operationId, at)
		if (lease.kind !== slotKind || !isFactoryGrant(lease)) continue
		const prepare = openDuplicate(store, 'factory.prepare', prepareKey(lease.leaseId), new Date(at))
		if (prepare)
			withdrawWork(
				store,
				prepare.body.workId,
				operationId,
				at,
				leasesActor,
				`The lease of work ${lease.workId} ended.`
			)
	}
	return open.length
}

// Each event that ends a claim calls this in its own transaction, so no lease outlives its claim.
export function releaseLeasesOf(store: Store, workId: string, cause: string, operationId: string, at: string) {
	return releaseRows(store, leases(store, 'l.work_id = ?', workId), cause, operationId, at)
}

// Gives back the leases of a live claim, or withdraws its request. The resources stay held until the
// processes of the claim are gone and its cleanup has run.
export function releaseResources(store: Store, actor: string | undefined, input: { token: string }): Reply {
	const workId = tokenWork(store, input.token)
	return write(
		store,
		{ actor, command: 'lease release', subject: workId ?? 'work', input: {} },
		(operationId, at) => {
			const { body, claim } = liveClaim(store, input.token, new Date(at))
			const rows = claimLeases(store, body.workId, claim.attempt)
			const ended = body.type === 'qa.execute'
			const released = ended
				? rows.filter((lease) => !lease.released && !lease.refused).length
				: releaseRows(store, rows, 'released', operationId, at)
			if (ended)
				insertCancel(store, operationId, at, claim.consumer, {
					workId: body.workId,
					reason: 'The tester released the leases.',
				})
			return {
				reply: completed(body.workId, {
					workId: body.workId,
					claim: claim.attempt,
					released,
					recorded: ended || released > 0,
					...(ended ? { state: 'cancelled' } : {}),
				}),
				subjects: ended || released ? [...workSubjects(body), leasesSubject] : [],
			}
		}
	)
}

// The released slot leases of Factory grants whose cleanup is due now: the grant is unsettled, no cleanup work is
// open, and the data is not in use.
function cleanupsDue(store: Store, now: Date) {
	return leases(
		store,
		`l.kind = ? AND ${has('released')} AND ${factoryGrant('l')} AND ${unsettled('l')}`,
		slotKind
	).filter((slot) => !openCleanup(store, slot, now) && !leaseInUse(store, slot.leaseId))
}

// Requests the factory.cleanup work of each released Factory grant that needs one. A failed or expired cleanup work
// leaves the grant unsettled, so the next call requests it again. A result or a cancel settles it. The write is
// bookkeeping of the store, so it passes also under the write guard of a claim that is gone.
export function requestFactoryCleanups(store: Store): string[] {
	if (!cleanupsDue(store, new Date()).length) return []
	const guard = store.work
	store.work = undefined
	try {
		const reply = write(
			store,
			{ actor: leasesActor, command: 'lease cleanup', subject: leasesSubject, input: {} },
			(operationId, at, writer) => {
				const requested = cleanupsDue(store, new Date(at)).map(
					(slot) =>
						insertWork(store, operationId, at, writer, {
							type: 'factory.cleanup',
							subject: slot.markerId,
							input: {
								targetId: slot.targetId,
								instanceId: slot.instanceId,
								marker: slot.granted!.detail.marker as string,
								leaseId: slot.leaseId,
							},
							cause: slot.workId,
							dedupeKey: cleanupKey(slot.leaseId),
							deadlineSeconds: null,
							attempts: 2,
						}).body
				)
				return {
					reply: completed(leasesSubject, { requested: requested.map((body) => body.workId) }),
					subjects: requested.length ? [...requested.flatMap(workSubjects), leasesSubject] : [],
				}
			}
		)
		return reply.data.requested as string[]
	} finally {
		store.work = guard
	}
}

// The lines that a tester gets about its leases: the facts of the prepare command and its own account.
// A tester gets the account of its own number. A reader with no number gets the first one.
export function leaseRules(store: Store, markerId: string, tester = 0) {
	return rulesOfGrant(store, latestSlot(store, markerId), tester)
}

export function runLeaseRules(store: Store, key: ClaimInstance, testId?: string) {
	return rulesOfGrant(store, grantedSlot(store, key), 0, testId)
}

function rulesOfGrant(store: Store, slot: Lease | undefined, tester: number, testId?: string) {
	if (!slot) return []
	const rows = claimLeases(store, slot.workId, slot.claim).filter(
		(lease) => sameGrant(lease, slot) && sameInstance(lease, slot)
	)
	const facts = slot.prepared?.detail.facts as string | undefined
	const lines = facts ? [`Facts for this run (from the prepare command, not secrets): ${facts}`] : []
	for (const lease of rows) {
		const item = resourceOf(lease)
		for (const role of item.roles.filter((role) => role.testId === testId)) {
			lines.push(
				`Account role ${role.label}: use leased ${item.kind} ${item.resourceId} of ${item.targetId}/${item.instanceId}.`
			)
			if (item.facts) lines.push(`Facts for role ${role.label}: ${item.facts}`)
			if (item.references.length)
				lines.push(`The host has the references for ${role.label}: ${item.references.join(', ')}.`)
		}
	}
	for (const kind of new Set(rows.filter((lease) => lease.kind !== slotKind).map((lease) => lease.kind))) {
		const ofKind = rows.filter((lease) => lease.kind === kind)
		const named = ofKind.some((lease) => resourceOf(lease).roles.some((role) => role.testId === testId))
		if (named) continue
		const implicit = ofKind.filter((lease) => lease.granted?.detail.implicit)
		if (!implicit.length) continue
		if (!ofKind.length) continue
		const perTester = implicit[0].granted!.detail.perTester ?? implicit.length > 1
		const own = perTester ? [implicit[tester] ?? implicit[0]] : implicit.slice(0, 1)
		for (const item of own.map(resourceOf))
			lines.push(
				[
					`Leased ${kind}: ${item.resourceId}. Use only this ${kind}. No other test uses it now.`,
					item.facts ? `Facts: ${item.facts}` : '',
					item.references.length
						? `Its secrets are with the host, under: ${item.references.join(', ')}.`
						: '',
				]
					.filter(Boolean)
					.join(' ')
			)
	}
	return lines
}

function workOf(store: Store, workId: string) {
	const row = one<{ type: string; subject: string }>(
		store,
		'SELECT type, subject FROM work WHERE work_id = ?',
		workId
	)!
	return { workId, type: row.type, subject: row.subject }
}

function shown(store: Store, lease: Lease) {
	return {
		...workOf(store, lease.workId),
		leaseId: lease.leaseId,
		claim: lease.claim,
		consumer: (lease.requested?.detail.consumer ?? null) as string | null,
		targetId: lease.targetId,
		instanceId: lease.instanceId,
		kind: lease.kind,
		resourceId: (lease.granted?.detail.resourceId ?? null) as string | null,
		state: leaseState(lease),
		requestedAt: lease.requested?.at ?? null,
		grantedAt: lease.granted?.at ?? null,
		limitAt: (lease.granted?.detail.limitAt ?? null) as string | null,
		endedAt: lease.released?.at ?? lease.refused?.at ?? null,
		cause: (lease.released?.detail.cause ?? null) as string | null,
		reasons: (lease.refused?.detail.reasons ?? lease.released?.detail.reasons ?? []) as string[],
	}
}

export type ShownLease = ReturnType<typeof shown>

// Each lease of one work, oldest first, for the work page and work show.
export function workLeases(store: Store, workId: string) {
	const held = holds(store).filter((hold) => hold.lease.workId === workId)
	return leases(store, 'l.work_id = ?', workId).map((lease) => {
		const hold = held.find((item) => item.lease.leaseId === lease.leaseId)
		return {
			...shown(store, lease),
			hold: hold ? holdText(hold) : null,
			prepareWork: hold?.prepare?.workId ?? null,
		}
	})
}

export type LeaseBoard = ReturnType<typeof leaseBoard>

const refusalsShown = 10

// What a person needs about leases: who holds which resource, what waits for one and why, and the latest
// refusals. It reads only.
export function leaseBoard(store: Store) {
	const held = holds(store).map((hold) => ({
		...shown(store, hold.lease),
		holds: hold.why,
		text: holdText(hold),
		session: hostSessionState(store, hold.lease.workId)?.state ?? null,
		prepareWork: hold.prepare?.workId ?? null,
	}))
	const waitingLeases = leases(store, waitingRows)
	const waiting = waitingLeases
		.filter((lease, index) => waitingLeases.findIndex((other) => sameRequest(other, lease)) === index)
		.map((lease) => {
			const rows = waitingLeases.filter((other) => sameRequest(other, lease))
			const decided = availability(
				store,
				lease,
				unitsOf(rows),
				needOf(store, loadWork(store, lease.workId, new Date()).body).reset,
				Date.now()
			)
			return {
				...workOf(store, lease.workId),
				claim: lease.claim,
				consumer: (lease.requested?.detail.consumer ?? null) as string | null,
				targetId: lease.targetId,
				instanceId: lease.instanceId,
				units: unitsOf(rows),
				since: lease.requested?.at ?? null,
				position: 'wait' in decided ? decided.position : 1,
				recoverable: 'wait' in decided && decided.recoverable,
				waitsFor: 'wait' in decided ? decided.wait : [],
			}
		})
	const ended = leases(
		store,
		`${has('refused')} OR EXISTS (SELECT 1 FROM lease_events e WHERE e.lease_id = l.lease_id
			AND e.step = 'released' AND e.detail ->> '$.cause' = 'prepare_failed')`
	)
	const refused = ended
		.filter((lease, index) => ended.findIndex((other) => sameRequest(other, lease)) === index)
		.slice(-refusalsShown)
		.reverse()
		.map((lease) => shown(store, lease))
	return { held, waiting, refused }
}
