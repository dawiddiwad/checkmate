import type { Store } from './store.ts'
import { all, canonical, completed, digest, execute, one, write } from './store.ts'
import { requireBuild, requireCondition, requireText, requireWellFormed, revisionReference } from './contracts.ts'
import type { PlanRevision } from './plans.ts'
import {
	finalizedResults,
	openDefects,
	openPlanGaps,
	planApproval,
	planCandidate,
	planRequest,
	planRevision,
	rejectedRuns,
	storeEdit,
} from './plans.ts'
import { resultAcceptance, runResult, runState } from './runs.ts'
import { answerCommand, approvalLabel, explorationStates, mergedEntries, planStatus } from './views.ts'
import { knownAnswersOn, usedAnswers } from './explorers.ts'
import { explorationEvents } from './explorations.ts'
import { planRules, ruleTextSha256 } from './rules.ts'
import { criteriaOnBuild, criterionCounts, planClaims, planQuestions } from './journal.ts'
import { planMode } from './plan-mode.ts'

type Promotion = {
	plan_id: string
	source_revision: number
	promoted_revision: number
	build: string
	run_id: string | null
	result_sha256: string | null
	exploration_id: string | null
	rules_sha256: string | null
	tests: string
	rationale: string
}

type Reference = { id: string; revision: number }
type PromoteInput = { reference: string; runId?: string; build: string; rationale: string }

export function planPromotions(store: Store, planId: string) {
	planRequest(store, planId)
	return all<Promotion & { actor: string; at: string }>(
		store,
		`SELECT p.*, o.actor, o.at FROM plan_promotions p JOIN operations o ON o.id = p.operation_id
		WHERE p.plan_id = ? ORDER BY p.source_revision`,
		planId
	).map((row) => ({
		planId: row.plan_id,
		sourceRevision: row.source_revision,
		revision: row.promoted_revision,
		build: row.build,
		basis: row.run_id === null ? ('exploration' as const) : ('run' as const),
		runId: row.run_id,
		resultSha256: row.result_sha256,
		explorationId: row.exploration_id,
		rulesSha256: row.rules_sha256,
		accepted:
			row.run_id === null ||
			resultAcceptance(store, runState(store, row.run_id).row, row.result_sha256!).approved,
		tests: JSON.parse(row.tests) as string[],
		rationale: row.rationale,
		actor: row.actor,
		at: row.at,
	}))
}

export function promotedRevision(store: Store, planId: string) {
	return (
		one<{ promoted_revision: number }>(
			store,
			'SELECT promoted_revision FROM plan_promotions WHERE plan_id = ? ORDER BY source_revision DESC LIMIT 1',
			planId
		)?.promoted_revision ?? null
	)
}

export function latestPlanBuild(store: Store, planId: string) {
	return one<{ build: string }>(
		store,
		`SELECT build FROM (
			SELECT x.build AS build, o.rowid AS position FROM explorations x
			JOIN operations o ON o.id = x.operation_id WHERE x.plan_id = ?
			UNION ALL
			SELECT r.application_build AS build, o.rowid AS position FROM runs r
			JOIN operations o ON o.id = r.operation_id WHERE r.plan_id = ?
		) ORDER BY position DESC LIMIT 1`,
		planId,
		planId
	)?.build
}

export function cleanRules(store: Store, planId: string, build: string) {
	const explorations = explorationStates(store, planId)
	const latest = explorations.filter((item) => item.build === build).at(-1)
	if (!latest)
		return {
			build,
			explorationId: null,
			clean: false,
			reasons: [`No exploration of ${planId} ran on build ${build}.`],
			basis: [],
		}
	const reasons: string[] = []
	if (latest.state !== 'completed')
		reasons.push(`Exploration ${latest.explorationId} on build ${build} is ${latest.state}.`)
	const keep = mergedEntries(store, planId)
	for (const claim of planClaims(store, planId, keep).filter((item) => item.open))
		reasons.push(`Claim ${claim.id} is ${claim.state}: ${claim.title}`)
	reasons.push(...questionReasons(store, planId, keep), ...answerReasons(store, planId, explorations, build))
	for (const { runId, finding } of openDefects(finalizedResults(store, planId), rejectedRuns(store, planId)))
		reasons.push(
			`Run ${runId} has an open defect ${finding.id}: ${finding.title}. Retest it on a build with the fix.`
		)
	for (const { run_id } of startedRuns(store, planId)) reasons.push(`Run ${run_id} is started.`)
	const rules = planRules(store, planId).rules
	const current = one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ?', planId)
		? planRevision(store, planId)
		: null
	const plan = current?.plan ?? null
	const criteria = criteriaOnBuild(store, planId, build, keep)
	const basis = rules.map((rule) => {
		const ruleSha256 = ruleTextSha256(rule.text)
		return {
			rule: rule.id,
			text: rule.text,
			testIds: (plan?.tests ?? []).filter((test) => test.requirementIds.includes(rule.id)).map((test) => test.id),
			verdicts: criteria
				.filter((entry) => entry.rule === rule.id && entry.verdict && entry.ruleSha256 === ruleSha256)
				.map((entry) => ({
					explorationId: entry.explorationId,
					entry: entry.id,
					ruleSha256,
					saw: entry.saw ?? null,
				})),
		}
	})
	if (!current) reasons.push(`Plan ${planId} has no revision.`)
	else reasons.push(...revisionReasons(store, current, build, basis, criteria))
	return { build, explorationId: latest.explorationId, clean: !reasons.length, reasons, basis }
}

