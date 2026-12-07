import { environmentId, testEnvironments, testMarker } from './test-environment.ts'
import type { Reply, Store } from './store.ts'
import type { Profile, WorkQaExecute, WorkQaPlan, WorkQaSetup } from './types.ts'
import type { WorkBody } from './work.ts'
import type { LeaseNeed } from './leases.ts'
import type { Harness } from './pi.ts'
import type { Env } from './sessions.ts'
import { authorizeBeforeEffects, all, completed, one, write } from './store.ts'
import { requireBuild, requireCondition, requireWellFormed, uncoveredRequirements, validate } from './contracts.ts'
import {
	endLostProcesses,
	insertWork,
	workSubjects,
	openDuplicate,
	reserveRunner,
	settleWork,
	showWork,
	startRunnerOf,
} from './work.ts'
import { migrationTests, notReadyReasons, planRequest, planRevision, planTools } from './plans.ts'
import { runInstance, targetRevision } from './targets.ts'
import { requireValidRecipes } from './recipes.ts'
import {
	cleanupStatuses,
	currentAttempt,
	recordFinish,
	requirePermanentSelection,
	requireRunResume,
	runOutcomes,
	runState,
	runLeaseReason,
	type RunRequest,
} from './runs.ts'
import { routeOf, ruleTokens, servicesSetting, testerRulesText, workspaceEnv } from './settings.ts'
import { selectedHarness } from './pi.ts'
import { requireChild } from './sessions.ts'
import { requestEnv, requireNoLostProcesses } from './explorers.ts'
import { checkStageArgs, minimumRules } from './launcher.ts'
import { qaCommand } from './views.ts'
import { planMode, requireNoBuildWait } from './plan-mode.ts'
import type { LeaseRole } from './leases.ts'

export const qaTypes = ['qa.setup', 'qa.plan', 'qa.revise', 'qa.execute'] as const
export type QaType = (typeof qaTypes)[number]
export type Launch = NonNullable<WorkQaSetup['launch']>
export type RunRow = {
	run_id: string
	plan_id: string
	plan_revision: number
	target_id: string
	target_revision: number
	instance_id: string
	application_build: string
	request: string
	tool_session: string
	deadline_seconds: number
}
export type QaRequest = {
	type: QaType
	subject: string
	build?: string
	instance?: string
	allow: string[]
	claudeArgs: string[]
	timeoutSeconds?: number
	nativeTools: boolean
}

type Saved = { id: string; response: string }

export function setupInput(value: unknown) {
	return validate('work-qa-setup', value)
}

export function planInput(value: unknown) {
	return validate('work-qa-plan', value)
}

export function reviseInput(value: unknown) {
	return validate('work-qa-revise', value)
}

export function executeInput(value: unknown) {
	return validate('work-qa-execute', value)
}

// A setup has no instance yet, and a revision does not touch the target. They ask for no lease.
export function noNeeds(): undefined {
	return undefined
}

// The QA worker of qa.plan looks at the application, so it needs a slot of its instance and one account. It prepares
// no data.
export function planNeeds(store: Store, work: WorkBody): LeaseNeed {
	const { planId, instance, build, targetId, targetRevision: revision } = work.input as WorkQaPlan
	const { profile } = targetRevision(store, targetId, revision)
	return {
		targetId: profile.targetId,
		instanceId: instance,
		build,
		testers: 1,
		markerId: planId,
		prepares: false,
		reset: profile.reset,
		rules: profile.leases ?? {},
	}
}

