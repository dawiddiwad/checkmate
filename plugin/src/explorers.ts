import { browserToolEnv } from './browser-tool.ts'
import { createRecordFolder, ownsRecordFolder } from './record-folders.ts'
import type { Reply, Store } from './store.ts'
import type { Actions, Exploration, Profile, Verification, WorkQaExplore } from './types.ts'
import type { ChildContext, ChildCall, Env } from './sessions.ts'
import type { Charter, ExplorationEvent, OpenInput } from './explorations.ts'
import type { TestLevel } from './levels.ts'
import { explorationCost, explorationTotal } from './costs.ts'
import { hostSession } from './actor.ts'
import { all, authorizeBeforeEffects, closeStore, completed, one, openStore, saveBlob, write } from './store.ts'
import { Refusal, shellWord, requireCondition, requireWellFormed, schemaProblems } from './contracts.ts'
import {
	addEvent,
	exploration,
	explorationEvents,
	explorationWork,
	insertExploration,
	workFolder,
} from './explorations.ts'
import type { BuiltinRun } from './work.ts'
import {
	cancelWork,
	endLostProcesses,
	hasOwnedProcesses,
	heldByProcesses,
	isHeld,
	failWork,
	finishWork,
	guardWorkWrites,
	guardWrites,
	insertCancel,
	insertWork,
	listWork,
	liveClaim,
	lostText,
	openDuplicate,
	reportWork,
	reserveRunner,
	settleWork,
	showWork,
	startRunnerOf,
	stateOfWork,
} from './work.ts'
import type { PhaseWork } from './explore-work.ts'
import { journalEntryCount, phaseWork, workEntryCount } from './explore-work.ts'
import type { Refused } from './journal.ts'
import { exploredRevision } from './testRevision.ts'
import { gapAnswerCommand } from './plans.ts'
import { requireNoBuildWait, requireQaPlanFirst } from './plan-mode.ts'
import {
	explorationRow,
	joinClaims,
	journal,
	logEntries,
	mergeItems,
	planClaims,
	planQuestions,
	refusalText,
	unplacedMatches,
	verifyItems,
} from './journal.ts'
import type { Harness } from './pi.ts'
import { piErrorText, piModelArgs, piOverrideModelArgs, piSavedModelEnv, piStderr, selectedHarness } from './pi.ts'
import {
	requireEffort,
	requireModel,
	routeOf,
	ruleTokens,
	servicesSetting,
	testerEffortText,
	testerModelText,
	testerRulesText,
	workspaceEnv,
} from './settings.ts'
import type { ModelCatalog } from './model-catalog.ts'
import { discoverModelCatalog, effortArgs, resolvedEffort } from './model-catalog.ts'
import { defaultLevel, testLevels } from './levels.ts'
import { explorerActor, lastEntry, launchContext, defaultRecorderTimeout, recordChildArgs } from './recorder.ts'
import {
	explorerBrief,
	followBrief,
	mergeAgainPrompt,
	mergerPrompt,
	repairPrompt,
	rulesPrompt,
	rulesRepairPrompt,
	verifierBrief,
	verifierRepairPrompt,
} from './briefs.ts'
import { checkedRules, ruleSources, rulesNeeded, saveRules } from './rules.ts'
import { dataFlags, targetRevision } from './targets.ts'
import { dataRules, markerFor, requireDataFor } from './resets.ts'
import { awaitLease, leaseRules, testerLimit } from './leases.ts'
import { bornOf, endHeld, hold } from './processes.ts'
import { storeFindingsRun } from './findingsRun.ts'
import { changeOf, changedFiles } from './change.ts'
import { testerEnvironment, testerTools, toolFolders } from './recipes.ts'
import { attachedServers } from './tool-servers.ts'
import {
	checkClaudeArgs,
	checkmateScript,
	childArgs,
	authenticationFailed,
	authenticationHint,
	childEnv,
	usageOf,
	childHook,
	installedPluginId,
	replyArray,
	launchChild,
	piAuthenticationHint,
	piToolNames,
	requireChild,
	running,
	storeDenyRules,
	workDenyRules,
} from './sessions.ts'
import { spawn, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
	existsSync,
	mkdirSync,
	openSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
} from 'node:fs'
import { join } from 'node:path'

export type StartInput = OpenInput &
	Pick<Exploration, 'level' | 'explorers' | 'minutes' | 'since' | 'until' | 'repo' | 'timeoutSeconds'> & {
		allow: string[]
		claudeArgs: string[]
		testerModels?: Record<string, string>
		testerEfforts?: Record<string, string>
		session?: boolean
		inheritPiTools?: boolean
	}
export type Launch = {
	dataRules?: string[]
	studySeconds: number
	testSeconds: number
	level: TestLevel
	explorers: number
	model: string | null
	modelFrom: 'level' | 'host' | 'agent' | 'workspace'
	effort?: string
	verifier: boolean
	context: ChildContext
	testerModels?: Record<string, string>
	testerEfforts?: Record<string, string>
	allow: string[]
	timeoutSeconds: number
	pluginHidden: boolean
	path?: 'session' | 'consumer'
	inheritPiTools?: boolean
	toolIdentities: Record<string, { session: string; dataPrefix: string }>
	toolFoldersBefore: string[]
}

export { running }
export const defaultExplorerTimeout = 1800
const pollMilliseconds = 500
const activityMilliseconds = 5000
export const mergerActor = 'qa:merge'
export const verifierActor = 'qa:verify'
export const runningStates = ['starting', 'testing', 'recording', 'verifying', 'following']
const stepItems = ['launch', 'turn', 'end', 'rules', 'record', 'merge', 'verify', 'follow-turn']
const itemStatus: Record<string, 'started' | 'completed' | 'skipped'> = {
	started: 'started',
	completed: 'completed',
	skipped: 'skipped',
}

type WorkItem = NonNullable<NonNullable<Actions['report_work']>['items']>[number]
type ClaimedWork = { workId: string; token: string }

// Only the runner of a built-in work (work run) sets this claim. Without it, report sends nothing.
let claim: { token: string; seq: number; signal: AbortSignal } | undefined

function hostArg(args: string[], flag: string) {
	for (const [index, arg] of args.entries()) {
		if (arg === flag) return args[index + 1]
		if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1)
	}
	return undefined
}

function hostModel(args: string[]) {
	return hostArg(args, '--model')
}

function contextForModel(context: ChildContext, model: string | undefined): ChildContext {
	if (!model) return context
	if (context.harness === 'pi') return { ...context, piArgs: piOverrideModelArgs(context.piArgs ?? [], model) }
	const args: string[] = []
	for (let index = 0; index < context.claudeArgs.length; index++) {
		const value = context.claudeArgs[index]
		if (value === '--model') index++
		else if (!value.startsWith('--model=')) args.push(value)
	}
	return { ...context, claudeArgs: [...args, '--model', model] }
}

function contextForEffort(context: ChildContext, catalog: ModelCatalog | undefined, choice: string): ChildContext {
	if (!catalog) return context
	const { harness = 'claude' } = context
	const args = harness === 'pi' ? (context.piArgs ?? []) : context.claudeArgs
	if (hostArg(args, harness === 'pi' ? '--thinking' : '--effort')) return context
	const effort = resolvedEffort(harness, catalog, hostModel(args) ?? '', choice, hostArg(args, '--provider'))
	if (!effort) return context
	return harness === 'pi'
		? { ...context, piArgs: [...args, ...effortArgs(harness, effort)] }
		: { ...context, claudeArgs: [...args, ...effortArgs(harness, effort)] }
}

export function launchPlan(
	profile: Profile,
	input: StartInput,
	env: Env,
	savedModel = '',
	preferSaved = false,
	savedEffort = '',
	local = true,
	testerLimit = Infinity
): Omit<Launch, 'toolIdentities' | 'toolFoldersBefore'> {
	const level = input.level ?? profile.explore?.level ?? defaultLevel
	const row = testLevels[level]
	// A work starts as many testers as the account pools of its instance can serve.
	const explorers = Math.min(input.explorers ?? profile.explore?.explorers ?? row.explorers, testerLimit)
	const testSeconds = input.minutes ? input.minutes * 60 : row.testSeconds
	const testerModels = Object.entries(input.testerModels ?? {}).flatMap(([name, text]) => {
		requireWellFormed(typeof text === 'string', `Give a model ID for tester ${name}.`)
		const model = text.trim()
		return model ? [[name, model] as const] : []
	})
	const testerEfforts = Object.entries(input.testerEfforts ?? {})
	if (input.session) {
		requireWellFormed(!testerModels.length, 'Individual tester models require testers in new processes.')
		requireWellFormed(!testerEfforts.length, 'Individual tester efforts require testers in new processes.')
		requireWellFormed(
			!input.claudeArgs.length && input.timeoutSeconds === undefined,
			'--claude-arg and --timeout are for testers in new processes. With --session, the host session starts the testers as agents.'
		)
		return {
			level,
			explorers,
			model: null,
			modelFrom: 'agent',
			verifier: row.verifier,
			context: { hiddenPlugin: null, claudeArgs: [], harness: 'claude' },
			allow: input.allow,
			studySeconds: row.studySeconds,
			testSeconds,
			timeoutSeconds: 0,
			pluginHidden: true,
			path: 'session',
		}
	}
	// A consumer that is not built in owns its host, model and permissions. The request checks none of them.
	if (!local) {
		return {
			level,
			explorers,
			model: null,
			modelFrom: 'agent',
			verifier: row.verifier,
			context: { hiddenPlugin: null, claudeArgs: [] },
			allow: [],
			studySeconds: row.studySeconds,
			testSeconds,
			timeoutSeconds: 0,
			pluginHidden: false,
			path: 'consumer',
		}
	}
	const harness = selectedHarness(env)
	const inheritPiTools = harness === 'pi' && (input.inheritPiTools ?? (hostSession(env) || !input.allow.length))
	const names = explorerNames(explorers)
	for (const [name, model] of testerModels) {
		requireWellFormed(names.includes(name), `Unknown tester ${name} for this exploration.`)
		requireModel(harness, model)
	}
	for (const [name, effort] of testerEfforts) {
		requireWellFormed(names.includes(name), `Unknown tester ${name} for this exploration.`)
		requireEffort(harness, effort)
	}
	if (harness === 'pi') {
		requireWellFormed(
			!input.claudeArgs.length,
			'--claude-arg is for Claude. Set CHECKMATE_PI_MODEL and CHECKMATE_PI_PROVIDER for Pi.'
		)
		piToolNames(input.allow)
	}
	const claudeArgs = checkClaudeArgs(input.claudeArgs)
	const prefersSaved = Boolean(
		savedModel && (harness === 'pi' ? preferSaved || !env.CHECKMATE_PI_MODEL?.trim() : !hostModel(claudeArgs))
	)
	const piEnv = harness === 'pi' && prefersSaved ? piSavedModelEnv(env, savedModel) : env
	const selected = prefersSaved && (harness === 'claude' || piEnv !== env)
	const piArgs = harness === 'pi' ? piModelArgs(piEnv) : []
	const host = hostModel(harness === 'pi' ? piArgs : claudeArgs)
	const model = selected ? savedModel : (host ?? (harness === 'pi' ? null : row.model))
	const hiddenPlugin = harness === 'claude' ? installedPluginId(env) : null
	requireWellFormed(
		inheritPiTools || input.allow.length || (explorers === 0 && !row.verifier),
		'Give the tool rules of the explorers and the verifier with --allow, for example --allow Read --allow Bash',
		'The host owns the permissions. Without the review UI, an explorer cannot answer a permission prompt.'
	)
	return {
		level,
		explorers,
		model,
		modelFrom: selected ? 'workspace' : host || harness === 'pi' ? 'host' : 'level',
		verifier: row.verifier,
		context:
			harness === 'pi'
				? { hiddenPlugin, claudeArgs: [], harness, piArgs }
				: {
						hiddenPlugin,
						claudeArgs: host ? claudeArgs : [...claudeArgs, '--model', selected ? savedModel : row.model],
						harness,
					},
		...(testerModels.length ? { testerModels: Object.fromEntries(testerModels) } : {}),
		...(testerEfforts.length ? { testerEfforts: Object.fromEntries(testerEfforts) } : {}),
		...(savedEffort && (selected || !host || (harness === 'pi' && preferSaved && !savedModel))
			? { effort: savedEffort }
			: {}),
		allow: input.allow,
		...(inheritPiTools ? { inheritPiTools } : {}),
		studySeconds: row.studySeconds,
		testSeconds,
		timeoutSeconds:
			input.timeoutSeconds ?? Math.max(defaultExplorerTimeout, Math.max(row.studySeconds, testSeconds) * 3),
		pluginHidden: harness === 'pi' || hiddenPlugin !== null,
	}
}