function questionReasons(store: Store, planId: string, keep: ReturnType<typeof mergedEntries>) {
	const listed = new Set(planQuestions(store, planId, keep).map((question) => question.id))
	return planQuestions(store, planId)
		.filter((question) => question.answer === null)
		.map(
			(question) =>
				`Question ${question.id} is open: ${question.question}${listed.has(question.id) ? '' : ` Answer it: ${answerCommand(planId, question.id)}`}`
		)
}

function answerReasons(
	store: Store,
	planId: string,
	explorations: ReturnType<typeof explorationStates>,
	build: string
) {
	const tested = knownAnswersOn(store, explorations, build)
	for (const { explorationId } of explorations.filter((item) => item.build === build))
		for (const id of usedAnswers(explorationEvents(store, explorationId))) tested.add(id)
	return planQuestions(store, planId)
		.filter((question) => question.answerId !== null && !tested.has(question.answerId))
		.map((question) => `Answer ${question.answerId} to ${question.id} is not tested on build ${build}.`)
}

function startedRuns(store: Store, planId: string) {
	return all<{ run_id: string }>(
		store,
		'SELECT run_id FROM runs r WHERE r.plan_id = ? AND NOT EXISTS (SELECT 1 FROM results s WHERE s.run_id = r.run_id) ORDER BY rowid',
		planId
	)
}

function approvalReasons(store: Store, current: PlanRevision) {
	const subject = `${current.plan.planId}@${current.plan.revision}`
	const approval = approvalLabel(planApproval(store, current.plan, current.sha256))
	if (approval === 'pending') return [`Revision ${subject} waits for approval.`]
	if (approval === 'rejected') return [`Revision ${subject} is rejected.`]
	return []
}

function revisionReasons(
	store: Store,
	current: PlanRevision,
	build: string,
	basis: Array<{ rule: string; text: string; testIds: string[] }>,
	criteria: ReturnType<typeof criteriaOnBuild>
) {
	const { plan } = current
	const planId = plan.planId
	const reasons = approvalReasons(store, current)
	const { gaps, pendingDecisions } = openPlanGaps(store, plan)
	for (const gap of gaps) reasons.push(`Gap ${gap.gapId} is open: ${gap.question}`)
	for (const decision of pendingDecisions)
		reasons.push(`Gap ${decision.gapId} has a pending ${decision.kind} decision.`)
	if (!basis.length) reasons.push(`Plan ${planId} has no rules.`)
	for (const item of basis) if (!item.testIds.length) reasons.push(`Rule ${item.rule} has no test.`)
	for (const test of plan.tests)
		if (test.readiness !== 'ready' || !test.assertions.length) reasons.push(`Test ${test.id} is not ready.`)
	for (const item of basis) {
		const tested = criteria.filter((entry) => entry.rule === item.rule && entry.verdict)
		const entries = tested.filter((entry) => entry.ruleSha256 === ruleTextSha256(item.text))
		const { right, wrong } = criterionCounts(entries)
		if (wrong > 0) reasons.push(`Rule ${item.rule} has a wrong verdict on build ${build}.`)
		else if (right === 0 && tested.length)
			reasons.push(
				`Rule ${item.rule} changed after build ${build} was explored. No exploration tested its current text.`
			)
		else if (right === 0) reasons.push(`Rule ${item.rule} has no verdict on build ${build}.`)
		else if (entries.some((entry) => entry.verdict === 'ok' && !entry.saw?.trim()))
			reasons.push(`The verdict of rule ${item.rule} on build ${build} has no evidence.`)
	}
	return reasons
}

