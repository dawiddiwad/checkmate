// How Checkmate ends processes.
//
// A process ID is no identity: the operating system gives a free ID to the next process. So Checkmate
// sends a signal in two cases only:
//
// 1. To a child that this process started and that has not exited. The system keeps the ID of a child
//    until its parent has seen the exit.
// 2. To a process that has the owner mark of a claim in its environment. The mark is a random value.
//    The runner of the claim gives it to each process that it starts, and each descendant inherits it.
//    So the mark says: a process of this claim started me. Checkmate reads the mark of a process again
//    immediately before it sends the signal.
//
// Checkmate never signals a process group. A process that it cannot prove is left alive and reported.
import { spawn, spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, linkSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

// The children that this process started and that have not closed.
const held = new Set<ChildProcess>()

export function hold(child: ChildProcess) {
	held.add(child)
	child.once('close', () => held.delete(child))
	child.once('error', () => held.delete(child))
}

// Signals a child that this process started. A child that has exited gets no signal.
export function signalHeld(child: ChildProcess, signal: NodeJS.Signals) {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
	child.kill(signal)
}

export type Ran = { started: boolean; status: number | null; stdout: string; timedOut: boolean }

// Runs a command to its end and does not block this process, so a runner keeps its claim and sees the end
// of its claim while the command runs. The child is held. Past the time limit, this process ends it.
export function runHeld(
	program: string,
	args: string[],
	options: { cwd: string; env: NodeJS.ProcessEnv; input?: string; milliseconds: number; outputBytes?: number }
): Promise<Ran> {
	return new Promise((resolve) => {
		const child = spawn(program, args, { cwd: options.cwd, env: options.env, stdio: ['pipe', 'pipe', 'ignore'] })
		hold(child)
		const limit = options.outputBytes ?? 1024 * 1024
		let stdout = ''
		let started = true
		let timedOut = false
		const timer = setTimeout(() => {
			timedOut = true
			signalHeld(child, 'SIGKILL')
		}, options.milliseconds)
		child.stdout.setEncoding('utf8')
		child.stdout.on('data', (part: string) => {
			if (stdout.length < limit) stdout += part
		})
		child.stdin.on('error', () => {})
		child.stdin.end(options.input ?? '')
		child.once('error', () => (started = false))
		child.once('close', (status) => {
			clearTimeout(timer)
			resolve({ started, status, stdout, timedOut })
		})
	})
}

// Ends each child that this process holds: SIGTERM, then SIGKILL after the grace time. With pid, it
// ends only the held child with that process ID.
export function endHeld(pid?: number, graceMilliseconds = 5000) {
	const children = [...held].filter((child) => pid === undefined || child.pid === pid)
	for (const child of children) signalHeld(child, 'SIGTERM')
	if (children.length)
		setTimeout(() => {
			for (const child of children) signalHeld(child, 'SIGKILL')
		}, graceMilliseconds).unref()
}

export const ownerName = 'CHECKMATE_OWNER'

type Row = { pid: number; ppid: number; born: number; ended: boolean; command: string; marked: boolean }
// A process that the runner of the claim saw: one with the mark, or a descendant of one.
export type Seen = { pid: number; born: number; command: string }
// name is the mark of the owner in the environment of its processes, when it is not the mark of a claim.
type Owned = { owner: string; seen: Seen[]; name?: string }

// Thrown when the processes cannot be listed. Then nothing is known, so nothing is signalled or forgotten.
export class ProcessesUnknown extends Error {}

// program is ps from PATH for the teardown and the recovery. The check of a person gives the ps of a fixed
// system place, because the caller of a command controls PATH.
function ps(args: string[], program = 'ps') {
	const result = spawnSync(program, args, {
		encoding: 'utf8',
		env: { ...process.env, LC_ALL: 'C' },
		maxBuffer: 256 * 1024 * 1024,
		timeout: 10000,
	})
	// ps exits 1 when it finds no process for -p. That is an answer, not a failure.
	const none = args.includes('-p') && result.status === 1 && !result.error
	if (!none && (result.error || result.status !== 0 || !result.stdout))
		throw new ProcessesUnknown(`ps ${args[0]} failed: ${result.error?.message ?? `status ${result.status}`}`)
	return { lines: (result.stdout ?? '').split('\n'), pid: result.pid }
}

// The environment of each listed process that shows one, as text. Linux gives it in /proc. On macOS, ps
// prints it after the arguments, so the arguments are cut off: a mark in an argument is no proof. macOS
// hides the environment of its own system programs, such as /bin/sh.
function environments(rows: Array<{ pid: number; command: string }>, which: string[], program?: string) {
	const found = new Map<number, string>()
	if (existsSync('/proc/self/environ')) {
		for (const { pid } of rows) {
			try {
				found.set(pid, `\0${readFileSync(`/proc/${pid}/environ`, 'utf8')}`)
			} catch {}
		}
		return found
	}
	const commands = new Map(rows.map((row) => [row.pid, row.command]))
	for (const line of ps([...which, '-Eww', '-o', 'pid=,command='], program).lines) {
		const match = /^\s*(\d+)\s(.*)$/.exec(line)
		const command = match ? commands.get(Number(match[1])) : undefined
		if (match && command !== undefined && match[2].startsWith(command))
			found.set(Number(match[1]), match[2].slice(command.length).replaceAll(' ', '\0'))
	}
	return found
}

// The processes that run now, and whether the environment of each has name=value. With pid, only that
// process. A process that has ended and only waits for its parent has ended: true.
function table(name: string, value: string, pid?: number): Row[] {
	const which = pid === undefined ? ['-ax'] : ['-p', String(pid)]
	const listed = ps([...which, '-ww', '-o', 'pid=,ppid=,stat=,lstart=,command='])
	const rows: Row[] = []
	for (const line of listed.lines) {
		const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line)
		if (!found || Number(found[1]) === listed.pid) continue
		const born = Date.parse(found[4])
		if (!Number.isFinite(born)) throw new ProcessesUnknown(`ps gave no start time for process ${found[1]}`)
		rows.push({
			pid: Number(found[1]),
			ppid: Number(found[2]),
			born,
			ended: found[3].startsWith('Z'),
			command: found[5],
			marked: false,
		})
	}
	// A list of all processes that does not have this process is not complete.
	if (pid === undefined && !rows.some((row) => row.pid === process.pid))
		throw new ProcessesUnknown('ps did not list this process')
	const environment = environments(
		rows.filter((row) => !row.ended),
		which
	)
	const mark = `\0${name}=${value}\0`
	for (const row of rows) row.marked = !row.ended && `${environment.get(row.pid) ?? ''}\0`.includes(mark)
	return rows
}

