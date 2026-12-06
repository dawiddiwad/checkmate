import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from '../context.ts'
import { directory } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fakeClaude, type FakeReplies } from '../claude.ts'
import { fixture } from '../fixture.ts'
import { closeStore, openStore } from '../../plugin/src/store.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'
import { endLostHooks, recordPrepared, releaseResources, requestLeases } from '../../plugin/src/leases.ts'
import { cancelWork, releaseWork, settleWork, takeWork } from '../../plugin/src/work.ts'

type Row = Record<string, string | number | null>

// When the file <name>.detach exists, the hook starts a process that outlives it and writes its ID to <name>.child.
const detach = (name: string) => `if (existsSync('${name}.detach')) {
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { detached: true, stdio: 'ignore' })
	writeFileSync('${name}.child', String(child.pid))
	child.unref()
}
`
const prepareScript = `import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, writeFileSync } from 'node:fs'
if (existsSync('prepare.fail')) {
	console.error('The seed data did not load.')
	process.exit(3)
}
appendFileSync('prepared.log', process.env.CHECKMATE_MARKER + '\\n')
appendFileSync('hooks.log', 'prepare ' + process.env.CHECKMATE_MARKER + '\\n')
${detach('prepare')}
console.log('seeded ' + process.env.CHECKMATE_MARKER)
`
// The cleanup of the marker in cleanup.hold waits until that file is gone.
const cleanupScript = `import { spawn } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
const marker = process.env.CHECKMATE_MARKER
const held = () => existsSync('cleanup.hold') && readFileSync('cleanup.hold', 'utf8') === marker
if (held()) appendFileSync('holding.log', marker + '\\n')
while (held()) await new Promise((resolve) => setTimeout(resolve, 50))
if (existsSync('cleanup.fail')) process.exit(4)
${detach('cleanup')}
appendFileSync('cleaned.log', marker + '\\n')
appendFileSync('hooks.log', 'cleanup ' + marker + '\\n')
`
// A prepare command that runs for the given milliseconds, or for the milliseconds in slow.ms, and logs its
// start and its end. It writes to overlap.log each earlier prepare command that still lives when it starts.
const slowScript = `import { appendFileSync, existsSync, readFileSync } from 'node:fs'
const marker = process.env.CHECKMATE_MARKER
const alive = (pid) => {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}
const earlier = existsSync('slow.pids') ? readFileSync('slow.pids', 'utf8').trim().split('\\n') : []
const living = earlier.filter((line) => alive(Number(line.split(' ')[1])))
if (living.length) appendFileSync('overlap.log', marker + ' beside ' + living.join(', ') + '\\n')
appendFileSync('slow.pids', marker + ' ' + process.pid + '\\n')
appendFileSync('slow.log', 'start ' + marker + '\\n')
setTimeout(() => {
	appendFileSync('slow.log', 'end ' + marker + '\\n')
	console.log('slow ' + marker)
}, existsSync('slow.ms') ? Number(readFileSync('slow.ms', 'utf8')) : Number(process.argv[2]))
`
const slow = (milliseconds: number) => ['--reset', `${process.execPath} slow.mjs ${milliseconds}`]
const rule = { text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }
const finished = JSON.stringify({ reason: 'Nothing to record.', rulesReason: 'The ticket has no rules.' })

function command(workspace: string, env: NodeJS.ProcessEnv, args: string[], input = '') {
	return new Promise<{ code: number | null; body: ReturnType<typeof JSON.parse>; output: string }>(
		(resolve, reject) => {
			const child = spawn(process.execPath, [binary, ...args, '--workspace', workspace, '--json'], {
				cwd: workspace,
				env,
				timeout: 70000,
			})
			child.stdin.end(input)
			let output = ''
			let error = ''
			child.stdout.on('data', (part) => (output += part))
			child.stderr.on('data', (part) => (error += part))
			child.on('error', reject)
			child.on('close', (code) => {
				try {
					resolve({ code, body: JSON.parse(output), output: output + error })
				} catch {
					reject(Error(output + error))
				}
			})
		}
	)
}

