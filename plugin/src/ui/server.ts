import { spawn } from 'node:child_process'
import type { Reply, Store } from '../store.ts'
import { recoverPiCosts } from '../pi-session-costs.ts'
import { closeStore, isBusy, openReadOnlyStore, openStore } from '../store.ts'
import {
	cancelWork,
	dispatchWork,
	endLostProcesses,
	failCauses,
	failWork,
	finishWork,
	releaseWork,
	reportWork,
	requireClaimNumber,
	requireTakeable,
	settleWork,
	startRunnerOf,
	earlierRunnerText,
	strandedText,
	takeWork,
	workDetail,
} from '../work.ts'
import type { Approval } from '../plans.ts'
import {
	adoptGaps,
	answerGap,
	approvePlan,
	decisionToken,
	editPlan,
	latestApproval,
	openPlan,
	patchPlan,
	planCandidate,
	rejectPlan,
} from '../plans.ts'
import { exportExploration, exportPlan, exportRun } from '../render.ts'
import { decideClaim, explorationRow } from '../journal.ts'
import { requestFactoryBuild, requestFactoryFix } from '../factory-work.ts'
import { requestFactoryCleanups } from '../leases.ts'
import { acceptResult, checkAssertion, closeTest, rejectResult } from '../runs.ts'
import { declaredEntryPoints, recipes } from '../recipes.ts'
import {
	addInstance,
	instanceList,
	isLocalAddress,
	readOnlyOperation,
	requireAnswer,
	retireInstance,
	setupAssumptions,
	setupTarget,
	targetList,
	targetRequest,
	targetRevision,
	urlReachable,
} from '../targets.ts'
import { closeOpenPermissions, decidePermission, openPermissions, permissionOf } from '../permissions.ts'
import {
	explorationState,
	explorationStatus,
	recordStop,
	stopPending,
	startEnding,
	startExploration,
	startFollow,
	unusedAnswers,
} from '../explorers.ts'
import { explorationEvents } from '../explorations.ts'
import { all } from '../store.ts'
import { autoMode, changeObjective, defaultBuild, hasRequest, runTest } from '../modes.ts'
import { upstreamBase } from '../change.ts'
import { levelNames, testLevels } from '../levels.ts'
import type { TestLevel } from '../levels.ts'
import {
	ruleTokens,
	requestModelText,
	testerEffortText,
	testerModelText,
	saveRequestModel,
	saveTesterRules,
	saveModels,
	saveServices,
	saveWorkspaceHarness,
	servicesSetting,
	testerRulesText,
	workspaceUiEnv,
} from '../settings.ts'
import type { Chat, Proposal, RequestContext } from '../requests.ts'
import {
	chatOf,
	decideProposal,
	unfinishedProposals,
	isEnded,
	isUnread,
	listedChats,
	markRequestRead,
	recordProposalResult,
	requestOf,
	requestStatus,
	startConversation,
	turnWork,
} from '../requests.ts'
import type { ChatOptions } from '../assistant.ts'
import { requestTurn } from '../assistant.ts'
import { planRequest } from '../plans.ts'
import type { Env } from '../sessions.ts'
import { checkmateScript, liveUi, removeUiFile, requireChild, workspaceHookToken, writeUiFile } from '../sessions.ts'
import { selectedHarness } from '../pi.ts'
import type { Harness } from '../pi.ts'
import { chatModelOrder, discoverModelCatalog } from '../model-catalog.ts'
import { launchPlan } from '../explorers.ts'
import { maxAreaCharacters, outsideRule, planRules, ticketFile } from '../rules.ts'
import { ruleMap } from '../rulemap.ts'
import { requireCondition, requireIdentifier, unusedId, validate } from '../contracts.ts'
import { actionInput } from '../actions.ts'
import { harvestExploration, storableDefects } from '../harvest.ts'
import { developerText } from '../developer.ts'
import {
	changesAfter,
	claimEvidence,
	claimsAcross,
	needsYou,
	mergedClaims,
	mergedQuestions,
	entryEvidence,
	evidenceBytes,
	operationLog,
	planDetail,
	planExplorations,
	planList,
	runDetail,
} from '../views.ts'
import { defaultActor } from '../actor.ts'
import type { BulkState } from './bulk.ts'
import type { FormState } from './forms.ts'
import type { HookOptions } from './hooks.ts'
import type { Html } from './html.ts'
import type { Context, Effects, Page, Theme } from './layout.ts'
import type { EditState } from './screens/plan-edit.ts'
import type { AdoptError } from './screens/run.ts'
import type { InstanceForm } from './screens/settings.ts'
import { claudeMissing, runningCount } from './activity.ts'
import { answerDefaults, bulkProblem, claimDefaults } from './bulk.ts'
import { formButton } from './components/button.ts'
import { heading } from './components/page-heading.ts'
import { htmlType, imageTypes } from './evidence.ts'
import { emptyState, setupRow, setupSide } from './forms.ts'
import { createHooks, sameSecret } from './hooks.ts'
import { createWorkApi } from './work-api.ts'
import type { WorkTypes } from '../work.ts'
import { actorLimit, html, plural } from './html.ts'
import { layout } from './layout.ts'
import { lifecyclePath, lifecycleProof } from './lifecycle.ts'
import { nextOpen, requestHref } from './permissions.ts'
import { screenContext } from './requests.ts'
import { reviewHref, reviewOf } from './review.ts'
import { activityPage } from './screens/activity.ts'
import { chatMessagePage } from './screens/chat-message.ts'
import { chatPage, chatsPage, planChat } from './screens/chats.ts'
import { claimPage, explorationPage, explorerFile, explorerFilePage, questionPage } from './screens/exploration.ts'
import { logPage } from './screens/log.ts'
import { assumedRows, firstRunPage, newChangePage, setupForm } from './screens/new-change.ts'
import { emptyRecord, permissionPage } from './screens/permission.ts'
import {
	candidateFromForm,
	candidateJson,
	editPage,
	emptyField,
	ownChanges,
	removedTests,
} from './screens/plan-edit.ts'
import { reviewPage } from './screens/plan-review.ts'
import { gapPage, planHistoryList, planPage, requestPage } from './screens/plan.ts'
import { homePage } from './screens/plans.ts'
import { cataloguePage } from './screens/catalogue.ts'
import { invalidRecipePage, recipePage, recipesPage } from './screens/recipes.ts'
import { runPage } from './screens/run.ts'
import { runsPage } from './screens/runs.ts'
import type { WorkPageState } from './screens/work.ts'
import type { WorkQaExecute } from '../types.ts'
import { requestQaWork, type QaType } from '../qa-work.ts'
import { systemProgram, whyNotPerson } from '../processes.ts'
import { stampChange } from '../stamps.ts'
import { peerPids } from './peer.ts'
import { emptyWorkState, testFieldNames, workPage } from './screens/work.ts'
import { forgetClaimToken, heldToken, keepClaimToken } from '../work-claims.ts'
import { formReply, jsonReply, replyField, workFormOf } from './work-forms.ts'
import {
	harnessPage,
	instanceFromForm,
	servicesFromForm,
	servicesPage,
	targetPage,
	targetsPage,
} from './screens/settings.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, resolve } from 'node:path'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

export type UiOptions = HookOptions & {
	workspace: string
	port?: number
	newHookToken?: boolean
	defaultActor?: string
	env?: Env
	catalogue?: boolean
	workTypes?: WorkTypes
}

export type Ui = { url: string; close(): Promise<void> }

type Request = { req: IncomingMessage; res: ServerResponse; url: URL; cookies: Record<string, string> }
type Client = { res: ServerResponse; subjects: Set<string>; last: number }
type Change = ReturnType<typeof changesAfter>[number]

const id = '[A-Za-z0-9][A-Za-z0-9_-]{0,95}'
const chatId = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const routes = {
	plan: new RegExp(`^/plans/(${id})@([1-9][0-9]{0,8})$`),
	latestPlan: new RegExp(`^/plans/(${id})$`),
	request: new RegExp(`^/plans/(${id})/request$`),
	handoff: new RegExp(`^/plans/(${id})/handoff$`),
	planFactory: new RegExp(`^/plans/(${id})/factory-(build|fix)$`),
	rules: new RegExp(`^/plans/(${id})/rules$`),
	rule: new RegExp(`^/plans/(${id})/rules/(R[1-9][0-9]{0,3})$`),
	removeRule: new RegExp(`^/plans/(${id})/rules/(R[1-9][0-9]{0,3})/remove$`),
	defectText: new RegExp(`^/plans/(${id})/defects\\.txt$`),
	startTest: new RegExp(`^/plans/(${id})/test$`),
	startFollow: new RegExp(`^/plans/(${id})/follow$`),
	harvest: new RegExp(`^/plans/(${id})/harvest$`),
	planQa: new RegExp(`^/plans/(${id})/qa/(plan|revise)$`),
	runQa: new RegExp(`^/runs/(${id})/qa/execute$`),
	permit: new RegExp(`^/permissions/(${id})/(P[1-9][0-9]{0,8})$`),
	requestPage: /^\/requests\/(R[1-9][0-9]{0,8})$/,
	chatPage: new RegExp(`^/chats/(${chatId})$`),
	chatMessage: new RegExp(`^/chats/(${chatId})/messages/(R[1-9][0-9]{0,8})$`),
	chatTurn: new RegExp(`^/chats/(${chatId})/turns$`),
	planChatPost: new RegExp(`^(/plans/(${id})(?:@([1-9][0-9]{0,8}))?)/chats(?:/(${chatId})/turns)?$`),
	stopRequest: /^\/requests\/(R[1-9][0-9]{0,8})\/stop$/,
	proposal: /^\/requests\/(R[1-9][0-9]{0,8})\/proposals\/(P[1-9][0-9]{0,8})\/(confirm|dismiss)$/,
	permitMany: /^\/permissions\/bulk$/,
	stopRun: new RegExp(`^/explorations/(${id})/stop$`),
	stopTester: new RegExp(`^/explorations/(${id})/explorers/(${id})/stop$`),
	gap: new RegExp(`^/plans/(${id})@([1-9][0-9]{0,8})/gaps/(${id})$`),
	edit: new RegExp(`^/plans/(${id})@([1-9][0-9]{0,8})/edit$`),
	history: new RegExp(`^/plans/(${id})@([1-9][0-9]{0,8})/history$`),
	planExport: new RegExp(`^/plans/(${id})@([1-9][0-9]{0,8})/export\\.(html|md|json)$`),
	run: new RegExp(`^/runs/(${id})$`),
	runGap: new RegExp(`^/runs/(${id})/gaps/(${id})$`),
	report: new RegExp(`^/runs/(${id})/report\\.(html|md|json|junit)$`),
	evidence: /^\/evidence\/([0-9A-Z]{26})$/,
	target: new RegExp(`^/settings/targets/(${id})$`),
	recipe: new RegExp(`^/settings/recipes/(${id})$`),
	addInstance: new RegExp(`^/settings/targets/(${id})/instances$`),
	retireInstance: new RegExp(`^/settings/targets/(${id})/instances/(${id})/retire$`),
	exploration: new RegExp(`^/explorations/(${id})$`),
	explorerFile: new RegExp(`^/explorations/(${id})/explorers/(${id})/(${id})/([a-z-]+\\.md)$`),
	explorationExport: new RegExp(`^/explorations/(${id})/export\\.(md|json)$`),
	question: new RegExp(`^/explorations/(${id})/questions/(${id}/${id})$`),
	claim: new RegExp(`^/explorations/(${id})/claims/(${id}/${id})$`),
	claimEvidence: new RegExp(`^/explorations/(${id})/claims/(${id}/${id})/evidence/([0-9]{1,3})$`),
	entryEvidence: new RegExp(`^/explorations/(${id})/entries/(${id}/${id})/evidence/([0-9]{1,3})$`),
	work: new RegExp(`^/work/(${id})$`),
	workAction: new RegExp(`^/work/(${id})/(take|report|finish|fail|release|stop|check|close)$`),
}
const contentSecurityPolicy =
	"default-src 'self'; img-src 'self' data:; style-src 'self' https://fonts.googleapis.com; script-src 'self'; connect-src 'self'; font-src https://fonts.gstatic.com; frame-ancestors 'none'; form-action 'self'"
const previewPolicy =
	"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"
const documentTypes: Record<string, string> = {
	html: 'text/html; charset=utf-8',
	md: 'text/markdown; charset=utf-8',
	json: 'application/json; charset=utf-8',
	junit: 'application/xml; charset=utf-8',
}
const themes: Theme[] = ['crt', 'contrast']
const effectsChoices: Effects[] = ['auto', 'on', 'off']
const maxForm = 256 * 1024

function directory(candidates: string[], file: string) {
	for (const candidate of candidates) {
		const path = fileURLToPath(new URL(candidate, import.meta.url))
		if (existsSync(path + file)) return path
	}
	throw new Error(`Checkmate UI files are missing: ${file} not found in ${candidates.join(', ')}`)
}

function assets() {
	const files = directory(['./assets/', '../src/ui/assets/', '../plugin/src/ui/assets/'], 'favicon.svg')
	const read = (name: string) => readFileSync(files + name)
	const client = directory(['./', '../../dist/'], 'client.js')
	// scripts/build-plugin.ts joins the stylesheets of plugin/src/ui/ into plugin/dist/style.css.
	const styles = directory(['./', '../../dist/'], 'style.css')
	return {
		'/assets/style.css': { type: 'text/css; charset=utf-8', body: readFileSync(`${styles}style.css`) },
		'/assets/client.js': { type: 'text/javascript; charset=utf-8', body: readFileSync(`${client}client.js`) },
		'/assets/favicon.svg': { type: 'image/svg+xml', body: read('favicon.svg') },
	}
}

function securityHeaders(): Record<string, string> {
	return {
		'Content-Security-Policy': contentSecurityPolicy,
		'X-Content-Type-Options': 'nosniff',
		'Referrer-Policy': 'same-origin',
		'X-Frame-Options': 'DENY',
	}
}

function send(
	res: ServerResponse,
	status: number,
	type: string,
	body: string | Uint8Array,
	headers: Record<string, string | string[]> = {}
) {
	res.writeHead(status, { ...securityHeaders(), 'Content-Type': type, 'Cache-Control': 'no-store', ...headers })
	res.end(body)
}

function redirect(res: ServerResponse, location: string, cookies: string[] = []) {
	res.writeHead(303, { ...securityHeaders(), Location: location, 'Set-Cookie': cookies })
	res.end()
}

function parseCookies(header: string | undefined) {
	const cookies: Record<string, string> = {}
	for (const part of (header ?? '').split(';')) {
		const index = part.indexOf('=')
		if (index < 0) continue
		try {
			cookies[part.slice(0, index).trim()] = decodeURIComponent(part.slice(index + 1).trim())
		} catch {}
	}
	return cookies
}

function cookie(name: string, value: string, maxAge = 60 * 60 * 24 * 365) {
	return `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; SameSite=Strict`
}

function readForm(req: IncomingMessage): Promise<URLSearchParams | null> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = []
		let length = 0
		req.on('data', (chunk: Buffer) => {
			length += chunk.length
			if (length <= maxForm) chunks.push(chunk)
		})
		req.on('end', () =>
			resolve(length > maxForm ? null : new URLSearchParams(Buffer.concat(chunks).toString('utf8')))
		)
		req.on('error', reject)
	})
}

function hostOf(address: string) {
	try {
		return new URL(address).host || address
	} catch {
		return address
	}
}

function safeBack(value: string | null) {
	if (!value) return '/'
	try {
		const decoded = decodeURIComponent(value)
		return /^\/[^/\\]/.test(decoded) && /^[\x21-\x7e]+$/.test(decoded) && !decoded.includes('\\') ? value : '/'
	} catch {
		return '/'
	}
}