// The live processes whose environment has name=value. This process is left out.
export function markedProcesses(name: string, value: string) {
	return table(name, value)
		.filter((row) => row.marked && row.pid !== process.pid)
		.map((row) => row.pid)
}

// The start time of a process, for the record of the test. It proves nothing.
export function bornOf(pid: number): number | undefined {
	try {
		return table(ownerName, '', pid).find((row) => row.pid === pid)?.born
	} catch {
		return undefined
	}
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
}

// Signals each live process whose environment has name=value. The mark of a process is read again
// immediately before its signal. Returns the processes that got the signal.
export function signalMarked(name: string, value: string, signal: NodeJS.Signals) {
	const sent: number[] = []
	for (const pid of markedProcesses(name, value)) {
		if (!table(name, value, pid).some((row) => row.marked)) continue
		try {
			process.kill(pid, signal)
			sent.push(pid)
		} catch {}
	}
	if (sent.length) process.stderr.write(`checkmate: sent ${signal} to ${sent.join(' ')}\n`)
	return sent
}

type Parent = { pid: number; ppid: number; command: string }

// The process and its ancestors, to the root. Undefined when the chain does not reach the root.
function parentChain(pid: number, program: string) {
	const rows = new Map<number, Parent>()
	for (const line of ps(['-ax', '-ww', '-o', 'pid=,ppid=,command='], program).lines) {
		const found = /^\s*(\d+)\s+(\d+)\s(.*)$/.exec(line)
		if (found) rows.set(Number(found[1]), { pid: Number(found[1]), ppid: Number(found[2]), command: found[3] })
	}
	const chain: Parent[] = []
	for (let row = rows.get(pid); row && !chain.includes(row); row = rows.get(row.ppid)) chain.push(row)
	const root = chain.at(-1)
	return root && (root.ppid === 0 || root.pid === 1) ? chain : undefined
}

function recordedPids(workspace: string) {
	const folder = join(workspace, '.checkmate', 'tmp', 'owned')
	if (!existsSync(folder)) return new Set<number>()
	return new Set(
		readdirSync(folder).flatMap((name) => readOwned(join(folder, name))?.seen.map((seen) => seen.pid) ?? [])
	)
}

