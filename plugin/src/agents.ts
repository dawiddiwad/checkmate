import { createRecordFolder } from './record-folders.ts'
import type { Reply, Store } from './store.ts'
import type { ExplorationEvent } from './explorations.ts'
import type { Launch } from './explorers.ts'
import type { Carried } from './recorder.ts'
import type { Env } from './sessions.ts'
import { authorizeBeforeEffects, completed, digest, write } from './store.ts'
import { Refusal, requireCondition, requireWellFormed, shellWord } from './contracts.ts'
import { addEvent, exploration, explorationEvents, explorationWork, workFolder } from './explorations.ts'
import { explorationRow, logEntries } from './journal.ts'
import {
	explorerBrief,
	followBrief,
	followEntriesText,
	mergeAgainPrompt,
	mergerPrompt,
	repairPrompt,
	rulesPrompt,
	rulesRepairPrompt,
	verifierBrief,
	verifierRepairPrompt,
} from './briefs.ts'
import type { Rule } from './rules.ts'
import { checkedRules, ruleSources, rulesNeeded, saveRules } from './rules.ts'
import {
	entryValues,
	explorerNames,
	keepWorkFiles,
	keepToolFolders,
	logMerge,
	mergeInput,
	pauseOf,
	removeWork,
	startOf,
	stopOf,
	unplacedReports,
	verifiedEntries,
	verifierActor,
	verifyInput,
	workItems,
} from './explorers.ts'
import { lastEntry, recordAnswer, recordTask } from './recorder.ts'
import { exploredRevision } from './testRevision.ts'
import { replyArray } from './sessions.ts'
import { requireValidRecipes, shellInstructions, testerTools } from './recipes.ts'
import {
	checkWork,
	endClaimProcesses,
	failWork,
	finishWork,
	insertClaim,
	isHeld,
	liveClaim,
	loadWork,
	lostText,
	openFences,
	reportWork,
	settleWork,
	tokenClaim,
	unfence,
	workDetail,
} from './work.ts'
import { launchHarness, workEntryCount } from './explore-work.ts'
import { claimLease, leaseResources, leaseRules, recover, workNeed } from './leases.ts'
import { humanClaimSecondsOf, sessionSecondsOf } from './settings.ts'
import { sessionTokenPath } from './work-claims.ts'
import { claudeSessionName, readPrivateFile, writePrivateFile } from './sessions.ts'
import { createOwned, ownerName, readOwner } from './processes.ts'
import { settleEnded } from './cleanups.ts'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export const testerAgent = 'checkmate:tester'
export const clerkAgent = 'checkmate:clerk'
export const doneSteps = ['study', 'test', 'record', 'follow', 'rules', 'merge', 'verify'] as const
const clerkNames = ['rules', 'merge', 'verify']

type FollowPlan = {
	answers: string[]
	questions: Array<{ question: string; answer: string }>
	after: number
	seconds: number
}
type Phase = { follow: FollowPlan | null; events: ExplorationEvent[]; name: string }
type Action = {
	action: 'start' | 'message'
	explorer: string | null
	name: string
	step: string
	to: string
	task: string
	answer?: string
	text: string
	extra?: Record<string, unknown>
}
export type DoneInput = {
	explorationId: string
	name: string
	step: string
	agent?: string
	failed?: string
	activity?: string
}

// The claim of the host session on the open work of its exploration. Each step runs under it. host is the
// digest of the ID of the host session that made the claim.
type SessionClaim = { workId: string; token: string; claim: number; host: string }

const isStep = (item: ExplorationEvent) => item.step !== 'bind' && item.step !== 'started'
const ownerOf = (item: ExplorationEvent) => item.explorer ?? (item.detail.name as string | undefined)

function agentOf(events: ExplorationEvent[], name: string) {
	return events.findLast((item) => ownerOf(item) === name && typeof item.detail.agent === 'string')?.detail.agent as
		string | undefined
}

function sessionLaunch(events: ExplorationEvent[], explorationId: string): Launch {
	const launch = startOf(events)
	requireCondition(
		launch?.path === 'session',
		`Exploration ${explorationId} does not run in a session. Its testers run as processes.`,
		`Run checkmate explore wait ${explorationId}.`
	)
	return launch
}

function requireNotStopped(events: ExplorationEvent[], explorationId: string, also = '') {
	const stop = stopOf(events)
	const reason = stop?.detail.reason ? `: ${stop.detail.reason}` : ''
	requireCondition(
		!stop,
		`Exploration ${explorationId} was stopped by ${stop?.detail.actor}${reason}.${also}`,
		'End its testers in this session. Give them no more work.'
	)
}

function phaseOf(events: ExplorationEvent[]): Phase | null {
	const index = events.findLastIndex((item) => item.step === 'follow')
	if (index !== -1 && !events.slice(index + 1).some((item) => item.step === 'followed'))
		return {
			follow: events[index].detail as FollowPlan,
			events: events.slice(index + 1),
			name: `follow-${events.filter((item) => item.step === 'follow').length}`,
		}
	if (events.some((item) => item.step === 'done')) return null
	return { follow: null, events, name: 'test' }
}

function followTesters(events: ExplorationEvent[], launch: Launch) {
	return explorerNames(launch.explorers).map((explorer) => {
		const own = events.filter((item) => item.explorer === explorer)
		const agent = agentOf(own, explorer)
		const skipped = !agent
			? `${explorer} has no agent.`
			: own.findLast((item) => item.step === 'end')?.detail.turn === 'study'
				? `The agent of ${explorer} ended in its study step.`
				: undefined
		return { explorer, skipped }
	})
}

function testerDue(own: ExplorationEvent[], first: 'study' | 'follow') {
	const last = own.filter(isStep).at(-1)
	if (!last) return first
	if (last.step === 'action') return 'running'
	if (last.step === 'turn') return 'test'
	if (['end', 'follow-turn'].includes(last.step) && last.status === 'completed') return 'record'
	if (last.step === 'repair') return 'repair'
	return 'settled'
}

function stageDue(own: ExplorationEvent[], round: string, needed: () => boolean) {
	const last = own.filter(isStep).at(-1)
	if (!last) return needed() ? round : 'settled'
	if (last.step === 'action') return 'running'
	if (last.step.endsWith('-round')) return last.detail.round as string
	return 'settled'
}

