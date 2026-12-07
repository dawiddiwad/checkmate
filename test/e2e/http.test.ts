import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from '../context.ts'
import { actor, directory, plan, store, target } from '../support.ts'
import { binary, fixtureCommand } from './packed-cli.ts'
import { openTest } from '../explorations.ts'
import { all, one, type Store } from '../../plugin/src/store.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'
import { routeTokenPath, workspaceRouteToken } from '../../plugin/src/sessions.ts'
import { startUi } from '../../plugin/src/ui/server.ts'
import { requestWork, showWork, type WorkTypes } from '../../plugin/src/work.ts'

const consumer = fileURLToPath(new URL('http-consumer.mjs', import.meta.url))

const types: WorkTypes = {
	'qa.sample': {
		input: (value) => value,
		check: (_store, _work, reply) =>
			(reply as { done?: boolean } | null)?.done === true ? [] : ['The reply needs done: true.'],
	},
	'factory.sample': { input: (value) => value, check: () => [] },
	// A work that only its host session claims, as a test of a session is.
	'qa.hosted': {
		input: (value) => value,
		check: () => [],
		sessionOnly: (_store, work) => `Work ${work.workId} is the work of a host session.`,
	},
}

function routes(opened: Store, services: Partial<Services>) {
	saveServices(opened, actor, { ...defaultServices, ...services })
}

function request(opened: Store, type: string, subject: string) {
	const reply = requestWork(opened, actor, { type, subject, input: { n: 1 } }, types)
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return (reply.data.work as { workId: string }).workId
}

async function served(t: TestContext, workspace: string) {
	const ui = await startUi({ workspace, defaultActor: actor, workTypes: types })
	t.after(() => ui.close())
	return ui
}

function bearer(workspace: string, routeKey: string) {
	return { Authorization: `Bearer ${workspaceRouteToken(workspace, routeKey)}` }
}

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

// Another process holds the write lock, saves the services setting, and commits after a delay.
const settingWriter = `
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(process.argv[1])
db.exec('BEGIN IMMEDIATE')
console.log('locked')
setTimeout(() => {
	db.prepare("INSERT INTO workspace_settings (name, value, operation_id) SELECT 'services', ?, id FROM operations ORDER BY rowid DESC LIMIT 1").run(process.argv[2])
	db.exec('COMMIT')
}, Number(process.argv[3]))
`

async function rerouteWhileLocked(path: string, services: unknown, milliseconds: number) {
	const child = spawn(process.execPath, [
		'--input-type=module',
		'-e',
		settingWriter,
		path,
		JSON.stringify({ ...defaultServices, ...(services as Partial<Services>) }),
		String(milliseconds),
	])
	let stdout = ''
	child.stdout.on('data', (chunk) => (stdout += chunk))
	const closed = once(child, 'close')
	while (!stdout.includes('locked')) await once(child.stdout, 'data')
	return { committed: closed }
}

async function post(url: string, action: string, input: unknown, headers: Record<string, string> = {}) {
	const response = await fetch(`${url}api/actions/${action}`, {
		method: 'POST',
		headers: { 'Content-Type': 'application/json', ...headers },
		body: JSON.stringify(input),
	})
	const text = await response.text()
	return { status: response.status, text, body: response.status === 200 ? JSON.parse(text) : undefined }
}

test('A sample external consumer claims, reports, and finishes a work over HTTP', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, { types: { 'qa.sample': { consumer: 'external', name: 'ci-runner' } } })
	await served(t, workspace)
	const host = spawn(process.execPath, [consumer, workspace, 'qa.sample', 'ci-runner'], {
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	let stdout = ''
	let stderr = ''
	host.stdout.on('data', (chunk) => (stdout += chunk))
	host.stderr.on('data', (chunk) => (stderr += chunk))
	const exited = once(host, 'close')
	await new Promise((resolve) => setTimeout(resolve, 700))
	const workId = request(opened, 'qa.sample', 'SHOP-12')
	const [code] = await exited
	assert.equal(code, 0, stderr)
	assert.deepEqual(JSON.parse(stdout), { workId, claim: 1, state: 'result' })
	assert.equal(statSync(routeTokenPath(workspace, 'qa.sample')).mode & 0o777, 0o600)
	const shown = showWork(opened, workId)
	assert.deepEqual(
		(shown.data.events as Array<{ step: string; who: string }>).map((event) => [event.step, event.who]),
		[
			['requested', actor],
			['claimed', 'ci-runner'],
			['progress', 'ci-runner'],
			['result', 'ci-runner'],
		]
	)
	const operations = all<{ command: string; actor: string; work_id: string | null }>(
		opened,
		"SELECT command, actor, work_id FROM operations WHERE command LIKE 'work %' AND command != 'work request' ORDER BY rowid"
	)
	assert.deepEqual(
		operations.map((row) => [row.command, row.actor, row.work_id]),
		[
			['work claim', 'qa:ci-runner', null],
			['work report', 'qa:ci-runner', workId],
			['work finish', 'qa:ci-runner', workId],
		]
	)
	const token = workspaceRouteToken(workspace, 'qa.sample')
	assert.equal(
		one(opened, 'SELECT 1 FROM operations WHERE arguments LIKE ? OR response LIKE ?', `%${token}%`, `%${token}%`),
		undefined
	)
})