// The first of these places that has the program, or undefined. The check of a person runs only such a
// program, never one from PATH.
export function systemProgram(places: string[]) {
	return places.find((place) => existsSync(place))
}

// The variables that only a process of a claim has: the owner mark, the claim token, and the role of a tool.
const agentVariables = [ownerName, 'CHECKMATE_WORK', 'CHECKMATE_TOOL_ROLE']

// Why Checkmate has not established that these processes are not agents of a claim. Undefined when it has:
// each process and each of its ancestors to the root was read, and none has a variable of a claim in its
// environment or is in the record of a claim. Every doubt is a reason: a process that is not listed, a chain
// that does not reach the root, or a list that cannot be read. macOS hides the environment of its own
// system programs, such as /bin/sh. Such a process is passed, and its ancestors are still read.
export function whyNotPerson(workspace: string, pids: number[]): string | undefined {
	if (!pids.length) return 'Checkmate found no process that sent it.'
	const program = systemProgram(['/bin/ps', '/usr/bin/ps'])
	if (!program) return 'Checkmate found no ps in /bin or /usr/bin.'
	try {
		const chains = pids.map((pid) => ({ pid, chain: parentChain(pid, program) }))
		const broken = chains.find((item) => !item.chain)
		if (broken) return `Checkmate could not read the parent processes of process ${broken.pid} to the root.`
		const rows = chains.flatMap((item) => item.chain!)
		const marks = environments(rows, ['-p', rows.map((row) => row.pid).join(',')], program)
		const recorded = recordedPids(workspace)
		for (const row of rows) {
			const variable = agentVariables.find((name) => marks.get(row.pid)?.includes(`\0${name}=`))
			if (variable) return `Process ${row.pid} has ${variable} in its environment, so it is an agent of a claim.`
			if (recorded.has(row.pid)) return `Process ${row.pid} is recorded as a process of a claim.`
		}
		return undefined
	} catch (error) {
		return `Checkmate could not read the processes: ${(error as Error).message}.`
	}
}

function readOwned(file: string): Owned | undefined {
	try {
		const owned = JSON.parse(readFileSync(file, 'utf8')) as Owned
		return typeof owned.owner === 'string' && Array.isArray(owned.seen) ? owned : undefined
	} catch {
		return undefined
	}
}

function writeOwned(file: string, owned: Owned) {
	const next = `${file}.${process.pid}.tmp`
	writeFileSync(next, JSON.stringify(owned))
	renameSync(next, file)
}

// The claim that this process runs. Only the runner of a claim writes its record.
let owning: { file: string; owner: string } | undefined

// The owner mark for the environment of a child, when this process runs a claim. Each spawn of the
// runner passes it. The environment of the runner itself is not changed.
export function ownerEnv(): Record<string, string> {
	return owning ? { [ownerName]: owning.owner } : {}
}

// From this call, ownerEnv gives the mark, and the record of the claim exists. The record is written
// before any child starts.
export function startOwning(file: string, owner: string) {
	mkdirSync(dirname(file), { recursive: true })
	writeOwned(file, { owner, seen: [] })
	owning = { file, owner }
}

// The record of an owner that is not the claim of this process: a hook. It is written before any process
// of the owner starts. A hook has its own mark, so a process of it can also have the mark of a claim.
export function startOwned(file: string, name: string, owner: string) {
	mkdirSync(dirname(file), { recursive: true })
	writeOwned(file, { owner, seen: [], name })
}

// Creates the record of a claim only when it does not exist, so one claim never has two owner marks.
export function createOwned(file: string, name: string, owner: string) {
	mkdirSync(dirname(file), { recursive: true })
	const next = `${file}.${process.pid}.tmp`
	const owned: Owned = { owner, seen: [], name }
	writeFileSync(next, JSON.stringify(owned))
	try {
		linkSync(next, file)
	} finally {
		rmSync(next, { force: true })
	}
}

export function readOwner(file: string) {
	return readOwned(file)?.owner
}

export function stopOwning() {
	owning = undefined
}

// A seen process is gone when the system has no process with its ID, or the process with its ID has
// ended, or has another start time. Undefined when the list does not say.
function gone(seen: Seen, rows: Map<number, Row>) {
	if (!alive(seen.pid)) return true
	const row = rows.get(seen.pid)
	return row ? row.ended || row.born !== seen.born : undefined
}

