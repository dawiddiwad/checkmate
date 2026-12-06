import type { Reply, Store } from './store.ts'
import type { FactoryDelivery, WorkFactoryBuild, WorkFactoryFix } from './types.ts'
import type { WorkBody } from './work.ts'
import type { ClaimFix } from './journal.ts'
import { all, canonical, completed, digest, execute, write } from './store.ts'
import { requireBuild, requireCondition, schemaProblems, validate } from './contracts.ts'
import { insertWork, loadWork, openDuplicate, openWork, workSubjects } from './work.ts'
import { noBuiltinFactoryText, routeOf } from './settings.ts'
import { buildOrder, factoryStates, planClaims } from './journal.ts'
import { planRequest } from './plans.ts'
import type { InstanceRecord } from './targets.ts'
import { checkedInstance, insertInstance, instanceList, sameInstanceValues, startedRuns } from './targets.ts'
import { instanceHolds, workNeed } from './leases.ts'
import { explorationStatus } from './explorers.ts'
import { buildWait } from './plan-mode.ts'
import { mergedClaims, openDefectRuns, runningExploration } from './views.ts'

export type FixWork = {
	workId: string
	state: string
	claimIds: string[]
	runIds: string[]
	build: string | null
	instanceId: string | null
	// QA can test the delivery: the plan has not tested its build, and its instance is active and serves the build.
	testable: boolean
}

const requestOptions = { deadlineSeconds: null, attempts: 2 }

export function buildInput(value: unknown) {
	return validate('work-factory-build', value)
}

export function fixInput(value: unknown) {
	return validate('work-factory-fix', value)
}

export function prepareInput(value: unknown) {
	return validate('work-factory-prepare', value)
}

export function cleanupInput(value: unknown) {
	return validate('work-factory-cleanup', value)
}

export function buildKey(planId: string) {
	return `factory.build:${planId}`
}

export function prepareKey(leaseId: string) {
	return `factory.prepare:${leaseId}`
}

export function cleanupKey(leaseId: string) {
	return `factory.cleanup:${leaseId}`
}

function fixKey(planId: string, claimIds: string[], runIds: string[]) {
	const chosen = canonical({ claimIds: [...claimIds].sort(), runIds: [...runIds].sort() })
	return `factory.fix:${planId}:${digest(chosen).slice(0, 16)}`
}

// A stored route can be older than the rule that Factory has no built-in agent, so each request checks it.
export function requireFactoryRoute(store: Store, type: string) {
	const route = routeOf(store, type)
	requireCondition(route.consumer !== 'builtin', noBuiltinFactoryText(route.key))
	return route
}

function requestReply(body: WorkBody, recorded: boolean, route: string) {
	return completed(body.subject, {
		workId: body.workId,
		type: body.type,
		recorded,
		route,
		next: [`checkmate work show ${body.workId}`],
	})
}

function decidedBuild(store: Store, planId: string, given: string | undefined, requested: string | undefined) {
	const wait = buildWait(store, planId)
	const chosen = given === undefined ? undefined : requireBuild(given)
	if (wait?.build && chosen !== undefined)
		requireCondition(
			chosen === wait.build,
			`Plan ${planId} waits for build ${wait.build}, not ${chosen}.`,
			`Request the awaited build: checkmate factory build ${planId}`
		)
	const build = chosen ?? wait?.build ?? requested ?? null
	if (build === null) return null
	const { targetId } = planRequest(store, planId).target.profile
	requireCondition(
		!buildOrder(store, planId).some((item) => item.build === build),
		`Plan ${planId} has tested build ${build}.`
	)
	const serving = instanceList(store, targetId).find((instance) => !instance.retired && instance.build === build)
	requireCondition(!serving, `Instance ${targetId}/${serving?.instanceId} serves build ${build}. Nothing to build.`)
	return build
}