async function until(done: () => boolean | Promise<boolean>, message: string, milliseconds = 30000) {
	const deadline = Date.now() + milliseconds
	while (!(await done())) {
		assert.ok(Date.now() < deadline, message)
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
}

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

const reset = ['--reset', `${process.execPath} prepare.mjs`]
const cleanup = ['--cleanup', `${process.execPath} cleanup.mjs`]

// A workspace with the target shop on a local fixture. The QA route goes to the external consumer ci, so
// each test drives the claims and the lease calls itself. The host of a built-in route is a controlled fake.
async function leased(t: TestContext, setup: string[], options: { builtin?: boolean; replies?: FakeReplies } = {}) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	writeFileSync(join(workspace, 'prepare.mjs'), prepareScript)
	writeFileSync(join(workspace, 'cleanup.mjs'), cleanupScript)
	writeFileSync(join(workspace, 'slow.mjs'), slowScript)
	const app = await fixture()
	t.after(() => app.close())
	const child = (name: string) => Number(readFileSync(join(workspace, `${name}.child`), 'utf8'))
	t.after(() => {
		for (const name of ['prepare', 'cleanup'])
			if (existsSync(join(workspace, `${name}.child`)) && alive(child(name))) process.kill(child(name), 'SIGKILL')
	})
	const host = fakeClaude(t, options.replies ?? {})
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = (...args: string[]) => command(workspace, env, args)
	const ok = async (...args: string[]) => {
		const result = await run(...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const send = async (input: string, ...args: string[]) => {
		const result = await command(workspace, env, args, input)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const query = async (sql: string) => (await ok('query', sql)).rows as Row[]
	await ok('setup', '--url', app.baseUrl, '--target', 'shop', ...setup)
	const qa: Services['qa'] = options.builtin ? defaultServices.qa : { consumer: 'external', name: 'ci' }
	await send(JSON.stringify({ ...defaultServices, qa }), 'services', 'save')
	const plans = new Set<string>()
	const explore = async (planId: string, ...more: string[]) => {
		if (!plans.has(planId))
			await ok(
				'plan',
				'open',
				planId,
				'--target',
				'shop',
				'--objective',
				'Test the quote.',
				'--source',
				'ticket.md'
			)
		plans.add(planId)
		const started = await ok(
			'explore',
			'start',
			planId,
			'--build',
			'b1',
			'--level',
			'smoke',
			'--allow',
			'Read',
			...more
		)
		return started as { workId: string; explorationId: string }
	}
	const claim = async (workId: string, seconds = 600) =>
		(await ok('work', 'claim', workId, '--consumer', 'ci', '--kind', 'external', '--seconds', String(seconds)))
			.token as string
	const lease = (token: string) => run('lease', 'request', '--token', token)
	const granted = async (token: string) => {
		const result = await lease(token)
		assert.equal(result.code, 0, result.output)
		assert.equal(result.body.lease, 'granted', result.output)
		return result.body
	}
	const steps = (workId: string) =>
		query(
			`SELECT l.kind, e.step, e.detail, e.operation_id FROM leases l JOIN lease_events e ON e.lease_id = l.lease_id WHERE l.work_id = '${workId}' ORDER BY e.rowid`
		)
	const lines = (name: string) =>
		existsSync(join(workspace, name)) ? readFileSync(join(workspace, name), 'utf8').trim().split('\n') : []
	const opened = () => {
		const store = openStore(workspace)
		t.after(() => {
			if (store.db.isOpen) closeStore(store)
		})
		return store
	}
	const owed = async () =>
		JSON.parse(String((await query("SELECT value FROM meta WHERE key = 'cleanupOwed'"))[0]?.value ?? '[]')).map(
			(item: { id: string }) => item.id
		) as string[]
	return {
		workspace,
		app,
		host,
		run,
		ok,
		send,
		query,
		explore,
		claim,
		lease,
		granted,
		steps,
		lines,
		opened,
		child,
		owed,
	}
}

type Leased = Awaited<ReturnType<typeof leased>>

async function finish({ send }: Leased, token: string) {
	await send(finished, 'work', 'finish', '--token', token, '--reply')
}

test('L2 L6: a second work on an instance whose reset is a command waits for the first, and is granted after the first ends and its cleanup ran; the prepare command runs once at each grant — two tests that erase the data of each other.', async ({
	t,
}) => {
	const ready = await leased(t, [...reset, ...cleanup])
	const { ok, explore, claim, lease, granted, lines } = ready
	const first = await explore('p1')
	const second = await explore('p2')
	assert.deepEqual(lines('prepared.log'), [], 'A start ran the prepare command.')
	const one = await claim(first.workId)
	const two = await claim(second.workId)
	const grant = await granted(one)
	assert.equal(grant.facts, `seeded ${grant.marker}`)
	assert.deepEqual(lines('prepared.log'), [grant.marker])
	const waiting = await lease(two)
	assert.equal(waiting.code, 0, waiting.output)
	assert.equal(waiting.body.lease, 'waiting')
	assert.equal(waiting.body.position, 1)
	assert.deepEqual(waiting.body.waitsFor, [
		`Work ${first.workId} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${first.workId} --reason "<why>".`,
	])
	const board = await ok('lease', 'list')
	assert.deepEqual(
		board.waiting.map((item: { workId: string; waitsFor: string[] }) => [item.workId, item.waitsFor]),
		[
			[
				second.workId,
				[
					`Work ${first.workId} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${first.workId} --reason "<why>".`,
				],
			],
		]
	)
	assert.deepEqual(
		(await ok('work', 'list', '--open')).work.map((row: { workId: string; lease: string | null }) => [
			row.workId,
			row.lease,
		]),
		[
			[first.workId, 'granted'],
			[second.workId, 'waiting'],
		]
	)
	await finish(ready, one)
	assert.deepEqual(lines('cleaned.log'), [grant.marker], 'The finish did not run the owed cleanup.')
	const next = await granted(two)
	assert.deepEqual(lines('prepared.log'), [grant.marker, next.marker])
	assert.notEqual(next.marker, grant.marker)
	const held = (await ok('lease', 'list')).held as Array<{ workId: string; kind: string }>
	assert.deepEqual(
		held.map((item) => [item.workId, item.kind]),
		[[second.workId, 'slot']]
	)
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
})

test('L1: a request is granted all or nothing — a free slot with one of two free accounts waits, and no lease of that request is granted.', async ({
	t,
}) => {
	const { ok, explore, claim, lease, granted, steps } = await leased(t, [
		'--data',
		'environment',
		'--policy',
		'The fixture keeps no records.',
	])
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'tester')
	for (const id of ['acc1', 'acc2'])
		await ok('target', 'resource', 'add', 'shop', 'local', 'account', id, '--reference', `SHOP_${id.toUpperCase()}`)
	const small = await explore('p1', '--explorers', '1')
	const large = await explore('p2', '--explorers', '2')
	const holder = await granted(await claim(small.workId))
	assert.deepEqual(
		holder.leases.map((item: { kind: string; resourceId: string | null }) => [item.kind, item.resourceId]),
		[
			['slot', null],
			['account', 'acc1'],
		]
	)
	const waiting = await lease(await claim(large.workId))
	assert.equal(waiting.body.lease, 'waiting', waiting.output)
	assert.deepEqual(waiting.body.waitsFor, [
		`Work ${small.workId} holds account acc1 of shop/local. Wait for the work, or stop it: checkmate work cancel ${small.workId} --reason "<why>".`,
	])
	const rows = await steps(large.workId)
	assert.deepEqual(
		rows.map((row) => [row.kind, row.step]),
		[
			['slot', 'requested'],
			['account', 'requested'],
			['account', 'requested'],
		]
	)
})

test('L1 L2: two processes that ask at the same time for the last slot get one grant and one wait, and the prepare command runs once.', async ({
	t,
}) => {
	const { explore, claim, lease, query, lines } = await leased(t, reset)
	const a = await explore('p1')
	const b = await explore('p2')
	const tokens = [await claim(a.workId), await claim(b.workId)]
	const replies = await Promise.all(tokens.map(lease))
	for (const reply of replies) assert.equal(reply.code, 0, reply.output)
	assert.deepEqual(replies.map((reply) => reply.body.lease).sort(), ['granted', 'waiting'])
	assert.equal(lines('prepared.log').length, 1)
	const [count] = await query("SELECT count(*) AS n FROM lease_events WHERE step = 'granted'")
	assert.equal(count.n, 1)
})

test('L3: each end of a claim releases its leases in the transaction of that event — finish, fail, cancel, expiry, take over, and give back.', async ({
	t,
}) => {
	// One slot and no prepare command: the bare request below grants in its own write.
	const ready = await leased(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { app, ok, explore, claim, granted, steps, query, opened } = ready
	await ok('target', 'instance', 'replace', 'shop', 'local', '--entry', `web=${app.baseUrl}`, '--slots', '1')
	const released = async (workId: string, step: string, cause: string) => {
		const rows = (await steps(workId)).filter((row) => row.step === 'released')
		assert.ok(rows.length > 0, `No lease of ${workId} was released after ${step}.`)
		const [event] = await query(
			`SELECT operation_id FROM work_events WHERE work_id = '${workId}' AND step = '${step}' ORDER BY rowid DESC LIMIT 1`
		)
		for (const row of rows) {
			assert.equal(JSON.parse(String(row.detail)).cause, cause)
			assert.equal(row.operation_id, event.operation_id)
		}
	}

	const finishing = await explore('p1')
	const finishToken = await claim(finishing.workId)
	await granted(finishToken)
	await finish(ready, finishToken)
	await released(finishing.workId, 'result', 'result')

	const failing = await explore('p2')
	const failToken = await claim(failing.workId)
	await granted(failToken)
	await ok('work', 'fail', '--token', failToken, '--cause', 'tool_unavailable', '--reason', 'No browser.')
	await released(failing.workId, 'failed', 'failed')

	const cancelled = await explore('p3')
	await granted(await claim(cancelled.workId))
	await ok('work', 'cancel', cancelled.workId, '--reason', 'Wrong build.')
	await released(cancelled.workId, 'cancelled', 'cancelled')

	// The next request of another work stores the expiry and decides in the same write.
	const expiring = await explore('p4')
	await granted(await claim(expiring.workId, 2))
	const waiting = await explore('p5')
	const waitingToken = await claim(waiting.workId)
	await sleep(2500)
	const store = opened()
	const reply = requestLeases(store, 'ci', { token: waitingToken })
	assert.equal(reply.data.lease, 'granted', JSON.stringify(reply))
	await released(expiring.workId, 'expired', 'expired')
	const [grant] = (await steps(waiting.workId)).filter((row) => row.step === 'granted')
	const [expiry] = await query(
		`SELECT operation_id FROM work_events WHERE work_id = '${expiring.workId}' AND step = 'expired'`
	)
	assert.equal(grant.operation_id, expiry.operation_id)
	await ok('work', 'cancel', waiting.workId, '--reason', 'Done.')

	const taken = await explore('p6')
	await granted(await claim(taken.workId))
	assert.equal(takeWork(store, 'oracle', { workId: taken.workId, over: 1 }).status, 'completed')
	await released(taken.workId, 'requeued', 'requeued')
	await ok('work', 'cancel', taken.workId, '--reason', 'Done.')

	const given = await explore('p7')
	const givenToken = await claim(given.workId)
	await granted(givenToken)
	assert.equal(releaseWork(store, 'ci', { token: givenToken }).status, 'completed')
	await released(given.workId, 'requeued', 'requeued')
	assert.deepEqual((await ok('lease', 'list')).held, [])
})

test('L4: an expired claim with a prepare hook, a process record, or an owed cleanup keeps its resource held, lease list says why in that order, and work recover frees it.', async ({
	t,
}) => {
	const { workspace, run, ok, explore, claim, lease, granted, opened } = await leased(t, [...reset, ...cleanup])
	const lost = await explore('p1')
	await granted(await claim(lost.workId, 2))
	const owned = join(workspace, '.checkmate', 'tmp', 'owned')
	mkdirSync(owned, { recursive: true })
	writeFileSync(join(owned, `${lost.workId}.1`), JSON.stringify({ owner: randomBytes(8).toString('hex'), seen: [] }))
	writeFileSync(join(workspace, 'cleanup.fail'), '')
	await sleep(2500)
	const store = opened()
	settleWork(store)
	const holding = async () =>
		(await ok('lease', 'list')).held as Array<{ workId: string; holds: string; text: string }>
	const hook = await holding()
	assert.deepEqual(
		hook.map((item) => [item.workId, item.holds]),
		[[lost.workId, 'prepare']]
	)
	assert.match(
		hook[0].text,
		/its prepare command can still run: its processes are not proven gone\. Run checkmate work recover\./
	)
	// Only the hook of the ended grant ends here, so the next reason shows.
	endLostHooks(store)
	const processes = await holding()
	assert.deepEqual(
		processes.map((item) => [item.workId, item.holds]),
		[[lost.workId, 'processes']]
	)
	assert.match(processes[0].text, /its processes are not proven gone\. Run checkmate work recover\./)

	const next = await explore('p2')
	const token = await claim(next.workId)
	const blocked = await lease(token)
	assert.equal(blocked.body.lease, 'waiting', blocked.output)
	assert.equal(blocked.body.recoverable, true)
	assert.deepEqual(blocked.body.waitsFor, [
		`Work ${lost.workId} gave back a slot of shop/local, but the cleanup of ${lost.explorationId} is owed. Run checkmate work recover. If the cleanup command fails, correct it and run checkmate cleanup ${lost.explorationId}, or drop the debt: checkmate cleanup ${lost.explorationId} --forget.`,
	])
	assert.equal(existsSync(join(owned, `${lost.workId}.1`)), false, 'The request did not end the lost processes.')
	assert.deepEqual(
		(await ok('lease', 'list')).held.map((item: { holds: string }) => item.holds),
		['cleanup']
	)
	const failed = await run('work', 'recover')
	assert.equal(failed.code, 1, failed.output)
	assert.match(failed.body.reasons.join(' '), new RegExp(`${lost.explorationId}: cleanup .* exited 4`))

	rmSync(join(workspace, 'cleanup.fail'))
	const recovered = await ok('work', 'recover')
	assert.deepEqual(recovered.cleanupFailures, [])
	assert.deepEqual((await ok('lease', 'list')).held, [])
	await granted(token)
})

test('L5: the oldest waiting request is decided first — a request that asks again first still waits behind the older one.', async ({
	t,
}) => {
	const { ok, explore, claim, lease, granted } = await leased(t, reset)
	const a = await explore('p1')
	const b = await explore('p2')
	const c = await explore('p3')
	await granted(await claim(a.workId))
	const bToken = await claim(b.workId)
	const cToken = await claim(c.workId)
	assert.equal((await lease(bToken)).body.lease, 'waiting')
	const third = await lease(cToken)
	assert.deepEqual([third.body.lease, third.body.position], ['waiting', 2])
	assert.deepEqual(third.body.waitsFor, [`Work ${b.workId} asked first and waits.`])
	await ok('work', 'cancel', a.workId, '--reason', 'Done.')
	const again = await lease(cToken)
	assert.deepEqual([again.body.lease, again.body.position], ['waiting', 2])
	await granted(bToken)
	const behind = await lease(cToken)
	assert.deepEqual(behind.body.waitsFor, [
		`Work ${b.workId} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${b.workId} --reason "<why>".`,
	])
})

test('L5 L3: a waiting request whose claim expires leaves the queue.', async ({ t }) => {
	const { ok, explore, claim, lease, granted, steps } = await leased(t, reset)
	const a = await explore('p1')
	const b = await explore('p2')
	const c = await explore('p3')
	await granted(await claim(a.workId))
	assert.equal((await lease(await claim(b.workId, 2))).body.lease, 'waiting')
	const cToken = await claim(c.workId)
	assert.equal((await lease(cToken)).body.position, 2)
	await sleep(2500)
	await ok('work', 'cancel', a.workId, '--reason', 'Done.')
	await granted(cToken)
	const left = (await steps(b.workId)).filter((row) => row.step !== 'requested')
	assert.deepEqual(
		left.map((row) => [row.step, JSON.parse(String(row.detail)).cause]),
		[['released', 'expired']]
	)
})

test('L6 L7: a prepare command that fails refuses the lease with its reason, gives the leases back, and lease list and work show show the refusal.', async ({
	t,
}) => {
	const { workspace, run, ok, explore, claim, lease, steps, owed } = await leased(t, [...reset, ...cleanup])
	writeFileSync(join(workspace, 'prepare.fail'), '')
	const work = await explore('p1')
	const refused = await lease(await claim(work.workId))
	assert.equal(refused.code, 1, refused.output)
	assert.deepEqual([refused.body.status, refused.body.lease], ['rejected', 'refused'])
	assert.match(refused.body.reasons[0], /^The prepare command .*prepare\.mjs exited with code 3\.$/)
	const rows = await steps(work.workId)
	assert.deepEqual(
		rows.map((row) => row.step),
		['requested', 'granted', 'preparing', 'prepare_failed', 'released']
	)
	assert.deepEqual(JSON.parse(String(rows[4].detail)), { cause: 'prepare_failed', reasons: refused.body.reasons })
	const board = await ok('lease', 'list')
	// The owner of the failed prepare ended its hook. The cleanup is owed from the grant, so the slot stays held.
	assert.deepEqual(
		board.held.map((item: { workId: string; holds: string }) => [item.workId, item.holds]),
		[[work.workId, 'cleanup']]
	)
	assert.deepEqual(
		board.refused.map((item: { workId: string; cause: string; reasons: string[] }) => [
			item.workId,
			item.cause,
			item.reasons,
		]),
		[[work.workId, 'prepare_failed', refused.body.reasons]]
	)
	const shown = await ok('work', 'show', work.workId)
	assert.deepEqual(
		shown.leases.map((item: { state: string; reasons: string[] }) => [item.state, item.reasons]),
		[['released', refused.body.reasons]]
	)
	// The cleanup is owed from the grant, also when the prepare command failed, so the slot stays held.
	writeFileSync(join(workspace, 'cleanup.fail'), '')
	const recovered = await run('work', 'recover')
	assert.equal(recovered.code, 1, recovered.output)
	assert.deepEqual(
		(await ok('lease', 'list')).held.map((item: { workId: string; holds: string }) => [item.workId, item.holds]),
		[[work.workId, 'cleanup']]
	)
	assert.deepEqual(await owed(), [work.explorationId])
})

test('L7: a required kind with no pool is refused and stored; an optional kind with no pool is granted without it.', async ({
	t,
}) => {
	const { ok, explore, claim, lease, granted, steps } = await leased(t, [
		'--data',
		'environment',
		'--policy',
		'The fixture keeps no records.',
	])
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'work')
	const work = await explore('p1')
	const token = await claim(work.workId)
	const refused = await lease(token)
	assert.equal(refused.code, 1, refused.output)
	assert.deepEqual(refused.body.reasons, [
		'The work needs 1 of the kind account, and instance shop/local has 0. Add one: checkmate target resource add shop local account <id>.',
	])
	const rows = await steps(work.workId)
	assert.deepEqual(
		rows.map((row) => [row.kind, row.step]),
		[
			['slot', 'requested'],
			['slot', 'refused'],
		]
	)
	assert.deepEqual(JSON.parse(String(rows[1].detail)).reasons, refused.body.reasons)
	assert.deepEqual(
		(await ok('lease', 'list')).refused.map((item: { workId: string; reasons: string[] }) => [
			item.workId,
			item.reasons,
		]),
		[[work.workId, refused.body.reasons]]
	)
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'work', '--optional')
	const grant = await granted(token)
	assert.deepEqual(
		grant.leases.map((item: { kind: string }) => item.kind),
		['slot']
	)
})

test('L3: a lease with maxSeconds ends its claim — no report keeps the claim past the limit, the work expires, and the lease is released.', async ({
	t,
}) => {
	const { run, ok, explore, claim, granted, steps } = await leased(t, [
		'--data',
		'environment',
		'--policy',
		'The fixture keeps no records.',
	])
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'work', '--max-seconds', '2')
	await ok('target', 'resource', 'add', 'shop', 'local', 'account', 'acc1')
	const work = await explore('p1')
	const token = await claim(work.workId)
	const grant = await granted(token)
	assert.ok(grant.limitAt, 'The grant has no time limit.')
	const report = await ok('work', 'report', '--token', token, '--seq', '1')
	assert.equal(report.expiresAt, grant.limitAt)
	await sleep(2500)
	const late = await run('work', 'report', '--token', token, '--seq', '2')
	assert.equal(late.code, 1, late.output)
	assert.match(late.body.reasons.join(' '), /is not live: expired/)
	assert.equal((await ok('work', 'show', work.workId)).state, 'expired')
	const released = (await steps(work.workId)).filter((row) => row.step === 'released')
	assert.deepEqual(
		released.map((row) => [row.kind, JSON.parse(String(row.detail)).cause]),
		[
			['slot', 'expired'],
			['account', 'expired'],
		]
	)
})

