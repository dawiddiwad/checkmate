import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from '../context.ts'
import { directory } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fakeClaude } from '../claude.ts'
import { fixture } from '../fixture.ts'
import { closeStore, openStore, type Store } from '../../plugin/src/store.ts'
import { nextActions } from '../../plugin/src/agents.ts'
import { explorationState } from '../../plugin/src/explorers.ts'
import { saveWorkspaceHarness } from '../../plugin/src/settings.ts'
import { claimBuiltinWork, dispatchWork, nextWork, showWork, takeWork } from '../../plugin/src/work.ts'
import { claimTokenPath, keepClaimToken, sessionTokenPath } from '../../plugin/src/work-claims.ts'

type Row = Record<string, string | number | null>
type Action = { action: string; name: string; step: string; line: string; retryAfterSeconds?: number }

const rule = { text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }
const note = { kind: 'note', text: 'The quote page answered.' }
const question = { kind: 'question', id: 'Q1', question: 'Does the promotion replace the loyalty discount?' }
const prepareScript = `import { appendFileSync, existsSync } from 'node:fs'
if (existsSync('prepare.fail')) {
	console.error('The seed data did not load.')
	process.exit(3)
}
appendFileSync('prepared.log', process.env.CHECKMATE_MARKER + '\\n')
console.log('seeded ' + process.env.CHECKMATE_MARKER)
`
const cleanupScript = `import { appendFileSync } from 'node:fs'
appendFileSync('cleaned.log', process.env.CHECKMATE_MARKER + '\\n')
`

