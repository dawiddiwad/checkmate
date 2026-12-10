import type { Reply, Store } from './store.ts'
import type { Plan, Profile } from './types.ts'
import type { EntryPoint, InstanceRecord, RequestedTool, TargetRequest } from './targets.ts'
import type { Approval, PlanTool } from './plans.ts'
import type { EvidenceInput } from './runs.ts'
import type { InboxWork } from './views.ts'
import {
	authorizeBeforeEffects,
	busyReason,
	closeStore,
	completed,
	isBusy,
	openReadOnlyStore,
	openStore,
	write,
} from './store.ts'
import {
	Refusal,
	dependencyWarnings,
	refused,
	requireChoice,
	requireCondition,
	requireWellFormed,
	revisionReference,
	testAssertions,
	validate,
} from './contracts.ts'
import {
	addInstance,
	entryPointKinds,
	openTarget,
	retireInstance,
	saveLeaseRule,
	saveTarget,
	showTargetRequest,
	targetList,
	targetRequest,
} from './targets.ts'
import {
	adoptGaps,
	approvePlan,
	diffPlan,
	gate,
	rejectPlan,
	showPending,
	showPlanRequest,
	decisionKinds,
	partialModes,
	planRequest,
	scopeDrop,
} from './plans.ts'
import {
	assertionResults,
	cleanupStatuses,
	closeCauses,
	closeOutcomes,
	completions,
	interruptCauses,
	newBlockerPolicies,
	acceptResult,
	beginPermanentRun,
	rejectResult,
} from './runs.ts'
import {
	evidenceBytes,
	findingList,
	inbox,
	operationLog,
	planDetail,
	planList,
	planStatus,
	roles,
	runDetail,
	runList,
} from './views.ts'
import { exportExploration, exportPlan, exportRun, explorationFormats, formats, runFormats } from './render.ts'
import { archivedRecords, requireActive } from './record-state.ts'
import { recoverFolders } from './record-commands.ts'
import { startUi } from './ui/server.ts'
import { contactUi, withUiStartupLock } from './ui/lifecycle.ts'
import { defaultActor, hostSession, requestOfEnv } from './actor.ts'
import { changesOf } from './requests.ts'
import { explorationModes, openExploration } from './explorations.ts'
import type { Claim } from './journal.ts'
import { decideClaim, logEntries, planClaims, readEntries } from './journal.ts'
import { requestFactoryBuild, requestFactoryFix } from './factory-work.ts'
import { recordChildArgs, supervisedRecord, type RecordInput } from './recorder.ts'
import { liveUi, pluginRoot } from './sessions.ts'
import { externalRoutes, saveServices, servicesSetting, type RouteTokens } from './settings.ts'
import { decidePermission, explorationPermissions, permissionDecisions } from './permissions.ts'
import { inputLine } from './ui/hooks.ts'
import {
	endInBackground,
	explorationReport,
	explorationStatus,
	startExploration,
	stopExploration,
	waitExploration,
} from './explorers.ts'
import { doneSteps } from './agents.ts'
import { levelNames, testLevels } from './levels.ts'
import { testModes } from './modes.ts'
import { harvestExploration } from './harvest.ts'
import { planPromotions, promotePlan } from './promotion.ts'
import { planModes, setPlanMode } from './plan-mode.ts'
import { requestQaWork, type QaType } from './qa-work.ts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { constants } from 'node:sqlite'
import { versionLines } from './build.ts'
import { storeExplorationFindings } from './findingsRun.ts'
import { settleEnded } from './cleanups.ts'
import type { LeaseBoard, LeaseGrant, ResourceRecord, ShownLease } from './leases.ts'
import { hookChild, hookChildArgs } from './resets.ts'
import { addResource, instanceSlots, resourceList, retireResource } from './leases.ts'
import { forgetCleanup, owedCleanups, settleCleanups } from './resets.ts'
import { actionInput, actionRecovery, dispatchAction, performAction, type ActionName } from './actions.ts'
import { allEvidence, listRecipes, recipeProblem, type ObserveValue } from './recipes.ts'
import {
	consumerKinds,
	dispatchWork,
	startDeferredRunners,
	endLostProcesses,
	isHeld,
	lostText,
	failCauses,
	guardWrites,
	runWork,
	settleFences,
	settlePending,
	settleWork,
	tokenWork,
	unfenceWork,
	waitWork,
	workServices,
	workSubjects,
	type listWork,
	type nextWork,
	type HostSession,
	type RunnerState,
	type WorkBody,
	type WorkEvent,
} from './work.ts'

type FlagKind = 'value' | 'list' | 'repeat' | 'switch' | readonly string[] | { min: number; max: number }
type Args = Record<string, string | string[] | boolean>
type Context = {
	cwd: string
	actor: string | undefined
	stdin: () => unknown
	text: () => string
	workspace: string
	env: Record<string, string | undefined>
}
type Printed = { facts?: Record<string, unknown>; lines?: unknown[][] }
type Command = {
	action?: ActionName
	positionals: string[]
	flags?: Record<string, FlagKind>
	required?: string[]
	write?: boolean
	stdin?: boolean
	readOnly?: boolean
	workspaceRun?: (args: Args, context: Context) => Reply
	check?: (args: Args) => void
	prepare?: (args: Args, context: Context) => (store: Store) => Reply
	run?: (store: Store, args: Args, context: Context) => Reply
	print?: (reply: Reply) => Printed
}
export type Io = { cwd: string; env: Record<string, string | undefined>; stdin: () => string }
export type Outcome = { code: number; output: string }

const testFields = [
	'title',
	'readiness',
	'capability',
	'operations',
	'requirementIds',
	'gapIds',
	'dependsOn',
	'body',
	'steps',
	'assertions',
]

function value(args: Args, name: string) {
	const found = args[name]
	return typeof found === 'string' ? found : undefined
}

function list(args: Args, name: string) {
	const found = args[name]
	return Array.isArray(found) ? found : undefined
}

function integer(args: Args, name: string) {
	const text = value(args, name)
	return text === undefined ? undefined : Number(text)
}

function actionCommand(
	action: Exclude<ActionName, 'request_work' | 'oracle_command'>,
	read: (args: Args, context: Context) => unknown,
	launch?: (args: Args) => { allow: string[]; claudeArgs: string[]; session: boolean }
) {
	return {
		action,
		prepare(args: Args, context: Context) {
			const input = actionInput(action, read(args, context))
			return (store: Store) => dispatchAction(store, action, input, { ...context, launch: launch?.(args) })
		},
	}
}

function recordCommand(kind: 'target' | 'plan' | 'instance', verb: 'archive' | 'unarchive' | 'delete'): Command {
	const instance = kind === 'instance'
	const remove = verb === 'delete'
	return {
		positionals: instance ? ['targetId', 'id'] : ['id'],
		write: true,
		...(remove ? { flags: { confirm: 'value' } } : {}),
		...actionCommand(remove ? 'delete_record' : 'archive_record', (args) => ({
			kind,
			id: value(args, 'id'),
			targetId: value(args, 'targetId'),
			...(remove ? { confirm: value(args, 'confirm') } : { archived: verb === 'archive' }),
		})),
		print: (reply) => ({
			facts: { dryRun: reply.data.dryRun, archived: reply.data.archived, recorded: reply.data.recorded },
			lines: [
				...(reply.data.confirm ? [['confirm', `--confirm ${reply.data.confirm}`]] : []),
				...Object.entries((reply.data.rows ?? {}) as Record<string, number>).map(([table, count]) => [
					'rows',
					table,
					count,
				]),
				...['plans', 'runs', 'explorations', 'work', 'leases', 'files'].flatMap((key) =>
					((reply.data[key] ?? []) as string[]).map((id) => [key, id])
				),
			],
		}),
	}
}

function editEffects(reply: Reply) {
	const pinned = reply.data.pinned as
		| { runs: string[]; explorations: string[]; work: string[]; leases: string[]; waitingLeases: string[] }
		| undefined
	const invalidated = reply.data.invalidated as { approval: string | null; decisions: string[] } | undefined
	return [
		...(invalidated?.approval ? [['approval superseded', invalidated.approval]] : []),
		...(invalidated?.decisions ?? []).map((id) => ['decision superseded', id]),
		...(pinned?.runs ?? []).map((id) => ['run on earlier record', id]),
		...(pinned?.explorations ?? []).map((id) => ['exploration on earlier record', id]),
		...(pinned?.work ?? []).map((id) => ['work on earlier record', id]),
		...(pinned?.leases ?? []).map((id) => ['lease on earlier record', id]),
		...(pinned?.waitingLeases ?? []).map((id) => ['lease waiting on earlier record', id]),
	]
}

function optionValue(token: string, kind: FlagKind, text: string) {
	if (Array.isArray(kind))
		requireWellFormed(kind.includes(text), `Invalid ${token}: ${text}. Use one of: ${kind.join(', ')}.`)
	else if (typeof kind === 'object' && 'min' in kind)
		requireWellFormed(
			/^[0-9]+$/.test(text) && Number(text) >= kind.min && Number(text) <= kind.max,
			`Invalid ${token}: ${text}. Use a whole number from ${kind.min} to ${kind.max}.`
		)
}

function commandToken(args: Args, env: Context['env']) {
	const explicit = value(args, 'token')
	const held = env.CHECKMATE_WORK
	requireCondition(
		held === undefined || explicit === undefined || explicit === held,
		'The command token differs from CHECKMATE_WORK.'
	)
	return explicit ?? held
}

function evidence(args: Args, context: Context): EvidenceInput[] | undefined {
	const specs = list(args, 'evidence')
	requireWellFormed(
		(specs ?? []).filter((spec) => /^-(?::.+)?$/.test(spec)).length <= 1,
		'Give one evidence text on standard input'
	)
	return specs?.map((spec) => {
		const match = /^-(?::(.+))?$/.exec(spec)
		if (match) return { text: context.text(), kind: match[1] }
		const colon = spec.lastIndexOf(':')
		const kind = colon >= 0 ? spec.slice(colon + 1) : ''
		return allEvidence(context.workspace).includes(kind) ? { file: spec.slice(0, colon), kind } : { file: spec }
	})
}

function toolSpec(spec: string): RequestedTool {
	const match = /^(.+?):(cli|mcp|skill):(.+)$/.exec(spec)
	requireWellFormed(match, `Invalid --tool: ${spec}. Use <name>:<cli|mcp|skill>:<purpose>.`)
	return { name: match[1], kind: match[2] as RequestedTool['kind'], purpose: match[3] }
}

function entryPointSpec(spec: string): EntryPoint {
	const match = /^([^:]+):([^:]+):(.+)$/.exec(spec)
	requireWellFormed(
		match && (entryPointKinds as readonly string[]).includes(match[2]),
		`Invalid --entry-point: ${spec}. Use <name>:<url|command|value>:<purpose>.`
	)
	return { name: match[1], kind: match[2] as EntryPoint['kind'], purpose: match[3] }
}

// The --entry flags, <name>=<value> each, as one object.
function entryValues(entries: string[]) {
	const values: Record<string, string> = {}
	for (const entry of entries) {
		const at = entry.indexOf('=')
		requireWellFormed(at > 0, `Invalid --entry: ${entry}. Use <entryPoint>=<value>.`)
		const name = entry.slice(0, at)
		requireWellFormed(!(name in values), `Entry point ${name} is given twice`)
		values[name] = entry.slice(at + 1)
	}
	return values
}

function instanceInput(args: Args, stdin: () => unknown, text: () => string) {
	const entries = list(args, 'entry')
	const environment = value(args, 'environment')
	const references = list(args, 'reference')
	const build = value(args, 'build')
	const slots = integer(args, 'slots')
	if (entries === undefined) {
		requireWellFormed(
			environment === undefined && !references && build === undefined && slots === undefined,
			'Give --entry with --environment and --reference, or send the instance on standard input'
		)
		return stdin()
	}
	// A person at a terminal has no body to give: do not wait for one.
	requireWellFormed(
		process.stdin.isTTY || text().trim() === '',
		'Give the instance with --entry or on standard input, not both.',
		'Standard input holds a body that --entry would ignore. Remove one of them.'
	)
	return {
		entries: entryValues(entries),
		...(environment === undefined ? {} : { environment }),
		...(references ? { references } : {}),
		...(build === undefined ? {} : { build }),
		...(slots === undefined ? {} : { slots }),
	}
}

// The --entry flags of setup and test, or nothing when none is given.
function entriesOf(args: Args) {
	const entries = list(args, 'entry')
	return entries === undefined ? undefined : entryValues(entries)
}

type SlottedInstance = InstanceRecord & { effectiveSlots: number | null }

function leaseLine(lease: ShownLease) {
	return [
		'lease',
		lease.kind,
		lease.resourceId ?? '-',
		lease.state,
		`claim=${lease.claim}`,
		...(lease.cause ? [`cause=${lease.cause}`] : []),
		...lease.reasons,
	]
}

function slotsText(instance: SlottedInstance) {
	return `slots=${instance.effectiveSlots ?? 'no limit'} declared=${instance.slots ?? '-'}`
}

function instanceLines(instance: SlottedInstance) {
	return [
		...Object.entries(instance.entries).map(([name, entry]) => ['entry', name, entry]),
		...(instance.environment ? [['environment', instance.environment]] : []),
		...instance.references.map((reference) => ['reference', reference]),
		['slots', instance.effectiveSlots ?? 'no limit', `declared=${instance.slots ?? '-'}`],
	]
}

function planRequestInput(args: Args, stdin: () => unknown) {
	const objective = value(args, 'objective')
	const sources = list(args, 'source')
	const instructions = value(args, 'instructions')
	const mode = value(args, 'mode')
	const build = value(args, 'build')
	const title = value(args, 'title')
	const references = list(args, 'reference')
	const chosen = {
		...(mode === undefined ? {} : { mode }),
		...(build === undefined ? {} : { build }),
		...(title === undefined ? {} : { title }),
		...(references === undefined ? {} : { references }),
	}
	if (objective === undefined) {
		requireWellFormed(
			!sources && instructions === undefined,
			'Give --objective with --source and --instructions, or send the request on standard input'
		)
		const request = stdin()
		return request && typeof request === 'object' && !Array.isArray(request) ? { ...request, ...chosen } : request
	}
	return {
		objective,
		context: { sources: sources ?? [], ...(instructions === undefined ? {} : { instructions }) },
		...chosen,
	}
}

function leftOutLines(reply: Reply) {
	const leftOut = (reply.data.leftOut ?? []) as Array<{ testId: string; reason: string }>
	return leftOut.map((item) => [item.testId, 'left_out', item.reason])
}

function rejectionRows(reply: Reply) {
	return ((reply.data.rejections ?? []) as string[]).map((line) => ['rejection', line])
}