test('L2: an instance with slots 2 and an isolation policy grants two works, and the third waits.', async ({ t }) => {
	const { app, ok, explore, claim, lease, granted } = await leased(t, [
		'--data',
		'isolation',
		'--policy',
		'Use only records with the marker.',
	])
	await ok('target', 'instance', 'add', 'shop', 'pair', '--entry', `web=${app.baseUrl}`, '--slots', '2')
	const instances = (await ok('target', 'instance', 'list', 'shop')).instances as Array<{
		instanceId: string
		slots: number | null
		effectiveSlots: number | null
	}>
	assert.deepEqual(
		instances.map((item) => [item.instanceId, item.slots, item.effectiveSlots]),
		[
			['local', null, null],
			['pair', 2, 2],
		]
	)
	const works = [await explore('p1', '--instance', 'pair'), await explore('p2', '--instance', 'pair')]
	for (const work of works) await granted(await claim(work.workId))
	const third = await explore('p3', '--instance', 'pair')
	const waiting = await lease(await claim(third.workId))
	assert.equal(waiting.body.lease, 'waiting', waiting.output)
	assert.deepEqual(
		waiting.body.waitsFor,
		works.map(
			(work) =>
				`Work ${work.workId} holds a slot of shop/pair. Wait for the work, or stop it: checkmate work cancel ${work.workId} --reason "<why>".`
		)
	)
})