// Requests a build for a plan. Every check that decides the request runs in its write transaction.
export function requestFactoryBuild(
	store: Store,
	actor: string | undefined,
	request: { planId: string; build?: string; source?: string }
): Reply {
	const { planId } = request
	return write(
		store,
		{ actor, command: 'factory build', subject: planId, input: request },
		(operationId, at, writer) => {
			const open = openDuplicate(store, 'factory.build', buildKey(planId), new Date(at))
			if (open)
				return { reply: requestReply(open.body, false, routeOf(store, 'factory.build').consumer), subjects: [] }
			const { target, request: planned } = planRequest(store, planId)
			const route = requireFactoryRoute(store, 'factory.build')
			const build = decidedBuild(store, planId, request.build, planned.build)
			const input: WorkFactoryBuild = {
				planId,
				targetId: target.profile.targetId,
				build,
				source: request.source?.trim() || null,
			}
			const { body } = insertWork(store, operationId, at, writer, {
				type: 'factory.build',
				subject: planId,
				input,
				dedupeKey: buildKey(planId),
				...requestOptions,
			})
			return {
				reply: requestReply(body, true, route.consumer),
				subjects: [...workSubjects(body), `plan:${planId}`],
			}
		}
	)
}

// Each factory.fix work of a plan, oldest first, with its state at the given time and the delivery of its result.
export function fixWorks(store: Store, planId: string, now = new Date()): FixWork[] {
	const tested = new Set(
		all<{ build: string }>(
			store,
			`SELECT x.build FROM explorations x WHERE x.plan_id = ?
			AND EXISTS (SELECT 1 FROM journal_entries j WHERE j.exploration_id = x.exploration_id)
		UNION
		SELECT r.application_build FROM runs r WHERE r.plan_id = ?
			AND (EXISTS (SELECT 1 FROM assertion_results a WHERE a.run_id = r.run_id AND a.observed IS NOT NULL)
				OR EXISTS (SELECT 1 FROM evidence e WHERE e.run_id = r.run_id)
				OR EXISTS (SELECT 1 FROM findings f WHERE f.run_id = r.run_id))`,
			planId,
			planId
		).map(({ build }) => build)
	)
	return all<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE type = 'factory.fix' AND subject = ? ORDER BY rowid",
		planId
	).map((row) => {
		const { body, events, state } = loadWork(store, row.work_id, now)
		const input = body.input as WorkFactoryFix
		const result = events.find((event) => event.step === 'result')
		const delivered = result?.detail.completed as { build: string; instanceId: string } | undefined
		const instance =
			delivered && instanceList(store, input.targetId).find((item) => item.instanceId === delivered.instanceId)
		return {
			workId: body.workId,
			state: state.state,
			claimIds: input.claimIds,
			runIds: input.runIds,
			build: delivered?.build ?? null,
			instanceId: delivered?.instanceId ?? null,
			testable: Boolean(
				delivered &&
				!tested.has(delivered.build) &&
				instance &&
				!instance.retired &&
				instance.build === delivered.build
			),
		}
	})
}

const isOpen = (work: FixWork) => work.state === 'requested' || work.state === 'claimed'

function sameSet(a: string[], b: string[]) {
	return canonical([...a].sort()) === canonical([...b].sort())
}

// The Factory fix of each claim of a plan: the latest factory.fix work that names the claim and is open or has a
// result.
export function claimFixes(store: Store, planId: string) {
	const fixes = new Map<string, ClaimFix>()
	for (const work of fixWorks(store, planId))
		if (isOpen(work) || work.state === 'result')
			for (const claimId of work.claimIds)
				fixes.set(claimId, {
					workId: work.workId,
					state: work.state as ClaimFix['state'],
					build: work.build,
					instanceId: work.instanceId,
					testable: work.testable,
				})
	return fixes
}