function testerAction(
	store: Store,
	explorationId: string,
	explorer: string,
	due: string,
	phase: Phase,
	mark: string
): Action {
	const folder = workFolder(explorationId, explorer)
	const launch = startOf(explorationEvents(store, explorationId))!
	const leased = leaseRules(store, explorationId, explorerNames(launch.explorers).indexOf(explorer))
	const own = phase.events.filter((item) => item.explorer === explorer)
	const agent = agentOf(explorationEvents(store, explorationId), explorer)!
	const answer = `${folder}/entries.json`
	const action = (
		step: string,
		file: string,
		text: string,
		extra?: Record<string, unknown>,
		answered = false
	): Action => ({
		action: step === 'study' ? 'start' : 'message',
		explorer,
		name: explorer,
		step,
		to: step === 'study' ? testerAgent : agent,
		task: `${folder}/${file}`,
		...(answered ? { answer } : {}),
		text: `${text}\n\n${ownerSentence(mark)}`,
		extra,
	})
	if (due === 'follow')
		return action(
			'follow',
			'task-follow.md',
			`${followBrief(phase.follow!.questions, folder, phase.follow!.seconds, leased)}\n\n${followEntriesText(answer)}`,
			{ round: 1, after: lastEntry(store) },
			true
		)
	if (due === 'record')
		return action(
			'record',
			'task-record.md',
			recordTask(store, explorationId, explorer, answer),
			{ round: 1, after: lastEntry(store) },
			true
		)
	if (due === 'repair') {
		const repair = own.findLast((item) => item.step === 'repair')!.detail.carried as Carried
		const first = own.findLast((item) => item.step === 'action' && item.detail.round === 1)!
		return action(
			'record',
			'task-repair.md',
			repairPrompt(repair.refusals, answer),
			{ round: 2, after: first.detail.after },
			true
		)
	}
	const opened = exploration(store, explorationId)
	const { session, dataPrefix } = launch.toolIdentities[explorer]
	const brief = explorerBrief(
		store.workspace,
		{ ...opened.charter, dataRules: [...(launch.dataRules ?? []), ...leased] },
		entryValues(store, explorationId),
		dataPrefix,
		folder,
		{
			study: launch.studySeconds,
			test: launch.testSeconds,
		},
		false
	)
	if (due === 'test') return action('test', 'task-test.md', brief.test)
	const tools = testerTools(
		store.workspace,
		opened.charter.tools.map((tool) => tool.name),
		false
	)
	const shell = shellInstructions(store.workspace, { session, workFolder: join(store.workspace, folder) }, tools)
	return action(
		'study',
		'task-study.md',
		`${brief.study}\n\nYour shell does not keep settings between commands. ${shell.join(' ')}`.trimEnd()
	)
}

// The owner mark of the current claim, in each task of an agent with a shell. It lets Checkmate end the
// processes that the agent starts when the work ends. A follow-up has a new claim, so a new mark.
function ownerSentence(mark: string) {
	return `Start each shell command with export ${ownerName}=${mark}; so that Checkmate can end the processes of this test. This mark replaces each mark of an earlier task.`
}

function rulesAction(store: Store, explorationId: string, round: string, phase: Phase): Action {
	const folder = `${workFolder(explorationId)}/rules`
	const answer = `${folder}/answer.json`
	const own = phase.events.filter((item) => ownerOf(item) === 'rules')
	const action = (file: string, text: string): Action => ({
		action: round === 'rules' ? 'start' : 'message',
		explorer: null,
		name: 'rules',
		step: 'rules',
		to: round === 'rules' ? clerkAgent : agentOf(own, 'rules')!,
		task: `${folder}/${file}`,
		answer,
		text,
		extra: { round },
	})
	if (round === 'repair') {
		const last = own.findLast((item) => item.step === 'rules-round')!
		return action('task-repair.md', rulesRepairPrompt(last.detail.refusals as string[], answer))
	}
	const opened = exploration(store, explorationId)
	return action('task.md', rulesPrompt(opened.charter.goal, ruleSources(store, opened.plan_id), answer))
}

function mergeAction(store: Store, explorationId: string, round: string, phase: Phase): Action {
	const folder = `${workFolder(explorationId)}/merge`
	const answer = `${folder}/answer.json`
	const own = phase.events.filter((item) => ownerOf(item) === 'merge')
	const last = own.findLast((item) => item.step === 'merge-round')
	const action = (file: string, text: string, extra?: Record<string, unknown>): Action => ({
		action: round === 'merge' ? 'start' : 'message',
		explorer: null,
		name: 'merge',
		step: 'merge',
		to: round === 'merge' ? clerkAgent : agentOf(own, 'merge')!,
		task: `${folder}/${file}`,
		answer,
		text,
		extra: { round, ...extra },
	})
	if (round === 'repair') return action('task-repair.md', repairPrompt(last!.detail.refusals as string[], answer))
	if (round === 'again')
		return action(
			'task-again.md',
			mergeAgainPrompt(last!.detail.unplaced as Parameters<typeof mergeAgainPrompt>[0], answer)
		)
	const input = mergeInput(store, explorationId, phase.follow?.after ?? 0)!
	return action(
		'task.md',
		mergerPrompt(input.build, input.defects, input.groups, input.questions, input.earlier, answer),
		{ reports: input.count }
	)
}

function verifyAction(store: Store, explorationId: string, round: string, phase: Phase, mark: string): Action {
	const folder = `${workFolder(explorationId)}/verify`
	const answer = `${folder}/answer.json`
	const own = phase.events.filter((item) => ownerOf(item) === 'verify')
	const action = (file: string, text: string, extra?: Record<string, unknown>): Action => ({
		action: round === 'verify' ? 'start' : 'message',
		explorer: null,
		name: 'verify',
		step: 'verify',
		to: round === 'verify' ? testerAgent : agentOf(own, 'verify')!,
		task: `${folder}/${file}`,
		answer,
		text: `${text}\n\n${ownerSentence(mark)}`,
		extra: { round, ...extra },
	})
	if (round === 'repair') return action('task-repair.md', verifierRepairPrompt(answer))
	const input = verifyInput(store, explorationId, phase.follow?.after ?? 0)!
	return action(
		'task.md',
		verifierBrief(input.items, input.entries, input.operations, input.dataRules, input.dataPrefix, answer),
		{
			ids: input.items.map((item) => item.id),
		}
	)
}