function explorationLines(reply: Reply): Printed {
	const status = reply.data as Partial<ReturnType<typeof explorationStatus>> & { outcome?: string; next?: string[] }
	if (!status.explorers) return {}
	return {
		facts: {
			state: status.state,
			outcome: status.outcome,
			plan: status.planId,
			build: status.build,
			level: status.level ?? undefined,
			explorers: status.explorerCount ?? undefined,
			model: status.model ?? undefined,
			modelFrom: status.modelFrom ?? undefined,
			costUsd: status.costUsd ?? undefined,
			costPartial: status.costPartial ? true : undefined,
			verifier: status.verifier ?? undefined,
			since: status.since ?? undefined,
			until: status.until ?? undefined,
			studySeconds: status.studySeconds ?? undefined,
			testSeconds: status.testSeconds ?? undefined,
			workFolder: status.workFolder ?? undefined,
			follow: status.follow ?? undefined,
			followReason: status.followReason ?? undefined,
			path: status.path === 'session' ? 'session' : undefined,
			target: status.targetId,
			instance: status.instanceId,
		},
		lines: [
			...(status.next ?? []).map((command) => ['next', command]),
			...(status.unchecked ?? []).map((reason) => ['unchecked', reason]),
			...status.explorers.map((item) => [
				item.explorer,
				status.path === 'session' ? `agent=${item.session ?? '-'}` : (item.session ?? '-'),
				`ended=${item.ended ?? '-'}`,
				`recorded=${item.recorded ?? '-'}`,
				`saved=${item.saved}`,
				...(item.observedModels?.length ? [`model=${item.observedModels.join(',')}`] : []),
				...(item.costUsd === null ? [] : [`costUsd=${item.costUsd}`]),
				...(item.costPartial ? ['costPartial=true'] : []),
				...(typeof item.reason === 'string' && item.reason ? [`reason=${item.reason}`] : []),
			]),
			...(status.paused ? [['paused', status.paused, 'waits_on=oracle']] : []),
			...(status.phases ?? [])
				.filter(
					(item) =>
						item.step === 'done' && (item.detail.findingsRun !== undefined || item.detail.findingsReason)
				)
				.map((item) => [
					'findings',
					item.detail.findingsRun ? 'stored' : 'not_stored',
					String(item.detail.findingsRun ?? item.detail.findingsReason),
				]),
			...status.explorers.flatMap((item) => item.stderr.map((line) => [item.explorer, 'stderr', line])),
			...(status.phases ?? []).map((item) => [
				item.step,
				item.status,
				...(item.detail.answers ? [`answers=${(item.detail.answers as string[]).length}`] : []),
				...(item.detail.reason ? [item.detail.reason] : []),
				...((item.detail.skipped ?? []) as string[]),
				...(status.phases ?? []).flatMap((item) =>
					((item.detail.stderr ?? []) as string[]).map((line) => [item.step, 'stderr', line])
				),
			]),
		],
	}
}

function claimedBy(work: InboxWork) {
	if (work.state === 'failed')
		return [
			`${work.failure?.by ?? 'The consumer'} failed this work: ${work.failure?.reasons.join(' ') ?? ''} Decide it yourself or change its route.`,
		]
	if (work.state === 'expired') return ['No consumer finished this work. Decide it yourself or change its route.']
	return work.claim ? [`claimed:${work.claim.consumer}`] : []
}

// The facts of a QA request and of a wait on a work.
function workLines(reply: Reply): Printed {
	const data = reply.data
	return {
		facts: {
			work: data.workId,
			type: data.type,
			state: data.state,
			completion: data.completion,
			cause: data.cause,
			recorded: data.recorded,
			route: data.route,
			runner: data.runner ?? undefined,
			model: data.observedModels,
			costUsd: data.costUsd,
			costPartial: data.costPartial || undefined,
			modelFallback: data.modelFallback,
		},
		lines: ((data.next ?? []) as string[]).map((line) => ['next', line]),
	}
}

// A QA stage: a request of its work, and with --wait, the wait for its end.
function qaCommand(type: QaType, subject: string): Command {
	return {
		positionals: [subject],
		flags: {
			...(type === 'qa.plan' ? { build: 'value' as const, instance: 'value' as const } : {}),
			allow: 'repeat',
			'claude-arg': 'repeat',
			timeout: { min: 1, max: 3600 },
			wait: { min: 0, max: 3600 },
		},
		write: true,
		run: (store, args, { actor, env }) => {
			const requested = requestQaWork(
				store,
				actor,
				{
					type,
					subject: value(args, subject)!,
					build: value(args, 'build'),
					instance: value(args, 'instance'),
					allow: list(args, 'allow') ?? [],
					claudeArgs: list(args, 'claude-arg') ?? [],
					timeoutSeconds: integer(args, 'timeout'),
					nativeTools: false,
				},
				env
			)
			const seconds = integer(args, 'wait')
			if (seconds === undefined) return requested
			const { workId, recorded } = requested.data as { workId: string; recorded: boolean }
			const waited = waitWork(store, workId, seconds)
			return { ...waited, data: { ...waited.data, workId, recorded } }
		},
		print: workLines,
	}
}

function short(sha256: unknown) {
	return typeof sha256 === 'string' ? sha256.slice(0, 8) : sha256
}