function command(workspace: string, env: NodeJS.ProcessEnv, args: string[]) {
	return new Promise<{ code: number | null; body: ReturnType<typeof JSON.parse>; output: string }>(
		(resolve, reject) => {
			const child = spawn(process.execPath, [binary, ...args, '--workspace', workspace, '--json'], {
				cwd: workspace,
				env,
				timeout: 70000,
			})
			child.stdin.end('')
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

function atTime<T>(now: Date, call: () => T) {
	const Real = Date
	const shift = now.getTime() - Real.now()
	globalThis.Date = class extends Real {
		constructor(...values: ConstructorParameters<DateConstructor>) {
			if (values.length) super(...values)
			else super(Real.now() + shift)
		}
		static now() {
			return Real.now() + shift
		}
	} as DateConstructor
	try {
		return call()
	} finally {
		globalThis.Date = Real
	}
}

function alive(pid: number) {
	try {
		process.kill(pid, 0)
		return true
	} catch {
		return false
	}
}

async function until(done: () => boolean | Promise<boolean>, message: string, milliseconds = 30000) {
	const deadline = Date.now() + milliseconds
	while (!(await done())) {
		assert.ok(Date.now() < deadline, message)
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
}

// A workspace with the target shop on a local fixture whose reset is a command. The test plays the host
// session: it calls the steps and writes the answer files of the agents.
async function session(t: TestContext) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	writeFileSync(join(workspace, 'prepare.mjs'), prepareScript)
	writeFileSync(join(workspace, 'cleanup.mjs'), cleanupScript)
	const app = await fixture()
	t.after(() => app.close())
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const outputs: string[] = []
	const run = async (...args: string[]) => {
		const result = await command(workspace, env, args)
		outputs.push(result.output)
		return result
	}
	const ok = async (...args: string[]) => {
		const result = await run(...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const query = async (sql: string) => (await ok('query', sql)).rows as Row[]
	await ok(
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--reset',
		`${process.execPath} prepare.mjs`,
		'--cleanup',
		`${process.execPath} cleanup.mjs`
	)
	const start = async (planId = 'cart', build = 'b1', level = 'smoke') =>
		(await ok(
			'test',
			planId,
			'--target',
			'shop',
			'--source',
			'ticket.md',
			'--build',
			build,
			'--level',
			level,
			'--session'
		)) as { explorationId: string; workId: string; recorded: boolean; runner: string | null }
	const folder = (id: string, ...names: string[]) => join(workspace, '.checkmate', 'work', id, ...names)
	// Carries out the actions of one explore next as the agents would, and records each step.
	const answer = async (id: string, actions: Action[], entries: unknown[] = [note]) => {
		await ok('explore', 'started', id, ...actions.map((action) => action.name))
		for (const action of actions) {
			if (action.name === 'rules') writeFileSync(folder(id, 'rules', 'answer.json'), JSON.stringify([rule]))
			if (action.step === 'test') writeFileSync(folder(id, action.name, 'report.md'), 'Nothing wrong.\n')
			if (action.step === 'follow')
				writeFileSync(folder(id, action.name, 'follow-up-report.md'), 'The answer holds.\n')
			if (action.step === 'record' || action.step === 'follow')
				writeFileSync(folder(id, action.name, 'entries.json'), JSON.stringify(entries))
			await ok('explore', 'done', id, action.name, action.step, '--agent', `${action.name}-agent`)
		}
	}
	// Runs the steps until explore next gives finished, and returns that reply.
	const drive = async (id: string, entries: unknown[] = [note]) => {
		for (let round = 0; round < 12; round++) {
			const next = await run('explore', 'next', id)
			const actions = next.body.actions as Action[] | undefined
			if (next.code !== 0 || actions?.[0]?.action === 'finished') return next
			assert.notEqual(actions?.[0]?.action, 'wait', next.output)
			await answer(id, actions!, entries)
		}
		throw Error(`Exploration ${id} did not finish.`)
	}
	const opened = () => {
		const store = openStore(workspace)
		t.after(() => {
			if (store.db.isOpen) closeStore(store)
		})
		return store
	}
	const lines = (name: string) =>
		existsSync(join(workspace, name)) ? readFileSync(join(workspace, name), 'utf8').trim().split('\n') : []
	const counts = async () =>
		(
			await query(
				"SELECT (SELECT count(*) FROM exploration_events) AS events, (SELECT count(*) FROM work_events) AS work, (SELECT count(*) FROM operations WHERE command != 'query') AS operations"
			)
		)[0]
	return { workspace, env, run, ok, query, start, answer, drive, folder, opened, lines, counts, outputs }
}

function claimedEvents(query: (sql: string) => Promise<Row[]>, workId: string) {
	return query(`SELECT who, detail FROM work_events WHERE work_id = '${workId}' AND step = 'claimed'`)
}

test('S1: a session start writes the qa.explore work in its start write, starts no runner, runs no prepare command, the built-in consumer refuses the work, an external or built-in claim is refused, and work next does not offer it; a second start returns the same work — a session test that no work records, or that the built-in runner runs again.', async ({
	t,
}) => {
	const { workspace, env, run, ok, query, start, lines, opened } = await session(t)
	const started = await start()
	assert.deepEqual([started.recorded, started.runner], [true, null])
	const [work] = await query('SELECT work_id, type, dedupe_key, body, operation_id FROM work')
	assert.deepEqual([work.work_id, work.type, work.dedupe_key], [started.workId, 'qa.explore', 'qa.explore:cart:b1'])
	const body = JSON.parse(String(work.body))
	assert.deepEqual([body.attempts, body.deadlineSeconds], [1, null])
	const [first] = await query(
		`SELECT operation_id FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'start'`
	)
	assert.equal(first.operation_id, work.operation_id, 'The work is not in the start write.')
	assert.deepEqual(lines('prepared.log'), [], 'The start ran the prepare command.')
	assert.equal(existsSync(join(workspace, '.checkmate', 'tmp', 'runners', `${started.workId}.0`)), false)
	const store = opened()
	assert.throws(() => claimBuiltinWork(store, started.workId), /waits for its host session/)
	assert.deepEqual(dispatchWork(store, env).started, [])
	// Only the session claims its work. An external or built-in consumer cannot, and work next does not offer it.
	for (const kind of ['external', 'builtin']) {
		const claimed = await run('work', 'claim', started.workId, '--consumer', 'robot', '--kind', kind)
		assert.equal(claimed.code, 1, claimed.output)
		assert.match(claimed.output, /Only that session claims it/)
	}
	assert.equal(nextWork(store, {}), null)
	assert.equal(showWork(store, started.workId).data.state, 'requested')
	const again = await start()
	assert.deepEqual(
		[again.workId, again.explorationId, again.recorded],
		[started.workId, started.explorationId, false]
	)
	assert.deepEqual((await ok('explore', 'status', started.explorationId)).workId, started.workId)
	assert.equal((await query('SELECT count(*) AS n FROM work'))[0].n, 1)
})

test('S2: the first step claims the work as a session of qa:claude, the token is in a private file of the session and in no reply, operation, or task file, two first steps at once give one claim and one owner mark, a lost token and a lost mark record are refused — a session that two claims serve, or a printed token.', async ({
	t,
}) => {
	const { workspace, run, query, start, outputs } = await session(t)
	const started = await start()
	const firsts = await Promise.all([
		run('explore', 'next', started.explorationId),
		run('explore', 'next', started.explorationId),
	])
	assert.ok(
		firsts.some((item) => item.code === 0),
		firsts.map((item) => item.output).join('\n')
	)
	const claims = await claimedEvents(query, started.workId)
	assert.equal(claims.length, 1)
	const detail = JSON.parse(String(claims[0].detail))
	assert.deepEqual(
		[claims[0].who, detail.kind, detail.consumer, detail.claimSeconds],
		['qa:claude', 'session', 'qa:claude', 28800]
	)
	const path = sessionTokenPath(workspace, started.workId)
	assert.equal(statSync(path).mode & 0o777, 0o600)
	const token = readFileSync(path, 'utf8').trim()
	assert.ok(token.length > 20)
	// The claim write made one record of the owner mark, so the two first steps gave one mark.
	const owned = join(workspace, '.checkmate', 'tmp', 'owned')
	assert.deepEqual(readdirSync(owned), [`${started.workId}.1`])
	const [kept] = await query(
		`SELECT (SELECT count(*) FROM operations WHERE instr(arguments, '${token}') OR instr(response, '${token}')) AS operations, (SELECT count(*) FROM work_events WHERE instr(detail, '${token}')) AS events`
	)
	assert.deepEqual(kept, { operations: 0, events: 0 })
	assert.ok(!outputs.some((output) => output.includes(token)), 'A reply has the token.')
	const files = readdirSync(join(workspace, '.checkmate', 'work'), { recursive: true, withFileTypes: true })
	for (const file of files.filter((item) => item.isFile()))
		assert.ok(
			!readFileSync(join(file.parentPath, file.name), 'utf8').includes(token),
			`${file.name} has the token.`
		)

	// A session that lost its token does not hold the claim. The refusal names the way out.
	rmSync(path)
	const lost = await run('explore', 'next', started.explorationId)
	assert.equal(lost.code, 1, lost.output)
	assert.match(lost.output, /claimed by qa:claude\. This session does not hold the claim\./)
	assert.match(lost.output, new RegExp(`checkmate explore stop ${started.explorationId}`))
	// A step that finds no record of the owner mark gives no action.
	writeFileSync(path, token, { mode: 0o600 })
	rmSync(join(owned, `${started.workId}.1`))
	const unmarked = await run('explore', 'next', started.explorationId)
	assert.equal(unmarked.code, 1, unmarked.output)
	assert.match(unmarked.output, /has no record of its processes/)
})

test('S3: each operation of the step calls, the lease request, and the finish has the work ID of the session work; only the end of the prepare and the bookkeeping of all work have none — a write of a session test that no claim covers.', async ({
	t,
}) => {
	const { ok, query, start, drive } = await session(t)
	const started = await start()
	const finished = await drive(started.explorationId)
	assert.equal(finished.code, 0, finished.output)
	assert.equal((await ok('explore', 'status', started.explorationId)).state, 'completed')
	const [claim] = await query(
		`SELECT rowid FROM operations WHERE command = 'work claim' AND status = 'completed' AND json_extract(arguments, '$.workId') = '${started.workId}'`
	)
	const after = await query(
		`SELECT command, work_id FROM operations WHERE rowid > ${claim.rowid} AND status != 'rejected' AND command != 'query' ORDER BY rowid`
	)
	const commands = new Set(after.map((row) => row.command))
	for (const name of [
		'explore next',
		'explore started',
		'explore done',
		'work report',
		'work finish',
		'lease request',
	])
		assert.ok(commands.has(name), `No ${name} after the claim.`)
	// The end of the prepare is stored with no guard by design: the slot must not wait on a claim that is
	// gone. The recovery before the lease and the cleanup after the end are bookkeeping of all work.
	const unguarded = ['lease prepare', 'work settle', 'lease cleanup']
	assert.deepEqual(
		after.filter((row) => row.work_id !== started.workId && !unguarded.includes(String(row.command))),
		[]
	)
	assert.deepEqual(
		after.filter((row) => row.command === 'lease request').map((row) => row.work_id),
		[started.workId]
	)
})

test('S4: a step from a process with the owner mark is refused and writes nothing; the first step after a clock expiry stores the expiry, ends the marked processes of its claim, and is refused; the first step after a work cancel forgets the token and is refused; later steps write nothing — a step that writes for a work that has ended, or an agent that acts as its host.', async ({
	t,
}) => {
	const { workspace, env, run, ok, start, counts, opened } = await session(t)
	const started = await start()
	const id = started.explorationId
	const first = await ok('explore', 'next', id)
	await ok('explore', 'started', id, first.actions[0].name)
	const before = await counts()
	const fromAgent = await command(workspace, { ...env, CHECKMATE_OWNER: 'a1b2c3' }, ['explore', 'next', id])
	assert.equal(fromAgent.code, 1, fromAgent.output)
	assert.match(fromAgent.output, /A process of a claim cannot run the steps of a session test/)
	assert.deepEqual(await counts(), before)

	const record = join(workspace, '.checkmate', 'tmp', 'owned', `${started.workId}.1`)
	const mark = JSON.parse(readFileSync(record, 'utf8')).owner as string
	const marked = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], {
		env: { ...env, CHECKMATE_OWNER: mark },
		stdio: 'ignore',
	})
	t.after(() => {
		if (marked.exitCode === null) marked.kill('SIGKILL')
	})
	await until(() => marked.pid !== undefined, 'The child did not start.')
	const store = opened()
	const later = new Date(Date.now() + 9 * 3600 * 1000)
	assert.throws(
		() => atTime(later, () => nextActions(store, 'oracle', id, {})),
		/expired: the claim of this session ended with no result/
	)
	const events = showWork(store, started.workId).data.events as Array<{ step: string }>
	assert.ok(
		events.some((event) => event.step === 'expired'),
		'The step did not store the expiry.'
	)
	assert.equal(explorationState(store, id), 'interrupted')
	await until(() => !alive(marked.pid!), 'The process with the mark of the expired claim is alive.')
	assert.equal(existsSync(sessionTokenPath(workspace, started.workId)), false, 'The token of the session stays.')
	const expired = await counts()
	const again = await run('explore', 'next', id)
	assert.equal(again.code, 1, again.output)
	assert.match(again.output, /expired: the claim of this session ended with no result/)
	assert.deepEqual(await counts(), expired)

	const other = await start('cart', 'b2')
	const next = await ok('explore', 'next', other.explorationId)
	await ok('explore', 'started', other.explorationId, next.actions[0].name)
	await ok('work', 'cancel', other.workId, '--reason', 'Wrong build.')
	const refused = await run('explore', 'next', other.explorationId)
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.output, /was stopped by oracle: Wrong build\./)
	assert.equal(existsSync(sessionTokenPath(workspace, other.workId)), false, 'The token of the session stays.')
	const cancelled = await counts()
	for (const step of [
		['explore', 'next', other.explorationId],
		['explore', 'done', other.explorationId, 'rules', 'rules', '--agent', 'rules-agent'],
		['explore', 'pause', other.explorationId, '--reason', 'Ask the oracle.'],
	]) {
		const result = await run(...step)
		assert.equal(result.code, 1, result.output)
		assert.match(result.output, /was stopped by oracle/)
	}
	assert.deepEqual(await counts(), cancelled)
})

test('S5: the prepare command runs once, at the grant in explore next; the cleanup runs after the work ends; while another work holds the slot explore next gives only wait; a refused lease fails the work and the exploration — a session test that resets the data of another test.', async ({
	t,
}) => {
	const { workspace, run, ok, start, answer, drive, lines } = await session(t)
	const first = await start('p1')
	const second = await start('p2')
	assert.deepEqual(lines('prepared.log'), [], 'A start ran the prepare command.')
	const granted = await ok('explore', 'next', first.explorationId)
	assert.equal(granted.actions[0].name, 'rules')
	const [marker] = lines('prepared.log')
	assert.match(marker, /^qa-/)
	const waiting = await ok('explore', 'next', second.explorationId)
	assert.deepEqual(waiting.actions, [{ action: 'wait', line: 'wait 5', retryAfterSeconds: 5 }])
	assert.deepEqual(waiting.reasons, [`Work ${first.workId} holds a slot of shop/local.`])
	assert.match(waiting.hint, new RegExp(`explore next ${second.explorationId} again after 5 seconds`))
	assert.equal(
		(
			await ok(
				'query',
				`SELECT count(*) AS n FROM exploration_events WHERE exploration_id = '${second.explorationId}' AND step = 'action'`
			)
		).rows[0].n,
		0
	)
	await answer(first.explorationId, granted.actions)
	assert.deepEqual(lines('prepared.log'), [marker], 'A later step ran the prepare command again.')
	assert.deepEqual(lines('cleaned.log'), [], 'The cleanup ran while the work was open.')
	const finished = await drive(first.explorationId)
	assert.equal(finished.code, 0, finished.output)
	assert.deepEqual(lines('prepared.log'), [marker])
	assert.deepEqual(lines('cleaned.log'), [marker], 'The cleanup did not run after the work ended.')

	writeFileSync(join(workspace, 'prepare.fail'), '')
	const refused = await run('explore', 'next', second.explorationId)
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.body.reasons.join(' '), /seed data did not load|prepare/i)
	const shown = await ok('work', 'show', second.workId)
	assert.deepEqual([shown.state, shown.events.at(-1).detail.cause], ['failed', 'resource_unavailable'])
	assert.equal((await ok('explore', 'status', second.explorationId)).state, 'failed')
})

test('S6: the exploration ends as its work ends, in one transaction: completed with done and result in one operation, failed with no record, stopped by explore stop, interrupted by an expired claim, and the same for a follow-up — an exploration that a session ends apart from its work.', async ({
	t,
}) => {
	const { run, ok, query, start, drive, opened } = await session(t)
	const ends = async (explorationId: string, workId: string, step: string) => {
		const [ended] = await query(
			`SELECT status, operation_id FROM exploration_events WHERE exploration_id = '${explorationId}' AND step = '${step}' ORDER BY rowid DESC LIMIT 1`
		)
		const [work] = await query(
			`SELECT step, operation_id FROM work_events WHERE work_id = '${workId}' ORDER BY rowid DESC LIMIT 1`
		)
		assert.equal(ended.operation_id, work.operation_id, `${step} and ${work.step} are two writes.`)
		return [ended.status, work.step]
	}
	const completed = await start('cart', 'b1')
	assert.equal((await drive(completed.explorationId, [question])).code, 0)
	assert.deepEqual(await ends(completed.explorationId, completed.workId, 'done'), ['completed', 'result'])
	assert.equal((await ok('explore', 'status', completed.explorationId)).state, 'completed')

	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	const follow = await ok('explore', 'follow', completed.explorationId)
	assert.equal(follow.recorded, true)
	assert.deepEqual(follow.next, [`checkmate explore next ${completed.explorationId}`])
	const [followWork] = await query(`SELECT type FROM work WHERE work_id = '${follow.workId}'`)
	assert.equal(followWork.type, 'qa.follow')
	assert.equal((await drive(completed.explorationId)).code, 0)
	assert.deepEqual(await ends(completed.explorationId, follow.workId, 'followed'), ['completed', 'result'])
	assert.equal((await ok('explore', 'status', completed.explorationId)).follow, 'completed')

	const failed = await start('cart', 'b2')
	assert.equal((await ok('explore', 'next', failed.explorationId)).actions[0].step, 'study')
	await ok('explore', 'started', failed.explorationId, 'a1')
	await ok('explore', 'done', failed.explorationId, 'a1', 'study', '--failed', 'Agent unavailable')
	const ended = await run('explore', 'next', failed.explorationId)
	assert.equal(ended.code, 1, ended.output)
	assert.deepEqual(ended.body.reasons, ['No explorer session was recorded.'])
	assert.deepEqual(await ends(failed.explorationId, failed.workId, 'done'), ['failed', 'failed'])
	assert.equal((await ok('work', 'show', failed.workId)).events.at(-1).detail.cause, 'agent_unavailable')
	assert.equal((await ok('explore', 'status', failed.explorationId)).state, 'failed')

	const stopped = await start('cart', 'b3')
	await ok('explore', 'next', stopped.explorationId)
	await ok('explore', 'stop', stopped.explorationId, '--reason', 'Wrong build.')
	assert.deepEqual(await ends(stopped.explorationId, stopped.workId, 'stop'), ['completed', 'cancelled'])
	assert.equal((await ok('explore', 'status', stopped.explorationId)).state, 'stopped')

	const expired = await start('cart', 'b4')
	await ok('explore', 'next', expired.explorationId)
	const store = opened()
	assert.throws(
		() =>
			atTime(new Date(Date.now() + 9 * 3600 * 1000), () =>
				nextActions(store, 'oracle', expired.explorationId, {})
			),
		/expired/
	)
	const [stored] = await query(
		`SELECT count(*) AS n FROM work_events WHERE work_id = '${expired.workId}' AND step = 'expired'`
	)
	assert.equal(stored.n, 1, 'The next call did not store the expiry.')
	assert.equal((await ok('explore', 'status', expired.explorationId)).state, 'interrupted')

	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The loyalty discount stays.',
		'--source',
		'oracle',
		'--rationale',
		'A later decision.'
	)
	const again = await ok('explore', 'follow', completed.explorationId)
	const next = await ok('explore', 'next', completed.explorationId)
	await ok('explore', 'started', completed.explorationId, 'a1')
	await ok('explore', 'done', completed.explorationId, 'a1', next.actions[0].step, '--failed', 'Agent unavailable')
	const unreached = await run('explore', 'next', completed.explorationId)
	assert.equal(unreached.code, 1, unreached.output)
	assert.deepEqual(unreached.body.reasons, ['No tester of the follow-up could be reached.'])
	assert.match(unreached.body.hint, /--session again/)
	assert.deepEqual(await ends(completed.explorationId, again.workId, 'followed'), ['failed', 'failed'])
})