test('An external route asks for and gives back the leases of its claim over HTTP, and the token of another route is refused — a lease call that any route token can make.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	openTest(opened, 'checkout', 'x-1', 'b1')
	routes(opened, {
		types: {
			'qa.explore': { consumer: 'external', name: 'ci-runner' },
			'qa.sample': { consumer: 'external', name: 'other' },
		},
	})
	const requested = requestWork(opened, actor, {
		type: 'qa.explore',
		subject: 'checkout',
		input: { explorationId: 'x-1', build: 'b1', instance: 'local', level: 'smoke', testers: 1 },
	})
	assert.equal(requested.status, 'completed', requested.reasons.join(' '))
	const workId = (requested.data.work as { workId: string }).workId
	const { url } = await served(t, workspace)
	const owner = bearer(workspace, 'qa.explore')
	const claimed = await post(url, 'claim_work', { workId, consumer: 'ci-runner' }, owner)
	const token = claimed.body.token as string
	const foreign = await post(url, 'lease_resource', { token }, bearer(workspace, 'qa.sample'))
	assert.equal(foreign.body.status, 'rejected')
	assert.match(foreign.body.reasons.join(' '), /Work type qa.explore is not routed to qa.sample/)
	const leased = await post(url, 'lease_resource', { token }, owner)
	assert.equal(leased.body.status, 'completed', leased.text)
	assert.deepEqual(
		[leased.body.data.lease, leased.body.data.leases.map((lease: { kind: string }) => lease.kind)],
		['granted', ['slot']]
	)
	const released = await post(url, 'release_resource', { token }, owner)
	assert.deepEqual([released.body.data.released, released.body.data.recorded], [1, true])
	const operations = all<{ command: string; actor: string; work_id: string | null; status: string }>(
		opened,
		"SELECT command, actor, work_id, status FROM operations WHERE command LIKE 'lease %' ORDER BY rowid"
	)
	assert.deepEqual(
		operations.map((row) => [row.command, row.actor, row.work_id, row.status]),
		[
			['lease request', 'qa:other', null, 'rejected'],
			['lease request', 'qa:ci-runner', workId, 'completed'],
			['lease release', 'qa:ci-runner', workId, 'completed'],
		]
	)
})

test('next_work over HTTP skips a work that only its host session claims and gives the next runnable work, as checkmate work next does — an external consumer that sees no work behind a test of a session.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, { qa: { consumer: 'external', name: 'qa-bot' } })
	request(opened, 'qa.hosted', 'SHOP-20')
	const runnable = request(opened, 'qa.sample', 'SHOP-21')
	const { url } = await served(t, workspace)
	const next = await post(url, 'next_work', {}, bearer(workspace, 'qa'))
	assert.equal(next.body.work?.workId, runnable, next.text)
	const cli = fixtureCommand(workspace, { ...process.env, CHECKMATE_ACTOR: actor }, [
		'work',
		'next',
		'--type',
		'qa.sample',
	])
	assert.deepEqual(next.body.work, cli.work)
	assert.equal(next.body.data, undefined)
	const claim = await post(url, 'claim_work', { workId: runnable, consumer: 'qa-bot' }, bearer(workspace, 'qa'))
	assert.equal(claim.body.status, 'completed', claim.text)
	assert.equal(typeof claim.body.token, 'string', claim.text)
	assert.equal(claim.body.data, undefined)
})

