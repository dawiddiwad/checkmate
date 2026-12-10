import { createRecordFolder } from './record-folders.ts'
import type { Store } from './store.ts'
import type { Exploration, Plan, PlanRequest } from './types.ts'
import type { InstanceRecord } from './targets.ts'
import type { Change } from './change.ts'
import { all, canonical, completed, execute, one, write } from './store.ts'
import { requireCondition, unusedId } from './contracts.ts'
import { addRecordEvent, workSteps } from './work.ts'
import explorationSchema from '../contracts/exploration.schema.json' with { type: 'json' }
import { executionTarget, planRequest, planTools, qaPlanPin } from './plans.ts'
import { correctedEntryText, runInstance, targetRevision } from './targets.ts'
import type { TargetRevision } from './targets.ts'
import { requireValidRecipes } from './recipes.ts'
import { requireNoBuildWait } from './plan-mode.ts'
import { explorationRules, planRules } from './rules.ts'
import type { Claim } from './journal.ts'
import { addPlanBuild, explorationRow, journal, planClaims, planQuestions } from './journal.ts'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { requireActive } from './record-state.ts'

export const explorationModes = explorationSchema.properties.mode.enum
export type Charter = {
	planning: PlanRequest
	instance: InstanceRecord
	goal: string
	dataRules?: string[]
	requirements: Array<{ id: string; text: string }>
	decisions?: Array<Pick<Plan['decisions'][number], 'gapId' | 'kind' | 'value' | 'source'> & { question: string }>
	sources: string[]
	references?: string[]
	instructions: string | null
	capabilities: string[]
	operations: string[]
	tools: Array<{ name: string; purpose: string }>
	scope: string[]
	change: Change | null
	knownState: string | null
	knownAnswerIds?: string[]
}
export type ExplorationEvent = {
	at: string
	step: string
	explorer: string | null
	status: string
	detail: Record<string, unknown>
}

function latestRevision(store: Store, planId: string) {
	const row = one<{ revision: number; body: string }>(
		store,
		'SELECT revision, body FROM latest_plans WHERE plan_id = ?',
		planId
	)
	return row ? { revision: row.revision, plan: JSON.parse(row.body) as Plan } : null
}

function charterOf(
	store: Store,
	planId: string,
	plan: Plan | undefined,
	scope: string[],
	change: Change | null,
	instance: InstanceRecord,
	request: PlanRequest,
	target: TargetRevision,
	knownState: { path: string; answerIds: string[] } | null
): Charter {
	const correct = correctedEntryText(store, target.profile.targetId, instance.instanceId)
	return {
		planning: request,
		instance,
		goal: correct(request.objective),
		requirements: planRules(store, planId).rules.map(({ id, text }) => ({ id, text })),
		decisions:
			plan?.gaps.flatMap((gap) => {
				if (gap.status !== 'resolved' && gap.status !== 'deferred') return []
				const decision = plan.decisions.find(({ id }) => id === gap.decisionId)
				if (!decision) return []
				const { gapId, kind, value, source } = decision
				return [{ gapId, kind, question: gap.question, value, source }]
			}) ?? [],
		sources: request.context?.sources ?? [],
		references: request.references ?? [],
		instructions: request.context?.instructions ? correct(request.context.instructions) : null,
		capabilities: target.profile.capabilities,
		operations: target.profile.allowedOperations,
		tools: planTools(request, target.profile).map(({ name, purpose }) => ({ name, purpose })),
		scope,
		change,
		knownState: knownState?.path ?? null,
		...(knownState?.answerIds.length ? { knownAnswerIds: knownState.answerIds } : {}),
	}
}

export function workFolder(explorationId: string, explorer?: string) {
	return `.checkmate/work/${explorationId}${explorer ? `/${explorer}` : ''}`
}

const maxKnownLines = 150
const isEntryId = (word: string) => /^([A-Za-z0-9_-]+\/)?[A-Z]+[0-9]+$/.test(word)

const withBlankEnd = (lines: string[]) => (lines.at(-1) === '' ? lines : [...lines, ''])

