import type { Profile } from './types.ts'
import type { Store } from './store.ts'
import { spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join } from 'node:path'
import { requireCondition } from './contracts.ts'
import { execute, one } from './store.ts'
import { bornOf, markedProcesses, ownerEnv, runHeld } from './processes.ts'
import type { Ran } from './processes.ts'
import type { Env } from './sessions.ts'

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

export function requireDataFor(profile: Profile, operations: string[], subject: string, flags: string) {
	const changing = operations.filter(changesData)
	requireCondition(
		!changing.length || profile.reset,
		`${subject} can change data (${changing.join(', ')}), and target ${profile.targetId} has no data policy.`,
		`Ask the person for the reset command that restores the seed data, or for the data policy: checkmate setup ${flags} --reset "<command>", or --data environment|isolation --policy "<text>". Do not write a command, a policy, or a hook yourself.`
	)
}

export function dataKindText(reset: Reset | null | undefined) {
	if (!reset) return 'none recorded'
	if (reset.owner === 'checkmate') return 'reset command (Checkmate runs it before each run and exploration)'
	if (reset.owner === 'environment') return 'reset by the environment (Checkmate resets nothing)'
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

function hookSeconds(reset: Reset) {
	return reset.timeoutSeconds ?? defaultHookSeconds
}

type Hook = { ok: true; stdout: string } | { ok: false; reason: string }

function hookResult(command: string[], reset: Reset, phase: string, ran: Ran): Hook {
	if (ran.status === 0) return { ok: true, stdout: ran.stdout.slice(0, hookOutputBytes).trim() }
	const why = ran.timedOut
		? `timed out after ${hookSeconds(reset)} seconds`
		: !ran.started || ran.status === null
			? 'did not start'
			: `exited with code ${ran.status}`
	return { ok: false, reason: `The ${phase} command ${command.join(' ')} ${why}.` }
}

function runHook(workspace: string, command: string[], marker: string, reset: Reset, phase: string) {
	const result = spawnSync(command[0], command.slice(1), {
		cwd: workspace,
		encoding: 'utf8',
		timeout: hookSeconds(reset) * 1000,
		maxBuffer: 1024 * 1024,
		env: { ...process.env, ...ownerEnv(), CHECKMATE_MARKER: marker },
	})
	return hookResult(command, reset, phase, {
		started: result.status !== null,
		status: result.status,
		stdout: result.stdout ?? '',
		timedOut: Boolean(result.error?.message.includes('ETIMEDOUT')) || result.signal === 'SIGTERM',
	})
}

const prepareRecovery =
	'Checkmate started no test. Run the prepare command by hand, read its output, and fix it. Then start again.'

// Prepare runs before a run begins and before an exploration starts. Its output becomes facts for that run.
export function runPrepare(workspace: string, reset: Reset | null | undefined, marker: string) {
	if (!reset?.command) return ''
	const result = runHook(workspace, reset.command, marker, reset, 'prepare')
	requireCondition(result.ok, result.ok ? '' : result.reason, prepareRecovery)
	return result.stdout
}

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
	const result = hookResult(reset.command, reset, 'prepare', ran)
	requireCondition(result.ok, result.ok ? '' : result.reason, prepareRecovery)
}