test('An isolation policy with a reset command runs it at each grant and does not limit the instance to one slot.', async ({
	t,
}) => {
	const { ok, explore, claim, granted, lines } = await leased(t, [
		'--data',
		'isolation',
		'--policy',
		'Use only records with the marker.',
		...reset,
	])
	const shown = await ok('target', 'show', 'shop')
	assert.deepEqual(
		shown.instances.map((item: { effectiveSlots: number | null }) => item.effectiveSlots),
		[null]
	)
	const markers = []
	for (const planId of ['p1', 'p2']) {
		const work = await explore(planId)
		markers.push((await granted(await claim(work.workId))).marker)
	}
	assert.deepEqual(lines('prepared.log'), markers)
})

test('A follow-up on a target whose reset belongs to Factory prepares nothing: its grant requests no factory.prepare work, and it holds the one slot of the instance.', async ({
	t,
}) => {
	const ready = await leased(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, send, query, explore, claim, lease, granted } = ready
	const first = await explore('p1')
	const token = await claim(first.workId)
	await granted(token)
	await send(
		JSON.stringify([{ kind: 'question', id: 'Q1', question: 'Does the promotion replace loyalty?' }]),
		'explore',
		'log',
		first.explorationId
	)
	await finish(ready, token)
	await ok(
		'gap',
		'answer',
		'p1',
		'oracle/Q1',
		'--kind',
		'clarify',
		'--value',
		'Yes.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	await ok('setup', '--target', 'shop', '--data', 'factory')
	const shown = await ok('target', 'show', 'shop')
	assert.deepEqual(
		[shown.profile.reset.owner, shown.profile.reset.command, shown.instances[0].effectiveSlots],
		['factory', null, 1]
	)
	const follow = await ok('explore', 'follow', first.explorationId, '--allow', 'Read')
	const followed = await granted(await claim(follow.workId))
	assert.equal(followed.prepare, null)
	assert.deepEqual(await query("SELECT work_id FROM work WHERE type LIKE 'factory.%'"), [])
	const second = await explore('p2')
	const waiting = await lease(await claim(second.workId))
	assert.equal(waiting.body.lease, 'waiting', waiting.output)
	assert.deepEqual(waiting.body.waitsFor, [
		`Work ${follow.workId} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${follow.workId} --reason "<why>".`,
	])
})

test('A retired resource is not granted, and the setup refuses a reset or a cleanup with the data kind factory.', async ({
	t,
}) => {
	const { run, ok, explore, claim, granted } = await leased(t, [
		'--data',
		'environment',
		'--policy',
		'The fixture keeps no records.',
	])
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'work')
	for (const id of ['acc1', 'acc2']) await ok('target', 'resource', 'add', 'shop', 'local', 'account', id)
	await ok('target', 'resource', 'retire', 'shop', 'local', 'account', 'acc1')
	const listed = (await ok('target', 'resource', 'list', 'shop')).resources as Array<{
		resourceId: string
		retired: boolean
	}>
	assert.deepEqual(
		listed.map((item) => [item.resourceId, item.retired]),
		[
			['acc1', true],
			['acc2', false],
		]
	)
	const work = await explore('p1')
	const grant = await granted(await claim(work.workId))
	assert.deepEqual(
		grant.leases.map((item: { kind: string; resourceId: string | null }) => [item.kind, item.resourceId]),
		[
			['slot', null],
			['account', 'acc2'],
		]
	)
	const slot = await run('target', 'lease', 'set', 'shop', 'slot', '--per', 'work')
	assert.equal(slot.code, 1, slot.output)
	assert.match(slot.body.reasons.join(' '), /The lease kind slot is the slot of an instance/)
	for (const flags of [reset, cleanup]) {
		const refused = await run('setup', '--target', 'shop', '--data', 'factory', ...flags)
		assert.equal(refused.code, 1, refused.output)
		assert.match(refused.body.reasons.join(' '), /--reset and --cleanup do not go with --data factory/)
	}
})

