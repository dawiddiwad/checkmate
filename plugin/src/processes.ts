// Checkmate signals only the process groups it started, and only while the group leader is still the process it
// recorded. A PID alone is not enough: a PID can be reused by another process, which can be a group leader too.
import { spawnSync, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'

// The start time of the process that leads group pid, from ps. Undefined when no such leader exists.
export function startOfGroup(pid: number): number | undefined {
	if (!Number.isInteger(pid) || pid <= 1) return undefined
	const result = spawnSync('ps', ['-p', String(pid), '-o', 'pgid=', '-o', 'lstart='], {
		encoding: 'utf8',
		env: { ...process.env, LC_ALL: 'C' },
	})
	const [group, ...started] = (result.stdout ?? '').trim().split(/\s+/)
	if (Number(group) !== pid) return undefined
	const born = Date.parse(started.join(' '))
	return Number.isFinite(born) ? born : undefined
}

// True when pid leads a group that started at born. Without a recorded start time nothing can be verified.
export function isRecordedGroup(pid: number, born: number | undefined) {
	return born !== undefined && startOfGroup(pid) === born
}

// Signals the group led by pid, if the recorded leader is still there. Refuses, and says so, when it cannot verify.
export function signalRecordedGroup(pid: number, born: number | undefined, signal: NodeJS.Signals): boolean {
	if (!isRecordedGroup(pid, born)) {
		process.stderr.write(`checkmate: not sending ${signal} to process group ${pid}: its start cannot be verified\n`)
		return false
	}
	// Members are read before the signal, so a process that shares the group and dies with it is in the record.
	const members = groupMembers(pid)
	try {
		process.kill(-pid, signal)
		process.stderr.write(
			`checkmate: sent ${signal} to process group ${pid} (leader started ${new Date(born!).toISOString()}); members: ${members.join(' | ') || 'none'}\n`
		)
		return true
	} catch {
		return false
	}
}

// Ownership of the processes of one claim.
//
// Checkmate signals a process only when it can prove that the claim started it. A process ID, or the ID of
// a process group, is no proof: the operating system gives a free ID to the next process. There are three
// proofs, and one is enough:
//
// 1. The environment of the process has the owner mark of the claim. The mark is a random value. The runner
//    of the claim gives it to each child at the spawn, so it is there before the child runs, and each
//    descendant inherits it.
// 2. The parent of the process is proven.
// 3. The record of the claim has the process ID with its start time, and the runner saw the process in a
//    later second than its start. A later process with the same ID has a later start.
//
// Checkmate signals each proven process by its own ID, never a group. A process that it cannot prove is
// left alive and reported.
export const ownerName = 'CHECKMATE_OWNER'

export type Member = { pid: number; born: number; seen: number }
type Row = { pid: number; ppid: number; born: number; marked: boolean }
type Owned = { owner: string; members: Member[] }

// Thrown when the processes cannot be listed. Then nothing is known, so nothing is signalled or forgotten.
export class ProcessesUnknown extends Error {}

function ps(args: string[]) {
	const result = spawnSync('ps', args, {
		encoding: 'utf8',
		env: { ...process.env, LC_ALL: 'C' },
		maxBuffer: 256 * 1024 * 1024,
	})
	if (result.error || result.status !== 0 || !result.stdout)
		throw new ProcessesUnknown(`ps ${args[0]} failed: ${result.error?.message ?? `status ${result.status}`}`)
	return { lines: result.stdout.split('\n'), pid: result.pid }
}

// The environment of each process that shows one, as text. Linux gives it in /proc. On macOS, ps prints it
// after the arguments, so the arguments are cut off: a mark in an argument is no proof. macOS hides the
// environment of its own system programs, such as /bin/sh.
function environments(pids: number[], commands: Map<number, string>) {
	const found = new Map<number, string>()
	if (existsSync('/proc/self/environ')) {
		for (const pid of pids) {
			try {
				found.set(pid, `\0${readFileSync(`/proc/${pid}/environ`, 'utf8')}`)
			} catch {}
		}
		return found
	}
	for (const line of ps(['-axEww', '-o', 'pid=,command=']).lines) {
		const match = /^\s*(\d+)\s(.*)$/.exec(line)
		const command = match ? commands.get(Number(match[1])) : undefined
		if (match && command !== undefined && match[2].startsWith(command))
			found.set(Number(match[1]), match[2].slice(command.length).replaceAll(' ', '\0'))
	}
	return found
}

// Every process that runs now, and whether its environment has the owner mark. A zombie has ended and only
// waits for its parent, so it is left out. A list without this process is not complete.
function table(owner: string): Row[] {
	const listed = ps(['-axww', '-o', 'pid=,ppid=,stat=,lstart=,command='])
	const rows: Array<Row & { command: string }> = []
	for (const line of listed.lines) {
		const found = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(.*)$/.exec(line)
		if (!found || found[3].startsWith('Z') || Number(found[1]) === listed.pid) continue
		const born = Date.parse(found[4])
		if (!Number.isFinite(born)) throw new ProcessesUnknown(`ps gave no start time for process ${found[1]}`)
		rows.push({ pid: Number(found[1]), ppid: Number(found[2]), born, marked: false, command: found[5] })
	}
	if (!rows.some((row) => row.pid === process.pid)) throw new ProcessesUnknown('ps did not list this process')
	const environment = environments(
		rows.map((row) => row.pid),
		new Map(rows.map((row) => [row.pid, row.command]))
	)
	const mark = `\0${ownerName}=${owner}\0`
	return rows.map(({ pid, ppid, born }) => ({
		pid,
		ppid,
		born,
		marked: `${environment.get(pid) ?? ''}\0`.includes(mark),
	}))
}

// Splits the processes of a claim into the proven ones and the recorded ones that cannot be proven.
// This process is never a member.
function membersOf(owned: Owned, rows: Row[]) {
	const live = new Map(rows.map((row) => [row.pid, row]))
	const same = (member: Member) => live.get(member.pid)?.born === member.born
	const sure = (member: Member) => Math.floor(member.seen / 1000) * 1000 > member.born
	const proven = new Set<number>()
	for (const row of rows) if (row.marked) proven.add(row.pid)
	for (const member of owned.members) if (same(member) && sure(member)) proven.add(member.pid)
	for (let grew = true; grew;) {
		grew = false
		for (const row of rows) {
			if (proven.has(row.pid) || !proven.has(row.ppid)) continue
			proven.add(row.pid)
			grew = true
		}
	}
	proven.delete(process.pid)
	return {
		proven: rows.filter((row) => proven.has(row.pid)),
		unproven: owned.members.filter((member) => same(member) && !proven.has(member.pid)),
	}
}

function readOwned(file: string): Owned | undefined {
	try {
		const owned = JSON.parse(readFileSync(file, 'utf8')) as Owned
		return typeof owned.owner === 'string' && Array.isArray(owned.members) ? owned : undefined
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

// The owner mark for the children of this process, when it runs a claim.
export function ownerEnv(): Record<string, string> {
	return owning ? { [ownerName]: owning.owner } : {}
}

// From this call, each child of this process gets the owner mark, and the record of the claim exists.
// The record is written before any child starts. The mark is also set in the environment of this
// process, so a child that inherits the environment has it wherever it is spawned.
let markBefore: string | undefined

export function startOwning(file: string, owner: string) {
	mkdirSync(dirname(file), { recursive: true })
	writeOwned(file, { owner, members: [] })
	if (!owning) markBefore = process.env[ownerName]
	owning = { file, owner }
	process.env[ownerName] = owner
}

export function stopOwning() {
	if (!owning) return
	owning = undefined
	if (markBefore === undefined) delete process.env[ownerName]
	else process.env[ownerName] = markBefore
}

// Writes each proven process to the record, with the time of this sighting. So a process that later
// loses its parent, and whose environment the system hides, can still be proven by its start time.
export function refreshOwned() {
	if (!owning) return
	const owned = readOwned(owning.file)
	if (!owned || owned.owner !== owning.owner) return
	const seen = Date.now()
	const { proven, unproven } = membersOf(owned, table(owned.owner))
	writeOwned(owning.file, {
		owner: owned.owner,
		members: [...proven.map(({ pid, born }) => ({ pid, born, seen })), ...unproven],
	})
}

function waitUntil(done: () => boolean, milliseconds: number) {
	const until = Date.now() + milliseconds
	while (!done() && Date.now() < until) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
	return done()
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		return (error as NodeJS.ErrnoException).code === 'EPERM'
	}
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
	// Proven processes that are still alive after SIGKILL.
	left: number[]
	// Recorded processes that are alive and cannot be proven. They got no signal.
	unproven: number[]
	// True when another process ends this claim now, or the processes cannot be listed.
	unknown?: string
}

// Ends the proven processes of a claim: SIGTERM to each, then SIGKILL after the grace time. With only, it
// ends that process and the processes under it. Call it only when the claim has ended for good, or for
// one tester of a live claim. The record goes when no proven process is left.
export function endOwned(file: string, graceMilliseconds = 5000, only?: number, killMilliseconds = 2000): Ended {
	const owned = readOwned(file)
	if (!owned)
		return { left: [], unproven: [], unknown: existsSync(file) ? `The record ${file} cannot be read.` : undefined }
	const unlock = lockEnding(file)
	if (!unlock) return { left: [], unproven: [], unknown: 'Another process ends these processes now.' }
	try {
		const members = () => {
			const rows = table(owned.owner)
			const found = membersOf(owned, rows)
			if (only === undefined) return found
			const under = new Set([only])
			for (let grew = true; grew;) {
				grew = false
				for (const row of rows) {
					if (under.has(row.pid) || !under.has(row.ppid)) continue
					under.add(row.pid)
					grew = true
				}
			}
			return { proven: found.proven.filter((row) => under.has(row.pid)), unproven: [] }
		}
		const signal = (name: NodeJS.Signals) => {
			// The list is read right before the signals, and each signal goes to one proven process.
			const { proven } = members()
			for (const row of proven) {
				try {
					process.kill(row.pid, name)
				} catch {}
			}
			if (proven.length)
				process.stderr.write(`checkmate: sent ${name} to ${proven.map((row) => row.pid).join(' ')}\n`)
			return proven.length
		}
		if (signal('SIGTERM') && !waitUntil(() => !members().proven.length, graceMilliseconds)) {
			signal('SIGKILL')
			waitUntil(() => !members().proven.length, killMilliseconds)
		}
		const { proven, unproven } = members()
		for (const member of unproven)
			process.stderr.write(
				`checkmate: process ${member.pid} is in the record ${file}, but Checkmate cannot prove that the test started it. It got no signal. Examine it and end it by hand.\n`
			)
		if (only === undefined) {
			if (proven.length) writeOwned(file, { owner: owned.owner, members: owned.members })
			else rmSync(file, { force: true })
		}
		return { left: proven.map((row) => row.pid), unproven: unproven.map((member) => member.pid) }
	} catch (error) {
		if (!(error instanceof ProcessesUnknown)) throw error
		return { left: [], unproven: [], unknown: error.message }
	} finally {
		unlock()
	}
}

// Ends the processes of the claim that this process runs. This process stays.
export function endOwn(graceMilliseconds?: number): Ended {
	return owning ? endOwned(owning.file, graceMilliseconds) : { left: [], unproven: [] }
}

// The group of each child that Checkmate spawned in this process, with the start time of the child.
const startedGroups = new WeakMap<ChildProcess, number | undefined>()

export function trackGroup(child: ChildProcess) {
	if (child.pid !== undefined) startedGroups.set(child, startOfGroup(child.pid))
}

// Signals the group of a child that Checkmate spawned. A child that has exited is never signalled: its
// process ID, which is also the ID of its group, may belong to another process by then. While this
// process has not seen the exit of its child, the system keeps the ID.
export function signalChild(child: ChildProcess, signal: NodeJS.Signals) {
	if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return
	signalRecordedGroup(child.pid, startedGroups.get(child), signal)
}

// The members of group pgid right now: pid, session and command. Logged at every signal, so a process that
// shares the group, such as a target app started inside a child's shell, is visible in the record.
export function groupMembers(pgid: number): string[] {
	const result = spawnSync('ps', ['-g', String(pgid), '-o', 'pid=,sess=,comm='], {
		encoding: 'utf8',
		env: { ...process.env, LC_ALL: 'C' },
	})
	return (result.stdout ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
}
