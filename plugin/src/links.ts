import type { Store } from './store.ts'
import type { Services, WorkFactoryBuild, WorkFactoryFix, WorkQaExplore } from './types.ts'
import type { WorkBody } from './work.ts'
import type { Env } from './sessions.ts'
import { all, execute, one, ulid } from './store.ts'
import { Refusal, unusedId } from './contracts.ts'
import { servicesSetting, workspaceEnv } from './settings.ts'
import { insertQaRequest } from './qa-work.ts'
import { insertFactoryFix } from './factory-work.ts'
import { insertExplorationRequest, requestEnv, startInput, startOf } from './explorers.ts'
import { explorationEvents } from './explorations.ts'
import { insertRun } from './runs.ts'
import { planMode } from './plan-mode.ts'
import { cleanRules } from './promotion.ts'
import { autoMode } from './modes.ts'
import { ownerName } from './processes.ts'
import { selectedHarness } from './pi.ts'

export const linkNames = [
	'reviseAfterAnswer',
	'fixAfterAcceptedClaim',
	'retestAfterBuild',
	'planAfterBuild',
	'exploreAgain',
] as const
export type LinkName = (typeof linkNames)[number]
export type LinkRecord = {
	linkId: string
	link: LinkName
	cause: string | null
	planId: string
	workId: string | null
	reason: string | null
	at: string
}

// The trigger of a link: the write that records the event, and the work that the event ended, if any.
type Trigger = { operationId: string; at: string; cause: string | null; planId: string }
type Requested = { workId: string; recorded: boolean }

// The variables of a claim, a hook, or a chat turn. A link is core: it requests as no claim, so its launch
// does not take them from the process of the trigger.
const claimVariables = [
	ownerName,
	'CHECKMATE_OWNER_OF',
	'CHECKMATE_WORK',
	'CHECKMATE_TOOL_ROLE',
	'CHECKMATE_HOOK',
	'CHECKMATE_REQUEST',
	'CHECKMATE_ACTOR',
]

export function linkEnv(env: Env = process.env): Env {
	return Object.fromEntries(Object.entries(env).filter(([name]) => !claimVariables.includes(name)))
}

export function linkActor(link: LinkName) {
	return `checkmate:link:${link}`
}

function linkOn(next: Services['next'], link: LinkName) {
	return link === 'exploreAgain' ? next.exploreAgain.on : next[link]
}

function record(store: Store, link: LinkName, trigger: Trigger, outcome: { workId: string } | { reason: string }) {
	execute(
		store,
		'INSERT INTO work_links (link_id, link, cause, plan_id, work_id, reason, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
		ulid(),
		link,
		trigger.cause,
		trigger.planId,
		'workId' in outcome ? outcome.workId : null,
		'reason' in outcome ? outcome.reason : null,
		trigger.operationId
	)
}

function reasonOf(error: unknown) {
	if (error instanceof Refusal) return [error.message, ...(error.hint ? [error.hint] : [])].join(' ')
	throw error
}

// Runs one link inside the write of its trigger. An off link reads and writes nothing. An on link decides and
// requests in a savepoint: a refusal rolls back what the link wrote and records the reason, and the trigger still
// commits. A link that does not apply to its trigger returns no request and records nothing. Each request goes
// through the request path of a person, so its route, guards, and dedupe key apply. A request that found its work
// already open requested nothing: the link records that as its reason, not as a work that it requested.
function runLink(store: Store, link: LinkName, trigger: Trigger, requests: (writer: string) => Requested[]) {
	if (!linkOn(servicesSetting(store).next, link)) return
	store.db.exec('SAVEPOINT link')
	try {
		const requested = requests(linkActor(link))
		store.db.exec('RELEASE link')
		for (const item of requested)
			record(
				store,
				link,
				trigger,
				item.recorded
					? { workId: item.workId }
					: { reason: `Work ${item.workId} was already open, so the link requested nothing.` }
			)
	} catch (error) {
		store.db.exec('ROLLBACK TO link')
		store.db.exec('RELEASE link')
		record(store, link, trigger, { reason: reasonOf(error) })
	}
}

// A recorded answer of the oracle requests qa.revise for the plan.
export function reviseAfterAnswer(store: Store, trigger: Trigger, ended?: string) {
	runLink(store, 'reviseAfterAnswer', trigger, (writer) => {
		const request = {
			type: 'qa.revise' as const,
			subject: trigger.planId,
			allow: [],
			claudeArgs: [],
			nativeTools: false,
		}
		const { body, recorded } = insertQaRequest(
			store,
			trigger.operationId,
			trigger.at,
			writer,
			request,
			linkEnv(),
			trigger.cause,
			ended
		)
		return [{ workId: body.workId, recorded }]
	})
}