test('Two external routes with one name have two tokens, and each sees only its own work', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, {
		qa: { consumer: 'external', name: 'bot' },
		types: { 'factory.sample': { consumer: 'external', name: 'bot' } },
	})
	const qaWork = request(opened, 'qa.sample', 'SHOP-12')
	const factoryWork = request(opened, 'factory.sample', 'SHOP-13')
	const { url } = await served(t, workspace)
	const qa = bearer(workspace, 'qa')
	const factory = bearer(workspace, 'factory.sample')
	assert.notEqual(qa.Authorization, factory.Authorization)
	assert.equal(existsSync(routeTokenPath(workspace, 'bot')), false)
	assert.equal((await post(url, 'next_work', {}, qa)).body.work.workId, qaWork)
	assert.equal((await post(url, 'next_work', { service: 'factory' }, qa)).body.work, null)
	const crossed = await post(url, 'claim_work', { workId: factoryWork, consumer: 'bot' }, qa)
	assert.equal(crossed.body.status, 'rejected', crossed.text)
	const own = await post(url, 'claim_work', { workId: factoryWork, consumer: 'bot' }, factory)
	assert.equal(own.body.status, 'completed', own.text)
})

test('A route that loses the work while its call waits for the write lock cannot claim it or report on it', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const external = { qa: { consumer: 'external' as const, name: 'qa' } }
	routes(opened, external)
	const first = request(opened, 'qa.sample', 'SHOP-12')
	const second = request(opened, 'qa.sample', 'SHOP-13')
	const { url } = await served(t, workspace)
	const qa = bearer(workspace, 'qa')
	const claimed = await post(url, 'claim_work', { workId: first, consumer: 'qa' }, qa)
	assert.equal(claimed.body.status, 'completed', claimed.text)

	const rerouted = await rerouteWhileLocked(opened.path, { qa: { consumer: 'external', name: 'renamed' } }, 1000)
	const report = await post(url, 'report_work', { token: claimed.body.token, seq: 1 }, qa)
	await rerouted.committed
	assert.equal(report.body?.status, 'rejected', `${report.status} ${report.text}`)
	assert.match(report.body.reasons.join(' '), /qa\.sample is not routed to qa\./)
	assert.equal(one(opened, "SELECT 1 FROM work_events WHERE step = 'progress'"), undefined)

	routes(opened, external)
	const reissued = bearer(workspace, 'qa')
	const reroutedAgain = await rerouteWhileLocked(opened.path, { qa: { consumer: 'human' } }, 1000)
	const claim = await post(url, 'claim_work', { workId: second, consumer: 'qa' }, reissued)
	await reroutedAgain.committed
	assert.equal(claim.body.status, 'rejected', claim.text)
	assert.equal(showWork(opened, second).data.state, 'requested')
})

test('A route token file that others can read is never used: the UI makes a new private token', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, {
		qa: { consumer: 'external', name: 'qa' },
		types: { 'factory.sample': { consumer: 'external', name: 'dev' } },
	})
	request(opened, 'qa.sample', 'SHOP-12')
	const exposed = 'a'.repeat(64)
	mkdirSync(join(workspace, '.checkmate', 'routes'), { recursive: true })
	writeFileSync(routeTokenPath(workspace, 'qa'), exposed)
	chmodSync(routeTokenPath(workspace, 'qa'), 0o644)
	writeFileSync(routeTokenPath(workspace, 'factory.sample'), 'not a token')
	chmodSync(routeTokenPath(workspace, 'factory.sample'), 0o666)
	const { url } = await served(t, workspace)
	assert.equal((await post(url, 'next_work', {}, { Authorization: `Bearer ${exposed}` })).status, 403)
	for (const key of ['qa', 'factory.sample'])
		assert.equal(statSync(routeTokenPath(workspace, key)).mode & 0o777, 0o600)
	assert.notEqual(workspaceRouteToken(workspace, 'qa'), exposed)
	assert.equal((await post(url, 'next_work', {}, bearer(workspace, 'qa'))).status, 200)
})

// The UI server of the packed command in its own process, so a command that stops it shows as a slow reply.
async function servedApart(t: TestContext, workspace: string) {
	const server = spawn(binary, ['ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	t.after(async () => {
		if (server.exitCode === null) server.kill('SIGTERM')
		await Promise.race([once(server, 'exit'), sleep(5000)])
	})
	const [data] = (await once(server.stdout, 'data')) as [Buffer]
	return JSON.parse(data.toString()).url as string
}