// The open defects of a plan that Factory does not have: the claims in a Factory state and the runs with open
// defects that are in no open fix work and in no delivery that QA can test.
export function defectsOutsideFix(store: Store, planId: string, now = new Date()) {
	const kept = fixWorks(store, planId, now).filter((work) => isOpen(work) || work.testable)
	const inFix = (field: 'claimIds' | 'runIds', id: string) => kept.some((work) => work[field].includes(id))
	return {
		claimIds: mergedClaims(store, planId)
			.filter((claim) => claim.open && factoryStates.includes(claim.state) && !inFix('claimIds', claim.id))
			.map((claim) => claim.id),
		runIds: openDefectRuns(store, planId).filter((runId) => !inFix('runIds', runId)),
	}
}

// The request of a fix inside a write transaction. A person and a link request through it. With claims, Factory
// fixes those claims. With none, Factory fixes each open defect of the plan that no open fix work has: the claims
// and the runs with open defects.
export function insertFactoryFix(
	store: Store,
	operationId: string,
	at: string,
	writer: string,
	request: { planId: string; claimIds?: string[] },
	cause: string | null = null
) {
	const { planId } = request
	const given = request.claimIds?.length ? [...new Set(request.claimIds)] : undefined
	const { target } = planRequest(store, planId)
	const route = requireFactoryRoute(store, 'factory.fix')
	const open = fixWorks(store, planId, new Date(at)).filter(isOpen)
	const inOpen = (field: 'claimIds' | 'runIds', id: string) => open.find((work) => work[field].includes(id))
	let claimIds: string[]
	let runIds: string[]
	if (given) {
		const claims = planClaims(store, planId)
		for (const id of given) {
			const claim = claims.find((item) => item.id === id)
			requireCondition(
				claim,
				`Unknown claim ${id} of plan ${planId}.`,
				`Use one of: ${claims.map((item) => item.id).join(', ') || 'no claim yet'}.`
			)
			requireCondition(
				factoryStates.includes(claim.state),
				`Claim ${id} is ${claim.state}. Factory fixes an observed, confirmed, or accepted claim.`
			)
			requireCondition(claim.open, `Claim ${id} is closed. Factory fixes an open claim.`)
		}
		claimIds = given
		runIds = []
	} else {
		const outside = defectsOutsideFix(store, planId, new Date(at))
		claimIds = outside.claimIds
		runIds = outside.runIds
		requireCondition(claimIds.length || runIds.length, `Plan ${planId} has no open defect outside Factory work.`)
	}
	const same = open.find((work) => sameSet(work.claimIds, claimIds) && sameSet(work.runIds, runIds))
	if (same) return { body: loadWork(store, same.workId, new Date(at)).body, recorded: false, route: route.consumer }
	for (const id of claimIds) {
		const work = inOpen('claimIds', id)
		requireCondition(!work, `Claim ${id} is in open Factory work ${work?.workId}.`)
	}
	for (const id of runIds) {
		const work = inOpen('runIds', id)
		requireCondition(!work, `Run ${id} is in open Factory work ${work?.workId}.`)
	}
	const input: WorkFactoryFix = { planId, targetId: target.profile.targetId, claimIds, runIds }
	const { body } = insertWork(store, operationId, at, writer, {
		type: 'factory.fix',
		subject: planId,
		input,
		cause,
		dedupeKey: fixKey(planId, claimIds, runIds),
		...requestOptions,
	})
	return { body, recorded: true, route: route.consumer }
}

// Requests a fix as a person. Every check runs in the write transaction.
export function requestFactoryFix(
	store: Store,
	actor: string | undefined,
	request: { planId: string; claimIds?: string[] }
): Reply {
	const { planId } = request
	const command = request.claimIds?.length ? 'claim handoff' : 'factory fix'
	return write(store, { actor, command, subject: planId, input: request }, (operationId, at, writer) => {
		const { body, recorded, route } = insertFactoryFix(store, operationId, at, writer, request)
		return {
			reply: requestReply(body, recorded, route),
			subjects: recorded ? [...workSubjects(body), `plan:${planId}`] : [],
		}
	})
}