const commands: Record<string, Command> = {
	'recipe list': {
		positionals: [],
		workspaceRun: (_args, context) => completed('recipes', listRecipes(context.workspace)),
		print: (reply) => {
			const { recipes, invalid } = reply.data as ReturnType<typeof listRecipes>
			return {
				lines: [
					...recipes.map(({ recipe, source, path }) => [recipe.name, source, path]),
					...invalid.map((item) => [item.name, 'invalid', recipeProblem(item)]),
				],
			}
		},
	},
	init: {
		positionals: [],
		run: (store) => completed('.checkmate/checkmate.db', { path: store.path }),
	},
	'chat changes': {
		positionals: [],
		readOnly: true,
		run: (store, _args, context) => {
			const request = requestOfEnv(context.env)
			requireCondition(request, 'Saved changes need a chat request. Run this from a chat turn.')
			return completed('chat changes', { changes: changesOf(store, request!) })
		},
		print: (reply) => {
			const changes = reply.data.changes as ReturnType<typeof changesOf>
			return {
				lines: changes.length
					? [['Saved this turn:'], ...changes.map((change) => [`- ${change.text}`])]
					: [['Saved this turn: nothing.']],
			}
		},
	},
	inbox: {
		action: 'inbox',
		positionals: [],
		readOnly: true,
		run: (store, _args, context) => performAction(store, 'inbox', {}, context),
		print: (reply) => {
			const waiting = reply.data as ReturnType<typeof inbox>
			return {
				facts: {
					gaps: waiting.gaps.length,
					plans: waiting.plans.length,
					results: waiting.results.length,
					claims: waiting.claims.length || undefined,
					requests: waiting.requests.length,
					problems: waiting.problems.length || undefined,
				},
				lines: [
					...waiting.gaps.map((gap) => [
						...(gap.explorationId
							? [`${gap.planId}/${gap.gapId}`, 'question', gap.severity, gap.explorationId, gap.question]
							: gap.runId
								? [
										`${gap.planId}@${gap.revision}/${gap.gapId}`,
										'run_gap',
										gap.severity,
										gap.runId,
										gap.question,
									]
								: [`${gap.planId}@${gap.revision}/${gap.gapId}`, 'gap', gap.severity, gap.question]),
						...claimedBy(gap.work),
					]),
					...waiting.plans.map((plan) => [
						`${plan.planId}@${plan.revision}`,
						'plan',
						short(plan.sha256),
						plan.summary,
						...claimedBy(plan.work),
					]),
					...waiting.results.map((result) => [
						result.runId,
						'result',
						`${result.planId}@${result.revision}`,
						result.build,
						result.coverage,
						Object.entries(result.counts).map(([outcome, count]) => `${outcome}=${count}`),
						...claimedBy(result.work),
					]),
					...waiting.claims.map((claim) => [
						`${claim.planId}/${claim.claimId}`,
						'claim',
						claim.state,
						claim.severity,
						claim.title,
						...(claim.reason ? [claim.reason] : []),
						...claimedBy(claim.work),
					]),
					...waiting.requests.map((request) => [
						request.planId,
						'requested',
						request.target,
						request.objective,
					]),
					...waiting.problems.map((problem) => [problem.planId ?? 'workspace', 'problem', problem.reason]),
				],
			}
		},
	},
	status: {
		action: 'status',
		positionals: ['planId'],
		flags: { 'fail-on-blocked': 'switch' },
		readOnly: true,
		run: (store, args, context) => performAction(store, 'status', { planId: value(args, 'planId') }, context),
		print: (reply) => {
			const status = reply.data as ReturnType<typeof planStatus>
			return {
				facts: {
					state: status.state,
					waitsOn: status.waitsOn,
					revision: status.revision ?? undefined,
					approval: status.approval ?? undefined,
					run: status.latestRun?.runId,
				},
				lines: [
					...(status.data.policy ? [[`data policy: ${status.data.policy}`]] : []),
					['mode', status.mode],
					...(status.clean && !status.clean.clean
						? status.clean.reasons.map((line) => ['not clean', status.clean!.build, line])
						: []),
					...status.why.map((line) => ['why', line]),
					...(status.rules ? [['rules', status.rules]] : []),
					...status.next.map((line) => ['next', line]),
					...legacyLine(status.legacyChecks, reply.subject),
					...status.openRuns.map((run) => [
						run.runId,
						'started',
						`build=${run.build}`,
						`instance=${run.instanceId}`,
					]),
					...status.gaps.map((gap) =>
						gap.runId
							? [gap.gapId, 'run_gap', gap.severity, gap.runId, gap.question]
							: [gap.gapId, 'gap', gap.severity, gap.question]
					),
					...status.pendingDecisions.map((decision) => [
						decision.id,
						'pending',
						decision.gapId,
						decision.kind,
					]),
					...status.defects.map((defect) => [
						defect.findingId,
						'defect',
						defect.runId,
						defect.severity,
						defect.assertionIds,
						defect.title,
					]),
					...status.explorations.map((item) => [item.explorationId, 'exploration', item.build, item.state]),
					...status.questions.map((question) => [
						question.id,
						'question',
						question.explorationId,
						question.question,
					]),
					...status.claims.map((claim) => [
						claim.claimId,
						'claim',
						claim.state,
						claim.severity,
						claim.title,
						...(claim.reason ? [claim.reason] : []),
					]),
					...(status.retest?.verdicts ?? []).map((item) => [
						`${item.runId}/${item.findingId}`,
						'retest',
						status.retest!.runId,
						item.verdict,
						item.title,
					]),
				],
			}
		},
	},
	'target open': {
		positionals: ['targetId'],
		flags: { 'entry-point': 'repeat', capabilities: 'list', operations: 'list', tool: 'repeat' },
		required: ['entry-point', 'capabilities', 'operations'],
		write: true,
		run: (store, args, { actor }) =>
			openTarget(store, actor, {
				targetId: value(args, 'targetId')!,
				entryPoints: (list(args, 'entry-point') ?? []).map(entryPointSpec),
				capabilities: list(args, 'capabilities') ?? [],
				allowedOperations: list(args, 'operations') ?? [],
				tools: (list(args, 'tool') ?? []).map(toolSpec),
			}),
		print: (reply) => ({ facts: { recorded: reply.data.recorded } }),
	},
	'target request': {
		positionals: ['targetId'],
		readOnly: true,
		run: (store, args) => showTargetRequest(store, value(args, 'targetId')!),
		print: (reply) => {
			const request = reply.data.request as TargetRequest
			return {
				lines: [
					...request.entryPoints.map((entry) => ['entryPoint', entry.name, entry.kind, entry.purpose]),
					['capabilities', request.capabilities],
					['operations', request.allowedOperations],
					...request.tools.map((tool) => ['tool', tool.name, tool.kind, tool.purpose]),
				],
			}
		},
	},
	'target save': {
		positionals: ['targetId'],
		write: true,
		stdin: true,
		run: (store, args, { actor, stdin }) =>
			saveTarget(store, actor, { targetId: value(args, 'targetId')!, profile: stdin() }),
		print: (reply) => ({ facts: { sha256: short(reply.data.sha256), recorded: reply.data.recorded } }),
	},
	'target edit': {
		positionals: ['targetId'],
		flags: { 'expect-sha': 'value' },
		write: true,
		stdin: true,
		...actionCommand('edit_target', (args, { stdin }) => ({
			targetId: value(args, 'targetId'),
			profile: stdin(),
			expectSha256: value(args, 'expect-sha'),
		})),
		print: (reply) => ({ facts: { sha256: short(reply.data.sha256) }, lines: editEffects(reply) }),
	},
	'target archive': recordCommand('target', 'archive'),
	'target unarchive': recordCommand('target', 'unarchive'),
	'target delete': recordCommand('target', 'delete'),
	'target instance archive': recordCommand('instance', 'archive'),
	'target instance unarchive': recordCommand('instance', 'unarchive'),
	'target instance delete': recordCommand('instance', 'delete'),
	'target instance edit': {
		positionals: ['targetId', 'instanceId'],
		write: true,
		stdin: true,
		...actionCommand('edit_instance', (args, { stdin }) => ({
			targetId: value(args, 'targetId'),
			instanceId: value(args, 'instanceId'),
			instance: stdin(),
		})),
		print: (reply) => ({ lines: editEffects(reply) }),
	},
	'target resource edit': {
		positionals: ['targetId', 'instanceId', 'kind', 'resourceId'],
		write: true,
		stdin: true,
		...actionCommand('edit_resource', (args, { stdin }) => ({
			targetId: value(args, 'targetId'),
			instanceId: value(args, 'instanceId'),
			kind: value(args, 'kind'),
			resourceId: value(args, 'resourceId'),
			resource: stdin(),
		})),
		print: (reply) => ({ lines: editEffects(reply) }),
	},
	'target list': {
		action: 'list_targets',
		positionals: [],
		flags: { archived: 'switch' },
		readOnly: true,
		run: (store, args, context) =>
			args.archived
				? completed('targets', { archived: archivedRecords(store, 'target') })
				: performAction(store, 'list_targets', {}, context),
		print: (reply) => ({
			...(reply.data.archived
				? {
						lines: (reply.data.archived as ReturnType<typeof archivedRecords>).map(({ id }) => [
							id,
							'archived',
						]),
					}
				: {
						facts: { count: (reply.data.targets as unknown[]).length },
						lines: (reply.data.targets as ReturnType<typeof targetList>).map((target) => [
							target.revision === null ? target.targetId : `${target.targetId}@${target.revision}`,
							`capabilities=${cell(target.capabilities)}`,
							`instances=${target.activeInstances}`,
						]),
					}),
		}),
	},
	'target show': {
		action: 'show_target',
		positionals: ['reference'],
		flags: { instance: 'value' },
		readOnly: true,
		run: (store, args, context) =>
			performAction(
				store,
				'show_target',
				{ reference: value(args, 'reference'), instance: value(args, 'instance') },
				context
			),
		print: (reply) => {
			const profile = reply.data.profile as Profile
			const approvals = reply.data.approvals as { plan: string; result: string }
			const instance = reply.data.instance as SlottedInstance | undefined
			return {
				facts: {
					sha256: short(reply.data.sha256),
					ready: profile.readyForLiveExecution,
					instance: instance?.instanceId,
					retired: instance ? Boolean(instance.retired) : undefined,
				},
				lines: [
					...profile.entryPoints.map((entry) => ['entryPoint', entry.name, entry.kind, entry.purpose]),
					['authentication', profile.authentication.kind, profile.authentication.references],
					['capabilities', profile.capabilities],
					['operations', profile.allowedOperations],
					['approvals', `plan=${approvals.plan}`, `result=${approvals.result}`],
					['startup', profile.startup.owner, ...(profile.startup.command ?? [null])],
					['cleanup', profile.cleanup],
					...(profile.reset ? [['reset', profile.reset.owner, ...(profile.reset.command ?? [null])]] : []),
					...profile.tools.map((tool) => [
						'tool',
						tool.name,
						tool.kind,
						tool.version ?? '-',
						tool.reachable ? 'reachable' : 'unreachable',
						tool.purpose,
					]),
					...Object.entries(profile.leases ?? {}).map(([kind, rule]) => [
						'lease',
						kind,
						`per=${rule.per}`,
						rule.required ? 'required' : 'optional',
						`maxSeconds=${rule.maxSeconds ?? '-'}`,
					]),
					...(reply.data.instances as SlottedInstance[]).map((item) => [
						'instance',
						item.instanceId,
						item.environment ?? '-',
						slotsText(item),
					]),
					...(instance ? instanceLines(instance) : []),
				],
			}
		},
	},
	'target instance add': {
		positionals: ['targetId', 'instanceId'],
		flags: {
			entry: 'repeat',
			environment: 'value',
			reference: 'repeat',
			build: 'value',
			slots: { min: 1, max: 100 },
		},
		write: true,
		stdin: true,
		run: (store, args, { actor, stdin, text }) =>
			addInstance(store, actor, {
				targetId: value(args, 'targetId')!,
				instanceId: value(args, 'instanceId')!,
				instance: instanceInput(args, stdin, text),
			}),
		print: (reply) => ({
			facts: { recorded: reply.data.recorded },
			lines: Object.entries(reply.data.entries as Record<string, string>).map(([name, entry]) => [
				'entry',
				name,
				entry,
			]),
		}),
	},
	'target instance replace': {
		action: 'replace_instance',
		positionals: ['targetId', 'instanceId'],
		flags: {
			entry: 'repeat',
			environment: 'value',
			reference: 'repeat',
			build: 'value',
			slots: { min: 1, max: 100 },
		},
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(
				store,
				'replace_instance',
				{
					targetId: value(args, 'targetId'),
					instanceId: value(args, 'instanceId'),
					instance: instanceInput(args, context.stdin, context.text),
				},
				context
			),
		print: (reply) => ({ facts: { instance: reply.data.instanceId, replaced: reply.data.replaced } }),
	},
	'target instance retire': {
		positionals: ['targetId', 'instanceId'],
		write: true,
		run: (store, args, { actor }) =>
			retireInstance(store, actor, {
				targetId: value(args, 'targetId')!,
				instanceId: value(args, 'instanceId')!,
			}),
		print: (reply) => {
			const started = (reply.data.startedRuns ?? []) as string[]
			return {
				facts: { recorded: reply.data.recorded },
				lines: started.length
					? [['warning', `Started runs use this instance: ${started.join(', ')}. Its sandbox may be gone.`]]
					: [],
			}
		},
	},
	'target instance list': {
		positionals: ['targetId'],
		flags: { archived: 'switch' },
		readOnly: true,
		run: (store, args) => {
			const targetId = value(args, 'targetId')!
			if (args.archived)
				return completed(targetId, {
					archived: archivedRecords(store, 'instance').filter(({ id }) => id.startsWith(`${targetId}/`)),
				})
			requireActive(store, { kind: 'target', id: targetId })
			return completed(targetId, { instances: instanceSlots(store, targetId) })
		},
		print: (reply) => ({
			...(reply.data.archived
				? {
						lines: (reply.data.archived as ReturnType<typeof archivedRecords>).map(({ id }) => [
							id,
							'archived',
						]),
					}
				: {
						facts: { count: (reply.data.instances as unknown[]).length },
						lines: (reply.data.instances as SlottedInstance[]).map((instance) => [
							instance.instanceId,
							instance.retired ? 'retired' : 'active',
							instance.environment ?? '-',
							instance.build ? `build=${instance.build}` : '-',
							slotsText(instance),
							{
								preformatted: Object.entries(instance.entries)
									.map(
										([name, entry]) =>
											`${name}=${/[\s,="\\]/.test(entry) ? JSON.stringify(entry) : entry}`
									)
									.join(','),
							},
						]),
					}),
		}),
	},
	'target resource add': {
		positionals: ['targetId', 'instanceId', 'kind', 'resourceId'],
		flags: { reference: 'repeat', facts: 'value' },
		write: true,
		run: (store, args, { actor }) => {
			const references = list(args, 'reference')
			const facts = value(args, 'facts')
			return addResource(store, actor, {
				targetId: value(args, 'targetId')!,
				instanceId: value(args, 'instanceId')!,
				kind: value(args, 'kind')!,
				resourceId: value(args, 'resourceId')!,
				resource: { ...(references ? { references } : {}), ...(facts === undefined ? {} : { facts }) },
			})
		},
		print: (reply) => ({ facts: { recorded: reply.data.recorded } }),
	},
	'target resource retire': {
		positionals: ['targetId', 'instanceId', 'kind', 'resourceId'],
		write: true,
		run: (store, args, { actor }) =>
			retireResource(store, actor, {
				targetId: value(args, 'targetId')!,
				instanceId: value(args, 'instanceId')!,
				kind: value(args, 'kind')!,
				resourceId: value(args, 'resourceId')!,
			}),
		print: (reply) => ({ facts: { recorded: reply.data.recorded } }),
	},
	'target resource list': {
		positionals: ['targetId'],
		readOnly: true,
		run: (store, args) => {
			const targetId = value(args, 'targetId')!
			targetRequest(store, targetId)
			return completed(targetId, { resources: resourceList(store, targetId) })
		},
		print: (reply) => ({
			facts: { count: (reply.data.resources as unknown[]).length },
			lines: (reply.data.resources as ResourceRecord[]).map((resource) => [
				resource.instanceId,
				resource.kind,
				resource.resourceId,
				resource.retired ? 'retired' : 'active',
				resource.references.join(',') || '-',
				resource.facts ?? '-',
			]),
		}),
	},
	'target lease set': {
		positionals: ['targetId', 'kind'],
		flags: { per: ['work', 'tester'], optional: 'switch', 'max-seconds': { min: 1, max: 86400 } },
		required: ['per'],
		write: true,
		run: (store, args, { actor }) => {
			const maxSeconds = integer(args, 'max-seconds')
			return saveLeaseRule(store, actor, {
				targetId: value(args, 'targetId')!,
				kind: value(args, 'kind')!,
				rule: {
					per: value(args, 'per') as 'work' | 'tester',
					required: args.optional !== true,
					...(maxSeconds === undefined ? {} : { maxSeconds }),
				},
			})
		},
		print: (reply) => ({ facts: { revision: reply.data.revision, recorded: reply.data.recorded } }),
	},
	'target lease remove': {
		positionals: ['targetId', 'kind'],
		write: true,
		run: (store, args, { actor }) =>
			saveLeaseRule(store, actor, { targetId: value(args, 'targetId')!, kind: value(args, 'kind')!, rule: null }),
		print: (reply) => ({ facts: { revision: reply.data.revision, recorded: reply.data.recorded } }),
	},
	'plan open': {
		action: 'open_plan',
		positionals: ['planId?'],
		flags: {
			target: 'value',
			objective: 'value',
			source: 'repeat',
			reference: 'repeat',
			title: 'value',
			instructions: 'value',
			mode: planModes,
			build: 'value',
		},
		required: ['target'],
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(
				store,
				'open_plan',
				{
					planId: value(args, 'planId'),
					target: value(args, 'target'),
					request: planRequestInput(args, context.stdin),
				},
				context
			),
		print: (reply) => ({
			facts: {
				planId: reply.data.planId,
				...(reply.data.planIdFrom ? { planIdFrom: reply.data.planIdFrom } : {}),
				target: reply.data.target,
				mode: reply.data.mode,
				recorded: reply.data.recorded,
				plannedFrom: (reply.data.sources as string[]).length
					? (reply.data.sources as string[]).join(', ')
					: 'no source files',
			},
		}),
	},
	'plan archive': recordCommand('plan', 'archive'),
	'plan unarchive': recordCommand('plan', 'unarchive'),
	'plan delete': recordCommand('plan', 'delete'),
	'plan request': {
		action: 'read_plan_request',
		positionals: ['planId'],
		readOnly: true,
		run: (store, args, context) =>
			performAction(store, 'read_plan_request', { planId: value(args, 'planId') }, context),
		print: (reply) => {
			const data = reply.data as ReturnType<typeof showPlanRequest>['data'] & {
				target: string
				objective: string
				title?: string
				references: string[]
				requirements: Plan['requirements']
				sourceContext: Array<{ uri: string; content: string }>
				context: { sources: string[]; instructions?: string }
				tools: PlanTool[]
				observeFrom: ObserveValue[]
				capabilities: string[]
				allowedOperations: string[]
				data: { kind: string; policy: string | null }
			}
			return {
				facts: { target: data.target, mode: data.mode, build: data.build, data: data.data.kind },
				lines: [
					...(data.data.policy ? [['data policy', data.data.policy]] : []),
					['objective', data.objective],
					...(data.title ? [['title', data.title]] : []),
					...data.references.map((reference) => ['reference', reference]),
					...data.requirements.map((requirement) => [requirement.id, requirement.text, requirement.source]),
					...data.context.sources.map((source) => ['source', source]),
					...(data.context.instructions ? [['instructions', data.context.instructions]] : []),
					...data.sourceContext.map((context) => ['context', context.uri, context.content]),
					...data.tools.map((tool) => ['tool', tool.name, tool.kind, tool.purpose]),
					...data.observeFrom.map((item) => ['observeFrom', item.value, item.reading, item.tool]),
					['capabilities', data.capabilities],
					['operations', data.allowedOperations],
				],
			}
		},
	},
	'plan save': {
		action: 'save_plan',
		positionals: ['planId'],
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(store, 'save_plan', { planId: value(args, 'planId'), candidate: context.stdin() }, context),
		print: (reply) => ({ facts: { sha256: short(reply.data.sha256) } }),
	},
	'plan mode': {
		positionals: ['planId', 'mode'],
		flags: { rationale: 'value' },
		required: ['rationale'],
		write: true,
		run: (store, args, { actor }) =>
			setPlanMode(store, actor, {
				planId: value(args, 'planId')!,
				mode: value(args, 'mode')!,
				rationale: value(args, 'rationale')!,
			}),
		print: (reply) => ({
			facts: { mode: reply.data.mode, previous: reply.data.previous, recorded: reply.data.recorded },
			lines: editEffects(reply),
		}),
	},
	'plan promote': {
		positionals: ['reference'],
		flags: { run: 'value', build: 'value', rationale: 'value' },
		required: ['build', 'rationale'],
		write: true,
		run: (store, args, { actor }) =>
			promotePlan(store, actor, {
				reference: value(args, 'reference')!,
				runId: value(args, 'run'),
				build: value(args, 'build')!,
				rationale: value(args, 'rationale')!,
			}),
		print: (reply) => ({
			facts: {
				build: reply.data.build,
				run: reply.data.runId,
				exploration: reply.data.explorationId,
				tests: reply.data.tests,
				recorded: reply.data.recorded,
			},
		}),
	},
	'plan promotions': {
		positionals: ['planId'],
		readOnly: true,
		run: (store, args) =>
			completed(value(args, 'planId')!, { promotions: planPromotions(store, value(args, 'planId')!) }),
		print: (reply) => ({
			lines: (reply.data.promotions as ReturnType<typeof planPromotions>).map((item) => [
				`${item.planId}@${item.revision}`,
				`source=${item.sourceRevision}`,
				`build=${item.build}`,
				`basis=${item.basis}`,
				...(item.runId === null
					? [`exploration=${item.explorationId}`, `rules=${short(item.rulesSha256)}`]
					: [`run=${item.runId}`, `sha256=${short(item.resultSha256)}`]),
				`accepted=${item.accepted}`,
				`tests=${item.tests.join(',')}`,
				`actor=${item.actor}`,
				item.at,
				item.rationale,
			]),
		}),
	},
	'plan show': {
		positionals: ['reference'],
		flags: { tests: 'list', fields: 'list', gaps: ['open', 'all'] },
		readOnly: true,
		run: (store, args) => showPlan(store, args),
		print: printPlan,
	},
	'plan list': {
		positionals: [],
		flags: {
			'needs-decision': 'switch',
			'awaiting-approval': 'switch',
			blocked: 'switch',
			'waits-on': roles,
			archived: 'switch',
		},
		readOnly: true,
		run: (store, args) => {
			if (args.archived) return completed('plans', { archived: archivedRecords(store, 'plan') })
			const waitsOn = value(args, 'waits-on')
			const plans = planList(store).filter(
				(plan) =>
					(!args['needs-decision'] || plan.openBlockingGaps.length > 0) &&
					(!args['awaiting-approval'] || plan.approval === 'pending') &&
					(!args.blocked || plan.blocked.length > 0) &&
					(waitsOn === undefined || plan.loop.waitsOn === waitsOn)
			)
			return completed('plans', { plans })
		},
		print: (reply) => ({
			...(reply.data.archived
				? {
						lines: (reply.data.archived as ReturnType<typeof archivedRecords>).map(({ id }) => [
							id,
							'archived',
						]),
					}
				: {
						facts: { count: (reply.data.plans as unknown[]).length },
						lines: (reply.data.plans as ReturnType<typeof planList>).map((plan) =>
							plan.status === 'requested'
								? [
										plan.planId,
										'status=requested',
										`state=${plan.loop.state}`,
										`waitsOn=${plan.loop.waitsOn}`,
									]
								: [
										`${plan.planId}@${plan.revision}`,
										`gaps=${cell(plan.openBlockingGaps)}`,
										`approval=${plan.approval}`,
										`blocked=${cell(plan.blocked.map((block) => `${block.testId}<-${block.dependency}: ${block.cause}`))}`,
										`state=${plan.loop.state}`,
										`waitsOn=${plan.loop.waitsOn}`,
									]
						),
					}),
		}),
	},
	'plan diff': {
		positionals: ['planId', 'from', 'to'],
		readOnly: true,
		run: (store, args) =>
			diffPlan(store, { planId: value(args, 'planId')!, from: value(args, 'from')!, to: value(args, 'to')! }),
		print: (reply) => {
			const patch = reply.data.patch as Array<{ op: string; path: string; value?: unknown }>
			return {
				facts: { operations: patch.length },
				lines: [
					...(reply.data.changes as string[]).map((change) => ['change', change]),
					...patch.map((operation) =>
						operation.op === 'remove'
							? [operation.op, operation.path]
							: [operation.op, operation.path, JSON.stringify(operation.value)]
					),
				],
			}
		},
	},
	'scope drop': {
		positionals: ['planId', 'requirementId'],
		flags: { source: 'value', rationale: 'value' },
		required: ['source', 'rationale'],
		write: true,
		run: (store, args, { actor }) =>
			scopeDrop(store, actor, {
				planId: value(args, 'planId')!,
				requirementId: value(args, 'requirementId')!,
				source: value(args, 'source')!,
				rationale: value(args, 'rationale')!,
			}),
		print: (reply) => ({ facts: { recorded: reply.data.recorded ?? true } }),
	},
	'gap answer': {
		action: 'answer_gap',
		positionals: ['planId', 'gapId'],
		flags: { kind: decisionKinds, value: 'value', source: 'value', rationale: 'value', 'expect-sha': 'value' },
		required: ['kind', 'value', 'rationale'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'answer_gap',
				{
					planId: value(args, 'planId'),
					gapId: value(args, 'gapId'),
					kind: value(args, 'kind'),
					value: value(args, 'value'),
					source: value(args, 'source'),
					rationale: value(args, 'rationale'),
					expectSha256: value(args, 'expect-sha'),
				},
				context
			),
		print: (reply) => {
			const adopted = reply.data.adopted as { runId: string; revision: number; edit: string } | undefined
			return {
				facts: {
					decision: reply.data.decisionId,
					answer: reply.data.answerId,
					gap: reply.data.gapId,
					from: adopted?.runId,
					revision: adopted?.revision,
					edit: adopted?.edit,
				},
			}
		},
	},
	'plan pending': {
		action: 'read_pending',
		positionals: ['planId'],
		readOnly: true,
		run: (store, args, context) => performAction(store, 'read_pending', { planId: value(args, 'planId') }, context),
		print: (reply) => {
			const data = reply.data as ReturnType<typeof showPending>['data'] & {
				decisions: Plan['decisions']
				gaps: Plan['gaps']
				tests: Plan['tests']
			}
			return {
				facts: { sha256: short(data.sha256), decisions: data.decisions.length },
				lines: [
					...data.decisions.map((decision) => [
						decision.id,
						decision.gapId,
						decision.kind,
						decision.value,
						decision.rationale,
					]),
					...data.gaps.map((gap) => [gap.id, gap.severity, gap.status, gap.question]),
					...data.tests.flatMap(testLines),
				],
			}
		},
	},
	'plan revise': {
		action: 'revise_plan',
		positionals: ['planId'],
		flags: { 'expect-sha': 'value' },
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(
				store,
				'revise_plan',
				{ planId: value(args, 'planId'), delta: context.stdin(), expectSha256: value(args, 'expect-sha') },
				context
			),
		print: (reply) => ({ facts: { sha256: short(reply.data.sha256) } }),
	},
	'plan edit': {
		action: 'edit_plan',
		positionals: ['reference'],
		flags: { patch: 'switch', 'expect-sha': 'value', rationale: 'value' },
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(
				store,
				'edit_plan',
				{
					reference: value(args, 'reference'),
					rationale: value(args, 'rationale'),
					expectSha256: value(args, 'expect-sha'),
					...(args.patch ? { patch: context.stdin() } : { candidate: context.stdin() }),
				},
				context
			),
		print: (reply) => ({
			facts: { sha256: short(reply.data.sha256), edit: reply.data.edit, removed: reply.data.removed },
			lines: editEffects(reply),
		}),
	},
	'plan adopt-gaps': {
		positionals: ['reference'],
		flags: { run: 'value', gaps: 'list', 'expect-sha': 'value' },
		required: ['run'],
		write: true,
		run: (store, args, { actor }) =>
			adoptGaps(store, actor, {
				reference: value(args, 'reference')!,
				runId: value(args, 'run')!,
				gapIds: list(args, 'gaps'),
				expectSha256: value(args, 'expect-sha'),
			}),
		print: (reply) => ({
			facts: { sha256: short(reply.data.sha256), edit: reply.data.edit, adopted: reply.data.adopted },
		}),
	},
	'plan approve': verdictCommand('reference', (store, actor, reference, rationale, expectSha256) =>
		approvePlan(store, actor, { reference, rationale, expectSha256 })
	),
	'plan reject': verdictCommand('reference', (store, actor, reference, rationale, expectSha256) =>
		rejectPlan(store, actor, { reference, rationale, expectSha256 })
	),
	'run gate': {
		positionals: ['reference'],
		flags: { tests: 'list', build: 'value', instance: 'value', partial: partialModes, 'retest-of': 'value' },
		required: ['build'],
		readOnly: true,
		run: (store, args) =>
			gate(store, {
				reference: value(args, 'reference')!,
				tests: list(args, 'tests'),
				build: value(args, 'build')!,
				instance: value(args, 'instance'),
				partial: value(args, 'partial'),
				retestOf: value(args, 'retest-of') ?? null,
			}).reply,
		print: (reply) => ({
			facts: { sha256: short(reply.data.sha256), tests: reply.data.tests },
			lines: leftOutLines(reply),
		}),
	},
	'run begin': {
		action: 'begin_run',
		positionals: ['runId', 'reference'],
		flags: {
			tests: 'list',
			build: 'value',
			instance: 'value',
			partial: partialModes,
			'on-new-blocker': newBlockerPolicies,
			timeout: { min: 1, max: 3600 },
			'retest-of': 'value',
		},
		required: ['build'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'begin_run',
				{
					runId: value(args, 'runId'),
					reference: value(args, 'reference'),
					build: value(args, 'build'),
					instance: value(args, 'instance'),
					partial: value(args, 'partial'),
					tests: list(args, 'tests'),
					onNewBlocker: value(args, 'on-new-blocker'),
					timeoutSeconds: integer(args, 'timeout'),
					retestOf: value(args, 'retest-of'),
				},
				context
			),
		print: (reply) => ({
			facts: {
				instance: reply.data.instanceId,
				tests: reply.data.tests,
				startedAt: reply.data.startedAt,
				toolSession: reply.data.toolSession,
				deadlineSeconds: reply.data.deadlineSeconds,
				deadline: reply.data.deadline,
				evidenceDirectory: reply.data.evidenceDirectory,
			},
			lines: [...leftOutLines(reply), ...rejectionRows(reply)],
		}),
	},
	'run permanent': {
		positionals: ['runId', 'planId'],
		flags: { build: 'value', instance: 'value', promotion: 'value', timeout: { min: 1, max: 3600 } },
		required: ['build'],
		write: true,
		run: (store, args, { actor }) =>
			beginPermanentRun(store, actor, {
				runId: value(args, 'runId')!,
				planId: value(args, 'planId')!,
				build: value(args, 'build')!,
				instance: value(args, 'instance'),
				promotion: value(args, 'promotion'),
				timeoutSeconds: integer(args, 'timeout'),
			}),
		print: (reply) => ({
			facts: {
				plan: reply.data.plan,
				build: reply.data.build,
				instance: reply.data.instanceId,
				tests: reply.data.tests,
				startedAt: reply.data.startedAt,
				toolSession: reply.data.toolSession,
				deadlineSeconds: reply.data.deadlineSeconds,
				deadline: reply.data.deadline,
				evidenceDirectory: reply.data.evidenceDirectory,
			},
			lines: leftOutLines(reply),
		}),
	},
	'run check': {
		positionals: ['runId', 'testId', 'assertionId'],
		flags: {
			result: assertionResults,
			observed: 'value',
			'observed-file': 'value',
			absent: 'switch',
			request: 'value',
			reason: 'value',
			evidence: 'repeat',
		},
		write: true,
		...actionCommand('record_check', (args, context) => ({
			runId: value(args, 'runId'),
			testId: value(args, 'testId'),
			assertionId: value(args, 'assertionId'),
			result: value(args, 'result'),
			request: value(args, 'request'),
			reason: value(args, 'reason'),
			observed: observedValue(args),
			absent: Boolean(args['absent']),
			evidence: evidence(args, context),
		})),
		print: (reply) => ({
			facts: {
				[[reply.data.testId, reply.data.stepId, reply.data.assertionId].filter(Boolean).join('.')]:
					reply.data.result,
			},
			lines: [
				...(reply.data.reason ? [['reason', reply.data.reason]] : []),
				...(reply.data.evidenceIds as string[]).map((id) => [id, 'evidence']),
			],
		}),
	},
	'run close': {
		positionals: ['runId', 'testId'],
		flags: { step: 'value', outcome: closeOutcomes, cause: closeCauses, reason: 'value', evidence: 'repeat' },
		write: true,
		...actionCommand('close_test', (args, context) => ({
			runId: value(args, 'runId'),
			testId: value(args, 'testId'),
			stepId: value(args, 'step'),
			outcome: value(args, 'outcome'),
			cause: value(args, 'cause'),
			reason: value(args, 'reason'),
			evidence: evidence(args, context),
		})),
		print: (reply) => ({
			facts: { [[reply.data.testId, reply.data.stepId].filter(Boolean).join('.')]: reply.data.outcome },
			lines: reply.data.reason ? [['reason', reply.data.reason]] : [],
		}),
	},
	'run finding': {
		action: 'record_finding',
		positionals: ['runId'],
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(store, 'record_finding', { runId: value(args, 'runId'), finding: context.stdin() }, context),
		print: (reply) => ({ facts: { finding: reply.data.findingId, tests: reply.data.testIds } }),
	},
	'run gap': {
		action: 'record_gap',
		positionals: ['runId'],
		write: true,
		stdin: true,
		run: (store, args, context) =>
			performAction(store, 'record_gap', { runId: value(args, 'runId'), gap: context.stdin() }, context),
		print: (reply) => ({ facts: { gap: reply.data.gapId } }),
	},
	'run finish': {
		action: 'finish_run',
		positionals: ['runId'],
		flags: {
			completion: completions,
			cause: interruptCauses,
			reason: 'value',
			cleanup: cleanupStatuses,
			'cleanup-reason': 'value',
		},
		required: ['completion', 'cleanup', 'cleanup-reason'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'finish_run',
				{
					runId: value(args, 'runId'),
					completion: value(args, 'completion'),
					cause: value(args, 'cause'),
					reason: value(args, 'reason'),
					cleanup: value(args, 'cleanup'),
					cleanupReason: value(args, 'cleanup-reason'),
				},
				context
			),
		print: (reply) => ({
			facts: {
				completion: reply.data.completion,
				coverage: reply.data.coverage,
				sha256: short(reply.data.sha256),
			},
			lines: Object.entries(reply.data.counts as Record<string, number>),
		}),
	},
	'run resume': {
		action: 'resume_run',
		positionals: ['runId'],
		flags: { error: 'list', reason: 'value' },
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'resume_run',
				{
					runId: value(args, 'runId'),
					error: list(args, 'error'),
					reason: value(args, 'reason'),
				},
				context
			),
		print: (reply) => {
			if (reply.status !== 'completed') return {}
			const data = reply.data as {
				attempt: number
				toolSession: string
				deadline: string
				evidenceDirectory: string
				closed: string[]
				tests: Array<{ testId: string; warning: string; assertions: Plan['tests'][number]['assertions'] }>
			}
			return {
				facts: {
					attempt: data.attempt,
					toolSession: data.toolSession,
					deadline: data.deadline,
					evidenceDirectory: data.evidenceDirectory,
				},
				lines: [
					...rejectionRows(reply),
					...data.closed.map((id) => [id, 'error']),
					...data.tests.flatMap((test) => [
						[test.testId, 'unclosed', test.warning],
						...test.assertions.map((assertion) => [
							`${test.testId}.${assertion.id}`,
							assertion.checkKind,
							assertion.check,
						]),
					]),
				],
			}
		},
	},
	'run show': {
		action: 'read_run',
		positionals: ['runId'],
		flags: { tests: 'list', gate: 'switch', 'include-plan': 'switch' },
		readOnly: true,
		run: (store, args, context) =>
			performAction(
				store,
				'read_run',
				{
					runId: value(args, 'runId'),
					tests: list(args, 'tests'),
					gate: Boolean(args.gate),
					includePlan: Boolean(args['include-plan']),
				},
				context
			),
		print: (reply) => {
			const detail = reply.data as ReturnType<typeof runDetail>
			return {
				facts: {
					state: detail.state,
					gate: (reply.data.gate as { state: string } | undefined)?.state,
					unverified:
						(reply.data.gate as { unverified?: string[] } | undefined)?.unverified?.join(',') || undefined,
					judgedByAgent: (reply.data.gate as { judgedByAgent?: number } | undefined)?.judgedByAgent,
					mode: detail.request.permanent ? 'permanent' : undefined,
					data: detail.data.kind,
					plan: `${detail.planId}@${detail.revision}`,
					build: detail.build,
					instance: detail.instance.instanceId,
					completion: detail.result?.completion,
					cause: detail.result?.completionCause ?? undefined,
					coverage: detail.result?.coverage.status,
					acceptance: detail.result?.acceptance,
				},
				lines: [
					...gateReasonLines(reply.data.gate as GateReason | undefined, detail.planId),
					...detail.recordChanges.map(({ at, command }) => ['record changed during run', at, command]),
					...(detail.data.policy ? [[`data policy: ${detail.data.policy}`]] : []),
					[
						'time',
						`deadline=${detail.clock.deadline}`,
						`elapsed=${detail.clock.elapsedSeconds}s`,
						`remaining=${detail.clock.remainingSeconds}s`,
					],
					...detail.tests.flatMap((test) => [
						[
							test.testId,
							test.outcome ?? 'open',
							test.title,
							...(test.cause ? [`cause=${test.cause}`] : []),
							...(test.reason ? [test.reason] : []),
						],
						...test.assertions.map((assertion) => [
							[test.testId, assertion.stepId, assertion.assertionId].filter(Boolean).join('.'),
							assertion.result ?? 'unchecked',
							assertion.observed ?? assertion.check,
							...(assertion.reason ? [assertion.reason] : []),
						]),
					]),
					...detail.findings.map((finding) => [
						finding.id,
						finding.type,
						finding.severity,
						finding.assertionIds,
						finding.title,
					]),
					...detail.retest.map((item) => [
						`${item.runId}/${item.findingId}`,
						'retest',
						item.verdict,
						item.testIds,
						item.title,
					]),
					...detail.newGaps.map((gap) => [gap.id, gap.severity, gap.status, gap.question]),
					...decisionLines(detail.result?.latestDecision),
				],
			}
		},
	},
	'run list': {
		positionals: [],
		flags: { plan: 'value', build: 'value' },
		readOnly: true,
		run: (store, args) =>
			completed('runs', { runs: runList(store, { planId: value(args, 'plan'), build: value(args, 'build') }) }),
		print: (reply) => ({
			facts: { count: (reply.data.runs as unknown[]).length },
			lines: (reply.data.runs as ReturnType<typeof runList>).map((run) => [
				run.runId,
				`${run.planId}@${run.revision}`,
				run.build,
				run.instanceId,
				run.state,
				run.completion,
				run.coverage,
				run.acceptance,
			]),
		}),
	},
	'finding list': {
		positionals: [],
		flags: { plan: 'value', open: 'switch' },
		readOnly: true,
		run: (store, args) =>
			completed('findings', {
				findings: findingList(store, { planId: value(args, 'plan'), open: Boolean(args.open) }),
			}),
		print: (reply) => ({
			facts: { count: (reply.data.findings as unknown[]).length },
			lines: (reply.data.findings as ReturnType<typeof findingList>).map((finding) => [
				`${finding.runId}/${finding.findingId}`,
				`${finding.planId}@${finding.revision}`,
				finding.build,
				finding.instanceId,
				finding.type,
				finding.severity,
				finding.testIds,
				Object.entries(finding.metadata)
					.map(([key, field]) => `${key}=${field}`)
					.join('; ') || null,
				finding.title,
			]),
		}),
	},
	'result accept': verdictCommand('runId', (store, actor, runId, rationale, expectSha256) =>
		acceptResult(store, actor, { runId, rationale, expectSha256 })
	),
	'result reject': verdictCommand('runId', (store, actor, runId, rationale, expectSha256) =>
		rejectResult(store, actor, { runId, rationale, expectSha256 })
	),
	'evidence get': {
		positionals: ['evidenceId'],
		flags: { out: 'value' },
		required: ['out'],
		readOnly: true,
		run: (store, args) => {
			const evidence = evidenceBytes(store, value(args, 'evidenceId')!)
			const out = writeOutput(store, value(args, 'out')!, evidence.bytes)
			const { bytes, ...data } = evidence
			return completed(evidence.id, { ...data, out })
		},
		print: (reply) => ({ facts: { out: reply.data.out, size: reply.data.size, mediaType: reply.data.mediaType } }),
	},
	'export plan': exportCommand('reference', formats, exportPlan),
	'export run': exportCommand('runId', runFormats, exportRun),
	'export exploration': exportCommand('explorationId', explorationFormats, exportExploration),
	'claim list': {
		positionals: ['planId'],
		flags: { all: 'switch' },
		readOnly: true,
		run: (store, args) => {
			const planId = value(args, 'planId')!
			planRequest(store, planId)
			const claims = planClaims(store, planId).filter((claim) => args.all === true || claim.open)
			return completed(planId, { claims })
		},
		print: (reply) => {
			const claims = reply.data.claims as Claim[]
			return {
				facts: { claims: claims.length },
				lines: claims.map((claim) => [
					claim.id,
					claim.state,
					claim.severity,
					`${claim.explorationId}@${claim.build}`,
					claim.title,
					`expected=${claim.expected}`,
					`actual=${claim.actual}`,
					...(claim.latestRetest === 'disputed' ? ['retest=disputed'] : []),
					...(claim.fix ? [`fix=${claim.fix.workId}:${claim.fix.state}`] : []),
				]),
			}
		},
	},
	'claim handoff': {
		positionals: ['planId', 'claimIds...'],
		write: true,
		run: (store, args, { actor }) =>
			requestFactoryFix(store, actor, { planId: value(args, 'planId')!, claimIds: args.claimIds as string[] }),
		print: workLines,
	},
	'claim accept': claimCommand('approved'),
	'claim reject': claimCommand('rejected'),
	harvest: {
		positionals: ['explorationId'],
		flags: { observations: 'switch' },
		write: true,
		run: (store, args, { actor }) =>
			harvestExploration(store, actor, {
				explorationId: value(args, 'explorationId')!,
				observations: args.observations === true,
			}),
		print: (reply) => ({
			facts: {
				tests: reply.data.tests,
				attached: (reply.data.attached as Array<{ test: string; rule: string }>).map(
					(item) => `${item.test}:${item.rule}`
				),
				rules_with_tests: `${reply.data.rulesWithTests}/${reply.data.rules}`,
				skipped: reply.data.skipped || undefined,
				edit: reply.data.edit,
			},
		}),
	},
	setup: {
		positionals: [],
		flags: {
			url: 'value',
			entry: 'repeat',
			target: 'value',
			instance: 'value',
			operations: 'list',
			environment: 'value',
			build: 'value',
			correct: 'switch',
			reset: 'value',
			data: 'value',
			policy: 'value',
			'policy-file': 'value',
			cleanup: 'value',
			'hook-timeout': { min: 1, max: 3600 },
			'reset-per-test': 'value',
		},
		write: true,
		...actionCommand('setup', (args) => ({
			url: value(args, 'url'),
			entries: entriesOf(args),
			targetId: value(args, 'target'),
			instanceId: value(args, 'instance'),
			operations: list(args, 'operations'),
			environment: value(args, 'environment'),
			build: value(args, 'build'),
			correct: args.correct === true,
			reset: value(args, 'reset'),
			data: value(args, 'data'),
			policy: value(args, 'policy'),
			policyFile: value(args, 'policy-file'),
			cleanup: value(args, 'cleanup'),
			hookTimeout: integer(args, 'hook-timeout'),
			resetPerTest: value(args, 'reset-per-test'),
		})),
		print: (reply) => ({
			facts: {
				revision: reply.data.revision,
				instance: reply.data.instanceId,
				capabilities: reply.data.capabilities,
				operations: reply.data.allowedOperations,
				profile_ready: reply.data.ready,
				instance_reachable: reply.data.instanceReachable ?? 'not checked',
			},
			lines: reply.data.next ? [[reply.data.next]] : [],
		}),
	},
	test: {
		positionals: ['planId'],
		flags: {
			build: 'value',
			mode: testModes,
			level: levelNames,
			explorers: { min: 1, max: 10 },
			minutes: { min: 1, max: 240 },
			instance: 'value',
			allow: 'repeat',
			'claude-arg': 'repeat',
			timeout: { min: 60, max: 7200 },
			objective: 'value',
			target: 'value',
			source: 'repeat',
			instructions: 'value',
			since: 'value',
			until: 'value',
			scope: 'list',
			url: 'value',
			entry: 'repeat',
			reset: 'value',
			data: 'value',
			policy: 'value',
			'policy-file': 'value',
			cleanup: 'value',
			'hook-timeout': { min: 1, max: 3600 },
			repo: 'value',
			session: 'switch',
		},
		write: true,
		...actionCommand(
			'start_test',
			(args) => ({
				planId: value(args, 'planId'),
				build: value(args, 'build'),
				mode: value(args, 'mode'),
				level: value(args, 'level'),
				instance: value(args, 'instance'),
				objective: value(args, 'objective'),
				target: value(args, 'target'),
				instructions: value(args, 'instructions'),
				since: value(args, 'since'),
				until: value(args, 'until'),
				url: value(args, 'url'),
				entries: entriesOf(args),
				reset: value(args, 'reset'),
				data: value(args, 'data'),
				policy: value(args, 'policy'),
				cleanup: value(args, 'cleanup'),
				repo: value(args, 'repo'),
				explorers: integer(args, 'explorers'),
				minutes: integer(args, 'minutes'),
				timeoutSeconds: integer(args, 'timeout'),
				sources: list(args, 'source'),
				scope: list(args, 'scope'),
				policyFile: value(args, 'policy-file'),
				hookTimeout: integer(args, 'hook-timeout'),
			}),
			(args) => ({
				allow: list(args, 'allow') ?? [],
				claudeArgs: list(args, 'claude-arg') ?? [],
				session: Boolean(args.session),
			})
		),
		print: (reply) => {
			const run = reply.data.run as { runId: string; tests: string[] } | null
			return {
				facts: {
					plan: reply.data.planId,
					build: reply.data.build,
					mode: reply.data.mode,
					level: reply.data.level,
					explorers: reply.data.explorers,
					model: reply.data.model ?? undefined,
					verifier: reply.data.verifier,
					path: reply.data.path === 'session' ? 'session' : undefined,
					work: reply.data.workId,
					runner: reply.data.runner ?? undefined,
					run: run?.runId,
					tests: run?.tests,
				},
				lines: [
					...(reply.data.storedTests ? [['stored_tests', reply.data.storedTests]] : []),
					...(reply.data.checkSkipped as string[]).map((line) => ['check_skipped', line]),
					...(reply.data.next as string[]).map((line) => ['next', line]),
				],
			}
		},
	},
	'explore open': {
		positionals: ['planId'],
		flags: { build: 'value', instance: 'value', mode: explorationModes },
		required: ['build'],
		write: true,
		prepare: (args, { actor }) => {
			const input = validate('exploration', {
				planId: value(args, 'planId'),
				build: value(args, 'build')?.trim(),
				instance: value(args, 'instance'),
				mode: value(args, 'mode'),
			})
			return (store) => openExploration(store, actor, input)
		},
		print: (reply) => ({
			facts: { plan: reply.data.planId, build: reply.data.build, instance: reply.data.instanceId },
			lines: (reply.data.next as string[]).map((line) => ['next', line]),
		}),
	},
	'explore start': {
		positionals: ['planId'],
		flags: {
			build: 'value',
			level: levelNames,
			explorers: { min: 1, max: 10 },
			minutes: { min: 1, max: 240 },
			instance: 'value',
			mode: explorationModes,
			since: 'value',
			until: 'value',
			repo: 'value',
			allow: 'repeat',
			'claude-arg': 'repeat',
			timeout: { min: 60, max: 7200 },
		},
		required: ['build'],
		write: true,
		prepare: (args, { actor, env }) => {
			const input = validate('exploration', {
				planId: value(args, 'planId'),
				build: value(args, 'build')?.trim(),
				instance: value(args, 'instance'),
				mode: value(args, 'mode'),
				level: value(args, 'level'),
				explorers: integer(args, 'explorers'),
				minutes: integer(args, 'minutes'),
				since: value(args, 'since'),
				until: value(args, 'until'),
				repo: value(args, 'repo'),
				timeoutSeconds: integer(args, 'timeout'),
			})
			return (store) =>
				startExploration(
					store,
					actor,
					{
						...input,
						allow: list(args, 'allow') ?? [],
						claudeArgs: list(args, 'claude-arg') ?? [],
					},
					env
				)
		},
		print: (reply) => ({
			facts: {
				plan: reply.data.planId,
				build: reply.data.build,
				level: reply.data.level,
				explorers: reply.data.explorers,
				model: reply.data.model,
				verifier: reply.data.verifier,
				work: reply.data.workId,
				runner: reply.data.runner ?? undefined,
			},
			lines: (reply.data.next as string[]).map((line) => ['next', line]),
		}),
	},
	'explore follow': {
		action: 'follow_test',
		positionals: ['explorationId'],
		flags: { allow: 'repeat', 'claude-arg': 'repeat', timeout: { min: 60, max: 7200 } },
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'follow_test',
				{
					explorationId: value(args, 'explorationId'),
					timeoutSeconds: integer(args, 'timeout'),
				},
				{ ...context, launch: { allow: list(args, 'allow') ?? [], claudeArgs: list(args, 'claude-arg') ?? [] } }
			),
		print: (reply) => ({
			facts: {
				plan: reply.data.planId,
				build: reply.data.build,
				answers: reply.data.answers,
				followSeconds: reply.data.followSeconds,
				work: reply.data.workId,
				runner: reply.data.runner ?? undefined,
			},
			lines: (reply.data.next as string[]).map((line) => ['next', line]),
		}),
	},
	'explore next': {
		action: 'next_tester_steps',
		positionals: ['explorationId'],
		write: true,
		run: (store, args, context) =>
			performAction(store, 'next_tester_steps', { explorationId: value(args, 'explorationId') }, context),
		print: (reply) => ({
			lines: ((reply.data.actions ?? []) as Array<{ line: string }>).map((item) => [item.line]),
		}),
	},
	'explore done': {
		action: 'tester_step_done',
		positionals: ['explorationId', 'name', 'step'],
		flags: { agent: 'value', failed: 'value', activity: 'value' },
		write: true,
		check: (args) => {
			requireChoice(value(args, 'step'), doneSteps, 'step')
		},
		run: (store, args, context) =>
			performAction(
				store,
				'tester_step_done',
				{
					explorationId: value(args, 'explorationId'),
					name: value(args, 'name'),
					step: value(args, 'step'),
					agentId: value(args, 'agent'),
					failure: args['failed'] === undefined ? undefined : 'host_error',
					failureDetail: value(args, 'failed'),
					activity: value(args, 'activity'),
				},
				context
			),
		print: (reply) => ({
			facts: {
				name: reply.data.name,
				event: reply.data.event,
				state: reply.data.state,
				saved: reply.data.saved,
				refused: reply.data.refused,
			},
			lines: (reply.data.next as string[]).map((line) => ['next', line]),
		}),
	},
	'explore started': {
		action: 'tester_steps_started',
		positionals: ['explorationId', 'names...'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'tester_steps_started',
				{ explorationId: value(args, 'explorationId'), names: args.names },
				context
			),
		print: (reply) => ({ facts: { started: reply.data.started } }),
	},
	'explore findings': {
		positionals: ['explorationId'],
		write: true,
		run: (store, args, { actor }) => storeExplorationFindings(store, actor, value(args, 'explorationId')!),
		print: (reply) => ({ facts: { run: reply.data.runId ?? '-', reason: reply.data.reason ?? '-' } }),
	},
	'explore pause': {
		action: 'pause_test',
		positionals: ['explorationId'],
		flags: { reason: 'value' },
		required: ['reason'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'pause_test',
				{ explorationId: value(args, 'explorationId'), reason: value(args, 'reason') },
				context
			),
		print: (reply) => ({ facts: { reason: reply.data.reason, waitsOn: reply.data.waitsOn } }),
	},
	'explore stop': {
		positionals: ['explorationId'],
		flags: { explorer: 'value', reason: 'value' },
		write: true,
		run: (store, args, { actor }) =>
			stopExploration(store, actor, {
				explorationId: value(args, 'explorationId')!,
				explorer: value(args, 'explorer'),
				reason: value(args, 'reason'),
			}),
		print: (reply) => ({
			facts: {
				explorer: reply.data.explorer ?? undefined,
				was: reply.data.was,
				reason: reply.data.reason || undefined,
				workFolder: reply.data.workFolder ?? undefined,
				note: reply.data.note,
			},
			lines: [
				...((reply.data.left as number[]) ?? []).map((pid) => ['alive', pid]),
				...(reply.data.next as string[]).map((line) => ['next', line]),
			],
		}),
	},
	'explore permit': {
		positionals: ['explorationId', 'requestId'],
		flags: {
			allow: 'switch',
			'allow-kind': 'switch',
			'allow-tool': 'switch',
			always: 'switch',
			deny: 'switch',
			stop: 'switch',
			reason: 'value',
		},
		write: true,
		check: (args) =>
			requireWellFormed(
				permissionDecisions.filter((name) => args[name] === true).length === 1,
				'Give one of --allow, --allow-kind, --allow-tool, --always, --deny, --stop.'
			),
		run: (store, args, { actor, env }) => {
			requireCondition(
				liveUi(store.workspace),
				'No UI server runs for this folder, so no replicant waits for an answer. Nothing changed.',
				'Run checkmate ui in this folder.'
			)
			const explorationId = value(args, 'explorationId')!
			return decidePermission(
				store,
				actor,
				{
					askerId: explorationId,
					requestId: value(args, 'requestId')!,
					decision: permissionDecisions.find((name) => args[name] === true)!,
					reason: value(args, 'reason'),
				},
				env
			)
		},
		print: (reply) => ({ facts: { request: reply.data.requestId, decision: reply.data.decision } }),
	},
	'explore permissions': {
		positionals: ['explorationId'],
		readOnly: true,
		run: (store, args) => {
			const explorationId = value(args, 'explorationId')!
			return completed(explorationId, { permissions: explorationPermissions(store, explorationId) })
		},
		print: (reply) => ({
			lines: (reply.data.permissions as ReturnType<typeof explorationPermissions>).map((item) => [
				item.id,
				item.decision ? item.decision.text : 'open',
				item.who,
				item.tool,
				inputLine(item.input),
				...(item.rule ? [`rule=${item.rule}`] : []),
			]),
		}),
	},
	'explore show': {
		action: 'test_status',
		positionals: ['explorationId'],
		readOnly: true,
		run: (store, args, context) =>
			performAction(store, 'test_status', { explorationId: value(args, 'explorationId'), report: true }, context),
		print: (reply) => {
			const report = reply.data as ReturnType<typeof explorationReport>
			const status = explorationLines(reply)
			return {
				facts: status.facts,
				lines: [
					...(status.lines ?? []),
					...report.claims.map((claim) => [
						claim.id,
						'claim',
						claim.state,
						claim.severity,
						claim.actors.join(','),
						claim.title,
						...(claim.reason ? [claim.reason] : []),
						...(claim.fix ? [`fix=${claim.fix.workId}:${claim.fix.state}`] : []),
					]),
					...report.questions.map((question) => [
						question.id,
						'question',
						question.answer === null ? 'open' : 'answered',
						question.question,
						...(question.members.length > 1 ? [`members=${question.members.join(',')}`] : []),
					]),
					...report.retests.map((entry) => [
						entry.id,
						'verdict',
						entry.defect,
						entry.result,
						...(entry.saw ? [entry.saw] : []),
					]),
					...report.criteria.map((criterion) => [criterion.id, 'criterion', criterion.text]),
					...report.observationEntries.map((entry) => [entry.id, 'observation', entry.saw ?? '']),
					...report.notes
						.filter((entry) => entry.area !== 'Unchecked')
						.map((entry) => [entry.id, 'note', entry.text]),
					...report.files.map((file) => [file.explorer, 'file', file.phase, file.name, `${file.size} bytes`]),
				],
			}
		},
	},
	'explore status': {
		action: 'test_status',
		positionals: ['explorationId'],
		readOnly: true,
		run: (store, args, context) =>
			performAction(store, 'test_status', { explorationId: value(args, 'explorationId') }, context),
		print: explorationLines,
	},
	'explore wait': {
		positionals: ['explorationId'],
		flags: { timeout: { min: 1, max: 86400 } },
		readOnly: true,
		run: (store, args) => waitExploration(store, value(args, 'explorationId')!, integer(args, 'timeout') ?? 3600),
		print: explorationLines,
	},
	'explore levels': {
		positionals: [],
		readOnly: true,
		run: () => completed('levels', { levels: testLevels }),
		print: (reply) => ({
			lines: Object.entries(reply.data.levels as typeof testLevels).map(([name, level]) => [
				name,
				`explorers=${level.explorers}`,
				`model=${level.model}`,
				`verifier=${level.verifier}`,
				`studySeconds=${level.studySeconds}`,
				`testSeconds=${level.testSeconds}`,
				`followSeconds=${level.followSeconds}`,
			]),
		}),
	},
	'explore log': {
		positionals: ['explorationId'],
		write: true,
		stdin: true,
		run: (store, args, { actor, text, cwd }) =>
			logEntries(store, actor, {
				explorationId: value(args, 'explorationId')!,
				entries: readEntries(text()),
				cwd,
			}),
		print: (reply) => ({
			facts: {
				saved: (reply.data.saved as unknown[]).length,
				refused: (reply.data.refused as unknown[]).length,
			},
			lines: [
				...(reply.data.saved as Array<{ id: string; kind: string }>).map((item) => [
					item.id,
					'saved',
					item.kind,
				]),
				...(reply.data.refused as Array<{ index: number; reason: string }>).map((item) => [
					`[${item.index}]`,
					'refused',
					item.reason,
				]),
			],
		}),
	},
	log: {
		positionals: [],
		readOnly: true,
		flags: { subject: 'value', limit: { min: 1, max: 1000 }, after: { min: 0, max: Number.MAX_SAFE_INTEGER } },
		check: (args) => {
			const subject = value(args, 'subject')
			requireWellFormed(
				subject === undefined || subject === 'inbox' || /^(target|plan|run|chat):./.test(subject),
				`Invalid --subject: ${subject}. Use target:<targetId>, plan:<planId>, run:<runId>, chat:<chatId>, or inbox.`
			)
		},
		run: (store, args) => {
			return completed('log', {
				operations: operationLog(store, {
					display: args.json !== true,
					subject: value(args, 'subject'),
					limit: integer(args, 'limit'),
					after: integer(args, 'after'),
				}),
			})
		},
		print: (reply) => ({
			lines: (reply.data.operations as ReturnType<typeof operationLog>).map((operation) => [
				operation.id,
				operation.at,
				operation.actor,
				operation.command,
				operation.status,
				operation.subjects.map((subject) =>
					subject.startsWith('chat:') ? `/chats/${subject.slice(5)}` : subject
				),
				...rationaleOf(operation.arguments),
				operation.rowid,
			]),
		}),
	},
	cleanup: {
		positionals: ['ownerId'],
		flags: { forget: 'switch' },
		write: true,
		run: (store, args, { actor }) => {
			const id = value(args, 'ownerId')!
			if (args.forget)
				return write(store, { actor, command: 'cleanup forget', subject: id, input: {} }, () => {
					requireCondition(
						owedCleanups(store).some((item) => item.id === id),
						`No cleanup is owed by ${id}.`
					)
					const held = forgetCleanup(store, id)
					const reply = held
						? refused('rejected', id, new Error(`${id}: the debt stays: ${held}`))
						: completed(id, { cleanup: 'forgotten', owner: id })
					return { reply, subjects: [id] }
				})
			const operation = { actor, command: 'cleanup retry', subject: id, input: {} }
			authorizeBeforeEffects(store, operation)
			requireCondition(
				owedCleanups(store).some((item) => item.id === id),
				`No cleanup is owed by ${id}.`,
				'Run checkmate status <planId> to see the owed cleanups.'
			)
			const failures = settleCleanups(store, [id], operation)
			return failures.length
				? refused('rejected', id, new Error(failures.join('. ')))
				: completed(id, { cleanup: 'ran', owner: id })
		},
		print: (reply) => ({
			facts: { owner: reply.data.owner ?? reply.subject, cleanup: reply.data.cleanup ?? 'failed' },
		}),
	},
	'work list': {
		action: 'list_work',
		positionals: [],
		flags: { open: 'switch', service: workServices, subject: 'value' },
		readOnly: true,
		run: (store, args, context) =>
			performAction(
				store,
				'list_work',
				{
					open: args.open === true || undefined,
					service: value(args, 'service'),
					subject: value(args, 'subject'),
				},
				context
			),
		print: (reply) => ({
			facts: { works: (reply.data.work as unknown[]).length },
			lines: (reply.data.work as ReturnType<typeof listWork>).map((row) => [
				row.workId,
				row.type,
				row.subject,
				row.state,
				row.consumer,
				row.expiresAt,
				row.lease === null ? null : `lease=${row.lease}`,
				row.runner === 'stranded' ? `stranded: checkmate work run ${row.workId}` : row.runner,
			]),
		}),
	},
	'work show': {
		action: 'show_work',
		positionals: ['workId'],
		readOnly: true,
		run: (store, args, context) => performAction(store, 'show_work', { workId: value(args, 'workId') }, context),
		print: (reply) => {
			const work = reply.data.work as WorkBody
			const claim = reply.data.claim as { consumer: string; expiresAt: string } | null
			const runner = reply.data.runner as RunnerState | null
			const host = reply.data.hostSession as HostSession | null
			return {
				facts: {
					runner: runner?.state,
					session: host?.state,
					sessionText: host?.text,
					recovery: runner?.state === 'stranded' ? runner.recovery : undefined,
					type: work.type,
					subject: work.subject,
					state: reply.data.state,
					attempt: reply.data.attempt,
					consumer: claim?.consumer,
					expiresAt: claim?.expiresAt,
				},
				lines: [
					...(reply.data.events as WorkEvent[]).map((event) => [
						event.at,
						event.step,
						event.who,
						event.status,
					]),
					...(reply.data.leases as ShownLease[]).map(leaseLine),
				],
			}
		},
	},
	'work next': {
		action: 'next_work',
		positionals: [],
		flags: { service: workServices, type: 'repeat', wait: { min: 0, max: 60 } },
		readOnly: true,
		run: (store, args, context) => {
			const input = { service: value(args, 'service'), types: list(args, 'type') }
			const until = Date.now() + (integer(args, 'wait') ?? 0) * 1000
			for (;;) {
				const reply = performAction(store, 'next_work', input, context)
				if (reply.data.work !== null || Date.now() >= until) return reply
				Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500)
			}
		},
		print: (reply) => {
			const work = reply.data.work as ReturnType<typeof nextWork>
			return { facts: { work: work?.workId ?? 'none', type: work?.type, subject: work?.subject } }
		},
	},
	'work claim': {
		action: 'claim_work',
		positionals: ['workId'],
		flags: { consumer: 'value', kind: consumerKinds, seconds: { min: 1, max: 86400 } },
		required: ['consumer'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'claim_work',
				{
					workId: value(args, 'workId'),
					consumer: value(args, 'consumer'),
					kind: value(args, 'kind') ?? 'external',
					claimSeconds: integer(args, 'seconds'),
				},
				context
			),
		print: (reply) => ({
			facts: { claim: reply.data.claim, expiresAt: reply.data.expiresAt, token: reply.data.token },
		}),
	},
	'work report': {
		action: 'report_work',
		positionals: [],
		flags: { token: 'value', seq: { min: 1, max: Number.MAX_SAFE_INTEGER }, items: 'switch' },
		required: ['seq'],
		write: true,
		run: (store, args, context) => {
			const token = commandToken(args, context.env)
			store.work = () => tokenWork(store, token)
			return performAction(
				store,
				'report_work',
				{ token, seq: integer(args, 'seq'), items: args.items ? context.stdin() : undefined },
				context
			)
		},
		print: (reply) => ({
			facts: {
				claim: reply.data.claim,
				seq: reply.data.seq,
				expiresAt: reply.data.expiresAt,
				recorded: reply.data.recorded,
			},
		}),
	},
	'work finish': {
		action: 'finish_work',
		positionals: [],
		flags: { token: 'value', reply: 'switch' },
		write: true,
		run: (store, args, context) => {
			const token = commandToken(args, context.env)
			store.work = () => tokenWork(store, token)
			return performAction(
				store,
				'finish_work',
				{ token, reply: args.reply ? context.stdin() : undefined },
				context
			)
		},
		print: (reply) => ({ facts: { state: reply.data.state, recorded: reply.data.recorded } }),
	},
	'work fail': {
		action: 'fail_work',
		positionals: [],
		flags: { token: 'value', cause: failCauses, reason: 'repeat' },
		required: ['cause', 'reason'],
		write: true,
		run: (store, args, context) => {
			const token = commandToken(args, context.env)
			store.work = () => tokenWork(store, token)
			return performAction(
				store,
				'fail_work',
				{ token, cause: value(args, 'cause'), reasons: list(args, 'reason') },
				context
			)
		},
		print: (reply) => ({
			facts: {
				state: reply.data.state,
				cause: (reply.data.failure as { cause: string } | undefined)?.cause,
				recorded: reply.data.recorded,
			},
		}),
	},
	'work wait': {
		positionals: ['workId'],
		flags: { timeout: { min: 1, max: 86400 } },
		run: (store, args) => waitWork(store, value(args, 'workId')!, integer(args, 'timeout') ?? 3600),
		print: workLines,
	},
	'qa setup': qaCommand('qa.setup', 'targetId'),
	'qa plan': qaCommand('qa.plan', 'planId'),
	'qa revise': qaCommand('qa.revise', 'planId'),
	'qa execute': qaCommand('qa.execute', 'runId'),
	'factory build': {
		positionals: ['planId'],
		flags: { build: 'value', source: 'value' },
		write: true,
		run: (store, args, { actor }) =>
			requestFactoryBuild(store, actor, {
				planId: value(args, 'planId')!,
				build: value(args, 'build'),
				source: value(args, 'source'),
			}),
		print: workLines,
	},
	'factory fix': {
		positionals: ['planId'],
		write: true,
		run: (store, args, { actor }) => requestFactoryFix(store, actor, { planId: value(args, 'planId')! }),
		print: workLines,
	},
	'work cancel': {
		action: 'cancel_work',
		positionals: ['workId'],
		flags: { reason: 'value' },
		required: ['reason'],
		write: true,
		run: (store, args, context) =>
			performAction(
				store,
				'cancel_work',
				{ workId: value(args, 'workId'), reason: value(args, 'reason') },
				context
			),
		print: (reply) => ({ facts: { state: reply.data.state, recorded: reply.data.recorded } }),
	},
	'work unfence': {
		positionals: ['workId'],
		flags: { reason: 'value' },
		required: ['reason'],
		write: true,
		run: (store, args, { actor }) => unfenceWork(store, actor, value(args, 'workId')!, value(args, 'reason')!),
		print: (reply) => ({ facts: { claims: (reply.data.claims as number[]).join(',') } }),
	},
	'work recover': {
		positionals: [],
		write: true,
		run: (store, _args, { actor }) => {
			write(store, { actor, command: 'work recover', subject: 'work', input: {} }, (id, at) => {
				const settled = settlePending(store, id, at)
				return { reply: completed('work', {}), subjects: [...new Set(settled.flatMap(workSubjects))] }
			})
			settleFences(store)
			const lost = endLostProcesses(store)
			const failures = settleEnded(store)
			const orphanFolders = recoverFolders(store)
			return {
				status: isHeld(lost) || failures.length ? 'operational_error' : 'completed',
				subject: 'work',
				reasons: [...(lost.length ? [lostText(lost)] : []), ...failures],
				data: { lost, cleanupFailures: failures, orphanFolders },
			}
		},
		print: (reply) => ({
			facts: {
				claimsWithProcesses: (reply.data.lost as unknown[]).length,
				cleanupFailures: (reply.data.cleanupFailures as unknown[]).length,
			},
		}),
	},
	'lease request': {
		action: 'lease_resource',
		positionals: [],
		flags: { token: 'value' },
		write: true,
		run: (store, args, context) => {
			const token = commandToken(args, context.env)
			store.work = () => tokenWork(store, token)
			return performAction(store, 'lease_resource', { token }, context)
		},
		print: (reply) => ({
			facts: {
				lease: reply.data.lease,
				position: reply.data.position,
				limitAt: reply.data.limitAt ?? undefined,
				recorded: reply.data.recorded,
			},
			lines: [
				...((reply.data.waitsFor ?? []) as string[]).map((text) => ['waitsFor', text]),
				...((reply.data.leases ?? []) as LeaseGrant['leases']).map((lease) => [
					'lease',
					lease.kind,
					lease.resourceId ?? '-',
					lease.references.join(',') || '-',
					lease.facts ?? '-',
				]),
				...(reply.data.facts ? [['facts', reply.data.facts]] : []),
			],
		}),
	},
	'lease release': {
		action: 'release_resource',
		positionals: [],
		flags: { token: 'value' },
		write: true,
		run: (store, args, context) => {
			const token = commandToken(args, context.env)
			store.work = () => tokenWork(store, token)
			return performAction(store, 'release_resource', { token }, context)
		},
		print: (reply) => ({ facts: { released: reply.data.released, recorded: reply.data.recorded } }),
	},
	'lease list': {
		action: 'list_leases',
		positionals: [],
		readOnly: true,
		run: (store, _args, context) => performAction(store, 'list_leases', {}, context),
		print: (reply) => {
			const board = reply.data as LeaseBoard
			return {
				facts: { held: board.held.length, waiting: board.waiting.length, refused: board.refused.length },
				lines: [
					...board.held.map((lease) => [
						'held',
						lease.workId,
						lease.kind,
						lease.resourceId ?? '-',
						...(lease.session ? [`session=${lease.session}`] : []),
						lease.text,
					]),
					...board.waiting.map((request) => [
						'waiting',
						request.workId,
						`${request.targetId}/${request.instanceId}`,
						`position=${request.position}`,
						request.waitsFor.join(' '),
					]),
					...board.refused.map((lease) => [
						'refused',
						lease.workId,
						`${lease.targetId}/${lease.instanceId}`,
						lease.cause ?? 'refused',
						lease.reasons.join(' '),
					]),
				],
			}
		},
	},
	'services show': {
		positionals: [],
		readOnly: true,
		run: (store) => completed('services', { services: servicesSetting(store), external: externalRoutes(store) }),
		print: (reply) => ({
			lines: (reply.data.external as Array<{ key: string; name: string }>).map((route) => [
				route.key,
				route.name,
				`.checkmate/routes/${route.key}.token`,
			]),
		}),
	},
	'services save': {
		positionals: [],
		write: true,
		stdin: true,
		run: (store, _args, context) => saveServices(store, context.actor, context.stdin()),
		print: (reply) => {
			const tokens = reply.data.tokens as RouteTokens
			return {
				facts: {
					issued: tokens.issued.join(',') || undefined,
					revoked: tokens.revoked.join(',') || undefined,
					failed: tokens.failed.length || undefined,
				},
			}
		},
	},
	query: {
		positionals: ['sql'],
		readOnly: true,
		run: (store, args) => {
			const statement = queryStatement(store, value(args, 'sql')!)
			const columns = statement.columns().map((column) => column.name)
			const rows = readOnly(() => statement.all()).map((row) =>
				Object.fromEntries(
					columns.map((column) => {
						const field = row[column]
						return [column, field instanceof Uint8Array ? `<blob ${field.length} bytes>` : field]
					})
				)
			)
			return completed('query', { columns, rows })
		},
		print: (reply) => {
			const columns = reply.data.columns as string[]
			const rows = reply.data.rows as Array<Record<string, unknown>>
			return {
				facts: { rows: rows.length },
				lines: [columns, ...rows.map((row) => columns.map((name) => row[name]))],
			}
		},
	},
}