function promptOf(action: Action) {
	return action.name === 'merge' || action.name === 'rules'
		? `Read ${action.task} and write your answer to ${action.answer}.`
		: `Read ${action.task} and do what it says.`
}

function descriptionOf(explorationId: string, action: Action) {
	return `${explorationId} ${action.name} ${action.step}`
}

function lineOf(explorationId: string, action: Action) {
	const description = action.action === 'start' ? ` description="${descriptionOf(explorationId, action)}"` : ''
	return `${action.action} ${action.name} ${action.step} agent=${action.to}${description} prompt="${promptOf(action)}"`
}

function writeFile(store: Store, path: string, text: string) {
	const full = join(store.workspace, path)
	mkdirSync(dirname(full), { recursive: true })
	writeFileSync(full, text.endsWith('\n') ? text : `${text}\n`)
}

// The reply of explore next. A reply with no action writes nothing.
function nextReply(store: Store, explorationId: string, actions: Action[], word: 'wait' | 'finished'): Reply {
	const lines = actions.length
		? actions.map((action) => ({
				action: action.action,
				name: action.name,
				step: action.step,
				agent: action.to,
				...(action.action === 'start' ? { description: descriptionOf(explorationId, action) } : {}),
				prompt: promptOf(action),
				line: lineOf(explorationId, action),
			}))
		: [{ action: word, line: word }]
	const events = explorationEvents(store, explorationId)
	const ended = [...events].reverse().find((item) => ['done', 'followed'].includes(item.step))
	const failed = word === 'finished' && ended?.status !== 'completed'
	return {
		status: failed ? 'operational_error' : 'completed',
		subject: explorationId,
		reasons: failed ? [String(ended?.detail.reason ?? `Exploration ${explorationId} failed.`)] : [],
		...(failed && ended?.detail.hint
			? { hint: String(ended.detail.hint) }
			: actions.length
				? {
						hint: `When you have sent these actions, run checkmate explore started ${explorationId} ${actions.map((action) => action.name).join(' ')}.`,
					}
				: {}),
		data: { explorationId, actions: lines },
	}
}

function answerNext(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	actions: Action[],
	word: 'wait' | 'finished',
	held?: SessionClaim,
	seen = 0
) {
	if (!actions.length) return nextReply(store, explorationId, actions, word)
	return write(
		store,
		{ actor, command: 'explore next', subject: explorationId, input: { explorationId } },
		(operationId, at) => {
			if (held) requireLease(store, explorationId, held)
			requireStillDue(store, explorationId, actions, seen)
			createRecordFolder(store.workspace, workFolder(explorationId), 'exploration')
			for (const action of actions) {
				writeFile(store, action.task, action.text.trimEnd())
				if (action.answer) rmSync(join(store.workspace, action.answer), { force: true })
				addEvent(
					store,
					explorationId,
					{
						step: 'action',
						explorer: action.explorer,
						status: 'started',
						detail: {
							name: action.name,
							step: action.step,
							to: action.to,
							task: action.task,
							prompt: promptOf(action),
							...action.extra,
						},
					},
					operationId,
					at
				)
			}
			return {
				reply: nextReply(store, explorationId, actions, word),
				subjects: [`exploration:${explorationId}`],
			}
		}
	)
}

// The call computed its actions from the first seen events. Inside the write, no other call has given or
// ended a step of the same agents since, and the phase is the same. So two calls at once never give one
// task twice: the later call is refused and asks again.
function requireStillDue(store: Store, explorationId: string, actions: Action[], seen: number) {
	const names = new Set(actions.map((action) => action.name))
	const later = explorationEvents(store, explorationId).slice(seen)
	requireCondition(
		!later.some(
			(item) => names.has(ownerOf(item) ?? '') || ['follow', 'followed', 'done', 'stop'].includes(item.step)
		),
		`Another call changed the steps of exploration ${explorationId} first.`,
		`Run checkmate explore next ${explorationId} again.`
	)
}

// An agent touches the target only under the grant of its work. The check runs in the write that stores
// the actions.
function requireLease(store: Store, explorationId: string, held: SessionClaim) {
	const { body } = loadWork(store, held.workId, new Date())
	if (!workNeed(store, body)) return
	requireCondition(
		claimLease(store, held.workId, held.claim) === 'granted',
		`Work ${held.workId} holds no granted lease. Its agents cannot start.`,
		`Run checkmate explore next ${explorationId} again.`
	)
}

function addOutcome(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	item: Omit<ExplorationEvent, 'at'>,
	also: (operationId: string) => void = () => {}
) {
	return write(store, { actor, command: 'explore done', subject: explorationId, input: item }, (operationId, at) => {
		also(operationId)
		addEvent(store, explorationId, item, operationId, at)
		return {
			reply: completed(explorationId, {
				explorationId,
				name: ownerOf({ ...item, at }),
				event: item.step,
				state: item.status,
				...item.detail,
				next: [`checkmate explore next ${explorationId}`],
			}),
			subjects: [`exploration:${explorationId}`],
		}
	})
}