// An ended revise can leave answers pending. Give those answers one further request.
// If the ended work was itself that further request, only a newer answer can trigger another one.
export function reviseEndLink(store: Store, workId: string, operationId: string, at: string) {
	const pending = one<{ planId: string }>(
		store,
		`SELECT w.subject AS planId FROM work w
		JOIN decisions d ON d.plan_id = w.subject
		JOIN operations answer ON answer.id = d.operation_id
		WHERE w.work_id = ? AND w.type = 'qa.revise' AND d.applied_revision IS NULL AND d.invalidated_revision IS NULL
			AND (
				NOT EXISTS (SELECT 1 FROM work prior WHERE prior.work_id = w.cause AND prior.type = w.type)
				OR answer.rowid > (SELECT rowid FROM operations WHERE id = w.operation_id)
			)
		LIMIT 1`,
		workId
	)
	if (pending) reviseAfterAnswer(store, { operationId, at, cause: workId, planId: pending.planId }, workId)
}

// An accepted claim requests factory.fix for that claim.
export function fixAfterAcceptedClaim(store: Store, trigger: Trigger, claimId: string) {
	runLink(store, 'fixAfterAcceptedClaim', trigger, (writer) => {
		const fix = { planId: trigger.planId, claimIds: [claimId] }
		const { body, recorded } = insertFactoryFix(store, trigger.operationId, trigger.at, writer, fix, trigger.cause)
		return [{ workId: body.workId, recorded }]
	})
}

// The next free run ID of a retest run of a run.
function retestRunId(store: Store, runId: string) {
	return unusedId(
		`${runId}-retest-`,
		all<{ run_id: string }>(store, 'SELECT run_id FROM runs').map((row) => row.run_id)
	)
}

function latestRevision(store: Store, planId: string) {
	return one<{ revision: number }>(store, 'SELECT revision FROM latest_plans WHERE plan_id = ?', planId)?.revision
}

// A delivered fix requests the retest on its build and instance: an exploration for the claims that it names, as
// checkmate test does, and for each run that it names a retest run with its qa.execute work.
function requestRetest(store: Store, trigger: Trigger, writer: string, delivery: Delivery) {
	const env = linkEnv()
	const requested: Requested[] = []
	if (delivery.claimIds.length) requested.push(requestExploration(store, trigger, writer, delivery))
	for (const retestOf of delivery.runIds) {
		const revision = latestRevision(store, trigger.planId)
		const runId = retestRunId(store, retestOf)
		const begun = insertRun(store, trigger.operationId, trigger.at, writer, {
			runId,
			reference: `${trigger.planId}@${revision}`,
			build: delivery.build,
			instance: delivery.instanceId,
			partial: 'ready_only',
			retestOf,
		})
		if (begun.reply.status !== 'completed') throw new Refusal('prohibited', begun.reply.reasons.join(' '))
		const request = { type: 'qa.execute' as const, subject: runId, allow: [], claudeArgs: [], nativeTools: false }
		const { body, recorded } = insertQaRequest(
			store,
			trigger.operationId,
			trigger.at,
			writer,
			request,
			env,
			trigger.cause
		)
		requested.push({ workId: body.workId, recorded })
	}
	return requested
}

type Delivery = { build: string; instanceId: string; claimIds: string[]; runIds: string[] }

// The exploration of the plan on a build and an instance, as the Explore again button requests it. ended is the
// work whose end requests it.
function requestExploration(
	store: Store,
	trigger: Trigger,
	writer: string,
	delivery: Pick<Delivery, 'build' | 'instanceId'>,
	earlier?: WorkQaExplore,
	ended?: string
): Requested {
	const env = workspaceEnv(store, requestEnv(store, linkEnv(), 'qa.explore'))
	const launch = earlier ? startOf(explorationEvents(store, earlier.explorationId)) : undefined
	const input = startInput(store, {
		planId: trigger.planId,
		build: delivery.build,
		instance: delivery.instanceId,
		mode: autoMode(store, trigger.planId, delivery.build),
		...(launch ? { level: launch.level, explorers: launch.explorers } : {}),
		allow: launch?.allow ?? [],
		claudeArgs: selectedHarness(env) === 'claude' ? (launch?.context.claudeArgs ?? []) : [],
		inheritPiTools: launch && launch.path !== 'consumer' ? Boolean(launch.inheritPiTools) : true,
	})
	const { workId, recorded } = insertExplorationRequest(
		store,
		trigger.operationId,
		trigger.at,
		writer,
		input,
		env,
		true,
		ended,
		trigger.cause
	)
	return { workId, recorded }
}