export function explorerNames(count: number) {
	return Array.from({ length: count }, (_, index) => `a${index + 1}`)
}

function toolIdentity(marker: string, explorer: string) {
	const session = `${marker}-${explorer}`
	return { session, dataPrefix: `${session}-` }
}

function explorerWork(store: Store, explorationId: string, explorer: string, launch: Launch) {
	const folder = workFolder(explorationId, explorer)
	createRecordFolder(store.workspace, workFolder(explorationId), 'exploration')
	mkdirSync(join(store.workspace, folder), { recursive: true })
	const others = explorerNames(launch.explorers).filter((name) => name !== explorer)
	const { session, dataPrefix } = launch.toolIdentities[explorer]
	const values = { session, workFolder: join(store.workspace, folder) }
	const tools = exploration(store, explorationId).charter.tools.map((tool) => tool.name)
	return {
		folder,
		dataPrefix,
		grant: [`Edit(/${folder}/**)`],
		deny: workDenyRules(others.map((name) => workFolder(explorationId, name))),
		extraEnv: testerEnvironment(store.workspace, values, testerTools(store.workspace, tools, true)),
		servers: attachedServers(
			store.workspace,
			tools,
			values,
			checkmateScript(),
			Object.fromEntries(entryValues(store, explorationId).map((entry) => [entry.name, entry.value]))
		),
	}
}

function explorationToolFolders(store: Store, explorationId: string) {
	const tools = exploration(store, explorationId).charter.tools.map((tool) => tool.name)
	return toolFolders(store.workspace, tools)
}

function topLevelNames(workspace: string, ignored: string[]) {
	const status = spawnSync('git', ['status', '--porcelain', '--untracked-files=normal'], {
		cwd: workspace,
		encoding: 'utf8',
	})
	const names =
		status.status === 0
			? status.stdout
					.split('\n')
					.filter((line) => line.startsWith('?? '))
					.map((line) => line.slice(3).replace(/^"|"$/g, ''))
			: readdirSync(workspace)
	return new Set(names.filter((name) => !ignored.includes(name.replace(/\/$/, ''))))
}

async function watchStray<T>(
	store: Store,
	actor: string,
	explorationId: string,
	explorer: string,
	turn: string,
	run: () => Promise<T>
) {
	const ignored = ['.checkmate', ...explorationToolFolders(store, explorationId)]
	const before = topLevelNames(store.workspace, ignored)
	const result = await run()
	const stray = [...topLevelNames(store.workspace, ignored)].filter((name) => !before.has(name)).sort()
	if (stray.length)
		event(store, actor, explorationId, {
			step: 'stray',
			explorer,
			status: 'completed',
			detail: { turn, names: stray, basis: 'workspace_listing' },
		})
	return result
}

const keptFiles = ['plan.md', 'questions.md', 'report.md', 'follow-up-report.md']

export function keepWorkFiles(store: Store, actor: string, explorationId: string, explorer: string, phase: string) {
	const folder = join(store.workspace, workFolder(explorationId, explorer))
	const files = keptFiles.flatMap((name) => {
		const path = join(folder, name)
		return existsSync(path) ? [{ name, bytes: readFileSync(path) }] : []
	})
	if (!files.length) return
	const input = { explorer, phase, files: files.map((file) => file.name) }
	write(store, { actor, command: 'explore files', subject: explorationId, input }, (operationId, at) => {
		const saved = files.map(({ name, bytes }) => ({ name, ...saveBlob(store, bytes) }))
		addEvent(
			store,
			explorationId,
			{ step: 'files', explorer, status: 'completed', detail: { phase, files: saved } },
			operationId,
			at
		)
		return { reply: completed(explorationId), subjects: [`exploration:${explorationId}`] }
	})
	report(store, actor, workItems({ step: 'files', explorer, status: 'completed', detail: { files: input.files } }))
}

function removeIfEmpty(folder: string) {
	if (existsSync(folder) && !readdirSync(folder).length) rmdirSync(folder)
}

export function keepToolFolders(store: Store, explorationId: string) {
	const launch = startOf(explorationEvents(store, explorationId))
	if (!launch) return
	for (const name of explorationToolFolders(store, explorationId)) {
		const from = join(store.workspace, name)
		if (launch.toolFoldersBefore.includes(name) || !existsSync(from)) continue
		const to = join(store.workspace, workFolder(explorationId), name)
		mkdirSync(join(to, '..'), { recursive: true })
		rmSync(to, { recursive: true, force: true })
		renameSync(from, to)
	}
}

export function removeWork(store: Store, explorationId: string) {
	keepToolFolders(store, explorationId)
	if (ownsRecordFolder(store.workspace, workFolder(explorationId), 'exploration'))
		rmSync(join(store.workspace, workFolder(explorationId)), { recursive: true, force: true })
	rmSync(join(store.workspace, '.checkmate', 'tmp', `explore-${explorationId}.log`), { force: true })
	removeIfEmpty(join(store.workspace, '.checkmate', 'work'))
	removeIfEmpty(join(store.workspace, '.checkmate', 'tmp'))
}

type StartedLaunch = Pick<
	Launch,
	'level' | 'explorers' | 'model' | 'verifier' | 'studySeconds' | 'testSeconds' | 'pluginHidden' | 'path'
>

function startReply(
	store: Store,
	explorationId: string,
	launch: StartedLaunch,
	work?: { workId: string; recorded: boolean },
	builtin = true
) {
	const row = explorationRow(store, explorationId)
	return completed(explorationId, {
		explorationId,
		planId: row.plan_id,
		build: row.build,
		mode: row.mode,
		instanceId: row.instance_id,
		charter: JSON.parse(row.charter) as Charter,
		level: launch.level,
		explorers: launch.explorers,
		model: launch.model,
		verifier: launch.verifier,
		studySeconds: launch.studySeconds,
		testSeconds: launch.testSeconds,
		pluginHidden: launch.pluginHidden,
		path: launch.path ?? 'process',
		next: [
			!builtin && work
				? `checkmate work show ${work.workId}`
				: `checkmate explore ${launch.path === 'session' ? 'next' : 'wait'} ${explorationId}`,
		],
		...(work ?? {}),
	})
}

// The input of a start, with the change and the scope that it names.
export function startInput(store: Store, given: StartInput) {
	const change = changeOf(store.workspace, given)
	return {
		...given,
		change,
		scope: given.scope ?? (change ? changedFiles(store.workspace, change) : []),
	}
}

// The request of an exploration inside a write transaction. A person and a link request through it. ended is the
// work whose end requests this one: its claim has just ended in this write, and its processes end after it.
// The lease of the new work waits for them. The caller starts the runner.
export function insertExplorationRequest(
	store: Store,
	operationId: string,
	at: string,
	writer: string,
	input: ReturnType<typeof startInput>,
	env: Env,
	preferSavedModel: boolean,
	ended?: string,
	cause: string | null = null
) {
	const key = `qa.explore:${input.planId}:${input.build}`
	const open = openDuplicate(store, 'qa.explore', key, new Date(at))
	if (open) {
		const { explorationId } = open.body.input as WorkQaExplore
		const launch = startOf(explorationEvents(store, explorationId))!
		return {
			reply: startReply(
				store,
				explorationId,
				launch,
				{ workId: open.body.workId, recorded: false },
				launch.path !== 'consumer'
			),
			subjects: [] as string[],
			workId: open.body.workId,
			recorded: false,
			builtin: false,
		}
	}
	// A test in a host session is work that the session claims. No runner runs it.
	const session = Boolean(input.session)
	const builtin = !session && routeOf(store, 'qa.explore').consumer === 'builtin'
	const local = builtin || session
	if (builtin) requireChild(env, selectedHarness(env))
	requireFreePlan(store, input.planId, at)
	requireNoLostProcesses(store, ended)
	requireNoBuildWait(store, input.planId)
	requireQaPlanFirst(store, input.planId)
	const opened = insertExploration(store, input, operationId, at)
	const row = explorationRow(store, opened.explorationId)
	const exploredProfile = targetRevision(store, row.target_id).profile
	requireDataFor(
		exploredProfile,
		exploredProfile.allowedOperations,
		`Exploration ${row.exploration_id}`,
		dataFlags(store, row.target_id)
	)
	const savedModel = session ? '' : testerModelText(store, selectedHarness(env))
	const savedEffort = session ? '' : testerEffortText(store, selectedHarness(env))
	const launch = launchPlan(
		targetRevision(store, row.target_id, row.target_revision).profile,
		input,
		env,
		savedModel,
		preferSavedModel,
		savedEffort,
		local,
		testerLimit(store, row.target_id, row.instance_id)
	)
	const marker = markerFor(store, opened.explorationId)
	// A test gets its data at the grant of its lease: the prepare command runs there, for each consumer.
	const rules = dataRules(store.workspace, exploredProfile.reset, marker)
	if (launch.inheritPiTools && !launch.allow.length) launch.allow = ruleTokens(testerRulesText(store, 'pi'))
	const toolUsers = [...explorerNames(launch.explorers), ...(launch.verifier ? ['verify'] : [])]
	const workId = insertWork(store, operationId, at, writer, {
		type: 'qa.explore',
		subject: opened.planId,
		input: {
			explorationId: opened.explorationId,
			build: opened.build,
			instance: opened.instanceId,
			level: launch.level,
			testers: launch.explorers,
		},
		cause,
		dedupeKey: key,
		deadlineSeconds: null,
		attempts: 1,
	}).body.workId
	addEvent(
		store,
		opened.explorationId,
		{
			step: 'start',
			explorer: null,
			status: 'started',
			detail: {
				...launch,
				dataRules: rules,
				toolIdentities: Object.fromEntries(toolUsers.map((name) => [name, toolIdentity(marker, name)])),
				toolFoldersBefore: explorationToolFolders(store, opened.explorationId).filter((name) =>
					existsSync(join(store.workspace, name))
				),
			},
		},
		operationId,
		at,
		workId
	)
	return {
		reply: startReply(store, opened.explorationId, launch, { workId, recorded: true }, local),
		subjects: [`exploration:${opened.explorationId}`, `plan:${opened.planId}`, `work:${workId}`],
		workId,
		recorded: true,
		builtin,
	}
}

