import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { DatabaseSync } from 'node:sqlite'
import { test, type TestContext } from '../context.ts'
import { actor, cli, directory, json, profile, store } from '../support.ts'
import { binary } from './packed-cli.ts'
import { all, canonical, one, ulid, type Store } from '../../plugin/src/store.ts'
import { openTarget } from '../../plugin/src/targets.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
import {
	cancelWork,
	claimWork,
	failWork,
	finishWork,
	liveClaim,
	reportWork,
	requestWork,
	showWork,
	type WorkTypes,
} from '../../plugin/src/work.ts'

const types: WorkTypes = {
	'qa.sample': {
		input: (value) => value,
		check: (_store, _work, reply) =>
			(reply as { done?: boolean } | null)?.done === true ? [] : ['The reply needs done: true.'],
		complete: (store, work, _reply, operationId) => {
			store.db
				.prepare('INSERT INTO workspace_settings (name, value, operation_id) VALUES (?, ?, ?)')
				.run('sample.completed', work.workId, operationId)
			return { marker: work.workId }
		},
	},
}

function workStore(t: TestContext, workspace?: string) {
	const opened = store(t, workspace)
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'external', name: 'bot-a' } })
	return opened
}

function request(opened: Store, fields: Record<string, unknown> = {}) {
	const reply = requestWork(
		opened,
		actor,
		{ type: 'qa.sample', subject: 'SHOP-12', input: { n: 1 }, ...fields },
		types
	)
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return reply.data.work as { workId: string; requestedAt: string }
}

function claim(opened: Store, workId: string, fields: Record<string, unknown> = {}) {
	const reply = claimWork(opened, actor, { workId, consumer: 'bot-a', ...fields })
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return reply.data as { token: string; claim: number; expiresAt: string }
}

function steps(opened: Store, workId: string) {
	return all<{ step: string }>(opened, 'SELECT step FROM work_events WHERE work_id = ? ORDER BY rowid', workId).map(
		(row) => row.step
	)
}

function count(opened: Store, table: string) {
	return one<{ n: number }>(opened, `SELECT count(*) AS n FROM ${table}`)!.n
}

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function later(at: string, milliseconds: number) {
	return new Date(Date.parse(at) + milliseconds)
}

function packedCli(workspace: string, args: string[], env: Record<string, string> = {}) {
	const child = spawn(process.execPath, [binary, ...args, '--workspace', workspace, '--json'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, ...env },
	})
	let stdout = ''
	child.stdout.on('data', (chunk) => (stdout += chunk))
	const closed = once(child, 'close').then(([code]) => ({ code: code as number, body: JSON.parse(stdout) }))
	return { child, closed }
}

const lockHolder = `
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(process.argv[1])
db.exec('BEGIN IMMEDIATE')
console.log('locked')
setTimeout(() => {
	console.log(String(Date.now()))
	db.exec('ROLLBACK')
}, Number(process.argv[2]))
`

async function holdLock(path: string, milliseconds: number) {
	const child = spawn(process.execPath, ['--input-type=module', '-e', lockHolder, path, String(milliseconds)])
	let stdout = ''
	child.stdout.on('data', (chunk) => (stdout += chunk))
	while (!stdout.includes('locked')) await once(child.stdout, 'data')
	return async () => {
		await once(child, 'close')
		return Number(stdout.trim().split('\n').at(-1))
	}
}

test('Request a work: the envelope and its requested event are stored, and a dedupe key returns the open work', async ({
	t,
}) => {
	const opened = workStore(t)
	const first = request(opened, { dedupeKey: 'sample:SHOP-12', deadlineSeconds: 600 })
	const row = one<{ type: string; subject: string; dedupe_key: string; body: string }>(
		opened,
		'SELECT type, subject, dedupe_key, body FROM work WHERE work_id = ?',
		first.workId
	)!
	assert.deepEqual(
		{ type: row.type, subject: row.subject, dedupeKey: row.dedupe_key },
		{ type: 'qa.sample', subject: 'SHOP-12', dedupeKey: 'sample:SHOP-12' }
	)
	assert.deepEqual(JSON.parse(row.body), {
		workId: first.workId,
		type: 'qa.sample',
		subject: 'SHOP-12',
		input: { n: 1 },
		cause: null,
		dedupeKey: 'sample:SHOP-12',
		requestedBy: actor,
		requestedAt: first.requestedAt,
		deadlineSeconds: 600,
		attempts: 2,
	})
	assert.deepEqual(
		all<object>(opened, 'SELECT step, who, status FROM work_events WHERE work_id = ?', first.workId).map(
			(event) => ({ ...event })
		),
		[{ step: 'requested', who: actor, status: 'open' }]
	)
	const again = requestWork(
		opened,
		actor,
		{ type: 'qa.sample', subject: 'SHOP-12', input: { n: 2 }, dedupeKey: 'sample:SHOP-12' },
		types
	)
	assert.equal(again.data.recorded, false)
	assert.equal((again.data.work as { workId: string }).workId, first.workId)
	assert.equal(count(opened, 'work'), 1)
	assert.equal(count(opened, 'work_events'), 1)
	assert.equal(cancelWork(opened, actor, { workId: first.workId, reason: 'Not needed.' }).status, 'completed')
	const next = request(opened, { dedupeKey: 'sample:SHOP-12', cause: first.workId })
	assert.notEqual(next.workId, first.workId)
	assert.equal(count(opened, 'work'), 2)
	assert.throws(
		() => requestWork(opened, actor, { type: 'qa.unknown', subject: 'SHOP-12', input: {} }, types),
		/Work type qa\.unknown is not known\./
	)
	assert.throws(
		() => requestWork(opened, actor, { type: 'Sample', subject: 'SHOP-12', input: {} }, types),
		/Invalid work type: Sample/
	)
	assert.throws(
		() => requestWork(opened, actor, { type: 'qa.sample', subject: 'SHOP-12', input: {}, attempts: 11 }, types),
		/attempts must be/
	)
	assert.equal(count(opened, 'work'), 2)
})

