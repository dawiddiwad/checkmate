import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test, type TestContext } from '../context.ts'
import { actor, directory, json, plan, planRequest, store, target } from '../support.ts'
import { binary } from './packed-cli.ts'
import { openTest } from '../explorations.ts'
import { all, one, type Store } from '../../plugin/src/store.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
import type { Services } from '../../plugin/src/types.ts'
import { routeTokenPath, workspaceRouteToken } from '../../plugin/src/sessions.ts'
import { openPlan } from '../../plugin/src/plans.ts'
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

test('D9: the sample consumer delivers the awaited build of a plan in plan mode over HTTP, and core records the instance in the finish; a second build to the same instance redeploys it', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	openPlan(opened, actor, {
		planId: 'checkout',
		target: 'checkout-local@1',
		request: { ...planRequest(), mode: 'plan', build: 'b7' },
	})
	routes(opened, { factory: { consumer: 'external', name: 'ci' } })
	assert.equal(json(workspace, ['status', 'checkout']).body.state, 'needs_build')
	const ui = await startUi({ workspace, defaultActor: actor })
	t.after(() => ui.close())
	const deliver = async (build: string[]) => {
		const requested = json(workspace, ['factory', 'build', 'checkout', ...build])
		assert.equal(requested.code, 0, JSON.stringify(requested.body))
		const workId = requested.body.workId as string
		const host = spawn(
			process.execPath,
			[consumer, workspace, 'factory', 'ci', 'seven', 'web=http://127.0.0.1:9/b7'],
			{ stdio: ['ignore', 'pipe', 'pipe'] }
		)
		let stdout = ''
		let stderr = ''
		host.stdout.on('data', (chunk) => (stdout += chunk))
		host.stderr.on('data', (chunk) => (stderr += chunk))
		const [code] = await once(host, 'close')
		assert.equal(code, 0, stderr)
		assert.deepEqual(JSON.parse(stdout), { workId, claim: 1, state: 'result' })
		const shown = showWork(opened, workId).data as {
			state: string
			events: Array<{ step: string; detail: { completed: Record<string, unknown> } }>
		}
		assert.equal(shown.state, 'result')
		return { workId, completed: shown.events.find((event) => event.step === 'result')!.detail.completed }
	}
	const { workId, completed: first } = await deliver([])
	assert.equal(first.redeployed, false)
	const instance = one<{ body: string; operation_id: string }>(
		opened,
		"SELECT body, operation_id FROM instances WHERE target_id = 'checkout-local' AND instance_id = 'seven'"
	)!
	assert.equal(JSON.parse(instance.body).build, 'b7')
	const finish = one<{ command: string; actor: string; work_id: string }>(
		opened,
		'SELECT command, actor, work_id FROM operations WHERE id = ?',
		instance.operation_id
	)
	assert.deepEqual({ ...finish }, { command: 'work finish', actor: 'factory:ci', work_id: workId })
	const status = json(workspace, ['status', 'checkout']).body
	assert.deepEqual([status.state, status.waitsOn], ['needs_plan', 'qa'])

	// A second build goes to the same instance: the delivery redeploys it.
	const second = await deliver(['--build', 'b8'])
	assert.deepEqual(second.completed, {
		planId: 'checkout',
		targetId: 'checkout-local',
		build: 'b8',
		instanceId: 'seven',
		redeployed: true,
	})
	const instances = json(workspace, ['target', 'instance', 'list', 'checkout-local']).body.instances as Array<{
		instanceId: string
		build: string
		earlierBuilds: string[]
	}>
	assert.deepEqual(
		instances
			.filter((instance) => instance.instanceId === 'seven')
			.map((instance) => [instance.build, instance.earlierBuilds]),
		[['b8', ['b7']]]
	)
	assert.equal(
		all(opened, "SELECT 1 FROM instances WHERE target_id = 'checkout-local' AND instance_id != 'local'").length,
		1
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
	const token = claimed.body.data.token as string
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
	assert.equal(next.body.data.work?.workId, runnable, next.text)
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
	const external = { qa: { consumer: 'external' as const, name: 'qa' } }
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
	const reissued = bearer(workspace, 'qa')
	assert.notEqual(reissued.Authorization, qa.Authorization)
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
	const leasing = post(url, 'lease_resource', { token: claimed.body.data.token }, owner)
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