// The end of a phase is the end of its work: the completion check and the end event of the exploration are
// one transaction with the work event. The deterministic steps run before, under the claim. A finish that
// the check refuses keeps the claim and gives the reasons.
function finishPhase(
	store: Store,
	actor: string,
	explorationId: string,
	phase: Phase,
	launch: Launch,
	held: SessionClaim
): Reply | undefined {
	const recorded = phase.events.filter((item) => item.step === 'record' && item.status === 'completed').length
	if (!recorded) keepToolFolders(store, explorationId)
	const row = explorationRow(store, explorationId)
	if (!phase.follow) {
		if (!recorded) {
			const reasons = ['No explorer session was recorded.']
			failWork(store, actor, { token: held.token, cause: 'agent_unavailable', reasons }, { recorded })
			return undefined
		}
		const reply = {
			...(workEntryCount(store, explorationId, held.workId)
				? {}
				: { reason: 'The recorded sessions gave no entry.' }),
			...rulesReason(store, row.plan_id, phase),
		}
		const refused = refusedCheck(store, held, reply)
		if (refused) return refused
		removeWork(store, explorationId)
		const revision = exploredRevision(store, actor, row.plan_id, explorationId)
		const finished = finishWork(store, actor, {
			token: held.token,
			reply: { ...reply, ...(revision.reason ? { revisionReason: revision.reason } : {}) },
		})
		return finished.status === 'rejected' ? finished : undefined
	}
	const events = explorationEvents(store, explorationId)
	const reached = phase.events.filter((item) => item.step === 'follow-turn' && item.status === 'completed').length
	const skipped = [
		...followTesters(events, launch).flatMap((item) => (item.skipped ? [item.skipped] : [])),
		...phase.events
			.filter((item) => item.step === 'follow-turn' && item.status !== 'completed')
			.map((item) => `The agent of ${item.explorer} could not be reached: ${String(item.detail.reason)}`),
	]
	if (!recorded) {
		const reason = reached
			? 'No explorer session of the follow-up was recorded.'
			: 'No tester of the follow-up could be reached.'
		const hint = reached
			? undefined
			: `The testers ran in a session that ended. Run checkmate test ${row.plan_id} --build ${shellWord(row.build)} --session again. The answers reach the new testers through the known-state file.`
		failWork(
			store,
			actor,
			{ token: held.token, cause: 'agent_unavailable', reasons: [reason] },
			{ recorded, answers: phase.follow.answers, skipped, ...(hint ? { hint } : {}) }
		)
		return undefined
	}
	const reply = {
		skipped,
		...(workEntryCount(store, explorationId, held.workId)
			? {}
			: { reason: 'The recorded sessions of the follow-up gave no entry.' }),
	}
	const refused = refusedCheck(store, held, reply)
	if (refused) return refused
	removeWork(store, explorationId)
	exploredRevision(store, actor, row.plan_id, explorationId)
	const finished = finishWork(store, actor, { token: held.token, reply })
	return finished.status === 'rejected' ? finished : undefined
}

// The reason why the plan still has no rules at the finish. Without it, the completion check refuses each
// finish, and the session asks again for ever.
function rulesReason(store: Store, planId: string, phase: Phase) {
	if (!rulesNeeded(store, planId)) return {}
	const rules = phase.events.findLast((item) => item.step === 'rules' && item.explorer === null)
	const reason = !rules
		? 'This test had no rules stage.'
		: rules.status !== 'completed' && rules.detail.reason
			? String(rules.detail.reason)
			: 'The rules stage saved no rules.'
	return { rulesReason: reason }
}

// The completion check runs first and writes nothing. A refused check keeps the work folder and the claim.
function refusedCheck(store: Store, held: SessionClaim, reply: unknown): Reply | undefined {
	const { reasons } = checkWork(store, held.workId, reply)
	if (!reasons.length) return undefined
	return { status: 'rejected', subject: held.workId, reasons, data: {} }
}

function refusedFinish(explorationId: string, finished: Reply): Reply {
	return {
		status: 'rejected',
		subject: explorationId,
		reasons: finished.reasons,
		hint: `The session keeps its claim. Record what the reasons name, then run checkmate explore next ${explorationId} again. When you cannot, end the test: checkmate explore stop ${explorationId}.`,
		data: { explorationId, workId: finished.subject, actions: [] },
	}
}

function clearPause(store: Store, actor: string | undefined, explorationId: string, events: ExplorationEvent[]) {
	if (pauseOf(events))
		addOutcome(store, actor, explorationId, { step: 'resume', explorer: null, status: 'completed', detail: {} })
}

// Only the host session runs the steps of its test.
// Gives the ID of the host session.
function requireHostSession(store: Store, env: Env, command: string, explorationId: string) {
	authorizeBeforeEffects(store, { command, subject: explorationId })
	const host = env[claudeSessionName]
	requireCondition(
		host,
		'Only a Claude Code host session runs the steps of a session test.',
		`Run the step in the Claude Code session that started the test. Claude Code gives its commands ${claudeSessionName}.`
	)
	return host
}

function isLive(store: Store, token: string) {
	try {
		liveClaim(store, token)
		return true
	} catch (error) {
		if (error instanceof Refusal) return false
		throw error
	}
}

// The number of the live claim of kind session of this host that the token holds, else undefined.
function liveSession(store: Store, token: string, host: string) {
	try {
		const { claim } = liveClaim(store, token)
		return claim.kind === 'session' && claim.hostSha256 === host ? claim.attempt : undefined
	} catch (error) {
		if (error instanceof Refusal) return undefined
		throw error
	}
}

function ownedFile(workspace: string, workId: string, claim: number) {
	return join(workspace, '.checkmate', 'runtime', 'owned', `${workId}.${claim}`)
}

// The first step of the host session claims the work of the phase in one write. The claim stores the digest
// of the ID of the host session, and lasts one session period: each step renews it. The write also creates
// the record of the owner mark and the token file, so a claim never exists without them. Checkmate keeps the
// token in a private file of the session and never prints it.
function claimSession(store: Store, actor: string | undefined, workId: string, host: string) {
	const token = randomBytes(24).toString('base64url')
	const tokenFile = sessionTokenPath(store.workspace, workId)
	const made: string[] = []
	try {
		write(
			store,
			{ actor, command: 'work claim', subject: workId, input: { workId, kind: 'session' } },
			(operationId, at) => {
				const claimed = insertClaim(store, workId, token, operationId, at, (store, body) => ({
					consumer: `qa:${launchHarness(store, body) ?? 'claude'}`,
					kind: 'session',
					claimSeconds: sessionSecondsOf(store),
					host,
				}))
				const owned = ownedFile(store.workspace, workId, claimed.reply.data.claim as number)
				createOwned(owned, ownerName, randomBytes(16).toString('hex'))
				made.push(owned)
				writePrivateFile(tokenFile, token)
				made.push(tokenFile)
				return claimed
			}
		)
	} catch (error) {
		for (const file of made) rmSync(file, { force: true })
		throw error
	}
}

