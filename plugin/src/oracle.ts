import type { Store } from './store.ts'
import type { KeptWork, Wait } from './work.ts'
import { all, canonical, digest, execute, onWrite } from './store.ts'
import type { Gap } from './types.ts'
import { planRevision, planRunGaps } from './plans.ts'
import { requireWellFormed } from './contracts.ts'
import type { WaitCategory, WaitProblem } from './views.ts'
import { oracleWaits } from './views.ts'
import { endWait, heldKeys, insertWork, keptWork, settlePending, waitOf, withdrawWork } from './work.ts'

type Field = 'text' | 'revision'
type OracleWait = { type: string; subject: string; key: string; input: Record<string, unknown> }

export function answerWait(planId: string, gapId: string, gap?: Gap): Wait {
	return gap ? waitOf('oracle.answer', planId, gapId, digest(canonical(gap))) : waitOf('oracle.answer', planId, gapId)
}

export function currentAnswerWait(store: Store, planId: string, gapId: string) {
	if (gapId.includes('/')) return answerWait(planId, gapId)
	const { plan } = planRevision(store, planId)
	const gap =
		plan.gaps.find(({ id }) => id === gapId) ??
		planRunGaps(store, planId).find((item) => item.gap.id === gapId && !item.adopted)?.gap
	return answerWait(planId, gapId, gap)
}

export function approveWait(planId: string, revision: number, sha256: string): Wait {
	return waitOf('oracle.approve', planId, revision, sha256)
}

export function acceptWait(runId: string): Wait {
	return waitOf('oracle.accept', runId)
}

export function triageWait(planId: string, claimId: string): Wait {
	return waitOf('oracle.triage', planId, claimId)
}

export function permitWait(askerId: string, requestId: string): Wait {
	return waitOf('oracle.permit', askerId, requestId)
}

export const decisionCommands: Record<string, string[]> = {
	'oracle.answer': ['gap answer'],
	'oracle.approve': ['plan approve', 'plan reject'],
	'oracle.accept': ['result accept', 'result reject'],
	'oracle.triage': ['claim accept', 'claim reject'],
	'oracle.permit': ['explore permit', 'request permit'],
}
const waitTypes = ['oracle.answer', 'oracle.approve', 'oracle.accept', 'oracle.triage']

function isField(value: unknown, field: Field) {
	if (field === 'revision') return Number.isInteger(value) && (value as number) >= 1
	return typeof value === 'string' && value !== ''
}

function checkedInput(type: string, value: unknown, fields: Record<string, Field>) {
	const names = Object.keys(fields)
	const record = (value ?? {}) as Record<string, unknown>
	requireWellFormed(
		typeof value === 'object' &&
			value !== null &&
			!Array.isArray(value) &&
			Object.keys(record).length === names.length &&
			names.every((name) => Object.hasOwn(record, name) && isField(record[name], fields[name])),
		`The input of ${type} needs exactly these fields: ${names.join(', ')}.`
	)
	return Object.fromEntries(names.map((name) => [name, record[name]]))
}

export function oracleAnswerInput(value: unknown) {
	return checkedInput('oracle.answer', value, { planId: 'text', gapId: 'text' })
}

export function oracleApproveInput(value: unknown) {
	return checkedInput('oracle.approve', value, { planId: 'text', revision: 'revision', sha256: 'text' })
}

export function oracleAcceptInput(value: unknown) {
	return checkedInput('oracle.accept', value, { runId: 'text', planId: 'text', sha256: 'text' })
}

export function oracleTriageInput(value: unknown) {
	return checkedInput('oracle.triage', value, { planId: 'text', claimId: 'text' })
}

export function oraclePermitInput(value: unknown) {
	return checkedInput('oracle.permit', value, { askerId: 'text', requestId: 'text', who: 'text', tool: 'text' })
}

export function oracleCheck(_store: Store, work: { type: string }) {
	return [
		`Oracle work is finished by its decision command: ${decisionCommands[work.type].join(', ')}. Run it under this claim.`,
	]
}

const categoryOf: Record<string, WaitCategory> = {
	'oracle.answer': 'gaps',
	'oracle.approve': 'plans',
	'oracle.accept': 'results',
	'oracle.triage': 'claims',
}

function currentWaits(store: Store, scope?: Scope) {
	const waits = oracleWaits(store, scope)
	const found: OracleWait[] = [
		...waits.gaps.map((gap) => ({
			type: 'oracle.answer',
			subject: gap.planId,
			key: gap.key,
			input: { planId: gap.planId, gapId: gap.gapId },
		})),
		...waits.plans.map((plan) => ({
			type: 'oracle.approve',
			subject: plan.planId,
			key: plan.key,
			input: { planId: plan.planId, revision: plan.revision, sha256: plan.sha256 },
		})),
		...waits.results.map((result) => ({
			type: 'oracle.accept',
			subject: result.runId,
			key: result.key,
			input: { runId: result.runId, planId: result.planId, sha256: result.sha256 },
		})),
		...waits.claims.map((claim) => ({
			type: 'oracle.triage',
			subject: claim.planId,
			key: claim.key,
			input: { planId: claim.planId, claimId: claim.claimId },
		})),
	]
	return { waits: new Map(found.map((wait) => [wait.key, wait])), problems: waits.problems }
}