test('Claim a work from two processes at once: exactly one consumer wins', async ({ t }) => {
	const workspace = directory(t)
	const opened = workStore(t, workspace)
	const { workId } = request(opened)
	const contender = async (consumer: string) => {
		const child = spawn(
			process.execPath,
			[binary, 'work', 'claim', workId, '--consumer', consumer, '--workspace', workspace, '--json'],
			{ cwd: workspace, env: { ...process.env, CHECKMATE_ACTOR: consumer } }
		)
		let stdout = ''
		child.stdout.on('data', (chunk) => (stdout += chunk))
		const [code] = await once(child, 'close')
		return { code: code as number, body: JSON.parse(stdout) }
	}
	const results = await Promise.all([contender('bot-a'), contender('bot-b')])
	const winners = results.filter((result) => result.code === 0)
	const losers = results.filter((result) => result.code !== 0)
	assert.equal(winners.length, 1, JSON.stringify(results))
	assert.equal(losers.length, 1)
	assert.match(winners[0].body.token, /^[A-Za-z0-9_-]{32}$/)
	assert.equal(losers[0].body.status, 'rejected')
	assert.ok(losers[0].body.reasons.some((reason: string) => /is claimed by bot-/.test(reason)))
	assert.deepEqual(steps(opened, workId), ['requested', 'claimed'])
	const holder = showWork(opened, workId).data.claim as { consumer: string }
	assert.throws(
		() => claimWork(opened, actor, { workId, consumer: 'bot-c' }),
		new RegExp(`claimed by ${holder.consumer}`)
	)
	assert.deepEqual(steps(opened, workId), ['requested', 'claimed'])
})

function progressEvents(opened: Store) {
	return all<{ who: string; status: string; detail: string }>(
		opened,
		"SELECT who, status, detail FROM work_events WHERE step = 'progress' ORDER BY rowid"
	).map((row) => ({ who: row.who, status: row.status, detail: JSON.parse(row.detail) }))
}

test('A progress report is one event: it renews the claim, a repeated seq is ignored, and activity is throttled', async ({
	t,
}) => {
	const opened = workStore(t)
	const { workId } = request(opened)
	const held = claim(opened, workId, { claimSeconds: 2 })
	await sleep(1000)
	const report = reportWork(opened, actor, {
		token: held.token,
		seq: 1,
		items: [
			{ kind: 'step', step: 'study', status: 'started' },
			{ kind: 'activity', text: 'Reading the plan.' },
			{ kind: 'activity', text: 'Reading the plan again.' },
			{ kind: 'activity', who: 'tester-2', text: 'Opening the page.' },
		],
	})
	assert.equal(report.data.recorded, true)
	assert.ok(Date.parse(report.data.expiresAt as string) > Date.parse(held.expiresAt))
	const kept = [
		{ kind: 'step', step: 'study', status: 'started' },
		{ kind: 'activity', text: 'Reading the plan.' },
		{ kind: 'activity', who: 'tester-2', text: 'Opening the page.' },
	]
	assert.deepEqual(report.data.items, kept)
	assert.deepEqual(progressEvents(opened), [
		{
			who: 'bot-a',
			status: 'reported',
			detail: { claim: 1, seq: 1, expiresAt: report.data.expiresAt, items: kept },
		},
	])
	assert.equal(showWork(opened, workId, later(held.expiresAt, 500)).data.state, 'claimed')
	const repeated = reportWork(opened, actor, {
		token: held.token,
		seq: 1,
		items: [{ kind: 'activity', text: 'Again.' }],
	})
	assert.equal(repeated.data.recorded, false)
	assert.equal(repeated.data.expiresAt, report.data.expiresAt)
	assert.equal(progressEvents(opened).length, 1)
	const throttled = reportWork(opened, actor, {
		token: held.token,
		seq: 2,
		items: [
			{ kind: 'activity', text: 'Too soon.' },
			{ kind: 'activity', who: 'tester-2', text: 'Too soon too.' },
		],
	})
	assert.equal(throttled.data.recorded, true)
	assert.deepEqual(throttled.data.items, [])
	const empty = reportWork(opened, actor, { token: held.token, seq: 3 })
	assert.deepEqual(empty.data.items, [])
	assert.deepEqual(
		progressEvents(opened).map((event) => [event.detail.seq, event.detail.items.length]),
		[
			[1, 3],
			[2, 0],
			[3, 0],
		]
	)
})