test('S7: the tester task has the owner mark, its record exists before the first action; after a person takes the work over, the next session step is refused as claimed by that person, keeps the token of the person, and ends a child with the mark of its own claim, while a sibling without the mark and the host get no signal — a browser that a session tester leaves running, or a session that writes under the claim of a person.', async ({
	t,
}) => {
	const { workspace, env, run, ok, start, answer, folder, opened } = await session(t)
	const started = await start()
	const id = started.explorationId
	const first = await ok('explore', 'next', id)
	const record = join(workspace, '.checkmate', 'tmp', 'owned', `${started.workId}.1`)
	assert.ok(existsSync(record), 'No record of the claim before the first action.')
	const owner = JSON.parse(readFileSync(record, 'utf8')).owner as string
	await answer(id, first.actions)
	const study = await ok('explore', 'next', id)
	assert.equal(study.actions[0].step, 'study')
	await ok('explore', 'started', id, 'a1')
	const task = readFileSync(folder(id, 'a1', 'task-study.md'), 'utf8')
	const [, mark] = /export CHECKMATE_OWNER=([0-9a-f]+);/.exec(task) ?? []
	assert.equal(mark, owner)
	const sleeper = ['-e', 'setTimeout(() => {}, 60000)']
	const marked = spawn(process.execPath, sleeper, { env: { ...env, CHECKMATE_OWNER: mark }, stdio: 'ignore' })
	const sibling = spawn(process.execPath, sleeper, { env, stdio: 'ignore' })
	t.after(() => {
		for (const child of [marked, sibling]) if (child.exitCode === null) child.kill('SIGKILL')
	})
	let signalled = false
	const heard = () => (signalled = true)
	process.on('SIGTERM', heard)
	t.after(() => process.off('SIGTERM', heard))
	await until(() => marked.pid !== undefined && sibling.pid !== undefined, 'The children did not start.')

	// The work page takes the work over and keeps the token of the person in the claim file.
	const taken = takeWork(opened(), 'dawid', { workId: started.workId, over: 1 })
	const personToken = taken.data.token as string
	keepClaimToken(workspace, started.workId, personToken)
	const refused = await run('explore', 'done', id, 'a1', 'study', '--agent', 'a1-agent')
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.output, /claimed by dawid\. This session does not hold the claim\./)
	assert.match(refused.output, new RegExp(`checkmate explore stop ${id}`))
	await until(() => !alive(marked.pid!), 'The process with the mark is alive.')
	assert.equal(existsSync(record), false, 'The record of the claim stays.')
	assert.equal(existsSync(sessionTokenPath(workspace, started.workId)), false, 'The token of the session stays.')
	assert.equal(readFileSync(claimTokenPath(workspace, started.workId), 'utf8').trim(), personToken)
	assert.ok(alive(sibling.pid!), 'The sibling without the mark got a signal.')
	assert.equal(signalled, false, 'The host got a signal.')
	const [claim] = (await ok('work', 'show', started.workId)).events
		.filter((event: { step: string }) => event.step === 'claimed')
		.slice(-1)
	assert.equal(claim.who, 'dawid')
})

