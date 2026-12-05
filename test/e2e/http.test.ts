import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from '../context.ts'
import { actor, directory, store } from '../support.ts'
import { all, completed, one, write, type Store } from '../../plugin/src/store.ts'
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
}

// The `services` setting in the shape of the services design. The routes slice adds the command that saves it.
function routes(opened: Store, services: unknown) {
	write(opened, { actor, command: 'setting set', subject: 'services', input: services }, (operationId) => {
		opened.db
			.prepare('INSERT INTO workspace_settings (name, value, operation_id) VALUES (?, ?, ?)')
			.run('services', JSON.stringify(services), operationId)
		return { reply: completed('services'), subjects: ['settings'] }
	})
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
		JSON.stringify(services),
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

test('The HTTP binding takes only the token of the route that owns the work', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, {
		qa: { consumer: 'external', name: 'qa-bot' },
		types: { 'factory.sample': { consumer: 'external', name: 'dev-agents' } },
	})
	const qaWork = request(opened, 'qa.sample', 'SHOP-12')
	const factoryWork = request(opened, 'factory.sample', 'SHOP-13')
	const { url } = await served(t, workspace)
	const qa = bearer(workspace, 'qa')
	const dev = bearer(workspace, 'factory.sample')

	assert.equal((await post(url, 'next_work', {})).status, 403)
	assert.equal((await post(url, 'next_work', {}, { Authorization: `Bearer ${'0'.repeat(64)}` })).status, 403)
	assert.equal((await post(url, 'next_work', {}, { ...qa, Origin: url })).status, 403)
	assert.equal((await post(url, 'cancel_work', { workId: qaWork, reason: 'No.' }, qa)).status, 404)
	const unknown = await post(url, 'claim-work-2', {}, qa)
	assert.equal(unknown.status, 404)
	assert.match(unknown.text, /no work action claim-work-2 over HTTP/)

	assert.equal((await post(url, 'next_work', {}, qa)).body.data.work.workId, qaWork)
	assert.equal((await post(url, 'next_work', {}, dev)).body.data.work.workId, factoryWork)
	assert.equal((await post(url, 'next_work', { service: 'factory' }, qa)).body.data.work, null)

	const stolen = await post(url, 'claim_work', { workId: factoryWork, consumer: 'qa-bot' }, qa)
	assert.equal(stolen.body.status, 'rejected')
	assert.match(stolen.body.reasons.join(' '), /factory\.sample is not routed to qa\./)
	const named = await post(url, 'claim_work', { workId: qaWork, consumer: 'someone-else' }, qa)
	assert.equal(named.body.status, 'rejected')
	assert.match(named.body.reasons.join(' '), /claims as the external consumer qa-bot/)

	const claimed = await post(url, 'claim_work', { workId: factoryWork, consumer: 'dev-agents' }, dev)
	assert.equal(claimed.body.status, 'completed', claimed.text)
	const token = claimed.body.data.token as string
	const foreign = await post(url, 'report_work', { token, seq: 1 }, qa)
	assert.equal(foreign.body.status, 'rejected')
	const failed = await post(url, 'fail_work', { token, cause: 'refused', reasons: ['Out of scope.'] }, dev)
	assert.equal(failed.body.data.state, 'failed', failed.text)
	assert.equal(
		one<{ actor: string }>(opened, "SELECT actor FROM operations WHERE command = 'work fail'")!.actor,
		'factory:dev-agents'
	)
})

test('next_work over HTTP waits for a work that is requested during the wait', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, { qa: { consumer: 'external', name: 'qa-bot' } })
	const { url } = await served(t, workspace)
	const qa = bearer(workspace, 'qa')
	assert.equal((await post(url, 'next_work?wait=61', {}, qa)).body.status, 'rejected')
	const started = Date.now()
	const waiting = post(url, 'next_work?wait=5', {}, qa)
	await new Promise((resolve) => setTimeout(resolve, 700))
	const workId = request(opened, 'qa.sample', 'SHOP-12')
	const offered = await waiting
	assert.equal(offered.body.data.work.workId, workId)
	assert.deepEqual(offered.body.data.work.input, { n: 1 })
	assert.ok(Date.now() - started < 4000)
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
	assert.equal((await post(url, 'next_work', {}, qa)).body.data.work.workId, qaWork)
	assert.equal((await post(url, 'next_work', { service: 'factory' }, qa)).body.data.work, null)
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
	const external = { qa: { consumer: 'external', name: 'qa' } }
	routes(opened, external)
	const first = request(opened, 'qa.sample', 'SHOP-12')
	const second = request(opened, 'qa.sample', 'SHOP-13')
	const { url } = await served(t, workspace)
	const qa = bearer(workspace, 'qa')
	const claimed = await post(url, 'claim_work', { workId: first, consumer: 'qa' }, qa)
	assert.equal(claimed.body.status, 'completed', claimed.text)

	const rerouted = await rerouteWhileLocked(opened.path, { qa: { consumer: 'human' } }, 1000)
	const report = await post(url, 'report_work', { token: claimed.body.data.token, seq: 1 }, qa)
	await rerouted.committed
	assert.equal(report.body?.status, 'rejected', `${report.status} ${report.text}`)
	assert.match(report.body.reasons.join(' '), /qa\.sample is not routed to qa\./)
	assert.equal(one(opened, "SELECT 1 FROM work_events WHERE step = 'progress'"), undefined)

	routes(opened, external)
	const reroutedAgain = await rerouteWhileLocked(opened.path, { qa: { consumer: 'human' } }, 1000)
	const claim = await post(url, 'claim_work', { workId: second, consumer: 'qa' }, qa)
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

test('next_work over HTTP ends empty after its wait, on a client abort, and when the UI stops', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	routes(opened, { qa: { consumer: 'external', name: 'qa' } })
	const ui = await served(t, workspace)
	const qa = bearer(workspace, 'qa')
	const started = Date.now()
	const empty = await post(ui.url, 'next_work?wait=1', {}, qa)
	assert.equal(empty.body.status, 'completed')
	assert.equal(empty.body.data.work, null)
	assert.ok(Date.now() - started >= 1000)

	const abort = new AbortController()
	const aborted = fetch(`${ui.url}api/actions/next_work?wait=30`, {
		method: 'POST',
		headers: qa,
		body: '{}',
		signal: abort.signal,
	}).catch((error: Error) => error.name)
	await sleep(300)
	abort.abort()
	assert.equal(await aborted, 'AbortError')
	const workId = request(opened, 'qa.sample', 'SHOP-12')
	const quick = Date.now()
	assert.equal((await post(ui.url, 'next_work', {}, qa)).body.data.work.workId, workId)
	assert.ok(Date.now() - quick < 1000)

	rmSync(join(workspace, '.checkmate', 'routes'), { recursive: true })
	writeFileSync(join(workspace, '.checkmate', 'routes'), '')
	const broken = await post(ui.url, 'next_work', {}, qa)
	assert.equal(broken.status, 500)
	assert.match(broken.text, /could not read the route tokens/)
	rmSync(join(workspace, '.checkmate', 'routes'))

	const held = post(ui.url, 'next_work?wait=30', { service: 'factory' }, bearer(workspace, 'qa')).catch(
		() => 'closed'
	)
	await sleep(300)
	const stopping = Date.now()
	await ui.close()
	await held
	assert.ok(Date.now() - stopping < 3000)
})