const readOnlyReason = 'query is read-only. Use the Checkmate commands to change the record.'
const readPragmas = [
	'table_info',
	'table_xinfo',
	'table_list',
	'index_list',
	'index_info',
	'index_xinfo',
	'foreign_key_list',
	'foreign_key_check',
	'integrity_check',
	'quick_check',
]

function readOnly<T>(read: () => T): T {
	try {
		return read()
	} catch (error) {
		if (isBusy(error) || !(error instanceof Error) || !('errcode' in error)) throw error
		if ([8, 23].includes(Number(error.errcode))) throw new Refusal('prohibited', readOnlyReason)
		throw new Refusal('malformed', `SQL error: ${error.message}`, 'Send one valid SQLite SELECT statement.')
	}
}

function queryStatement(store: Store, sql: string) {
	store.db.setAuthorizer((action, name, argument) =>
		action === constants.SQLITE_PRAGMA && argument !== null && !readPragmas.includes(name!)
			? constants.SQLITE_DENY
			: constants.SQLITE_OK
	)
	const statement = readOnly(() => store.db.prepare(sql))
	requireCondition(statement.columns().length > 0, readOnlyReason)
	const rest = sql.slice(statement.sourceSQL.length)
	requireWellFormed(
		/^(\s|--[^\n]*|\/\*[\s\S]*?\*\/)*$/.test(rest),
		'query runs one SQL statement. Send each statement in its own query.'
	)
	return statement
}