// A run holds a slot of its instance and one account while its work executes it. Each grant prepares the data of
// the run and owes its cleanup: the free rule runs the cleanup of the earlier grant before a later grant, so
// no grant continues on data that a cleanup removed. The data reset is the one of the profile that the run is
// pinned to.
export function executeNeeds(store: Store, work: WorkBody): LeaseNeed {
	const { runId, attempt } = work.input as WorkQaExecute
	const run = one<RunRow>(store, 'SELECT * FROM runs WHERE run_id = ?', runId)
	requireCondition(run, `Unknown run: ${runId}.`)
	const { request, plan } = runState(store, runId)
	const primary: LeaseNeed = {
		targetId: run.target_id,
		instanceId: run.instance_id,
		build: run.application_build,
		testers: 1,
		markerId: runId,
		marker: testMarker(request.marker, 0, attempt),
		prepares: true,
		reset: runProfile(store, run).reset,
		rules: request.leaseRules,
	}
	const groups = new Map<string, LeaseNeed>()
	for (const [index, pinned] of testEnvironments(request.defaultEnvironment, request.environments).entries()) {
		const { profile } = targetRevision(store, pinned.targetId, pinned.targetRevision)
		groups.set(
			environmentId(pinned),
			index === 0
				? primary
				: {
						targetId: pinned.targetId,
						instanceId: pinned.instanceId,
						build: pinned.build,
						testers: 1,
						markerId: runId,
						marker: testMarker(request.marker, index, attempt),
						prepares: true,
						reset: profile.reset,
						rules: profile.leases ?? {},
					}
		)
	}
	for (const test of plan.tests.filter((item) => request.selectedTestIds.includes(item.id))) {
		const assigned = new Set<string>()
		for (const step of test.steps ?? []) {
			const pinned = request.environments[test.id][step.id]
			const need = groups.get(environmentId(pinned))!
			if (!step.accountRole || assigned.has(step.accountRole.label)) continue
			const role: LeaseRole = {
				testId: test.id,
				label: step.accountRole.label,
				kind: step.accountRole.kind ?? 'account',
			}
			;(need.roles ??= []).push(role)
			assigned.add(role.label)
		}
	}
	return { ...primary, also: [...groups.values()].slice(1) }
}

// The harness that the request fixed for the built-in consumer.
export function stageHarness(_store: Store, work: WorkBody): Harness | undefined {
	return (work.input as { launch?: Launch }).launch?.harness
}

// A request for a consumer that is not built in fixed no launch. The built-in consumer does not run it,
// also when the route changes later.
export function stageNotLocal(_store: Store, work: WorkBody) {
	return (work.input as { launch?: Launch }).launch
		? undefined
		: `Work ${work.workId} was requested for a consumer that is not built in. The built-in consumer cannot run it. Cancel it, then request the work again.`
}

// The last write of a command for the subject under this work that was not refused.
function savedUnder(store: Store, work: WorkBody, command: string, key: string) {
	return one<Saved>(
		store,
		`SELECT id, response FROM operations WHERE work_id = ? AND command = ? AND status != 'rejected'
			AND json_extract(arguments, '$.' || ?) = ? ORDER BY rowid DESC LIMIT 1`,
		work.workId,
		command,
		key,
		work.subject
	)
}

function missing(work: WorkBody, command: string) {
	return `No ${command} for ${work.subject} is recorded under work ${work.workId}. Run checkmate ${command} ${work.subject}.`
}

export function setupCheck(store: Store, work: WorkBody) {
	return savedUnder(store, work, 'target save', 'targetId') ? [] : [missing(work, 'target save')]
}

export function setupComplete(store: Store, work: WorkBody) {
	const saved = savedUnder(store, work, 'target save', 'targetId')!
	const { revision } = one<{ revision: number }>(
		store,
		'SELECT revision FROM profiles WHERE target_id = ? AND operation_id = ?',
		work.subject,
		saved.id
	) ?? { revision: targetRevision(store, work.subject).revision }
	return { targetId: work.subject, revision, operation: saved.id }
}

// The revision that a save of the work wrote. A later revision can come from a write outside the work.
// A save that repeats a stored revision wrote none, so the current revision is its revision.
function savedRevision(store: Store, planId: string, operationId: string) {
	const saved = one<{ revision: number }>(
		store,
		'SELECT revision FROM plan_revisions WHERE plan_id = ? AND operation_id = ?',
		planId,
		operationId
	)
	return saved?.revision ?? planRevision(store, planId).plan.revision
}