// After the claim of the session has ended: the processes with its mark end. When none is left, this call of
// the session is its confirmation that its agents ended: the fence of the claim ends. Then its token is
// forgotten, and the cleanup that its data owes runs. Gives the processes that are still alive.
function endSession(store: Store, held: Pick<SessionClaim, 'workId' | 'claim'>) {
	const ended = endClaimProcesses(store, held.workId, held.claim)
	const fenced = openFences(store, held.workId).some((fence) => fence.claim === held.claim)
	if (fenced && !isHeld([ended]))
		try {
			unfence(store, 'checkmate:work', held, 'acknowledged')
		} catch (error) {
			if (!(error instanceof Refusal)) throw error
		}
	rmSync(sessionTokenPath(store.workspace, held.workId), { force: true })
	settleEnded(store)
	return isHeld([ended]) ? lostText([ended]) : undefined
}

// The claim that this session holds on the open work of the exploration. A step without it is refused,
// with the state of the work and what to do. When the claim of this session has ended, its processes end
// first.
function heldClaim(store: Store, explorationId: string, host: string): SessionClaim {
	const workId = explorationWork(store, explorationId)
	requireCondition(
		workId,
		`Exploration ${explorationId} has no work.`,
		`Run checkmate explore show ${explorationId}.`
	)
	const end = 'End the agents of this test in this session, and report it to the person.'
	const pinned = loadWork(store, workId, new Date())
		.events.filter((item) => item.step === 'claimed' && item.detail.kind === 'session')
		.at(-1)
	// Another host session does not read or use the token of the claim.
	if (pinned && pinned.detail.hostSha256 !== digest(host))
		throw new Refusal(
			'prohibited',
			`Work ${workId} is claimed by another session. This session does not hold the claim.`,
			`${end} To end the test, run checkmate explore stop ${explorationId}.`
		)
	const token = pinned ? readPrivateFile(sessionTokenPath(store.workspace, workId)) : undefined
	let left: string | undefined
	if (token) {
		settleWork(store)
		const claim = liveSession(store, token, digest(host))
		if (claim !== undefined) return { workId, token, claim, host: digest(host) }
		const own = tokenClaim(store, token)
		if (own?.workId === workId) left = endSession(store, own)
	}
	const also = left ? ` Still alive: ${left}.` : ''
	const { state, events } = loadWork(store, workId, new Date())
	if (state.state === 'requested')
		throw new Refusal(
			'prohibited',
			`Work ${workId} of exploration ${explorationId} is not claimed yet.${also}`,
			`Run checkmate explore next ${explorationId}. It claims the work.`
		)
	if (state.state === 'claimed')
		throw new Refusal(
			'prohibited',
			`Work ${workId} is claimed by ${state.claim!.consumer}. This session does not hold the claim.${also}`,
			`${end} To end the test, run checkmate explore stop ${explorationId}.`
		)
	if (state.state === 'cancelled') {
		requireNotStopped(explorationEvents(store, explorationId), explorationId, also)
		const cancelled = events.findLast((item) => item.step === 'cancelled')!
		throw new Refusal(
			'prohibited',
			`Work ${workId} was cancelled by ${cancelled.who}: ${String(cancelled.detail.reason)}${also}`,
			end
		)
	}
	if (state.state === 'expired')
		throw new Refusal(
			'prohibited',
			`Work ${workId} expired: the claim of this session ended with no result.${also}`,
			end
		)
	throw new Refusal(
		'prohibited',
		`Work ${workId} of exploration ${explorationId} has ended: ${state.state}.${also}`,
		`Run checkmate explore show ${explorationId}.`
	)
}

// The owner mark of the claim. The claim write created its record, so Checkmate can end each process that
// an agent starts with the mark when the claim ends. The host session has no mark.
function ownerMark(workspace: string, held: SessionClaim) {
	const owner = readOwner(ownedFile(workspace, held.workId, held.claim))
	requireCondition(
		owner,
		`Claim ${held.claim} of work ${held.workId} has no record of its processes. Its agents cannot get a mark.`,
		'Stop the test with checkmate explore stop, then start it again.'
	)
	return owner
}

// Each write of a step is under the claim, so each operation has the work ID, and the claim is checked after
// the write lock. The step then reports its events to the work, which renews the claim. After a step that
// ended the claim, the processes of the claim end, and the cleanup that its data owes runs.
function underClaim(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	held: SessionClaim,
	step: () => Reply,
	check: () => void = () => {}
): Reply {
	const before = explorationEvents(store, explorationId).length
	const guard = store.work
	let reply: Reply
	let live: boolean
	store.work = (at) => {
		const { body, claim } = liveClaim(store, held.token, new Date(at))
		requireCondition(
			claim.kind === 'session' && claim.hostSha256 === held.host,
			`Work ${body.workId} is claimed by another session. This session does not hold the claim.`
		)
		check()
		return body.workId
	}
	try {
		reply = step()
		live = isLive(store, held.token)
		// Each step renews the claim for one session period. A paused phase waits for the oracle, so its
		// claim lasts the period of a person.
		const events = explorationEvents(store, explorationId)
		const { body } = loadWork(store, held.workId, new Date())
		const seconds = pauseOf(events) ? humanClaimSecondsOf(store, body.type) : undefined
		if (live) reportStep(store, actor, held, events.slice(before).flatMap(workItems), seconds)
	} finally {
		store.work = guard
	}
	if (live) return reply
	const left = endSession(store, held)
	if (!left) return reply
	return { ...reply, reasons: [...reply.reasons, `${left}.`], data: { ...reply.data, left } }
}

// Two steps of one session can report at once with the same seq. The later one reads the seq again.
function reportStep(
	store: Store,
	actor: string | undefined,
	held: SessionClaim,
	items: ReturnType<typeof workItems>,
	seconds?: number
) {
	for (let attempt = 0; attempt < 5; attempt++) {
		const seq = workDetail(store, held.workId).nextSeq
		if (reportWork(store, actor, { token: held.token, seq, items }, seconds).data.recorded !== false) return
	}
}

