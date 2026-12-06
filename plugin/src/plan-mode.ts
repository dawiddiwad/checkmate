import type { Reply, Store } from './store.ts'
import { all, completed, execute, one, write } from './store.ts'
import { Refusal, requireChoice, requireCondition, requireText } from './contracts.ts'
import { planRequest } from './plans.ts'
import { instanceAddCommand, instanceList, targetRevision } from './targets.ts'

export const planModes = ['exploratory', 'plan'] as const
export type PlanMode = (typeof planModes)[number]

export function planMode(store: Store, planId: string): PlanMode {
	const decided = one<{ mode: PlanMode }>(
		store,
		'SELECT mode FROM plan_modes WHERE plan_id = ? ORDER BY rowid DESC LIMIT 1',
		planId
	)
	return decided?.mode ?? planRequest(store, planId).request.mode ?? 'exploratory'
}

export function planModeHistory(store: Store, planId: string) {
	const { request } = planRequest(store, planId)
	const decisions = all<{ mode: PlanMode; rationale: string; actor: string; at: string }>(
		store,
		`SELECT m.mode, m.rationale, m.actor, o.at FROM plan_modes m JOIN operations o ON o.id = m.operation_id
		WHERE m.plan_id = ? ORDER BY m.rowid`,
		planId
	)
	return { requested: request.mode ?? 'exploratory', decisions }
}

export function setPlanMode(
	store: Store,
	actor: string | undefined,
	input: { planId: string; mode: string; rationale: string }
): Reply {
	return write(store, { actor, command: 'plan mode', subject: input.planId, input }, (operationId, at, writer) => {
		requireCondition(
			store.work?.(at) === undefined,
			'plan mode is guarded. It stays with a person, so it cannot run under a work claim.',
			'Run plan mode with no claim token.'
		)
		const mode = requireChoice(input.mode, planModes, 'plan mode')
		const rationale = requireText(input.rationale, 'rationale (--rationale)')
		planRequest(store, input.planId)
		const previous = planMode(store, input.planId)
		const data = { planId: input.planId, mode, previous }
		if (mode === previous) return { reply: completed(input.planId, { ...data, recorded: false }), subjects: [] }
		execute(
			store,
			'INSERT INTO plan_modes (plan_id, mode, rationale, actor, operation_id) VALUES (?, ?, ?, ?, ?)',
			input.planId,
			mode,
			rationale,
			writer,
			operationId
		)
		return { reply: completed(input.planId, { ...data, recorded: true }), subjects: [`plan:${input.planId}`] }
	})
}

export function buildWait(store: Store, planId: string) {
	if (one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ?', planId)) return null
	if (one(store, 'SELECT 1 FROM explorations WHERE plan_id = ?', planId)) return null
	const { request, target } = planRequest(store, planId)
	const targetId = target.profile.targetId
	const build = request.build ?? null
	const waits =
		planMode(store, planId) === 'plan' ||
		(build !== null && targetRevision(store, targetId).profile.startup.waitForBuild === true)
	if (!waits) return null
	const active = instanceList(store, targetId).filter((instance) => !instance.retired)
	if (build === null ? active.length : active.some((instance) => instance.build === build)) return null
	return {
		targetId,
		build,
		reason:
			build === null
				? `Plan ${planId} waits for a build. Target ${targetId} has no active instance.`
				: `Plan ${planId} waits for build ${build}. No active instance of ${targetId} serves it.`,
		next: instanceAddCommand(store, targetId, build),
	}
}

export function requireNoBuildWait(store: Store, planId: string) {
	const wait = buildWait(store, planId)
	if (wait) throw new Refusal('prohibited', wait.reason, wait.next)
}