export function startExploration(
	store: Store,
	actor: string | undefined,
	given: StartInput,
	env: Env,
	preferSavedModel = false
) {
	authorizeBeforeEffects(store, { command: 'explore start', subject: given.planId })
	recoverEnded(store)
	if (!given.session) env = workspaceEnv(store, requestEnv(store, env, 'qa.explore'))
	const input = startInput(store, given)
	const operation = { actor, command: 'explore start', subject: input.planId, input }
	let reserved = false
	const reply = write(store, operation, (operationId, at, writer) => {
		const requested = insertExplorationRequest(store, operationId, at, writer, input, env, preferSavedModel)
		if (requested.builtin) reserved = reserveRunner(store.workspace, requested.workId, 0)
		return { reply: requested.reply, subjects: requested.subjects }
	})
	return withRunner(store, reply, { ...env, CHECKMATE_ACTOR: actor }, reserved)
}

// The request reserves the runner of a new work inside its transaction. So no other process starts it, and
// the runner always gets the environment of the requester: the same one that the request checked.
function withRunner(store: Store, reply: Reply, env: Env, reserved: boolean): Reply {
	if (reply.data.recorded !== true) return reply
	const runner = startRunnerOf(store, reply.data.workId as string, env, reserved)
	return { ...reply, data: { ...reply.data, runner } }
}

// A harness that the QA route of the type names wins over the environment of the requester and over the
// workspace setting.
export function requestEnv(store: Store, env: Env, type: string): Env {
	const services = servicesSetting(store)
	const route = services.types[type] ?? services.qa
	return route.consumer === 'builtin' && route.harness ? { ...env, CHECKMATE_HARNESS: route.harness } : env
}

function event(store: Store, actor: string, explorationId: string, item: Omit<ExplorationEvent, 'at'>) {
	write(store, { actor, command: `explore ${item.step}`, subject: explorationId, input: item }, (operationId, at) => {
		const ending = item.step === 'done' || item.step === 'followed'
		if (!ending || !stopOf(explorationEvents(store, explorationId)))
			addEvent(store, explorationId, item, operationId, at)
		return { reply: completed(explorationId), subjects: [`exploration:${explorationId}`] }
	})
	const items = workItems(item)
	if (items.length) report(store, actor, items)
}

function report(store: Store, actor: string, items: WorkItem[]) {
	if (!claim) return
	reportWork(store, actor, { token: claim.token, seq: ++claim.seq, items })
}

function usageItems(detail: Record<string, unknown>): WorkItem[] {
	const models = Array.isArray(detail.observedModels)
		? detail.observedModels.filter((model): model is string => typeof model === 'string' && /\S/.test(model))
		: []
	const cost = detail.costUsd
	const usage = {
		...(models.length ? { observedModels: models.slice(-20) } : {}),
		...(typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? { costUsd: cost } : {}),
		...(typeof detail.costPartial === 'boolean' ? { costPartial: detail.costPartial } : {}),
		...(typeof detail.modelFallback === 'string' && /\S/.test(detail.modelFallback)
			? { modelFallback: detail.modelFallback }
			: {}),
	}
	return Object.keys(usage).length ? [{ kind: 'usage', ...usage }] : []
}

function activityItem(explorer: string | null, text: string): WorkItem[] {
	const line = text.replace(/\s+/g, ' ').trim().slice(0, 500)
	return line ? [{ kind: 'activity', ...(explorer ? { who: explorer } : {}), text: line }] : []
}

const names = (value: unknown) => (Array.isArray(value) ? value.map((item) => String(item?.name ?? item)) : [])

export function workItems(item: Omit<ExplorationEvent, 'at'>): WorkItem[] {
	const { step, explorer, status, detail } = item
	if (step === 'supervisor' || step === 'child')
		return typeof detail.pid === 'number' && typeof detail.born === 'number'
			? [{ kind: 'process', pid: detail.pid, born: String(detail.born) }]
			: []
	if (step === 'activity') return activityItem(explorer, typeof detail.activity === 'string' ? detail.activity : '')
	if (step === 'files' && names(detail.files).length)
		return activityItem(explorer, `Kept ${names(detail.files).join(', ')}.`)
	if (step === 'stray' && names(detail.names).length)
		return activityItem(explorer, `New top-level files in the workspace: ${names(detail.names).join(', ')}.`)
	if (step === 'stop') return [{ kind: 'step', step, ...(explorer ? { who: explorer } : {}), status: 'skipped' }]
	if (!stepItems.includes(step)) return []
	return [
		{ kind: 'step', step, ...(explorer ? { who: explorer } : {}), status: itemStatus[status] ?? 'failed' },
		...usageItems(detail),
	]
}

function claimLost(store: Store, token: string) {
	try {
		liveClaim(store, token)
		return false
	} catch {
		return true
	}
}

function logUnlessLost(store: Store, error: unknown) {
	if (!claim || !claimLost(store, claim.token)) console.error(error instanceof Error ? error.message : String(error))
}

function stopIfAborted() {
	claim?.signal.throwIfAborted()
}

function discoverCatalog(harness: Harness, workspace: string, env: Env, retryForEffort: boolean) {
	stopIfAborted()
	return discoverModelCatalog(harness, workspace, env, retryForEffort, claim?.signal)
}

export function startOf(events: ExplorationEvent[]) {
	return events.find((item) => item.step === 'start')?.detail as Launch | undefined
}

function noteChild(store: Store, actor: string, explorationId: string, explorer: string | null) {
	return (pid: number) => {
		const born = bornOf(pid)
		event(store, actor, explorationId, {
			step: 'child',
			explorer,
			status: 'started',
			detail: { pid, ...(born ? { born } : {}) },
		})
		// A tester that was stopped before it started ends now. This process holds it.
		if (explorer && testerStopOf(explorationEvents(store, explorationId), explorer)) endHeld(pid)
	}
}

function failureHint(launch: Launch, call: ChildCall, testerModel?: string) {
	if (authenticationFailed(call)) return launch.context.harness === 'pi' ? piAuthenticationHint : authenticationHint
	if (!/model/i.test([call.failure?.[1] ?? '', ...(call.stderr ?? [])].join(' '))) return undefined
	if (testerModel) return `The host refused tester model ${testerModel}. Select another model for the tester.`
	if (launch.modelFrom === 'workspace') return 'Change Model for testers in Settings.'
	if (launch.context.harness === 'pi')
		return 'Check the model configured in Pi, or set CHECKMATE_PI_MODEL and CHECKMATE_PI_PROVIDER.'
	return launch.modelFrom === 'level'
		? `The host refused the model ${launch.model} of level ${launch.level}. Give another model with --claude-arg --model --claude-arg <model>, or choose another --level.`
		: `The host refused the model ${launch.model}. Give another model with --claude-arg --model --claude-arg <model>.`
}

export function entryValues(store: Store, explorationId: string) {
	const opened = exploration(store, explorationId)
	const profile = targetRevision(store, opened.target_id, opened.target_revision).profile
	const instance = opened.charter.instance
	return profile.entryPoints.map((entry) => ({ ...entry, value: instance.entries[entry.name] ?? '' }))
}

function workFiles(folder: string) {
	try {
		return new Map(
			readdirSync(folder, { withFileTypes: true })
				.filter((item) => item.isFile())
				.map((item) => [item.name, statSync(join(folder, item.name)).size])
		)
	} catch {
		return new Map<string, number>()
	}
}

export function activityLine(turn: string, changed: string[], count: number) {
	const named =
		changed.length > 3 ? `${changed.slice(0, 3).join(', ')} and ${changed.length - 3} more` : changed.join(', ')
	return `${turn}: wrote ${named}. ${count} ${count === 1 ? 'file' : 'files'} in the work folder.`
}

function watchWork(store: Store, actor: string, explorationId: string, explorer: string, turn: string) {
	const folder = join(store.workspace, workFolder(explorationId, explorer))
	let known = workFiles(folder)
	const check = () => {
		const now = workFiles(folder)
		const changed = [...now].filter(([name, size]) => known.get(name) !== size).map(([name]) => name)
		known = now
		if (!changed.length) return
		try {
			event(store, actor, explorationId, {
				step: 'activity',
				explorer,
				status: 'started',
				detail: { turn, activity: activityLine(turn, changed, now.size) },
			})
		} catch (error) {
			logUnlessLost(store, error)
		}
	}
	const timer = setInterval(check, activityMilliseconds)
	return {
		next: (name: string) => {
			check()
			turn = name
		},
		stop: () => {
			clearInterval(timer)
			check()
		},
	}
}

async function watchedTurns<T>(
	store: Store,
	actor: string,
	explorationId: string,
	explorer: string,
	work: ReturnType<typeof explorerWork>,
	launch: Launch,
	env: Env,
	executable: string,
	initialTurn: string,
	run: (
		turn: (context: ChildContext, own: string[], prompt: string, name: string) => Promise<ChildCall>,
		next: (name: string) => void
	) => Promise<T>
) {
	const rules = launch.context.harness === 'pi' ? launch.allow : [...launch.allow, ...work.grant]
	const watch = watchWork(store, actor, explorationId, explorer, initialTurn)
	const turn = (tester: ChildContext, own: string[], prompt: string, name: string) => {
		stopIfAborted()
		const hook = childHook(store.workspace, explorationId, explorer)
		const context = {
			...tester,
			deny: work.deny,
			hook,
			work: work.folder,
			inheritPiTools: launch.inheritPiTools,
			servers: work.servers,
		}
		return watchStray(store, actor, explorationId, explorer, name, () =>
			launchChild(
				executable,
				childArgs(context, own, rules),
				prompt,
				store.workspace,
				childEnv(env, { ...work.extraEnv, ...browserToolEnv(env) }, hook, context, rules),
				launch.timeoutSeconds,
				noteChild(store, actor, explorationId, explorer),
				context.harness
			)
		)
	}
	try {
		return await run(turn, watch.next)
	} finally {
		watch.stop()
	}
}

function exploreRecording(folder: string) {
	return [
		`Record each finding as soon as you have it. Append one Checkmate journal entry as a JSON object on one line in ${folder}/findings.jsonl. Include its kind and any evidence. Keep earlier lines.`,
		'Use kind observation with saw for what you observed. Use kind note with text for a check you could not do.',
		'If a tool blocks a check, use a note with area "Unchecked". Put the check and the tool message in its text. Continue with the checks you can do. For example, dismiss a blocking prompt or refresh the snapshot and look up the control again.',
	].join('\n')
}

async function launchExplorers(
	store: Store,
	actor: string,
	explorationId: string,
	launch: Launch,
	env: Env,
	catalog?: ModelCatalog
) {
	const opened = exploration(store, explorationId)
	const entries = entryValues(store, explorationId)
	const executable = requireChild(env, launch.context.harness)
	const runs = explorerNames(launch.explorers).map(async (explorer) => {
		const session = randomUUID()
		const model = launch.testerModels?.[explorer]
		const tester = contextForEffort(
			contextForModel(launch.context, model),
			catalog,
			launch.testerEfforts?.[explorer] ?? (model ? '' : (launch.effort ?? ''))
		)
		const work = explorerWork(store, explorationId, explorer, launch)
		const { folder, grant, dataPrefix } = work
		const brief = explorerBrief(
			store.workspace,
			{
				...opened.charter,
				dataRules: [
					...(launch.dataRules ?? []),
					...leaseRules(store, explorationId, explorerNames(launch.explorers).indexOf(explorer)),
				],
			},
			entries,
			dataPrefix,
			folder,
			{
				study: launch.studySeconds,
				test: launch.testSeconds,
			}
		)
		event(store, actor, explorationId, {
			step: 'launch',
			explorer,
			status: 'started',
			detail: {
				session,
				context: tester,
				engineRules: grant,
				brief,
			},
		})
		const calls = await watchedTurns(
			store,
			actor,
			explorationId,
			explorer,
			work,
			launch,
			env,
			executable,
			'study',
			async (turn, next) => {
				const study = await turn(tester, ['--session-id', session], brief.study, 'study')
				next('test')
				if (study.failure) return [study]
				event(store, actor, explorationId, {
					step: 'turn',
					explorer,
					status: 'started',
					detail: { session, turn: 'test' },
				})
				return [
					study,
					await turn(
						contextForModel(tester, study.observedModels?.at(-1)),
						['--resume', session],
						`${brief.test}\n${exploreRecording(work.folder)}`,
						'test'
					),
				]
			}
		)
		return { explorer, session, calls }
	})
	const ended = await Promise.all(runs)
	for (const { explorer, session, calls } of ended) {
		const call = calls.find((item) => item.failure) ?? calls.at(-1)!
		const warnings = [...new Set(calls.flatMap((item) => item.warnings ?? []))]
		const hint = failureHint(launch, call, launch.testerModels?.[explorer])
		if (launch.context.harness === 'pi' && call.failure)
			console.error(`${explorationId}/${explorer} ${calls.length === 1 ? 'study' : 'test'}: ${call.failure[1]}`)
		const durations = calls.flatMap((item) => (item.durationMs === undefined ? [] : [item.durationMs]))
		event(store, actor, explorationId, {
			step: 'end',
			explorer,
			status: call.failure?.[0] ?? 'completed',
			detail: {
				session,
				...(call.failure ? { turn: calls.length === 1 ? 'study' : 'test', reason: call.failure[1] } : {}),
				...(call.stderr ? { stderr: call.stderr } : {}),
				...(warnings.length ? { warnings } : {}),
				...(hint ? { hint } : {}),
				...usageOf(calls),
				...(durations.length ? { durationMs: durations.reduce((total, ms) => total + ms, 0) } : {}),
			},
		})
	}
	return ended
}