// The lease of the work, before the first action of the phase. The prepare command runs here, in this
// process, at the grant. While the work waits, the step gives no tester action. A refused lease fails the
// work and the phase.
function sessionLease(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	phase: Phase,
	held: SessionClaim
): Reply | undefined {
	const { body } = loadWork(store, held.workId, new Date())
	if (!workNeed(store, body)) return undefined
	const acted = phase.events.some((item) => item.step === 'action')
	if (acted && claimLease(store, held.workId, held.claim) === 'granted') return undefined
	// The recovery is bookkeeping of all work, so it writes with no work ID. The lease request then writes
	// under the claim. leaseResources stores the end of the prepare with no guard, by design.
	const guard = store.work
	store.work = undefined
	try {
		recover(store)
	} finally {
		store.work = guard
	}
	const leased = leaseResources(store, actor, { token: held.token })
	if (leased.status !== 'completed') {
		if (leased.data.state !== 'failed')
			failWork(store, actor, {
				token: held.token,
				cause: 'resource_unavailable',
				reasons: leased.reasons.slice(0, 10),
			})
		return nextReply(store, explorationId, [], 'finished')
	}
	if (leased.data.lease === 'granted') return undefined
	const seconds = leased.data.retryAfterSeconds as number
	return {
		status: 'completed',
		subject: explorationId,
		reasons: leased.data.waitsFor as string[],
		hint: `Start no agent. Run checkmate explore next ${explorationId} again after ${seconds} seconds.`,
		data: {
			explorationId,
			workId: held.workId,
			lease: leased.data.lease,
			actions: [{ action: 'wait', line: `wait ${seconds}`, retryAfterSeconds: seconds }],
		},
	}
}

export function pauseRun(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	reason: string,
	env: Env
): Reply {
	const host = requireHostSession(store, env, 'explore pause', explorationId)
	const events = explorationEvents(store, explorationId)
	sessionLaunch(events, explorationId)
	requireCondition(
		phaseOf(events),
		`Exploration ${explorationId} has ended. There is nothing to pause.`,
		`Run checkmate explore show ${explorationId}.`
	)
	requireWellFormed(reason.trim(), 'Give the reason of the pause with --reason, in one line.')
	const held = heldClaim(store, explorationId, host)
	requireNotStopped(events, explorationId)
	return underClaim(store, actor, explorationId, held, () =>
		addOutcome(store, actor, explorationId, {
			step: 'pause',
			explorer: null,
			status: 'started',
			detail: { reason: reason.trim(), waitsOn: 'oracle' },
		})
	)
}

export function stepsStarted(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	names: string[],
	env: Env
): Reply {
	const host = requireHostSession(store, env, 'explore started', explorationId)
	const events = explorationEvents(store, explorationId)
	sessionLaunch(events, explorationId)
	requireValidRecipes(
		store.workspace,
		exploration(store, explorationId).charter.tools.map(({ name }) => name)
	)
	const held = heldClaim(store, explorationId, host)
	requireNotStopped(events, explorationId)
	return underClaim(store, actor, explorationId, held, () => {
		clearPause(store, actor, explorationId, events)
		// The steps that wait to start are read inside the write, so a step starts once.
		const given = (name: string) => {
			const phase = phaseOf(explorationEvents(store, explorationId))
			const last = (phase?.events ?? []).filter((item) => ownerOf(item) === name && item.step !== 'bind').at(-1)
			return last?.step === 'action' ? last : undefined
		}
		return write(
			store,
			{ actor, command: 'explore started', subject: explorationId, input: { explorationId, names } },
			(operationId, at) => {
				const phase = phaseOf(explorationEvents(store, explorationId))
				const wrong = names.filter((name) => !given(name))
				requireCondition(
					!wrong.length,
					`No given step waits to start for ${wrong.join(', ')} in exploration ${explorationId}.`,
					runningSteps(phase?.events ?? []).length
						? `The steps that run: ${runningSteps(phase!.events).join(', ')}. Give only the names of the actions that you sent.`
						: `Run checkmate explore next ${explorationId}.`
				)
				for (const name of names) {
					const action = given(name)!
					addEvent(
						store,
						explorationId,
						{
							step: 'started',
							explorer: action.explorer,
							status: 'started',
							detail: { name, step: action.detail.step },
						},
						operationId,
						at
					)
				}
				return {
					reply: completed(explorationId, { explorationId, started: names }),
					subjects: [`exploration:${explorationId}`],
				}
			}
		)
	})
}

export function nextActions(store: Store, actor: string | undefined, explorationId: string, env: Env): Reply {
	const host = requireHostSession(store, env, 'explore next', explorationId)
	const events = explorationEvents(store, explorationId)
	const launch = sessionLaunch(events, explorationId)
	const phase = phaseOf(events)
	if (!phase) return nextReply(store, explorationId, [], 'finished')
	const workId = explorationWork(store, explorationId)
	if (workId && loadWork(store, workId, new Date()).state.state === 'requested')
		claimSession(store, actor, workId, host)
	const held = heldClaim(store, explorationId, host)
	requireNotStopped(events, explorationId)
	const mark = ownerMark(store.workspace, held)
	return underClaim(
		store,
		actor,
		explorationId,
		held,
		() =>
			sessionLease(store, actor, explorationId, phase, held) ??
			nextSteps(store, actor, explorationId, launch, held, mark)
	)
}