function knownState(store: Store, planId: string, build: string) {
	const state = journal(store, planId)
	const claims = planClaims(store, planId).filter((claim) => claim.build !== build)
	const lastSeen = (claim: Claim) =>
		Object.entries(claim.statuses)
			.filter(([, on]) => on.status === 'not_fixed')
			.map(([seen]) => seen)
			.at(-1) ?? claim.build
	const open = claims.filter((claim) => claim.open)
	const fixed = claims.filter((claim) => !claim.open && claim.state !== 'rejected')
	const rejected = claims.filter((claim) => claim.state === 'rejected')
	const answers = planQuestions(store, planId).filter((question) => question.answer !== null)
	const observed = state.team.filter((entry) => ['observation', 'defect'].includes(entry.kind))
	const mentioned = new Set(
		observed.flatMap((entry) => [...(entry.about ?? '').split(/[\s,;]+/), ...(entry.links ?? [])])
	)
	const criteria = state.team.filter((entry) => entry.kind === 'criterion')
	const areas = [
		...new Set(
			state.team.flatMap((entry) => [
				...(entry.area ? [entry.area] : []),
				...(entry.kind === 'observation' && entry.about && !entry.about.split(/[\s,;]+/).every(isEntryId)
					? [entry.about]
					: []),
			])
		),
	]
	const fixedOn = (claim: Claim) =>
		Object.entries(claim.statuses)
			.filter(([, on]) => on.status === 'fixed')
			.map(([seen]) => seen)
			.at(-1) ?? claim.build
	const newestFirst = [...fixed].sort((a, b) => state.builds.indexOf(fixedOn(b)) - state.builds.indexOf(fixedOn(a)))
	const block = (claim: Claim, seen: string) => [
		`### ${claim.id}: ${claim.title} (${claim.severity})`,
		seen,
		`- Steps: ${[claim.steps ?? 'not given'].flat().join(' ')}`,
		`- Expected: ${claim.expected}`,
		`- Actual: ${claim.actual}`,
		'',
	]
	const render = (full: number) => {
		const shortened = newestFirst.length - full
		return [
			'# Results of earlier builds',
			'',
			'Retest every problem below, open and fixed. In your report, give one line for each problem, with its ID: still present, fixed, or not retested and the reason.',
			'',
			'## Open problems',
			'',
			...(open.length
				? open.flatMap((claim) => block(claim, `- Last seen on build: ${lastSeen(claim)}`))
				: ['None.', '']),
			'## Decisions of the product owner',
			'',
			...(answers.length || rejected.length
				? [
						...answers.map((question) => ({
							text: `- ${question.question} Answer: ${question.answer}`,
							answerId: question.answerId,
						})),
						...rejected.map((claim) =>
							`- Not a defect: ${claim.title}. ${claim.decision?.rationale ?? ''}`.trim()
						),
					]
				: ['None.']),
			'',
			'## Problems reported as fixed',
			'',
			...(newestFirst.length
				? withBlankEnd([
						'Check that each one does not come back. The newest fix is first.',
						'',
						...newestFirst
							.slice(0, full)
							.flatMap((claim) => block(claim, `- Reported fixed on build: ${fixedOn(claim)}`)),
						...newestFirst
							.slice(full)
							.map(
								(claim) => `- ${claim.id}: ${claim.title} (reported fixed on build ${fixedOn(claim)})`
							),
						...(shortened ? [`${shortened} older fixed problems are shortened to their title.`] : []),
					])
				: ['None.', '']),
			'## Areas tested before',
			'',
			...(areas.length ? areas.map((area) => `- ${area}`) : ['None recorded.']),
			'',
			'## Rules not tested yet',
			'',
			...(() => {
				const untested = criteria.filter((criterion) => !mentioned.has(criterion.id))
				return untested.length ? untested.map((criterion) => `- ${criterion.text}`) : ['None recorded.']
			})(),
		]
	}
	let full = newestFirst.length
	let lines = render(full)
	while (lines.length > maxKnownLines && full > 0) lines = render(--full)
	if (lines.length > maxKnownLines) lines = [...lines.slice(0, maxKnownLines - 1), 'More results are left out.']
	return {
		text: lines.map((line) => (typeof line === 'string' ? line : line.text)).join('\n') + '\n',
		answerIds: lines.flatMap((line) => (typeof line !== 'string' && line.answerId ? [line.answerId] : [])),
	}
}

export function knownStateText(store: Store, planId: string, build: string) {
	return knownState(store, planId, build).text
}

// The file is written after the commit, and only when the exploration is stored: a link that rolls back
// its savepoint leaves no file.
function writeKnownState(store: Store, planId: string, explorationId: string, build: string) {
	if (!one(store, 'SELECT 1 FROM explorations WHERE plan_id = ? AND exploration_id != ?', planId, explorationId))
		return null
	const path = `${workFolder(explorationId)}/known-state.md`
	const { text, answerIds } = knownState(store, planId, build)
	if (!store.committed) throw new Error('An exploration is opened only inside a write.')
	store.committed.push(() => {
		if (!one(store, 'SELECT 1 FROM explorations WHERE exploration_id = ?', explorationId)) return
		createRecordFolder(store.workspace, workFolder(explorationId), 'exploration')
		writeFileSync(join(store.workspace, path), text)
	})
	return { path, answerIds }
}

export function nextExplorationId(store: Store) {
	const ids = all<{ exploration_id: string }>(store, 'SELECT exploration_id FROM explorations').map(
		(row) => row.exploration_id
	)
	return unusedId('x-', ids)
}

export type OpenInput = Pick<Exploration, 'planId' | 'build' | 'instance' | 'mode'> & {
	scope?: string[]
	change?: Change | null
	explorationId?: string
}

