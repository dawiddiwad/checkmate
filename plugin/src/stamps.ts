// The stamp of a stored subject: the values that a proposal of the assistant was made against. The propose
// write stores the stamps of its subjects. The confirm write and the first write of the confirmed command
// read them again. When one value changed, the command does not run.
import { createHash } from 'node:crypto'
import type { Subject } from './actor.ts'
import { explorationState } from './explorers.ts'
import { planClaims, planQuestions } from './journal.ts'
import { permissionOf } from './permissions.ts'
import { planMode } from './plan-mode.ts'
import { planRevision, planRunGaps } from './plans.ts'
import { planPromotions } from './promotion.ts'
import { owedCleanups } from './resets.ts'
import { servicesSetting } from './settings.ts'
import { requireCondition } from './contracts.ts'
import { canonical, one, type Store } from './store.ts'
import { loadWork, openFences } from './work.ts'

export type Stamp = Subject & { values: Record<string, string | number> }

const names: Record<Subject['kind'], string> = {
	plan: 'Plan',
	work: 'Work',
	run: 'Run',
	exploration: 'Exploration',
	claim: 'Claim',
	gap: 'Gap',
	permission: 'Permission request',
	settings: 'The services setting',
	target: 'Target',
	'lease policy': 'The lease rule',
	cleanup: 'The cleanup of',
	cleanups: 'The owed cleanups',
	fence: 'The fence of work',
}

function digest(value: unknown) {
	return createHash('sha256').update(canonical(value)).digest('hex').slice(0, 12)
}

// The two parts of an ID such as checkout/G1. A journal question ID has a slash of its own.
function split(id: string) {
	const at = id.indexOf('/')
	return [id.slice(0, at), id.slice(at + 1)]
}

// The question of a gap and whether it is still open. It finds a gap of the latest plan revision, a gap of a
// run that the plan did not adopt yet, and a question of an exploration. Undefined when none has the ID.
export function gapOf(store: Store, planId: string, gapId: string) {
	if (gapId.includes('/')) {
		const found = planQuestions(store, planId).find((item) => item.id === gapId || item.members.includes(gapId))
		return found && { question: found.question, state: found.answerId ? 'answered' : 'open' }
	}
	const gap = planRevision(store, planId).plan.gaps.find((item) => item.id === gapId)
	if (gap) {
		const pending = one<{ n: number }>(
			store,
			'SELECT count(*) AS n FROM decisions WHERE plan_id = ? AND gap_id = ? AND applied_revision IS NULL',
			planId,
			gapId
		)!.n
		return { question: gap.question, state: pending ? 'answered' : gap.status }
	}
	const run = planRunGaps(store, planId).find((item) => item.gap.id === gapId && !item.adopted)
	return run && { question: run.gap.question, state: 'open' }
}

function exists(found: unknown, subject: Subject) {
	requireCondition(
		found,
		`${names[subject.kind]} ${subject.id} does not exist.`,
		'Read the record, then propose again.'
	)
}

// The values of a subject now. It refuses a subject that does not exist.
function valuesOf(store: Store, subject: Subject): Stamp['values'] {
	const { kind, id } = subject
	if (kind === 'plan') {
		const latest = planRevision(store, id)
		return {
			revision: latest.plan.revision,
			sha256: latest.sha256.slice(0, 12),
			mode: planMode(store, id),
			promotions: planPromotions(store, id).length,
		}
	}
	if (kind === 'work') {
		const { state } = loadWork(store, id, new Date())
		return { state: state.state, claim: state.attempt }
	}
	if (kind === 'fence')
		return {
			claims: openFences(store, id)
				.map((fence) => fence.claim)
				.join(','),
		}
	if (kind === 'run') {
		const run = one<{ sha256: string | null }>(
			store,
			'SELECT (SELECT sha256 FROM results WHERE run_id = r.run_id) AS sha256 FROM runs r WHERE run_id = ?',
			id
		)
		exists(run, subject)
		return { state: run!.sha256 ? 'finished' : 'started', result: run!.sha256?.slice(0, 12) ?? '-' }
	}
	if (kind === 'exploration') {
		exists(one(store, 'SELECT 1 FROM explorations WHERE exploration_id = ?', id), subject)
		// A running exploration moves from testing to recording and verifying. That is no change of the decision.
		const state = explorationState(store, id)
		return {
			state: ['starting', 'testing', 'recording', 'verifying', 'following'].includes(state) ? 'running' : state,
		}
	}
	if (kind === 'claim') {
		const [planId, claimId] = split(id)
		const claim = planClaims(store, planId).find((item) => item.id === claimId)
		exists(claim, subject)
		return { state: claim!.state }
	}
	if (kind === 'gap') {
		const [planId, gapId] = split(id)
		const gap = gapOf(store, planId, gapId)
		exists(gap, subject)
		return { question: digest(gap!.question), state: gap!.state }
	}
	if (kind === 'permission') {
		const [explorationId, requestId] = split(id)
		const permission = permissionOf(store, explorationId, requestId)
		exists(permission, subject)
		return { decision: permission!.decision ? digest(permission!.decision) : 'open' }
	}
	if (kind === 'settings') return { digest: digest(servicesSetting(store)) }
	if (kind === 'target') {
		exists(one(store, 'SELECT 1 FROM target_requests WHERE target_id = ?', id), subject)
		const latest = one<{ revision: number | null }>(
			store,
			'SELECT max(revision) AS revision FROM profiles WHERE target_id = ?',
			id
		)!
		return { revision: latest.revision ?? 0 }
	}
	if (kind === 'lease policy') {
		const [targetId, resourceKind] = split(id)
		const rules = (leaseRulesOf(store, targetId) ?? {}) as Record<string, unknown>
		return { rule: digest(rules[resourceKind] ?? null) }
	}
	if (kind === 'cleanup') {
		exists(
			owedCleanups(store).some((item) => item.id === id),
			subject
		)
		return { owed: 'yes' }
	}
	return { digest: digest(owedCleanups(store).map((item) => item.id)) }
}

// The lease rules of the latest profile of a target.
function leaseRulesOf(store: Store, targetId: string) {
	const row = one<{ body: string }>(
		store,
		'SELECT body FROM profiles WHERE target_id = ? ORDER BY revision DESC LIMIT 1',
		targetId
	)
	requireCondition(row, `Target ${targetId} has no saved profile.`, 'Save the target profile first.')
	return (JSON.parse(row.body) as { leases?: Record<string, unknown> }).leases
}

export function stampsOf(store: Store, subjects: Subject[]): Stamp[] {
	return subjects.map((subject) => ({ ...subject, values: valuesOf(store, subject) }))
}

// The first change of a stamp since the proposal, in words. Undefined when nothing changed.
export function stampChange(store: Store, stamps: Stamp[], proposalId: string) {
	for (const stamp of stamps) {
		let now: Stamp['values']
		try {
			now = valuesOf(store, stamp)
		} catch (error) {
			return `${(error as Error).message} It existed when ${proposalId} was proposed. Dismiss it and ask again.`
		}
		const changed = Object.keys(stamp.values).find((name) => now[name] !== stamp.values[name])
		if (changed)
			return `${names[stamp.kind]} ${stamp.id} changed after ${proposalId} was proposed: ${changed} ${now[changed]}, was ${stamp.values[changed]}. Dismiss it and ask again.`
	}
	return undefined
}
