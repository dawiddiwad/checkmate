import type { Profile } from './types.ts'
import type { Operation, Store } from './store.ts'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { requireCondition } from './contracts.ts'
import { closeStore, completed, execute, one, openStore, write } from './store.ts'
import { addStarted, bornOf, endOwned, hold, ownerEnv, runHeld, startOwned } from './processes.ts'
import type { Ran } from './processes.ts'
import type { Env } from './sessions.ts'
import { checkmateScript } from './sessions.ts'

export type Reset = NonNullable<Profile['reset']>

const readPrefixes = ['read_', 'list_', 'get_', 'view_']
const defaultHookSeconds = 120
const hookOutputBytes = 8192

export function changesData(operation: string) {
	return !readPrefixes.some((prefix) => operation.startsWith(prefix))
}

// The marker tags the records of one run or exploration. Hooks receive it as CHECKMATE_MARKER.
// A nonce kept with the workspace makes it unique across workspaces that share a target.
export function markerFor(store: Store, id: string) {
	const row = one<{ value: string }>(store, 'SELECT value FROM meta WHERE key = ?', 'markerNonce')
	const nonce = row?.value ?? ''
	if (row) return `qa-${nonce}-${id}`
	const created = Math.random().toString(36).slice(2, 8)
	execute(store, 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', 'markerNonce', created)
	return `qa-${created}-${id}`
}

export function runMarker(store: Store, runId: string, index = 0) {
	return markerFor(store, `run-${runId}-env-${index}`)
}

export function requireDataFor(profile: Profile, operations: string[], subject: string, flags: string) {
	const changing = operations.filter(changesData)
	requireCondition(
		!changing.length || profile.reset,
		`${subject} can change data (${changing.join(', ')}), and target ${profile.targetId} has no data policy.`,
		`Ask the person for the reset command that restores the seed data, or for the data policy: checkmate setup ${flags} --reset "<command>", or --data environment|isolation --policy "<text>", or --data factory when Factory resets the data. Do not write a command, a policy, or a hook yourself.`
	)
}

export function dataKindText(reset: Reset | null | undefined) {
	if (!reset) return 'none recorded'
	if (reset.owner === 'checkmate')
		return 'reset command (Checkmate runs it at the lease grant of each run and exploration)'
	if (reset.owner === 'environment') return 'reset by the environment (Checkmate resets nothing)'
	if (reset.owner === 'factory') return 'reset by Factory (one test at a time on each instance)'
	return 'isolation (the target cannot be reset; testers work by isolation)'
}

export function policyText(workspace: string, reset: Reset | null | undefined) {
	const policy = reset?.policy
	if (!policy) return null
	if ('text' in policy) return policy.text
	const path = isAbsolute(policy.path) ? policy.path : join(workspace, policy.path)
	requireCondition(
		existsSync(path),
		`The data policy file ${policy.path} does not exist.`,
		'Give the file that holds the policy, or record the policy text with --policy.'
	)
	return readFileSync(path, 'utf8').trim()
}

export function hookSeconds(reset: Reset) {
	return reset.timeoutSeconds ?? defaultHookSeconds
}

export type HookResult = { ok: true; stdout: string } | { ok: false; reason: string }

// A command that reached its time limit failed, also when it then exited with 0.
function hookResult(command: string[], seconds: number, phase: string, ran: Ran): HookResult {
	if (ran.status === 0 && !ran.timedOut) return { ok: true, stdout: ran.stdout.slice(0, hookOutputBytes).trim() }
	const why = ran.timedOut
		? `timed out after ${seconds} seconds`
		: !ran.started || ran.status === null
			? 'did not start'
			: `exited with code ${ran.status}`
	return { ok: false, reason: `The ${phase} command ${command.join(' ')} ${why}.` }
}

export function runHook(
	phase: Phase,
	workspace: string,
	command: string[],
	marker: string,
	signal: AbortSignal,
	seconds: number,
	token: string,
	key: string,
	env: Env = { ...process.env, ...ownerEnv() }
): Promise<HookResult> {
	return new Promise((resolve) => {
		const child = spawn(command[0], command.slice(1), {
			cwd: workspace,
			stdio: ['ignore', 'pipe', 'ignore'],
			env: { ...env, CHECKMATE_MARKER: marker, [hookName]: token },
		})
		hold(child)
		if (child.pid !== undefined) addStarted(hookFile(workspace, key, phase), child.pid)
		let stdout = ''
		let started = true
		let stopped = false
		let timedOut = false
		const stop = () => {
			stopped = true
			const left = endHook(workspace, key, phase)
			child.stdout.destroy()
			if (left) {
				child.unref()
				finish(null)
			}
		}
		const timer = setTimeout(() => {
			timedOut = true
			stop()
		}, seconds * 1000)
		signal.addEventListener('abort', stop, { once: true })
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', (text: string) => {
			if (stdout.length < hookOutputBytes) stdout += text
		})
		child.once('error', () => (started = false))
		function finish(status: number | null) {
			clearTimeout(timer)
			signal.removeEventListener('abort', stop)
			resolve(hookResult(command, seconds, phase, { started, status: stopped ? null : status, stdout, timedOut }))
		}
		child.once('close', finish)
		if (signal.aborted) stop()
	})
}