function messageOf(error: unknown) {
	return error instanceof Error ? error.message : String(error)
}

// The checks of a delivered build. The build is new: the plan has not tested it, and no instance of the target
// serves it or served it. The instance is new, or it is an active instance with the same values that nothing uses:
// then the delivery redeploys it. A bad reply gives reasons and never throws.
function deliveryCheck(store: Store, work: WorkBody, expected: string | null, reply: unknown, now: Date) {
	const { planId, targetId } = work.input as WorkFactoryBuild | WorkFactoryFix
	if (reply === null)
		return [
			'Give the build and its instance in the reply: build, instanceId, and for a new instance, instance with its entries.',
		]
	const problems = schemaProblems('factory-delivery', reply)
	if (problems.length) return problems.map((problem) => problem.text)
	const delivery = reply as FactoryDelivery
	let build: string
	try {
		build = requireBuild(delivery.build, 'build')
	} catch (error) {
		return [messageOf(error)]
	}
	const reasons: string[] = []
	if (expected !== null && build !== expected)
		reasons.push(`Work ${work.workId} asks for build ${expected}. The reply gives build ${build}.`)
	if (buildOrder(store, planId).some((item) => item.build === build))
		reasons.push(`Plan ${planId} has tested build ${build}. Deliver a build that the plan has not tested.`)
	if (delivery.instance?.build !== undefined && delivery.instance.build.trim() !== build)
		reasons.push(`The instance serves build ${delivery.instance.build}. The reply gives build ${build}.`)
	const instances = instanceList(store, targetId)
	const existing = instances.find((instance) => instance.instanceId === delivery.instanceId)
	if (existing) reasons.push(...redeployProblems(store, existing, delivery, now))
	else if (!delivery.instance)
		reasons.push(`Instance ${targetId}/${delivery.instanceId} does not exist. Give its entries in instance.`)
	else
		try {
			checkedInstance(store, {
				targetId,
				instanceId: delivery.instanceId,
				instance: { ...delivery.instance, build },
			})
		} catch (error) {
			reasons.push(messageOf(error))
		}
	const serving = instances.find((instance) => instance.build === build)
	const before = instances.find((instance) => instance.earlierBuilds.includes(build))
	if (serving)
		reasons.push(
			`Instance ${targetId}/${serving.instanceId} serves build ${build} already. Deliver a build that is new.${
				work.type === 'factory.build'
					? ` If the build is there, stop the work: checkmate work cancel ${work.workId} --reason "<why>".`
					: ''
			}`
		)
	else if (before)
		reasons.push(
			`Instance ${targetId}/${before.instanceId} served build ${build} before. Deliver a build that is new.`
		)
	return reasons
}

// Why a delivery cannot redeploy an existing instance: it is retired, the reply gives other values, or a test uses
// it. A use is a hold of a lease, a started run with no result, or a running exploration.
function redeployProblems(store: Store, instance: InstanceRecord, delivery: FactoryDelivery, now: Date) {
	const { targetId, instanceId } = instance
	const subject = `${targetId}/${instanceId}`
	if (instance.retired)
		return [`Instance ${subject} is retired. Deliver to an active instance or use a new instance ID.`]
	const reasons: string[] = []
	if (delivery.instance)
		try {
			if (!sameInstanceValues(store, targetId, instanceId, delivery.instance))
				reasons.push(
					`Instance ${subject} exists with other values. An instance does not change. Leave instance out to redeploy, or use a new instance ID.`
				)
		} catch (error) {
			reasons.push(messageOf(error))
		}
	const exploring = all<{ exploration_id: string }>(
		store,
		'SELECT exploration_id FROM explorations WHERE target_id = ? AND instance_id = ? ORDER BY rowid',
		targetId,
		instanceId
	)
		.map((row) => explorationStatus(store, row.exploration_id))
		.filter((status) => runningExploration.includes(status.state))
	const queued = openWork(store, 'qa', now).filter((work) => {
		const need = workNeed(store, loadWork(store, work.workId, now).body)
		return need?.targetId === targetId && need.instanceId === instanceId
	})
	const uses = [
		...queued.map((work) => `work ${work.workId} (${work.type}) is open`),
		...instanceHolds(store, targetId, instanceId).map((text) => text.replace(/\.$/, '')),
		...startedRuns(store, targetId, instanceId).map((runId) => `run ${runId} is started`),
		...exploring.map((status) => `exploration ${status.explorationId} is running`),
	]
	for (const use of uses)
		reasons.push(
			`Instance ${subject} is in use, so its build cannot change now: ${use}. Finish again when it is free, or deliver to a new instance ID.`
		)
	return reasons
}

