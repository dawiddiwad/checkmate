import { executionToolNames } from './plans.ts'
import type { Plan, PlanRequest, Profile } from './types.ts'
import type { Store } from './store.ts'
import type { InstanceRecord, TargetRevision } from './targets.ts'
import { requireCondition, revisionReference } from './contracts.ts'
import { anyTestOperation, isProduction, operationAllowed, runInstance, targetRevision } from './targets.ts'
import { observeFromValues, requireValidRecipes } from './recipes.ts'
import { requireDataFor } from './resets.ts'

export type TestEnvironment = {
	targetId: string
	targetRevision: number
	targetSha256: string
	instanceId: string
	entries: Record<string, string>
	build: string
}

export type StepEnvironments = Record<string, Record<string, TestEnvironment>>

export function pinEnvironment(target: TargetRevision, instance: InstanceRecord, build: string): TestEnvironment {
	return {
		targetId: target.profile.targetId,
		targetRevision: target.revision,
		targetSha256: target.sha256,
		instanceId: instance.instanceId,
		entries: instance.entries,
		build,
	}
}

export function stepEnvironments(
	store: Store,
	tests: Plan['tests'],
	target: TargetRevision,
	instance: InstanceRecord,
	build: string,
	planning: PlanRequest
): StepEnvironments {
	const byTest: StepEnvironments = Object.create(null)
	const profiles = new Map<string, number>([[`${instance.targetId}/${instance.instanceId}`, target.revision]])
	for (const test of tests) {
		for (const step of test.steps ?? []) {
			const ref = step.target && revisionReference(step.target, 'step target')
			const pinned = ref ? targetRevision(store, ref.id, ref.revision) : target
			const { profile } = pinned
			const id = step.instance ?? (profile.targetId === instance.targetId ? instance.instanceId : undefined)
			const name = `Test ${test.id} step ${step.id}`
			const selected = stepInstance(store, name, profile, id, build)
			requireCondition(
				!isProduction(selected.instanceId, selected.environment) ||
					!operationAllowed(profile, anyTestOperation),
				`${name} pins a profile that permits all test operations on production instance ${selected.instanceId}.`
			)
			const key = `${profile.targetId}/${selected.instanceId}`
			requireCondition(
				!profiles.has(key) || profiles.get(key) === pinned.revision,
				`${name} needs profile revision ${pinned.revision} for ${key}. The run already uses revision ${profiles.get(key)} there.`
			)
			profiles.set(key, pinned.revision)
			const request =
				key === `${instance.targetId}/${instance.instanceId}` ? planning : { objective: planning.objective }
			checkProfile(store, name, test, profile, request, step.assertions ?? [])
			;(byTest[test.id] ??= Object.create(null))[step.id] = pinEnvironment(pinned, selected, build)
		}
	}
	return byTest
}

function stepInstance(store: Store, name: string, profile: Profile, instanceId: string | undefined, build: string) {
	try {
		return runInstance(store, profile.targetId, instanceId, build, profile)
	} catch (error) {
		requireCondition(false, `${name}: ${error instanceof Error ? error.message : String(error)}`)
	}
}

export function checkProfile(
	store: Store,
	name: string,
	test: Pick<Plan['tests'][number], 'capability' | 'operations'>,
	profile: Profile,
	request: PlanRequest,
	assertions: Array<{ id: string; observeFrom?: string }>
) {
	requireCondition(profile.readyForLiveExecution, `${name} target ${profile.targetId} is not ready.`)
	requireCondition(
		profile.capabilities.includes(test.capability),
		`${name} needs ${test.capability} on ${profile.targetId}.`
	)
	const refused = test.operations.filter((operation) => !operationAllowed(profile, operation))
	requireCondition(
		!refused.length,
		`${name} uses operations that ${profile.targetId} does not permit: ${refused.join(', ')}.`
	)
	const tools = executionToolNames(store.workspace, request, profile)
	requireValidRecipes(store.workspace, tools)
	const observe = observeFromValues(store.workspace, tools)
	for (const assertion of assertions)
		if (assertion.observeFrom !== undefined)
			requireCondition(
				observe.some(({ value }) => value === assertion.observeFrom),
				`${name} assertion ${assertion.id} cannot observe from ${assertion.observeFrom} on ${profile.targetId}.`
			)
	requireDataFor(profile, test.operations, name, `--target ${profile.targetId}`)
}

export function testEnvironments(primary: TestEnvironment, steps: StepEnvironments, testId?: string) {
	const unique = new Map<string, TestEnvironment>()
	for (const environment of [
		primary,
		...Object.values(testId === undefined ? steps : { [testId]: steps[testId] ?? {} }).flatMap(Object.values),
	])
		unique.set(`${environment.targetId}/${environment.instanceId}`, environment)
	return [...unique.values()]
}

export function environmentReference(environment: TestEnvironment) {
	const { targetId, targetRevision, targetSha256, instanceId, build } = environment
	return { targetId, targetRevision, targetSha256, instanceId, build }
}

export function environmentMarker(runId: string, index: number) {
	return index === 0 ? runId : `${runId.slice(0, 76)}-env-${index}`
}