test('A new test starts no more testers than the account pool of a per-tester kind serves, and each tester brief names its own account.', async ({
	t,
}) => {
	const { ok, host, explore, query } = await leased(
		t,
		['--data', 'environment', '--policy', 'The fixture keeps no records.'],
		{ builtin: true, replies: { rules: [rule], tester: '!sleep' } }
	)
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'tester')
	for (const id of ['acc1', 'acc2']) await ok('target', 'resource', 'add', 'shop', 'local', 'account', id)
	const work = await explore('p1', '--explorers', '3')
	const [body] = await query(`SELECT body FROM work WHERE work_id = '${work.workId}'`)
	assert.equal(JSON.parse(String(body.body)).input.testers, 2)
	const briefs: string[] = []
	await until(() => {
		briefs.push(
			...host
				.called()
				.filter((call) => call.role === 'explorer')
				.map((call) => call.prompt as string)
		)
		return briefs.length >= 2
	}, 'Two testers did not start.')
	const accounts = briefs.map((prompt) => /Leased account: (acc\d)\. Use only this account\./.exec(prompt)?.[1])
	assert.deepEqual(accounts.sort(), ['acc1', 'acc2'])
	await ok('work', 'cancel', work.workId, '--reason', 'Done.')
})

test('The built-in runner waits for a lease: the second of two tests on an instance with a reset command reports that it waits, and starts its tester after the first ends — two built-in tests that erase the data of each other.', async ({
	t,
}) => {
	const { ok, host, explore, query, lines } = await leased(t, reset, {
		builtin: true,
		replies: { rules: [rule], tester: '!sleep' },
	})
	const testers = () => host.called().filter((call) => call.role === 'tester').length
	let started = 0
	const first = await explore('p1')
	await until(() => (started += testers()) >= 1, 'The first tester did not start.')
	const second = await explore('p2')
	await until(async () => {
		const rows = await query(
			`SELECT count(*) AS n FROM work_events e, json_each(e.detail, '$.items') i WHERE e.work_id = '${second.workId}' AND e.step = 'progress' AND i.value ->> '$.text' LIKE 'Waits for a lease.%'`
		)
		return Number(rows[0].n) > 0
	}, 'The second work did not report that it waits for a lease.')
	assert.equal(lines('prepared.log').length, 1)
	assert.equal((started += testers()), 1, 'The second tester started while the first held the slot.')
	await ok('work', 'cancel', first.workId, '--reason', 'Done.')
	await until(() => (started += testers()) >= 2, 'The second tester did not start after the first ended.')
	const [order] = await query(
		`SELECT (SELECT max(e.rowid) FROM lease_events e JOIN leases l ON l.lease_id = e.lease_id WHERE l.work_id = '${first.workId}' AND e.step = 'released') AS released, (SELECT min(e.rowid) FROM lease_events e JOIN leases l ON l.lease_id = e.lease_id WHERE l.work_id = '${second.workId}' AND e.step = 'granted') AS granted`
	)
	assert.ok(Number(order.released) < Number(order.granted), 'The second grant came before the first release.')
	assert.equal(lines('prepared.log').length, 2)
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
})