function exportCommand(
	positional: string,
	choices: readonly string[],
	render: (store: Store, subject: string, format: string) => string
): Command {
	return {
		positionals: [positional],
		flags: { format: choices, out: 'value' },
		required: ['format'],
		readOnly: true,
		run: (store, args) => {
			const subject = value(args, positional)!
			const format = value(args, 'format')!
			const content = render(store, subject, format)
			const out = value(args, 'out')
			if (out === undefined) return completed(subject, { format, content })
			return completed(subject, { format, out: writeOutput(store, out, content) })
		},
		print: (reply) => ({ facts: { out: reply.data.out } }),
	}
}

function claimCommand(verdict: 'approved' | 'rejected'): Command {
	return {
		positionals: ['planId', 'claimId'],
		flags: { rationale: 'value' },
		required: ['rationale'],
		write: true,
		run: (store, args, { actor }) =>
			decideClaim(store, actor, {
				planId: value(args, 'planId')!,
				claimId: value(args, 'claimId')!,
				verdict,
				rationale: value(args, 'rationale')!,
			}),
		print: (reply) => ({ facts: { claim: reply.data.claimId, verdict: reply.data.verdict } }),
	}
}

function verdictCommand(
	positional: string,
	decide: (
		store: Store,
		actor: string | undefined,
		subject: string,
		rationale: string,
		expectSha256: string | undefined
	) => Reply
): Command {
	return {
		positionals: [positional],
		flags: { rationale: 'value', 'expect-sha': 'value' },
		required: ['rationale'],
		write: true,
		run: (store, args, { actor }) =>
			decide(store, actor, value(args, positional)!, value(args, 'rationale')!, value(args, 'expect-sha')),
		print: (reply) => ({ facts: { verdict: reply.data.verdict, sha256: short(reply.data.sha256) } }),
	}
}