test('The UI server answers other calls while the prepare command of a lease_resource call runs, and the lease call then answers granted — a prepare command that stops the server.', async ({
	t,
}) => {
	const workspace = directory(t)
	writeFileSync(
		join(workspace, 'slow.mjs'),
		"import { appendFileSync } from 'node:fs'\nappendFileSync('slow.log', 'start\\n')\nsetTimeout(() => appendFileSync('slow.log', 'end\\n'), 3000)\n"
	)
	const log = () => (existsSync(join(workspace, 'slow.log')) ? readFileSync(join(workspace, 'slow.log'), 'utf8') : '')
	const opened = store(t, workspace)
	target(opened, { reset: { owner: 'checkmate', command: [process.execPath, 'slow.mjs'] } })
	plan(opened)
	openTest(opened, 'checkout', 'x-1', 'b1')
	routes(opened, { types: { 'qa.explore': { consumer: 'external', name: 'ci-runner' } } })
	const requested = requestWork(opened, actor, {
		type: 'qa.explore',
		subject: 'checkout',
		input: { explorationId: 'x-1', build: 'b1', instance: 'local', level: 'smoke', testers: 1 },
	})
	assert.equal(requested.status, 'completed', requested.reasons.join(' '))
	const workId = (requested.data.work as { workId: string }).workId
	const url = await servedApart(t, workspace)
	const owner = bearer(workspace, 'qa.explore')
	const claimed = await post(url, 'claim_work', { workId, consumer: 'ci-runner' }, owner)
	assert.equal(claimed.body.status, 'completed', claimed.text)
	const leasing = post(url, 'lease_resource', { token: claimed.body.token }, owner)
	const deadline = Date.now() + 15000
	while (!log().includes('start')) {
		assert.ok(Date.now() < deadline, 'The prepare command did not start.')
		await sleep(50)
	}
	const asked = Date.now()
	const next = await post(url, 'next_work', {}, owner)
	const seconds = (Date.now() - asked) / 1000
	assert.equal(next.body?.status, 'completed', next.text)
	assert.ok(seconds < 1.5, `next_work answered after ${seconds} s while the prepare command ran.`)
	assert.equal(log(), 'start\n', 'The prepare command ended before next_work answered.')
	const leased = await leasing
	assert.equal(leased.body.data.lease, 'granted', leased.text)
	assert.equal(log(), 'start\nend\n')
})

test('A prepare that ends after a same-key route rename returns no grant to the old route', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const gate = createServer()
	const entered = once(gate, 'request')
	gate.listen(0, '127.0.0.1')
	await once(gate, 'listening')
	t.after(() => {
		gate.closeAllConnections()
		gate.close()
	})
	const url = `http://127.0.0.1:${(gate.address() as AddressInfo).port}/`
	target(opened, {
		reset: {
			owner: 'checkmate',
			command: [process.execPath, '-e', `fetch(${JSON.stringify(url)}).then(r => r.text()).then(console.log)`],
		},
	})
	plan(opened)
	openTest(opened, 'checkout', 'x-1', 'b1')
	routes(opened, { types: { 'qa.explore': { consumer: 'external', name: 'ci' } } })
	const work = requestWork(opened, actor, {
		type: 'qa.explore',
		subject: 'checkout',
		input: { explorationId: 'x-1', build: 'b1', instance: 'local', level: 'smoke', testers: 1 },
	}).data.work as { workId: string }
	const ui = await served(t, workspace)
	const owner = bearer(workspace, 'qa.explore')
	const claim = await post(ui.url, 'claim_work', { workId: work.workId, consumer: 'ci' }, owner)
	assert.equal(claim.body.status, 'completed', claim.text)
	const leasing = post(ui.url, 'lease_resource', { token: claim.body.token }, owner)
	const [, response] = (await entered) as [unknown, ServerResponse]
	routes(opened, { types: { 'qa.explore': { consumer: 'external', name: 'renamed' } } })
	response.end('private prepare facts')
	const lease = await leasing
	assert.equal(lease.body.status, 'rejected', lease.text)
	assert.doesNotMatch(lease.text, /private prepare facts/)
})
