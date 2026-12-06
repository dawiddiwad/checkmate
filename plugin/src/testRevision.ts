import type { Store } from './store.ts'
import type { Gap, PlanCandidate, PlanRequest, Profile } from './types.ts'
import { all, completed, one, write } from './store.ts'
import { compoundCheck } from './contracts.ts'
import { planCandidate, planRequest, planRevision, savePlan, storeEdit } from './plans.ts'
import { anyTestOperation } from './targets.ts'
import { planRules } from './rules.ts'
import { planMode } from './plan-mode.ts'
import { promotedRevision } from './promotion.ts'

// The test flow saves plan revision 1 when a plan has none. The record of the test
// gives the rules, one checked test for each rule that the test checked, and the
// open questions as gaps. The same plan validation as `plan save` applies.

type Rule = { id: string; text: string; source: string; area: string }
type JournalEntry = {
	kind: string
	id?: string
	rule?: string
	verdict?: string
	question?: string
	blocking?: boolean
}

function latestRules(store: Store, planId: string): Rule[] {
	const row = one<{ body: string }>(
		store,
		"SELECT body FROM plan_rules WHERE plan_id = ? AND origin = 'derived' ORDER BY rowid DESC LIMIT 1",
		planId
	)
	return row ? (JSON.parse(row.body) as Rule[]) : []
}

function journalOf(store: Store, explorationId: string): JournalEntry[] {
	return all<{ body: string }>(store, 'SELECT body FROM journal_entries WHERE exploration_id = ?', explorationId).map(
		(row) => JSON.parse(row.body) as JournalEntry
	)
}

function capabilityOf(profile: Profile) {
	return profile.capabilities.includes('http') ? 'http' : profile.capabilities[0]
}

function operationOf(profile: Profile) {
	return profile.allowedOperations.includes(anyTestOperation) ? anyTestOperation : profile.allowedOperations[0]
}

// Saves revision 1 from the record of a finished test. A plan that has a revision is left alone.
export function saveFirstRevision(store: Store, actor: string | undefined, planId: string, explorationId: string) {
	if (one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ?', planId)) return
	const { request, target } = planRequest(store, planId)
	const rules = latestRules(store, planId)
	const entries = journalOf(store, explorationId)
	const checked = new Map(
		entries
			.filter((entry) => entry.kind === 'criterion' && (entry.verdict === 'ok' || entry.verdict === 'wrong'))
			.map((entry) => [entry.rule ?? '', entry])
	)
	const gaps: Gap[] = []
	const tests: PlanCandidate['tests'] = []
	for (const rule of rules) {
		const verdict = checked.get(rule.id)
		if (!verdict || compoundCheck(rule.text)) {
			gaps.push(unverifiedGap(rule))
			continue
		}
		tests.push(ruleTest(rule, target.profile))
	}
	// Each tester numbers its own questions, so the IDs repeat. The gap IDs are numbered here.
	for (const [index, entry] of entries.filter((item) => item.kind === 'question').entries()) {
		gaps.push({
			id: `Q${index + 1}`,
			severity: entry.blocking ? 'blocking' : 'non_blocking',
			status: 'open',
			requirementIds: rules.some((rule) => rule.id === entry.rule) ? [entry.rule!] : [],
			testIds: [],
			question: entry.question!,
			consequence: 'The plan waits for the answer before the tests that this question affects can run.',
			decisionId: null,
		})
	}
	savePlan(store, actor, {
		planId,
		candidate: candidateFor(request, rules, tests, gaps),
	})
}

function ruleTest(rule: Pick<Rule, 'id' | 'text'>, profile: Profile): PlanCandidate['tests'][number] {
	return {
		id: `T${rule.id}`,
		title: rule.text.slice(0, 200),
		requirementIds: [rule.id],
		capability: capabilityOf(profile) ?? 'http',
		operations: [operationOf(profile) ?? anyTestOperation],
		dependsOn: [],
		preconditions: [],
		action: 'Perform the check of this rule on the running application, and record what you observe.',
		assertions: [{ id: 'A1', check: rule.text, checkKind: 'agent_observation' }],
	}
}

function checkedRules(store: Store, explorationId: string) {
	return new Set(
		journalOf(store, explorationId)
			.filter((entry) => entry.kind === 'criterion' && (entry.verdict === 'ok' || entry.verdict === 'wrong'))
			.map((entry) => entry.rule ?? '')
	)
}

function addExploredTests(store: Store, actor: string | undefined, planId: string, explorationId: string) {
	const input = { planId, explorationId }
	write(store, { actor, command: 'plan explored', subject: planId, input }, (operationId) => {
		const current = planRevision(store, planId)
		const unchanged = { reply: completed(planId, { ...input, added: [] }), subjects: [] }
		if (planMode(store, planId) !== 'exploratory' || promotedRevision(store, planId) === current.plan.revision)
			return unchanged
		const { target } = planRequest(store, planId)
		const checked = checkedRules(store, explorationId)
		const base = planCandidate(current.plan)
		const requirements = [...base.requirements]
		const tests = [...base.tests]
		const added: string[] = []
		for (const rule of planRules(store, planId).rules) {
			if (!checked.has(rule.id) || compoundCheck(rule.text)) continue
			if (tests.some((test) => test.requirementIds.includes(rule.id) || test.id === `T${rule.id}`)) continue
			if (!requirements.some((item) => item.id === rule.id)) requirements.push({ ...rule })
			tests.push(ruleTest(rule, target.profile))
			added.push(`T${rule.id}`)
		}
		const covered = new Set(tests.flatMap((test) => test.requirementIds))
		const gaps = base.gaps.filter(
			(gap) => !(gap.status === 'open' && gap.id.startsWith('U') && covered.has(gap.id.slice(1)))
		)
		if (!added.length && gaps.length === base.gaps.length) return unchanged
		const change = storeEdit(store, operationId, current, { requirements, tests, gaps })
		return {
			reply: { ...change.reply, data: { ...change.reply.data, ...input, added } },
			subjects: change.subjects,
		}
	})
}

// Used by the test flow when a test is done. A refused revision does not fail the test:
// the reason goes into the done record, and status says that the plan has no revision.
export function exploredRevision(
	store: Store,
	actor: string | undefined,
	planId: string,
	explorationId: string
): { revision: boolean; reason?: string } {
	try {
		if (one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ?', planId))
			addExploredTests(store, actor, planId, explorationId)
		else saveFirstRevision(store, actor, planId, explorationId)
		return { revision: true }
	} catch (error) {
		return { revision: false, reason: error instanceof Error ? error.message : String(error) }
	}
}

function unverifiedGap(rule: Rule): Gap {
	return {
		id: `U${rule.id}`,
		severity: 'non_blocking',
		status: 'open',
		requirementIds: [rule.id],
		testIds: [],
		question: `Rule ${rule.id} was not checked by the test. Check it by hand, or retest it with a test of its own.`,
		consequence: 'No test of this plan checks the rule.',
		decisionId: null,
	}
}

function candidateFor(request: PlanRequest, rules: Rule[], tests: PlanCandidate['tests'], gaps: Gap[]) {
	// The plan request can name the requirements. Then the candidate must not repeat them.
	const requirements = request.requirements?.length ? {} : { requirements: rules }
	return { ...requirements, tests, gaps }
}