test('The lease commands refuse a token whose claim is not live.', async ({ t }) => {
	const { run, ok, explore, claim, granted } = await leased(t, reset)
	const work = await explore('p1')
	const token = await claim(work.workId)
	await granted(token)
	const released = await ok('lease', 'release', '--token', token)
	assert.deepEqual([released.released, released.recorded], [1, true])
	await ok('work', 'cancel', work.workId, '--reason', 'Done.')
	for (const name of ['request', 'release']) {
		const dead = await run('lease', name, '--token', token)
		assert.equal(dead.code, 1, dead.output)
		assert.match(dead.body.reasons.join(' '), new RegExp(`The claim of ${work.workId} is not live: cancelled`))
	}
	const unknown = await run('lease', 'request', '--token', randomBytes(24).toString('base64url'))
	assert.equal(unknown.code, 1, unknown.output)
	assert.match(unknown.body.reasons.join(' '), /The claim token is not known/)
})

test('A work that is cancelled while its prepare command runs keeps its slot while the command lives: the next work waits, and its own request ends the old command before its prepare command starts — two prepare commands that change the same data at one time.', async ({
	t,
}) => {
	const { workspace, ok, explore, claim, lease, granted, lines, opened } = await leased(t, slow(60000))
	const first = await explore('p1')
	const second = await explore('p2')
	const firstToken = await claim(first.workId)
	const secondToken = await claim(second.workId)
	const firstLease = lease(firstToken)
	await until(() => lines('slow.log').length > 0, 'The prepare command of the first work did not start.')
	const [started] = lines('slow.log')
	const oldPid = Number(lines('slow.pids')[0].split(' ')[1])
	t.after(() => {
		if (alive(oldPid)) process.kill(oldPid, 'SIGKILL')
	})
	// The bare calls do not recover, so the prepare command of the first work still lives.
	const store = opened()
	assert.equal(cancelWork(store, 'oracle', { workId: first.workId, reason: 'Wrong build.' }).status, 'completed')
	const waiting = requestLeases(store, 'ci', { token: secondToken })
	assert.equal(waiting.data.lease, 'waiting', JSON.stringify(waiting))
	assert.match(
		(waiting.data.waitsFor as string[]).join(' '),
		new RegExp(`^Work ${first.workId} gave back a slot of shop/local, but its prepare command can still run: `)
	)
	assert.ok(alive(oldPid), 'The prepare command of the first work ended too early.')
	writeFileSync(join(workspace, 'slow.ms'), '100')
	const grant = await granted(secondToken)
	assert.equal(alive(oldPid), false, 'The prepare command of the first work still lives.')
	const ended = await firstLease
	assert.equal(ended.code, 1, ended.output)
	assert.equal(ended.body.lease, 'refused', ended.output)
	assert.deepEqual(lines('slow.log'), [started, `start ${grant.marker}`, `end ${grant.marker}`])
	assert.deepEqual(lines('overlap.log'), [], 'Two prepare commands ran at one time.')
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
})

test('Two lease requests of one claim at one time run the prepare command once: one runs it, the other waits for it, and a later request gets the facts and runs nothing — a prepare command that runs two times for one grant.', async ({
	t,
}) => {
	const { explore, claim, lease, granted, query, lines } = await leased(t, slow(1500))
	const work = await explore('p1')
	const token = await claim(work.workId)
	const replies = await Promise.all([lease(token), lease(token)])
	for (const reply of replies) assert.equal(reply.code, 0, reply.output)
	const states = replies.map((reply) => reply.body.lease).sort()
	assert.ok(
		['granted,granted', 'granted,preparing'].includes(states.join()),
		`The two replies are ${states.join(' and ')}.`
	)
	const marker = replies[0].body.marker as string
	assert.deepEqual(lines('slow.log'), [`start ${marker}`, `end ${marker}`])
	const rows = await query(
		`SELECT e.step, count(*) AS n FROM leases l JOIN lease_events e ON e.lease_id = l.lease_id WHERE l.work_id = '${work.workId}' AND l.kind = 'slot' AND e.step IN ('preparing', 'prepared') GROUP BY e.step ORDER BY e.step`
	)
	assert.deepEqual(
		rows.map((row) => [row.step, row.n]),
		[
			['prepared', 1],
			['preparing', 1],
		]
	)
	const later = await granted(token)
	assert.equal(later.facts, `slow ${marker}`)
	assert.deepEqual(lines('slow.log'), [`start ${marker}`, `end ${marker}`])
})