export function promotePlan(store: Store, actor: string | undefined, input: PromoteInput) {
	return write(store, { actor, command: 'plan promote', subject: input.reference, input }, (operationId, at) => {
		requireCondition(
			store.work?.(at) === undefined,
			'plan promote is guarded. It stays with a person, so it cannot run under a work claim.',
			'Run plan promote with no claim token.'
		)
		const reference = revisionReference(requireText(input.reference, 'plan reference'), 'plan reference')
		requireWellFormed(reference.revision !== null, 'Name the plan revision to promote.')
		const named = { id: reference.id, revision: reference.revision }
		return planMode(store, reference.id) === 'exploratory'
			? promoteExploration(store, operationId, named, input)
			: promoteRun(store, operationId, named, input)
	})
}

function requireLatestBuild(store: Store, planId: string, build: string) {
	requireCondition(latestPlanBuild(store, planId) === build, `Build ${build} is not the latest build of ${planId}.`)
}

function requireUnchanged(store: Store, reference: Reference, previous: Promotion) {
	requireCondition(
		planRevision(store, reference.id).plan.revision === previous.promoted_revision,
		`Plan ${reference.id} has changed since promotion.`
	)
	const changed = one(
		store,
		`SELECT 1 FROM operations o JOIN plan_promotions p ON p.plan_id = ? AND p.source_revision = ?
		WHERE o.rowid > (SELECT rowid FROM operations WHERE id = p.operation_id)
		AND o.status = 'completed' AND EXISTS (SELECT 1 FROM json_each(o.subjects) WHERE value = ?) LIMIT 1`,
		reference.id,
		reference.revision,
		`plan:${reference.id}`
	)
	requireCondition(!changed, `The record of ${reference.id} has changed since promotion.`)
}

function previousPromotion(store: Store, reference: Reference) {
	return one<Promotion>(
		store,
		'SELECT * FROM plan_promotions WHERE plan_id = ? AND source_revision = ?',
		reference.id,
		reference.revision
	)
}