// Writes each process with the mark, and each descendant of one, to the record. The record is what
// Checkmate can report when a process stays and has no mark that it can read.
export function refreshOwned() {
	if (!owning) return
	const owned = readOwned(owning.file)
	if (!owned || owned.owner !== owning.owner) return
	const rows = table(ownerName, owned.owner).filter((row) => !row.ended)
	const byPid = new Map(rows.map((row) => [row.pid, row]))
	const ours = new Set(rows.filter((row) => row.marked).map((row) => row.pid))
	for (let grew = true; grew;) {
		grew = false
		for (const row of rows) {
			if (ours.has(row.pid) || !ours.has(row.ppid)) continue
			ours.add(row.pid)
			grew = true
		}
	}
	ours.delete(process.pid)
	const kept = owned.seen.filter((seen) => !ours.has(seen.pid) && gone(seen, byPid) !== true)
	const now = rows.filter((row) => ours.has(row.pid)).map(({ pid, born, command }) => ({ pid, born, command }))
	writeOwned(owning.file, { owner: owned.owner, seen: [...kept, ...now] })
}

function waitUntil(done: () => boolean, milliseconds: number) {
	const until = Date.now() + milliseconds
	while (!done() && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
	return done()
}

// One process at a time ends the processes of a claim. The lock names its holder. A lock whose holder
// has ended is taken over.
function lockEnding(file: string) {
	const lock = `${file}.ending`
	for (let attempt = 0; attempt < 2; attempt++) {
		try {
			writeFileSync(lock, String(process.pid), { flag: 'wx' })
			return () => rmSync(lock, { force: true })
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
			let holder = NaN
			try {
				holder = Number(readFileSync(lock, 'utf8'))
			} catch {}
			if (holder === process.pid) return () => {}
			if (Number.isInteger(holder) && alive(holder)) return undefined
			rmSync(lock, { force: true })
		}
	}
	return undefined
}

export type Ended = {
	// Processes with the mark that are still alive after SIGKILL.
	left: number[]
	// Processes that the runner saw, that are alive, and that show no mark. They got no signal.
	unproven: Array<{ pid: number; command: string }>
	// Set when another process ends this claim now, or the list of processes does not say enough.
	unknown?: string
}

// Ends the processes that have the owner mark of the record: SIGTERM to each, then SIGKILL after the
// grace time. This process gets no signal. The record goes only when each process that the runner saw is
// known to be gone and no process with the mark is left.
//
// Call this only after the proof that the owner has ended: through endClaimProcesses in work.ts for a
// claim, and through endHook in resets.ts for a hook.
// With keep, the record stays also when no process is left: the fence of a session claim still needs it.
export function endOwned(file: string, graceMilliseconds = 5000, killMilliseconds = 2000, keep = false): Ended {
	const owned = readOwned(file)
	if (!owned)
		return { left: [], unproven: [], unknown: existsSync(file) ? `The record ${file} cannot be read.` : undefined }
	const unlock = lockEnding(file)
	if (!unlock) return { left: [], unproven: [], unknown: 'Another process ends these processes now.' }
	try {
		const mark = owned.name ?? ownerName
		const marked = () => markedProcesses(mark, owned.owner)
		const signal = (name: NodeJS.Signals) => signalMarked(mark, owned.owner, name).length
		if (signal('SIGTERM') && !waitUntil(() => !marked().length, graceMilliseconds)) {
			signal('SIGKILL')
			waitUntil(() => !marked().length, killMilliseconds)
		}
		const rows = table(mark, owned.owner)
		const byPid = new Map(rows.map((row) => [row.pid, row]))
		const left = rows.filter((row) => row.marked && row.pid !== process.pid).map((row) => row.pid)
		const stays = owned.seen.filter((seen) => seen.pid !== process.pid && !left.includes(seen.pid))
		const unproven = stays.filter((seen) => gone(seen, byPid) === false)
		const unlisted = stays.filter((seen) => gone(seen, byPid) === undefined).map((seen) => seen.pid)
		if (!keep && !left.length && !unproven.length && !unlisted.length) rmSync(file, { force: true })
		return {
			left,
			unproven: unproven.map(({ pid, command }) => ({ pid, command })),
			...(unlisted.length
				? { unknown: `The list of processes does not show ${unlisted.join(', ')}, which the system still has.` }
				: {}),
		}
	} catch (error) {
		if (!(error instanceof ProcessesUnknown)) throw error
		return { left: [], unproven: [], unknown: error.message }
	} finally {
		unlock()
	}
}