test('checkmate cleanup does not run or forget the cleanup of data that a live claim holds; the cleanup runs once after the work ended, and a cleanup that always fails can be forgotten after its work ended — a manual cleanup that erases the data of a running test.', async ({
	t,
}) => {
	const ready = await leased(t, [...reset, ...cleanup])
	const { workspace, run, ok, explore, claim, lease, granted, lines, owed } = ready
	const work = await explore('p1')
	const token = await claim(work.workId)
	const grant = await granted(token)
	const id = work.explorationId
	const inUse = `holds a lease on the data of ${id}`
	const manual = await run('cleanup', id)
	assert.equal(manual.code, 1, manual.output)
	assert.match(
		manual.body.reasons.join(' '),
		new RegExp(`${id}: cleanup .* did not start: work ${work.workId} ${inUse}`)
	)
	const forget = await run('cleanup', id, '--forget')
	assert.equal(forget.code, 1, forget.output)
	assert.match(forget.body.reasons.join(' '), new RegExp(inUse))
	assert.deepEqual(lines('cleaned.log'), [], 'The cleanup command ran while the claim held the data.')
	assert.deepEqual(await owed(), [id])
	await finish(ready, token)
	await ok('work', 'recover')
	assert.deepEqual(lines('cleaned.log'), [grant.marker])
	assert.deepEqual(await owed(), [])

	writeFileSync(join(workspace, 'cleanup.fail'), '')
	const failing = await explore('p2')
	await granted(await claim(failing.workId))
	await ok('work', 'cancel', failing.workId, '--reason', 'Wrong build.')
	assert.deepEqual(await owed(), [failing.explorationId])
	const next = await explore('p3')
	const nextToken = await claim(next.workId)
	const waiting = await lease(nextToken)
	assert.equal(waiting.body.lease, 'waiting', waiting.output)
	const forgotten = await ok('cleanup', failing.explorationId, '--forget')
	assert.equal(forgotten.cleanup, 'forgotten')
	assert.deepEqual(await owed(), [])
	await granted(nextToken)
	await ok('work', 'cancel', next.workId, '--reason', 'Done.')
})

test('The end of a prepare command whose grant was given back is not applied to the next grant of the claim — a stale prepare end that marks new data as prepared.', async ({
	t,
}) => {
	const { explore, claim, steps, opened } = await leased(t, reset)
	const work = await explore('p1')
	const token = await claim(work.workId)
	const store = opened()
	const first = requestLeases(store, 'ci', { token })
	assert.equal(first.data.lease, 'preparing', JSON.stringify(first))
	const old = first.data.prepare as { leaseId: string; token: string }
	assert.equal(releaseResources(store, 'ci', { token }).status, 'completed')
	const second = requestLeases(store, 'ci', { token })
	assert.equal(second.data.lease, 'preparing', JSON.stringify(second))
	const current = second.data.prepare as { leaseId: string; token: string }
	assert.notEqual(current.leaseId, old.leaseId)
	const stale = recordPrepared(store, 'ci', { token }, old, { ok: true, stdout: 'old data' })
	assert.equal(stale.status, 'rejected', JSON.stringify(stale))
	const slot = (await steps(work.workId)).filter((row) => row.kind === 'slot')
	assert.ok(!slot.some((row) => row.step === 'prepared'), 'The stale end was stored as prepared.')
	assert.ok(!slot.slice(-2).some((row) => row.step === 'released'), 'The stale end released the new grant.')
	const done = recordPrepared(store, 'ci', { token }, current, { ok: true, stdout: 'new data' })
	assert.deepEqual([done.status, done.data.lease, done.data.facts], ['completed', 'granted', 'new data'])
})

test('A follow-up tester gets the leased account of the follow-up grant, which replaces the account of the first turn — a follow-up that uses an account that another test holds now.', async ({
	t,
}) => {
	const question = { kind: 'question', id: 'Q1', question: 'Does the promotion replace loyalty?' }
	const { ok, host, explore } = await leased(
		t,
		['--data', 'environment', '--policy', 'The fixture keeps no records.'],
		{ builtin: true, replies: { rules: [rule], recorder: [question] } }
	)
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'tester')
	for (const id of ['acc1', 'acc2']) await ok('target', 'resource', 'add', 'shop', 'local', 'account', id)
	const work = await explore('p1', '--explorers', '1')
	assert.equal((await ok('explore', 'wait', work.explorationId, '--timeout', '60')).state, 'completed')
	// The fake host gives each call once, so each turn reads its own calls.
	const prompts = (role: string) =>
		host
			.called()
			.filter((call) => call.role === role)
			.map((call) => call.prompt as string)
	assert.match(prompts('explorer').join('\n'), /Leased account: acc1\. Use only this account\./)
	await ok('target', 'resource', 'retire', 'shop', 'local', 'account', 'acc1')
	await ok(
		'gap',
		'answer',
		'p1',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'Yes.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	host.reply({ recorder: [{ kind: 'note', text: 'The answer holds.' }] })
	await ok('explore', 'follow', work.explorationId, '--allow', 'Read')
	assert.equal((await ok('explore', 'wait', work.explorationId, '--timeout', '60')).follow, 'completed')
	const [brief] = prompts('follower')
	assert.ok(brief, 'The follow-up tester did not start.')
	assert.match(
		brief,
		/A leased resource that an earlier turn gave you is not yours now\. Do not use it\. These lines are for this turn:\nLeased account: acc2\. Use only this account\./
	)
	assert.doesNotMatch(brief, /acc1|This turn gives you no leased resource/)
})

test('A follow-up whose grant has only a slot tells the tester that the account of the first turn is not its own now — a follow-up that uses an account that the rules no longer give it.', async ({
	t,
}) => {
	const question = { kind: 'question', id: 'Q1', question: 'Does the promotion replace loyalty?' }
	const { ok, host, explore } = await leased(
		t,
		['--data', 'environment', '--policy', 'The fixture keeps no records.'],
		{ builtin: true, replies: { rules: [rule], recorder: [question] } }
	)
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'tester')
	await ok('target', 'resource', 'add', 'shop', 'local', 'account', 'acc1')
	const work = await explore('p1', '--explorers', '1')
	assert.equal((await ok('explore', 'wait', work.explorationId, '--timeout', '60')).state, 'completed')
	await ok('target', 'lease', 'remove', 'shop', 'account')
	await ok(
		'gap',
		'answer',
		'p1',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'Yes.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	host.reply({ recorder: [{ kind: 'note', text: 'The answer holds.' }] })
	await ok('explore', 'follow', work.explorationId, '--allow', 'Read')
	assert.equal((await ok('explore', 'wait', work.explorationId, '--timeout', '60')).follow, 'completed')
	const [brief] = host
		.called()
		.filter((call) => call.role === 'follower')
		.map((call) => call.prompt as string)
	assert.ok(brief, 'The follow-up tester did not start.')
	assert.match(
		brief,
		/A leased resource that an earlier turn gave you is not yours now\. Do not use it\. These lines are for this turn:/
	)
	assert.match(brief, /This turn gives you no leased resource\./)
	assert.doesNotMatch(brief, /Leased account/)
})