// Records the delivery in the finish write: a new instance with the build, or a redeploy of an existing instance.
function deliver(store: Store, work: WorkBody, reply: unknown, operationId: string) {
	const { planId, targetId } = work.input as WorkFactoryBuild | WorkFactoryFix
	const delivery = reply as FactoryDelivery
	const build = requireBuild(delivery.build, 'build')
	const { instanceId } = delivery
	const redeployed = instanceList(store, targetId).some((instance) => instance.instanceId === instanceId)
	if (redeployed)
		execute(
			store,
			'INSERT INTO instance_builds (target_id, instance_id, build, operation_id) VALUES (?, ?, ?, ?)',
			targetId,
			instanceId,
			build,
			operationId
		)
	else insertInstance(store, operationId, { targetId, instanceId, instance: { ...delivery.instance, build } })
	return { planId, targetId, build, instanceId, redeployed }
}

export function buildCheck(store: Store, work: WorkBody, reply: unknown, now: Date) {
	return deliveryCheck(store, work, (work.input as WorkFactoryBuild).build, reply, now)
}

export function buildComplete(store: Store, work: WorkBody, reply: unknown, operationId: string) {
	return deliver(store, work, reply, operationId)
}

export function fixCheck(store: Store, work: WorkBody, reply: unknown, now: Date) {
	return deliveryCheck(store, work, null, reply, now)
}

export function fixComplete(store: Store, work: WorkBody, reply: unknown, operationId: string) {
	const { claimIds, runIds } = work.input as WorkFactoryFix
	return { ...deliver(store, work, reply, operationId), claimIds, runIds }
}

// The finish of a delivery changes the plan and the target, so their pages refresh.
export function deliverySubjects(work: WorkBody) {
	const { planId, targetId } = work.input as WorkFactoryBuild | WorkFactoryFix
	return [`plan:${planId}`, `target:${targetId}`]
}

export function prepareCheck(_store: Store, _work: WorkBody, reply: unknown) {
	if (reply === null) return ['Give the status of the prepare in the reply, and the facts for the testers.']
	const problems = schemaProblems('factory-prepare-reply', reply)
	if (problems.length) return problems.map((problem) => problem.text)
	const { status, facts, reason } = reply as { status: string; facts?: string; reason?: string }
	if (status === 'completed' && facts === undefined)
		return ['A completed prepare needs facts for the testers. Give an empty text when there are none.']
	if (status === 'failed' && reason === undefined) return ['A failed prepare needs the reason.']
	return []
}

// Only a clean result settles the debt of a grant. A cleanup that failed fails the work, so the debt stays.
export function cleanupCheck(_store: Store, _work: WorkBody, reply: unknown) {
	if ((reply as { status?: unknown } | null)?.status === 'failed')
		return [
			'A cleanup that failed is not a result. Fail the work with checkmate work fail: the slot stays held, and Checkmate requests the cleanup again.',
		]
	if (reply === null) return ['Give the reply { "status": "completed" } when the data is clean.']
	return schemaProblems('factory-cleanup-reply', reply).map((problem) => problem.text)
}