// The plans and wait categories that a write changed. Temporary triggers of the connection record them in
// temp.oracle_scope while the write runs. A row with no plan asks for every wait.
type Scope = Map<string, Set<WaitCategory>>
type Source = { plan: string; categories: WaitCategory[]; when?: string }

const all4: WaitCategory[] = ['gaps', 'plans', 'results', 'claims']
const runPlan = (row: string) => `(SELECT plan_id FROM runs WHERE run_id = ${row}.run_id)`
const explorationPlan = (row: string) =>
	`(SELECT plan_id FROM explorations WHERE exploration_id = ${row}.exploration_id)`
// A step of a run counts for a wait only after the run has its result: a wait reads the result.
const resultStep = (row: string): Source[] => [
	{
		plan: runPlan(row),
		categories: ['gaps', 'results'],
		when: `EXISTS (SELECT 1 FROM results WHERE run_id = ${row}.run_id)`,
	},
]

// For each table: the plans and categories that a changed row can change. An empty list: no wait reads the
// table. A table that is not here changes every wait.
const sources: Record<string, (row: string) => Source[]> = {
	plan_requests: (row) => [{ plan: `${row}.plan_id`, categories: all4 }],
	plan_revisions: (row) => [{ plan: `${row}.plan_id`, categories: all4 }],
	decisions: (row) => [{ plan: `${row}.plan_id`, categories: ['gaps'] }],
	approvals: (row) => [
		{
			plan: `substr(${row}.subject_id, 1, instr(${row}.subject_id, '@') - 1)`,
			categories: ['plans'],
			when: `${row}.subject_kind = 'plan'`,
		},
		{
			plan: `(SELECT plan_id FROM runs WHERE run_id = ${row}.subject_id)`,
			categories: ['results'],
			when: `${row}.subject_kind = 'result'`,
		},
		{
			plan: `substr(${row}.subject_id, 1, instr(${row}.subject_id, ':') - 1)`,
			categories: ['claims'],
			when: `${row}.subject_kind = 'claim'`,
		},
	],
	runs: (row) => [{ plan: `${row}.plan_id`, categories: ['gaps', 'results'] }],
	results: (row) => [{ plan: runPlan(row), categories: ['gaps', 'results'] }],
	run_gaps: (row) => [{ plan: runPlan(row), categories: ['gaps'] }],
	assertion_results: resultStep,
	outcomes: resultStep,
	evidence: resultStep,
	findings: resultStep,
	assertion_corrections: resultStep,
	explorations: (row) => [{ plan: `${row}.plan_id`, categories: ['gaps', 'claims'] }],
	journal_entries: (row) => [{ plan: explorationPlan(row), categories: ['gaps', 'claims'] }],
	plan_builds: (row) => [{ plan: `${row}.plan_id`, categories: ['gaps', 'claims'] }],
	// A claim reads its Factory fix work, and a question or a claim reads the end steps of an exploration.
	work: (row) => [{ plan: `${row}.subject`, categories: ['claims'], when: `${row}.type = 'factory.fix'` }],
	work_events: (row) => [
		{
			plan: `(SELECT subject FROM work WHERE work_id = ${row}.work_id)`,
			categories: ['claims'],
			when: `(SELECT type FROM work WHERE work_id = ${row}.work_id) = 'factory.fix' AND ${row}.step != 'progress'`,
		},
		{
			plan: `(SELECT subject FROM work WHERE work_id = ${row}.work_id)`,
			categories: ['gaps', 'claims'],
			when: `(SELECT type FROM work WHERE work_id = ${row}.work_id) IN ('qa.explore', 'qa.follow') AND ${row}.step IN ('done', 'follow', 'followed')`,
		},
		// An oracle work that ends (cancel, fail, expire) can leave its wait with no work. A body that is not
		// JSON gives no plan, so every wait.
		...waitTypes.map((type) => ({
			plan: `(SELECT CASE WHEN json_valid(body) THEN body ->> '$.input.planId' END FROM work WHERE work_id = ${row}.work_id)`,
			categories: [categoryOf[type]],
			when: `(SELECT type FROM work WHERE work_id = ${row}.work_id) = '${type}' AND ${row}.step != 'progress'`,
		})),
	],
	operations: () => [],
	blobs: () => [],
	run_attempts: () => [],
	plan_promotions: () => [],
	plan_rules: () => [],
	plan_modes: () => [],
	requests: () => [],
	work_event_costs: () => [],
	resources: () => [],
	resource_retirements: () => [],
	leases: () => [],
	lease_events: () => [],
}