function recordReply(output: string) {
	try {
		const reply = JSON.parse(output) as Record<string, unknown>
		if (typeof reply.status === 'string') return { status: reply.status, detail: reply }
	} catch {}
	return { status: 'operational_error', detail: {} }
}

function recordChild(
	store: Store,
	actor: string,
	token: string,
	explorationId: string,
	explorer: string,
	session: string,
	env: Env
) {
	stopIfAborted()
	return new Promise<{ status: string; detail: Record<string, unknown> }>((resolve) => {
		const child = spawn(process.execPath, [checkmateScript(), ...recordChildArgs], {
			cwd: store.workspace,
			env: { ...env, CHECKMATE_ACTOR: actor, CHECKMATE_WORK: token },
			stdio: ['pipe', 'pipe', 'inherit'],
			detached: true,
		})
		hold(child)
		child.stdin.on('error', () => {})
		child.stdin.end(JSON.stringify({ explorationId, explorer, session, timeoutSeconds: defaultRecorderTimeout }))
		let output = ''
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', (text: string) => (output += text))
		child.on('error', () => resolve(recordReply('')))
		child.on('close', () => resolve(recordReply(output)))
	})
}

export async function recordExplorers(
	store: Store,
	actor: string,
	work: ClaimedWork,
	explorationId: string,
	sessions: Array<{ explorer: string; session: string }>,
	env: Env
) {
	const statuses: string[] = []
	for (const { explorer, session } of sessions) {
		const { status, detail } = await recordChild(store, actor, work.token, explorationId, explorer, session, env)
		report(store, actor, workItems({ step: 'record', explorer, status, detail }))
		statuses.push(status)
	}
	return statuses
}

export function mergeInput(store: Store, explorationId: string, after = 0) {
	const opened = explorationRow(store, explorationId)
	const items = mergeItems(journal(store, opened.plan_id), opened.build, planClaims(store, opened.plan_id), after)
	const later = items.earlier.length > 0 && items.defects.length > 0
	const defects = later || (items.testers > 1 && items.defects.length > 1)
	const questions = items.questionTesters > 1 && items.questions.length > 1
	if (!defects && !questions) return null
	return {
		build: opened.build,
		count: items.defects.length,
		defects: defects ? items.defects : [],
		groups: defects ? items.groups : [],
		questions: questions ? items.questions : [],
		earlier: later ? items.earlier : [],
	}
}

export function logMerge(store: Store, explorationId: string, reply: unknown[] | undefined) {
	if (!reply?.length) return []
	const planId = explorationRow(store, explorationId).plan_id
	try {
		const entries = joinClaims(reply, planClaims(store, planId))
		return (logEntries(store, mergerActor, { explorationId, entries }).data.refused as Refused[]).map(refusalText)
	} catch (error) {
		if (!(error instanceof Refusal)) throw error
		return [`${error.message}${error.hint ? ` ${error.hint}` : ''}`]
	}
}

export function unplacedReports(store: Store, explorationId: string, after = 0) {
	const opened = explorationRow(store, explorationId)
	return unplacedMatches(journal(store, opened.plan_id), planClaims(store, opened.plan_id), opened.build, after)
}

async function mergeReports(store: Store, actor: string, explorationId: string, launch: Launch, env: Env, after = 0) {
	const input = mergeInput(store, explorationId, after)
	if (!input) return
	const session = randomUUID()
	const executable = requireChild(env, launch.context.harness)
	const call = (args: string[], prompt: string) => {
		stopIfAborted()
		const hook = childHook(store.workspace, explorationId, 'merge')
		const context = { ...launch.context, hook }
		return launchChild(
			executable,
			childArgs(context, args),
			prompt,
			store.workspace,
			childEnv(env, {}, hook, context),
			defaultRecorderTimeout,
			undefined,
			context.harness
		)
	}
	const log = (reply: unknown[] | undefined) => logMerge(store, explorationId, reply)
	const calls = [
		await call(
			['--session-id', session],
			mergerPrompt(input.build, input.defects, input.groups, input.questions, input.earlier)
		),
	]
	let refusals = calls[0].failure ? [] : log(replyArray(calls[0].result))
	if (refusals.length) {
		calls.push(await call(['--resume', session], repairPrompt(refusals)))
		refusals = log(replyArray(calls.at(-1)!.result))
	}
	const unplaced = calls.some((item) => item.failure) ? [] : unplacedReports(store, explorationId, after)
	if (unplaced.length) {
		calls.push(await call(['--resume', session], mergeAgainPrompt(unplaced)))
		refusals = [...refusals, ...log(replyArray(calls.at(-1)!.result))]
	}
	const failure = calls.find((item) => item.failure)?.failure
	event(store, actor, explorationId, {
		step: 'merge',
		explorer: null,
		status: failure?.[0] ?? 'completed',
		detail: {
			session,
			reports: input.count,
			refused: refusals.length,
			...(failure ? { reason: failure[1] } : {}),
			...(calls.some(authenticationFailed)
				? { hint: launch.context.harness === 'pi' ? piAuthenticationHint : authenticationHint }
				: {}),
			...(calls.find((item) => item.stderr)?.stderr ? { stderr: calls.find((item) => item.stderr)!.stderr } : {}),
			...usageOf(calls),
		},
	})
}

async function deriveRules(store: Store, actor: string, explorationId: string, launch: Launch, env: Env) {
	const opened = exploration(store, explorationId)
	if (!rulesNeeded(store, opened.plan_id, opened.charter.planning)) return
	const sources = ruleSources(store, opened.plan_id, opened.charter.planning)
	const names = sources.filter((source) => source.text !== null).map((source) => source.name)
	const session = randomUUID()
	const call = (args: string[], prompt: string) => {
		stopIfAborted()
		const hook = childHook(store.workspace, explorationId, 'rules')
		const context = { ...launch.context, hook }
		return launchChild(
			requireChild(env, context.harness),
			childArgs(context, args),
			prompt,
			store.workspace,
			childEnv(env, {}, hook, context),
			defaultRecorderTimeout,
			undefined,
			context.harness
		)
	}
	const calls = [await call(['--session-id', session], rulesPrompt(opened.charter.goal, sources))]
	const first = checkedRules(replyArray(calls[0].result), names)
	let checked = first
	if (!calls[0].failure && first.refusals.length) {
		calls.push(await call(['--resume', session], rulesRepairPrompt(first.refusals)))
		const again = checkedRules(replyArray(calls[1].result), names)
		if (again.rules.length) checked = again
	}
	const failure = calls.find((item) => item.failure)?.failure
	const item = {
		step: 'rules',
		explorer: null,
		status: checked.rules.length ? 'completed' : (failure?.[0] ?? 'operational_error'),
		detail: {
			session,
			calls: calls.length,
			rules: checked.rules.length,
			refused: checked.refusals.length,
			...(checked.refusals.length ? { reason: failure?.[1] ?? checked.refusals.join(' ') } : {}),
			...(calls.some(authenticationFailed)
				? { hint: launch.context.harness === 'pi' ? piAuthenticationHint : authenticationHint }
				: {}),
			...usageOf(calls),
		},
	}
	write(store, { actor, command: 'explore rules', subject: explorationId, input: item }, (operationId, at) => {
		if (checked.rules.length && rulesNeeded(store, opened.plan_id, opened.charter.planning))
			saveRules(store, operationId, opened.plan_id, checked.rules, 'derived')
		addEvent(store, explorationId, item, operationId, at)
		return { reply: completed(explorationId), subjects: [`exploration:${explorationId}`, `plan:${opened.plan_id}`] }
	})
	report(store, actor, workItems(item))
}

export function verifiedEntries(reply: unknown[] | undefined, ids: Set<string>) {
	const observations = []
	const refusals = []
	const missing = new Set(ids)
	if (!reply) return { observations: [], refusals: ['Verification needs a JSON array.'] }
	for (const [index, raw] of reply.entries()) {
		const path = `verification[${index}]`
		const problems = schemaProblems('verification', raw, path)
		if (problems.length) {
			refusals.push(...problems.map(({ text }) => `${text}.`))
			continue
		}
		const { id, seen, saw } = raw as Verification
		if (!missing.delete(id)) {
			refusals.push(`${path}/id ${JSON.stringify(id)} must name a requested problem once.`)
			continue
		}
		observations.push({ kind: 'observation', saw, [seen ? 'confirms' : 'refutes']: id })
	}
	if (missing.size) refusals.push(`Verification has no usable result for ${[...missing].join(', ')}.`)
	return { observations, refusals }
}

export function verifyInput(store: Store, explorationId: string, after = 0) {
	const opened = exploration(store, explorationId)
	const fresh = after ? newDefects(store, opened.plan_id, after) : undefined
	const items = verifyItems(planClaims(store, opened.plan_id), opened.build, fresh)
	if (!items.length) return null
	const launch = startOf(explorationEvents(store, explorationId))!
	return {
		items,
		entries: entryValues(store, explorationId),
		operations: opened.charter.operations,
		dataRules: [...(launch.dataRules ?? []), ...leaseRules(store, explorationId)],
		dataPrefix: launch.toolIdentities.verify.dataPrefix,
	}
}