type HookRequest = {
	workspace: string
	token: string
	leaseId: string
}

type HookJob = HookRequest &
	({ phase: 'cleanup' } | { phase: 'prepare'; command: string[]; marker: string; seconds: number })

export const hookChildArgs = ['lease', 'hook', '--child']

export function runHookInChild(job: HookJob): HookResult {
	const ran = spawnSync(process.execPath, [checkmateScript(), ...hookChildArgs], {
		cwd: job.workspace,
		input: JSON.stringify(job),
		encoding: 'utf8',
		stdio: ['pipe', 'pipe', 'inherit'],
	})
	try {
		return JSON.parse(ran.stdout) as HookResult
	} catch {
		return { ok: false, reason: `The ${job.phase} helper did not return a result.` }
	}
}

export async function hookChild(input: string) {
	const job = JSON.parse(input) as HookJob
	if (job.phase === 'cleanup') {
		process.stdout.write(JSON.stringify(await cleanupChild(job)))
		return
	}
	const { phase, workspace, command, marker, seconds, token, leaseId } = job
	const result = await runHook(
		phase,
		workspace,
		command,
		marker,
		new AbortController().signal,
		seconds,
		token,
		leaseId
	)
	process.stdout.write(JSON.stringify(result))
}

const prepareRecovery =
	'Checkmate started no test. Run the prepare command by hand, read its output, and fix it. Then start again.'

// The prepare of a runner, before each test of its claim. The command is a held child with the
// environment of the claim, and the runner is not blocked while it runs.
export async function runPrepareHeld(workspace: string, reset: Reset, marker: string, env: Env) {
	if (!reset.command) return
	const [program, ...args] = reset.command
	const ran = await runHeld(program, args, {
		cwd: workspace,
		env: { ...env, CHECKMATE_MARKER: marker },
		milliseconds: hookSeconds(reset) * 1000,
	})
	const result = hookResult(reset.command, hookSeconds(reset), 'prepare', ran)
	requireCondition(result.ok, result.ok ? '' : result.reason, prepareRecovery)
}

export function dataRules(workspace: string, reset: Reset | null | undefined, marker: string, facts = '') {
	if (!reset) return ['Data: no data policy is recorded for this target. Do not change data.']
	const lines: string[] = []
	if (reset.owner === 'checkmate')
		lines.push('Data: Checkmate resets the test data before the run. Do not reset it yourself.')
	if (reset.owner === 'factory')
		lines.push('Data: Factory resets the test data before the run. Do not reset it yourself.')
	if (reset.owner === 'environment')
		lines.push('Data: the environment gives this run fresh data. Checkmate does not reset it.')
	if (reset.owner === 'isolation')
		lines.push(
			`Data: this target cannot be reset. Create your own records with the marker ${marker} in their names, use only the test users and records that the data policy names, and never modify or delete a record that you did not create.`
		)
	const policy = policyText(workspace, reset)
	if (policy) lines.push(`Data policy: ${policy}`)
	if (facts) lines.push(`Facts for this run (from the prepare command, not secrets): ${facts}`)
	return lines
}

const owedKey = 'cleanupOwed'

// A hook is one run of a prepare command or of a cleanup command. It owns its processes as a claim does:
// each process has the mark of the hook (CHECKMATE_HOOK), and the hook has a record while a process of it can live.
// A write stores the owner of the hook. Then the owner makes the record, before it starts the command.
// Only endHook removes the record, when each process with the mark is proven gone. So a hook can still
// touch the data while its stored owner lives or its record exists.
export type HookOwner = { token: string; pid: number; born: number | null }
type Phase = 'prepare' | 'cleanup'
const hookName = 'CHECKMATE_HOOK'

export function hookOwner(): HookOwner {
	return { token: randomBytes(16).toString('hex'), pid: process.pid, born: bornOf(process.pid) ?? null }
}

function hookFile(workspace: string, key: string, phase: Phase) {
	return join(workspace, '.checkmate', 'runtime', 'hooks', `${key}.${phase}`)
}

export function hookOpen(workspace: string, key: string, phase: Phase) {
	return existsSync(hookFile(workspace, key, phase))
}