test('S8: the claim names the harness that runs — a process start with CHECKMATE_HARNESS=pi under a workspace setting of claude claims as qa:pi, and a session claims as qa:claude under a workspace setting of pi.', async ({
	t,
}) => {
	const { workspace, env, ok, query, start, opened } = await session(t)
	const host = fakeClaude(t, { rules: [rule], tester: '!sleep' }, 'pi')
	const store: Store = opened()
	saveWorkspaceHarness(store, 'oracle', 'pi')
	const hosted = await start()
	await ok('explore', 'next', hosted.explorationId)
	const [own] = await claimedEvents(query, hosted.workId)
	assert.equal(JSON.parse(String(own.detail)).consumer, 'qa:claude')

	saveWorkspaceHarness(store, 'oracle', 'claude')
	await ok('plan', 'open', 'quote', '--target', 'shop', '--objective', 'Test the quote.', '--source', 'ticket.md')
	const pi = { ...env, ...host.env, CHECKMATE_HARNESS: 'pi' }
	const result = await command(workspace, pi, [
		'explore',
		'start',
		'quote',
		'--build',
		'b1',
		'--level',
		'smoke',
		'--allow',
		'Read',
	])
	assert.equal(result.code, 0, result.output)
	const started = result.body as { workId: string; explorationId: string }
	await until(async () => (await claimedEvents(query, started.workId)).length > 0, 'The runner did not claim.')
	const [launch] = await query(
		`SELECT json_extract(detail, '$.context.harness') AS harness FROM exploration_events WHERE exploration_id = '${started.explorationId}' AND step = 'start'`
	)
	const [claimed] = await claimedEvents(query, started.workId)
	assert.deepEqual([launch.harness, JSON.parse(String(claimed.detail)).consumer], ['pi', 'qa:pi'])
	await ok('work', 'cancel', started.workId, '--reason', 'Done.')
	await ok('work', 'cancel', hosted.workId, '--reason', 'Done.')
})