// The links of a work result, in the finish write after the result event.
export function resultLinks(
	store: Store,
	work: WorkBody,
	completed: Record<string, unknown>,
	operationId: string,
	at: string
) {
	if (work.type === 'factory.fix') {
		const { planId, claimIds, runIds } = work.input as WorkFactoryFix
		const delivery = { build: String(completed.build), instanceId: String(completed.instanceId), claimIds, runIds }
		const trigger = { operationId, at, cause: work.workId, planId }
		runLink(store, 'retestAfterBuild', trigger, (writer) => requestRetest(store, trigger, writer, delivery))
	}
	if (work.type === 'factory.build') planAfterBuild(store, work, completed, operationId, at)
	if (work.type === 'qa.explore') exploreAgain(store, work, operationId, at)
}

// A delivered build of a plan in plan mode that waits on its first build requests qa.plan on that build.
function planAfterBuild(
	store: Store,
	work: WorkBody,
	completed: Record<string, unknown>,
	operationId: string,
	at: string
) {
	const { planId } = work.input as WorkFactoryBuild
	const trigger = { operationId, at, cause: work.workId, planId }
	runLink(store, 'planAfterBuild', trigger, (writer) => {
		if (planMode(store, planId) !== 'plan') return []
		if (latestRevision(store, planId) !== undefined)
			throw new Refusal('prohibited', `Plan ${planId} has revision 1. qa.plan writes only the first revision.`)
		const request = {
			type: 'qa.plan' as const,
			subject: planId,
			build: String(completed.build),
			instance: String(completed.instanceId),
			allow: [],
			claudeArgs: [],
			nativeTools: false,
		}
		const { body, recorded } = insertQaRequest(store, operationId, at, writer, request, linkEnv(), trigger.cause)
		return [{ workId: body.workId, recorded }]
	})
}

// The number of explorations of a plan on a build.
function explorationsOn(store: Store, planId: string, build: string) {
	return one<{ count: number }>(
		store,
		'SELECT count(*) AS count FROM explorations WHERE plan_id = ? AND build = ?',
		planId,
		build
	)!.count
}

// An exploration of an exploratory plan that ends with rules that are not clean on its build requests the next
// exploration on that build and instance, up to the limit of explorations for each build.
function exploreAgain(store: Store, work: WorkBody, operationId: string, at: string) {
	const explored = work.input as WorkQaExplore
	const planId = work.subject
	const trigger = { operationId, at, cause: work.workId, planId }
	runLink(store, 'exploreAgain', trigger, (writer) => {
		if (planMode(store, planId) !== 'exploratory') return []
		const gate = cleanRules(store, planId, explored.build)
		if (gate.clean) return []
		const { maxExplorations } = servicesSetting(store).next.exploreAgain
		const count = explorationsOn(store, planId, explored.build)
		if (count >= maxExplorations)
			throw new Refusal(
				'prohibited',
				`Plan ${planId} has ${count} explorations on build ${explored.build}, the limit of exploreAgain (${maxExplorations}). The rules are not clean: ${gate.reasons[0]}`
			)
		const delivery = { build: explored.build, instanceId: explored.instance }
		return [requestExploration(store, trigger, writer, delivery, explored, work.workId)]
	})
}

// The link records of a plan, newest first.
export function planLinks(store: Store, planId: string): LinkRecord[] {
	return all<{
		link_id: string
		link: LinkName
		cause: string | null
		plan_id: string
		work_id: string | null
		reason: string | null
		at: string
	}>(
		store,
		'SELECT k.*, o.at FROM work_links k JOIN operations o ON o.id = k.operation_id WHERE k.plan_id = ? ORDER BY k.rowid DESC',
		planId
	).map(recordOf)
}

// The link record that requested a work, if a link requested it.
export function linkOfWork(store: Store, workId: string): LinkRecord | undefined {
	const row = one<{
		link_id: string
		link: LinkName
		cause: string | null
		plan_id: string
		work_id: string | null
		reason: string | null
		at: string
	}>(
		store,
		'SELECT k.*, o.at FROM work_links k JOIN operations o ON o.id = k.operation_id JOIN work w ON w.work_id = k.work_id WHERE k.work_id = ? AND w.operation_id = k.operation_id',
		workId
	)
	return row ? recordOf(row) : undefined
}

function recordOf(row: {
	link_id: string
	link: LinkName
	cause: string | null
	plan_id: string
	work_id: string | null
	reason: string | null
	at: string
}): LinkRecord {
	return {
		linkId: row.link_id,
		link: row.link,
		cause: row.cause,
		planId: row.plan_id,
		workId: row.work_id,
		reason: row.reason,
		at: row.at,
	}
}