test('A process item needs a built-in consumer', async ({ t }) => {
	const opened = workStore(t)
	const external = claim(opened, request(opened).workId)
	assert.throws(
		() =>
			reportWork(opened, actor, {
				token: external.token,
				seq: 1,
				items: [
					{ kind: 'step', step: 'study', status: 'started' },
					{ kind: 'process', pid: 42, born: '2026-12-05T10:00:00.000Z' },
				],
			}),
		/A process item needs a built-in consumer\./
	)
	assert.deepEqual(progressEvents(opened), [])
	const builtinWork = request(opened, { subject: 'SHOP-13' }).workId
	saveServices(opened, actor, defaultServices)
	const builtin = claim(opened, builtinWork, { kind: 'builtin' })
	const item = { kind: 'process' as const, pid: 42, born: '2026-12-05T10:00:00.000Z' }
	const stored = reportWork(opened, actor, { token: builtin.token, seq: 1, items: [item] })
	assert.deepEqual(stored.data.items, [item])
	assert.deepEqual(
		progressEvents(opened).map((event) => event.detail.items),
		[[item]]
	)
})

test('Finish a work once: a failed check leaves the claim open, and a repeat returns the stored reply', async ({
	t,
}) => {
	const opened = workStore(t)
	const { workId } = request(opened)
	const held = claim(opened, workId)
	const before = count(opened, 'work_events')
	const refused = finishWork(opened, actor, { token: held.token, reply: { done: false } }, types)
	assert.equal(refused.status, 'rejected')
	assert.deepEqual(refused.reasons, ['The reply needs done: true.'])
	assert.equal(count(opened, 'work_events'), before)
	assert.equal(liveClaim(opened, held.token).body.workId, workId)
	const finished = finishWork(opened, actor, { token: held.token, reply: { done: true } }, types)
	assert.equal(finished.status, 'completed')
	assert.deepEqual(finished.data, {
		workId,
		type: 'qa.sample',
		subject: 'SHOP-12',
		state: 'result',
		reply: { done: true },
		completed: { marker: workId },
		recorded: true,
	})
	const result = one<{ operation_id: string }>(opened, "SELECT operation_id FROM work_events WHERE step = 'result'")!
	const marker = one<{ value: string; operation_id: string }>(
		opened,
		"SELECT value, operation_id FROM workspace_settings WHERE name = 'sample.completed'"
	)!
	assert.deepEqual({ ...marker }, { value: workId, operation_id: result.operation_id })
	const repeated = finishWork(opened, actor, { token: held.token, reply: { done: true } }, types)
	assert.deepEqual(repeated.data, { ...finished.data, recorded: false })
	assert.equal(one<{ n: number }>(opened, "SELECT count(*) AS n FROM work_events WHERE step = 'result'")!.n, 1)

	const other = request(opened, { subject: 'SHOP-13' })
	const old = claim(opened, other.workId, { claimSeconds: 1 })
	await sleep(1100)
	claim(opened, other.workId, { consumer: 'bot-b' })
	assert.throws(
		() => finishWork(opened, actor, { token: old.token, reply: { done: true } }, types),
		/another claim holds the work/
	)
})