export function insertExploration(
	store: Store,
	input: OpenInput,
	operationId: string,
	at: string,
	pin?: ReturnType<typeof qaPlanPin>
) {
	const { planId, build } = input
	requireActive(store, { kind: 'plan', id: planId })
	const { request, target: pinned } = planRequest(store, planId)
	const planning = pin?.planId === planId ? pin.planning : request
	const target =
		pin?.planId === planId
			? targetRevision(store, pin.targetId, pin.targetRevision)
			: executionTarget(store, planId, pinned.profile.targetId, pinned.revision)
	const mode = input.mode ?? 'exploratory'
	requireValidRecipes(
		store.workspace,
		planTools(planning, target.profile).map((tool) => tool.name)
	)
	const instance = runInstance(store, target.profile.targetId, input.instance, build)
	if (pin?.planId === planId && pin.instance === instance.instanceId) instance.entries = pin.entries
	const explorationId = input.explorationId ?? nextExplorationId(store)
	if (!store.committed) throw new Error('An exploration is opened only inside a write.')
	store.committed.push(() => {
		if (one(store, 'SELECT 1 FROM explorations WHERE exploration_id = ?', explorationId))
			createRecordFolder(store.workspace, workFolder(explorationId), 'exploration')
	})
	const revision = latestRevision(store, planId)
	const charter = charterOf(
		store,
		planId,
		revision?.plan,
		input.scope ?? [],
		input.change ?? null,
		instance,
		planning,
		target,
		writeKnownState(store, planId, explorationId, build)
	)
	execute(
		store,
		'INSERT INTO explorations (exploration_id, plan_id, plan_revision, target_id, target_revision, instance_id, build, mode, charter, started_at, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
		explorationId,
		planId,
		revision?.revision ?? null,
		target.profile.targetId,
		target.revision,
		instance.instanceId,
		build,
		mode,
		canonical(charter),
		at,
		operationId
	)
	addPlanBuild(store, planId, build, at, operationId)
	return { explorationId, planId, build, mode, instanceId: instance.instanceId, charter }
}

export function openExploration(store: Store, actor: string | undefined, input: OpenInput) {
	return write(store, { actor, command: 'explore open', subject: input.planId, input }, (operationId, at) => {
		requireNoBuildWait(store, input.planId)
		const opened = insertExploration(store, input, operationId, at, qaPlanPin(store, store.work?.(at)))
		return {
			reply: completed(opened.explorationId, {
				...opened,
				next: [`Log each entry: checkmate explore log ${opened.explorationId}`],
			}),
			subjects: [`exploration:${opened.explorationId}`, `plan:${opened.planId}`],
		}
	})
}

// The work of the current phase of an exploration: the latest qa.explore or qa.follow work. The events of
// an exploration are written under it.
export function explorationWork(store: Store, explorationId: string) {
	return one<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE type IN ('qa.explore', 'qa.follow') AND body ->> '$.input.explorationId' = ? ORDER BY rowid DESC LIMIT 1",
		explorationId
	)?.work_id
}

// An event of an exploration is a record step of the work of its phase. The start and the follow-up name
// the work that they request in the same write.
export function addEvent(
	store: Store,
	explorationId: string,
	event: Omit<ExplorationEvent, 'at'>,
	operationId: string,
	at: string,
	workId = explorationWork(store, explorationId)
) {
	requireCondition(workId, `Exploration ${explorationId} has no work. Start a test of it first.`)
	addRecordEvent(
		store,
		workId,
		{ step: event.step, who: event.explorer, status: event.status, detail: event.detail },
		operationId,
		at
	)
}

export function explorationEvents(store: Store, explorationId: string): ExplorationEvent[] {
	return all<{ at: string; step: string; explorer: string | null; status: string; detail: string }>(
		store,
		`SELECT e.at, e.step, e.explorer, e.status,
			CASE WHEN c.cost_usd IS NULL OR json_type(e.detail, '$.costUsd') IN ('integer','real') THEN e.detail
				WHEN c.partial THEN json_set(e.detail, '$.costUsd', c.cost_usd, '$.costPartial', json('true'))
				ELSE json_set(e.detail, '$.costUsd', c.cost_usd) END AS detail
		FROM exploration_steps e LEFT JOIN work_event_costs c
			ON c.source_operation_id = e.operation_id AND c.step = e.step AND c.who = coalesce(e.explorer, '')
		WHERE e.exploration_id = ? AND e.step NOT IN (SELECT value FROM json_each(?)) ORDER BY e.position`,
		explorationId,
		JSON.stringify(workSteps)
	).map((row) => ({ ...row, detail: JSON.parse(row.detail) }))
}

export function exploration(store: Store, explorationId: string) {
	const row = explorationRow(store, explorationId)
	const charter = JSON.parse(row.charter) as Charter
	return { ...row, charter: { ...charter, requirements: explorationRules(store, explorationId) } }
}