function watchChanges(store: Store) {
	store.db.exec('CREATE TEMP TABLE IF NOT EXISTS oracle_scope (plan_id TEXT, category TEXT)')
	const tables = all<{ name: string }>(
		store,
		"SELECT name FROM main.sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
	)
	for (const { name } of tables)
		for (const [event, row] of [
			['INSERT', 'NEW'],
			['UPDATE', 'NEW'],
			['DELETE', 'OLD'],
		]) {
			const found = sources[name]?.(row) ?? [{ plan: 'NULL', categories: [] }]
			found.forEach((source, index) =>
				store.db.exec(
					`CREATE TEMP TRIGGER IF NOT EXISTS oracle_scope_${name}_${event}_${index} AFTER ${event} ON main.${name}
					${source.when ? `WHEN ${source.when}` : ''}
					BEGIN INSERT INTO oracle_scope SELECT ${source.plan}, value FROM json_each('${JSON.stringify(source.categories.length ? source.categories : [null])}'); END`
				)
			)
		}
}

// The scope of this write, or undefined for every wait. A plan with an open Factory fix is in it each time:
// the claim of such a fix reads the state of the work, and its claim time ends with the clock.
function changedScope(store: Store): Scope | undefined {
	const rows = all<{ plan_id: string | null; category: WaitCategory }>(
		store,
		`SELECT plan_id, category FROM oracle_scope
		UNION SELECT subject, 'claims' FROM work w WHERE type = 'factory.fix' AND NOT EXISTS (SELECT 1 FROM work_events e
			WHERE e.work_id = w.work_id AND e.step IN ('result', 'failed', 'expired', 'cancelled'))`
	)
	execute(store, 'DELETE FROM oracle_scope')
	if (rows.some((row) => row.plan_id === null || row.category === null)) return undefined
	const scope: Scope = new Map()
	for (const row of rows) scope.set(row.plan_id!, (scope.get(row.plan_id!) ?? new Set()).add(row.category))
	return scope
}

function inScope(scope: Scope | undefined, work: KeptWork) {
	if (!scope) return true
	const planId = (work.input as { planId?: unknown } | null)?.planId
	return typeof planId === 'string' && Boolean(scope.get(planId)?.has(categoryOf[work.type]))
}

function isolated(store: Store, change: () => void) {
	store.db.exec('SAVEPOINT oracle_work')
	try {
		change()
		store.db.exec('RELEASE oracle_work')
	} catch {
		store.db.exec('ROLLBACK TO oracle_work')
		store.db.exec('RELEASE oracle_work')
	}
}

function underivable(problems: WaitProblem[], work: KeptWork) {
	const planId = (work.input as { planId: string }).planId
	return problems.some((problem) => problem.planId === null || problem.planId === planId)
}

// The route change ends an old claim or releases the key of a terminal work.
// Reconciliation requests new work in the same write if the wait is still open.
export function reopenOracleWaits(store: Store, changed: string[], operationId: string, at: string, actor: string) {
	const types = waitTypes.filter((type) => changed.includes(type))
	if (!types.length) return
	settlePending(store, operationId, at, 'oracle')
	for (const work of keptWork(store, types, new Date(at))) {
		if (work.state === 'claimed')
			withdrawWork(store, work.workId, operationId, at, actor, 'The Oracle route changed.')
		else if (work.state === 'failed' || work.state === 'expired' || work.state === 'cancelled')
			endWait(store, work.workId, operationId, at)
	}
}

export function syncOracleWork(store: Store, _operation: unknown, operationId: string, at: string, actor: string) {
	const now = new Date(at)
	isolated(store, () => settlePending(store, operationId, at, 'oracle'))
	const scope = changedScope(store)
	if (scope?.size === 0) return
	const { waits, problems } = currentWaits(store, scope)
	const kept = keptWork(store, waitTypes, now, scope && [...scope.keys()]).filter((work) => inScope(scope, work))
	const held = heldKeys(store, waitTypes, [...waits.keys()])
	for (const wait of waits.values())
		if (!held.has(wait.key))
			isolated(store, () =>
				insertWork(store, operationId, at, actor, {
					type: wait.type,
					subject: wait.subject,
					input: wait.input,
					dedupeKey: wait.key,
					attempts: 10,
				})
			)
	for (const work of kept) {
		if (work.state === 'unreadable' || waits.has(work.dedupeKey) || underivable(problems, work)) continue
		const ended = work.state === 'failed' || work.state === 'expired' || work.state === 'cancelled'
		isolated(store, () =>
			ended
				? endWait(store, work.workId, operationId, at)
				: withdrawWork(
						store,
						work.workId,
						operationId,
						at,
						actor,
						'The wait ended with no decision under this work.'
					)
		)
	}
	execute(store, 'DELETE FROM oracle_scope')
}

onWrite(syncOracleWork, watchChanges)
