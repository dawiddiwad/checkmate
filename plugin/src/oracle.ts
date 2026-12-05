import type { Store } from './store.ts'
import type { OpenWork } from './work.ts'
import { onWrite } from './store.ts'
import { requireWellFormed } from './contracts.ts'
import type { WaitProblem } from './views.ts'
import { oracleWaits } from './views.ts'
import { decideWork, insertWork, latestWork, openWork, settlePending, withdrawWork } from './work.ts'

type Field = 'text' | 'revision'
type OracleWait = { type: string; subject: string; key: string; input: Record<string, unknown> }

const decisionCommands: Record<string, string[]> = {
	'oracle.answer': ['gap answer'],
	'oracle.approve': ['plan approve', 'plan reject'],
	'oracle.accept': ['result accept', 'result reject'],
	'oracle.triage': ['claim accept', 'claim reject'],
	'oracle.permit': ['explore permit'],
}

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

function currentWaits(store: Store) {
	const waits = oracleWaits(store)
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

function decidedBy(work: OpenWork, operation: { command: string; subject: string }) {
	return decisionCommands[work.type].includes(operation.command) && work.subject === operation.subject.split('@')[0]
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

function needsWork(store: Store, key: string, now: Date) {
	const state = latestWork(store, key, now)?.state
	return state === undefined || state === 'result' || state === 'cancelled'
}

function underivable(problems: WaitProblem[], work: OpenWork) {
	const planId = (work.input as { planId: string }).planId
	return problems.some((problem) => problem.planId === null || problem.planId === planId)
}

export function syncOracleWork(
	store: Store,
	operation: { command: string; subject: string },
	operationId: string,
	at: string,
	actor: string
) {
	const now = new Date(at)
	settlePending(store, operationId, at, 'oracle')
	const { waits, problems } = currentWaits(store)
	const open = openWork(store, 'oracle', now)
	const held = new Set(open.map((work) => work.dedupeKey))
	for (const wait of waits.values())
		if (!held.has(wait.key) && needsWork(store, wait.key, now))
			isolated(store, () =>
				insertWork(store, operationId, at, actor, {
					type: wait.type,
					subject: wait.subject,
					input: wait.input,
					dedupeKey: wait.key,
					attempts: 10,
				})
			)
	for (const work of open) {
		if (work.type === 'oracle.permit' || !work.dedupeKey) continue
		if (waits.has(work.dedupeKey) || underivable(problems, work)) continue
		if (decidedBy(work, operation))
			decideWork(store, work.workId, operationId, at, actor, { command: operation.command })
		else
			isolated(store, () =>
				withdrawWork(
					store,
					work.workId,
					operationId,
					at,
					actor,
					'The wait ended with no decision under this work.'
				)
			)
	}
}

onWrite(syncOracleWork)