function showPlan(store: Store, args: Args) {
	const { id, revision } = revisionReference(value(args, 'reference')!, 'plan reference')
	const detail = planDetail(store, id, revision)
	const subject = `${id}@${detail.revision}`
	const tests = list(args, 'tests')
	const fields = list(args, 'fields')
	const gaps = requireChoice(value(args, 'gaps') ?? 'all', ['open', 'all'] as const, 'gaps filter (--gaps)')
	const warnings = dependencyWarnings(detail.plan)
	const warned = warnings.length ? { warnings } : {}
	if (!tests && !fields) {
		const plan = {
			...detail.plan,
			gaps: detail.plan.gaps.filter((gap) => gaps === 'all' || gap.status === 'open'),
		}
		return completed(subject, { ...detail, plan, ...warned })
	}
	for (const test of tests ?? [])
		requireWellFormed(
			detail.plan.tests.some((item) => item.id === test),
			`Unknown test in ${subject}: ${test}`,
			`Use one of: ${detail.plan.tests.map((item) => item.id).join(', ')}.`
		)
	for (const field of fields ?? [])
		requireWellFormed(testFields.includes(field), `Unknown field: ${field}. Use: ${testFields.join(', ')}`)
	const picked = detail.plan.tests
		.filter((test) => !tests || tests.includes(test.id))
		.map((test) =>
			Object.fromEntries([
				['id', test.id],
				...(fields ?? ['readiness', 'capability', 'title']).map((field) => [
					field,
					field === 'assertions'
						? testAssertions(test).map(({ body: _body, ...assertion }) => assertion)
						: test[field as keyof typeof test],
				]),
			])
		)
	return completed(subject, {
		planId: id,
		revision: detail.revision,
		sha256: detail.sha256,
		fields: fields ?? ['readiness', 'capability', 'title'],
		tests: picked,
		...warned,
	})
}