// prepared is false when Checkmate did not run the prepare command: a consumer that is not built in
// prepares the data itself, when it starts the test.
export function dataRules(
	workspace: string,
	reset: Reset | null | undefined,
	marker: string,
	facts = '',
	prepared = true
) {
	if (!reset) return ['Data: no data policy is recorded for this target. Do not change data.']
	const lines: string[] = []
	if (reset.owner === 'checkmate' && (prepared || !reset.command))
		lines.push('Data: Checkmate resets the test data before the run. Do not reset it yourself.')
	if (reset.owner === 'checkmate' && !prepared && reset.command)
		lines.push(
			`Data: Checkmate did not reset the test data. Before you test, run this command in the workspace: CHECKMATE_MARKER=${marker} ${reset.command.join(' ')}`
		)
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

export type OwedCleanup = {
	id: string
	marker: string
	command: string[]
	workspace: string
	timeoutSeconds: number
	// The process that runs the cleanup command of this debt now. No other process runs it then.
	settling?: { token: string; pid: number; born: number | null }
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
function changeOwed(store: Store, change: (items: OwedCleanup[]) => OwedCleanup[]) {
	if (store.db.isTransaction) return saveOwed(store, change(owedCleanups(store)))
	store.db.exec('BEGIN IMMEDIATE')
	try {
		saveOwed(store, change(owedCleanups(store)))
		store.db.exec('COMMIT')
	} catch (error) {
		if (store.db.isTransaction) store.db.exec('ROLLBACK')
		throw error
	}
}

// A cleanup is owed from the start of a run or exploration until it has run. A dead process keeps the debt.
export function owe(store: Store, id: string, reset: Reset | null | undefined) {
	if (!reset?.cleanup) return
	const debt = {
		id,
		marker: markerFor(store, id),
		command: reset.cleanup,
		workspace: store.workspace,
		timeoutSeconds: hookSeconds(reset),
	}
	changeOwed(store, (items) => [...items.filter((item) => item.id !== id), debt])
}

const cleanupName = 'CHECKMATE_CLEANUP'

// Why the cleanup command of a debt can still run: its settler lives, or a process has its mark, or the
// processes cannot be listed. Undefined when it cannot run any more.
function stillRuns(settling: NonNullable<OwedCleanup['settling']>) {
	if (settling.born !== null && bornOf(settling.pid) === settling.born) return `process ${settling.pid} runs it`
	try {
		const left = markedProcesses(cleanupName, settling.token)
		return left.length ? `process ${left.join(', ')} of it is still alive` : undefined
	} catch (error) {
		return `the processes are not known: ${(error as Error).message}`
	}
}

// Takes the right to run the cleanup command of one debt. Only one process has it while the command can
// still run. Returns the token of the right, or the reason why another process has it.
function takeDebt(store: Store, debt: OwedCleanup) {
	const mine = { token: randomBytes(16).toString('hex'), pid: process.pid, born: bornOf(process.pid) ?? null }
	let held: string | undefined
	changeOwed(store, (items) =>
		items.map((item) => {
			if (item.id !== debt.id || item.marker !== debt.marker) return item
			held = item.settling && stillRuns(item.settling)
			return held ? item : { ...item, settling: mine }
		})
	)
	return held === undefined ? { token: mine.token } : { held }
}

// Runs the owed cleanups of the given runs or explorations. A failed cleanup stays owed and is reported.
// It never changes a test verdict. Each debt belongs to one run or exploration, and only that debt is
// changed: this is bookkeeping of the store, not a write of a work, so it needs no claim.
//
// One process owns the cleanup command of a debt while the command can still run. A command that does
// not stop at its time limit keeps its owner, and no second command starts: the debt is reported. Only
// the owner changes the debt. A process that stops after the command and before it removes the debt
// leaves the debt, so the command runs again later: a cleanup command must be safe to run two times.
export function settleCleanups(store: Store, ids: string[]) {
	const failures: string[] = []
	for (const item of owedCleanups(store).filter((entry) => ids.includes(entry.id))) {
		const taken = takeDebt(store, item)
		if (taken.held !== undefined) {
			failures.push(`${item.id}: cleanup ${item.command.join(' ')} still runs: ${taken.held}`)
			continue
		}
		const result = spawnSync(item.command[0], item.command.slice(1), {
			cwd: item.workspace,
			encoding: 'utf8',
			timeout: item.timeoutSeconds * 1000,
			env: { ...process.env, CHECKMATE_MARKER: item.marker, [cleanupName]: taken.token },
		})
		const mine = (entry: OwedCleanup) => entry.id === item.id && entry.settling?.token === taken.token
		if (result.status !== 0) {
			failures.push(`${item.id}: cleanup ${item.command.join(' ')} exited ${result.status}`)
			changeOwed(store, (items) =>
				items.map((entry) => {
					if (!mine(entry)) return entry
					const { settling: _released, ...debt } = entry
					return debt
				})
			)
		} else changeOwed(store, (items) => items.filter((entry) => !mine(entry)))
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