async function verifyClaims(store: Store, actor: string, explorationId: string, launch: Launch, env: Env, after = 0) {
	const input = verifyInput(store, explorationId, after)
	if (!input) return
	const { items } = input
	const session = randomUUID()
	const brief = verifierBrief(items, input.entries, input.operations, input.dataRules, input.dataPrefix)
	const ask = (own: string[], prompt: string) => {
		stopIfAborted()
		const hook = childHook(store.workspace, explorationId, 'verify')
		const context = { ...launch.context, deny: storeDenyRules, hook }
		return launchChild(
			requireChild(env, context.harness),
			childArgs(context, own, launch.allow),
			prompt,
			store.workspace,
			childEnv(env, {}, hook, context, launch.allow),
			launch.timeoutSeconds,
			noteChild(store, actor, explorationId, null),
			context.harness
		)
	}
	const ids = new Set(items.map((item) => item.id))
	const calls = [await ask(['--session-id', session], brief)]
	let checked = verifiedEntries(replyArray(calls[0].failure ? undefined : calls[0].result), ids)
	if (!calls[0].failure && !checked.observations.length) {
		calls.push(await ask(['--resume', session], verifierRepairPrompt()))
		checked = verifiedEntries(replyArray(calls[1].failure ? undefined : calls[1].result), ids)
	}
	const { observations, refusals } = checked
	if (observations.length) logEntries(store, verifierActor, { explorationId, entries: observations })
	const failure = calls.find((call) => call.failure)?.failure
	const stderr = calls.find((call) => call.stderr)?.stderr
	event(store, actor, explorationId, {
		step: 'verify',
		explorer: null,
		status: observations.length ? 'completed' : calls[0].failure ? calls[0].failure[0] : 'skipped',
		detail: {
			session,
			items: items.length,
			verified: observations.length,
			...(refusals.length ? { reason: failure?.[1] ?? refusals.join(' ') } : {}),
			...(stderr ? { stderr } : {}),
			...(calls.some(authenticationFailed)
				? { hint: launch.context.harness === 'pi' ? piAuthenticationHint : authenticationHint }
				: {}),
			...usageOf(calls),
		},
	})
}

function newDefects(store: Store, planId: string, after: number) {
	return new Set(
		journal(store, planId)
			.team.filter((entry) => entry.kind === 'defect' && entry.seq > after)
			.map((entry) => entry.id)
	)
}

function hostAuthentication(store: Store, explorationId: string) {
	return explorationEvents(store, explorationId).some(
		(item) => item.detail.hint === authenticationHint || item.detail.hint === piAuthenticationHint
	)
}

function hasSavedEffort(launch: Launch) {
	return Boolean(launch.effort || Object.values(launch.testerEfforts ?? {}).some(Boolean))
}

function storeFindings(store: Store, actor: string, explorationId: string) {
	try {
		return storeFindingsRun(store, actor, explorationId)
	} catch (error) {
		return { runId: null, reason: error instanceof Error ? error.message : String(error) }
	}
}

// Ends each tester that a person stopped. This process started the testers and holds them, so it is the
// one process that ends a tester while the claim is live.
// Ends the children of each stopped tester, and reports each tester stop once.
function endStoppedTesters(
	store: Store,
	actor: string,
	explorationId: string,
	done: Set<number>,
	reported: Set<string>
) {
	const events = explorationEvents(store, explorationId)
	for (const item of events) {
		const pid = item.detail.pid
		if (item.step !== 'child' || !item.explorer || typeof pid !== 'number' || done.has(pid)) continue
		const stop = testerStopOf(events, item.explorer)
		if (!stop) continue
		done.add(pid)
		endHeld(pid)
		if (reported.has(item.explorer)) continue
		reported.add(item.explorer)
		report(store, actor, workItems(stop))
	}
}

export async function driveWork(run: BuiltinRun) {
	const store = openStore(run.workspace)
	const actor = run.work.requestedBy
	const work = { workId: run.work.workId, token: run.token }
	const { explorationId } = run.work.input as { explorationId: string }
	// The runner aborts the signal after the end of the claim is stored, and ends the children. This
	// process writes nothing then.
	const keep = () => keepToolFolders(store, explorationId)
	run.signal.addEventListener('abort', keep, { once: true })
	claim = { token: run.token, seq: 0, signal: run.signal }
	let heartbeat: NodeJS.Timeout | undefined
	const stopped = new Set<number>()
	const stopReported = new Set<string>()
	const stops = setInterval(() => {
		try {
			endStoppedTesters(store, actor, explorationId, stopped, stopReported)
		} catch (error) {
			logUnlessLost(store, error)
		}
	}, 500)
	try {
		guardWorkWrites(store, run.token)
		const { claimSeconds } = liveClaim(store, run.token).claim
		heartbeat = setInterval(() => {
			try {
				report(store, actor, [])
			} catch (error) {
				logUnlessLost(store, error)
			}
		}, claimSeconds * 250)
		if (!(await holdLease(store, actor, run))) return
		if (run.work.type === 'qa.follow') await driveFollow(store, actor, work, explorationId, run.env)
		else await driveExploration(store, actor, work, explorationId, run.env)
	} catch (error) {
		// An error after the claim was lost is the lost claim. The runner reads how the claim ended.
		if (!claimLost(store, run.token)) throw error
	} finally {
		clearInterval(heartbeat)
		clearInterval(stops)
		run.signal.removeEventListener('abort', keep)
		store.work = undefined
		claim = undefined
		closeStore(store)
	}
}

// The work touches the target only with its lease: a slot of the instance and the accounts of its testers.
// While another work holds them, this work waits under its claim and reports why. A refused lease fails
// the work.
async function holdLease(store: Store, actor: string, run: BuiltinRun) {
	let told = ''
	const leased = await awaitLease(store, actor, {
		token: run.token,
		signal: run.signal,
		waiting: (waitsFor) => {
			const text = `Waits for a lease. ${waitsFor[0] ?? ''}`.trim().slice(0, 500)
			if (text === told) return
			told = text
			report(store, actor, [{ kind: 'activity', text }])
		},
	})
	if ('grant' in leased) return true
	failWork(store, actor, { token: run.token, cause: 'resource_unavailable', reasons: leased.refused.slice(0, 10) })
	return false
}

function hostHint(launch: Launch) {
	return launch.context.harness === 'pi' ? piAuthenticationHint : authenticationHint
}

async function driveExploration(store: Store, actor: string, work: ClaimedWork, explorationId: string, env: Env) {
	try {
		event(store, actor, explorationId, {
			step: 'supervisor',
			explorer: null,
			status: 'started',
			detail: { pid: process.pid, born: bornOf(process.pid) },
		})
		const started = startOf(explorationEvents(store, explorationId))
		if (!started) throw new Refusal('prohibited', `Exploration ${explorationId} has no start.`)
		if (stopOf(explorationEvents(store, explorationId))) return
		const catalog =
			started.explorers || started.verifier
				? await discoverCatalog(
						started.context.harness ?? 'claude',
						store.workspace,
						env,
						hasSavedEffort(started)
					).catch(() => undefined)
				: undefined
		if (stopOf(explorationEvents(store, explorationId))) return
		const launch = { ...started, context: contextForEffort(started.context, catalog, started.effort ?? '') }
		if (launch.explorers) {
			await deriveRules(store, actor, explorationId, launch, env)
			const ended = await launchExplorers(store, actor, explorationId, started, env, catalog)
			const stops = explorationEvents(store, explorationId).filter(
				(item) => item.step === 'stop' && item.explorer !== null
			)
			const lastStop = stops.length === ended.length ? stops.at(-1) : undefined
			if (!lastStop)
				await recordExplorers(
					store,
					actor,
					work,
					explorationId,
					ended.filter((item) => item.calls.length === 2),
					env
				)
			for (const { explorer } of ended) keepWorkFiles(store, actor, explorationId, explorer, 'test')
			if (lastStop) {
				keepToolFolders(store, explorationId)
				// The cancel writes the stop of the exploration in its own transaction.
				cancelWork(store, lastStop.detail.actor as string, {
					workId: work.workId,
					reason: (lastStop.detail.reason as string) || 'Each tester was stopped.',
				})
				return
			}
		}
		const ok = explorationEvents(store, explorationId).filter(
			(item) => item.step === 'record' && item.status === 'completed'
		).length
		if (!ok && !workEntryCount(store, explorationId, work.workId)) {
			keepToolFolders(store, explorationId)
			const authentication = hostAuthentication(store, explorationId)
			const reason = authentication
				? 'Host authentication: no session could log in.'
				: 'No explorer session was recorded.'
			failWork(
				store,
				actor,
				{ token: work.token, cause: 'agent_unavailable', reasons: [reason] },
				{ recorded: ok, ...(authentication ? { hint: hostHint(launch) } : {}) }
			)
			return
		}
		await mergeReports(store, actor, explorationId, launch, env)
		if (launch.verifier) await verifyClaims(store, actor, explorationId, launch, env)
		removeWork(store, explorationId)
		await deriveRules(store, actor, explorationId, launch, env)
		const revision = exploredRevision(store, actor, explorationRow(store, explorationId).plan_id, explorationId)
		const findings = storeFindings(store, actor, explorationId)
		const reply = {
			...(journalEntryCount(store, explorationId) ? {} : { reason: 'The recorded sessions gave no entry.' }),
			...(revision.reason ? { revisionReason: revision.reason } : {}),
			...(findings.reason ? { findingsReason: findings.reason } : {}),
		}
		const finished = finishWork(store, actor, { token: work.token, reply })
		if (finished.status === 'rejected')
			failWork(store, actor, { token: work.token, cause: 'refused', reasons: finished.reasons }, { recorded: ok })
	} catch (error) {
		if (claimLost(store, work.token)) throw error
		keepToolFolders(store, explorationId)
		const reason = error instanceof Error ? error.message : String(error)
		failWork(
			store,
			actor,
			{ token: work.token, cause: 'agent_unavailable', reasons: [reason] },
			error instanceof Refusal && error.hint ? { hint: error.hint } : {}
		)
	}
}

export type FollowInput = { explorationId: string; allow: string[]; claudeArgs: string[]; timeoutSeconds?: number }
type FollowPlan = {
	answers: string[]
	questions: Array<{ question: string; answer: string }>
	after: number
	allow: string[]
	context: ChildContext
	modelOverride?: string
	timeoutSeconds: number
	seconds: number
	path?: 'consumer'
}

export function knownAnswersOn(
	store: Store,
	explorations: Array<{ explorationId: string; build: string }>,
	build: string
) {
	const known = new Set<string>()
	for (const { explorationId } of explorations.filter((item) => item.build === build)) {
		const { knownAnswerIds } = JSON.parse(explorationRow(store, explorationId).charter) as Charter
		if (!knownAnswerIds?.length) continue
		const events = explorationEvents(store, explorationId)
		if (events.find((event) => event.step === 'done')?.status !== 'completed') continue
		const launch = startOf(events)
		if (!launch || launch.explorers <= 0) continue
		for (const id of knownAnswerIds) known.add(id)
	}
	return known
}

export function usedAnswers(events: ExplorationEvent[]) {
	const used = new Set<string>()
	for (const item of events)
		if (item.step === 'followed' && item.status === 'completed')
			for (const id of item.detail.answers as string[]) used.add(id)
	return used
}

export function unusedAnswers(store: Store, explorationId: string) {
	const row = explorationRow(store, explorationId)
	const used = usedAnswers(explorationEvents(store, explorationId))
	return planQuestions(store, row.plan_id).filter(
		(question) => question.explorationId === explorationId && question.answerId && !used.has(question.answerId)
	)
}

function followable(events: ExplorationEvent[]) {
	return events.find((item) => item.step === 'done')?.status === 'completed'
}

function retryCommand(store: Store, id: string, launch: Launch | undefined) {
	const { plan_id, build, mode, instance_id, charter } = explorationRow(store, id)
	const { change } = JSON.parse(charter) as Charter
	const command = [
		'checkmate',
		...(launch?.path === 'session' ? ['test', plan_id, '--session'] : ['explore', 'start', plan_id]),
		'--build',
		build,
		'--mode',
		mode,
		'--instance',
		instance_id,
	]
	if (change) {
		command.push('--since', change.since, '--repo', change.repo)
		if (change.range.length === 1) command.push('--until', change.until)
	}
	if (launch) {
		command.push('--level', launch.level)
		if (launch.explorers > 0) command.push('--explorers', String(launch.explorers))
		if (launch.timeoutSeconds) command.push('--timeout', String(launch.timeoutSeconds))
		if (launch.testSeconds && launch.testSeconds !== testLevels[launch.level].testSeconds)
			command.push('--minutes', String(launch.testSeconds / 60))
		for (const rule of launch.allow ?? []) command.push('--allow', rule)
	}
	const harness = launch
		? `CHECKMATE_HARNESS=${launch.context?.harness ?? 'claude'} ${launch.inheritPiTools ? 'CHECKMATE_HOST_SESSION=1 ' : ''}`
		: ''
	return harness + command.map(shellWord).join(' ')
}