function nextSteps(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	launch: Launch,
	held: SessionClaim,
	mark: string
): Reply {
	clearPause(store, actor, explorationId, explorationEvents(store, explorationId))
	const events = explorationEvents(store, explorationId)
	const seen = events.length
	const phase = phaseOf(events)!
	if (!phase.follow) {
		const owned = phase.events.filter((item) => ownerOf(item) === 'rules' && item.explorer === null)
		const planId = explorationRow(store, explorationId).plan_id
		const rules = stageDue(owned, 'rules', () => launch.explorers > 0 && rulesNeeded(store, planId))
		if (rules === 'running') return answerNext(store, actor, explorationId, [], 'wait', held)
		if (rules !== 'settled')
			return answerNext(
				store,
				actor,
				explorationId,
				[rulesAction(store, explorationId, rules, phase)],
				'wait',
				held,
				seen
			)
	}
	const testers = phase.follow
		? followTesters(events, launch).flatMap((item) => (item.skipped ? [] : [item.explorer]))
		: explorerNames(launch.explorers)
	const steps = testers.map((explorer) => ({
		explorer,
		due: testerDue(
			phase.events.filter((item) => item.explorer === explorer),
			phase.follow ? 'follow' : 'study'
		),
	}))
	if (steps.some((item) => item.due !== 'settled'))
		return answerNext(
			store,
			actor,
			explorationId,
			steps
				.filter((item) => !['running', 'settled'].includes(item.due))
				.map((item) => testerAction(store, explorationId, item.explorer, item.due, phase, mark)),
			'wait',
			held,
			seen
		)
	const after = phase.follow?.after ?? 0
	if (phase.events.some((item) => item.step === 'record' && item.status === 'completed')) {
		const owned = (name: string) => phase.events.filter((item) => ownerOf(item) === name && item.explorer === null)
		const merge = stageDue(owned('merge'), 'merge', () => mergeInput(store, explorationId, after) !== null)
		if (merge === 'running') return answerNext(store, actor, explorationId, [], 'wait', held)
		if (merge !== 'settled')
			return answerNext(
				store,
				actor,
				explorationId,
				[mergeAction(store, explorationId, merge, phase)],
				'wait',
				held,
				seen
			)
		const verify = stageDue(
			owned('verify'),
			'verify',
			() => launch.verifier && verifyInput(store, explorationId, after) !== null
		)
		if (verify === 'running') return answerNext(store, actor, explorationId, [], 'wait', held)
		if (verify !== 'settled')
			return answerNext(
				store,
				actor,
				explorationId,
				[verifyAction(store, explorationId, verify, phase, mark)],
				'wait',
				held,
				seen
			)
	}
	const refused = finishPhase(store, actor!, explorationId, phase, launch, held)
	if (refused) return refusedFinish(explorationId, refused)
	return answerNext(store, actor, explorationId, [], 'finished')
}

function readText(store: Store, path: string) {
	try {
		return readFileSync(join(store.workspace, path), 'utf8')
	} catch {
		return undefined
	}
}

function rulesDone(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	own: ExplorationEvent[],
	base: Record<string, unknown>,
	failed: string | undefined
) {
	const round = own.at(-1)!.detail.round as string
	const plan = explorationRow(store, explorationId).plan_id
	const names = ruleSources(store, plan)
		.filter((source) => source.text !== null)
		.map((source) => source.name)
	const answer = `${workFolder(explorationId)}/rules/answer.json`
	const checked = failed ? { rules: [], refusals: [] } : checkedRules(replyArray(readText(store, answer)), names)
	if (!failed && round === 'rules' && checked.refusals.length)
		return addOutcome(store, actor, explorationId, {
			step: 'rules-round',
			explorer: null,
			status: 'started',
			detail: { name: 'rules', ...base, round: 'repair', refusals: checked.refusals, rules: checked.rules },
		})
	const earlier = own.findLast((item) => item.step === 'rules-round')?.detail.rules as Rule[] | undefined
	const rules = checked.rules.length ? checked.rules : (earlier ?? [])
	return addOutcome(
		store,
		actor,
		explorationId,
		{
			step: 'rules',
			explorer: null,
			status: rules.length ? 'completed' : 'operational_error',
			detail: {
				name: 'rules',
				...base,
				rules: rules.length,
				refused: checked.refusals.length,
				...(failed || checked.refusals.length ? { reason: failed ?? checked.refusals.join(' ') } : {}),
			},
		},
		(operationId) => {
			if (rules.length && rulesNeeded(store, plan)) saveRules(store, operationId, plan, rules, 'derived')
		}
	)
}

function mergeDone(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	own: ExplorationEvent[],
	base: Record<string, unknown>,
	failed: string | undefined,
	after: number
) {
	const round = own.at(-1)!.detail.round as string
	const answer = `${workFolder(explorationId)}/merge/answer.json`
	const refusals = failed ? [] : logMerge(store, explorationId, replyArray(readText(store, answer)))
	const outcome = (step: string, status: string, detail: Record<string, unknown>) =>
		addOutcome(store, actor, explorationId, {
			step,
			explorer: null,
			status,
			detail: { name: 'merge', ...base, ...detail },
		})
	if (!failed && round === 'merge' && refusals.length)
		return outcome('merge-round', 'started', { round: 'repair', refusals })
	const unplaced = failed || round === 'again' ? [] : unplacedReports(store, explorationId, after)
	if (unplaced.length)
		return outcome('merge-round', 'started', { round: 'again', unplaced, refused: refusals.length })
	const carried =
		round === 'again' ? (own.findLast((item) => item.step === 'merge-round')!.detail.refused as number) : 0
	const first = own.find((item) => item.step === 'action')!
	return outcome('merge', failed ? 'operational_error' : 'completed', {
		reports: first.detail.reports,
		refused: carried + refusals.length,
	})
}

function verifyDone(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	own: ExplorationEvent[],
	base: Record<string, unknown>,
	failed: string | undefined
) {
	const round = own.at(-1)!.detail.round as string
	const first = own.find((item) => item.step === 'action')!
	const ids = new Set(first.detail.ids as string[])
	const answer = `${workFolder(explorationId)}/verify/answer.json`
	const { observations, refusals } = verifiedEntries(replyArray(failed ? undefined : readText(store, answer)), ids)
	const outcome = (step: string, status: string, detail: Record<string, unknown>) =>
		addOutcome(store, actor, explorationId, {
			step,
			explorer: null,
			status,
			detail: { name: 'verify', ...base, ...detail },
		})
	if (!failed && !observations.length && round === 'verify')
		return outcome('verify-round', 'started', { round: 'repair' })
	if (observations.length) logEntries(store, verifierActor, { explorationId, entries: observations })
	return outcome(
		'verify',
		observations.length ? 'completed' : failed && round === 'verify' ? 'operational_error' : 'skipped',
		{
			items: ids.size,
			verified: observations.length,
			...(refusals.length ? { reason: failed ?? refusals.join(' ') } : {}),
		}
	)
}