function decisionLines(decision: Approval | null | undefined) {
	return decision ? [['decision', decision.verdict, decision.actor, decision.at, decision.rationale]] : []
}

function rationaleOf(input: unknown) {
	const rationale = (input as { rationale?: unknown } | null)?.rationale
	return typeof rationale === 'string' && rationale ? [rationale] : []
}

function testLines(test: Plan['tests'][number]) {
	return [
		[test.id, test.readiness, test.capability, test.title],
		[test.id, 'body', test.body],
		...(test.steps ?? []).map((step) => [test.id, step.id, step.body]),
		...testAssertions(test).map((assertion) => [
			[test.id, assertion.stepId, assertion.id].filter(Boolean).join('.'),
			assertion.checkKind,
			assertion.check,
		]),
	]
}

// --observed-file reads the value from a file the child wrote with a quoted heredoc: the shell expands nothing.
function observedValue(args: Args) {
	const file = value(args, 'observed-file')
	if (file === undefined) return value(args, 'observed')
	requireWellFormed(
		value(args, 'observed') === undefined,
		'Give either --observed or --observed-file, not both.',
		'Use --observed-file when the value holds a dollar sign or a backtick.'
	)
	return readFileSync(file, 'utf8').replace(/\r?\n$/, '')
}

function printPlan(reply: Reply): Printed {
	const facts = { sha256: short(reply.data.sha256) }
	if (reply.data.fields) {
		const fields = reply.data.fields as string[]
		const tests = reply.data.tests as Array<Record<string, unknown>>
		return {
			facts,
			lines: tests.flatMap((test) => [
				[test.id, ...fields.filter((field) => field !== 'assertions').map((field) => test[field])],
				...(fields.includes('assertions')
					? (test.assertions as ReturnType<typeof testAssertions>).map((assertion) => [
							[test.id, assertion.stepId, assertion.id].filter(Boolean).join('.'),
							assertion.checkKind,
							assertion.check,
						])
					: []),
			]),
		}
	}
	const detail = reply.data as ReturnType<typeof planDetail>
	const { plan } = detail
	const coverage = new Map(plan.coverage.map((row) => [row.requirementId, row.status]))
	return {
		facts: {
			...facts,
			approval: detail.approval.state,
			plannedFrom: detail.plannedFrom.length ? detail.plannedFrom.join(', ') : 'no source files',
			...(detail.latestRevision !== detail.revision ? { latest: detail.latestRevision } : {}),
		},
		lines: [
			...(plan.title ? [['title', plan.title]] : []),
			...(plan.references ?? []).map((reference) => ['reference', reference]),
			...plan.requirements.map((requirement) => {
				const tests = plan.tests
					.filter((test) => test.requirementIds.includes(requirement.id))
					.map((test) => test.id)
				const gaps = plan.gaps.filter((gap) => gap.requirementIds.includes(requirement.id)).map((gap) => gap.id)
				const covering =
					tests.length || gaps.length
						? `tests ${tests.join(',') || 'none'}; gaps ${gaps.join(',') || 'none'}`
						: 'NOT COVERED: no test or gap'
				return [requirement.id, coverage.get(requirement.id), requirement.text, covering]
			}),
			...plan.tests.map((test) => [test.id, test.readiness, test.capability, test.title]),
			...plan.gaps.map((gap) => [gap.id, gap.severity, gap.status, gap.question]),
			...plan.decisions.map((decision) => [
				decision.id,
				decision.gapId,
				decision.kind,
				decision.value,
				decision.rationale,
			]),
			...detail.pendingDecisions.map((decision) => [
				decision.id,
				decision.gapId,
				`pending ${decision.kind}`,
				decision.value,
				decision.rationale,
			]),
			...detail.invalidatedDecisions.map((decision) => [
				decision.id,
				decision.gapId,
				'invalidated by edit',
				decision.revision,
			]),
			...decisionLines(detail.approval.latest),
			...legacyLine(detail.legacyChecks, plan.planId),
		],
	}
}

type GateReason = { unverified: string[] }

// The fix for each soft problem a test can carry. A run with any of them is not green.
const softFixes: Record<string, string> = {
	needs_control: 'add a check with a 2xx expected value and the request that succeeds on the same route',
	needs_split: 'split the test so that each test serves at most three requirements',
	needs_required: 'add a check that leaves each required field empty and names the refusal',
	needs_source_check: 'add a check that reads the changed state from the source',
	needs_input: 'name the input value in the range check',
}

// A run is not green while a check is unverified. Each reason names its checks and the fix for them.
function gateReasonLines(gate: GateReason | undefined, planId: string) {
	if (!gate) return []
	const legacy = gate.unverified.filter((entry) => !/ needs_/.test(entry))
	const lines: string[][] = []
	if (legacy.length)
		lines.push([
			'reason',
			`deterministic checks without an expected value: ${legacy.join(' ')}`,
			`revise with: checkmate qa revise ${planId}`,
		])
	for (const [reason, fix] of Object.entries(softFixes)) {
		const named = gate.unverified.filter((entry) => entry.endsWith(` ${reason}`))
		if (named.length)
			lines.push([
				'reason',
				`not ready (${reason}): ${named.map((entry) => entry.slice(0, entry.length - reason.length - 1)).join(' ')}`,
				`${fix}. Then revise with: checkmate qa revise ${planId}`,
			])
	}
	return lines
}

function legacyLine(checks: string[], planId: string) {
	return checks.length > 0 ? [['legacy', checks.join(' '), `revise with: checkmate qa revise ${planId}`]] : []
}

function writeOutput(store: Store, out: string, content: string | Uint8Array) {
	const path = resolve(store.workspace, out)
	mkdirSync(dirname(path), { recursive: true })
	try {
		writeFileSync(path, content, { flag: 'wx' })
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'EEXIST')
			throw new Error(`Output file exists: ${out}. Choose a new path.`, { cause: error })
		throw error
	}
	return out
}

function cell(field: unknown): string {
	if (field === null || field === undefined) return '-'
	if (Array.isArray(field)) return field.length ? field.map(cell).join(',') : '-'
	if (typeof field === 'object' && 'preformatted' in field) return String(field.preformatted)
	if (typeof field === 'object') return JSON.stringify(field)
	return String(field).replace(/\\/g, '\\\\').replace(/\t/g, '\\t').replace(/\r/g, '\\r').replace(/\n/g, '\\n')
}

function compact(reply: Reply, printed: Printed, host: boolean) {
	const facts = Object.entries(printed.facts ?? {})
		.filter(([, field]) => field !== undefined)
		.map(([key, field]) => `${key}=${cell(field)}`)
	const warnings = (reply.data.warnings ?? []) as string[]
	return [
		[reply.status, reply.subject, ...(reply.refusal ? [`refusal=${reply.refusal}`] : []), ...facts].join(' '),
		...(printed.lines ?? []).map((line) =>
			(host && line[0] === 'next' ? ['agent-only next', ...line.slice(1)] : line).map(cell).join('\t')
		),
		...warnings.map((warning) => `warning\t${cell(warning)}`),
		...((reply.data.assumed ?? []) as string[]).map((value) => `assumed: ${cell(value)}`),
		...reply.reasons.map((reason) => `reason: ${cell(reason)}`),
		...(reply.hint ? [`${host ? 'agent-only hint' : 'hint'}: ${cell(reply.hint)}`] : []),
	].join('\n')
}

function format(reply: Reply, json: boolean, print?: Command['print'], host = false) {
	if (json)
		return JSON.stringify({
			status: reply.status,
			subject: reply.subject,
			reasons: reply.reasons,
			...(reply.refusal ? { refusal: reply.refusal } : {}),
			...(reply.hint ? { hint: reply.hint } : {}),
			...reply.data,
		})
	return compact(reply, print ? print(reply) : {}, host)
}

export function formatReply(name: string, reply: Reply, json: boolean, host: boolean) {
	return format(reply, json, commands[name]?.print, host)
}

const globalFlags: Record<string, FlagKind> = { workspace: 'value', json: 'switch' }

function commandName(argv: string[]) {
	const words: string[] = []
	for (const word of argv.slice(0, 3)) {
		if (word.startsWith('--')) break
		words.push(word)
	}
	for (let count = words.length; count > 0; count--)
		if (commands[words.slice(0, count).join(' ')]) return words.slice(0, count).join(' ')
	throw unknownCommand(words)
}

// People say "run accept" or "run reject" for the result of a run. The command is "result accept" or "result reject".
const movedCommands: Record<string, string> = { 'run accept': 'result accept', 'run reject': 'result reject' }

function unknownCommand(words: string[]) {
	const moved = movedCommands[words.slice(0, 2).join(' ')]
	if (moved)
		return new Refusal(
			'malformed',
			`Unknown command: ${words.join(' ')}`,
			`Use ${moved} <runId> --rationale "<why>". Run checkmate --help for the usage of each command.`
		)
	const groups = words.map((_, i) => {
		const prefix = words.slice(0, words.length - i).join(' ')
		return Object.keys(commands).filter((name) => name.startsWith(`${prefix} `))
	})
	const names = groups.find((group) => group.length) ?? [
		...new Set([...Object.keys(commands).map((name) => name.split(' ')[0]), 'ui']),
	]
	return new Refusal(
		'malformed',
		`Unknown command: ${words.join(' ') || '(none)'}`,
		`Use one of: ${names.join(', ')}. Run checkmate --help for the usage of each command.`
	)
}

function flagKinds(name: string): Record<string, FlagKind> {
	const command = commands[name]
	return { ...globalFlags, ...command.flags, ...(command.write ? { actor: 'value' as const } : {}) }
}