export function followCount(store: Store, explorationId: string, knownAnswers?: ReadonlySet<string>) {
	if (!followable(explorationEvents(store, explorationId))) return 0
	const answers = unusedAnswers(store, explorationId)
	return knownAnswers?.size
		? answers.filter(({ answerId }) => !answerId || !knownAnswers.has(answerId)).length
		: answers.length
}

function followReply(
	store: Store,
	id: string,
	plan: FollowPlan,
	session: boolean,
	work?: { workId: string; recorded: boolean },
	builtin = true
) {
	const row = explorationRow(store, id)
	return completed(id, {
		explorationId: id,
		planId: row.plan_id,
		build: row.build,
		answers: plan.answers.length,
		followSeconds: plan.seconds,
		next: [
			!builtin && work
				? `checkmate work show ${work.workId}`
				: `checkmate explore ${session ? 'next' : 'wait'} ${id}`,
		],
		...(work ?? {}),
	})
}

export function startFollow(store: Store, actor: string | undefined, input: FollowInput, env: Env) {
	const id = input.explorationId
	const key = `qa.follow:${id}`
	let harness: Harness = 'claude'
	let reserved = false
	authorizeBeforeEffects(store, { command: 'explore follow', subject: id })
	recoverEnded(store)
	const reply = write(store, { actor, command: 'explore follow', subject: id, input }, (operationId, at, writer) => {
		const builtin = routeOf(store, 'qa.follow').consumer === 'builtin'
		const row = explorationRow(store, id)
		const events = explorationEvents(store, id)
		const stored = startOf(events)
		const session = stored?.path === 'session'
		harness = stored?.context?.harness ?? 'claude'
		const open = openDuplicate(store, 'qa.follow', key, new Date(at))
		if (open) {
			const followed = events.findLast((item) => item.step === 'follow')!.detail as FollowPlan
			return {
				reply: followReply(
					store,
					id,
					followed,
					session,
					{ workId: open.body.workId, recorded: false },
					followed.path !== 'consumer'
				),
				subjects: [],
			}
		}
		const state = explorationState(store, id)
		requireCondition(
			stored && followable(events) && state !== 'following',
			`Exploration ${id} is ${state}. A follow-up needs a completed exploration.`,
			['failed', 'stopped', 'interrupted', 'open'].includes(state)
				? `Start a new test: ${retryCommand(store, id, stored)}`
				: `Run checkmate explore wait ${id}. Then run the follow-up again.`
		)
		if (!session && builtin) requireChild(env, harness)
		const answered = unusedAnswers(store, id)
		requireCondition(
			answered.length,
			`Exploration ${id} has no answer that a follow-up has not used.`,
			`Answer a question of the exploration first: ${gapAnswerCommand(row.plan_id, '<questionId>')}. Run checkmate explore show ${id} to read its questions.`
		)
		requireFreePlan(store, row.plan_id, at)
		requireNoLostProcesses(store)
		requireNoBuildWait(store, row.plan_id)
		requireQaPlanFirst(store, row.plan_id)
		// A consumer that is not built in owns its host: the request checks no host arguments.
		const local = session || builtin
		if (local && harness === 'pi') {
			requireWellFormed(!input.claudeArgs.length, '--claude-arg is for Claude.')
			piToolNames(input.allow)
		}
		const claudeArgs = local ? checkClaudeArgs(input.claudeArgs) : []
		const modelOverride = hostModel(claudeArgs)
		const plan: FollowPlan = {
			answers: answered.map((question) => question.answerId!),
			questions: answered.map((question) => ({ question: question.question, answer: question.answer! })),
			after: lastEntry(store),
			allow: input.allow.length ? input.allow : stored.allow,
			context: claudeArgs.length
				? {
						...stored.context,
						claudeArgs:
							modelOverride || !stored.model ? claudeArgs : [...claudeArgs, '--model', stored.model],
					}
				: stored.context,
			...(modelOverride ? { modelOverride } : {}),
			timeoutSeconds: input.timeoutSeconds ?? stored.timeoutSeconds,
			seconds: testLevels[stored.level].followSeconds,
			...(local ? {} : { path: 'consumer' as const }),
		}
		requireWellFormed(
			plan.allow.length || session || !builtin,
			'Give the tool rules of the explorers with --allow, for example --allow Read --allow Bash',
			'The host owns the permissions. Without the review UI, an explorer cannot answer a permission prompt.'
		)
		const workId = insertWork(store, operationId, at, writer, {
			type: 'qa.follow',
			subject: row.plan_id,
			input: { explorationId: id, answers: plan.answers },
			dedupeKey: key,
			deadlineSeconds: null,
			attempts: 1,
		}).body.workId
		addEvent(
			store,
			id,
			{ step: 'follow', explorer: null, status: 'started', detail: plan },
			operationId,
			at,
			workId
		)
		if (builtin && !session) reserved = reserveRunner(store.workspace, workId, 0)
		return {
			reply: followReply(store, id, plan, session, { workId, recorded: true }, local),
			subjects: [`exploration:${id}`, `plan:${row.plan_id}`, `work:${workId}`],
		}
	})
	return withRunner(store, reply, { ...env, CHECKMATE_ACTOR: actor, CHECKMATE_HARNESS: harness }, reserved)
}

function followSessions(events: ExplorationEvent[]) {
	const names = [...new Set(events.flatMap((item) => (item.explorer ? [item.explorer] : [])))]
	return names.map((explorer) => {
		const own = events.filter((item) => item.explorer === explorer)
		const last = (step: string) => own.filter((item) => item.step === step).at(-1)
		const session = (last('launch')?.detail.session ?? last('record')?.detail.session) as string | undefined
		const skipped = !session
			? `${explorer} has no session.`
			: last('end')?.detail.turn === 'study'
				? `The session of ${explorer} ended in its study turn.`
				: undefined
		return { explorer, session: session ?? '', skipped }
	})
}

async function driveFollow(store: Store, actor: string, work: ClaimedWork, explorationId: string, env: Env) {
	try {
		event(store, actor, explorationId, {
			step: 'supervisor',
			explorer: null,
			status: 'started',
			detail: { pid: process.pid, born: bornOf(process.pid) },
		})
		const events = explorationEvents(store, explorationId)
		if (stopOf(events)) return
		const plan = events.findLast((item) => item.step === 'follow')!.detail as FollowPlan
		const initial = startOf(events)!
		const followModel = hostModel(plan.context.claudeArgs)
		const catalog = await discoverCatalog(
			plan.context.harness ?? 'claude',
			store.workspace,
			env,
			hasSavedEffort(initial)
		).catch(() => undefined)
		if (stopOf(explorationEvents(store, explorationId))) return
		const launch: Launch = {
			...initial,
			...(followModel && followModel !== initial.model ? { model: followModel, modelFrom: 'host' } : {}),
			allow: plan.allow,
			context: plan.context,
			timeoutSeconds: plan.timeoutSeconds,
		}
		const sessions = followSessions(events)
		const phase = `follow-${events.filter((item) => item.step === 'follow').length}`
		const executable = requireChild(env, launch.context.harness)
		const ended = await Promise.all(
			sessions
				.filter((item) => !item.skipped)
				.map(async ({ explorer, session }) => {
					const work = explorerWork(store, explorationId, explorer, launch)
					const { folder } = work
					const model = plan.modelOverride ? undefined : initial.testerModels?.[explorer]
					const resumed =
						plan.context.harness === 'pi' && !model && !hostModel(plan.context.piArgs ?? [])
							? launchContext(store, explorationId, explorer, session)
							: undefined
					const tester =
						resumed ??
						contextForEffort(
							contextForModel(plan.context, model),
							catalog,
							plan.modelOverride
								? ''
								: (initial.testerEfforts?.[explorer] ?? (model ? '' : (initial.effort ?? '')))
						)
					const call = await watchedTurns(
						store,
						actor,
						explorationId,
						explorer,
						work,
						launch,
						env,
						executable,
						'follow-up',
						(turn) =>
							turn(
								tester,
								['--resume', session],
								`${followBrief(
									plan.questions,
									folder,
									plan.seconds,
									leaseRules(store, explorationId, explorerNames(launch.explorers).indexOf(explorer))
								)}\n${exploreRecording(folder)}`,
								'follow-up'
							)
					)
					return { explorer, session, call, tester, model }
				})
		)
		for (const { explorer, session, call, tester, model } of ended) {
			const hint = failureHint(launch, call, model)
			if (launch.context.harness === 'pi' && call.failure)
				console.error(`${explorationId}/${explorer} follow-up: ${call.failure[1]}`)
			event(store, actor, explorationId, {
				step: 'follow-turn',
				explorer,
				status: call.failure?.[0] ?? 'completed',
				detail: {
					session,
					context: tester,
					...(call.failure ? { reason: call.failure[1] } : {}),
					...(call.stderr ? { stderr: call.stderr } : {}),
					...(call.warnings ? { warnings: call.warnings } : {}),
					...(hint ? { hint } : {}),
					...usageOf([call]),
				},
			})
		}
		const recorded = (await recordExplorers(store, actor, work, explorationId, ended, env)).filter(
			(status) => status === 'completed'
		).length
		for (const { explorer } of ended) keepWorkFiles(store, actor, explorationId, explorer, phase)
		const entries = workEntryCount(store, explorationId, work.workId)
		if (recorded || entries) {
			const review = {
				...initial,
				context: contextForEffort(
					followModel && followModel !== initial.model
						? contextForModel(plan.context, initial.model ?? undefined)
						: plan.context,
					catalog,
					initial.effort ?? ''
				),
				allow: plan.allow,
				timeoutSeconds: plan.timeoutSeconds,
			}
			await mergeReports(store, actor, explorationId, review, env, plan.after)
			if (review.verifier) await verifyClaims(store, actor, explorationId, review, env, plan.after)
			removeWork(store, explorationId)
		} else keepToolFolders(store, explorationId)
		const skipped = [
			...sessions.flatMap((item) => (item.skipped ? [item.skipped] : [])),
			...ended.flatMap((item) =>
				item.call.failure ? [`${item.explorer} could not finish the follow-up: ${item.call.failure[1]}`] : []
			),
		]
		if (!recorded && !entries) {
			const reason = 'No explorer session of the follow-up was recorded.'
			failWork(
				store,
				actor,
				{ token: work.token, cause: 'agent_unavailable', reasons: [reason] },
				{
					recorded,
					answers: plan.answers,
					skipped,
					...(ended.some((item) => authenticationFailed(item.call)) ? { hint: hostHint(launch) } : {}),
				}
			)
			return
		}
		exploredRevision(store, actor, explorationRow(store, explorationId).plan_id, explorationId)
		const reply = {
			skipped,
			...(entries ? {} : { reason: 'The recorded sessions of the follow-up gave no entry.' }),
		}
		const finished = finishWork(store, actor, { token: work.token, reply })
		if (finished.status === 'rejected')
			failWork(
				store,
				actor,
				{ token: work.token, cause: 'refused', reasons: finished.reasons },
				{ recorded, answers: plan.answers, skipped }
			)
	} catch (error) {
		if (claimLost(store, work.token)) throw error
		keepToolFolders(store, explorationId)
		const reason = error instanceof Error ? error.message : String(error)
		failWork(
			store,
			actor,
			{ token: work.token, cause: 'agent_unavailable', reasons: [reason] },
			error instanceof Refusal && error.hint ? { hint: error.hint } : {}
		)
	}
}