function promoteExploration(store: Store, operationId: string, reference: Reference, input: PromoteInput) {
	const planId = reference.id
	requireCondition(
		input.runId === undefined,
		`Plan ${planId} is in exploratory mode. Its promotion uses the clean-rules gate and names no run.`,
		`Leave out --run, or the oracle changes the mode with checkmate plan mode ${planId} plan --rationale "<why>".`
	)
	const build = requireBuild(input.build)
	const rationale = requireText(input.rationale, 'rationale (--rationale)')
	const current = planRevision(store, planId)
	requireLatestBuild(store, planId, build)
	const rules = cleanRules(store, planId, build)
	const rulesSha256 = digest(canonical(rules.basis))
	const previous = previousPromotion(store, reference)
	if (previous) {
		requireCondition(
			previous.exploration_id === rules.explorationId &&
				previous.build === build &&
				previous.rules_sha256 === rulesSha256 &&
				previous.rationale === rationale,
			`${input.reference} was promoted with a different decision.`
		)
		requireUnchanged(store, reference, previous)
		return {
			reply: completed(`${planId}@${previous.promoted_revision}`, {
				planId,
				sourceRevision: reference.revision,
				revision: previous.promoted_revision,
				build,
				explorationId: previous.exploration_id,
				tests: JSON.parse(previous.tests),
				recorded: false,
			}),
			subjects: [],
		}
	}
	requireCondition(
		current.plan.revision === reference.revision,
		`Plan ${input.reference} is not the latest revision.`
	)
	requireCondition(
		rules.clean && rules.explorationId,
		`The rules of ${planId} are not clean on build ${build}. ${rules.reasons.join(' ')}`
	)
	const candidate = planCandidate(current.plan)
	const change = storeEdit(store, operationId, current, candidate, undefined, 'promotion')
	const promoted = planRevision(store, planId)
	const tests = candidate.tests.map((test) => test.id)
	execute(
		store,
		`INSERT INTO plan_promotions (plan_id, source_revision, promoted_revision, build, exploration_id, rules_sha256,
		tests, rationale, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		planId,
		reference.revision,
		promoted.plan.revision,
		build,
		rules.explorationId,
		rulesSha256,
		JSON.stringify(tests),
		rationale,
		operationId
	)
	return {
		reply: completed(`${planId}@${promoted.plan.revision}`, {
			planId,
			sourceRevision: reference.revision,
			revision: promoted.plan.revision,
			build,
			explorationId: rules.explorationId,
			tests,
			recorded: true,
		}),
		subjects: [...change.subjects, `exploration:${rules.explorationId}`],
	}
}

function promoteRun(store: Store, operationId: string, reference: Reference, input: PromoteInput) {
	const runId = input.runId
	requireWellFormed(runId, 'Name the run with --run <runId>.')
	const build = requireBuild(input.build)
	const rationale = requireText(input.rationale, 'rationale (--rationale)')
	const run = runState(store, runId)
	const result = runResult(store, runId)
	requireCondition(result, `Run ${runId} is not finished.`)
	requireCondition(
		run.row.plan_id === reference.id && run.row.plan_revision === reference.revision,
		`Run ${runId} does not belong to ${input.reference}.`
	)
	requireCondition(run.row.application_build === build, `Run ${runId} is not on build ${build}.`)
	requireCondition(resultAcceptance(store, run.row, result.sha256).approved, `Accept result ${runId} first.`)
	const current = planRevision(store, reference.id)
	requireLatestBuild(store, reference.id, build)
	const previous = previousPromotion(store, reference)
	if (previous) {
		requireCondition(
			previous.run_id === runId &&
				previous.build === build &&
				previous.result_sha256 === result.sha256 &&
				previous.rationale === rationale,
			`${input.reference} was promoted with a different decision.`
		)
		requireUnchanged(store, reference, previous)
		return {
			reply: completed(`${reference.id}@${previous.promoted_revision}`, {
				planId: reference.id,
				sourceRevision: reference.revision,
				revision: previous.promoted_revision,
				build,
				runId,
				tests: JSON.parse(previous.tests),
				recorded: false,
			}),
			subjects: [],
		}
	}
	requireCondition(
		current.plan.revision === reference.revision,
		`Plan ${input.reference} is not the latest revision.`
	)
	requireCondition(run.row.plan_sha256 === current.sha256, `Run ${runId} uses a different plan snapshot.`)
	const plan = current.plan
	requireCondition(
		plan.requirements.length > 0 && plan.tests.length > 0,
		'The plan needs rules and tests to promote.'
	)
	requireCondition(!plan.gaps.some((gap) => gap.status === 'open'), 'Resolve all plan gaps before promotion.')
	const status = planStatus(store, reference.id)
	requireCondition(status.state === 'accepted', `Plan ${reference.id} is ${status.state}, not accepted.`)
	const exploration = status.explorations.filter((item) => item.build === build).at(-1)
	requireCondition(
		!exploration || exploration.state === 'completed',
		`Exploration ${exploration?.explorationId} on ${build} is ${exploration?.state}.`
	)
	requireCondition(
		!status.questions.length && !status.claims.length,
		'Resolve the open exploration questions and claims before promotion.'
	)
	for (const rule of planRules(store, reference.id).rules)
		requireCondition(
			plan.tests.some((test) => test.requirementIds.includes(rule.id)),
			`Rule ${rule.id} has no test.`
		)
	requireCondition(result.result.completion === 'completed', `Run ${runId} did not complete.`)
	for (const test of plan.tests) {
		requireCondition(
			test.readiness === 'ready' && test.assertions.length,
			`Test ${test.id} is not ready for promotion.`
		)
		const tested = result.result.tests.find((item) => item.testId === test.id)
		requireCondition(tested?.outcome === 'passed', `Test ${test.id} did not pass in ${runId}.`)
		for (const assertion of test.assertions) {
			const checked = tested.assertions.find((item) => item.assertionId === assertion.id)
			requireCondition(
				checked?.result === 'passed' && checked.observed && checked.evidenceIds.length,
				`Assertion ${test.id}.${assertion.id} needs a passing observation and evidence in ${runId}.`
			)
		}
	}
	const candidate = planCandidate(plan)
	const change = storeEdit(store, operationId, current, candidate)
	const promoted = planRevision(store, reference.id)
	const tests = candidate.tests.map((test) => test.id)
	execute(
		store,
		`INSERT INTO plan_promotions (plan_id, source_revision, promoted_revision, build, run_id, result_sha256,
		tests, rationale, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		reference.id,
		reference.revision,
		promoted.plan.revision,
		build,
		runId,
		result.sha256,
		JSON.stringify(tests),
		rationale,
		operationId
	)
	return {
		reply: completed(`${reference.id}@${promoted.plan.revision}`, {
			planId: reference.id,
			sourceRevision: reference.revision,
			revision: promoted.plan.revision,
			build,
			runId,
			tests,
			recorded: true,
		}),
		subjects: [...change.subjects, `run:${runId}`],
	}
}