function parse(name: string, tokens: string[]) {
	const command = commands[name]
	const flags = flagKinds(name)
	const wrong = (message: string) => new Refusal('malformed', message, usage(name))
	const args: Args = {}
	const positionals: string[] = []
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]
		if (!token.startsWith('--')) {
			positionals.push(token)
			continue
		}
		const hostValue = token.startsWith('--claude-arg=') ? token.slice('--claude-arg='.length) : undefined
		const flag = hostValue === undefined ? token.slice(2) : 'claude-arg'
		const kind = flags[flag]
		if (!kind) throw wrong(`Unknown option ${token} for ${name}`)
		if (kind === 'switch') {
			args[flag] = true
			continue
		}
		const next = hostValue ?? tokens[++i]
		if (next === undefined || (next.startsWith('--') && flag !== 'claude-arg'))
			throw wrong(`Missing value for ${token}`)
		if (command.prepare && typeof kind === 'object' && 'min' in kind)
			requireWellFormed(/^[0-9]+$/.test(next), `Option ${token} ${next} needs a whole number.`)
		else if (!command.prepare) optionValue(token, kind, next)
		if (kind !== 'list' && kind !== 'repeat') {
			if (flag in args) throw wrong(`Option ${token} is given twice`)
			args[flag] = next
		} else if (kind === 'list') {
			if (flag in args) throw wrong(`Option ${token} is given twice`)
			args[flag] = next
				.split(',')
				.map((item) => item.trim())
				.filter(Boolean)
		} else args[flag] = [...((args[flag] as string[] | undefined) ?? []), next]
	}
	const rest = command.positionals.at(-1)?.endsWith('...') ? command.positionals.at(-1)! : undefined
	if (rest && positionals.length >= command.positionals.length) {
		args[rest.slice(0, -3)] = positionals.splice(command.positionals.length - 1)
		positionals.push('')
	}
	const optional = command.positionals.at(-1)?.endsWith('?') ? 1 : 0
	const required = command.positionals.length - optional
	if (positionals.length < required || positionals.length > command.positionals.length)
		throw wrong(
			`${name} needs ${required === command.positionals.length ? required : `${required} to ${command.positionals.length}`} argument(s), not ${positionals.length}: ${command.positionals.map(positionalLabel).join(' ') || 'none'}`
		)
	for (const flag of command.required ?? []) if (!(flag in args)) throw wrong(`Missing --${flag}`)
	command.positionals.forEach((positional, i) => {
		if (positional !== rest) args[positionalName(positional)] = positionals[i]
	})
	command.check?.(args)
	return args
}

// A positional named "planId?" may be left out. Its value is then undefined.
function positionalName(positional: string) {
	return positional.replace(/\?$/, '')
}

function positionalLabel(positional: string) {
	return positional.endsWith('?') ? `[${positionalName(positional)}]` : `<${positional}>`
}

function placeholder(kind: FlagKind) {
	if (Array.isArray(kind)) return kind.join('|')
	if (typeof kind === 'object') return 'n'
	return kind === 'list' ? 'a,b' : 'value'
}

function usage(name: string) {
	const command = commands[name]
	const flags = Object.entries(command.flags ?? {}).map(([flag, kind]) => {
		const text = kind === 'switch' ? `--${flag}` : `--${flag} <${placeholder(kind)}>`
		return command.required?.includes(flag) ? text : `[${text}]`
	})
	return [
		'Usage: checkmate',
		name,
		...command.positionals.map(positionalLabel),
		...flags,
		...(command.write ? ['[--actor <name>]'] : []),
		...(command.stdin ? ["<<'EOF' <json> EOF"] : []),
	].join(' ')
}

const uiUsage = 'Usage: checkmate ui [--port <value>] [--new-hook-token]'
const uiStopUsage = 'checkmate ui --stop'

function help() {
	return [
		...Object.keys(commands).map((name) => usage(name).replace('Usage: ', '')),
		uiUsage.replace('Usage: ', ''),
		uiStopUsage,
		'Options for every command: --workspace <path>, --json',
		'In target lease set, --per tester means one resource per replicant.',
	]
}

function commandHelp(argv: string[]): Reply {
	const words = argv.slice(
		0,
		argv.findIndex((word) => word.startsWith('--'))
	)
	for (let count = words.length; count > 0; count--) {
		const prefix = words.slice(0, count).join(' ')
		if (prefix === 'ui') return completed('ui', { usage: [uiUsage.replace('Usage: ', ''), uiStopUsage] })
		const names = Object.keys(commands).filter((name) => name === prefix || name.startsWith(`${prefix} `))
		if (names.length) return completed(prefix, { usage: names.map((name) => usage(name).replace('Usage: ', '')) })
	}
	return { ...refused('invalid_request', 'checkmate', unknownCommand(words)), data: { usage: [] } }
}

function version() {
	const manifest = JSON.parse(readFileSync(join(pluginRoot, '.claude-plugin', 'plugin.json'), 'utf8'))
	return versionLines(manifest.version as string, import.meta.url, process.env).join('\n')
}

function readJson(text: string) {
	requireWellFormed(
		text.trim().length > 0,
		'Missing JSON payload on standard input',
		"Send the JSON payload on standard input, in a quoted heredoc: checkmate <command> <arguments> <<'EOF', the JSON, then EOF"
	)
	try {
		return JSON.parse(text) as unknown
	} catch (error) {
		throw new Refusal(
			'malformed',
			`Standard input is not valid JSON: ${(error as Error).message}`,
			'Send one JSON object on standard input. Use double quotes for keys and strings, and no trailing commas.'
		)
	}
}

export function run(argv: string[], io: Io): Outcome {
	if (argv[0] === '--version') return { code: 0, output: version() }
	const json = argv.includes('--json')
	const host = hostSession(io.env)
	if (!argv.length || argv[0] === '--help' || (argv[0] === '--json' && argv[1] === '--help')) {
		const usage = help()
		return { code: 0, output: json ? format(completed('checkmate', { usage }), true) : usage.join('\n') }
	}
	if (argv.includes('--help')) {
		const reply = commandHelp(argv)
		const code = reply.status === 'completed' ? 0 : 1
		return {
			code,
			output: format(reply, json, (help) => ({ lines: (help.data.usage as string[]).map((line) => [line]) })),
		}
	}
	let name = 'checkmate'
	let args: Args
	try {
		name = commandName(argv)
		args = parse(name, argv.slice(name.split(' ').length))
	} catch (error) {
		const reply = refused('invalid_request', name, error)
		const action = commands[name]?.action
		return { code: 1, output: format(action ? actionRecovery(action, reply) : reply, json, undefined, host) }
	}
	const command = commands[name]
	const subject =
		command.positionals.length && name !== 'query'
			? String(args[positionalName(command.positionals[0])] ?? name)
			: name
	const workspace = resolve(
		io.cwd,
		value(args, 'workspace') ?? (command.workspaceRun ? io.env.CLAUDE_PROJECT_DIR : undefined) ?? '.'
	)
	let store: Store | undefined
	try {
		const actor = command.write ? (value(args, 'actor') ?? defaultActor(workspace, io.env)) : undefined
		const context: Context = {
			cwd: io.cwd,
			actor,
			stdin: () => readJson(io.stdin()),
			text: io.stdin,
			workspace,
			env: io.env,
		}
		if (command.workspaceRun) {
			const reply = command.workspaceRun(args, context)
			return { code: exitCodeOf(name, args, reply), output: format(reply, json, command.print, host) }
		}
		const prepared = command.prepare?.(args, context)
		store = command.readOnly
			? openReadOnlyStore(workspace)
			: openStore(workspace, io.env.CHECKMATE_WORK !== undefined || value(args, 'token') !== undefined)
		store.via = requestOfEnv(io.env)
		const workCommand = name.startsWith('work ') || name.startsWith('lease ')
		// A work command that acts under a claim takes the token itself.
		if ((command.write && !command.flags?.token) || name === 'init') guardWrites(store, io.env)
		if (['init', 'run begin', 'explore start', 'test'].includes(name))
			authorizeBeforeEffects(store, { command: name, subject })
		// The processes of an ended claim end before a cleanup of its data runs.
		if (['run begin', 'explore start', 'test'].includes(name)) {
			settleWork(store)
			endLostProcesses(store)
			settleEnded(store)
		}
		const explicitClaim = command.flags?.token !== undefined
		if (command.write && workCommand && name !== 'work recover' && !explicitClaim) {
			authorizeBeforeEffects(store, { command: name, subject })
			settleWork(store)
		}
		let reply = prepared ? prepared(store) : command.run!(store, args, context)
		if (command.write && workCommand && (!explicitClaim || reply.status === 'completed')) {
			if (explicitClaim && reply.data.recorded !== false) settleWork(store)
			// A work command can end a claim, for example a cancel. Its processes end after it. A command that
			// ends the work then runs the cleanup that its data owes. The recover command did both itself.
			if (name !== 'work recover') endLostProcesses(store)
			if (
				['work finish', 'work fail', 'work cancel', 'work unfence'].includes(name) ||
				(name === 'lease release' && reply.data.state === 'cancelled')
			)
				settleEnded(store)
			dispatchWork(store, io.env)
		} else if (command.write) startDeferredRunners(store, io.env)
		if (command.action) reply = actionRecovery(command.action, reply)
		const code = exitCodeOf(name, args, reply)
		if (!json && typeof reply.data.content === 'string')
			return { code, output: reply.data.content.replace(/\n$/, '') }
		return { code, output: format(reply, json, command.print, host) }
	} catch (error) {
		const reply: Reply = isBusy(error)
			? { status: 'operational_error', subject, reasons: [(error as Error).message, busyReason], data: {} }
			: refused('rejected', subject, error)
		return {
			code: 1,
			output: format(command.action ? actionRecovery(command.action, reply) : reply, json, undefined, host),
		}
	} finally {
		if (store) closeStore(store)
	}
}

export const blockedOnDecisionExitCode = 3

function exitCodeOf(name: string, args: Args, reply: Reply) {
	if (name === 'run show' && args.gate && reply.status === 'completed')
		return (reply.data.gate as { code: number }).code
	if (name === 'status' && args['fail-on-blocked'] && reply.status === 'completed') {
		const status = reply.data as ReturnType<typeof planStatus>
		const blocking = status.gaps.some((gap) => gap.severity === 'blocking')
		if (status.waitsOn === 'oracle' || blocking) return blockedOnDecisionExitCode
	}
	return reply.status === 'completed' || reply.status === 'needs_decision' || reply.status === 'running' ? 0 : 1
}

export function uiOptions(tokens: string[], cwd: string) {
	const values: Record<string, string> = {}
	let newHookToken = false
	let stop = false
	for (let i = 0; i < tokens.length; i++) {
		const token = tokens[i]
		if (token === '--json') continue
		if (token === '--stop') {
			stop = true
			continue
		}
		if (token === '--new-hook-token') {
			newHookToken = true
			continue
		}
		const flag = token.startsWith('--') ? token.slice(2) : ''
		if (!['workspace', 'port'].includes(flag))
			throw new Refusal('malformed', `Unknown argument ${token} for ui`, uiUsage)
		const next = tokens[++i]
		if (next === undefined || next.startsWith('--'))
			throw new Refusal('malformed', `Missing value for ${token}`, uiUsage)
		if (flag in values) throw new Refusal('malformed', `Option ${token} is given twice`, uiUsage)
		values[flag] = next
	}
	const port = values.port === undefined ? undefined : Number(values.port)
	requireWellFormed(
		port === undefined || (/^[0-9]+$/.test(values.port) && port <= 65535),
		`Invalid --port: ${values.port}. Use 0 to 65535.`
	)
	requireWellFormed(!stop || (port === undefined && !newHookToken), 'Use --stop with --workspace or --json only.')
	return { workspace: resolve(cwd, values.workspace ?? '.'), port, newHookToken, stop }
}

export async function serveUi(tokens: string[]) {
	const json = tokens.includes('--json')
	const host = hostSession(process.env)
	let options: ReturnType<typeof uiOptions>
	try {
		options = uiOptions(tokens, process.cwd())
	} catch (error) {
		process.stdout.write(format(refused('invalid_request', 'ui', error), json, undefined, host) + '\n')
		process.exitCode = 1
		return
	}
	const fromPi = process.env.CHECKMATE_PI_UI === '1'
	if (fromPi) delete process.env.CHECKMATE_PI_UI
	try {
		if (process.env.CHECKMATE_WORK !== undefined) {
			const store = openStore(options.workspace, true)
			try {
				guardWrites(store, process.env)
				authorizeBeforeEffects(store, { command: 'ui', subject: options.workspace })
			} finally {
				closeStore(store)
			}
		}
		const data = await withUiStartupLock(options.workspace, async (workspace) => {
			const action = options.stop ? 'stop' : fromPi ? 'open-pi' : 'status'
			const active = await contactUi(workspace, action)
			if (options.stop) return { stopped: Boolean(active) }
			if (active) {
				if (fromPi) return active
				const reason = `The Checkmate UI already runs at ${active.url}`
				throw new Error(host ? reason : `${reason} Use checkmate ui --stop before starting it again.`)
			}
			const ui = await startUi({
				...options,
				workspace,
				env: fromPi ? { ...process.env, CHECKMATE_HARNESS: 'pi' } : process.env,
			})
			const stop = async () => {
				await ui.close()
				process.exit(0)
			}
			process.once('SIGINT', stop)
			process.once('SIGTERM', stop)
			if (!fromPi) return { url: ui.url }
			try {
				const started = await contactUi(workspace, 'status')
				if (!started) throw new Error('The new Checkmate UI did not respond.')
				return started
			} catch (error) {
				await ui.close()
				throw error
			}
		})
		process.stdout.write(format(completed('ui', data), json, (reply) => ({ facts: reply.data })) + '\n')
	} catch (error) {
		process.stdout.write(format(refused('rejected', 'ui', error), json, undefined, host) + '\n')
		process.exitCode = 1
	}
}

async function runWorkCommand(tokens: string[]) {
	const workId = tokens[0]
	const at = tokens.indexOf('--workspace')
	const workspace = resolve(process.cwd(), at === -1 ? '.' : (tokens[at + 1] ?? '.'))
	const attemptAt = tokens.indexOf('--attempt')
	const attempt = attemptAt === -1 ? undefined : Number(tokens[attemptAt + 1])
	let reply: Reply
	try {
		requireWellFormed(attempt === undefined || Number.isInteger(attempt), 'Give --attempt as a whole number.')
		reply = await runWork(workspace, workId, process.env, undefined, undefined, attempt)
		// The cleanup of the data runs when the test has ended and none of its processes is left.
		const store = openStore(workspace)
		try {
			settleEnded(store)
		} finally {
			closeStore(store)
		}
	} catch (error) {
		reply = refused('rejected', workId, error)
	}
	process.stdout.write(format(reply, true) + '\n', () => process.exit(reply.status === 'completed' ? 0 : 1))
}

export async function main(argv: string[]) {
	if (argv[0] === 'ui' && !argv.includes('--help')) return serveUi(argv.slice(1))
	if (argv[0] === 'work' && argv[1] === 'run' && argv[2] && !argv[2].startsWith('--'))
		return runWorkCommand(argv.slice(2))
	if (argv.join(' ') === hookChildArgs.join(' ')) return hookChild(readFileSync(0, 'utf8'))
	if (argv.join(' ') === recordChildArgs.join(' ')) {
		let reply: Reply
		try {
			reply = supervisedRecord(readJson(readFileSync(0, 'utf8')) as RecordInput, process.env, process.cwd())
		} catch (error) {
			reply = refused('rejected', 'record', error)
		}
		process.stdout.write(format(reply, true) + '\n')
		process.exitCode = reply.status === 'completed' ? 0 : 1
		return
	}
	if (argv[0] === 'explore' && argv[1] === 'end' && argv[3] === '--workspace')
		return endInBackground(argv[4], argv[2], argv[5] === '--explorer' ? argv[6] : undefined, process.env)
	const outcome = run(argv, {
		cwd: process.cwd(),
		env: process.env,
		stdin: () => readFileSync(0, 'utf8'),
	})
	process.stdout.write(outcome.output + '\n')
	process.exitCode = outcome.code
}