export type StopInput = { explorationId: string; explorer?: string; reason?: string }

// True when the claim of the exploration expired: its consumer stopped before the end.
export function interruptedSupervisor(store: Store, explorationId: string) {
	const work = phaseWork(store, explorationId)
	return (work.follow ?? work.explore) === 'expired'
}

// Before a start: stores each expiry and ends the processes of each claim that has ended. This writes
// and waits, so it runs before the transaction of the start.
function recoverEnded(store: Store) {
	settleWork(store)
	endLostProcesses(store)
}

// A start is refused while the processes of a claim that is not live are not known to be gone. ended is a work
// whose claim ended in this write: its processes end after the write, and its lease holds the target until then.
export function requireNoLostProcesses(store: Store, ended?: string) {
	const held = heldByProcesses(store).filter((item) => item.workId !== ended)
	requireCondition(
		!held.length,
		`A test that has ended can still have processes: work ${held.map((item) => item.workId).join(', ')}. No new test started.`,
		'Run checkmate work recover. It ends the processes that it can prove and names the others.'
	)
}

// One test of a plan runs at a time: an exploration or a follow-up. The tests of one plan share the
// target instance and the tool folders. A claim that the clock has expired still holds the plan until
// its expiry is stored.
function requireFreePlan(store: Store, planId: string, at: string) {
	const now = new Date(at)
	const expiring = (workId: string) => showWork(store, workId, now).data.pending !== null
	const busy = listWork(store, { service: 'qa', subject: planId }, now).find(
		(work) =>
			(work.type === 'qa.explore' || work.type === 'qa.follow') &&
			(work.state === 'requested' || work.state === 'claimed' || expiring(work.workId))
	)
	requireCondition(
		!busy,
		`Plan ${planId} has a running test: work ${busy?.workId}. One test of a plan runs at a time.`,
		busy && expiring(busy.workId)
			? `The claim of work ${busy.workId} expired. Run checkmate work recover, then start the test again.`
			: `Wait for it, or stop it: checkmate work cancel ${busy?.workId} --reason "<why>".`
	)
}

export type StopRecord = { background?: boolean }

export function recordStop(store: Store, actor: string | undefined, input: StopInput & StopRecord): Reply {
	return write(
		store,
		{ actor, command: 'explore stop', subject: input.explorationId, input },
		(operationId, at, who) => insertStop(store, input, operationId, at, who)
	)
}

export function insertStop(store: Store, input: StopInput & StopRecord, operationId: string, at: string, who: string) {
	const id = input.explorationId
	const reason = input.reason?.trim() ?? ''
	const explorer = input.explorer
	const row = explorationRow(store, id)
	const events = explorationEvents(store, id)
	const state = stateOf(events, phaseWork(store, id, new Date(at)))
	requireCondition(
		explorer === undefined || startOf(events)?.path !== 'session',
		`Exploration ${id} runs in a session. Checkmate cannot end one tester of a session.`,
		`Stop the test: checkmate explore stop ${id}. Then end its testers in the session.`
	)
	requireCondition(
		runningStates.includes(state),
		`Exploration ${id} is ${state}. Only a running exploration can stop.`,
		`Run checkmate explore show ${id}.`
	)
	if (explorer !== undefined) {
		const launched = events.some((item) => item.step === 'launch' && item.explorer === explorer)
		requireCondition(
			launched,
			`Exploration ${id} has no running tester named ${explorer}.`,
			`Run checkmate explore status ${id} to read the testers.`
		)
		requireCondition(
			!testerStopOf(events, explorer) &&
				!events.some((item) => item.step === 'end' && item.explorer === explorer),
			`Tester ${explorer} of exploration ${id} has ended.`,
			`Run checkmate explore status ${id}.`
		)
	}
	addEvent(
		store,
		id,
		{
			step: 'stop',
			explorer: explorer ?? null,
			status: 'completed',
			detail: { actor: who, reason, was: state, ...(input.background ? { ending: true } : {}) },
		},
		operationId,
		at
	)
	const work = explorer === undefined ? explorationWork(store, id) : undefined
	const open = work && ['requested', 'claimed'].includes(showWork(store, work, new Date(at)).data.state as string)
	if (open) insertCancel(store, operationId, at, who, { workId: work, reason: stopWords(who, reason) })
	return {
		reply: completed(id, {
			explorationId: id,
			planId: row.plan_id,
			explorer: explorer ?? null,
			was: state,
			reason,
			actor: who,
			...(open ? { workId: work } : {}),
		}),
		subjects: [`exploration:${id}`, `plan:${row.plan_id}`, ...(open ? [`work:${work}`] : [])],
	}
}

// A stop that ends its processes in the background is pending until its stop-end step. A stop with no
// process left to end is not pending.
export function stopPending(events: ExplorationEvent[], explorer: string | null = null) {
	const stop = events.findLast((item) => item.step === 'stop' && item.explorer === explorer)
	if (!stop?.detail.ending) return false
	if (
		events
			.slice(events.lastIndexOf(stop) + 1)
			.some((item) => item.step === 'stop-end' && item.explorer === explorer)
	)
		return false
	return events.some(
		(item) =>
			(item.step === 'supervisor' || item.step === 'child') &&
			(explorer === null || item.step === 'supervisor' || item.explorer === explorer) &&
			running(item.detail.pid)
	)
}

// After a stop: waits for a stopped tester, or ends the processes of every ended claim of the
// exploration. The supervisor ends a stopped tester, because it holds the tester. Returns the processes
// that are still alive.
export function endStopped(store: Store, explorationId: string, explorer?: string) {
	if (explorer !== undefined) {
		const pid = explorationEvents(store, explorationId).findLast(
			(item) => item.step === 'child' && item.explorer === explorer
		)?.detail.pid
		if (typeof pid !== 'number') return []
		const until = Date.now() + 8000
		while (running(pid) && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
		return running(pid) ? [pid] : []
	}
	const works = all<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE type IN ('qa.explore', 'qa.follow') AND body ->> '$.input.explorationId' = ? ORDER BY rowid",
		explorationId
	).map((row) => row.work_id)
	// An expiry counts as an end only when it is stored.
	settleWork(store)
	const lost = works.flatMap((workId) => endLostProcesses(store, workId))
	if (isHeld(lost)) console.error(lostText(lost))
	keepToolFolders(store, explorationId)
	return lost.flatMap((item) => item.left)
}

// explore end acts only after a stored stop. The stop of a whole test has ended its work. The stop of one
// tester keeps the work of the test. The check runs before the end, and again inside the write of the
// stop-end step, which records the work ID. It is not the guard of a claim: the claim of a stopped test is
// gone, and the stop-end step only reports what the end found.
function stopEnd(store: Store, explorationId: string, explorer: string | undefined) {
	return (at: string) => {
		const events = explorationEvents(store, explorationId)
		requireCondition(
			events.some((item) => item.step === 'stop' && item.explorer === (explorer ?? null)),
			`Exploration ${explorationId} has no stored stop${explorer ? ` of ${explorer}` : ''}.`,
			`Run checkmate explore stop ${explorationId}.`
		)
		const workId = explorationWork(store, explorationId)
		if (workId && explorer === undefined)
			requireCondition(
				stateOfWork(store, workId, new Date(at)) !== 'claimed',
				`Work ${workId} of exploration ${explorationId} still has a live claim.`
			)
		return workId
	}
}

export function endInBackground(workspace: string, explorationId: string, explorer: string | undefined, env: Env) {
	const store = openStore(workspace, env.CHECKMATE_WORK !== undefined)
	try {
		guardWrites(store, env)
		authorizeBeforeEffects(store, { command: 'explore stop-end', subject: explorationId })
		const guard = stopEnd(store, explorationId, explorer)
		guard(new Date().toISOString())
		const left = endStopped(store, explorationId, explorer)
		store.work = guard
		event(store, env.CHECKMATE_ACTOR ?? 'checkmate', explorationId, {
			step: 'stop-end',
			explorer: explorer ?? null,
			status: left.length ? 'operational_error' : 'completed',
			detail: { left },
		})
	} finally {
		store.work = undefined
		closeStore(store)
	}
}

export function startEnding(
	store: Store,
	explorationId: string,
	actor: string,
	explorer: string | undefined,
	env: Env
) {
	const folder = join(store.workspace, '.checkmate', 'tmp')
	mkdirSync(folder, { recursive: true })
	const log = openSync(join(folder, `explore-${explorationId}.log`), 'a')
	const child = spawn(
		process.execPath,
		[
			checkmateScript(),
			'explore',
			'end',
			explorationId,
			'--workspace',
			store.workspace,
			...(explorer ? ['--explorer', explorer] : []),
		],
		{
			cwd: store.workspace,
			env: { ...env, CHECKMATE_ACTOR: actor, CHECKMATE_WORK: undefined },
			detached: true,
			stdio: ['ignore', log, log],
		}
	)
	child.unref()
}

export function stopExploration(store: Store, actor: string | undefined, input: StopInput): Reply {
	const id = input.explorationId
	const explorer = input.explorer
	authorizeBeforeEffects(store, { command: 'explore stop', subject: id })
	// A stop of a test that has ended already still ends the processes that its claim left.
	if (explorer === undefined) endStopped(store, id)
	const reply = recordStop(store, actor, input)
	const left = endStopped(store, id, explorer)
	const kept = explorer === undefined && existsSync(join(store.workspace, workFolder(id))) ? workFolder(id) : null
	return {
		...reply,
		status: left.length ? 'operational_error' : 'completed',
		reasons: left.map((pid) => `Process ${pid} is still alive.`),
		data: {
			...reply.data,
			left,
			workFolder: kept,
			...(kept ? { note: 'Reports that were not recorded stay in the work folder.' } : {}),
			next: [retryCommand(store, id, startOf(explorationEvents(store, id)))],
		},
	}
}

// How a phase ended when its work ended without a result. The work is the one record of these ends.
const workEnds = { failed: 'failed', cancelled: 'stopped', expired: 'interrupted' } as const

function endOfWork(state: string | undefined) {
	return state && Object.hasOwn(workEnds, state) ? workEnds[state as keyof typeof workEnds] : undefined
}

function followState(events: ExplorationEvent[], work: PhaseWork) {
	const follow = events.findLastIndex((item) => item.step === 'follow')
	if (follow === -1) return null
	const ended = events.slice(follow + 1).find((item) => item.step === 'followed')
	if (ended) return ended.status === 'completed' ? 'completed' : 'failed'
	return endOfWork(work.follow) ?? (stopOf(events) ? 'stopped' : 'running')
}

export function stopOf(events: ExplorationEvent[]) {
	const follow = events.findLastIndex((item) => item.step === 'follow')
	return events.slice(follow + 1).find((item) => item.step === 'stop' && item.explorer === null)
}

function testerStopOf(events: ExplorationEvent[], explorer: string) {
	return events.find((item) => item.step === 'stop' && item.explorer === explorer)
}

export function pauseOf(events: ExplorationEvent[]) {
	const last = events.findLast((item) => item.step === 'pause' || item.step === 'resume')
	return last?.step === 'pause' ? (last.detail.reason as string) : null
}

export function stateOf(events: ExplorationEvent[], work: PhaseWork) {
	if (followState(events, work) === 'running') return 'following'
	const done = events.find((item) => item.step === 'done')
	if (done) return done.status === 'completed' ? 'completed' : 'failed'
	const ended = endOfWork(work.explore)
	if (ended) return ended
	if (stopOf(events)) return 'stopped'
	if (!events.some((item) => item.step === 'start')) return 'open'
	if (work.explore === 'requested') return 'starting'
	if (events.some((item) => item.step === 'merge')) return 'verifying'
	if (events.some((item) => item.step === 'record')) return 'recording'
	return 'testing'
}