export function planCheck(store: Store, work: WorkBody) {
	if (!savedUnder(store, work, 'plan save', 'planId')) return [missing(work, 'plan save')]
	if (!one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ? AND revision = 1', work.subject))
		return [`Plan ${work.subject} has no revision 1.`]
	const uncovered = uncoveredRequirements(planRevision(store, work.subject).plan)
	return uncovered.length
		? [`Plan ${work.subject} has requirements with no test and no gap: ${uncovered.join(', ')}.`]
		: []
}

export function planComplete(store: Store, work: WorkBody) {
	const { build, instance } = work.input as WorkQaPlan
	const saved = savedUnder(store, work, 'plan save', 'planId')!
	const explorationIds = one<{ ids: string }>(
		store,
		`SELECT json_group_array(exploration_id) AS ids FROM (
			SELECT x.exploration_id FROM explorations x JOIN operations o ON o.id = x.operation_id
			WHERE o.work_id = ? ORDER BY x.rowid)`,
		work.workId
	)!.ids
	return {
		planId: work.subject,
		revision: savedRevision(store, work.subject, saved.id),
		operation: saved.id,
		build,
		instance,
		notReady: notReadyReasons(store, work.subject),
		explorationIds: JSON.parse(explorationIds) as string[],
	}
}

function pendingDecisions(store: Store, planId: string) {
	return one<{ count: number }>(
		store,
		'SELECT count(*) AS count FROM decisions WHERE plan_id = ? AND applied_revision IS NULL AND invalidated_revision IS NULL',
		planId
	)!.count
}

// A revise is due while decisions are pending or checks still need migrating to the current shape.
export function reviseNeeded(store: Store, planId: string) {
	return pendingDecisions(store, planId) > 0 || migrationTests(planRevision(store, planId).plan).length > 0
}

export function reviseCheck(store: Store, work: WorkBody) {
	const saved = savedUnder(store, work, 'plan revise', 'planId')
	if (!saved) return [missing(work, 'plan revise')]
	const pending = servicesSetting(store).next.reviseAfterAnswer
		? one(
				store,
				`SELECT 1 FROM decisions d JOIN operations o ON o.id = d.operation_id
			WHERE d.plan_id = ? AND d.applied_revision IS NULL AND d.invalidated_revision IS NULL
				AND o.rowid <= (SELECT rowid FROM operations WHERE id = ?)`,
				work.subject,
				saved.id
			)
		: pendingDecisions(store, work.subject)
	return pending || migrationTests(planRevision(store, work.subject).plan).length
		? [`Plan ${work.subject} still has a pending decision or a check to migrate. Revise it again.`]
		: []
}

export function reviseComplete(store: Store, work: WorkBody) {
	const saved = savedUnder(store, work, 'plan revise', 'planId')!
	return { planId: work.subject, revision: savedRevision(store, work.subject, saved.id), operation: saved.id }
}

// The tests of the run whose outcome counts for the work: an outcome that was written under the work, or
// that the run had when the work was requested. While the work is open, no other write changes the run.
function countedOutcomes(store: Store, work: WorkBody, runId: string) {
	return all<{ test_id: string }>(
		store,
		`SELECT o.test_id FROM current_outcomes o JOIN operations p ON p.id = o.operation_id
			WHERE o.run_id = ? AND (p.work_id = ? OR p.rowid < (
				SELECT q.rowid FROM work w JOIN operations q ON q.id = w.operation_id WHERE w.work_id = ?))`,
		runId,
		work.workId,
		work.workId
	).map((row) => row.test_id)
}

export function executeCheck(store: Store, work: WorkBody) {
	const { runId, attempt } = work.input as WorkQaExecute
	if (currentAttempt(store, runId) !== attempt)
		return [`Run ${runId} is not in attempt ${attempt}, which work ${work.workId} was requested for.`]
	const counted = countedOutcomes(store, work, runId)
	const run = runState(store, runId)
	const open = run.request.selectedTestIds.filter((testId) => !counted.includes(testId))
	if (open.length)
		return [`Run ${runId} has selected tests with no outcome under work ${work.workId}: ${open.join(', ')}.`]
	const reason = runLeaseReason(store, run, work.workId)
	return reason ? [reason] : []
}

function replyText(reply: unknown, field: string) {
	const value = (reply as Record<string, unknown> | null)?.[field]
	return typeof value === 'string' && value.trim() ? value : undefined
}

// Finishes the run in the transaction of the work finish. A run that cannot be completed for a failed
// cleanup or a test closed as error finishes as an operational error.
export function executeComplete(store: Store, work: WorkBody, reply: unknown, operationId: string, at: string) {
	const { runId } = work.input as WorkQaExecute
	const outcomes = [...runOutcomes(store, runId).values()]
	const deadline = outcomes.find((item) => item.outcome === 'not_run' && item.cause === 'deadline')
	const skipped = outcomes.find((item) => item.outcome === 'not_run')
	const cleanup = replyText(reply, 'cleanup')
	const ending = deadline
		? {
				completion: 'interrupted',
				cause: 'deadline',
				reason: deadline.reason ?? 'The deadline is used up before every selected test ran.',
			}
		: {
				completion:
					skipped || cleanup === 'failed' || outcomes.some((item) => item.outcome === 'error')
						? 'operational_error'
						: 'completed',
				reason: skipped?.reason ?? undefined,
			}
	const change = recordFinish(store, operationId, at, {
		runId,
		...ending,
		cleanup: cleanup && (cleanupStatuses as readonly string[]).includes(cleanup) ? cleanup : 'not_applicable',
		cleanupReason: replyText(reply, 'cleanupReason') ?? 'The consumer reported no tool session.',
	})
	return { ...change.reply.data, runId }
}

export function startedRun(store: Store, runId: string) {
	const run = one<RunRow>(store, 'SELECT * FROM runs WHERE run_id = ?', runId)
	requireCondition(run, `Unknown run: ${runId}. Run checkmate run begin before checkmate qa execute.`)
	requireCondition(
		!one(store, 'SELECT 1 FROM results WHERE run_id = ?', runId),
		`Run ${runId} is finished. A finished run does not change.`
	)
	return run
}

export function runProfile(store: Store, run: RunRow) {
	const row = one<{ body: string }>(
		store,
		'SELECT body FROM profiles WHERE target_id = ? AND revision = ?',
		run.target_id,
		run.target_revision
	)!
	return JSON.parse(row.body) as Profile
}

// A run keeps the target profile it began with. If the person has since changed how the target authenticates,
// the children would test without the new reference, so the run must begin again.
function requireCurrentAuthentication(store: Store, run: RunRow) {
	const current = targetRevision(store, run.target_id).profile
	const pinned = runProfile(store, run)
	requireCondition(
		JSON.stringify(current.authentication) === JSON.stringify(pinned.authentication),
		`Target ${run.target_id} changed its authentication after run ${run.run_id} began: it now uses ${current.authentication.kind}, the run used ${pinned.authentication.kind}.`
	)
}

// The input of the work, from the state of its subject. Each gate reads the record after the write lock.
function subjectInput(store: Store, request: QaRequest) {
	const { type, subject } = request
	requireWellFormed(
		type === 'qa.plan' || (request.build === undefined && request.instance === undefined),
		'Only qa plan takes a build and an instance.'
	)
	if (type === 'qa.setup') {
		requireCondition(
			one(store, 'SELECT 1 FROM target_requests WHERE target_id = ?', subject),
			`Unknown target request: ${subject}. Run checkmate target open first.`
		)
		return { targetId: subject }
	}
	if (type === 'qa.plan') {
		const { request: planned, target } = planRequest(store, subject)
		requireCondition(
			planMode(store, subject) === 'plan',
			`Plan ${subject} is in exploratory mode. qa.plan writes the tests of a plan in plan mode.`,
			`The oracle changes the mode: checkmate plan mode ${subject} plan --rationale "<why>"`
		)
		requireCondition(
			!one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ?', subject),
			`Plan ${subject} has revision 1. Use ${qaCommand('qa.revise', subject)} for changes.`
		)
		requireNoBuildWait(store, subject)
		const build = requireBuild(request.build ?? planned.build)
		const instance = runInstance(store, target.profile.targetId, request.instance, build)
		requireValidRecipes(
			store.workspace,
			planTools(planned, target.profile).map((tool) => tool.name)
		)
		return {
			planId: subject,
			build,
			instance: instance.instanceId,
			targetId: target.profile.targetId,
			targetRevision: target.revision,
			entries: instance.entries,
			planning: planned,
		}
	}
	if (type === 'qa.revise') {
		requireCondition(
			one(store, 'SELECT 1 FROM plan_revisions WHERE plan_id = ?', subject),
			`Unknown plan: ${subject}`
		)
		requireCondition(
			reviseNeeded(store, subject),
			`Plan ${subject} has no pending decision and no check to migrate. Record one with checkmate gap answer.`
		)
		return { planId: subject }
	}
	const run = startedRun(store, subject)
	requireRunResume(store, subject, JSON.parse(run.request) as RunRequest)
	requireCurrentAuthentication(store, run)
	requirePermanentSelection(store, subject)
	return { runId: subject, attempt: currentAttempt(store, subject) }
}

// The launch of the built-in consumer: the harness, the tool rules, and the host arguments.
function launchOf(store: Store, request: QaRequest, env: Env): Launch {
	const harness = selectedHarness(workspaceEnv(store, requestEnv(store, env, request.type)))
	requireChild(env, harness)
	const timeout = request.timeoutSeconds === undefined ? {} : { timeoutSeconds: request.timeoutSeconds }
	if (harness === 'pi') {
		requireWellFormed(
			!request.allow.length && !request.claudeArgs.length,
			'Pi does not accept --allow or --claude-arg. Pi controls its own tools.'
		)
		return { harness, allow: [], claudeArgs: [], ...timeout, nativeTools: request.nativeTools }
	}
	const allow = request.allow.length ? request.allow : ruleTokens(testerRulesText(store, 'claude'))
	requireWellFormed(allow.length, `QA work needs tool rules. Minimum: ${minimumRules.join(', ')}`)
	checkStageArgs(request.claudeArgs)
	return { harness, allow, claudeArgs: request.claudeArgs, ...timeout, nativeTools: request.nativeTools }
}

function requestReply(work: WorkBody, recorded: boolean, route: string, runner: string | null = null) {
	const local = Boolean((work.input as { launch?: Launch }).launch)
	return completed(work.subject, {
		workId: work.workId,
		type: work.type,
		recorded,
		route,
		runner,
		next: [local ? `checkmate work wait ${work.workId}` : `checkmate work show ${work.workId}`],
	})
}

// The reply of the request that made a work. It requests nothing, so a wait that continues cannot start a
// second work when the first has ended.
export function requestedQaWork(store: Store, workId: string, type: QaType, subject: string) {
	const { work } = showWork(store, workId).data as { work: WorkBody }
	requireCondition(
		work.type === type && work.subject === subject,
		`Work ${workId} is not the ${type} work of ${subject}.`
	)
	const local = Boolean((work.input as { launch?: Launch }).launch)
	return requestReply(work, false, local ? 'builtin' : routeOf(store, type).consumer)
}

// The request of one QA stage inside a write transaction. A person and a link request through it. The caller
// starts the runner.
export function insertQaRequest(
	store: Store,
	operationId: string,
	at: string,
	writer: string,
	request: QaRequest,
	env: Env,
	cause: string | null = null,
	ended?: string
) {
	const { type, subject } = request
	const key = `${type}:${subject}`
	const open = openDuplicate(store, type, key, new Date(at))
	if (open) {
		const local = Boolean((open.body.input as { launch?: Launch }).launch)
		return { body: open.body, recorded: false, route: local ? 'builtin' : routeOf(store, type).consumer }
	}
	const input = subjectInput(store, request)
	requireNoLostProcesses(store, ended)
	const route = routeOf(store, type)
	const builtin = route.consumer === 'builtin'
	if (!builtin)
		requireWellFormed(
			!request.allow.length && !request.claudeArgs.length && request.timeoutSeconds === undefined,
			`${type} goes to the ${route.consumer} consumer. --allow, --claude-arg and --timeout apply only to the built-in consumer.`
		)
	const launch = builtin ? { launch: launchOf(store, request, env) } : {}
	const { body } = insertWork(store, operationId, at, writer, {
		type,
		subject,
		input: { ...input, ...launch },
		cause,
		dedupeKey: key,
		deadlineSeconds: null,
		attempts: 1,
	})
	return { body, recorded: true, route: route.consumer }
}

// Requests one QA stage. Every check that decides the request runs in its write transaction. The
// requester starts the runner that the transaction reserved.
export function requestQaWork(store: Store, actor: string | undefined, request: QaRequest, env: Env): Reply {
	const { type, subject } = request
	const command = `qa ${type.slice(3)}`
	authorizeBeforeEffects(store, { command, subject })
	settleWork(store)
	endLostProcesses(store)
	let reserved = false
	const reply = write(store, { actor, command, subject, input: request }, (operationId, at, writer) => {
		const { body, recorded, route } = insertQaRequest(store, operationId, at, writer, request, env)
		if (!recorded) return { reply: requestReply(body, false, route), subjects: [] }
		if (route === 'builtin') reserved = reserveRunner(store.workspace, body.workId, 0)
		return {
			reply: requestReply(body, true, route),
			subjects: workSubjects(body),
		}
	})
	if (reply.data.recorded !== true) return reply
	const runner = startRunnerOf(store, reply.data.workId as string, { ...env, CHECKMATE_ACTOR: actor }, reserved)
	return { ...reply, data: { ...reply.data, runner } }
}
