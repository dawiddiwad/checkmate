import { createRecordFolder } from './record-folders.ts'
import type { Actions, Gap, Plan, PlanRequest, Profile, Result } from './types.ts'
import type { InstanceRecord } from './targets.ts'
import actionSchema from '../contracts/actions.schema.json' with { type: 'json' }
import type { Store } from './store.ts'
import { all, canonical, completed, digest, execute, one, removeTemporaryDirectory, ulid, write } from './store.ts'
import { decideWait, openQaWork } from './work.ts'
import { acceptWait } from './oracle.ts'
import type { AssertionResult, ResultTest, Test, TestAssertion } from './contracts.ts'
import type { RetestDefect } from './plans.ts'
import {
	Refusal,
	approvalPolicy,
	expectDigest,
	refusalReasons,
	requireChoice,
	requireCondition,
	requireBuild,
	requireIdentifier,
	requireText,
	requireWellFormed,
	resultCoverage,
	revisionReference,
	testOutcome,
	testAssertions,
	testReference,
	unusedId,
	validate,
	withoutEmptyMetadata,
} from './contracts.ts'
import {
	approvalState,
	dependencyBlock,
	expectDecision,
	gate,
	executionTarget,
	latestPlans,
	openRunGapReasons,
	planRevision,
	planRequest,
	planRunGaps,
	recordApproval,
} from './plans.ts'
import { correctedEntryText, findInstance, readinessHint, runInstance, targetRevision } from './targets.ts'
import { changesData, markerFor } from './resets.ts'
import { addPlanBuild } from './journal.ts'
import { permanentSelection } from './permanent.ts'
import { instanceRequiresLease, readySlot } from './leases.ts'
import { readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { basename, extname, isAbsolute, join, resolve, sep } from 'node:path'
import { randomUUID } from 'node:crypto'
import {
	expectationMatches,
	expectsBareValue,
	isBareValue,
	unitNotObserved,
	looksShellExpanded,
	looksTruncatedMoney,
	presenceContradiction,
	repeatsExpectation,
	wrappedValue,
} from './expectation.ts'
import { checkRequest, requestMatches } from './routes.ts'
import { choiceText, evidenceChoices, evidenceKindOfFile, givenBy, requireValidRecipes } from './recipes.ts'
import {
	environmentId,
	environmentReference,
	pinEnvironment,
	testEnvironments,
	testMarker,
} from './test-environment.ts'
import type { StepEnvironments, TestEnvironment } from './test-environment.ts'

export type RunRow = {
	run_id: string
	plan_id: string
	plan_revision: number
	plan_sha256: string
	target_id: string
	target_revision: number
	instance_id: string
	application_build: string
	request: string
	started_at: string
	tool_session: string
	deadline_seconds: number
}
export type RunRequest = {
	instance: InstanceRecord
	planning: PlanRequest
	leaseRules: NonNullable<Profile['leases']>
	defaultEnvironment: TestEnvironment
	environments: StepEnvironments
	selectedTestIds: string[]
	partialExecution: string
	onNewBlocker: string
	timeoutSeconds: number
	retestOf: string | null
	retestDefects?: RetestDefect[]
	permanent?: { reference: string; sourceRevision: number; resultSha256: string | null }
	// The exploration whose claims this run records. Such a run tests nothing on the target.
	findingsOf?: string
	marker: string
}
export type RunState = { row: RunRow; request: RunRequest; plan: Plan; finished: boolean }
export type OutcomeRow = {
	test_id: string
	attempt: number
	outcome: ResultTest['outcome']
	reason: string | null
	cause: string | null
	tool_error: number | null
}
export type AssertionRow = {
	test_id: string
	assertion_id: string
	attempt: number
	result: AssertionResult
	observed: string | null
	reason: string | null
}
export type EvidenceRow = {
	id: string
	test_id: string
	assertion_id: string | null
	step_id: string | null
	kind: Result['evidence'][number]['kind']
	name: string
	media_type: string
	sha256: string
	size: number
}
export type BeginInput = {
	runId: string
	reference: string
	tests?: string[]
	build: string
	instance?: string
	partial?: string
	onNewBlocker?: string
	timeoutSeconds?: number
	retestOf?: string | null
}
export type EvidenceInput = { file: string; kind?: string } | { text: string; kind?: string }
type Assertion = Test['assertions'][number]
// The observed value of a check whose text or element was not on the page after the action.
export const absentObservation = '(absent)'

export type CheckInput = NonNullable<Actions['record_check']>
export type CloseInput = NonNullable<Actions['close_test']>
export type FinishInput = {
	runId: string
	completion: string
	cause?: string
	reason?: string
	cleanup: string
	cleanupReason: string
}
export type ResumeInput = { runId: string; error?: string[]; reason?: string }
export type ResultVerdict = { runId: string; rationale: string; expectSha256?: string; expectDecision?: string }

export const maxEvidenceBytes = 32 * 1024 * 1024
export const assertionResults = actionSchema.properties.record_check.properties.result.enum
export const closeOutcomes = actionSchema.properties.close_test.properties.outcome.enum
export const completions = ['completed', 'interrupted', 'operational_error'] as const
export const cleanupStatuses = ['completed', 'failed', 'not_applicable'] as const
export const newBlockerPolicies = ['continue_independent', 'return_to_oracle'] as const
export const stoppedReason = 'Run stopped before the test closed. Actions may have occurred.'
export const closeCauses = actionSchema.properties.close_test.properties.cause.enum
export const interruptCauses = ['deadline', 'host_stopped', 'tool_unavailable'] as const
export const deadlineShare = 0.9
const mediaTypes: Record<string, string> = {
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif',
	'.json': 'application/json',
	'.xml': 'application/xml',
	'.csv': 'text/csv',
	'.mp4': 'video/mp4',
	'.txt': 'text/plain',
	'.log': 'text/plain',
	'.md': 'text/markdown',
	'.html': 'text/html',
	'.zip': 'application/zip',
}

export function evidenceDirectory(runId: string) {
	return `.checkmate/tmp/${runId}/`
}

export function runState(store: Store, runId: string): RunState {
	const row = one<RunRow>(store, 'SELECT * FROM runs WHERE run_id = ?', runId)
	requireCondition(row, `Unknown run: ${runId}`)
	const plan = one<{ body: string }>(
		store,
		'SELECT body FROM plan_revisions WHERE plan_id = ? AND revision = ?',
		row.plan_id,
		row.plan_revision
	)!
	const content = JSON.parse(plan.body) as Plan
	const correct = correctedEntryText(store, row.target_id, row.instance_id)
	for (const test of content.tests) {
		test.body = correct(test.body)
		for (const step of test.steps ?? []) step.body = correct(step.body)
		for (const assertion of [...test.assertions, ...(test.steps ?? []).flatMap((step) => step.assertions ?? [])]) {
			if (assertion.request) assertion.request = correct(assertion.request)
		}
	}
	return {
		row,
		request: JSON.parse(row.request),
		plan: content,
		finished: Boolean(one(store, 'SELECT 1 FROM results WHERE run_id = ?', runId)),
	}
}

export function requirePermanentSelection(store: Store, runId: string) {
	const run = runState(store, runId)
	const saved = run.request.permanent
	if (!saved) return
	const selected = permanentSelection(store, run.row.plan_id, saved.reference)
	requireCondition(
		selected.revision === run.row.plan_revision &&
			selected.snapshotSha256 === run.row.plan_sha256 &&
			selected.sourceRevision === saved.sourceRevision &&
			selected.resultSha256 === saved.resultSha256 &&
			JSON.stringify(selected.tests) === JSON.stringify(run.request.selectedTestIds),
		`Run ${runId} no longer matches its permanent promotion.`
	)
}

// The run of a write. While a qa.execute work is open for the run, only a write under that work changes
// the run.
function startedRun(store: Store, runId: string, at: string) {
	const run = runState(store, runId)
	requireCondition(
		!run.finished,
		`Run ${runId} is finished. A finished run does not change.`,
		`Run checkmate status ${run.plan.planId} to see the next step.`
	)
	const workId = executeWork(store, runId, at)
	requireCondition(
		workId === undefined || store.work?.(at) === workId,
		`Run ${runId} is under work ${workId}. Only a write under the claim of that work changes the run.`,
		`Wait for the work with checkmate work wait ${workId}, or stop it with checkmate work cancel ${workId} --reason "<why>".`
	)
	return run
}

export function runLeaseReason(store: Store, run: RunState, workId: string | undefined) {
	if (run.request.findingsOf) return undefined
	const { run_id: runId, target_id: targetId, instance_id: instanceId, target_revision: revision } = run.row
	const required = Object.values(run.request.environments ?? {}).flatMap(Object.values)
	const usesRoles = run.plan.tests.some(
		(test) => run.request.selectedTestIds.includes(test.id) && test.steps?.some(({ accountRole }) => accountRole)
	)
	const missing = required.find(
		(environment) =>
			(usesRoles || environment.targetId !== targetId || environment.instanceId !== instanceId) &&
			(!workId || !readySlot(store, workId, environment.targetId, environment.instanceId))
	)
	if (missing) return `Run ${runId} needs a ready lease for ${missing.targetId}/${missing.instanceId}.`
	if (workId !== undefined && readySlot(store, workId, targetId, instanceId)) return undefined
	if (
		!instanceRequiresLease(store, targetId, instanceId, {
			...targetRevision(store, targetId, revision).profile,
			leases: run.request.leaseRules,
		})
	)
		return undefined
	return `Run ${runId} is on ${targetId}/${instanceId}, which requires a ready lease. A test of the run is recorded only under a claim that holds that lease.`
}

function testedRun(store: Store, runId: string, at: string, closingInterruptedTest = false) {
	const run = startedRun(store, runId, at)
	const workId = store.work?.(at)
	if (!closingInterruptedTest) requireRunResume(store, runId, run.request, workId)
	const reason = runLeaseReason(store, run, workId)
	requireCondition(
		reason === undefined,
		reason ?? '',
		`Request the work: checkmate qa execute ${runId}. To drive the run by hand, take it in the UI or claim it with checkmate work claim <workId> --kind human --consumer <name>. Then run checkmate lease request with its claim token in CHECKMATE_WORK and record under the same token.`
	)
	return run
}

function executeWork(store: Store, runId: string, at: string) {
	return openQaWork(store, 'qa.execute', runId, at)
}

// The finish of the work finishes its run, and a run does not get a new attempt under an open work.
function requireNoExecuteWork(store: Store, runId: string, at: string) {
	const workId = executeWork(store, runId, at)
	requireCondition(
		workId === undefined,
		`Run ${runId} is under work ${workId}. The finish of that work finishes the run.`,
		`Finish the work under its claim with checkmate work finish, or stop it with checkmate work cancel ${workId} --reason "<why>".`
	)
}

function selectedTest(run: RunState, testId: string): Test {
	requireWellFormed(
		run.request.selectedTestIds.includes(testId),
		`Test ${testId} is not selected in run ${run.row.run_id}`,
		`Use one of: ${run.request.selectedTestIds.join(', ')}.`
	)
	return run.plan.tests.find((test) => test.id === testId)!
}

export function runClock(
	store: Store,
	row: Pick<RunRow, 'run_id' | 'deadline_seconds'>,
	at = new Date().toISOString()
) {
	const attempt = one<{ attempt: number; started_at: string }>(
		store,
		'SELECT attempt, started_at FROM run_attempts WHERE run_id = ? ORDER BY attempt DESC LIMIT 1',
		row.run_id
	)!
	const start = Date.parse(attempt.started_at)
	const elapsedSeconds = Math.max(0, Math.floor((Date.parse(at) - start) / 1000))
	return {
		attempt: attempt.attempt,
		attemptStartedAt: attempt.started_at,
		deadline: new Date(start + row.deadline_seconds * 1000).toISOString(),
		deadlineSeconds: row.deadline_seconds,
		elapsedSeconds,
		remainingSeconds: Math.max(0, row.deadline_seconds - elapsedSeconds),
	}
}

function refuseEarlyDeadline(store: Store, row: RunRow, at: string) {
	const clock = runClock(store, row, at)
	const used = clock.elapsedSeconds / clock.deadlineSeconds
	requireCondition(
		used >= deadlineShare,
		`Only ${Math.floor(used * 100)}% of the deadline is used: ${clock.elapsedSeconds} of ${clock.deadlineSeconds} seconds, ${clock.remainingSeconds} remain until ${clock.deadline}. Continue the remaining tests.`
	)
}

export function currentAttempt(store: Store, runId: string) {
	return one<{ attempt: number }>(store, 'SELECT max(attempt) AS attempt FROM run_attempts WHERE run_id = ?', runId)!
		.attempt
}

function claimedExecuteWork(store: Store, runId: string, attempt: number) {
	return one<{ work_id: string }>(
		store,
		`SELECT w.work_id FROM work w WHERE w.type = 'qa.execute' AND w.subject = ?
		AND w.body ->> '$.input.attempt' = ?
		AND EXISTS (SELECT 1 FROM work_events e WHERE e.work_id = w.work_id AND e.step = 'claimed')
		ORDER BY w.rowid DESC LIMIT 1`,
		runId,
		attempt
	)
}

// A closed execute work leaves its attempt in place until the operator resumes the run.
export function requireRunResume(store: Store, runId: string, request: RunRequest, workId?: string) {
	const previous = claimedExecuteWork(store, runId, currentAttempt(store, runId))
	if (!previous || previous.work_id === workId) return
	const closed = runOutcomes(store, runId)
	const unfinished = request.selectedTestIds.filter((testId) => !closed.has(testId))
	requireCondition(
		!unfinished.length,
		`Work ${previous.work_id} ended before ${unfinished.join(', ')} finished in run ${runId}.`,
		`Run checkmate run resume ${runId}.`
	)
}

export function runOutcomes(store: Store, runId: string) {
	const rows = all<OutcomeRow>(
		store,
		`SELECT o.*, CASE p.command WHEN 'run close' THEN json_extract(p.arguments, '$.cause') END AS cause,
			p.command = 'run close' AND p.arguments ->> '$.outcome' = 'error' AS tool_error
		FROM current_outcomes o JOIN outcomes history USING (run_id, test_id, attempt)
		LEFT JOIN operations p ON p.id = o.operation_id WHERE o.run_id = ? ORDER BY history.rowid`,
		runId
	)
	return new Map(rows.map((row) => [row.test_id, row]))
}

type StepOutcome = 'passed' | 'failed' | 'blocked' | 'not_run' | 'error' | 'inconclusive'
type StepOutcomeRow = { step_id: string; outcome: StepOutcome; reason: string | null }

export function runStepOutcomes(store: Store, runId: string, testId: string) {
	const rows = all<StepOutcomeRow>(
		store,
		`SELECT s.step_id, s.reason, CASE
			WHEN s.tool_error = 0 THEN s.outcome
			WHEN p.response ->> '$.data.outcome' = 'inconclusive' THEN 'inconclusive'
			ELSE 'error' END AS outcome
		FROM run_step_outcomes s JOIN run_test_attempts a USING (run_id, test_id, attempt)
		LEFT JOIN operations p ON p.id = s.operation_id
		WHERE s.run_id = ? AND s.test_id = ?`,
		runId,
		testId
	)
	return new Map(rows.map((row) => [row.step_id, row]))
}

function recordStepOutcome(
	store: Store,
	operationId: string,
	runId: string,
	testId: string,
	stepId: string,
	outcome: StepOutcome,
	reason: string | null
) {
	const toolError = outcome === 'error' || outcome === 'inconclusive'
	execute(
		store,
		'INSERT INTO run_step_outcomes (run_id, test_id, step_id, attempt, outcome, reason, tool_error, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
		runId,
		testId,
		stepId,
		currentAttempt(store, runId),
		toolError ? 'failed' : outcome,
		reason,
		Number(toolError),
		operationId
	)
}

function skipOpenSteps(store: Store, operationId: string, runId: string, test: Test, reason: string | null) {
	if (!test.steps?.length) return
	const closed = runStepOutcomes(store, runId, test.id)
	for (const step of test.steps)
		if (!closed.has(step.id)) recordStepOutcome(store, operationId, runId, test.id, step.id, 'not_run', reason)
}

export function evidenceSummary(row: EvidenceRow, request: RunRequest): Result['evidence'][number] {
	const step = row.step_id
	return {
		id: row.id,
		testId: row.test_id,
		assertionId: row.assertion_id,
		...(step ? { stepId: step } : {}),
		environment: environmentReference(
			(step ? request.environments[row.test_id]?.[step] : undefined) ?? request.defaultEnvironment
		),
		kind: row.kind,
		name: row.name,
		mediaType: row.media_type,
		sha256: row.sha256,
		size: row.size,
	}
}

// A test keeps its last assigned attempt, even if a different test has since replayed.
const currentObservation = `a.attempt = (
	SELECT t.attempt FROM run_test_attempts t WHERE t.run_id = a.run_id AND t.test_id = a.test_id
)`

export function runAssertions(store: Store, runId: string) {
	const rows = all<AssertionRow>(
		store,
		`SELECT a.* FROM assertion_results a WHERE a.run_id = ? AND ${currentObservation} ORDER BY a.rowid`,
		runId
	)
	// A correction comes after the result it corrects, so the last row for an assertion is its current result.
	const corrections = all<AssertionRow>(
		store,
		`SELECT a.* FROM assertion_corrections a WHERE a.run_id = ? AND ${currentObservation} ORDER BY a.rowid`,
		runId
	)
	return new Map([...rows, ...corrections].map((row) => [`${row.test_id}.${row.assertion_id}`, row]))
}

export function runEvidence(store: Store, runId: string) {
	return all<EvidenceRow>(
		store,
		`SELECT a.id, a.test_id, a.assertion_id, a.step_id, a.kind, a.name, a.media_type, a.sha256, b.size
		FROM evidence a JOIN blobs b ON b.sha256 = a.sha256 WHERE a.run_id = ? AND ${currentObservation} ORDER BY a.rowid`,
		runId
	)
}

export function runFindings(store: Store, runId: string): Result['findings'] {
	return all<{ body: string }>(store, 'SELECT body FROM findings WHERE run_id = ? ORDER BY rowid', runId).map((row) =>
		JSON.parse(row.body)
	)
}

export function currentRunFindings(store: Store, runId: string) {
	const evidence = new Set(runEvidence(store, runId).map(({ id }) => id))
	return runFindings(store, runId).filter(
		(finding) => !finding.evidenceIds.length || finding.evidenceIds.every((id) => evidence.has(id))
	)
}

// A test closed as error observed nothing. A defect that names only such tests is not a verdict; it stays stored.
export function isVerdict(finding: Result['findings'][number], outcomes: ReturnType<typeof runOutcomes>) {
	return finding.type !== 'defect' || !finding.testIds.every((id) => outcomes.get(id)?.outcome === 'error')
}

export function verdictFindings(store: Store, runId: string): Result['findings'] {
	const outcomes = runOutcomes(store, runId)
	return currentRunFindings(store, runId).filter((finding) => isVerdict(finding, outcomes))
}

export function runGaps(store: Store, runId: string): Gap[] {
	return all<{ body: string }>(store, 'SELECT body FROM run_gaps WHERE run_id = ? ORDER BY rowid', runId).map((row) =>
		JSON.parse(row.body)
	)
}

export function beginRun(store: Store, actor: string | undefined, input: BeginInput) {
	return begin(store, actor, input)
}

// The findings run of an exploration records what the exploration observed. It begins with the same gate.
export function beginFindingsRun(store: Store, actor: string | undefined, input: BeginInput, explorationId: string) {
	return begin(store, actor, input, undefined, explorationId)
}

export function beginPermanentRun(
	store: Store,
	actor: string | undefined,
	input: {
		runId: string
		planId: string
		build: string
		instance?: string
		promotion?: string
		timeoutSeconds?: number
	}
) {
	return begin(
		store,
		actor,
		{
			runId: input.runId,
			reference: input.planId,
			build: input.build,
			instance: input.instance,
			timeoutSeconds: input.timeoutSeconds,
		},
		input
	)
}

function begin(
	store: Store,
	actor: string | undefined,
	input: BeginInput,
	permanent?: { planId: string; promotion?: string },
	findingsOf?: string
) {
	const reply = write(
		store,
		{
			actor,
			command: permanent ? 'run permanent' : 'run begin',
			subject: input.runId,
			input: permanent ? { ...input, ...permanent } : input,
		},
		(operationId, at, actor) => insertRun(store, operationId, at, actor, input, permanent, findingsOf)
	)
	if (reply.status === 'completed') createRecordFolder(store.workspace, evidenceDirectory(input.runId), 'run')
	return reply
}

// Begins a run inside a write transaction. A person and the link retestAfterBuild begin through it.
export function insertRun(
	store: Store,
	operationId: string,
	at: string,
	actor: string,
	input: BeginInput,
	permanent?: { planId: string; promotion?: string },
	findingsOf?: string
) {
	const runId = requireIdentifier(input.runId, 'run ID')
	const build = requireBuild(input.build)
	requireCondition(
		!one(store, 'SELECT 1 FROM runs WHERE run_id = ?', runId),
		`Run ${runId} exists. Use a new run ID.`
	)
	const onNewBlocker = requireChoice(
		input.onNewBlocker ?? 'continue_independent',
		newBlockerPolicies,
		'new blocker policy (--on-new-blocker)'
	)
	const timeoutSeconds = input.timeoutSeconds ?? 600
	requireWellFormed(
		Number.isInteger(timeoutSeconds) && timeoutSeconds > 0 && timeoutSeconds <= 3600,
		`Invalid timeout: ${timeoutSeconds}. Use 1 to 3600 seconds.`
	)
	const selection = permanent ? permanentSelection(store, permanent.planId, permanent.promotion) : null
	const requested = selection
		? {
				...input,
				reference: selection.reference,
				tests: selection.tests,
				partial: 'wait_for_resolution',
				permanent: selection.reference,
			}
		: input
	const resolved = plannedTarget(store, requested.reference, Boolean(selection))
	const instance = runInstance(store, resolved.profile.targetId, input.instance, build, resolved.profile)
	const checked = gate(store, { ...requested, instance: instance.instanceId })
	if (checked.reply.status !== 'completed') {
		const reasons = [refusalReasons.prohibited, ...checked.reply.reasons]
		return {
			reply: { ...checked.reply, subject: runId, reasons, refusal: 'prohibited' as const },
			subjects: [],
		}
	}
	const { plan, sha256 } = checked.revision
	requireValidRecipes(
		store.workspace,
		targetRevision(store, plan.target.targetId, plan.target.revision).profile.tools.map((tool) => tool.name)
	)
	// Include the creation operation so a deleted run ID can be used again with a fresh marker.
	const marker = markerFor(store, `run-${runId}-${operationId}`)
	const request: RunRequest = {
		instance,
		planning: planRequest(store, plan.planId).request,
		leaseRules: targetRevision(store, plan.target.targetId).profile.leases ?? {},
		defaultEnvironment: pinEnvironment(checked.target, instance, build),
		environments: checked.environments,
		selectedTestIds: checked.tests,
		partialExecution: checked.partial,
		onNewBlocker,
		marker,
		timeoutSeconds,
		retestOf: input.retestOf ?? null,
		...(findingsOf ? { findingsOf } : {}),
		...(input.retestOf ? { retestDefects: checked.retestDefects } : {}),
		...(selection
			? {
					permanent: {
						reference: selection.reference,
						sourceRevision: selection.sourceRevision,
						resultSha256: selection.resultSha256,
					},
				}
			: {}),
	}
	const toolSession = `cm-${randomUUID()}`
	execute(
		store,
		'INSERT INTO runs (run_id, plan_id, plan_revision, plan_sha256, target_id, target_revision, instance_id, application_build, request, started_at, tool_session, deadline_seconds, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		runId,
		plan.planId,
		plan.revision,
		sha256,
		plan.target.targetId,
		checked.target.revision,
		instance.instanceId,
		checked.build,
		canonical(request),
		at,
		toolSession,
		timeoutSeconds,
		operationId
	)
	addPlanBuild(store, plan.planId, checked.build, at, operationId)
	execute(
		store,
		'INSERT INTO run_attempts (run_id, attempt, tests, started_at, actor) VALUES (?, 1, ?, ?, ?)',
		runId,
		canonical(checked.tests),
		at,
		actor
	)
	return {
		reply: completed(runId, {
			runId,
			plan: `${plan.planId}@${plan.revision}`,
			instanceId: instance.instanceId,
			tests: checked.tests,
			leftOut: checked.reply.data.leftOut,
			startedAt: at,
			toolSession,
			deadlineSeconds: timeoutSeconds,
			deadline: new Date(Date.parse(at) + timeoutSeconds * 1000).toISOString(),
			evidenceDirectory: evidenceDirectory(runId),
			...(selection ? { permanent: request.permanent, build: checked.build } : {}),
		}),
		subjects: [`run:${runId}`, `plan:${plan.planId}`],
	}
}

function plannedTarget(store: Store, text: string, permanent: boolean) {
	const reference = revisionReference(requireText(text, 'plan reference'), 'plan reference')
	const { plan } = planRevision(store, reference.id, reference.revision)
	const { targetId, revision } = plan.target
	return permanent
		? targetRevision(store, targetId, revision)
		: executionTarget(store, plan.planId, targetId, revision)
}

type EvidenceFile = { path: string | null; name: string; kind: string; mediaType: string; bytes: Buffer }

function evidenceKinds(store: Store, runId: string, environment?: TestEnvironment) {
	const run = one<RunRow>(store, 'SELECT * FROM runs WHERE run_id = ?', runId)!
	const profile = environment
		? targetRevision(store, environment.targetId, environment.targetRevision).profile
		: targetRevision(store, run.target_id, run.target_revision).profile
	const tools = profile.tools.map((tool) => tool.name)
	return {
		workspace: store.workspace,
		targetId: profile.targetId,
		tools,
		choices: evidenceChoices(store.workspace, tools),
	}
}

function requireEvidenceKind(kind: string, allowed: ReturnType<typeof evidenceKinds>) {
	if (!allowed.choices.some((choice) => choice.value === kind))
		requireWellFormed(
			false,
			`Evidence kind ${kind} is not given by a tool of target ${allowed.targetId} (${givenBy(allowed.workspace, kind)}). Allowed kinds: ${choiceText(allowed.choices)}.`,
			'Give an allowed kind. For an observation, use observation or leave the kind out for inline text.'
		)
	return kind
}

function textEvidence(
	input: { text: string; kind?: string },
	name: string,
	allowed: ReturnType<typeof evidenceKinds>
): EvidenceFile {
	const bytes = Buffer.from(input.text, 'utf8')
	requireWellFormed(bytes.length <= maxEvidenceBytes, 'Evidence text exceeds 32 MiB')
	let json = true
	try {
		JSON.parse(input.text)
	} catch {
		json = false
	}
	return {
		path: null,
		name: `${name}.${json ? 'json' : 'txt'}`,
		kind: requireEvidenceKind(input.kind ?? 'observation', allowed),
		mediaType: json ? 'application/json' : 'text/plain',
		bytes,
	}
}

function readEvidence(
	store: Store,
	runId: string,
	{ file: name, kind }: { file: string; kind?: string },
	allowed: ReturnType<typeof evidenceKinds>
): EvidenceFile {
	requireWellFormed(name && !isAbsolute(name), `Evidence path must be relative to the workspace: ${name}`)
	const directory = evidenceDirectory(runId)
	let root: string
	let real: string
	try {
		root = realpathSync(join(store.workspace, directory))
	} catch {
		throw new Error(`Evidence directory ${directory} does not exist`)
	}
	const path = resolve(store.workspace, name)
	try {
		real = realpathSync(path)
	} catch {
		throw new Refusal(
			'malformed',
			`Evidence file not found: ${name}`,
			`Give inline evidence ({text, kind}), or capture a fresh file in ${directory}. A file is consumed on success.`
		)
	}
	requireWellFormed(real.startsWith(root + sep), `Evidence file must be inside ${directory}: ${name}`)
	const stats = statSync(real)
	requireWellFormed(stats.isFile(), `Evidence must be a file: ${name}`)
	requireWellFormed(stats.size <= maxEvidenceBytes, `Evidence file exceeds 32 MiB: ${name}`)
	const extension = extname(name).toLowerCase()
	return {
		path,
		name: basename(name),
		kind: requireEvidenceKind(
			kind ?? evidenceKindOfFile(store.workspace, allowed.tools, extension) ?? 'observation',
			allowed
		),
		mediaType: mediaTypes[extension] ?? 'application/octet-stream',
		bytes: readFileSync(real),
	}
}

function storeEvidence(
	store: Store,
	runId: string,
	testId: string,
	assertionId: string | null,
	files: EvidenceFile[],
	operationId: string,
	stepId: string | null = null
) {
	return files.map((file) => {
		const sha256 = digest(file.bytes)
		execute(
			store,
			'INSERT OR IGNORE INTO blobs (sha256, size, bytes) VALUES (?, ?, ?)',
			sha256,
			file.bytes.length,
			file.bytes
		)
		const id = ulid()
		execute(
			store,
			'INSERT INTO evidence (id, run_id, test_id, assertion_id, kind, name, media_type, sha256, operation_id, step_id, attempt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
			id,
			runId,
			testId,
			assertionId,
			file.kind,
			file.name,
			file.mediaType,
			sha256,
			operationId,
			stepId,
			currentAttempt(store, runId)
		)
		return id
	})
}

function evidenceFiles(
	store: Store,
	runId: string,
	name: string,
	specs: EvidenceInput[] = [],
	environment?: TestEnvironment
) {
	const allowed = evidenceKinds(store, runId, environment)
	const files = specs.map((spec) =>
		'file' in spec ? readEvidence(store, runId, spec, allowed) : textEvidence(spec, name, allowed)
	)
	const paths = files.flatMap((file) => file.path ?? [])
	requireWellFormed(new Set(paths).size === paths.length, 'An evidence file is listed twice')
	return files
}

function* textAttachments(files: EvidenceFile[]) {
	const decoder = new TextDecoder('utf-8', { fatal: true })
	for (const file of files) {
		if (!file.mediaType.startsWith('text/') && !['application/json', 'application/xml'].includes(file.mediaType))
			continue
		try {
			yield decoder.decode(file.bytes)
		} catch {
			continue
		}
	}
}

function removeFiles(files: EvidenceFile[]) {
	for (const file of files) if (file.path) rmSync(file.path, { force: true })
}

function optionalText(value: string | undefined, name: string) {
	return value === undefined ? null : requireText(value, name)
}

function requireOpen(store: Store, runId: string, testId: string) {
	const closed = runOutcomes(store, runId).get(testId)
	requireCondition(!closed, `Test ${testId} is closed as ${closed?.outcome}. A test outcome is final.`)
}

// A legacy assertion (no expected value) keeps the child's result and the number guard.
function checkedResult(result: CheckInput['result'], assertion: Assertion, observed: string | null) {
	requireWellFormed(result, 'This assertion needs a result.')
	const unseen = (assertion.check.match(/\d+(\.\d+)?/g) ?? []).filter((value) => !observed?.includes(value))
	requireCondition(
		result !== 'passed' || !unseen.length,
		`The observed value does not show ${unseen.join(', ')}, which the check names.`,
		'Record failed when the observed value differs from the check. Record passed only when the observed value shows each value of the check.'
	)
	return result
}

// A structured assertion names the observed item and the expected value. The code compares the observed value with the
// expected value, and the child gives only the observed value. Every problem with the call is refused at once, with one
// corrected command, so the child fixes the call in one retry.
function structuredResult(
	input: CheckInput,
	test: Test,
	assertion: TestAssertion,
	observed: string | null,
	marker: string
) {
	const planned = checkRequest(assertion.body, assertion.request)
	const reasons: string[] = []
	if (input.result === 'not_checked' && observed !== null)
		reasons.push(
			'The call gives an observed value. Omit result to let Checkmate compare it. Use not_checked only when you did not observe a value.'
		)
	if (input.result !== undefined && input.result !== 'not_checked')
		reasons.push(
			`${assertion.id} takes its result from --observed. Give --observed with the value of "${assertion.observe}", and no --result.`
		)
	if (planned && !input.request)
		reasons.push(`Give --request with the request you sent: ${planned.method} ${planned.path}.`)
	else if (planned && !requestMatches(planned, input.request!))
		reasons.push(
			`The request ${input.request} does not match the planned request ${planned.method} ${planned.path}. A request that misses the route is not an observation of the value.`
		)
	const bare = observed === null ? undefined : wrappedValue(observed, assertion.expected)
	if (input.result !== 'not_checked') {
		if (observed === null) reasons.push(`Give --observed with the value of "${assertion.observe}".`)
		else if (repeatsExpectation(observed))
			reasons.push(
				`The observed value "${observed}" repeats the rule of the expected value, not a value that was observed. Give the value you see for "${assertion.observe}" on the page or in the response, not the rule.`
			)
		// A number wrapped in words, such as HTTP 200, is refused: the value is sent bare. Text with no number is compared as given.
		else if (expectsBareValue(assertion.expected) && !isBareValue(observed) && /\d/.test(observed))
			reasons.push(
				bare
					? `The observed value "${observed}" holds ${bare} inside other words. Give only the value.`
					: `The observed value "${observed}" is not a bare value. Give only the value of "${assertion.observe}".`
			)
	}
	if (reasons.length) {
		const command = [
			`checkmate run check ${input.runId} ${test.id} ${assertion.id}`,
			`--observed '${bare ?? observed ?? '<the value you saw>'}'`,
			planned ? `--request '${planned.method} ${planned.path}'` : '',
			'--evidence -',
		]
			.filter(Boolean)
			.join(' ')
		requireWellFormed(false, reasons.join(' '), `Send one corrected call: ${command}`)
	}
	if (input.result === 'not_checked') return 'not_checked'
	return expectationMatches(observed!.trim(), assertion.expected!, marker) ? 'passed' : 'failed'
}

export function checkAssertion(store: Store, actor: string | undefined, input: CheckInput) {
	let files: EvidenceFile[] = []
	const reply = write(store, { actor, command: 'run check', subject: input.runId, input }, (operationId, at) => {
		const run = testedRun(store, input.runId, at)
		if (run.request.permanent) requirePermanentSelection(store, input.runId)
		const test = selectedTest(run, input.testId)
		const assertion = testAssertions(test).find((assertion) => assertion.id === input.assertionId)
		requireWellFormed(
			assertion,
			`Unknown assertion ${test.id}.${input.assertionId}`,
			`Use one of: ${testAssertions(test)
				.map((item) => item.id)
				.join(', ')}.`
		)
		requireOpen(store, input.runId, test.id)
		if (assertion.stepId)
			requireCondition(
				!runStepOutcomes(store, input.runId, test.id).has(assertion.stepId),
				`Step ${test.id}.${assertion.stepId} is already closed.`
			)
		// A check can be corrected while the test is open. The earlier result stays in the record; the last one counts.
		const prior = runAssertions(store, input.runId).get(`${test.id}.${assertion.id}`)
		requireWellFormed(
			!prior || input.reason !== undefined,
			`Assertion ${test.id}.${assertion.id} has a result (${prior?.result}). Record the correction with --reason "<why the earlier result was wrong>". The earlier result stays in the record.`
		)
		const outcomes = runOutcomes(store, input.runId)
		for (const dependency of test.dependsOn.filter((id) => !id.includes(':'))) {
			const outcome = outcomes.get(dependency)?.outcome
			requireCondition(
				outcome === 'passed',
				outcome
					? `Prerequisite ${dependency} is ${outcome}, not passed. Do not check ${test.id}.`
					: `Prerequisite ${dependency} is not closed. Check and close ${dependency} before you check ${test.id}.`,
				outcome
					? `Close ${test.id} as blocked: checkmate run close ${input.runId} ${test.id} --outcome blocked --reason "Prerequisite ${dependency} is ${outcome}"`
					: undefined
			)
		}
		requireWellFormed(
			!input.absent || assertion.expected !== undefined,
			`--absent applies to a structured check. ${test.id}.${assertion.id} has no expected value.`,
			'Record the result with --result and --observed.'
		)
		// The page was read and the value is not on it: the observed value is absent, and the code compares it.
		const observed = input.absent ? absentObservation : (input.observed ?? null)
		const evidenceText = (input.evidence ?? []).map((item) => ('text' in item ? item.text : item.file)).join('\n')
		requireWellFormed(
			observed === null || !looksTruncatedMoney(observed, assertion.expected, evidenceText),
			`The observed value "${observed}" looks like a money amount whose currency sign the shell removed.`,
			"Record --observed in single quotes, for example --observed '$5.00', so the shell passes the value unchanged. Or write the value to a file and pass --observed-file."
		)
		requireWellFormed(
			observed === null || !looksShellExpanded(observed),
			`The observed value "${observed}" looks like a shell path, not the value. The shell expanded it before Checkmate got it.`,
			"Record --observed in single quotes, for example --observed '$0', so the shell passes the value unchanged."
		)
		const { defaultEnvironment, environments, marker: baseMarker } = run.request
		const environment =
			(assertion.stepId ? environments[test.id]?.[assertion.stepId] : undefined) ?? defaultEnvironment
		const index = testEnvironments(defaultEnvironment, environments).findIndex(
			(item) => environmentId(item) === environmentId(environment)
		)
		const marker = testMarker(baseMarker, index, currentAttempt(store, input.runId))
		const reason = input.reason ?? null
		const compared =
			assertion.expected === undefined
				? checkedResult(input.result, assertion, observed)
				: structuredResult(input, test, assertion, observed, marker)
		files = evidenceFiles(store, input.runId, `${test.id}-${assertion.id}`, input.evidence, environment)
		if (compared !== 'not_checked')
			requireWellFormed(
				observed && files.length > 0,
				`${compared === 'inconclusive' ? 'An' : 'A'} ${compared} result needs an observation (--observed) and one or more evidence items (--evidence)`,
				`Add --observed "<what you saw>" and --evidence <file in ${evidenceDirectory(input.runId)}>, or --evidence - with the text on standard input.`
			)
		if (compared === 'inconclusive')
			requireWellFormed(
				reason,
				'An inconclusive result needs a reason (--reason) that says what the evidence cannot show'
			)
		if (compared === 'not_checked')
			requireWellFormed(reason, 'A not_checked result needs a reason (--reason) that says why it was not checked')
		const contradiction =
			observed !== null && assertion.expected !== undefined
				? presenceContradiction(
						input.absent ? null : observed,
						assertion.expected,
						marker,
						textAttachments(files)
					)
				: undefined
		const result = contradiction ? 'inconclusive' : compared
		// The amounts match, but the observed value has no unit the expected value names. The record says so.
		const unit =
			result === 'passed' && observed !== null && assertion.expected !== undefined
				? unitNotObserved(observed, assertion.expected)
				: undefined
		const recorded =
			contradiction ?? reason ?? (unit ? `The unit ${unit} was not observed; the amounts match.` : null)
		// The first result goes to assertion_results, which keeps it. A correction goes to assertion_corrections.
		const table = prior ? 'assertion_corrections' : 'assertion_results'
		execute(
			store,
			`INSERT INTO ${table} (run_id, test_id, assertion_id, attempt, result, observed, reason, recorded_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
			input.runId,
			test.id,
			assertion.id,
			currentAttempt(store, input.runId),
			result,
			observed,
			recorded,
			at,
			operationId
		)
		const evidenceIds = storeEvidence(
			store,
			input.runId,
			test.id,
			assertion.id,
			files,
			operationId,
			assertion.stepId
		)
		return {
			reply: completed(input.runId, {
				runId: input.runId,
				testId: test.id,
				assertionId: assertion.id,
				...(assertion.stepId ? { stepId: assertion.stepId } : {}),
				result,
				...(contradiction ? { reason: contradiction } : {}),
				evidenceIds,
			}),
			subjects: [`run:${input.runId}`],
		}
	})
	removeFiles(files)
	return reply
}

export function closeTest(store: Store, actor: string | undefined, input: CloseInput) {
	let files: EvidenceFile[] = []
	const reply = write(store, { actor, command: 'run close', subject: input.runId, input }, (operationId, at) => {
		const closingInterruptedTest = !input.stepId && (input.outcome === 'blocked' || input.outcome === 'error')
		const run = testedRun(store, input.runId, at, closingInterruptedTest)
		if (run.request.permanent && input.outcome === undefined) requirePermanentSelection(store, input.runId)
		const test = selectedTest(run, input.testId)
		requireOpen(store, input.runId, test.id)
		const results = runAssertions(store, input.runId)
		const step = input.stepId === undefined ? undefined : test.steps?.find(({ id }) => id === input.stepId)
		requireWellFormed(input.stepId === undefined || step, `Unknown step ${test.id}.${input.stepId}`)
		const closedSteps = test.steps?.length
			? runStepOutcomes(store, input.runId, test.id)
			: new Map<string, StepOutcomeRow>()
		requireCondition(!step || !closedSteps.has(step.id), `Step ${test.id}.${input.stepId} is already closed.`)
		const stepError = [...closedSteps.values()].find((row) => row.outcome === 'error')
		const assertions = step ? (step.assertions ?? []) : input.outcome ? testAssertions(test) : test.assertions
		const recorded = assertions.flatMap((assertion) => results.get(`${test.id}.${assertion.id}`) ?? [])
		const failedAssertion =
			!step && testAssertions(test).some(({ id }) => results.get(`${test.id}.${id}`)?.result === 'failed')
		let outcome: ResultTest['outcome']
		let reason: string | null
		if (input.outcome === undefined) {
			if (!step) {
				const open = (test.steps ?? []).filter(({ id }) => !closedSteps.has(id))
				requireCondition(
					stepError || !open.length,
					`Steps without an outcome: ${open.map(({ id }) => id).join(', ')}.`,
					`Close each step with checkmate run close ${input.runId} ${test.id} --step <stepId>.`
				)
			}
			const missing = assertions.filter((assertion) => !results.has(`${test.id}.${assertion.id}`))
			requireCondition(
				(!step && stepError) || !missing.length,
				`Assertions without a result: ${missing.map((assertion) => `${test.id}.${assertion.id}`).join(', ')}`,
				`Record each one with checkmate run check ${input.runId} ${test.id} <assertionId> --result <passed|failed|inconclusive|not_checked>. Or close ${test.id} with --outcome error --reason "<why>".`
			)
			outcome = testOutcome(recorded.map((row) => row.result))
			const steps = [...closedSteps.values()]
			const failedStep = steps.find((row) => row.outcome === 'failed')
			const otherStep =
				stepError ??
				steps.find((row) => row.outcome === 'inconclusive') ??
				steps.find((row) => row.outcome === 'blocked') ??
				steps.find((row) => row.outcome === 'not_run')
			const cause = failedStep ?? otherStep
			if (!step && (failedStep || failedAssertion)) outcome = 'failed'
			else if (!step && outcome !== 'failed' && stepError) outcome = 'error'
			else if (!step && otherStep && outcome === 'passed') outcome = otherStep.outcome
			const unchecked = recorded.filter((row) => row.result === 'not_checked')
			reason =
				!step && cause
					? `Step ${cause.step_id}: ${cause.reason ?? cause.outcome}`
					: outcome === 'error'
						? `Assertions not checked: ${unchecked.map((row) => `${test.id}.${row.assertion_id}`).join(', ')}`
						: null
		} else {
			outcome = input.outcome
			reason = input.reason!
			if (input.cause) refuseEarlyDeadline(store, run.row, at)
			requireCondition(
				outcome === 'error' || !recorded.length,
				`Test ${test.id} has assertion results. Record the remaining assertions, or close it as error.`
			)
			requireCondition(
				outcome !== 'error' || input.evidence?.length || recorded.length,
				'An error close needs the output of the failed tool.',
				`Run the failed tool once. Then close with --outcome error --reason "<cause>" --evidence - and send the tool output on standard input.`
			)
			files = evidenceFiles(
				store,
				input.runId,
				step ? `${test.id}.${step.id}` : test.id,
				input.evidence,
				step && run.request.environments[test.id][step.id]
			)
		}
		if (step) {
			recordStepOutcome(store, operationId, input.runId, test.id, step.id, outcome, reason)
		} else {
			skipOpenSteps(store, operationId, input.runId, test, stepError?.reason ?? reason)
			if (outcome === 'error' && failedAssertion) outcome = 'failed'
			execute(
				store,
				'INSERT INTO outcomes (run_id, test_id, attempt, outcome, reason, recorded_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
				input.runId,
				test.id,
				currentAttempt(store, input.runId),
				outcome,
				reason,
				at,
				operationId
			)
		}
		const evidenceIds = storeEvidence(store, input.runId, test.id, null, files, operationId, step?.id)
		return {
			reply: completed(input.runId, {
				runId: input.runId,
				testId: test.id,
				...(step ? { stepId: step.id } : {}),
				outcome,
				reason,
				evidenceIds,
			}),
			subjects: [`run:${input.runId}`, `plan:${run.plan.planId}`],
		}
	})
	removeFiles(files)
	return reply
}

export function recordFinding(store: Store, actor: string | undefined, input: { runId: string; finding: unknown }) {
	return write(store, { actor, command: 'run finding', subject: input.runId, input }, (operationId, at) => {
		const run = testedRun(store, input.runId, at)
		const finding = validate('finding', input.finding)
		requireCondition(
			!run.request.permanent || finding.type === 'defect',
			'A permanent run records only defects of its selected tests.'
		)
		const findingIds = runFindings(store, input.runId).map((item) => item.id)
		requireCondition(
			!findingIds.includes(finding.id),
			`Finding ${finding.id} exists in run ${input.runId}`,
			`Use a new finding ID, for example ${unusedId('F', findingIds)}.`
		)
		if (finding.type === 'defect')
			requireWellFormed(
				finding.assertionIds.length && finding.evidenceIds.length,
				`Defect ${finding.id} needs one or more failed assertions in assertionIds and their evidence in evidenceIds`,
				'Name the failed assertions and their evidence IDs. For a suspicion beyond the plan, record the finding with "type": "potential_issue" and empty assertionIds.'
			)
		const results = runAssertions(store, input.runId)
		const named = finding.assertionIds.map((reference) => {
			const [testId, assertionId] = reference.split('.')
			const test = selectedTest(run, testId)
			requireWellFormed(
				testAssertions(test).some((assertion) => assertion.id === assertionId),
				`Unknown assertion in finding ${finding.id}: ${reference}`
			)
			if (finding.type === 'defect')
				requireCondition(
					results.get(reference)?.result === 'failed',
					`Defect ${finding.id} names ${reference}, which is ${results.get(reference)?.result ?? 'unchecked'}. A defect names only failed assertions.`,
					'Remove the assertion from assertionIds, or record the finding with "type": "potential_issue".'
				)
			return { test, assertionId }
		})
		const testIds = run.plan.tests
			.filter((test) => named.some((item) => item.test.id === test.id))
			.map((test) => test.id)
		for (const requirementId of finding.requirementIds)
			for (const { test } of named)
				requireWellFormed(
					test.requirementIds.includes(requirementId),
					`Finding ${finding.id} names requirement ${requirementId}, which test ${test.id} does not cover`
				)
		const evidence = new Map(runEvidence(store, input.runId).map((row) => [row.id, row]))
		for (const id of finding.evidenceIds) {
			const row = evidence.get(id)
			requireWellFormed(row, `Unknown evidence in finding ${finding.id}: ${id}`)
			requireWellFormed(
				testIds.includes(row.test_id) &&
					(row.assertion_id === null || finding.assertionIds.includes(`${row.test_id}.${row.assertion_id}`)),
				`Evidence ${id} does not belong to the assertions or tests of finding ${finding.id}`
			)
		}
		execute(
			store,
			'INSERT INTO findings (id, run_id, body, operation_id) VALUES (?, ?, ?, ?)',
			finding.id,
			input.runId,
			canonical({ ...withoutEmptyMetadata(finding), testIds }),
			operationId
		)
		return {
			reply: completed(input.runId, { runId: input.runId, findingId: finding.id, testIds }),
			subjects: [`run:${input.runId}`],
		}
	})
}

export function recordGap(store: Store, actor: string | undefined, input: { runId: string; gap: unknown }) {
	return write(store, { actor, command: 'run gap', subject: input.runId, input }, (operationId, at) => {
		const run = testedRun(store, input.runId, at)
		requireCondition(
			!run.request.permanent,
			'A permanent run does not discover gaps. Close the affected test as blocked with its reason.'
		)
		const gap = validate('gap', input.gap)
		requireWellFormed(
			gap.status === 'open' && gap.decisionId === null,
			`Runtime gap ${gap.id} must be open and have no decision`
		)
		const planId = run.plan.planId
		requireCondition(
			!one(store, 'SELECT 1 FROM plan_gaps WHERE plan_id = ? AND gap_id = ?', planId, gap.id) &&
				!planRunGaps(store, planId).some((item) => item.gap.id === gap.id),
			`Gap ID ${gap.id} is in use. Use a new ID.`
		)
		for (const id of gap.requirementIds)
			requireWellFormed(
				run.plan.requirements.some((requirement) => requirement.id === id),
				`Unknown requirement in gap ${gap.id}: ${id}`
			)
		const plans = latestPlans(store)
		for (const reference of gap.testIds) {
			const { planId, testId } = testReference(reference)
			const plan = planId === null ? run.plan : plans.get(planId)
			requireWellFormed(
				plan?.tests.some((test) => test.id === testId),
				`Unknown test in gap ${gap.id}: ${reference}`
			)
		}
		execute(
			store,
			'INSERT INTO run_gaps (id, run_id, body, operation_id) VALUES (?, ?, ?, ?)',
			gap.id,
			input.runId,
			canonical(gap),
			operationId
		)
		return {
			reply: completed(input.runId, { runId: input.runId, gapId: gap.id }),
			subjects: [`run:${input.runId}`],
		}
	})
}

export function finishRun(store: Store, actor: string | undefined, input: FinishInput) {
	const reply = finish(store, actor, input)
	removeTemporaryDirectory(store, input.runId, 'run')
	return reply
}

function finish(store: Store, actor: string | undefined, input: FinishInput) {
	return write(store, { actor, command: 'run finish', subject: input.runId, input }, (operationId, at) => {
		requireNoExecuteWork(store, input.runId, at)
		return recordFinish(store, operationId, at, input)
	})
}

// Finishes a run inside the transaction of the caller. The finish of a qa.execute work calls it.
export function recordFinish(store: Store, operationId: string, at: string, input: FinishInput) {
	const run = startedRun(store, input.runId, at)
	const completion = requireChoice(input.completion, completions, 'completion (--completion)')
	const reason =
		completion === 'interrupted'
			? requireText(input.reason, 'reason (--reason) for completion interrupted')
			: optionalText(input.reason, 'reason (--reason)')
	let cause: string | null = null
	if (completion === 'interrupted') {
		cause = requireChoice(
			requireText(input.cause, 'cause (--cause) for completion interrupted'),
			interruptCauses,
			'cause (--cause)'
		)
		if (cause === 'deadline') refuseEarlyDeadline(store, run.row, at)
	} else requireWellFormed(input.cause === undefined, '--cause applies only with --completion interrupted')
	const cleanup = {
		status: requireChoice(input.cleanup, cleanupStatuses, 'cleanup (--cleanup)'),
		reason: requireText(input.cleanupReason, 'cleanup reason (--cleanup-reason)'),
	}
	const selected = run.request.selectedTestIds
	const attempt = currentAttempt(store, input.runId)
	const unclosed = selected.filter((id) => !runOutcomes(store, input.runId).has(id))
	requireCondition(
		completion !== 'operational_error' || !unclosed.length,
		`Selected tests are not closed: ${unclosed.join(', ')}. Finish with operational_error only after every test is closed.`,
		'Run each open test. Close it with its result, or with --outcome error --reason "<cause>" --evidence - and the output of the failed tool. For a deadline or a stopped host, finish as interrupted with --cause.'
	)
	if (completion === 'completed')
		requireCondition(
			!unclosed.length,
			`Selected tests are not closed: ${unclosed.join(', ')}. Close them, or finish as interrupted.`,
			`Close each test with checkmate run close ${input.runId} <testId>. Or finish with --completion interrupted --cause <deadline|host_stopped|tool_unavailable> --reason "<why>".`
		)
	for (const testId of unclosed) {
		skipOpenSteps(store, operationId, input.runId, selectedTest(run, testId), stoppedReason)
		execute(
			store,
			'INSERT INTO outcomes (run_id, test_id, attempt, outcome, reason, recorded_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
			input.runId,
			testId,
			attempt,
			'error',
			stoppedReason,
			at,
			operationId
		)
	}
	const outcomes = runOutcomes(store, input.runId)
	if (
		run.request.permanent &&
		completion === 'completed' &&
		[...outcomes.values()].some((item) => item.outcome === 'passed')
	)
		requirePermanentSelection(store, input.runId)
	const results = runAssertions(store, input.runId)
	const findings = currentRunFindings(store, input.runId)
	const newGaps = runGaps(store, input.runId)
	for (const row of results.values())
		if (row.result === 'failed')
			requireCondition(
				findings.some(
					(finding) =>
						finding.type === 'defect' && finding.assertionIds.includes(`${row.test_id}.${row.assertion_id}`)
				),
				`Failed assertion ${row.test_id}.${row.assertion_id} needs a defect finding. Record it with run finding.`,
				defectHint(store, run, row, findings)
			)
	if (completion === 'completed') {
		requireCondition(
			cleanup.status !== 'failed',
			'Cleanup failed, so the run cannot be completed',
			'Finish with --completion operational_error.'
		)
		for (const verdict of retestVerdicts(run, outcomes, runAssertions(store, input.runId)))
			for (const testId of verdict.testIds.filter((id) => selected.includes(id)))
				requireCondition(
					outcomes.get(testId)!.outcome !== 'not_run',
					`Retest ${input.runId} did not run ${testId} of defect ${verdict.findingId} of ${verdict.runId}. Run ${testId}, or finish as interrupted with a cause and a reason.`
				)
		for (const test of run.plan.tests.filter((test) => selected.includes(test.id))) {
			const outcome = outcomes.get(test.id)!.outcome
			if (outcome !== 'not_run' && outcome !== 'blocked') continue
			const cause =
				test.dependsOn.some((id) =>
					id.includes(':')
						? dependencyBlock(store, id, run.row.application_build) !== null
						: outcomes.get(id)?.outcome !== 'passed'
				) ||
				newGaps.some((gap) => gap.severity === 'blocking') ||
				(Boolean(run.request.permanent) && outcome === 'blocked' && Boolean(outcomes.get(test.id)?.reason))
			requireCondition(
				cause,
				`Selected test ${test.id} is ${outcome} without a cause. A completed run needs a prerequisite that did not pass, or a new blocking gap.`,
				`Record the blocking gap with checkmate run gap ${input.runId}. Send the gap JSON on standard input in a quoted heredoc. Or finish with --completion interrupted --cause <deadline|host_stopped|tool_unavailable> --reason "<why>".`
			)
		}
	}
	const evidence = runEvidence(store, input.runId)
	const tests: ResultTest[] = run.plan.tests.map((test) => {
		const closed = outcomes.get(test.id)
		const stepOutcomes = test.steps?.length && closed ? runStepOutcomes(store, input.runId, test.id) : null
		if (!closed) return { testId: test.id, outcome: 'not_run', reason: 'Test was not selected.', assertions: [] }
		return {
			testId: test.id,
			outcome: closed.outcome,
			reason: closed.reason,
			...(closed.cause ? { cause: closed.cause as 'deadline' } : {}),
			...(test.steps?.length
				? {
						steps: test.steps.map((step) => {
							const stored = stepOutcomes!.get(step.id)!
							return {
								stepId: step.id,
								outcome: stored.outcome,
								reason: stored.reason,
								environment: environmentReference(run.request.environments[test.id][step.id]),
							}
						}),
					}
				: {}),
			assertions: testAssertions(test).flatMap((assertion) => {
				const row = results.get(`${test.id}.${assertion.id}`)
				const unchecked = uncheckedReason(
					closed,
					assertion.stepId ? stepOutcomes?.get(assertion.stepId) : undefined,
					stepOutcomes
				)
				if (!row && !unchecked) return []
				return {
					assertionId: assertion.id,
					...(assertion.stepId ? { stepId: assertion.stepId } : {}),
					check: assertion.check,
					checkKind: assertion.checkKind,
					result: row?.result ?? 'not_checked',
					observed: row?.observed ?? null,
					reason: row?.reason ?? unchecked,
					evidenceIds: evidence
						.filter((item) => item.test_id === test.id && item.assertion_id === assertion.id)
						.map((item) => item.id),
				}
			}),
		}
	})
	const unchecked = tests
		.filter((test) => selected.includes(test.testId))
		.flatMap((test) => {
			const steps = (test.steps ?? []).filter(
				({ outcome }) => outcome === 'error' || outcome === 'not_run' || outcome === 'blocked'
			)
			const testError = outcomes.get(test.testId)?.tool_error
			const message = `${test.testId}: ${test.reason ?? test.outcome}`
			if (testError)
				return [
					message,
					...steps.map((step) => `${test.testId}.${step.stepId}: ${step.reason ?? step.outcome}`),
				]
			if (steps.length)
				return steps.map((step) => `${test.testId}.${step.stepId}: ${step.reason ?? step.outcome}`)
			return ['error', 'not_run', 'blocked'].includes(test.outcome) ? [message] : []
		})
	const errors = tests.some(
		(test) =>
			test.outcome === 'error' ||
			outcomes.get(test.testId)?.tool_error ||
			test.steps?.some((step) => step.outcome === 'error')
	)
	const resultCompletion = completion === 'completed' && errors ? 'completed_with_errors' : completion
	const coverage = resultCoverage(run.plan, tests, newGaps)
	const result: Result = validate('result', {
		contractVersion: 'toolkit-2',
		runId: input.runId,
		plan: { planId: run.plan.planId, revision: run.plan.revision, sha256: run.row.plan_sha256 },
		target: {
			targetId: run.row.target_id,
			revision: run.row.target_revision,
			sha256: run.request.defaultEnvironment.targetSha256,
		},
		instanceId: run.row.instance_id,
		applicationBuild: run.row.application_build,
		selectedTestIds: selected,
		retestOf: run.request.retestOf,
		startedAt: run.row.started_at,
		finishedAt: at,
		attempts: attempt,
		completion: resultCompletion,
		completionCause: cause,
		completionReason: reason ?? (errors ? unchecked.join('\n') || null : null),
		tests,
		findings,
		newGaps,
		evidence: evidence.map((row) => evidenceSummary(row, run.request)),
		cleanup,
		coverage,
	})
	const body = canonical(result)
	const sha256 = digest(body)
	execute(
		store,
		'INSERT INTO results (run_id, completion, coverage, finished_at, sha256, body, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
		input.runId,
		resultCompletion,
		coverage.status,
		at,
		sha256,
		body,
		operationId
	)
	return {
		reply: {
			status: completion,
			subject: input.runId,
			reasons: unchecked,
			data: {
				runId: input.runId,
				completion: resultCompletion,
				unchecked,
				coverage: coverage.status,
				sha256,
				counts: outcomeCounts(tests.filter((test) => selected.includes(test.testId))),
			},
		},
		subjects: [`run:${input.runId}`, `plan:${run.plan.planId}`, 'inbox'],
	}
}

export function uncheckedReason(
	test: OutcomeRow | undefined,
	step: StepOutcomeRow | undefined,
	steps?: ReadonlyMap<string, StepOutcomeRow> | null
) {
	if (step && ['error', 'not_run', 'blocked'].includes(step.outcome))
		return step.reason ?? 'The step was not checked.'
	if (test?.outcome === 'error' || test?.tool_error) return test.reason ?? 'The test was not checked.'
	return test && !step && steps
		? ([...steps.values()].find((item) => item.outcome === 'error')?.reason ?? null)
		: null
}

function defectHint(store: Store, run: RunState, row: AssertionRow, findings: Result['findings']) {
	const reference = `${row.test_id}.${row.assertion_id}`
	const test = run.plan.tests.find((item) => item.id === row.test_id)!
	const evidenceIds = runEvidence(store, run.row.run_id)
		.filter((item) => item.test_id === row.test_id && item.assertion_id === row.assertion_id)
		.map((item) => item.id)
	const finding = {
		id: unusedId(
			'F',
			findings.map((item) => item.id)
		),
		type: 'defect',
		severity: '<low|medium|high|critical>',
		assertionIds: [reference],
		requirementIds: test.requirementIds,
		title: '<short title>',
		expected: '<expected result>',
		observed: row.observed ?? '<observed result>',
		reproduction: ['<step>'],
		evidenceIds,
	}
	return `Record the defect with checkmate run finding ${run.row.run_id}. Send this JSON on standard input in a quoted heredoc, with your values: ${JSON.stringify(finding)}. Then run run finish again. Record only a defect supported by evidence. If an invalid observation was recorded, report the recording error to the operator. Do not invent a defect.`
}

export type RetestVerdict = 'fixed' | 'not_fixed' | 'not_retested'

// A defect is judged by the assertions it was recorded against, so a failing sibling assertion on the same test does not count.
export function retestVerdicts(
	run: RunState,
	outcomes: Map<string, OutcomeRow>,
	assertions: Map<string, AssertionRow>
) {
	return (run.request.retestDefects ?? []).map((defect) => {
		const verdict = defect.assertionIds?.length
			? assertionVerdict(defect.assertionIds.map((id) => assertions.get(id)?.result))
			: testVerdict(defect.testIds.map((id) => outcomes.get(id)?.outcome))
		return { ...defect, runId: defect.runId ?? run.request.retestOf!, verdict }
	})
}

function assertionVerdict(results: Array<AssertionRow['result'] | undefined>): RetestVerdict {
	if (results.includes('failed')) return 'not_fixed'
	return results.every((result) => result === 'passed') ? 'fixed' : 'not_retested'
}

// A defect recorded before assertions were named has only its tests to judge by.
function testVerdict(outcomes: Array<string | undefined>): RetestVerdict {
	if (outcomes.includes('failed')) return 'not_fixed'
	return outcomes.every((outcome) => outcome === 'passed') ? 'fixed' : 'not_retested'
}

export function outcomeCounts(tests: ResultTest[]) {
	const counts: Record<string, number> = {}
	for (const test of tests) counts[test.outcome] = (counts[test.outcome] ?? 0) + 1
	return counts
}

function replayChain(run: RunState, open: Test[], stalled: string[], outcomes: ReadonlyMap<string, OutcomeRow>) {
	const selected = run.plan.tests.filter((test) => run.request.selectedTestIds.includes(test.id))
	const byId = new Map(selected.map((test) => [test.id, test]))
	const blocked = selected.filter(({ id }) => outcomes.get(id)?.outcome === 'blocked')
	const replay = new Set<string>()
	const pending = open.map(({ id }) => id)
	while (pending.length) {
		const id = pending.pop()!
		const test = byId.get(id)
		if (!test || replay.has(id) || stalled.includes(id)) continue
		replay.add(id)
		pending.push(...test.dependsOn)
		if (outcomes.get(id)?.outcome !== 'passed')
			for (const test of blocked) if (test.dependsOn.includes(id)) pending.push(test.id)
	}
	return selected.filter(({ id }) => replay.has(id))
}

export function resumeRun(store: Store, actor: string | undefined, input: ResumeInput) {
	return write(store, { actor, command: 'run resume', subject: input.runId, input }, (operationId, at, actor) => {
		requireNoExecuteWork(store, input.runId, at)
		const run = startedRun(store, input.runId, at)
		const stalled = input.error ?? []
		requireWellFormed(stalled.length > 0 || input.reason === undefined, '--reason applies only with --error')
		const reason = stalled.length ? requireText(input.reason, 'reason (--reason) for --error') : null
		for (const environment of testEnvironments(run.request.defaultEnvironment, run.request.environments)) {
			const instance = findInstance(store, environment.targetId, environment.instanceId)
			const where = `${instance.targetId}/${instance.instanceId}`
			requireCondition(
				!instance.retired,
				`Instance ${where} is retired. Run ${input.runId} cannot resume on it.`,
				`Finish ${input.runId} to keep its recorded results. Start a new run on an active instance.`
			)
			requireCondition(
				!instance.build || instance.build === environment.build,
				`Instance ${where} serves build ${instance.build}, not ${environment.build}.`
			)
		}
		const target = targetRevision(store, run.row.target_id, run.row.target_revision)
		requireCondition(
			target.profile.readyForLiveExecution,
			`Target prerequisites are not ready: ${run.row.target_id}@${target.revision}`,
			readinessHint(store, run.row.target_id)
		)
		const checked = gate(
			store,
			{
				reference: `${run.plan.planId}@${run.plan.revision}`,
				tests: run.request.selectedTestIds,
				build: run.row.application_build,
				instance: run.row.instance_id,
				partial: run.request.partialExecution,
				retestOf: run.request.retestOf,
				...(run.request.permanent ? { permanent: run.request.permanent.reference } : {}),
			},
			{ target, planning: run.request.planning, environments: run.request.environments }
		)
		const outcomes = runOutcomes(store, input.runId)
		const openTests = run.plan.tests.filter(
			(test) => run.request.selectedTestIds.includes(test.id) && !outcomes.has(test.id)
		)
		const replay = replayChain(run, openTests, stalled, outcomes)
		const runGapReasons = checked.partial === 'ready_only' ? openRunGapReasons(store, run.plan.planId, replay) : []
		if (checked.reply.status !== 'completed' || runGapReasons.length)
			return {
				reply: {
					status: 'rejected',
					subject: input.runId,
					reasons: [refusalReasons.prohibited, ...checked.reply.reasons, ...runGapReasons],
					refusal: 'prohibited',
					hint: runGapReasons.length
						? `Close each affected test with checkmate run close ${input.runId} <testId> --outcome <blocked|error> --reason "<why>" before you resume. Use error if it has an assertion result.`
						: `Run checkmate status ${run.plan.planId} to see the next step.`,
					data: {},
				},
				subjects: [],
			}
		let attempt = currentAttempt(store, input.runId)
		// An unclaimed request says nothing about manual actions on the application.
		const unsafe = replay
			.filter((test) => test.operations.some(changesData))
			.flatMap((test) => {
				const needed = testEnvironments(run.request.defaultEnvironment, run.request.environments, test.id)
				return needed.flatMap((environment) => {
					const { profile } = targetRevision(store, environment.targetId, environment.targetRevision)
					return profile.reset?.owner === 'environment'
						? [{ testId: test.id, where: `${environment.targetId}/${environment.instanceId}` }]
						: []
				})
			})
		const changing = [...new Set(unsafe.map(({ testId }) => testId))]
		if (changing.length) {
			const roots = openTests
				.filter((test) => replayChain(run, [test], stalled, outcomes).some(({ id }) => changing.includes(id)))
				.map(({ id }) => id)
			return {
				reply: {
					status: 'needs_decision',
					subject: input.runId,
					reasons: [
						`Actions may have occurred in ${changing.join(', ')}, and Checkmate cannot reset the data of ${[...new Set(unsafe.map(({ where }) => where))].join(', ')} (data kind environment).`,
					],
					hint: `To skip the affected open tests, close them as error with a reason: checkmate run resume ${input.runId} --error ${roots.join(',')} --reason "<why>". Or restore the data outside Checkmate, then run checkmate run resume ${input.runId} again.`,
					data: {},
				},
				subjects: [],
			}
		}
		for (const testId of stalled) {
			const test = selectedTest(run, testId)
			requireOpen(store, input.runId, testId)
			skipOpenSteps(store, operationId, input.runId, test, reason)
			execute(
				store,
				'INSERT INTO outcomes (run_id, test_id, attempt, outcome, reason, recorded_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
				input.runId,
				testId,
				attempt,
				'error',
				reason,
				at,
				operationId
			)
		}
		if (replay.length) {
			attempt += 1
			execute(
				store,
				'INSERT INTO run_attempts (run_id, attempt, tests, started_at, actor) VALUES (?, ?, ?, ?, ?)',
				input.runId,
				attempt,
				canonical(replay.map(({ id }) => id)),
				at,
				actor
			)
		}
		const results = runAssertions(store, input.runId)
		const tests = replay.map((test) => ({
			testId: test.id,
			recorded: testAssertions(test).filter((assertion) => results.has(`${test.id}.${assertion.id}`)).length,
			assertions: testAssertions(test).filter((assertion) => !results.has(`${test.id}.${assertion.id}`)),
		}))
		return {
			reply: completed(input.runId, {
				runId: input.runId,
				attempt,
				toolSession: run.row.tool_session,
				deadlineSeconds: run.row.deadline_seconds,
				deadline: runClock(store, run.row, at).deadline,
				evidenceDirectory: evidenceDirectory(input.runId),
				closed: stalled,
				tests,
			}),
			subjects: stalled.length ? [`run:${input.runId}`, `plan:${run.plan.planId}`] : [`run:${input.runId}`],
		}
	})
}

export function acceptResult(store: Store, actor: string | undefined, input: ResultVerdict) {
	return decideResult(store, actor, input, 'approved')
}

export function rejectResult(store: Store, actor: string | undefined, input: ResultVerdict) {
	return decideResult(store, actor, input, 'rejected')
}

function decideResult(store: Store, actor: string | undefined, input: ResultVerdict, verdict: 'approved' | 'rejected') {
	const command = verdict === 'approved' ? 'result accept' : 'result reject'
	return write(store, { actor, command, subject: input.runId, input }, (operationId, at, actor) => {
		const run = runState(store, input.runId)
		const result = runResult(store, input.runId)
		requireCondition(result, `Run ${input.runId} is not finished. Finish it before you decide on its result.`)
		expectDigest(result.sha256, input.expectSha256, input.runId)
		expectDecision(store, 'result', input.runId, input.expectDecision)
		decideWait(store, operationId, at, actor, command, acceptWait(input.runId))
		return {
			reply: recordApproval(store, actor, operationId, {
				kind: 'result',
				subject: input.runId,
				sha256: result.sha256,
				verdict,
				rationale: input.rationale,
			}),
			subjects: [`run:${input.runId}`, `plan:${run.plan.planId}`, 'inbox'],
		}
	})
}

export function runResult(store: Store, runId: string) {
	const row = one<{ sha256: string; body: string }>(store, 'SELECT sha256, body FROM results WHERE run_id = ?', runId)
	return row ? { sha256: row.sha256, result: JSON.parse(row.body) as Result } : null
}

export function resultAcceptance(store: Store, run: RunRow, sha256: string) {
	const policy = approvalPolicy(targetRevision(store, run.target_id, run.target_revision).profile).result
	return approvalState(store, 'result', run.run_id, sha256, policy)
}