export function startHook(workspace: string, key: string, phase: Phase, token: string) {
	startOwned(hookFile(workspace, key, phase), hookName, token)
}

// True when another live process is the owner. This process knows that it runs no command of the hook
// when it asks, so it does not count itself.
export function ownerLives(owner: HookOwner) {
	const self = owner.pid === process.pid
	return !self && owner.born !== null && bornOf(owner.pid) === owner.born
}

// Ends the processes of a hook and removes its record. The caller has proven that the hook has ended:
// its command returned in this process, its owner is gone, or its lease has ended. Returns why the
// record stays, or undefined when it is gone.
export function endHook(workspace: string, key: string, phase: Phase) {
	const grace = process.env.CHECKMATE_TEST_HOOK_GRACE_MS
	const ended = endOwned(hookFile(workspace, key, phase), grace === undefined ? undefined : Number(grace))
	if (ended.left.length) return `process ${ended.left.join(', ')} of it is still alive`
	return ended.unknown
}

export function openHooks(workspace: string, phase: Phase) {
	const folder = join(workspace, '.checkmate', 'runtime', 'hooks')
	if (!existsSync(folder)) return []
	return readdirSync(folder).flatMap((name) => (name.endsWith(`.${phase}`) ? [name.slice(0, -phase.length - 1)] : []))
}

export type OwedCleanup = {
	id: string
	// The slot lease of the grant that owes this cleanup. It names the debt. A later grant with the same
	// marker makes its own debt: it never changes this one.
	leaseId: string
	marker: string
	command: string[]
	timeoutSeconds: number
	// The process that runs the cleanup command of this debt now. No other process runs it then.
	settling?: HookOwner
}

export function owedCleanups(store: Store): OwedCleanup[] {
	const row = one<{ value: string }>(store, 'SELECT value FROM meta WHERE key = ?', owedKey)
	return row ? (JSON.parse(row.value) as OwedCleanup[]) : []
}

function saveOwed(store: Store, items: OwedCleanup[]) {
	execute(store, 'INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', owedKey, JSON.stringify(items))
}

// Reads the debts and writes them back in one transaction, so a debt that another process added in the
// meantime is never lost.
function withDebtLock<T>(store: Store, change: () => T): T {
	if (store.db.isTransaction) return change()
	store.db.exec('BEGIN IMMEDIATE')
	try {
		const result = change()
		store.db.exec('COMMIT')
		return result
	} catch (error) {
		if (store.db.isTransaction) store.db.exec('ROLLBACK')
		throw error
	}
}

function changeOwed(store: Store, change: (items: OwedCleanup[]) => OwedCleanup[]) {
	withDebtLock(store, () => saveOwed(store, change(owedCleanups(store))))
}

async function cleanupChild({ workspace, leaseId, token }: HookRequest): Promise<HookResult> {
	const store = openStore(workspace, true)
	try {
		const owner = hookOwner()
		const debt = withDebtLock(store, () => {
			const items = owedCleanups(store)
			const item = items.find((entry) => entry.leaseId === leaseId && entry.settling?.token === token)
			if (!item) return
			startHook(workspace, leaseId, 'cleanup', owner.token)
			saveOwed(
				store,
				items.map((entry) => (entry === item ? { ...entry, settling: owner } : entry))
			)
			return item
		})
		if (!debt) return { ok: true, stdout: '' }
		const result = await runHook(
			'cleanup',
			workspace,
			debt.command,
			debt.marker,
			new AbortController().signal,
			debt.timeoutSeconds,
			owner.token,
			leaseId
		)
		const left = endHook(workspace, leaseId, 'cleanup')
		if (left) return { ok: false, reason: `The cleanup command ${debt.command.join(' ')} still runs: ${left}` }
		changeOwed(store, (items) =>
			items.flatMap((entry) => {
				if (entry.leaseId !== leaseId || entry.settling?.token !== owner.token) return [entry]
				if (result.ok) return []
				const { settling: _released, ...rest } = entry
				return [rest]
			})
		)
		return result
	} finally {
		closeStore(store)
	}
}

// A cleanup is owed from the grant of a lease until it has run. A dead process keeps the debt. leaseId is
// the slot lease of the grant.
export function owe(
	store: Store,
	id: string,
	reset: Reset | null | undefined,
	leaseId: string,
	marker = markerFor(store, id)
) {
	if (!reset?.cleanup) return
	const debt: OwedCleanup = {
		id,
		leaseId,
		marker,
		command: reset.cleanup,
		timeoutSeconds: hookSeconds(reset),
	}
	changeOwed(store, (items) => [...items.filter((item) => item.leaseId !== debt.leaseId), debt])
}