test('S9: each task of an agent with a shell has the owner mark of the current claim, a follow-up task has the mark of the follow-up claim, and two steps done at once both reach the progress of the work — a tester of a follow-up that keeps the mark of an ended claim, or a step that the work never hears of.', async ({
	t,
}) => {
	const { workspace, run, ok, query, start, answer } = await session(t)
	const started = await start('cart', 'b1', 'normal')
	const id = started.explorationId
	const markOf = (workId: string) =>
		JSON.parse(readFileSync(join(workspace, '.checkmate', 'tmp', 'owned', `${workId}.1`), 'utf8')).owner as string
	const tasks = (actions: Array<Action & { prompt: string }>) =>
		actions
			.filter((action) => action.name !== 'rules' && action.name !== 'merge')
			.map((action) => readFileSync(join(workspace, /^Read (\S+) /.exec(action.prompt)![1]), 'utf8'))
	const marked = (text: string, mark: string) =>
		text.includes(`export CHECKMATE_OWNER=${mark};`) &&
		text.includes('This mark replaces each mark of an earlier task.')

	const rules = await ok('explore', 'next', id)
	await answer(id, rules.actions)
	const mark = markOf(started.workId)
	const study = await ok('explore', 'next', id)
	assert.deepEqual(
		study.actions.map((action: Action) => [action.name, action.step]),
		[
			['a1', 'study'],
			['a2', 'study'],
		]
	)
	for (const text of tasks(study.actions)) assert.ok(marked(text, mark), text)
	await ok('explore', 'started', id, 'a1', 'a2')
	const done = await Promise.all(
		['a1', 'a2'].map((name) => run('explore', 'done', id, name, 'study', '--agent', `${name}-agent`))
	)
	for (const item of done) assert.equal(item.code, 0, item.output)
	const turns = await query(
		`SELECT DISTINCT json_extract(value, '$.who') AS who FROM work_events, json_each(work_events.detail, '$.items') WHERE work_id = '${started.workId}' AND step = 'progress' AND json_extract(value, '$.step') = 'turn' ORDER BY who`
	)
	assert.deepEqual(
		turns.map((row) => row.who),
		['a1', 'a2'],
		'A step done at the same time is missing from the progress of the work.'
	)

	let checked = 0
	for (let round = 0; round < 12; round++) {
		const next = await ok('explore', 'next', id)
		if (next.actions[0].action === 'finished') break
		for (const text of tasks(next.actions)) {
			assert.ok(marked(text, mark), text)
			checked++
		}
		await answer(id, next.actions, [question])
	}
	assert.ok(checked >= 4, `Only ${checked} tasks of a tester were checked.`)

	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	const follow = await ok('explore', 'follow', id)
	const followed = await ok('explore', 'next', id)
	const followMark = markOf(follow.workId)
	assert.notEqual(followMark, mark)
	const texts = tasks(followed.actions)
	assert.ok(texts.length > 0, 'The follow-up gave no task of a tester.')
	for (const text of texts) {
		assert.ok(marked(text, followMark), text)
		assert.ok(!text.includes(mark), 'A follow-up task has the mark of the ended claim.')
	}
	await ok('work', 'cancel', follow.workId, '--reason', 'Done.')
})