function recordDone(
	store: Store,
	actor: string | undefined,
	explorationId: string,
	explorer: string,
	own: ExplorationEvent[],
	base: Record<string, unknown>,
	failed: string | undefined,
	phase: Phase
) {
	const last = own.at(-1)!
	const recorded = recordAnswer(store, {
		explorationId,
		explorer,
		answer: `${workFolder(explorationId, explorer)}/entries.json`,
		after: last.detail.after as number,
		round: last.detail.round as number,
		carried: own.findLast((item) => item.step === 'repair')?.detail.carried as Carried | undefined,
		failed,
	})
	if (recorded.repair)
		return addOutcome(store, actor, explorationId, {
			step: 'repair',
			explorer,
			status: 'started',
			detail: { ...base, carried: recorded.carried },
		})
	const reply = addOutcome(store, actor, explorationId, {
		step: 'record',
		explorer,
		status: recorded.status!,
		detail: { ...base, ...recorded.detail },
	})
	keepWorkFiles(store, actor!, explorationId, explorer, phase.name)
	return reply
}

function lastStep(events: ExplorationEvent[], name: string) {
	return events.findLast((item) => ownerOf(item) === name && item.step === 'action')?.detail.step as
		string | undefined
}

function checkBinding(events: ExplorationEvent[], explorationId: string, name: string, agent: string) {
	const owners = [...new Set(events.flatMap((item) => (ownerOf(item) ? [ownerOf(item)!] : [])))]
	const other = owners.find((owner) => owner !== name && agentOf(events, owner) === agent)
	requireCondition(
		!other,
		`Agent ${agent} is bound to ${other} in exploration ${explorationId}, not to ${name}.`,
		`Give the Agent receipt ID for the assigned task ${explorationId} ${name}.`
	)
}

function runningSteps(events: ExplorationEvent[]) {
	const owners = [...new Set(events.flatMap((item) => (ownerOf(item) ? [ownerOf(item)!] : [])))]
	return owners.flatMap((owner) => {
		const last = events.filter((item) => ownerOf(item) === owner && isStep(item)).at(-1)
		return last?.step === 'action' ? [`${owner} ${String(last.detail.step)}`] : []
	})
}

export function stepDone(store: Store, actor: string | undefined, input: DoneInput, env: Env): Reply {
	const host = requireHostSession(store, env, 'explore done', input.explorationId)
	const events = explorationEvents(store, input.explorationId)
	sessionLaunch(events, input.explorationId)
	const held = heldClaim(store, input.explorationId, host)
	requireNotStopped(events, input.explorationId)
	// recordStep arms one check. The next write runs it after the write lock, so two calls at once record one
	// step once: the later one is refused before it writes.
	let due: (() => void) | undefined
	const check = () => {
		const armed = due
		due = undefined
		armed?.()
	}
	return underClaim(
		store,
		actor,
		input.explorationId,
		held,
		() => recordStep(store, actor, input, events, (armed) => (due = armed)),
		check
	)
}

function requireRunning(store: Store, explorationId: string, name: string, step: string) {
	const phase = phaseOf(explorationEvents(store, explorationId))
	const last = (phase?.events ?? []).filter((item) => ownerOf(item) === name && isStep(item)).at(-1)
	requireCondition(
		last?.step === 'action' && last.detail.step === step,
		`The ${step} step of ${name} in exploration ${explorationId} was recorded by another call.`,
		`Run checkmate explore next ${explorationId}.`
	)
}

function recordStep(
	store: Store,
	actor: string | undefined,
	input: DoneInput,
	events: ExplorationEvent[],
	arm: (check: () => void) => void
): Reply {
	const { explorationId, name, step, failed } = input
	clearPause(store, actor, explorationId, events)
	const phase = phaseOf(events)
	const own = (phase?.events ?? []).filter((item) => ownerOf(item) === name && isStep(item))
	const last = own.at(-1)
	if (input.agent) checkBinding(events, explorationId, name, input.agent)
	const tester = !clerkNames.includes(name)
	if (tester && input.agent && last && last.step !== 'action' && lastStep(own, name) === step)
		return addOutcome(store, actor, explorationId, {
			step: 'bind',
			explorer: name,
			status: 'completed',
			detail: { agent: input.agent, step, ...(input.activity ? { activity: input.activity } : {}) },
		})
	const running = runningSteps(phase?.events ?? [])
	requireCondition(
		last?.step === 'action' && last.detail.step === step,
		`No ${step} step of ${name} runs in exploration ${explorationId}.`,
		running.length
			? `The steps that run: ${running.join(', ')}. Correct the name or the step, and run explore done again.`
			: `Run checkmate explore next ${explorationId}, and carry out its actions.`
	)
	const artifact = step === 'test' ? 'report.md' : step === 'follow' ? 'follow-up-report.md' : undefined
	requireCondition(
		!(failed && tester && artifact && existsSync(join(store.workspace, workFolder(explorationId, name), artifact))),
		`The tester saved ${artifact}. A completed test with a product defect is not an agent failure.`,
		'Record the completed step without failure. Checkmate records product defects from the tester report.'
	)
	const agent = input.agent ?? agentOf(tester ? events : own, name)
	requireWellFormed(agent || failed, 'Give --agent with the agent ID that the Agent tool returned.')
	const base = {
		...(agent ? { agent } : {}),
		activity: input.activity ?? (failed ? `${step} failed: ${failed}` : `${step} ended`),
		...(failed ? { reason: failed } : {}),
	}
	arm(() => requireRunning(store, explorationId, name, step))
	if (name === 'rules') return rulesDone(store, actor, explorationId, own, base, failed)
	if (name === 'merge') return mergeDone(store, actor, explorationId, own, base, failed, phase!.follow?.after ?? 0)
	if (name === 'verify') return verifyDone(store, actor, explorationId, own, base, failed)
	if (step === 'record') return recordDone(store, actor, explorationId, name, own, base, failed, phase!)
	if (step === 'follow' && !failed) {
		addOutcome(store, actor, explorationId, {
			step: 'follow-turn',
			explorer: name,
			status: 'completed',
			detail: base,
		})
		return recordDone(store, actor, explorationId, name, own, base, failed, phase!)
	}
	const status = failed ? 'operational_error' : 'completed'
	const item =
		step === 'study' && !failed
			? { step: 'turn', status: 'started', detail: { ...base, turn: 'test' } }
			: step === 'follow'
				? { step: 'follow-turn', status, detail: base }
				: { step: 'end', status, detail: { ...base, ...(failed ? { turn: step } : {}) } }
	const reply = addOutcome(store, actor, explorationId, { ...item, explorer: name })
	if (failed) keepWorkFiles(store, actor!, explorationId, name, phase!.name)
	return reply
}