test('The cleanup of a debt that another process settled does not run again: a recovery that listed two debts skips the one that checkmate cleanup ran while it waited — a stale settler that erases the data of the next test.', async ({
	t,
}) => {
	const { workspace, app, run, ok, explore, claim, granted, lines, owed } = await leased(t, [...reset, ...cleanup])
	await ok('target', 'instance', 'add', 'shop', 'pair', '--entry', `web=${app.baseUrl}`)
	writeFileSync(join(workspace, 'cleanup.fail'), '')
	const first = await explore('p1', '--instance', 'local')
	const second = await explore('p2', '--instance', 'pair')
	const one = await granted(await claim(first.workId))
	const two = await granted(await claim(second.workId))
	await ok('work', 'cancel', first.workId, '--reason', 'Done.')
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
	assert.deepEqual(await owed(), [first.explorationId, second.explorationId])
	rmSync(join(workspace, 'cleanup.fail'))
	// The recovery lists both debts, then waits in the cleanup of the first.
	writeFileSync(join(workspace, 'cleanup.hold'), one.marker)
	const recovery = run('work', 'recover')
	await until(() => lines('holding.log').length > 0, 'The recovery did not start the first cleanup.')
	await ok('cleanup', second.explorationId)
	assert.deepEqual(lines('cleaned.log'), [two.marker])
	rmSync(join(workspace, 'cleanup.hold'))
	const recovered = await recovery
	assert.equal(recovered.code, 0, recovered.output)
	assert.deepEqual(recovered.body.cleanupFailures, [])
	assert.deepEqual(lines('cleaned.log'), [two.marker, one.marker])
	assert.deepEqual(await owed(), [])
})

test('A process that the prepare command leaves keeps the slot after the work ended, and the recovery ends it before the next grant — a prepare command whose background process changes the data of the next test.', async ({
	t,
}) => {
	const { workspace, ok, explore, claim, granted, opened, child } = await leased(t, reset)
	// A start recovers, so both tests start before the first prepare command.
	const first = await explore('p1')
	const second = await explore('p2')
	writeFileSync(join(workspace, 'prepare.detach'), '')
	await granted(await claim(first.workId))
	const left = child('prepare')
	assert.ok(alive(left), 'The prepare command left no process.')
	rmSync(join(workspace, 'prepare.detach'))
	// The bare calls do not recover, so the left process still lives.
	const store = opened()
	assert.equal(cancelWork(store, 'oracle', { workId: first.workId, reason: 'Wrong build.' }).status, 'completed')
	const token = await claim(second.workId)
	const waiting = requestLeases(store, 'ci', { token })
	assert.equal(waiting.data.lease, 'waiting', JSON.stringify(waiting))
	assert.deepEqual(waiting.data.waitsFor, [
		`Work ${first.workId} gave back a slot of shop/local, but its prepare command can still run: its processes are not proven gone. Run checkmate work recover.`,
	])
	assert.ok(alive(left), 'The left process ended without a recovery.')
	await ok('work', 'recover')
	assert.equal(alive(left), false, 'The recovery did not end the left process.')
	await granted(token)
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
})

test('A process that the cleanup command leaves is ended before the debt goes and before the next grant — a cleanup command whose background process erases the data of the next test.', async ({
	t,
}) => {
	const { workspace, ok, explore, claim, granted, owed, child } = await leased(t, [...reset, ...cleanup])
	writeFileSync(join(workspace, 'cleanup.fail'), '')
	const first = await explore('p1')
	await granted(await claim(first.workId))
	await ok('work', 'cancel', first.workId, '--reason', 'Wrong build.')
	assert.deepEqual(await owed(), [first.explorationId])
	rmSync(join(workspace, 'cleanup.fail'))
	writeFileSync(join(workspace, 'cleanup.detach'), '')
	const ran = await ok('cleanup', first.explorationId)
	assert.equal(ran.cleanup, 'ran')
	assert.equal(alive(child('cleanup')), false, 'The process that the cleanup command left still lives.')
	assert.deepEqual(await owed(), [])
	rmSync(join(workspace, 'cleanup.detach'))
	assert.deepEqual((await ok('work', 'recover')).cleanupFailures, [])
	const second = await explore('p2')
	await granted(await claim(second.workId))
	await ok('work', 'cancel', second.workId, '--reason', 'Done.')
})

test('A claim that gives its slot back and asks again gets new data: the cleanup of its first grant runs before the second prepare, and a failed cleanup keeps the slot from the same work — a regrant that prepares on top of data that was never cleaned.', async ({
	t,
}) => {
	const { workspace, ok, explore, claim, lease, granted, lines } = await leased(t, [...reset, ...cleanup])
	const work = await explore('p1')
	const token = await claim(work.workId)
	const first = await granted(token)
	await ok('lease', 'release', '--token', token)
	const second = await granted(token)
	assert.equal(second.marker, first.marker)
	assert.deepEqual(lines('hooks.log'), [
		`prepare ${first.marker}`,
		`cleanup ${first.marker}`,
		`prepare ${first.marker}`,
	])
	assert.deepEqual(
		(await ok('lease', 'list')).held.map((item: { workId: string; kind: string; holds: string }) => [
			item.workId,
			item.kind,
			item.holds,
		]),
		[[work.workId, 'slot', 'held']]
	)

	writeFileSync(join(workspace, 'cleanup.fail'), '')
	await ok('lease', 'release', '--token', token)
	const waiting = await lease(token)
	assert.equal(waiting.body.lease, 'waiting', waiting.output)
	assert.deepEqual(waiting.body.waitsFor, [
		`Work ${work.workId} gave back a slot of shop/local, but the cleanup of ${work.explorationId} is owed. Run checkmate work recover. If the cleanup command fails, correct it and run checkmate cleanup ${work.explorationId}, or drop the debt: checkmate cleanup ${work.explorationId} --forget.`,
	])
	assert.equal(lines('prepared.log').length, 2, 'The prepare command ran beside an owed cleanup.')
	await ok('cleanup', work.explorationId, '--forget')
	await granted(token)
	assert.equal(lines('prepared.log').length, 3)
	await ok('work', 'cancel', work.workId, '--reason', 'Done.')
})