function attachmentName(name: string) {
	const plain = name.replace(/[^A-Za-z0-9._-]/g, '_')
	return `filename="${plain}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function notFoundError(message: string) {
	return /^Unknown|has no revision|not found/i.test(message)
}

function plainMessage(error: unknown) {
	const message = error instanceof Error ? error.message : String(error)
	const schema = /^Invalid [\w-]+: (.+)$/.exec(message)
	if (!schema || !/ must /.test(schema[1])) return message
	return schema[1]
		.split(', ')
		.map((problem) => {
			const [path, rule] = problem.split(/ must (.*)/)
			const place = path
				.split('/')
				.slice(1)
				.map((part) =>
					/^\d+$/.test(part) ? String(Number(part) + 1) : part.replace(/([a-z])([A-Z])/g, '$1 $2')
				)
				.join(' ')
			const what = place ? place[0].toUpperCase() + place.slice(1) : 'The form'
			if (/fewer than 1 characters|fewer than 1 items/.test(rule)) return `${what} cannot be empty.`
			return `${what} is not valid.`
		})
		.join(' ')
}

export async function startUi(options: UiOptions): Promise<Ui> {
	const files = assets()
	const store = openStore(options.workspace)
	await recoverPiCosts(store, options.env ?? process.env).catch(() => {
		;(options.log ?? console.error)(
			'Could not recover archived Pi costs. The UI will use the costs in the workspace.'
		)
	})
	const watch = openReadOnlyStore(options.workspace)
	const csrf = randomBytes(24).toString('hex')
	const hookToken = workspaceHookToken(options.workspace, options.newHookToken)
	const hooks = createHooks(store, hookToken, options)
	const workApi = createWorkApi(store, options.workspace, options.workTypes)
	const env = { ...(options.env ?? process.env) }
	// The lsof of the check of a sender, found once at the start. CHECKMATE_LSOF names another one: the person
	// starts the server, and an agent cannot change the environment of a running server.
	const lsof = env.CHECKMATE_LSOF ?? systemProgram(['/usr/sbin/lsof', '/usr/bin/lsof'])
	const workspace = realpathSync(options.workspace)
	const pendingModels = new Map<string, ReturnType<typeof discoverModelCatalog>>()
	const launchEnv = () => workspaceUiEnv(store, env)
	// A chat turn is assistant.turn work. Its runner starts at once; the timer starts a turn that waits.
	function askTurn(
		actor: string,
		input: { text: string; context: RequestContext; chatId?: string | null; selection?: ChatOptions }
	) {
		const requestId = requestTurn(store, actor, env, input)
		const runner = startRunnerOf(store, turnWork(store, requestId)!, launchEnv())
		if (runner?.startsWith('not started')) (options.log ?? console.error)(runner)
		return requestId
	}

	function stopTurn(actor: string, requestId: string, reason: string) {
		const found = requestOf(store, requestId)
		if (!found || isEnded(found)) return
		const why = reason || (found.state === 'waiting' ? 'Stopped before it started.' : 'Stopped by you.')
		cancelWork(store, actor, { workId: found.workId, reason: why })
	}
	const fallbackActor = options.defaultActor ?? defaultActor(options.workspace, process.env) ?? ''
	const clients = new Set<Client>()
	let port = 0
	let closed = false

	const latestRowid = (source: Store) => operationLog(source, { limit: 1 })[0]?.rowid ?? 0
	const dataVersion = () => Number(watch.db.prepare('PRAGMA data_version').get()?.data_version ?? 0)
	let version = dataVersion()
	let cursor = latestRowid(watch)

	function deliver(client: Client, change: Change) {
		if (change.rowid <= client.last) return
		const matched = client.subjects.has('*')
			? change.subjects
			: change.subjects.filter((subject) => client.subjects.has(subject))
		if (!matched.length && !client.subjects.has('*')) return
		client.last = change.rowid
		client.res.write(`id: ${change.rowid}\ndata: ${matched.join(',') || '*'}\n\n`)
	}

	const poll = setInterval(() => {
		const current = dataVersion()
		if (current === version) return
		version = current
		hooks.release()
		const changes = changesAfter(watch, cursor)
		if (!changes.length) return
		cursor = changes[changes.length - 1].rowid
		for (const client of clients) for (const change of changes) deliver(client, change)
	}, 250)
	const watchedStates = () =>
		all<{ exploration_id: string }>(
			watch,
			"SELECT DISTINCT exploration_id FROM exploration_events e WHERE step = 'supervisor' AND NOT EXISTS (SELECT 1 FROM exploration_events d WHERE d.exploration_id = e.exploration_id AND d.rowid > e.rowid AND d.step IN ('done', 'followed', 'stop'))"
		)
			.map((row) => `${row.exploration_id}:${explorationState(watch, row.exploration_id)}`)
			.join(',')
	let supervisors = watchedStates()
	const supervisorWatch = setInterval(() => {
		const current = watchedStates()
		if (current === supervisors) return
		supervisors = current
		hooks.release()
		for (const client of clients) client.res.write('data: *\n\n')
	}, 1000)
	let workFailures = ''
	const workWatch = setInterval(() => {
		try {
			settleWork(store)
			endLostProcesses(store)
			// It runs no command, so it is safe in the server. The data is free only after the processes are gone.
			requestFactoryCleanups(store)
			const dispatched = dispatchWork(store, launchEnv(), true)
			recoverProposals()
			const failures = [...dispatched.failed, ...dispatched.stranded.map(strandedText)].join('\n')
			if (failures && failures !== workFailures) (options.log ?? console.error)(failures)
			workFailures = failures
		} catch (error) {
			if (!isBusy(error)) (options.log ?? console.error)(`Could not settle work: ${(error as Error).message}`)
		}
	}, 1000)
	const recipeFolder = join(workspace, '.checkmate', 'recipes')
	const recipeFiles = () => {
		try {
			return readdirSync(recipeFolder)
				.sort()
				.map((name) => {
					const file = statSync(join(recipeFolder, name), { throwIfNoEntry: false })
					return `${name}:${file?.size}:${file?.mtimeMs}`
				})
				.join(',')
		} catch {
			return ''
		}
	}
	let recipeState = recipeFiles()
	const recipeWatch = setInterval(() => {
		const current = recipeFiles()
		if (current === recipeState) return
		recipeState = current
		for (const client of clients)
			if (client.subjects.has('recipes') || client.subjects.has('*')) client.res.write('data: recipes\n\n')
	}, 1000)
	const heartbeat = setInterval(() => {
		for (const client of clients) client.res.write(': heartbeat\n\n')
	}, 15_000)

	function context(request: Request, path = request.url.pathname + request.url.search): Context {
		const theme = themes.includes(request.cookies.checkmate_theme as Theme)
			? (request.cookies.checkmate_theme as Theme)
			: 'crt'
		const effects = effectsChoices.includes(request.cookies.checkmate_effects as Effects)
			? (request.cookies.checkmate_effects as Effects)
			: 'auto'
		return {
			path,
			csrf,
			actor: request.cookies.checkmate_actor?.trim().slice(0, actorLimit) || fallbackActor || null,
			theme,
			effects,
			toast:
				(request.req.headers['sec-fetch-mode'] ?? 'navigate') === 'navigate' ||
				request.req.headers['x-checkmate-queue'] === '1'
					? request.cookies.checkmate_toast || null
					: null,
			queueCount: needsYou(store).urgent,
			permissions: openPermissions(store).length,
			requests: requestStatus(store),
			running: runningCount(store),
			cursor: latestRowid(store),
			workspace: options.workspace,
			harness: selectedHarness(workspaceUiEnv(store, env)),
			testerRules: testerRulesText(store, selectedHarness(workspaceUiEnv(store, env))),
		}
	}

	function render(request: Request, page: Page, extraCookies: string[] = []) {
		const shown = context(request)
		const cookies = [...extraCookies]
		if (shown.toast) cookies.push(cookie('checkmate_toast', '', 0))
		const subjects = [...page.subjects, 'permissions', 'requests']
		send(request.res, page.status ?? 200, 'text/html; charset=utf-8', layout(shown, { ...page, subjects }).html, {
			'Set-Cookie': cookies,
			Vary: 'Cookie',
		})
	}

	function errorPage(request: Request, status: number, title: string, message: string) {
		render(request, {
			title,
			section: null,
			subjects: ['inbox'],
			status,
			back: '/',
			body: html`${heading({ title, sub: message })}
				<p class="e84-actions">
					${formButton({ label: 'Needs you', href: '/', emphasis: 'primary' })}
					${formButton({ label: 'Plans', href: '/plans' })} ${formButton({ label: 'Runs', href: '/runs' })}
				</p>`,
		})
	}

	function nextItem(flash: string, actorCookie: string[], form: URLSearchParams) {
		return {
			location: safeBack(form.get('return') ?? '/'),
			cookies: [...actorCookie, cookie('checkmate_toast', flash, 60)],
		}
	}

	function inQueue(
		request: Request,
		form: URLSearchParams,
		page: () => Page,
		state: FormState,
		gap?: { planId: string; revision: number; id: string }
	) {
		const key = gap ? `g:${gap.id}` : form.get('item')
		if (form.get('return') === null || key === null) return page
		const back = safeBack(form.get('return'))
		const url = new URL(back, request.url)
		const run = routes.run.exec(url.pathname)
		if (run && !gap) return () => runPage(store, context(request, back), run[1], url.searchParams, state)
		const plan = routes.latestPlan.exec(url.pathname)
		if (plan && (!gap || gap.planId === plan[1]))
			return () =>
				reviewPage(store, context(request, back), plan[1], url.searchParams, {
					key,
					state,
					subject: gap ? `${gap.planId}@${gap.revision} · ${gap.id}` : undefined,
				})
		return page
	}

	function serveClaimEvidence(request: Request, explorationId: string, claimId: string, index: number) {
		serveFile(request, claimEvidence(store, planOfExploration(explorationId), claimId, index))
	}

	function serveFile(request: Request, evidence: { name: string; mediaType: string; bytes: Uint8Array }) {
		if (evidence.mediaType === htmlType && request.url.searchParams.get('preview') === '1') {
			const theme = request.url.searchParams.get('theme') ?? request.cookies.checkmate_theme
			const scheme = theme === 'crt' || theme === 'contrast' ? 'dark' : 'light dark'
			const [first, second] = evidence.bytes
			const bigEndian = first === 0xfe && second === 0xff
			const utf16 = bigEndian || (first === 0xff && second === 0xfe)
			const style = Buffer.from(
				`<style>:where(:root) { color-scheme: ${scheme} }</style>`,
				utf16 ? 'utf16le' : 'utf8'
			)
			if (bigEndian) style.swap16()
			return send(request.res, 200, htmlType, Buffer.concat([evidence.bytes, style]), {
				'Content-Security-Policy': previewPolicy,
				'Referrer-Policy': 'no-referrer',
				'X-Frame-Options': 'SAMEORIGIN',
			})
		}
		const inline = imageTypes.includes(evidence.mediaType) || evidence.mediaType === 'text/plain'
		send(request.res, 200, evidence.mediaType, evidence.bytes, {
			'Content-Disposition': `${inline ? 'inline' : 'attachment'}; ${attachmentName(evidence.name)}`,
			'Cache-Control': 'private, max-age=31536000, immutable',
		})
	}

	function serveEvidence(request: Request, evidenceId: string) {
		let evidence
		try {
			evidence = evidenceBytes(store, evidenceId)
		} catch {
			return errorPage(request, 404, 'Evidence not found', `Checkmate has no evidence ${evidenceId}.`)
		}
		serveFile(request, evidence)
	}

	function download(request: Request, body: string, format: string, name: string) {
		send(request.res, 200, documentTypes[format], body, {
			'Content-Disposition': `attachment; ${attachmentName(name)}`,
		})
	}

	function events(request: Request) {
		const subjects = new Set(
			(request.url.searchParams.get('subjects') ?? '')
				.split(',')
				.map((subject) => subject.trim())
				.filter(Boolean)
		)
		const header = request.req.headers['last-event-id']
		const after = Number(header ?? request.url.searchParams.get('after') ?? Number.NaN)
		request.res.writeHead(200, {
			...securityHeaders(),
			'Content-Type': 'text/event-stream; charset=utf-8',
			'Cache-Control': 'no-store',
			Connection: 'keep-alive',
		})
		request.res.write('retry: 2000\n\n')
		const client: Client = { res: request.res, subjects, last: -1 }
		if (Number.isInteger(after) && after >= 0) {
			client.last = after
			for (const change of changesAfter(watch, after)) deliver(client, change)
		} else client.last = cursor
		clients.add(client)
		request.req.on('close', () => clients.delete(client))
	}

	function get(request: Request) {
		const { pathname, searchParams } = request.url
		const asset = files[pathname as keyof typeof files]
		if (asset && typeof asset === 'object')
			return send(request.res, 200, asset.type, asset.body, { 'Cache-Control': 'no-cache' })
		if (pathname === '/events') return events(request)
		if (pathname === '/settings/harness/models') return modelCatalog(request)
		if (pathname === '/settings/harness/tester-count') return testerCount(request)
		if (pathname === '/find')
			return send(
				request.res,
				200,
				'application/json; charset=utf-8',
				JSON.stringify(find(searchParams.get('q') ?? '')),
				{
					'Cache-Control': 'no-store',
				}
			)
		const evidence = routes.evidence.exec(pathname)
		if (evidence) return serveEvidence(request, evidence[1])
		const shown = context(request)
		if (pathname === '/' && searchParams.has('item')) return redirect(request.res, oldItem(searchParams))
		if (pathname === '/') return render(request, startOfHome(shown))
		if (pathname === '/setup')
			return render(request, targetsPage(store, shown, setupForm(shown, store.workspace, undefined, true)))
		if (pathname === '/new')
			return render(request, newChangePage(shown, changeDefaults(searchParams.get('target')), false))
		if (pathname === '/inbox' || pathname === '/plans') return redirect(request.res, '/')
		if (pathname === '/claims') return redirect(request.res, oldItem(searchParams, 'all'))
		if (options.catalogue && pathname === '/catalogue') return render(request, cataloguePage())
		if (pathname === '/runs') return render(request, runsPage(store, searchParams))
		if (pathname === '/log') return render(request, logPage(store, searchParams))
		if (pathname === '/activity')
			return render(request, activityPage(store, shown, searchParams, { build: defaultBuild(store.workspace) }))
		if (pathname === '/permissions') return firstRequest(request)
		const asked = routes.permit.exec(pathname)
		if (asked) return permissionRecord(request, asked[1], asked[2])
		if (pathname === '/settings/claude') return redirect(request.res, '/settings/harness')
		if (pathname === '/settings/harness')
			return render(request, harnessPage(store, shown, env, null, null, null, searchParams.get('section') ?? ''))
		if (pathname === '/settings/services')
			return render(request, servicesPage(store, shown, null, searchParams.get('section') ?? ''))
		if (pathname === '/chats') return render(request, chatsPage(store, shown, searchParams, env))
		const chat = routes.chatPage.exec(pathname)
		if (chat) return openChat(request, chat[1])
		const message = routes.chatMessage.exec(pathname)
		if (message) return messageRecord(request, message[2], message[1])
		if (pathname === '/requests') return redirect(request.res, '/chats')
		const askedRequest = routes.requestPage.exec(pathname)
		if (askedRequest) return messageRecord(request, askedRequest[1])
		if (pathname === '/actor') return render(request, actorPage(shown, safeBack(searchParams.get('back'))))
		if (pathname === '/settings') return redirect(request.res, '/settings/targets')
		if (pathname === '/settings/targets') return render(request, targetsPage(store, shown))
		if (pathname === '/settings/recipes') return render(request, recipesPage(options.workspace))
		if (pathname === '/settings/invalid-recipes') {
			const file = searchParams.get('file') ?? ''
			const page = invalidRecipePage(options.workspace, file)
			if (!page)
				return errorPage(request, 404, 'Recipe not found', `Checkmate has no invalid recipe file ${file}.`)
			return render(request, page)
		}
		const recipe = routes.recipe.exec(pathname)
		if (recipe) {
			const page = recipePage(options.workspace, recipe[1])
			if (!page) return errorPage(request, 404, 'Recipe not found', `Checkmate has no recipe ${recipe[1]}.`)
			return render(request, page)
		}
		const target = routes.target.exec(pathname)
		if (target) {
			const revision = searchParams.get('revision')
			const number = revision && /^[1-9][0-9]{0,8}$/.test(revision) ? Number(revision) : null
			const kept = keptInstance(request)
			return render(
				request,
				targetPage(store, shown, target[1], number, kept),
				kept ? [cookie('checkmate_instance', '', 0)] : []
			)
		}
		const latest = routes.latestPlan.exec(pathname)
		if (latest) return openPlanPage(request, reviewPage(store, shown, latest[1], searchParams), latest[1])
		const defectText = routes.defectText.exec(pathname)
		if (defectText)
			return send(
				request.res,
				200,
				'text/plain; charset=utf-8',
				developerText(store, defectText[1], searchParams.getAll('claim')),
				{ 'Cache-Control': 'no-store' }
			)
		const requested = routes.request.exec(pathname)
		if (requested) return render(request, requestPage(store, shown, requested[1]))
		const plan = routes.plan.exec(pathname)
		if (plan)
			return openPlanPage(
				request,
				planPage(
					store,
					shown,
					plan[1],
					Number(plan[2]),
					null,
					searchParams.get('history') === 'all',
					searchParams.has('chat') || searchParams.get('newChat') === '1'
				),
				plan[1]
			)
		const edit = routes.edit.exec(pathname)
		if (edit) return render(request, editPage(store, shown, edit[1], Number(edit[2])))
		const history = routes.history.exec(pathname)
		if (history) {
			const detail = planDetail(store, history[1], Number(history[2]))
			return send(request.res, 200, 'text/html; charset=utf-8', planHistoryList(store, detail, true).html)
		}
		const planExport = routes.planExport.exec(pathname)
		if (planExport) {
			const [, planId, revision, format] = planExport
			const body = exportPlan(store, `${planId}@${revision}`, format)
			return download(request, body, format, `${planId}-${revision}-plan.${format}`)
		}
		const report = routes.report.exec(pathname)
		if (report) {
			const [, runId, format] = report
			if (!runDetail(store, runId).result)
				return errorPage(
					request,
					409,
					'Report not ready',
					`${runId} is in progress. The report is ready when it finishes.`
				)
			const name = format === 'junit' ? `${runId}-junit.xml` : `${runId}-report.${format}`
			return download(request, exportRun(store, runId, format), format, name)
		}
		const exploration = routes.exploration.exec(pathname)
		if (exploration) return render(request, explorationPage(store, shown, exploration[1], searchParams))
		const file = routes.explorerFile.exec(pathname)
		if (file && searchParams.has('download')) {
			const [, explorationId, explorer, phase, name] = file
			const saved = explorerFile(store, explorationId, explorer, phase, name)
			return download(request, saved.text, 'md', `${explorationId}-${explorer}-${name}`)
		}
		if (file) return render(request, explorerFilePage(store, file[1], file[2], file[3], file[4]))
		const explorationExport = routes.explorationExport.exec(pathname)
		if (explorationExport) {
			const [, explorationId, format] = explorationExport
			return download(
				request,
				exportExploration(store, explorationId, format),
				format,
				`${explorationId}-report.${format}`
			)
		}
		const question = routes.question.exec(pathname)
		if (question) return redirect(request.res, recordHref(question[1], `q:${question[2]}`, searchParams))
		const claim = routes.claim.exec(pathname)
		if (claim) return redirect(request.res, recordHref(claim[1], `c:${claim[2]}`, searchParams))
		const claimFile = routes.claimEvidence.exec(pathname)
		if (claimFile) return serveClaimEvidence(request, claimFile[1], claimFile[2], Number(claimFile[3]))
		const entryFile = routes.entryEvidence.exec(pathname)
		if (entryFile) return serveFile(request, entryEvidence(store, entryFile[1], entryFile[2], Number(entryFile[3])))
		const gap = routes.gap.exec(pathname)
		if (gap) return render(request, gapPage(store, shown, gap[1], Number(gap[2]), gap[3]))
		const run = routes.run.exec(pathname)
		if (run) return render(request, runPage(store, shown, run[1], searchParams))
		const work = routes.work.exec(pathname)
		if (work) return openWork(request, work[1])
		return errorPage(request, 404, 'Page not found', `Checkmate has no page at ${pathname}. Start from Needs you.`)
	}

	// The address of an instance: the value of its first url entry. A target without one has no address.
	function addressOf(targetId: string, entries: Record<string, string>) {
		const entry = targetRequest(store, targetId).entryPoints.find((item) => item.kind === 'url')
		return entry ? entries[entry.name] : undefined
	}

	function changeDefaults(target: string | null) {
		const where = (address: string | undefined) => ({
			address: address ? hostOf(address) : null,
			local: address ? !URL.canParse(address) || isLocalAddress(address) : true,
		})
		const targets = targetList(store).map((item) => {
			const active = activeInstances(item.targetId)
			return {
				targetId: item.targetId,
				...where(active[0] && addressOf(item.targetId, active[0].entries)),
				instances:
					active.length < 2
						? []
						: active.map((one) => ({
								id: one.instanceId,
								...where(addressOf(item.targetId, one.entries)),
							})),
			}
		})
		return { build: defaultBuild(store.workspace), target: target ?? '', targets }
	}

	function startOfHome(shown: Context) {
		if (!targetList(store).length) return firstRunPage(store.workspace, shown, true)
		if (!planList(store).length) return newChangePage(shown, changeDefaults(null), true)
		return homePage(store)
	}

	function cameFrom(request: Request) {
		const referer = request.req.headers.referer
		if (!referer || !URL.canParse(referer)) return '/'
		const from = new URL(referer)
		return from.host === request.req.headers.host && from.pathname === '/new' ? `/new${from.search}` : '/'
	}

	function actorPage(shown: Context, back: string): Page {
		return {
			title: 'Your name',
			frame: 'Your name',
			section: null,
			subjects: ['inbox'],
			body: html`<p class="e84-lede">Checkmate records this name with each decision you make in this browser.</p>
				<div class="e84-split e84-start__split">
					<form method="post" action="/actor" class="e84-form e84-start">
						<input type="hidden" name="csrf" value="${csrf}" />
						<input type="hidden" name="back" value="${back}" />
						<div class="e84-setup">
							${setupRow({
								id: 'actor-name',
								label: 'Name',
								control: html`<input
									class="e84-input"
									id="actor-name"
									name="actor"
									required
									maxlength="${actorLimit}"
									autocomplete="name"
									value="${shown.actor ?? ''}"
								/>`,
							})}
						</div>
						<div class="e84-actions e84-start__actions">
							${formButton({ label: 'Save name', emphasis: 'primary' })}
							${formButton({ label: 'Cancel', href: back })}
						</div>
					</form>
					${setupSide({ help: html`<p>Checkmate keeps the name in a cookie of this browser and records it with each decision.</p>` })}
				</div>`,
		}
	}

	function actorFrom(request: Request, form: URLSearchParams) {
		const typed = form.get('actor')?.trim().slice(0, actorLimit) ?? ''
		const actor = typed || request.cookies.checkmate_actor?.trim() || fallbackActor
		return { actor, cookies: typed ? [cookie('checkmate_actor', typed)] : [] }
	}

	function keptInstance(request: Request): InstanceForm | null {
		try {
			const kept = JSON.parse(request.cookies.checkmate_instance ?? '')
			return typeof kept?.error === 'string' && typeof kept.values === 'object' ? kept : null
		} catch {
			return null
		}
	}

	function values(form: URLSearchParams, names: string[]) {
		return Object.fromEntries(names.map((name) => [name, form.get(name) ?? '']))
	}

	function refuse(request: Request, page: () => Page, cookies: string[] = []) {
		const shown = page()
		render(request, { ...shown, status: shown.status ?? 422 }, cookies)
	}

	function answer(request: Request, form: URLSearchParams, planId: string, revision: number, gapId: string) {
		const state: FormState = {
			...emptyState(),
			values: values(form, ['kind', 'value', 'source', 'rationale', 'actor']),
		}
		const { actor, cookies } = actorFrom(request, form)
		const input = answerInput(form, state, actor)
		const page = inQueue(
			request,
			form,
			() => gapPage(store, context(request), planId, revision, gapId, state),
			state,
			{ planId, revision, id: gapId }
		)
		state.error = answerProblem(input, actor)
		if (state.error) return refuse(request, page, cookies)
		try {
			answerGap(store, actor, {
				planId,
				gapId,
				kind: input.kind,
				value: input.value,
				source: input.source || null,
				rationale: input.rationale,
				expectSha256: form.get('sha') ?? '',
			})
		} catch (error) {
			const latest = planDetail(store, planId)
			const pending = latest.pendingDecisions.find((each) => each.gapId === gapId)
			if (latest.sha256 !== form.get('sha'))
				state.stale = html`<strong>${planId} has a newer revision (${latest.latestRevision}).</strong> Your
					answer was not recorded. Your text is kept below.
					<a href="/plans/${planId}@${latest.latestRevision}/gaps/${gapId}"
						>Review revision ${latest.latestRevision}</a
					>, then send again.`
			else if (pending && form.has('return'))
				state.stale = html`<strong>${gapId} was answered by ${pending.actor}.</strong> Your answer was not
					recorded. Your text is kept below.`
			else state.error = plainMessage(error)
			return refuse(request, page, cookies)
		}
		const next = nextItem(`${input.kind === 'defer' ? 'Deferred' : 'Answered'} ${planId} · ${gapId}`, cookies, form)
		redirect(request.res, next.location, next.cookies)
	}

	function answerInput(form: URLSearchParams, state: FormState, actor: string) {
		const typed = state.values
		const trimmed = {
			kind: typed.kind || 'clarify',
			value: typed.value.trim(),
			source: typed.source.trim(),
			rationale: typed.rationale.trim(),
		}
		if (form.get('return') === null) return { ...trimmed, kind: typed.kind }
		return {
			...trimmed,
			value: trimmed.value || (trimmed.kind === 'defer' ? 'Deferred in the review UI.' : ''),
			source: trimmed.source || `${actor}, in the review UI`,
			rationale: trimmed.rationale || 'Answered in the review UI. No reason was given.',
		}
	}

	function answerProblem(input: ReturnType<typeof answerInput>, actor: string) {
		const { kind, value, source, rationale } = input
		if (!actor) return 'Enter your name. Checkmate records it with your answer.'
		if (!['clarify', 'accept_assumption', 'defer'].includes(kind))
			return 'Choose Clarify, Accept assumption, or Defer.'
		if (!value.trim()) return 'Write the answer.'
		if (kind === 'clarify' && !source.trim())
			return 'A clarification needs a source. Name where the answer comes from.'
		if (!rationale.trim()) return 'Write a rationale. Checkmate records it with your answer.'
		return null
	}

	function answerExplorationQuestion(
		request: Request,
		form: URLSearchParams,
		explorationId: string,
		questionId: string
	) {
		const state: FormState = {
			...emptyState(),
			values: values(form, ['kind', 'value', 'source', 'rationale', 'actor']),
		}
		const { actor, cookies } = actorFrom(request, form)
		const input = answerInput(form, state, actor)
		const planId = planOfExploration(explorationId)
		const page = () => questionPage(store, context(request), explorationId, questionId, state)
		const asked = mergedQuestions(store, planId).find((item) => item.id === questionId)
		if (asked && asked.answer !== null && (asked.decision !== 'defer' || input.kind === 'defer')) {
			state.stale = html`<strong>${questionId} has an answer now: ${asked.answer}</strong> Your answer was not
				recorded. Your text is kept below.`
			return refuse(request, inQueue(request, form, page, state), cookies)
		}
		state.error = answerProblem(input, actor)
		if (state.error) return refuse(request, inQueue(request, form, page, state), cookies)
		try {
			answerGap(store, actor, {
				planId,
				gapId: questionId,
				kind: input.kind,
				value: input.value,
				source: input.source || null,
				rationale: input.rationale,
			})
		} catch (error) {
			state.error = plainMessage(error)
			return refuse(request, inQueue(request, form, page, state), cookies)
		}
		const next = nextItem(
			`${input.kind === 'defer' ? 'Deferred' : 'Answered'} ${planId} · ${questionId}`,
			cookies,
			form
		)
		redirect(request.res, next.location, next.cookies)
	}

	function decideExplorationClaim(request: Request, form: URLSearchParams, explorationId: string, claimId: string) {
		const state: FormState = { ...emptyState(), values: values(form, ['verdict', 'rationale', 'actor']) }
		const { actor, cookies } = actorFrom(request, form)
		const planId = planOfExploration(explorationId)
		const verdict = state.values.verdict
		const page = inQueue(
			request,
			form,
			() => claimPage(store, context(request), explorationId, claimId, state),
			state
		)
		if (verdict !== 'approved' && verdict !== 'rejected') {
			state.error = 'Choose Accept as a defect or Reject.'
			return refuse(request, page, cookies)
		}
		const decided = mergedClaims(store, planId).find((item) => item.id === claimId)?.decision
		if (decided) {
			const verdict = decided.verdict === 'approved' ? 'accepted' : 'rejected'
			const what = `${claimId} was ${verdict} by ${decided.actor}.`
			state.stale = html`<strong>${what}</strong> Your decision was not recorded. Your text is kept below.`
			return refuse(request, page, cookies)
		}
		const typed = state.values.rationale.trim()
		const quick = form.get('return') !== null
		if (quick && verdict === 'rejected' && !typed) {
			state.error = 'Write a short reason for the reject.'
			return refuse(request, page, cookies)
		}
		const rationale = typed || (quick ? 'Accepted in the review UI. No reason was given.' : '')
		try {
			decideClaim(store, actor, { planId, claimId, verdict, rationale })
		} catch (error) {
			state.error = plainMessage(error)
			return refuse(request, page, cookies)
		}
		const next = nextItem(
			`${verdict === 'approved' ? 'Accepted' : 'Rejected'} ${planId} · ${claimId}`,
			cookies,
			form
		)
		redirect(request.res, next.location, next.cookies)
	}

	function bulkPage(request: Request, back: string, state: BulkState) {
		const url = new URL(back, request.url)
		const plan = routes.latestPlan.exec(url.pathname)
		if (!plan) return () => homePage(store)
		const shown = context(request, url.pathname + url.search)
		return () => reviewPage(store, shown, plan[1], url.searchParams, null, state.error)
	}

	function bulk(request: Request, form: URLSearchParams) {
		const what = form.get('what') === 'claims' ? 'claims' : 'questions'
		const picks = form.getAll('pick')
		const back = safeBack(form.get('return'))
		const { actor, cookies } = actorFrom(request, form)
		const state: BulkState = {
			what,
			values: values(
				form,
				what === 'claims'
					? ['verdict', 'rationale', 'actor']
					: ['kind', 'value', 'source', 'rationale', 'actor']
			),
			error: null,
			confirm: false,
		}
		const page = bulkPage(request, back, state)
		const waiting =
			what === 'claims'
				? claimsAcross(store)
						.filter((claim) => !claim.decision)
						.map((claim) => ({
							key: `claim:${claim.planId}:${claim.id}`,
							planId: claim.planId,
							id: claim.id,
							explorationId: claim.explorationId,
						}))
				: needsYou(store).items.filter((item) => item.kind === 'question' || item.kind === 'gap')
		const found = picks.map((key) => waiting.find((item) => item.key === key))
		const gone = picks.filter((_, index) => !found[index])
		if (!picks.length) state.error = 'Select at least one item.'
		else if (gone.length)
			state.error = `${gone.map((key) => key.split(':').slice(1).join(' · ')).join(', ')} ${gone.length === 1 ? 'does' : 'do'} not wait for a decision now. Nothing is recorded. Clear the selection and select again.`
		else state.error = bulkProblem(what, state.values, actor)
		if (!state.error && form.get('confirmed') !== '1')
			state.error = `Confirm the action for ${plural(picks.length, 'item')}. Nothing is recorded.`
		if (state.error) return refuse(request, page, cookies)
		const items = found.map((item) => item!)
		if (what === 'claims') {
			const decision = claimDefaults(state.values)
			for (const item of items)
				decideClaim(store, actor, {
					planId: item.planId,
					claimId: item.id,
					verdict: decision.verdict,
					rationale: decision.rationale,
				})
			const flash = `${decision.verdict === 'approved' ? 'Accepted' : 'Rejected'} ${plural(items.length, 'claim')}`
			return redirect(request.res, back, [...cookies, cookie('checkmate_toast', flash, 60)])
		}
		const answer = answerDefaults(state.values, actor)
		for (const item of items)
			answerGap(store, actor, {
				planId: item.planId,
				gapId: item.id,
				kind: answer.kind as 'clarify' | 'accept_assumption' | 'defer',
				value: answer.value,
				source: answer.source,
				rationale: answer.rationale,
				...(item.explorationId ? {} : { expectSha256: planDetail(store, item.planId).sha256 }),
			})
		const flash = `${answer.kind === 'defer' ? 'Deferred' : 'Answered'} ${plural(items.length, 'question')}`
		redirect(request.res, back, [...cookies, cookie('checkmate_toast', flash, 60)])
	}

	function recordHref(explorationId: string, key: string, params: URLSearchParams) {
		const view = params.get('view') ?? 'all'
		return `/plans/${planOfExploration(explorationId)}?view=${encodeURIComponent(view)}&item=${encodeURIComponent(key)}`
	}

	function find(query: string) {
		const words = query.toLowerCase().split(/\s+/).filter(Boolean)
		const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word))
		const found = planList(store).flatMap((plan) => {
			const review = reviewOf(store, plan.planId)
			const head = {
				kind: 'plan',
				id: plan.planId,
				title: review.objective,
				href: `/plans/${plan.planId}`,
			}
			const items = review.items.map((item) => ({
				kind: item.kind,
				id: `${plan.planId} · ${item.id}`,
				title: item.title,
				href: `/plans/${plan.planId}?view=all&item=${encodeURIComponent(item.key)}`,
			}))
			return [head, ...items].filter((entry) => matches(`${entry.id} ${entry.title} ${entry.kind}`))
		})
		const pages = [
			{ kind: 'page', id: 'Activity', title: 'Tests, follow-ups, and chats', href: '/activity' },
			{ kind: 'page', id: 'New change', title: 'Give a ticket and start the first test', href: '/new' },
			{ kind: 'page', id: 'New target', title: 'Set up the application to test', href: '/setup' },
			{ kind: 'page', id: 'Chats', title: 'Conversations with Checkmate', href: '/chats' },
		].filter((entry) => matches(`${entry.id} ${entry.title} ${entry.kind}`))
		const all = [...pages, ...found]
		const shown = 12
		return { results: all.slice(0, shown), more: Math.max(0, all.length - shown) }
	}

	function oldItem(params: URLSearchParams, view = 'needs') {
		const [kind, planId, ...rest] = (params.get('item') ?? '').split(':')
		const id = rest.join(':')
		const short: Record<string, string> = { question: 'q', claim: 'c', gap: 'g' }
		if (kind === 'plan' && planId) return `/plans/${planId}`
		if (kind === 'run' && planId) return `/runs/${planId}`
		if (short[kind] && planId && id)
			return `/plans/${planId}?view=${view}&at=${encodeURIComponent(`${short[kind]}:${id}`)}&focus=list`
		const plan = params.get('plan')
		return plan ? `/plans/${plan}?view=${view}` : '/'
	}

	function handOver(request: Request, form: URLSearchParams, planId: string) {
		const { actor, cookies } = actorFrom(request, form)
		const claimIds = form.getAll('claim')
		const named = claimIds.length === 1 ? claimIds[0] : plural(claimIds.length, 'defect')
		const back = safeBack(form.get('return') ?? `/plans/${planId}`)
		const fail = (message: string) =>
			redirect(request.res, back, [...cookies, cookie('checkmate_toast', message, 60)])
		let reply
		try {
			reply = requestFactoryFix(store, actor, { planId, claimIds }, launchEnv())
		} catch (error) {
			return fail(`${plainMessage(error)} Nothing is recorded.`)
		}
		const { workId, recorded } = reply.data as { workId: string; recorded: boolean }
		redirect(request.res, back, [
			...cookies,
			cookie(
				'checkmate_toast',
				recorded ? `Requested a Factory fix of ${named}: ${workId}` : `${workId} is open already`,
				60
			),
		])
	}

	function actionRefusal(request: Request, back: string, message: Html | string, field = '') {
		render(request, {
			title: 'Nothing was done',
			section: 'home',
			subjects: ['inbox'],
			status: 422,
			back,
			body: html`${heading({ title: 'Nothing was done' })}
				<p class="e84-field__error" role="alert" ${field ? html`data-field="${field}"` : ''}>${message}</p>
				<p class="e84-actions">${formButton({ label: 'Go back', href: back, emphasis: 'primary' })}</p>`,
		})
	}

	function engineText(error: unknown) {
		const message = plainMessage(error)
		if (/No claude executable/.test(message)) return `${claudeMissing.cause} ${claudeMissing.next}`
		const hint = (error as { hint?: string }).hint
		return hint ? `${message} ${hint}` : message
	}

	function stoppingOf(planId: string) {
		return planExplorations(store, planId).find((item) => stopPending(explorationEvents(store, item.explorationId)))
	}

	function inProgress(planId: string, running: { explorationId: string }) {
		return html`A test of ${planId} is in progress: ${running.explorationId}.
			<a href="/explorations/${running.explorationId}">Open ${running.explorationId}</a> to watch or stop it.`
	}

	function ruleHref(planId: string, ruleId: string | undefined) {
		return reviewHref(planId, 'rules', ruleId ? `&at=${encodeURIComponent(`rule:${ruleId}`)}&focus=list` : '')
	}

	function ruleChange(request: Request, form: URLSearchParams, planId: string, change: () => void) {
		const back = reviewHref(planId, 'rules')
		const { origin } = planRules(store, planId)
		const refuse = (message: string, field = '') => actionRefusal(request, back, message, field)
		if (origin !== 'derived' && origin !== 'corrected' && origin !== 'harvested')
			return refuse(`The rules of ${planId} do not come from the sources. Edit them in the plan editor.`)
		try {
			change()
		} catch (error) {
			const text = engineText(error)
			refuse(
				text,
				/area/i.test(text) ? (form.get('newArea') ? 'newArea' : 'area') : /text/i.test(text) ? 'text' : ''
			)
		}
	}

	function changeRule(request: Request, form: URLSearchParams, planId: string, ruleId: string | null) {
		const back = reviewHref(planId, 'rules')
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: string, field = '') => actionRefusal(request, back, message, field)
		const text = form.get('text')?.trim() ?? ''
		const area = form.get('newArea')?.trim() || form.get('area')?.trim() || ''
		if (!actor) return refuse('Enter your name. Checkmate records it with the rule.')
		if (!text) return refuse('Write the text of the rule.', 'text')
		if (!area) return refuse('Name the area of the rule.', 'area')
		if (area.length > maxAreaCharacters)
			return refuse(`The area has more than ${maxAreaCharacters} characters.`, 'newArea')
		const { rules } = planRules(store, planId)
		if (ruleId && !rules.some((rule) => rule.id === ruleId))
			return refuse(`${planId} has no rule ${ruleId} now. Nothing is changed.`)
		const id =
			ruleId ??
			unusedId(
				'R',
				rules.map((rule) => rule.id)
			)
		const source = form.get('source')?.trim() || 'Added in the review UI.'
		ruleChange(request, form, planId, () => {
			patchPlan(store, actor, {
				reference: planId,
				patch: { requirements: { [id]: ruleId ? { text, area } : { text, area, source } } },
			})
			redirect(request.res, ruleHref(planId, id), [
				...cookies,
				cookie('checkmate_toast', `${ruleId ? 'Changed' : 'Added'} rule ${id}`, 60),
			])
		})
	}

	function removeRule(request: Request, form: URLSearchParams, planId: string, ruleId: string) {
		const back = reviewHref(planId, 'rules')
		const { actor, cookies } = actorFrom(request, form)
		if (!actor) return actionRefusal(request, back, 'Enter your name. Checkmate records it with the rule.')
		const cited = [...mergedClaims(store, planId), ...mergedQuestions(store, planId)].filter(
			(item) => item.rule === ruleId
		).length
		const listed = ruleMap(store, planId)
			.rows.map((row) => row.rule.id)
			.filter((id) => id !== outsideRule)
		const at = listed.indexOf(ruleId)
		const next = listed[at + 1] ?? listed[at - 1]
		ruleChange(request, form, planId, () => {
			patchPlan(store, actor, { reference: planId, patch: { requirements: { [ruleId]: null } } })
			const outside = cited
				? ` ${plural(cited, 'item')} that cited it ${cited === 1 ? 'shows' : 'show'} under Outside the rules.`
				: ''
			redirect(request.res, ruleHref(planId, next), [
				...cookies,
				cookie('checkmate_toast', `Removed rule ${ruleId}.${outside}`, 60),
			])
		})
	}

	function activeInstances(targetId: string) {
		return instanceList(store, targetId).filter((instance) => !instance.retired)
	}

	function instanceFrom(form: URLSearchParams, targetId: string) {
		const names = activeInstances(targetId).map((item) => item.instanceId)
		if (names.length < 2) return { instance: undefined, error: '' }
		const instance = form.get('instance')?.trim() ?? ''
		if (names.includes(instance)) return { instance, error: '' }
		const list = names.length > 2 ? `${names.slice(0, -1).join(', ')}, or ${names.at(-1)}` : names.join(' or ')
		return { instance: undefined, error: `Choose the instance: ${list}.` }
	}

	function testerChoicesFrom(form: URLSearchParams, name: 'testerModel' | 'testerEffort') {
		const selected: Record<string, string> = {}
		const prefix = `${name}.`
		for (const [field, value] of form) {
			if (field.startsWith(prefix) && value.trim()) selected[field.slice(prefix.length)] = value.trim()
		}
		return selected
	}

	function startTest(request: Request, form: URLSearchParams, planId: string) {
		const back = `/plans/${planId}`
		const { actor, cookies } = actorFrom(request, form)
		planRequest(store, planId)
		const build = form.get('build')?.trim() ?? ''
		const level = form.get('level')?.trim() || 'normal'
		const [typedSince, until, repo] = ['since', 'until', 'repo'].map((name) => form.get(name)?.trim() || undefined)
		const refuse = (message: Html | string, field = '') => actionRefusal(request, back, message, field)
		if (!actor) return refuse('Enter your name. Checkmate records it with the test.')
		if (form.has('harness') && form.get('harness') !== selectedHarness(launchEnv()))
			return refuse('The coding harness changed. Reload the page and try again.')
		if (until && !typedSince) return refuse('Until needs Since. Fill in Since, or leave Until empty.', 'until')
		const chosen = instanceFrom(form, planRequest(store, planId).target.profile.targetId)
		if (chosen.error) return refuse(chosen.error, 'instance')
		const stopping = stoppingOf(planId)
		if (stopping)
			return refuse(
				`A stop of ${stopping.explorationId} is in progress. Wait until it ends, then start the test.`
			)
		try {
			const input = validate('exploration', {
				planId,
				build,
				level,
				instance: chosen.instance,
				since: typedSince,
				until,
				repo,
			})
			const since = typedSince ?? upstreamBase(resolve(store.workspace, repo ?? '.'))
			const started = startExploration(
				store,
				actor,
				{
					...input,
					since,
					mode: autoMode(store, planId),
					allow: ruleTokens(form.get('rules') ?? ''),
					claudeArgs: [],
					inheritPiTools: true,
					testerModels: testerChoicesFrom(form, 'testerModel'),
					testerEfforts: testerChoicesFrom(form, 'testerEffort'),
				},
				launchEnv(),
				true
			)
			if (started.data.recorded === false) return refuse(inProgress(planId, { explorationId: started.subject }))
			redirect(request.res, `/explorations/${started.subject}`, [
				...cookies,
				cookie('checkmate_toast', `Started ${started.subject} on build ${build}`, 60),
			])
		} catch (error) {
			const text = engineText(error)
			refuse(text, /tool rules/.test(text) ? 'rules' : '')
		}
	}

	function startAnswers(request: Request, form: URLSearchParams, planId: string) {
		const back = `/plans/${planId}`
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: Html | string) => actionRefusal(request, back, message)
		const explorationId = form.get('exploration') ?? ''
		if (!actor) return refuse('Enter your name. Checkmate records it with the test.')
		if (planOfExploration(explorationId) !== planId)
			return refuse(`${explorationId} is not an exploration of ${planId}.`)
		try {
			const answers = unusedAnswers(store, explorationId).length
			const followed = startFollow(store, actor, { explorationId, allow: [], claudeArgs: [] }, launchEnv())
			if (followed.data.recorded === false) return refuse(inProgress(planId, { explorationId }))
			const session = explorationStatus(store, explorationId).path === 'session'
			const flash = session
				? `The follow-up of ${explorationId} waits for the session that started the test`
				: `Testing ${plural(answers, 'answer')} of ${explorationId}`
			redirect(request.res, `/explorations/${explorationId}`, [...cookies, cookie('checkmate_toast', flash, 60)])
		} catch (error) {
			refuse(engineText(error))
		}
	}

	function storeDefects(request: Request, form: URLSearchParams, planId: string) {
		const view = form.get('view') === 'rules' ? 'rules' : 'all'
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: string) => actionRefusal(request, reviewHref(planId, view), message)
		if (!actor) return refuse('Enter your name. Checkmate records it with the tests.')
		const attached: Array<{ test: string; rule: string }> = []
		try {
			const storable = storableDefects(store, planId)
			requireCondition(
				storable.length,
				`Every defect of ${planId} is stored as a test already. Nothing is left to store.`
			)
			const count = storable.reduce((sum, item) => sum + item.claims.length, 0)
			requireCondition(
				!form.get('count') || form.get('count') === String(count),
				`${plural(count, 'defect')} can be stored now, not ${form.get('count')}. Nothing is stored. Close this dialog and read the count again.`
			)
			for (const { explorationId } of storable) {
				const reply = harvestExploration(store, actor, { explorationId, observations: false })
				attached.push(...(reply.data.attached as typeof attached))
			}
		} catch (error) {
			const stored = attached.length ? ` ${plural(attached.length, 'test')} stored before this refusal.` : ''
			return refuse(`${engineText(error)}${stored}`)
		}
		const list = attached.map((item) => `${item.test} → ${item.rule}`).join(', ')
		redirect(request.res, reviewHref(planId, view), [
			...cookies,
			cookie('checkmate_toast', `Stored ${plural(attached.length, 'defect')} as tests: ${list}`, 60),
		])
	}

	// Why the sender of a form is not established as a person: the process of the browser and each of its
	// ancestors must be found and read. Undefined when it is established.
	function whyNotSender(request: Request) {
		const pids = peerPids(request.req.socket, lsof)
		if (typeof pids === 'string')
			return `Checkmate could not check the process that sent this form: ${pids}. Install lsof, then send the form again.`
		if (!pids.length)
			return 'Checkmate found no process of your user on this machine that sent this form. Open the review UI in a browser on the same machine, as the same user.'
		const reason = whyNotPerson(store.workspace, pids)
		if (!reason) return undefined
		return `Only a person sends a form of the review UI. ${reason} Use a browser that you started yourself, not from an agent.`
	}

	function requestQa(request: Request, form: URLSearchParams, type: QaType, subject: string) {
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: string) => actionRefusal(request, safeBack(form.get('back')), message)
		if (!actor) return refuse('Enter your name. Checkmate records it with the work.')
		const chosen = (name: string) => (type === 'qa.plan' ? form.get(name)?.trim() || undefined : undefined)
		try {
			const requested = requestQaWork(
				store,
				actor,
				{
					type,
					subject,
					build: chosen('build'),
					instance: chosen('instance'),
					allow: [],
					claudeArgs: [],
					nativeTools: false,
				},
				launchEnv()
			)
			const { workId, recorded } = requested.data as { workId: string; recorded: boolean }
			redirect(request.res, `/work/${workId}`, [
				...cookies,
				cookie(
					'checkmate_toast',
					recorded ? `Requested ${type} for ${subject}` : `${workId} is open already`,
					60
				),
			])
		} catch (error) {
			refuse(engineText(error))
		}
	}

	function requestFactory(request: Request, form: URLSearchParams, planId: string, type: 'build' | 'fix') {
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: string) => actionRefusal(request, safeBack(form.get('back')), message)
		if (!actor) return refuse('Enter your name. Checkmate records it with the work.')
		try {
			const requested =
				type === 'build'
					? requestFactoryBuild(store, actor, { planId }, launchEnv())
					: requestFactoryFix(store, actor, { planId }, launchEnv())
			const { workId, recorded } = requested.data as { workId: string; recorded: boolean }
			redirect(request.res, `/work/${workId}`, [
				...cookies,
				cookie(
					'checkmate_toast',
					recorded ? `Requested factory.${type} for ${planId}` : `${workId} is open already`,
					60
				),
			])
		} catch (error) {
			refuse(engineText(error))
		}
	}

	function stopRun(request: Request, form: URLSearchParams, explorationId: string, explorer?: string) {
		const back = `/explorations/${explorationId}`
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: Html | string) => actionRefusal(request, back, message)
		if (!actor) return refuse('Enter your name. Checkmate records it with the stop.')
		try {
			recordStop(store, actor, {
				explorationId,
				explorer,
				reason: form.get('reason')?.trim() || undefined,
				background: true,
			})
			startEnding(store, explorationId, actor, explorer, env)
		} catch (error) {
			return refuse(engineText(error))
		}
		const session = explorationStatus(store, explorationId).path === 'session'
		const flash = explorer
			? `Stopping tester ${explorer} of ${explorationId}…`
			: session
				? `Stopped ${explorationId}. End its testers in the session`
				: `Stopping ${explorationId}…`
		redirect(request.res, back, [...cookies, cookie('checkmate_toast', flash, 60)])
	}

	function sameSiteFrom(value: string | null) {
		return value && safeBack(value) === value ? value : null
	}

	function refererPath(request: Request) {
		const referer = request.req.headers.referer
		if (!referer || !URL.canParse(referer)) return null
		const from = new URL(referer)
		return from.host === request.req.headers.host && from.pathname !== '/permissions'
			? sameSiteFrom(from.pathname + from.search)
			: null
	}

	function firstRequest(request: Request) {
		const first = nextOpen(store, null)
		redirect(request.res, first ? requestHref(first, refererPath(request)) : '/activity')
	}

	function permissionRecord(request: Request, explorationId: string, requestId: string) {
		const { searchParams } = request.url
		const view = { from: sameSiteFrom(searchParams.get('from')), history: searchParams.get('view') === 'history' }
		render(
			request,
			permissionPage(store, context(request), explorationId, requestId, view, null) ??
				emptyRecord(explorationId, requestId)
		)
	}

	function permit(request: Request, form: URLSearchParams, explorationId: string, requestId: string) {
		const { actor, cookies } = actorFrom(request, form)
		const from = sameSiteFrom(form.get('from'))
		const returnTo = form.get('return') ? safeBack(form.get('return')) : null
		const name = `${explorationId}/${requestId}`
		const refuse = (message: Html | string) => {
			const found = permissionOf(store, explorationId, requestId)
			const page =
				found && !found.decision
					? permissionPage(
							store,
							context(request),
							explorationId,
							requestId,
							{ from, history: false },
							{
								error: String(message),
								reason: form.get('reason') ?? '',
								field: form.get('decision') === 'deny' && !form.get('reason')?.trim() ? 'reason' : null,
							}
						)
					: null
			if (page) return render(request, page)
			actionRefusal(request, returnTo ?? from ?? '/activity', message)
		}
		if (!actor) return refuse('Enter your name. Checkmate records it with the answer.')
		try {
			decidePermission(
				store,
				actor,
				{
					askerId: explorationId,
					requestId,
					decision: form.get('decision') ?? '',
					reason: form.get('reason') ?? undefined,
				},
				(explorer, reason) => {
					if (requestOf(store, explorationId)) return stopTurn(actor, explorationId, reason)
					recordStop(store, actor, { explorationId, explorer, reason: reason || undefined, background: true })
					startEnding(store, explorationId, actor, explorer, env)
				}
			)
		} catch (error) {
			const found = permissionOf(store, explorationId, requestId)
			if (!found?.decision) return refuse(engineText(error))
			const flash = `${name} has an answer already: ${found.decision.text}. Nothing is recorded.`
			return redirect(
				request.res,
				returnTo ?? requestHref(found, from),
				returnTo ? [...cookies, cookie('checkmate_toast', flash, 60)] : cookies
			)
		} finally {
			hooks.release()
		}
		const answered = permissionOf(store, explorationId, requestId)!
		const next = returnTo ? null : nextOpen(store, answered)
		const where = returnTo ?? (next ? requestHref(next, from) : (from ?? '/activity'))
		redirect(request.res, where, [
			...cookies,
			cookie('checkmate_toast', `Answered ${name}: ${answered.decision!.text}`, 60),
		])
	}

	function permitMany(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		const back = safeBack(form.get('return'))
		const refuse = (message: string) => actionRefusal(request, back, message)
		const decision = form.get('decision')
		const reason = form.get('reason')?.trim() ?? ''
		const named = form.getAll('pick').map((pick) => /^permission:[^:]+:(.+)\/(P[1-9][0-9]{0,8})$/.exec(pick))
		if (!actor) return refuse('Enter your name. Checkmate records it with the answers.')
		if (decision !== 'allow' && decision !== 'deny') return refuse('Choose Allow once or Deny.')
		if (decision === 'deny' && !reason) return refuse('A denial needs a reason. Write it, then deny again.')
		if (!named.length || named.includes(null)) return refuse('Select at least one request.')
		const answered: string[] = []
		const gone: string[] = []
		for (const found of named) {
			const [, explorationId, requestId] = found!
			try {
				decidePermission(store, actor, { askerId: explorationId, requestId, decision, reason }, () => {})
				answered.push(`${explorationId}/${requestId}`)
			} catch {
				gone.push(`${explorationId}/${requestId}`)
			}
		}
		hooks.release()
		if (!answered.length) return refuse(`${gone.join(', ')} had an answer already, or closed. Nothing is recorded.`)
		const verb = decision === 'allow' ? 'Allowed once' : 'Denied'
		const rest = gone.length ? ` ${plural(gone.length, 'request')} had an answer already.` : ''
		redirect(request.res, back, [
			...cookies,
			cookie('checkmate_toast', `${verb}: ${plural(answered.length, 'request')}.${rest}`, 60),
		])
	}

	function messageRecord(request: Request, requestId: string, chatId?: string) {
		const found = requestOf(store, requestId)
		if (!found || (chatId && found.conversation !== chatId))
			return errorPage(request, 404, 'Message not found', 'Open Chats to choose a conversation.')
		const shown = context(request)
		if (isUnread(found) && shown.actor) markRequestRead(store, shown.actor, requestId)
		render(request, chatMessagePage(store, context(request), found))
	}

	function markChatRead(chat: Chat, actor: string | null) {
		if (actor) for (const turn of chat.turns) if (isUnread(turn)) markRequestRead(store, actor, turn.id)
	}

	function planChatHref(chat: Chat) {
		const { planId, planRevision } = chat.context
		return `/plans/${planId}${planRevision ? `@${planRevision}` : ''}?chat=${chat.id}`
	}

	function openPlanPage(request: Request, page: Page, planId: string) {
		const { pathname: path, searchParams } = request.url
		const selected = searchParams.get('chat')
		const fresh = searchParams.get('newChat') === '1'
		if (selected === null && !fresh) return render(request, page)

		const chats = listedChats(store, planId)
		const chat = chats.find((item) => item.id === selected) ?? null
		if (selected !== null && selected !== 'list' && !chat)
			return errorPage(request, 404, 'Chat not found', 'Choose a conversation from the chats of this plan.')
		const params = new URLSearchParams(searchParams)
		params.delete('chat')
		params.delete('newChat')
		const back = params.size ? `${path}?${params}` : path
		const shown = context(request)
		if (chat) markChatRead(chat, shown.actor)
		return render(request, {
			...page,
			title: `Plan chats · ${planId}`,
			crumbs: [
				['Plans', '/'],
				[path.slice('/plans/'.length), back],
				['Plan chats', null],
			],
			drawer: false,
			subjects: [
				...page.subjects,
				'chats',
				...chats.flatMap((item) => item.turns.map((turn) => `request:${turn.id}`)),
			],
			...planChat(store, shown, env, { path, params, chats, chat, fresh }),
		})
	}

	function openChat(request: Request, id: string) {
		const chat = chatOf(store, id)
		if (!chat) return errorPage(request, 404, 'Chat not found', 'Open Chats to choose a conversation.')
		if (chat.context.planChat) return redirect(request.res, planChatHref(chat))
		markChatRead(chat, context(request).actor)
		const page = chatPage(store, context(request), id, env)
		if (page) return render(request, page)
	}

	async function sendChat(request: Request, form: URLSearchParams, id?: string, plan?: RegExpExecArray) {
		const path = plan?.[1] ?? null
		const planId = plan?.[2]
		const planRevision = plan?.[3] ? Number(plan[3]) : undefined
		const returned = form.get('return')
		const params = new URLSearchParams(
			path && returned?.startsWith(`${path}?`) ? returned.slice(path.length + 1) : ''
		)
		params.delete('chat')
		params.delete('newChat')
		const planDestination = (turnId?: string) => {
			const query = new URLSearchParams(params)
			if (turnId) query.set('chat', turnId)
			else query.set('newChat', '1')
			return `${path}?${query}`
		}
		const { actor, cookies } = actorFrom(request, form)
		const back = path ? planDestination(id) : id ? `/chats/${id}` : safeBack(returned ?? '/chats')
		const refuse = (message: string) => actionRefusal(request, back, message)
		if (!actor) return refuse('Enter your name to send a message.')
		const message = form.get('text')?.trim() ?? ''
		if (!message) return refuse('Write a message first.')
		const picked = form.get('harness')
		if (picked !== null && picked !== 'pi' && picked !== 'claude') return refuse('Choose a coding harness.')
		const fromFind = request.url.pathname === '/requests'
		const workspaceHarness = selectedHarness(launchEnv())
		if (fromFind && picked !== null && picked !== workspaceHarness)
			return refuse('The coding harness changed. Reload and try again.')
		const screen = form.get('screen') ?? ''
		const chatId =
			id ??
			(fromFind
				? routes.chatPage.exec(new URL(safeBack(screen), 'http://checkmate.local').pathname)?.[1]
				: undefined)
		const chat = chatId ? chatOf(store, chatId) : null
		if (planId) {
			if (planRevision) planDetail(store, planId, planRevision)
			else planRequest(store, planId)
		}
		if (chatId && (!chat || (planId ? chat.planId !== planId : chat.context.planChat)))
			return refuse('This chat is no longer available here.')
		const harness = (fromFind ? null : picked) ?? chat?.turns.at(-1)?.harness ?? workspaceHarness
		const model = form.get('model') ?? undefined
		const effort = form.get('effort') ?? undefined
		try {
			const catalog = await catalogFor(harness, model === '').catch(() => undefined)
			const choices = { harness, model, effort, catalog }
			const scope: RequestContext | undefined = planId
				? { planId, planRevision, record: null, planChat: true }
				: undefined
			const turn = chatId
				? askTurn(actor, {
						text: message,
						context: scope ?? { planId: null, record: null },
						chatId,
						selection: choices,
					})
				: askTurn(actor, {
						text: message,
						context: scope ?? screenContext(store, screen, true),
						chatId: null,
						selection: choices,
					})
			const conversation = requestOf(store, turn)!.conversation
			redirect(request.res, path ? planDestination(conversation) : `/chats/${conversation}`, cookies)
		} catch (error) {
			return refuse(engineText(error))
		}
	}

	function askText(request: Request, form: URLSearchParams) {
		if (form.get('chat') === '1') {
			const screen = form.get('screen') ?? ''
			if (screen.startsWith('/plans/')) {
				const address = new URL(screen, request.url.origin)
				const selected = address.searchParams.get('chat')
				const plan = selected && routes.planChatPost.exec(`${address.pathname}/chats/${selected}/turns`)
				if (plan) {
					form.set('return', address.pathname + address.search)
					return sendChat(request, form, plan[4], plan)
				}
			}
			return sendChat(request, form)
		}
		const { actor, cookies } = actorFrom(request, form)
		const back = safeBack(form.get('return') ?? '/requests')
		const refuse = (message: string) => actionRefusal(request, back, message)
		if (!actor) return refuse('Enter your name to send a message.')
		const text = form.get('text')?.trim() ?? ''
		if (!text) return refuse('Write a message first.')
		if (form.has('harness') && form.get('harness') !== selectedHarness(launchEnv()))
			return refuse('The coding harness changed. Reload and try again.')
		let context
		try {
			context = form.has('context')
				? contextFromData(form.get('context') ?? '')
				: screenContext(store, form.get('screen') ?? '')
		} catch {
			return refuse('The context of the message is not valid.')
		}
		let id
		try {
			id = askTurn(actor, { text, context })
		} catch (error) {
			return refuse(engineText(error))
		}
		redirect(request.res, `/requests/${id}`, cookies)
	}

	function contextFromData(text: string) {
		const data = JSON.parse(text) as { planId?: unknown; record?: { kind?: unknown; id?: unknown } | null }
		const planId = typeof data.planId === 'string' && data.planId ? requireIdentifier(data.planId, 'plan ID') : null
		const record =
			typeof data.record?.kind === 'string' && typeof data.record.id === 'string'
				? { kind: data.record.kind.slice(0, 40), id: data.record.id.slice(0, 96) }
				: null
		return { planId, record }
	}

	function stopRequest(request: Request, form: URLSearchParams, requestId: string) {
		const { actor, cookies } = actorFrom(request, form)
		const found = requestOf(store, requestId)
		const chat = found ? `/chats/${found.conversation}` : ''
		const details = found ? `${chat}/messages/${requestId}` : ''
		const returned = form.get('return')
		const address = returned?.startsWith('/plans/') ? new URL(returned, request.url.origin) : null
		const plan = address && (routes.latestPlan.exec(address.pathname) ?? routes.plan.exec(address.pathname))
		const scoped =
			found &&
			plan &&
			address.searchParams.get('chat') === found.conversation &&
			chatOf(store, found.conversation)?.planId === plan[1]
		const back = scoped
			? address!.pathname + address!.search
			: returned && (returned === chat || returned === details)
				? returned
				: `/requests/${requestId}`
		if (!actor) return actionRefusal(request, back, 'Enter your name. Checkmate records it with the stop.')
		const flash =
			found?.state === 'running' || found?.state === 'waiting' ? 'Stopping this turn…' : 'This turn has ended.'
		try {
			stopTurn(actor, requestId, form.get('reason')?.trim() ?? '')
		} catch (error) {
			return actionRefusal(request, back, engineText(error))
		}
		hooks.release()
		redirect(request.res, back, [...cookies, cookie('checkmate_toast', flash, 60)])
	}

	// The environment of a confirmed command: the UI server as the person, with no claim.
	function personEnv(actor: string) {
		const { CHECKMATE_WORK, CHECKMATE_OWNER, CHECKMATE_OWNER_OF, CHECKMATE_REQUEST, CHECKMATE_TOOL_ROLE, ...rest } =
			launchEnv()
		void [CHECKMATE_WORK, CHECKMATE_OWNER, CHECKMATE_OWNER_OF, CHECKMATE_REQUEST, CHECKMATE_TOOL_ROLE]
		return { ...rest, CHECKMATE_ACTOR: actor }
	}

	// The confirmed proposals whose child runs in this server.
	const runningProposals = new Set<string>()

	// Runs a confirmed proposal as the person, in a child. The server does not wait for it. The child names
	// the proposal, and its first write uses it: only a confirmed proposal with the same command, arguments,
	// input, and stamps runs, and only once. When the child exits, the server stores its result.
	function runProposal(requestId: string, proposal: Proposal, actor: string) {
		const key = `${requestId}/${proposal.id}`
		if (runningProposals.has(key)) return
		runningProposals.add(key)
		const child = spawn(
			process.execPath,
			[checkmateScript(), ...proposal.argv, '--json', '--workspace', store.workspace],
			{
				cwd: store.workspace,
				env: { ...personEnv(actor), CHECKMATE_PROPOSAL: key },
				stdio: ['pipe', 'pipe', 'ignore'],
			}
		)
		let output = ''
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', (part: string) => {
			if (output.length < 1024 * 1024) output += part
		})
		child.stdin.on('error', () => {})
		child.stdin.end(proposal.stdin ?? '')
		// The JSON reply of the CLI has the data at its top level.
		const store_ = (code: number | null, reply: Partial<Reply> & { workId?: unknown }) => {
			try {
				recordProposalResult(store, requestId, proposal.id, {
					code,
					status: typeof reply.status === 'string' ? reply.status : 'operational_error',
					reasons: Array.isArray(reply.reasons) ? reply.reasons.map(String) : [],
					subject: typeof reply.subject === 'string' ? reply.subject : null,
					workId: typeof reply.workId === 'string' ? reply.workId : null,
				})
			} catch (error) {
				;(options.log ?? console.error)(
					`Could not record the result of ${proposal.id}: ${(error as Error).message}`
				)
			} finally {
				runningProposals.delete(key)
			}
		}
		child.once('error', (error) => store_(null, { reasons: [`The command did not start: ${error.message}`] }))
		child.once('close', (code) => {
			let reply: Partial<Reply> = { reasons: ['The command printed no reply.'] }
			try {
				reply = JSON.parse(output) as Reply
			} catch {}
			store_(code, reply)
		})
	}

	// A confirmed proposal with no result and no child in this server: a review UI stopped before the end. When
	// the command used the proposal, its end is not known, and it never runs again. Else it runs now: the use in
	// its own write lets it run only once.
	function recoverProposals() {
		for (const { requestId, proposal } of unfinishedProposals(store)) {
			if (runningProposals.has(`${requestId}/${proposal.id}`)) continue
			if (!proposal.ran) {
				runProposal(requestId, proposal, proposal.decision!.by)
				continue
			}
			recordProposalResult(store, requestId, proposal.id, {
				code: null,
				status: 'unknown',
				reasons: [
					`The command ran: see operation ${proposal.ran.operationId}. The review UI stopped before the command reported.`,
				],
				subject: null,
				workId: null,
			})
		}
	}

	function decideProposalForm(
		request: Request,
		form: URLSearchParams,
		requestId: string,
		proposalId: string,
		decision: 'confirmed' | 'dismissed'
	) {
		const { actor, cookies } = actorFrom(request, form)
		const found = requestOf(store, requestId)
		const back = safeBack(form.get('return') ?? (found ? `/chats/${found.conversation}` : '/chats'))
		const refuse = (message: string) => actionRefusal(request, back, message)
		if (!actor) return refuse('Enter your name. Checkmate records it with the decision.')
		let proposal: Proposal
		try {
			proposal = decideProposal(store, actor, requestId, proposalId, decision, (found) =>
				stampChange(store, found.stamps, found.id)
			)
		} catch (error) {
			return refuse(engineText(error))
		}
		if (decision === 'confirmed') runProposal(requestId, proposal, actor)
		const flash =
			decision === 'confirmed' ? `Confirmed ${proposalId}. Checkmate runs it now.` : `Dismissed ${proposalId}.`
		redirect(request.res, back, [...cookies, cookie('checkmate_toast', flash, 60)])
	}

	function newConversation(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		const back = safeBack(form.get('return') ?? '/requests')
		if (!actor) return actionRefusal(request, back, 'Enter your name. Checkmate records it with the change.')
		startConversation(store, actor)
		redirect(request.res, back, [
			...cookies,
			cookie('checkmate_toast', 'The next request starts a new conversation.', 60),
		])
	}

	function testerCount(request: Request) {
		const harness = selectedHarness(workspaceUiEnv(store, env))
		const query = request.url.searchParams
		const reply = (status: number, body: unknown) =>
			send(request.res, status, 'application/json; charset=utf-8', JSON.stringify(body), {
				'Cache-Control': 'no-store',
			})
		if (query.get('harness') !== harness)
			return reply(409, { error: 'The coding harness changed. Reload the page.' })
		const level = query.get('level') ?? ''
		if (!(levelNames as string[]).includes(level)) return reply(422, { error: 'Choose a test level.' })
		try {
			const plan = query.get('plan')
			const target = query.get('target')
			const profile = plan ? planRequest(store, plan).target.profile : targetRevision(store, target ?? '').profile
			const policy = testLevels[level as TestLevel]
			return reply(200, {
				count: profile.explore?.explorers ?? policy.explorers,
				model: testerModelText(store, harness) || (harness === 'claude' ? policy.model : ''),
				effort: testerEffortText(store, harness),
			})
		} catch {
			return reply(404, { error: 'Choose a target or plan.' })
		}
	}

	function catalogFor(harness: Harness, hostDefault = false) {
		const key = hostDefault && harness === 'pi' ? 'pi-host-default' : harness
		let pending = pendingModels.get(key)
		if (!pending) {
			pending = discoverModelCatalog(harness, store.workspace, {
				...env,
				CHECKMATE_HARNESS: harness,
				...(key === 'pi-host-default'
					? { CHECKMATE_PI_MODEL: undefined, CHECKMATE_PI_PROVIDER: undefined }
					: {}),
			})
			pendingModels.set(key, pending)
			void pending.finally(() => pendingModels.delete(key)).catch(() => {})
		}
		return pending
	}

	async function modelCatalog(request: Request) {
		const requested = request.url.searchParams.get('harness')
		const chat = request.url.searchParams.get('scope') === 'chat'
		const active = selectedHarness(launchEnv())
		const harness = chat && (requested === 'pi' || requested === 'claude') ? requested : active
		const sendJson = (status: number, body: unknown) =>
			send(request.res, status, 'application/json; charset=utf-8', JSON.stringify(body), {
				'Cache-Control': 'no-store',
			})
		if (requested !== harness) return sendJson(409, { error: 'The coding harness changed. Reload the page.' })
		try {
			const models = await catalogFor(harness, chat && request.url.searchParams.get('hostDefault') === '1')
			if (!chat && selectedHarness(launchEnv()) !== harness)
				return sendJson(409, { error: 'The coding harness changed. Reload the page.' })
			return sendJson(200, chat ? { ...models, ...chatModelOrder(models) } : models)
		} catch {
			return sendJson(503, { error: 'Could not load models. Try again.' })
		}
	}

	function saveHarness(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		if (!actor)
			return errorPage(request, 422, 'Coding harness', 'Enter your name. Checkmate records it with the setting.')
		try {
			saveWorkspaceHarness(store, actor, form.get('harness') ?? '')
		} catch (error) {
			return errorPage(request, 422, 'Coding harness', engineText(error))
		}
		redirect(request.res, '/settings/harness', [
			...cookies,
			cookie('checkmate_toast', 'Saved the coding harness', 60),
		])
	}

	function saveServicesForm(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		const section = form.get('section') ?? ''
		const services = servicesFromForm(servicesSetting(store), form)
		const page = (error: string) => () => servicesPage(store, context(request), { section, services, error })
		if (!actor) return refuse(request, page('Enter your name. Checkmate records it with the setting.'), cookies)
		let saved
		try {
			saved = saveServices(store, actor, services)
		} catch (error) {
			return refuse(request, page(engineText(error)), cookies)
		}
		if (saved.reasons.length)
			return render(request, servicesPage(store, context(request), null, section, saved.reasons), cookies)
		redirect(request.res, `/settings/services?section=${encodeURIComponent(section)}`, [
			...cookies,
			cookie('checkmate_toast', 'Saved the services', 60),
		])
	}

	function saveModel(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		const typed = form.get('model') ?? ''
		const page = (error: string) => () => harnessPage(store, context(request), env, null, { value: typed, error })
		if (!actor) return refuse(request, page('Enter your name. Checkmate records it with the setting.'), cookies)
		const harness = selectedHarness(workspaceUiEnv(store, env))
		if (form.get('harness') !== harness)
			return refuse(
				request,
				() =>
					harnessPage(store, context(request), env, null, {
						value: requestModelText(store, harness),
						error: 'The coding harness changed. Reload the page and try again.',
					}),
				cookies
			)
		try {
			saveRequestModel(store, actor, typed, harness)
		} catch (error) {
			return refuse(request, page(engineText(error)), cookies)
		}
		redirect(request.res, '/settings/harness?section=models', [
			...cookies,
			cookie(
				'checkmate_toast',
				typed.trim() ? 'Saved the model for chats' : 'Chats use the model of the coding harness',
				60
			),
		])
	}

	function saveModelSettings(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		const harness = selectedHarness(workspaceUiEnv(store, env))
		const tester = form.get('testerModel') ?? testerModelText(store, harness)
		const requested = form.get('requestModel') ?? requestModelText(store, harness)
		const page = (error: string) => () =>
			harnessPage(store, context(request), env, null, { value: requested, error: '' }, { value: tester, error })
		if (!actor) return refuse(request, page('Enter your name. Checkmate records it with the setting.'), cookies)
		if (form.get('harness') !== harness)
			return refuse(
				request,
				() =>
					harnessPage(
						store,
						context(request),
						env,
						null,
						{ value: requestModelText(store, harness), error: '' },
						{
							value: testerModelText(store, harness),
							error: 'The coding harness changed. Reload the page and try again.',
						}
					),
				cookies
			)
		if (!form.has('requestModel') || !form.has('testerModel'))
			return refuse(request, page('Reload the page to save both model choices.'), cookies)
		try {
			saveModels(
				store,
				actor,
				harness,
				requested,
				tester,
				form.get('requestEffort') ?? undefined,
				form.get('testerEffort') ?? undefined
			)
		} catch (error) {
			return refuse(request, page(engineText(error)), cookies)
		}
		redirect(request.res, '/settings/harness?section=models', [
			...cookies,
			cookie('checkmate_toast', 'Saved the models', 60),
		])
	}

	function saveRules(request: Request, form: URLSearchParams) {
		const { actor, cookies } = actorFrom(request, form)
		const typed = form.get('rules') ?? ''
		const page = (error: string) => () => harnessPage(store, context(request), env, { value: typed, error })
		if (!actor) return refuse(request, page('Enter your name. Checkmate records it with the setting.'), cookies)
		const harness = selectedHarness(workspaceUiEnv(store, env))
		if (form.get('harness') !== harness)
			return refuse(
				request,
				() =>
					harnessPage(store, context(request), env, {
						value: testerRulesText(store, harness),
						error: 'The coding harness changed. Reload the page and try again.',
					}),
				cookies
			)
		try {
			saveTesterRules(store, actor, typed, harness)
		} catch (error) {
			return refuse(request, page(engineText(error)), cookies)
		}
		redirect(request.res, '/settings/harness?section=rules', [
			...cookies,
			cookie('checkmate_toast', 'Saved the tool rules of testers', 60),
		])
	}

	function setupChoice(form: URLSearchParams, url: string) {
		const typed = form.get('operations') ?? ''
		const local = url === '' || isLocalAddress(url)
		const yes = typed === 'yes' || (typed === '' && local)
		return { yes, chosen: typed === 'yes' || typed === 'no' || local, local }
	}

	function setupAddress(url: string) {
		return /^https?:\/\/[^\s/]+/i.test(url) ? URL.parse(url) : null
	}

	// The entries of an application that is not a web application: one form field for each entry that a recipe declares.
	const otherEntries = () =>
		[...declaredEntryPoints(recipes(store.workspace)).values()].filter((entry) => entry.name !== 'web')

	function otherEntryValues(form: URLSearchParams) {
		return Object.fromEntries(
			otherEntries()
				.map((entry) => [entry.name, (form.get(`entry.${entry.name}`) ?? '').trim()])
				.filter(([, value]) => value)
		) as Record<string, string>
	}

	function previewSetup(request: Request, form: URLSearchParams) {
		const url = (form.get('url') ?? '').trim()
		const others = otherEntryValues(form)
		const address = setupAddress(url)
		const reply = (body: Record<string, unknown>) =>
			send(request.res, 200, 'application/json; charset=utf-8', JSON.stringify(body))
		if (!address && !Object.keys(others).length)
			return reply({ error: 'Give a full address, for example http://localhost:3000.' })
		try {
			const choice = setupChoice(form, address ? url : '')
			const input = actionInput('setup', {
				...(address ? { url } : {}),
				entries: Object.keys(others).length ? others : undefined,
				targetId: form.get('target')?.trim() || undefined,
				environment: form.get('environment')?.trim() || undefined,
				operations: choice.yes ? undefined : [readOnlyOperation],
			})
			const planned = setupAssumptions(store.workspace, { ...input, env })
			reply({
				address: address ? address.host : Object.values(others).join(' '),
				local: choice.local,
				targetId: planned.targetId,
				assumed: assumedRows(planned.assumed.filter((line) => !line.startsWith('target='))),
			})
		} catch (error) {
			reply({ error: plainMessage(error) })
		}
	}

	async function setUp(request: Request, form: URLSearchParams) {
		const back = '/setup'
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: Html | string, field = '') => actionRefusal(request, back, message, field)
		const typedUrl = (form.get('url') ?? '').trim()
		const others = otherEntryValues(form)
		if (!actor) return refuse('Enter your name. Checkmate records it with the target.')
		const address = setupAddress(typedUrl)
		const url = address ? typedUrl : ''
		if (!address && (typedUrl || !Object.keys(others).length)) {
			const onHome = !targetList(store).length
			const submitted = values(form, [
				'url',
				'target',
				'environment',
				'operations',
				...otherEntries().map((entry) => `entry.${entry.name}`),
			])
			return render(
				request,
				onHome
					? firstRunPage(store.workspace, context(request), onHome, cameFrom(request), submitted)
					: targetsPage(
							store,
							context(request),
							setupForm(context(request), store.workspace, submitted, true),
							422
						),
				cookies
			)
		}
		const choice = setupChoice(form, url)
		if (!choice.chosen)
			return refuse(
				`${address?.host} is not a local address. Choose whether testers may change data there.`,
				'operations'
			)
		if (!choice.local && form.get('confirmed') !== '1')
			return refuse(`Confirm that Checkmate may test ${address?.host}, an address that is not local.`, 'url')
		const typedTarget = form.get('target')?.trim() || undefined
		const environment = form.get('environment')?.trim() || undefined
		try {
			const input = actionInput('setup', {
				url: address ? url : undefined,
				entries: Object.keys(others).length ? others : undefined,
				targetId: typedTarget,
				environment,
				operations: choice.yes ? undefined : [readOnlyOperation],
			})
			if (address) requireAnswer(await urlReachable(url), url)
			const reply = setupTarget(store, actor, { ...input, answered: address ? true : undefined, env })
			if (reply.status !== 'completed') return refuse(reply.reasons.join(' '), 'target')
			if (!reply.data.ready) {
				const targetId = String(reply.data.targetId)
				redirect(request.res, `/settings/targets/${encodeURIComponent(targetId)}`, [
					...cookies,
					cookie(
						'checkmate_toast',
						`The application answered, but the saved profile is not ready. Recheck it: checkmate qa setup ${targetId}`,
						60
					),
				])
				return
			}
			redirect(request.res, `/new?target=${encodeURIComponent(String(reply.data.targetId))}`, [
				...cookies,
				cookie('checkmate_toast', `Set up target ${reply.data.targetId}`, 60),
			])
		} catch (error) {
			const text = engineText(error)
			refuse(
				text,
				/\/targetId/.test(text)
					? 'target'
					: /production/.test(text)
						? 'environment'
						: /did not answer/.test(text)
							? 'url'
							: ''
			)
		}
	}

	function startChange(request: Request, form: URLSearchParams) {
		const back = '/new'
		const { actor, cookies } = actorFrom(request, form)
		const refuse = (message: Html | string, field = '') => actionRefusal(request, back, message, field)
		const text = form.get('text') ?? ''
		const typedFile = form.get('file')?.trim() ?? ''
		const planId = form.get('plan')?.trim() ?? ''
		const targetId = form.get('target')?.trim() ?? ''
		const build = form.get('build')?.trim() ?? ''
		const level = form.get('level')?.trim() || 'normal'
		const [since, until, repo] = ['since', 'until', 'repo'].map((name) => form.get(name)?.trim() || undefined)
		const allow = ruleTokens(form.get('rules') ?? '')
		if (!actor) return refuse('Enter your name. Checkmate records it with the plan and the test.')
		if (!typedFile && !text.trim())
			return refuse('Give the ticket: the path of a file in the workspace, or the pasted text.', 'file')
		if (typedFile && text.trim()) return refuse('Give the file or the pasted text, not both.', 'text')
		let source = ''
		try {
			if (typedFile) source = ticketFile(store, typedFile)
		} catch (error) {
			return refuse(engineText(error), 'file')
		}
		if (hasRequest(store, planId))
			return refuse(`A plan ${planId} exists already. Give another name, or test it from its page.`, 'plan')
		if (!targetList(store).some((item) => item.targetId === targetId))
			return refuse('Choose a target, or set one up.', 'target')
		if (form.get('mode') === 'plan')
			return openPlanMode(request, { actor, cookies, planId, targetId, build, text, source })
		if (form.has('harness') && form.get('harness') !== selectedHarness(launchEnv()))
			return refuse('The coding harness changed. Reload the page and try again.')
		if (until && !since) return refuse('Until needs Since. Fill in Since, or leave Until empty.', 'until')
		const chosen = instanceFrom(form, targetId)
		if (chosen.error) return refuse(chosen.error, 'instance')
		const instance =
			activeInstances(targetId).find((item) => item.instanceId === chosen.instance) ??
			activeInstances(targetId)[0]
		const address = instance && addressOf(targetId, instance.entries)
		if (address && URL.canParse(address) && !isLocalAddress(address) && form.get('confirmed') !== '1')
			return refuse(`Confirm that Checkmate may test ${hostOf(address)}, an address that is not local.`, 'target')
		const childEnv = launchEnv()
		const harness = selectedHarness(childEnv)
		const kept = text.trim() ? `.checkmate/sources/${planId}.md` : ''
		let input
		try {
			input = actionInput('start_test', {
				planId,
				target: targetId,
				sources: [kept || source],
				build,
				level,
				instance: chosen.instance,
				since,
				until,
				repo,
			})
			requireChild(childEnv, harness)
			launchPlan(
				targetRevision(store, targetId).profile,
				{
					planId,
					build,
					allow,
					claudeArgs: [],
					level: input.level,
					testerModels: testerChoicesFrom(form, 'testerModel'),
					testerEfforts: testerChoicesFrom(form, 'testerEffort'),
				},
				childEnv,
				testerModelText(store, harness),
				true
			)
		} catch (error) {
			const message = engineText(error)
			return refuse(message, /tool rules/.test(message) ? 'rules' : '')
		}
		try {
			if (kept) {
				mkdirSync(resolve(store.workspace, '.checkmate', 'sources'), { recursive: true })
				writeFileSync(resolve(store.workspace, kept), text.endsWith('\n') ? text : `${text}\n`)
			}
			const started = runTest(
				store,
				actor,
				{
					...input,
					allow,
					claudeArgs: [],
					testerModels: testerChoicesFrom(form, 'testerModel'),
					testerEfforts: testerChoicesFrom(form, 'testerEffort'),
				},
				childEnv,
				true
			)
			redirect(request.res, `/explorations/${started.subject}`, [
				...cookies,
				cookie('checkmate_toast', `Started ${started.subject} on build ${build}`, 60),
			])
		} catch (error) {
			if (kept && !hasRequest(store, planId)) rmSync(resolve(store.workspace, kept), { force: true })
			refuse(engineText(error))
		}
	}

	function openPlanMode(
		request: Request,
		change: {
			actor: string
			cookies: string[]
			planId: string
			targetId: string
			build: string
			text: string
			source: string
		}
	) {
		const { actor, cookies, planId, targetId, build, text } = change
		const refuse = (message: string, field = '') => actionRefusal(request, '/new', message, field)
		if (!planId) return refuse('Give the name of the plan.', 'plan')
		const kept = text.trim() ? `.checkmate/sources/${planId}.md` : ''
		try {
			if (kept) {
				mkdirSync(resolve(store.workspace, '.checkmate', 'sources'), { recursive: true })
				writeFileSync(resolve(store.workspace, kept), text.endsWith('\n') ? text : `${text}\n`)
			}
			const sources = [kept || change.source]
			openPlan(store, actor, {
				planId,
				target: `${targetId}@${targetRevision(store, targetId).revision}`,
				request: {
					objective: changeObjective(sources),
					context: { sources },
					mode: 'plan',
					...(build ? { build } : {}),
				},
			})
			redirect(request.res, `/plans/${planId}/request`, [
				...cookies,
				cookie('checkmate_toast', `Opened ${planId} in plan mode`, 60),
			])
		} catch (error) {
			if (kept && !hasRequest(store, planId)) rmSync(resolve(store.workspace, kept), { force: true })
			refuse(engineText(error))
		}
	}

	function planOfExploration(explorationId: string) {
		return explorationRow(store, explorationId).plan_id
	}

	function verdictState(form: URLSearchParams) {
		return { ...emptyState(), values: values(form, ['verdict', 'rationale', 'actor']) }
	}

	function decide(
		request: Request,
		form: URLSearchParams,
		choices: string[],
		page: (state: FormState) => Page,
		record: (actor: string, verdict: string, rationale: string, sha: string, token: string) => string,
		staleCheck: (sha: string, token: string) => FormState['stale']
	) {
		const state = verdictState(form)
		const { actor, cookies } = actorFrom(request, form)
		const view = () => page(state)
		const sha = form.get('sha') ?? ''
		const token = form.get('decision') ?? ''
		state.stale = staleCheck(sha, token)
		if (state.stale) return refuse(request, view, cookies)
		if (form.get('back')) return refuse(request, () => ({ ...view(), status: 200 }), cookies)
		if (!choices.includes(state.values.verdict)) state.error = 'Choose a decision.'
		else if (!actor) state.error = 'Enter your name. Checkmate records it with your decision.'
		else if (!state.values.rationale.trim())
			state.error = 'Write a rationale. Checkmate records it with your decision.'
		if (state.error) return refuse(request, view, cookies)
		if (form.get('confirmed') !== '1') {
			state.confirm = true
			return refuse(request, () => ({ ...view(), status: 200 }), cookies)
		}
		let flash: string
		try {
			flash = record(actor, state.values.verdict, state.values.rationale.trim(), sha, token)
		} catch (error) {
			state.stale = staleCheck(sha, token)
			if (!state.stale) state.error = plainMessage(error)
			return refuse(request, view, cookies)
		}
		const next = nextItem(flash, cookies, form)
		redirect(request.res, next.location, next.cookies)
	}

	function decidedBanner(subject: string, latest: Approval | undefined, verdicts: Record<string, string>) {
		const what = latest
			? html`${subject} was ${verdicts[latest.verdict]} by ${latest.actor} after you opened this page.`
			: html`${subject} has another decision now.`
		return html`<strong>${what}</strong> Your decision was not recorded. Your text is kept below. Review the
			decision, then send again.`
	}

	function decidePlan(request: Request, form: URLSearchParams, planId: string, revision: number) {
		const subject = `${planId}@${revision}`
		decide(
			request,
			form,
			['approve', 'reject'],
			(state) =>
				inQueue(request, form, () => planPage(store, context(request), planId, revision, state), state)(),
			(actor, verdict, rationale, sha, token) => {
				const input = { reference: subject, rationale, expectSha256: sha, expectDecision: token }
				if (verdict === 'approve') approvePlan(store, actor, input)
				else rejectPlan(store, actor, input)
				return `${verdict === 'approve' ? 'Approved' : 'Rejected'} ${subject}`
			},
			(sha, token) => {
				const detail = planDetail(store, planId, revision)
				if (detail.sha256 !== sha)
					return html`<strong>${subject} has another digest now.</strong> Your decision was not recorded. Your
						text is kept below. Review the plan, then send again.`
				if (decisionToken(store, 'plan', subject) === token) return null
				return decidedBanner(subject, latestApproval(store, 'plan', subject), {
					approved: 'approved',
					rejected: 'rejected',
				})
			}
		)
	}

	function decideRun(request: Request, form: URLSearchParams, runId: string) {
		decide(
			request,
			form,
			['accept', 'reject'],
			(state) => inQueue(request, form, () => runPage(store, context(request), runId, undefined, state), state)(),
			(actor, verdict, rationale, sha, token) => {
				const input = { runId, rationale, expectSha256: sha, expectDecision: token }
				if (verdict === 'accept') acceptResult(store, actor, input)
				else rejectResult(store, actor, input)
				return `${verdict === 'accept' ? 'Accepted' : 'Rejected'} ${runId}`
			},
			(sha, token) => {
				const result = runDetail(store, runId).result
				if (!result) return null
				if (result.sha256 !== sha)
					return html`<strong>${runId} has a new result.</strong> Your decision was not recorded. Your text is
						kept below. Review the result, then send again.`
				if (decisionToken(store, 'result', runId) === token) return null
				return decidedBanner(runId, latestApproval(store, 'result', runId), {
					approved: 'accepted',
					rejected: 'rejected',
				})
			}
		)
	}

	function adopt(request: Request, form: URLSearchParams, runId: string, gapId: string) {
		const { actor, cookies } = actorFrom(request, form)
		const planId = runDetail(store, runId).planId
		const sha = form.get('sha') ?? ''
		const page = (message: AdoptError['message']) => () =>
			runPage(store, context(request), runId, undefined, null, { gapId, message })
		if (!actor) return refuse(request, page('Enter your name. Checkmate records it with the change.'), cookies)
		const latest = planDetail(store, planId)
		let adopted
		try {
			adopted = adoptGaps(store, actor, {
				reference: `${planId}@${latest.latestRevision}`,
				runId,
				gapIds: [gapId],
				expectSha256: sha,
			})
		} catch (error) {
			const message =
				latest.sha256 === sha
					? plainMessage(error)
					: html`<strong>${planId} changed after you opened this page.</strong> ${gapId} was not brought into
							the plan. Review the plan, then send again.`
			return refuse(request, page(message), cookies)
		}
		redirect(request.res, `/runs/${runId}?item=${encodeURIComponent(`gap:${gapId}`)}`, [
			...cookies,
			cookie('checkmate_toast', `Brought ${gapId} into ${adopted.subject}`, 60),
		])
	}

	function saveEdit(request: Request, form: URLSearchParams, planId: string, revision: number) {
		const { actor, cookies } = actorFrom(request, form)
		const subject = `${planId}@${revision}`
		const detail = planDetail(store, planId, revision)
		const base = planCandidate(detail.plan)
		const removing = form.get('mode') === 'remove' ? (form.get('test') ?? '') : null
		const mode = form.get('mode') === 'json' || removing !== null ? 'json' : 'form'
		const sha = form.get('sha') ?? ''
		const state: EditState = {
			mode,
			candidate: base,
			json: form.get('json') ?? '',
			actor: form.get('actor') ?? '',
			error: null,
			field: null,
			stale: null,
			unsaved: null,
			orig: form.get('orig') ?? JSON.stringify(base),
			removed: [],
			rationale: form.get('rationale') ?? '',
		}
		const page = () => editPage(store, context(request), planId, revision, state)
		let candidate: unknown
		if (removing !== null) {
			candidate = { ...base, tests: base.tests.filter((test) => test.id !== removing) }
			state.json = candidateJson(candidate)
			if (!base.tests.some((test) => test.id === removing)) state.error = `${subject} has no test ${removing}.`
		} else if (mode === 'json') {
			try {
				candidate = JSON.parse(state.json)
			} catch (error) {
				state.error = `The JSON is not valid: ${plainMessage(error)}`
				state.field = 'json'
			}
		} else {
			state.candidate = candidateFromForm(base, form)
			state.json = candidateJson(state.candidate)
			candidate = state.candidate
		}
		state.removed = removedTests(base, candidate)
		const rationale = state.rationale.trim()
		const blank = mode === 'form' ? emptyField(base, form) : null
		if (blank && !state.error)
			[state.error, state.field] = [`Fill in ${blank.label}. It cannot be empty.`, blank.name]
		if (!state.error && !state.removed.length && candidateJson(candidate) === candidateJson(base))
			return redirect(request.res, `/plans/${subject}`, [
				...cookies,
				cookie('checkmate_toast', `No changes. ${subject} is not saved again.`, 60),
			])
		if (!actor) state.error ??= 'Enter your name. Checkmate records it with the edit.'
		if (state.removed.length && !rationale)
			state.error ??= `The edit removes ${state.removed.join(', ')}. Write the reason in Reason for removal.`
		if (state.error) return refuse(request, page, cookies)
		let saved
		try {
			saved = editPlan(store, actor, {
				reference: subject,
				candidate,
				expectSha256: sha,
				...(rationale ? { rationale } : {}),
			}).data
		} catch (error) {
			const latest = planDetail(store, planId)
			if (latest.latestRevision === revision && latest.sha256 === sha) {
				state.error = plainMessage(error)
				return refuse(request, page, cookies)
			}
			const fresh = planCandidate(latest.plan)
			state.unsaved = ownChanges(form, fresh)
			state.orig = JSON.stringify(fresh)
			state.candidate = fresh
			state.json = candidateJson(fresh)
			state.removed = []
			state.stale = html`<strong>${planId} changed after you opened the editor.</strong> Your edits were not
				saved. The editor shows ${planId}@${latest.latestRevision} as it is now. Your changes are listed above
				it.`
			return refuse(
				request,
				() => editPage(store, context(request), planId, latest.latestRevision, state),
				cookies
			)
		}
		const saving = `${planId}@${saved.revision}`
		const flash =
			saved.edit === 'in_place'
				? `Saved ${saving} in place`
				: `Saved ${saving}${planDetail(store, planId).approval.policy === 'none' ? '' : '. It needs approval.'}`
		redirect(request.res, `/plans/${saving}`, [...cookies, cookie('checkmate_toast', flash, 60)])
	}

	function saveInstance(request: Request, form: URLSearchParams, targetId: string) {
		const { actor, cookies } = actorFrom(request, form)
		const entryPoints = targetRequest(store, targetId).entryPoints
		const state: InstanceForm = {
			values: values(form, [
				'instanceId',
				'environment',
				'references',
				...entryPoints.map((entry) => `entry.${entry.name}`),
			]),
			error: null,
			field: null,
		}
		const again = () => {
			const kept = JSON.stringify(state)
			if (kept.length > 3000)
				return refuse(request, () => targetPage(store, context(request), targetId, null, state), cookies)
			redirect(request.res, `/settings/targets/${targetId}#add-instance`, [
				...cookies,
				cookie('checkmate_instance', kept, 60),
			])
		}
		const instanceId = state.values.instanceId.trim()
		const empty = entryPoints.find((entry) => !state.values[`entry.${entry.name}`].trim())
		if (!actor)
			[state.error, state.field] = ['Enter your name. Checkmate records it with the instance.', 'instance-actor']
		else if (!instanceId) [state.error, state.field] = ['Enter an instance ID.', 'instance-id']
		else if (empty)
			[state.error, state.field] = [`Fill in ${empty.name}. It cannot be empty.`, `entry-${empty.name}`]
		if (state.error) return again()
		try {
			addInstance(store, actor, { targetId, instanceId, instance: instanceFromForm(entryPoints, form) })
		} catch (error) {
			state.error = plainMessage(error)
			return again()
		}
		redirect(request.res, `/settings/targets/${targetId}#instance-${instanceId}`, [
			...cookies,
			cookie('checkmate_toast', `Added instance ${instanceId} to ${targetId}`, 60),
		])
	}

	function retire(request: Request, form: URLSearchParams, targetId: string, instanceId: string) {
		const { actor, cookies } = actorFrom(request, form)
		const page = (error: string) => () =>
			targetPage(store, context(request), targetId, null, null, { instanceId, error })
		if (form.get('confirmed') !== '1')
			return refuse(request, page('Confirm that you want to retire the instance.'), cookies)
		if (!actor) return refuse(request, page('Enter your name. Checkmate records it with the change.'), cookies)
		try {
			retireInstance(store, actor, { targetId, instanceId })
		} catch (error) {
			return refuse(request, page(plainMessage(error)), cookies)
		}
		redirect(request.res, `/settings/targets/${targetId}#instance-${instanceId}`, [
			...cookies,
			cookie('checkmate_toast', `Retired instance ${instanceId} of ${targetId}`, 60),
		])
	}

	function knownWork(workId: string) {
		try {
			return workDetail(store, workId)
		} catch {
			return null
		}
	}

	function openWork(request: Request, workId: string) {
		if (!knownWork(workId))
			return errorPage(
				request,
				404,
				'Work not found',
				`Checkmate has no work ${workId}. Open Activity to see the open work.`
			)
		const state = { ...emptyWorkState(), notKept: request.url.searchParams.get('token') === 'not-kept' }
		render(request, workPage(store, context(request), workId, state, options.workTypes))
	}

	function workDone(request: Request, workId: string, cookies: string[], flash: string, where = `/work/${workId}`) {
		redirect(request.res, where, [...cookies, cookie('checkmate_toast', flash, 60)])
	}

	function workAction(request: Request, form: URLSearchParams, workId: string, action: string) {
		const detail = knownWork(workId)
		if (!detail)
			return errorPage(
				request,
				404,
				'Work not found',
				`Checkmate has no work ${workId}. Open Activity to see the open work.`
			)
		const { actor, cookies } = actorFrom(request, form)
		const state: WorkPageState = {
			...emptyWorkState(),
			status: 422,
			values: values(form, [
				'text',
				'cause',
				'reasons',
				'reason',
				'reply',
				...testFieldNames,
				...(workFormOf(detail.work.type)?.fields.map((each) => each.name) ?? []),
			]),
		}
		const again = (error: string | null, field: string | null = null, status = 422) =>
			refuse(
				request,
				() => workPage(store, context(request), workId, { ...state, error, field, status }, options.workTypes),
				cookies
			)
		if (!actor) return again('Enter your name. Checkmate records it with the work.')
		try {
			// A chat turn is not taken, but a person stops it as any other work.
			if (action === 'take' || (action === 'stop' && detail.work.type !== 'assistant.turn'))
				requireTakeable(detail.work.type)
		} catch (error) {
			return again(engineText(error))
		}
		if (action === 'take') return takeAction(request, form, workId, actor, cookies, again)
		if (action === 'stop') return stopAction(request, form, workId, actor, cookies, again)
		const held = heldToken(store, store.workspace, workId, actor)
		if (!held)
			return again(`You hold no claim of ${workId} in this browser. Nothing is recorded. Load the page again.`)
		const token = { value: held.token, claim: Number(form.get('claim')) }
		if (!Number.isInteger(token.claim) || token.claim < 1)
			return again(`This form names no claim of ${workId}. Nothing is recorded. Load the page again.`)
		if (action === 'report') return reportAction(request, form, workId, actor, token, cookies, again)
		if (detail.earlierRunner !== null && ['finish', 'check', 'close'].includes(action))
			return again(
				`${earlierRunnerText(workId, detail.earlierRunner)} Nothing is recorded. ${action === 'finish' ? 'Finish' : 'Act'} after it ends.`,
				null,
				409
			)
		if (action === 'check' || action === 'close') {
			if (detail.work.type !== 'qa.execute') return again(`Work ${workId} has no run. Nothing is recorded.`)
			const { runId } = detail.work.input as WorkQaExecute
			const test = action === 'check' ? checkInput(form, runId) : closeInput(form, runId)
			if ('error' in test) return again(test.error, test.field)
			return testAction(request, workId, actor, token, cookies, again, test)
		}
		if (action === 'finish') {
			return finishAction(request, form, detail.work.type, workId, actor, token, cookies, state, again)
		}
		if (action === 'fail') return failAction(request, form, workId, actor, token, cookies, state, again)
		return releaseAction(request, form, workId, actor, token, cookies, again)
	}

	type FormToken = { value: string; claim: number }

	function underClaim<T>(token: FormToken, change: () => T) {
		store.work = (at) => requireClaimNumber(store, token.value, token.claim, at)
		try {
			return change()
		} finally {
			store.work = undefined
		}
	}

	type Again = (error: string | null, field?: string | null, status?: number) => void

	function attempt(again: Again, change: () => void) {
		try {
			change()
		} catch (error) {
			again(engineText(error))
		}
	}

	function takeAction(
		request: Request,
		form: URLSearchParams,
		workId: string,
		actor: string,
		cookies: string[],
		again: Again
	) {
		const over = form.get('over')
		attempt(again, () => {
			const reply = takeWork(store, actor, { workId, over: over === null ? undefined : Number(over) })
			try {
				keepClaimToken(store.workspace, workId, reply.data.token as string)
			} catch {
				return redirect(request.res, `/work/${workId}?token=not-kept`, cookies)
			}
			workDone(request, workId, cookies, `Took ${workId}`)
		})
	}

	function stopAction(
		request: Request,
		form: URLSearchParams,
		workId: string,
		actor: string,
		cookies: string[],
		again: Again
	) {
		const reason = form.get('reason')?.trim() ?? ''
		if (!reason) return again('Write the reason for the stop.', 'reason')
		attempt(again, () => {
			cancelWork(store, actor, { workId, reason })
			forgetClaimToken(store.workspace, workId)
			workDone(request, workId, cookies, `Stopped ${workId}`)
		})
	}

	function reportAction(
		request: Request,
		form: URLSearchParams,
		workId: string,
		actor: string,
		token: FormToken,
		cookies: string[],
		again: Again
	) {
		const text = form.get('text')?.trim() ?? ''
		attempt(again, () => {
			const reply = underClaim(token, () =>
				reportWork(store, actor, {
					token: token.value,
					seq: Number(form.get('seq')),
					items: text ? [{ kind: 'activity', text }] : [],
				})
			)
			if (reply.data.recorded === false)
				return again(
					'A later report exists. Checkmate did not record this one. Load the page again.',
					null,
					409
				)
			workDone(request, workId, cookies, `Reported on ${workId}`)
		})
	}

	function finishAction(
		request: Request,
		form: URLSearchParams,
		type: string,
		workId: string,
		actor: string,
		token: FormToken,
		cookies: string[],
		state: WorkPageState,
		again: Again
	) {
		const fields = workFormOf(type)
		const parsed = fields ? formReply(fields, state.values) : jsonReply(state.values[replyField.name])
		if ('error' in parsed) return again(parsed.error, fields ? null : `work-finish-${replyField.name}`)
		attempt(again, () => {
			const reply = underClaim(token, () =>
				finishWork(store, actor, { token: token.value, reply: parsed.reply }, options.workTypes)
			)
			if (reply.status === 'rejected')
				return refuse(
					request,
					() =>
						workPage(
							store,
							context(request),
							workId,
							{ ...state, reasons: reply.reasons },
							options.workTypes
						),
					cookies
				)
			forgetClaimToken(store.workspace, workId, token.value)
			workDone(request, workId, cookies, `Finished ${workId}`)
		})
	}

	function formText(form: URLSearchParams, name: string) {
		return form.get(name)?.trim() ?? ''
	}

	type TestWrite = { done: string; write: (actor: string) => unknown }
	type TestRefusal = { error: string; field: string }

	function checkInput(form: URLSearchParams, runId: string): TestWrite | TestRefusal {
		const [testId, assertionId] = formText(form, 'checkAssertion').split('.')
		if (!testId || !assertionId) return { error: 'Choose the assertion.', field: 'work-check-assertion' }
		const observed = formText(form, 'checkObserved')
		const optional = (name: string, field: string) =>
			formText(form, field) ? { [name]: formText(form, field) } : {}
		const evidence = formText(form, 'checkEvidence')
		return {
			done: `Recorded ${testId}.${assertionId}`,
			write: (actor) =>
				checkAssertion(
					store,
					actor,
					actionInput('record_check', {
						runId,
						testId,
						assertionId,
						...(form.get('checkAbsent') ? { absent: true } : {}),
						...(observed ? { observed } : {}),
						...optional('result', 'checkResult'),
						...optional('request', 'checkRequest'),
						...optional('reason', 'checkReason'),
						...(evidence ? { evidence: [{ text: evidence }] } : {}),
					})
				),
		}
	}

	function closeInput(form: URLSearchParams, runId: string): TestWrite | TestRefusal {
		const testId = formText(form, 'closeTest')
		if (!testId) return { error: 'Choose the test.', field: 'work-close-test' }
		const outcome = formText(form, 'closeOutcome')
		const reason = formText(form, 'closeReason')
		if (outcome && !reason)
			return { error: `Write the reason for the outcome ${outcome}.`, field: 'work-close-reason' }
		if (!outcome && (reason || formText(form, 'closeCause') || formText(form, 'closeEvidence')))
			return {
				error: 'A reason, a cause, and tool output go with an outcome. Choose the outcome, or clear them.',
				field: 'work-close-outcome',
			}
		const cause = formText(form, 'closeCause')
		const evidence = formText(form, 'closeEvidence')
		return {
			done: `Closed ${testId}`,
			write: (actor) =>
				closeTest(
					store,
					actor,
					actionInput('close_test', {
						runId,
						testId,
						...(outcome ? { outcome, reason } : {}),
						...(cause ? { cause } : {}),
						...(evidence ? { evidence: [{ text: evidence }] } : {}),
					})
				),
		}
	}

	function testAction(
		request: Request,
		workId: string,
		actor: string,
		token: FormToken,
		cookies: string[],
		again: Again,
		test: TestWrite
	) {
		attempt(again, () => {
			underClaim(token, () => test.write(actor))
			workDone(request, workId, cookies, test.done)
		})
	}

	function failAction(
		request: Request,
		form: URLSearchParams,
		workId: string,
		actor: string,
		token: FormToken,
		cookies: string[],
		state: WorkPageState,
		again: Again
	) {
		const cause = failCauses.find((each) => each === form.get('cause'))
		const reasons = state.values.reasons
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean)
		if (!cause) return again('Choose the cause of the failure.', 'work-fail-cause')
		if (!reasons.length || reasons.length > 10)
			return again('Give 1 to 10 reasons, one on each line.', 'work-fail-reasons')
		if (form.get('back') || form.get('confirmed') !== '1')
			return refuse(
				request,
				() =>
					workPage(
						store,
						context(request),
						workId,
						{ ...state, status: 200, confirmFail: !form.get('back') },
						options.workTypes
					),
				cookies
			)
		attempt(again, () => {
			underClaim(token, () => failWork(store, actor, { token: token.value, cause, reasons }))
			forgetClaimToken(store.workspace, workId, token.value)
			workDone(request, workId, cookies, `Failed ${workId}`)
		})
	}

	function releaseAction(
		request: Request,
		form: URLSearchParams,
		workId: string,
		actor: string,
		token: FormToken,
		cookies: string[],
		again: Again
	) {
		attempt(again, () => {
			underClaim(token, () =>
				releaseWork(store, actor, { token: token.value, reason: form.get('reason') ?? undefined })
			)
			forgetClaimToken(store.workspace, workId, token.value)
			workDone(request, workId, cookies, `Gave ${workId} back`)
		})
	}

	async function post(request: Request) {
		const origin = request.req.headers.origin
		if (origin !== undefined && origin !== `http://${request.req.headers.host}`)
			return send(
				request.res,
				403,
				'text/plain; charset=utf-8',
				'Refused: the request comes from another origin.'
			)
		const form = await readForm(request.req)
		if (!form)
			return errorPage(
				request,
				413,
				'Form too large',
				'The form has more than 256 KiB of text. Checkmate did not record it. Go back, make the text shorter, then send the form again.'
			)
		if (!sameSecret(form.get('csrf') ?? '', csrf))
			return errorPage(
				request,
				403,
				'Form expired',
				'This form came from an earlier start of the UI. Load the page again, then send the form again.'
			)
		// Each form of the review UI is for a person. A sender that Checkmate cannot establish as a person is
		// refused, whatever the form.
		const notPerson = whyNotSender(request)
		if (notPerson)
			return actionRefusal(
				request,
				safeBack(form.get('back') ?? form.get('return')),
				`${notPerson} Nothing is recorded.`
			)
		const { pathname } = request.url
		if (pathname === '/theme') {
			const theme = form.get('theme') as Theme | null
			const effects = form.get('effects') as Effects | null
			return redirect(request.res, safeBack(form.get('back')), [
				...(theme === null ? [] : [cookie('checkmate_theme', themes.includes(theme) ? theme : 'crt')]),
				...(effects === null
					? []
					: [cookie('checkmate_effects', effectsChoices.includes(effects) ? effects : 'auto')]),
			])
		}
		if (pathname === '/actor') {
			const name = form.get('actor')?.trim() ?? ''
			if (!name)
				return errorPage(request, 422, 'Your name', 'Enter a name. Checkmate records it with each decision.')
			if (name.length > actorLimit)
				return errorPage(request, 422, 'Your name', `Use a name of ${actorLimit} characters or fewer.`)
			return redirect(request.res, safeBack(form.get('back')), [cookie('checkmate_actor', name)])
		}
		if (pathname === '/bulk') return bulk(request, form)
		if (pathname === '/settings/harness/select') return saveHarness(request, form)
		if (pathname === '/settings/services') return saveServicesForm(request, form)
		if (pathname === '/settings/harness/models') return saveModelSettings(request, form)
		if (pathname === '/settings/claude' || pathname === '/settings/harness/rules') return saveRules(request, form)
		if (pathname === '/settings/claude/model' || pathname === '/settings/harness/model')
			return saveModel(request, form)
		if (pathname === '/requests') return askText(request, form)
		if (pathname === '/chats') return sendChat(request, form)
		const chat = routes.chatTurn.exec(pathname)
		if (chat) return sendChat(request, form, chat[1])
		const planChatForm = routes.planChatPost.exec(pathname)
		if (planChatForm) return sendChat(request, form, planChatForm[4], planChatForm)
		if (pathname === '/requests/conversation') return newConversation(request, form)
		const stoppingRequest = routes.stopRequest.exec(pathname)
		if (stoppingRequest) return stopRequest(request, form, stoppingRequest[1])
		const proposing = routes.proposal.exec(pathname)
		if (proposing)
			return decideProposalForm(
				request,
				form,
				proposing[1],
				proposing[2],
				proposing[3] === 'confirm' ? 'confirmed' : 'dismissed'
			)
		if (pathname === '/setup/assumed') return previewSetup(request, form)
		if (pathname === '/setup') return await setUp(request, form)
		if (pathname === '/new') return startChange(request, form)
		const handoff = routes.handoff.exec(pathname)
		if (handoff) return handOver(request, form, handoff[1])
		const planFactory = routes.planFactory.exec(pathname)
		if (planFactory) return requestFactory(request, form, planFactory[1], planFactory[2] as 'build' | 'fix')
		const adding = routes.rules.exec(pathname)
		if (adding) return changeRule(request, form, adding[1], null)
		const editing = routes.rule.exec(pathname)
		if (editing) return changeRule(request, form, editing[1], editing[2])
		const removing = routes.removeRule.exec(pathname)
		if (removing) return removeRule(request, form, removing[1], removing[2])
		const starting = routes.startTest.exec(pathname)
		if (starting) return startTest(request, form, starting[1])
		const following = routes.startFollow.exec(pathname)
		if (following) return startAnswers(request, form, following[1])
		const harvesting = routes.harvest.exec(pathname)
		if (harvesting) return storeDefects(request, form, harvesting[1])
		const planQa = routes.planQa.exec(pathname)
		if (planQa) return requestQa(request, form, planQa[2] === 'plan' ? 'qa.plan' : 'qa.revise', planQa[1])
		const runQa = routes.runQa.exec(pathname)
		if (runQa) return requestQa(request, form, 'qa.execute', runQa[1])
		if (routes.permitMany.test(pathname)) return permitMany(request, form)
		const permitting = routes.permit.exec(pathname)
		if (permitting) return permit(request, form, permitting[1], permitting[2])
		const stopping = routes.stopRun.exec(pathname)
		if (stopping) return stopRun(request, form, stopping[1])
		const stoppingTester = routes.stopTester.exec(pathname)
		if (stoppingTester) return stopRun(request, form, stoppingTester[1], stoppingTester[2])
		const edit = routes.edit.exec(pathname)
		if (edit) return saveEdit(request, form, edit[1], Number(edit[2]))
		const question = routes.question.exec(pathname)
		if (question) return answerExplorationQuestion(request, form, question[1], question[2])
		const claim = routes.claim.exec(pathname)
		if (claim) return decideExplorationClaim(request, form, claim[1], claim[2])
		const gap = routes.gap.exec(pathname)
		if (gap) return answer(request, form, gap[1], Number(gap[2]), gap[3])
		const plan = routes.plan.exec(pathname)
		if (plan) return decidePlan(request, form, plan[1], Number(plan[2]))
		const run = routes.run.exec(pathname)
		if (run) return decideRun(request, form, run[1])
		const runGap = routes.runGap.exec(pathname)
		if (runGap) return adopt(request, form, runGap[1], runGap[2])
		const added = routes.addInstance.exec(pathname)
		if (added) return saveInstance(request, form, added[1])
		const retired = routes.retireInstance.exec(pathname)
		if (retired) return retire(request, form, retired[1], retired[2])
		const working = routes.workAction.exec(pathname)
		if (working) return workAction(request, form, working[1], working[2])
		return errorPage(request, 404, 'Page not found', `Checkmate has no form at ${pathname}.`)
	}

	async function handle(req: IncomingMessage, res: ServerResponse) {
		const host = req.headers.host
		if (host !== `127.0.0.1:${port}` && host !== `localhost:${port}`)
			return send(
				res,
				421,
				'text/plain; charset=utf-8',
				'Refused: unknown host. Open the URL that checkmate ui printed.'
			)
		const request: Request = {
			req,
			res,
			url: new URL(req.url ?? '/', `http://${host}`),
			cookies: parseCookies(req.headers.cookie),
		}
		try {
			if (req.method === 'POST' && request.url.pathname === lifecyclePath) {
				const action = req.headers['x-checkmate-action']
				const nonce = req.headers['x-checkmate-nonce']
				const proof = req.headers['x-checkmate-proof']
				if (
					(action !== 'status' && action !== 'open-pi' && action !== 'stop') ||
					typeof nonce !== 'string' ||
					!/^[0-9a-f]{48}$/.test(nonce) ||
					typeof proof !== 'string' ||
					!sameSecret(proof, lifecycleProof(hookToken, workspace, process.pid, action, nonce)) ||
					closed
				)
					return send(res, 403, 'text/plain; charset=utf-8', 'Refused.')
				if (action === 'open-pi') env.CHECKMATE_HARNESS = 'pi'
				if (action === 'stop') res.once('finish', () => void close())
				const body = JSON.stringify({ harness: selectedHarness(launchEnv()) })
				return send(res, 200, 'application/json; charset=utf-8', body, {
					'X-Checkmate-Proof': lifecycleProof(hookToken, workspace, process.pid, action, nonce, body),
				})
			}
			if (req.method === 'POST' && hooks.handles(request.url.pathname))
				return await hooks.handle(req, res, request.url.pathname)
			if (req.method === 'POST' && workApi.handles(request.url.pathname))
				return await workApi.handle(req, res, request.url)
			if (req.method === 'GET' || req.method === 'HEAD') return await get(request)
			if (req.method === 'POST') return await post(request)
			send(res, 405, 'text/plain; charset=utf-8', 'Method not allowed.', { Allow: 'GET, POST' })
		} catch (error) {
			const message = plainMessage(error)
			if (res.headersSent) return res.end()
			if (notFoundError(message)) return errorPage(request, 404, 'Not found', message)
			errorPage(request, 500, 'Something went wrong', `Checkmate could not finish the request: ${message}`)
		}
	}

	const server = createServer((req, res) => {
		void handle(req, res)
	})

	async function close() {
		if (closed) return
		closed = true
		hooks.close()
		workApi.close()
		clearInterval(poll)
		clearInterval(heartbeat)
		clearInterval(supervisorWatch)
		clearInterval(workWatch)
		clearInterval(recipeWatch)
		for (const client of clients) client.res.end()
		clients.clear()
		await new Promise<void>((resolve) => {
			const forceClose = setTimeout(() => server.closeAllConnections(), 1000)
			server.close(() => {
				clearTimeout(forceClose)
				resolve()
			})
		})
		closeStore(watch)
		closeStore(store)
		if (port) removeUiFile(options.workspace, port)
	}

	try {
		await new Promise<void>((resolve, reject) => {
			server.once('error', reject)
			server.listen(options.port ?? 0, '127.0.0.1', () => {
				server.off('error', reject)
				resolve()
			})
		})
		const address = server.address()
		port = typeof address === 'object' && address ? address.port : 0
		if (!liveUi(options.workspace)) {
			closeOpenPermissions(store, 'ui-stopped')
		}
		writeUiFile(options.workspace, { port, pid: process.pid, hookToken })
	} catch (error) {
		await close()
		throw error
	}

	return { url: `http://127.0.0.1:${port}/`, close }
}