test('The claim token is in no operation and no work event', async ({ t }) => {
	const workspace = directory(t)
	const opened = workStore(t, workspace)
	const first = request(opened)
	const claimed = json(workspace, ['work', 'claim', first.workId, '--consumer', 'bot-a'])
	assert.equal(claimed.code, 0)
	const token = claimed.body.token as string
	assert.equal(cli(workspace, ['work', 'report', '--token', token, '--seq', '1']).code, 0)
	assert.equal(cli(workspace, ['work', 'report', '--seq', '2'], undefined, { CHECKMATE_WORK: token }).code, 0)
	assert.equal(finishWork(opened, actor, { token, reply: { done: false } }, types).status, 'rejected')
	finishWork(opened, actor, { token, reply: { done: true } }, types)
	const second = request(opened, { subject: 'SHOP-13' })
	const other = claim(opened, second.workId)
	failWork(opened, actor, { token: other.token, cause: 'refused', reasons: ['No.'] })
	for (const secret of [token, other.token]) {
		assert.equal(
			one<{ n: number }>(
				opened,
				'SELECT count(*) AS n FROM operations WHERE instr(arguments, ?) OR instr(response, ?)',
				secret,
				secret
			)!.n,
			0
		)
		assert.equal(
			one<{ n: number }>(opened, 'SELECT count(*) AS n FROM work_events WHERE instr(detail, ?)', secret)!.n,
			0
		)
	}
	assert.ok(count(opened, 'operations') >= 6)
})

test('A report that waits for the write lock checks the claim at the time it gets the lock', async ({ t }) => {
	const workspace = directory(t)
	const opened = workStore(t, workspace)
	const { workId } = request(opened)
	const held = claim(opened, workId, { claimSeconds: 3 })
	const report = packedCli(workspace, ['work', 'report', '--token', held.token, '--seq', '1', '--items'])
	await sleep(1000)
	const holder = new DatabaseSync(opened.path)
	holder.exec('BEGIN IMMEDIATE')
	report.child.stdin.end('[]')
	await sleep(Date.parse(held.expiresAt) + 500 - Date.now())
	holder.exec('ROLLBACK')
	holder.close()
	const { code, body } = await report.closed
	assert.equal(code, 1, JSON.stringify(body))
	assert.ok(
		body.reasons.some((reason: string) => /is not live/.test(reason)),
		JSON.stringify(body)
	)
	assert.equal(one(opened, "SELECT 1 FROM work_events WHERE step = 'progress'"), undefined)
})

test('A claim that waits for the write lock gets its full time from when it gets the lock', async ({ t }) => {
	const opened = workStore(t)
	const { workId } = request(opened)
	const released = await holdLock(opened.path, 1500)
	const { expiresAt } = claim(opened, workId, { consumer: 'c', claimSeconds: 2 })
	const releaseTime = await released()
	assert.ok(
		Date.parse(expiresAt) >= releaseTime + 2000 - 100,
		`expiresAt ${expiresAt} is before ${new Date(releaseTime + 2000).toISOString()}`
	)
})

test('A write under CHECKMATE_WORK is refused when the work is cancelled while it waits for the lock', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = workStore(t, workspace)
	const shop = profile()
	openTarget(opened, actor, {
		targetId: shop.targetId,
		entryPoints: shop.entryPoints,
		capabilities: shop.capabilities,
		allowedOperations: shop.allowedOperations,
	})
	const workId = requestWork(opened, actor, {
		type: 'qa.setup',
		subject: shop.targetId,
		input: { targetId: shop.targetId },
	}).subject
	const held = claim(opened, workId)
	const save = packedCli(workspace, ['target', 'save', shop.targetId], { CHECKMATE_WORK: held.token })
	await sleep(1000)
	const holder = new DatabaseSync(opened.path)
	holder.exec('BEGIN IMMEDIATE')
	save.child.stdin.end(JSON.stringify(shop))
	await sleep(1000)
	const operationId = ulid()
	const at = new Date().toISOString()
	holder
		.prepare(
			'INSERT INTO operations (id, at, actor, command, arguments, status, response, subjects, via, work_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)'
		)
		.run(
			operationId,
			at,
			actor,
			'work cancel',
			canonical({ workId, reason: 'test' }),
			'completed',
			canonical({ status: 'completed', subject: workId, reasons: [], data: {} }),
			canonical([workId])
		)
	holder
		.prepare(
			'INSERT INTO work_events (work_id, at, step, who, status, detail, operation_id) VALUES (?, ?, ?, ?, ?, ?, ?)'
		)
		.run(workId, at, 'cancelled', actor, 'stopped', canonical({ reason: 'test', claim: 1 }), operationId)
	holder.exec('COMMIT')
	holder.close()
	const { code, body } = await save.closed
	assert.equal(code, 1, JSON.stringify(body))
	assert.ok(
		body.reasons.some((reason: string) => /is not live: cancelled/.test(reason)),
		JSON.stringify(body)
	)
	assert.equal(one(opened, 'SELECT 1 FROM profiles WHERE target_id = ?', shop.targetId), undefined)
	assert.equal(
		one<{ n: number }>(
			opened,
			"SELECT count(*) AS n FROM operations WHERE work_id = ? AND status = 'completed'",
			workId
		)!.n,
		0
	)
	assert.equal(
		one<{ work_id: string | null }>(opened, "SELECT work_id FROM operations WHERE command = 'target save'")!
			.work_id,
		null
	)
})