// Why the data of the grant of a lease is in use, so its cleanup must not start. The leases know that,
// and the module of the leases loads this one, so it gives its check here when it loads.
type DataGate = (store: Store, leaseId: string) => string | undefined
let leaseInUse: DataGate | undefined

export function gateCleanups(gate: DataGate) {
	leaseInUse = gate
}

function settlerText(debt: OwedCleanup) {
	return debt.settling && ownerLives(debt.settling) ? `still runs: process ${debt.settling.pid} runs it` : undefined
}

function inUseText(store: Store, debt: OwedCleanup) {
	const used = leaseInUse!(store, debt.leaseId)
	return used ? `did not start: ${used}` : undefined
}

const leftText = 'still runs: its processes are not proven gone. Run checkmate work recover.'

// Takes the right to run the cleanup command of one debt, in one write: the debt is still owed, no live
// process is its owner, and its data is not in use. Then this process is the owner. stale is true when an
// earlier owner left the record of its hook: the caller ends those processes before it starts the
// command. Returns the debt as it is stored, the reason why it is not taken, or nothing when the debt is
// gone.
function takeDebt(store: Store, key: string, operation?: Operation) {
	const mine = hookOwner()
	let taken: { token: string; stale: boolean } | { held: string } | undefined
	const take = () =>
		changeOwed(store, (items) =>
			items.map((item) => {
				if (item.leaseId !== key) return item
				const held = settlerText(item) ?? inUseText(store, item)
				if (held) {
					taken = { held }
					return item
				}
				taken = { token: mine.token, stale: hookOpen(store.workspace, key, 'cleanup') }
				return { ...item, settling: mine }
			})
		)
	if (operation)
		write(store, operation, () => {
			take()
			return {
				reply: completed(operation.subject, { claimed: Boolean(taken && 'token' in taken) }),
				subjects: [],
			}
		})
	else take()
	return taken
}

// Removes each debt of a run or exploration without its command, for a cleanup command that can never
// pass. The same refusals apply as for the command.
export function forgetCleanup(store: Store, id: string) {
	let held: string | undefined
	changeOwed(store, (items) => {
		held = items
			.filter((item) => item.id === id)
			.map(
				(item) =>
					settlerText(item) ??
					(hookOpen(store.workspace, item.leaseId, 'cleanup') ? leftText : inUseText(store, item))
			)
			.find(Boolean)
		return held ? items : items.filter((item) => item.id !== id)
	})
	return held
}

// Runs the owed cleanups of the given runs or explorations. A failed cleanup stays owed and is reported.
// It never changes a test verdict. Automatic recovery needs no claim. A manual retry checks its token
// when it takes the debt and records the operation.
//
// One process owns the cleanup command of a debt. takeDebt gives the right in one write, and only for a
// debt that is still owed: a caller whose debt another process settled runs nothing. When the command
// has returned, endHook ends each process that it left, and the debt goes only when they are gone. Only
// the owner changes the debt. A process that stops after the command and before it removes the debt
// leaves the debt and the record of the hook. The next owner first ends the processes of that hook, and
// then the command runs again: a cleanup command must be safe to run two times.
export function settleCleanups(store: Store, ids: string[], operation?: Operation) {
	const failures: string[] = []
	for (const listed of owedCleanups(store).filter((entry) => ids.includes(entry.id))) {
		const key = listed.leaseId
		const fail = (text: string) => failures.push(`${listed.id}: cleanup ${listed.command.join(' ')} ${text}`)
		const taken = takeDebt(store, key, operation)
		if (!taken) continue
		if ('held' in taken) {
			fail(taken.held)
			continue
		}
		if (taken.stale && endHook(store.workspace, key, 'cleanup')) {
			fail(leftText)
			continue
		}
		const result = runHookInChild({
			phase: 'cleanup',
			workspace: store.workspace,
			token: taken.token,
			leaseId: key,
		})
		if (!result.ok) failures.push(`${listed.id}: ${result.reason}`)
	}
	return failures
}

export function resetCommand(text: string) {
	const words = text.trim().split(/\s+/).filter(Boolean)
	requireCondition(words.length, 'The command is empty. Give the command that the person or the project gives.')
	return words
}

// What a status, run, plan, or report shows about the data kind of a target.
export function dataSummary(workspace: string, reset: Reset | null | undefined) {
	if (!reset) return { kind: dataKindText(null), owner: null, policy: null, prepare: null, cleanup: null }
	let policy: string | null
	try {
		policy = policyText(workspace, reset)
	} catch (error) {
		policy = `unavailable: ${error instanceof Error ? error.message : String(error)}`
	}
	return {
		kind: dataKindText(reset),
		owner: reset.owner,
		policy,
		prepare: reset.command,
		cleanup: reset.cleanup ?? null,
	}
}
