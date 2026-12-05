import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { statSync } from 'node:fs'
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
	return ui.url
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
	const host = spawn(process.execPath, [consumer, workspace, 'ci-runner'], { stdio: ['ignore', 'pipe', 'pipe'] })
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
	assert.equal(statSync(routeTokenPath(workspace, 'ci-runner')).mode & 0o777, 0o600)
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
	const token = workspaceRouteToken(workspace, 'ci-runner')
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
	const url = await served(t, workspace)
	const qa = { Authorization: `Bearer ${workspaceRouteToken(workspace, 'qa-bot')}` }
	const dev = { Authorization: `Bearer ${workspaceRouteToken(workspace, 'dev-agents')}` }

	assert.equal((await post(url, 'next_work', {})).status, 403)
	assert.equal((await post(url, 'next_work', {}, { Authorization: `Bearer ${'0'.repeat(64)}` })).status, 403)
	assert.equal((await post(url, 'next_work', {}, { ...qa, Origin: url })).status, 403)
	assert.equal((await post(url, 'cancel_work', { workId: qaWork, reason: 'No.' }, qa)).status, 404)

	assert.equal((await post(url, 'next_work', {}, qa)).body.data.work.workId, qaWork)
	assert.equal((await post(url, 'next_work', {}, dev)).body.data.work.workId, factoryWork)
	assert.equal((await post(url, 'next_work', { service: 'factory' }, qa)).body.data.work, null)

	const stolen = await post(url, 'claim_work', { workId: factoryWork, consumer: 'qa-bot' }, qa)
	assert.equal(stolen.body.status, 'rejected')
	assert.match(stolen.body.reasons.join(' '), /factory\.sample is not routed to qa-bot/)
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
	const url = await served(t, workspace)
	const qa = { Authorization: `Bearer ${workspaceRouteToken(workspace, 'qa-bot')}` }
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