// The state of an exploration: its events say how far it came, and its work says how it ended.
export function explorationState(store: Store, explorationId: string) {
	return stateOf(explorationEvents(store, explorationId), phaseWork(store, explorationId))
}

function stopWords(actor: unknown, reason: unknown) {
	return `Stopped by ${actor}${reason ? `: ${reason}` : '.'}`
}

function stopText(stop: ExplorationEvent) {
	return stopWords(stop.detail.actor, stop.detail.reason)
}

function stopReason(events: ExplorationEvent[]) {
	const stop = stopOf(events)
	return stop ? stopText(stop) : null
}

function piExplorationDetails(detail: Record<string, unknown>): Record<string, unknown> {
	return {
		...detail,
		...(typeof detail.reason === 'string' ? { reason: piErrorText(detail.reason) } : {}),
		...(Array.isArray(detail.reasons) ? { reasons: detail.reasons.map(piErrorText).filter(Boolean) } : {}),
		...(Array.isArray(detail.stderr) ? { stderr: piStderr(detail.stderr.join('\n')) } : {}),
		...(Array.isArray(detail.skipped) ? { skipped: detail.skipped.map(piErrorText).filter(Boolean) } : {}),
	}
}

function observedModels(events: ExplorationEvent[]) {
	return [
		...new Set(
			events.flatMap(({ detail }) =>
				Array.isArray(detail.observedModels)
					? detail.observedModels.filter((model): model is string => typeof model === 'string')
					: []
			)
		),
	]
}

export function explorationStatus(store: Store, explorationId: string) {
	const row = explorationRow(store, explorationId)
	const raw = explorationEvents(store, explorationId)
	const launch = startOf(raw)
	const pi = launch?.context?.harness === 'pi'
	const events = pi
		? raw.map((item) =>
				['failed', 'operational_error', 'interrupted'].includes(item.status)
					? { ...item, detail: piExplorationDetails(item.detail) }
					: item
			)
		: raw
	const charter = JSON.parse(row.charter) as Charter
	const work = phaseWork(store, explorationId)
	const state = stateOf(events, work)
	const names = [...new Set(events.flatMap((item) => (item.explorer ? [item.explorer] : [])))]
	const runModels = observedModels(
		events.filter(
			({ explorer, step }) =>
				['rules', 'merge', 'verify'].includes(step) ||
				(step === 'end' && explorer && !launch?.testerModels?.[explorer])
		)
	)
	const explorers = names.map((explorer) => {
		const own = events.filter((item) => item.explorer === explorer)
		const last = (step: string) => own.filter((item) => item.step === step).at(-1)
		const end = last('end')
		const record = last('record')
		const models = observedModels(own.filter(({ step }) => step === 'end' || step === 'follow-turn'))
		const selection = launch?.testerModels?.[explorer] ?? launch?.model ?? null
		const stop =
			own.find((item) => item.step === 'stop') ?? (end?.status === 'completed' ? undefined : stopOf(events))
		return {
			explorer,
			actor: explorerActor(explorer),
			model: models.length === 1 ? models[0] : selection,
			...(models.length ? { observedModels: models } : {}),
			...explorationCost(own),
			session: (last('launch')?.detail.session ??
				record?.detail.session ??
				own.findLast((item) => item.detail.agent)?.detail.agent ??
				null) as string | null,
			ended: stop ? 'stopped' : (end?.status ?? null),
			recorded: record?.status ?? null,
			saved: (record?.detail.saved ?? 0) as number,
			reason: (stop ? stopText(stop) : (end?.detail.reason ?? record?.detail.reasons ?? null)) as unknown,
			hint: (end?.detail.hint ??
				(pi &&
				typeof end?.detail.reason === 'string' &&
				authenticationFailed({ failure: ['operational_error', end.detail.reason] })
					? piAuthenticationHint
					: null)) as string | null,
			stderr: (end?.detail.stderr ?? []) as string[],
			strayBasis: 'workspace_listing',
			stray: [
				...new Set(
					own.filter((item) => item.step === 'stray').flatMap((item) => item.detail.names as string[])
				),
			],
		}
	})
	const done = events.find((item) => item.step === 'done')
	const followed = events.filter((item) => item.step === 'followed').at(-1)
	const follow = followState(events, work)
	const warnings = [...new Set(events.flatMap((item) => (item.detail.warnings ?? []) as string[]))]
	return {
		...explorationTotal(store, explorationId),
		...(warnings.length ? { warnings } : {}),
		explorationId: row.exploration_id,
		workId: explorationWork(store, row.exploration_id) ?? null,
		planId: row.plan_id,
		planRevision: row.plan_revision,
		targetId: row.target_id,
		targetRevision: row.target_revision,
		build: row.build,
		mode: row.mode,
		instanceId: row.instance_id,
		state,
		path: launch ? (launch.path ?? 'process') : null,
		paused: ['completed', 'failed'].includes(state) ? null : pauseOf(events),
		level: launch?.level ?? null,
		explorerCount: launch?.explorers || explorers.length,
		model: runModels.length === 1 ? runModels[0] : (launch?.model ?? null),
		...(runModels.length ? { observedModels: runModels } : {}),
		modelFrom: launch?.modelFrom ?? null,
		verifier: launch?.verifier ?? null,
		since: charter.change?.since ?? null,
		until: charter.change?.until ?? null,
		studySeconds: launch?.studySeconds ?? null,
		testSeconds: launch?.testSeconds ?? null,
		pluginHidden: launch?.pluginHidden ?? null,
		follow,
		followReason:
			follow === 'stopped'
				? stopReason(events)
				: follow === 'interrupted'
					? 'The claim of the follow-up expired: its consumer stopped before the end.'
					: follow === 'failed'
						? ((followed?.detail.reason ?? null) as string | null)
						: null,
		explorers,
		phases: events
			.filter((item) => ['merge', 'verify', 'follow', 'followed'].includes(item.step))
			.map((item) => ({ step: item.step, status: item.status, detail: item.detail })),
		doneHint: (done?.detail.hint ?? null) as string | null,
		unchecked: [
			...new Set(
				events.flatMap(
					(item) =>
						((item.step === 'done'
							? item.detail.unchecked
							: item.step === 'followed'
								? item.detail.skipped
								: []) ?? []) as string[]
				)
			),
		],
		workFolder:
			(['failed', 'stopped', 'interrupted'].includes(state) ||
				['failed', 'stopped', 'interrupted'].includes(follow ?? '')) &&
			existsSync(join(store.workspace, workFolder(row.exploration_id)))
				? workFolder(row.exploration_id)
				: null,
		reason: (done?.detail.reason ??
			(state === 'stopped'
				? stopReason(events)
				: state === 'interrupted'
					? 'The claim of the test expired: its consumer stopped before the end.'
					: null)) as string | null,
	}
}

// A paused exploration waits for the person, so waiting on it only burns the timeout.
function pausedWait(explorationId: string, status: ReturnType<typeof explorationStatus>): Reply {
	const next = status.path === 'session' ? 'next' : 'wait'
	return {
		status: 'needs_decision',
		subject: explorationId,
		reasons: [`Exploration ${explorationId} is paused: ${status.paused}`],
		hint: `Get the answer from the person. Then run checkmate explore ${next} ${explorationId}.`,
		data: { ...status, outcome: 'paused' },
	}
}

export function waitExploration(store: Store, explorationId: string, timeoutSeconds: number): Reply {
	const until = Date.now() + timeoutSeconds * 1000
	for (;;) {
		const status = explorationStatus(store, explorationId)
		const ended = ['completed', 'failed', 'stopped', 'interrupted', 'open'].includes(status.state)
		if (!ended && status.paused) return pausedWait(explorationId, status)
		const workId =
			status.path === 'process' && ['completed', 'failed', 'stopped'].includes(status.state)
				? status.workId
				: null
		if (workId && hasOwnedProcesses(store, workId)) {
			if (Date.now() >= until)
				return {
					status: 'interrupted',
					subject: explorationId,
					reasons: [`The processes of work ${workId} have not settled after ${timeoutSeconds} seconds.`],
					hint: 'Run checkmate work recover.',
					data: { ...status, outcome: 'timeout' },
				}
		} else if (ended || Date.now() >= until) {
			const outcome = status.state === 'completed' ? 'done' : ended ? 'failed' : 'timeout'
			const events = explorationEvents(store, explorationId)
			const done = events.find((item) => item.step === 'done')
			const retry =
				status.state === 'failed' && done?.detail.recorded === 0
					? retryCommand(store, explorationId, startOf(events))
					: undefined
			const hints = [
				...status.explorers.flatMap((item) => (item.hint ? [item.hint] : [])),
				...(status.doneHint ? [status.doneHint] : []),
				...(outcome === 'done'
					? [
							`Next: checkmate status ${status.planId}. If it says waitsOn=oracle, stop here and report its open questions with the command that answers them. Do not wait again, search files, or schedule a wakeup.`,
						]
					: []),
			]
			return {
				status: outcome === 'done' ? 'completed' : outcome === 'timeout' ? 'interrupted' : 'operational_error',
				subject: explorationId,
				reasons:
					outcome === 'timeout'
						? [`Exploration ${explorationId} is ${status.state} after ${timeoutSeconds} seconds.`]
						: outcome === 'failed'
							? [status.reason ?? `Exploration ${explorationId} is ${status.state}.`]
							: [],
				...(outcome === 'timeout'
					? { hint: `Run checkmate explore wait ${explorationId} again.` }
					: hints.length
						? { hint: [...new Set(hints)].join(' ') }
						: {}),
				data: { ...status, outcome, ...(retry ? { next: [retry] } : {}) },
			}
		}
		Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pollMilliseconds)
	}
}

export function explorationReport(store: Store, explorationId: string) {
	const opened = exploration(store, explorationId)
	const state = journal(store, opened.plan_id)
	const own = state.team.filter((entry) => entry.explorationId === explorationId)
	return {
		...explorationStatus(store, explorationId),
		charter: opened.charter,
		startedAt: opened.started_at,
		claims: planClaims(store, opened.plan_id).filter((claim) => claim.explorationId === explorationId),
		questions: planQuestions(store, opened.plan_id).filter((question) => question.explorationId === explorationId),
		retests: own
			.filter((entry) => entry.kind === 'verdict')
			.map(({ id, actor, defect, result, saw, evidence }) => ({
				id,
				actor,
				defect: defect!,
				result: result!,
				saw: saw ?? null,
				evidence: evidence ?? [],
			})),
		criteria: own
			.filter((entry) => entry.kind === 'criterion')
			.map(({ id, text, source }) => ({ id, text: text!, source: source ?? null })),
		notes: own
			.filter((entry) => entry.kind === 'note')
			.map(({ id, text, area }) => ({ id, text: text!, area: area ?? null })),
		observations: own.filter((entry) => entry.kind === 'observation').length,
		observationEntries: own.filter((entry) => entry.kind === 'observation'),
		files: explorationEvents(store, explorationId)
			.filter((item) => item.step === 'files')
			.flatMap((item) =>
				(item.detail.files as Array<{ name: string; sha256: string; size: number }>).map((file) => ({
					explorer: item.explorer!,
					phase: item.detail.phase as string,
					...file,
					text: Buffer.from(
						one<{ bytes: Uint8Array }>(store, 'SELECT bytes FROM blobs WHERE sha256 = ?', file.sha256)!
							.bytes
					).toString('utf8'),
				}))
			),
	}
}
