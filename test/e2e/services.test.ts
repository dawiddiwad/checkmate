import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import type { Browser } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { routeTokenPath } from '../../plugin/src/sessions.ts'
import { startUi as startSourceUi } from '../../plugin/src/ui/server.ts'
import { join, resolve as resolvePath } from 'node:path'
import { actor, directory, endProcessesIn, store } from '../support.ts'
import { binary } from './packed-cli.ts'
import { all, closeStore, openStore, type Store } from '../../plugin/src/store.ts'
import {
	aiOracleDisclaimer,
	defaultServices,
	routeOf,
	saveServices,
	servicesSetting,
} from '../../plugin/src/settings.ts'
import {
	cancelWork,
	claimBuiltinWork,
	claimWork,
	dispatchWork,
	finishWork,
	requestWork,
	runWork,
	settleWork,
	showWork,
	type WorkTypes,
} from '../../plugin/src/work.ts'
import type { Services } from '../../plugin/src/types.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

const sample = { input: (value: unknown) => value, check: () => [] }
const types: WorkTypes = {
	'qa.sample': sample,
	'factory.sample': sample,
	'oracle.answer': sample,
	'oracle.approve': sample,
	'assistant.sample': sample,
}

function refusalOf(action: () => unknown) {
	try {
		action()
	} catch (error) {
		return (error as Error).message
	}
	assert.fail('The action was not refused')
}

function expiredClaim(opened: Store) {
	saveServices(opened, actor, services({ qa: { consumer: 'external', name: 'bot' } }))
	const workId = request(opened, 'qa.sample')
	claimWork(opened, actor, { workId, consumer: 'bot', claimSeconds: 1 })
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	return workId
}

const requeuedSteps = ['requested:tester', 'claimed:bot', 'requeued:null', 'claimed:qa:claude', 'failed:qa:claude']

function services(change: Partial<Services>): Services {
	return { ...defaultServices, ...change }
}

function request(opened: Store, type: string, subject = 'SHOP-12') {
	const reply = requestWork(opened, actor, { type, subject, input: {} }, types)
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
	return reply.subject
}

function steps(opened: Store, workId: string) {
	return all<{ step: string; who: string | null }>(
		opened,
		'SELECT step, who FROM work_events WHERE work_id = ? ORDER BY rowid',
		workId
	).map((row) => `${row.step}:${row.who}`)
}

async function settled(workspace: string, workId: string) {
	const until = Date.now() + 20_000
	for (;;) {
		const opened = openStore(workspace)
		try {
			const shown = showWork(opened, workId)
			if (['result', 'failed', 'expired', 'cancelled'].includes(shown.data.state as string)) return shown.data
		} finally {
			closeStore(opened)
		}
		assert.ok(Date.now() < until, `Work ${workId} did not finish`)
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
}

test('Route lookup: a type route wins, guarded oracle types stay with a person, and the claim time comes from the service', async ({
	t,
}) => {
	const opened = store(t)
	assert.deepEqual(servicesSetting(opened), defaultServices)
	assert.deepEqual(routeOf(opened, 'qa.explore'), {
		key: 'qa',
		consumer: 'builtin',
		harness: 'claude',
		claimSeconds: 120,
	})
	assert.deepEqual(routeOf(opened, 'factory.fix'), { key: 'factory', consumer: 'human', claimSeconds: 120 })
	assert.deepEqual(routeOf(opened, 'oracle.answer'), { key: 'oracle', consumer: 'human', claimSeconds: 120 })
	assert.equal(
		refusalOf(() => routeOf(opened, 'assistant.turn')),
		'assistant.turn has no route. Core owns the assistant.'
	)

	saveServices(
		opened,
		actor,
		services({
			qa: { consumer: 'builtin', harness: 'pi', claimSeconds: 300 },
			factory: { consumer: 'human', claimSeconds: 28800 },
			oracle: { consumer: 'external', name: 'decider' },
			types: {
				'qa.execute': { consumer: 'external', name: 'ci-runner' },
				'oracle.accept': { consumer: 'human' },
				'oracle.triage': { consumer: 'builtin', confirmed: 'ai-oracle' },
			},
		})
	)
	assert.deepEqual(routeOf(opened, 'qa.explore'), {
		key: 'qa',
		consumer: 'builtin',
		harness: 'pi',
		claimSeconds: 300,
	})
	assert.deepEqual(routeOf(opened, 'qa.execute'), {
		key: 'qa.execute',
		consumer: 'external',
		name: 'ci-runner',
		claimSeconds: 300,
	})
	assert.deepEqual(routeOf(opened, 'oracle.answer'), {
		key: 'oracle',
		consumer: 'external',
		name: 'decider',
		claimSeconds: 120,
	})
	assert.deepEqual(routeOf(opened, 'oracle.approve'), { key: 'oracle.approve', consumer: 'human', claimSeconds: 120 })
	assert.deepEqual(routeOf(opened, 'oracle.triage'), {
		key: 'oracle.triage',
		consumer: 'builtin',
		harness: 'claude',
		claimSeconds: 120,
	})

	const workId = request(opened, 'factory.sample')
	const claim = claimWork(opened, actor, { workId, consumer: 'dawid', kind: 'human' })
	const hours = (Date.parse(claim.data.expiresAt as string) - Date.now()) / 3_600_000
	assert.ok(hours > 7.9 && hours <= 8, `factory claim lasts ${hours} hours`)
})

test('The services setting refuses a built-in oracle without the confirmed disclaimer and a route for the assistant', async ({
	t,
}) => {
	const opened = store(t)
	const refusal = (value: unknown) => {
		try {
			saveServices(opened, actor, value)
		} catch (error) {
			return (error as Error).message
		}
		assert.fail('The setting was saved')
	}
	assert.equal(
		refusal(services({ oracle: { consumer: 'builtin' } })),
		`The built-in oracle route of oracle needs confirmed: "ai-oracle". ${aiOracleDisclaimer}`
	)
	assert.match(
		refusal(services({ types: { 'oracle.approve': { consumer: 'builtin' } } })),
		/built-in oracle route of oracle\.approve needs confirmed/
	)
	assert.equal(
		refusal(services({ types: { 'assistant.turn': { consumer: 'human' } } })),
		'assistant.turn has no route. Core owns the assistant.'
	)
	assert.match(refusal(services({ types: { 'qa.Review': { consumer: 'human' } } })), /qa\.Review is not a work type/)
	assert.equal(
		refusal(services({ factory: { consumer: 'external' } })),
		'The external route of factory needs a name.'
	)
	assert.match(refusal(services({ qa: { consumer: 'human', harness: 'pi' } })), /Only a built-in route has a harness/)
	assert.match(refusal(services({ qa: { consumer: 'builtin', confirmed: 'ai-oracle' } })), /Only a built-in oracle/)
	assert.match(refusal({ ...defaultServices, next: { reviseAfterAnswer: true } }), /Invalid services/)
	assert.deepEqual(servicesSetting(opened), defaultServices)
	assert.equal(
		all(opened, "SELECT 1 FROM operations WHERE command = 'setting set' AND status = 'rejected'").length,
		8
	)
})

test('A work with a built-in route starts the detached runner; it claims as the built-in consumer and fails a type it cannot run', async ({
	t,
}) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'builtin', harness: 'pi', claimSeconds: 60 } }))

	const routed = request(opened, 'qa.sample')
	const failed = await settled(workspace, routed)
	assert.equal(failed.state, 'failed')
	assert.deepEqual(steps(opened, routed), ['requested:tester', 'claimed:qa:pi', 'failed:qa:pi'])
	const events = failed.events as Array<{ step: string; detail: Record<string, unknown> }>
	assert.equal(events[1].detail.kind, 'builtin')
	assert.equal(events[1].detail.claimSeconds, 60)
	assert.deepEqual(
		{ cause: events[2].detail.cause, reasons: events[2].detail.reasons },
		{ cause: 'agent_unavailable', reasons: ['Work type qa.sample has no built-in consumer in this version.'] }
	)

	const human = request(opened, 'factory.sample')
	await new Promise((resolve) => setTimeout(resolve, 500))
	assert.equal(showWork(opened, human).data.state, 'requested')
	const refused = spawnSync(process.execPath, [binary, 'work', 'run', human, '--workspace', workspace], {
		encoding: 'utf8',
	})
	assert.equal(refused.status, 1)
	assert.match(
		JSON.parse(refused.stdout).reasons[1],
		/goes to the human consumer\. A built-in claim needs a built-in route/
	)

	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	const second = request(opened, 'qa.sample', 'SHOP-14')
	await settled(workspace, second)
	assert.deepEqual(steps(opened, second), ['requested:tester', 'claimed:qa:claude', 'failed:qa:claude'])
})

test('An expired claim of a built-in work starts one new runner for the next attempt', async ({ t }) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	const workId = expiredClaim(opened)
	await new Promise((resolve) => setTimeout(resolve, 1100))
	assert.equal(settleWork(opened), 1)
	assert.deepEqual(dispatchWork(opened, process.env), { started: [workId], failed: [], stranded: [] })
	assert.deepEqual(dispatchWork(opened, process.env), { started: [], failed: [], stranded: [] })
	await settled(workspace, workId)
	assert.deepEqual(steps(opened, workId), requeuedSteps)
})

test('A runner started by hand for an expired claim starts no second runner', async ({ t }) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	const workId = expiredClaim(opened)
	await new Promise((resolve) => setTimeout(resolve, 1100))
	const ran = spawnSync(process.execPath, [binary, 'work', 'run', workId, '--workspace', workspace], {
		encoding: 'utf8',
	})
	assert.equal(ran.status, 0, ran.stdout + ran.stderr)
	await new Promise((resolve) => setTimeout(resolve, 1000))
	assert.deepEqual(steps(opened, workId), requeuedSteps)
	assert.equal(existsSync(join(workspace, '.checkmate', 'tmp', `work-${workId}.log`)), false)
})

test('The review UI settles expired claims and starts the runner of a requeued built-in work', async ({ t }) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	const workId = expiredClaim(opened)
	await startUi(t, workspace)
	await settled(workspace, workId)
	assert.deepEqual(steps(opened, workId), requeuedSteps)
})

test('A runner that cannot start leaves the work requested, and the next request or work command starts it', async ({
	t,
}) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	mkdirSync(join(workspace, '.checkmate'), { recursive: true })
	writeFileSync(join(workspace, '.checkmate', 'tmp'), 'not a folder')
	const first = requestWork(
		opened,
		actor,
		{ type: 'qa.sample', subject: 'SHOP-12', input: {}, dedupeKey: 'k' },
		types
	)
	assert.equal(first.status, 'completed')
	assert.match(String(first.data.runner), /^not started: .*The next work command or the review UI starts it\.$/)
	assert.equal(showWork(opened, first.subject).data.state, 'requested')
	rmSync(join(workspace, '.checkmate', 'tmp'))
	const again = requestWork(
		opened,
		actor,
		{ type: 'qa.sample', subject: 'SHOP-12', input: {}, dedupeKey: 'k' },
		types
	)
	assert.deepEqual([again.subject, again.data.recorded, again.data.runner], [first.subject, false, 'started'])
	await settled(workspace, first.subject)
	assert.deepEqual(steps(opened, first.subject), ['requested:tester', 'claimed:qa:claude', 'failed:qa:claude'])
	assert.deepEqual(readdirSync(join(workspace, '.checkmate', 'tmp', 'runners')), [`${first.subject}.0`])
})

test('A built-in claim checks the route inside its write: a revoked built-in oracle route refuses it', async ({
	t,
}) => {
	const opened = store(t)
	const workId = request(opened, 'oracle.approve')
	saveServices(
		opened,
		actor,
		services({ types: { 'oracle.approve': { consumer: 'builtin', confirmed: 'ai-oracle' } } })
	)
	saveServices(opened, actor, defaultServices)
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, workId)),
		/goes to the human consumer\. A built-in claim needs a built-in route/
	)
	assert.match(
		refusalOf(() => claimWork(opened, actor, { workId, consumer: 'oracle:claude', kind: 'builtin' })),
		/A built-in claim needs a built-in route/
	)
	assert.deepEqual(steps(opened, workId), ['requested:tester'])
	assert.equal(claimWork(opened, actor, { workId, consumer: 'dawid', kind: 'human' }).status, 'completed')
})

test('A save of an external route makes its private token file, and the running UI accepts the token', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const ui = await startSourceUi({ workspace, defaultActor: actor })
	t.after(() => ui.close())
	saveServices(opened, actor, services({ types: { 'qa.execute': { consumer: 'external', name: 'ci-runner' } } }))
	assert.equal(statSync(routeTokenPath(workspace, 'qa.execute')).mode & 0o777, 0o600)
	const response = await fetch(`${ui.url}api/actions/next_work`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${readFileSync(routeTokenPath(workspace, 'qa.execute'), 'utf8').trim()}` },
		body: '{}',
	})
	assert.equal(response.status, 200)
})

test('Assistant work has no route: a request starts no runner and the runner refuses it', async ({ t }) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	const reply = requestWork(opened, actor, { type: 'assistant.sample', subject: 'chat-1', input: {} }, types)
	assert.equal(reply.data.runner, null)
	assert.deepEqual(dispatchWork(opened, process.env), { started: [], failed: [], stranded: [] })
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, reply.subject)),
		/assistant\.sample has no route/
	)
	assert.equal(showWork(opened, reply.subject).data.state, 'requested')
	assert.equal(existsSync(join(workspace, '.checkmate', 'tmp')), false)
})

test('The runner stops a built-in type when its claim ends', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	const listening = request(opened, 'qa.sample')
	const ignoring = request(opened, 'qa.sample', 'SHOP-13')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	const cancelSoon = (workId: string) =>
		setTimeout(() => {
			const own = openStore(workspace)
			try {
				cancelWork(own, actor, { workId, reason: 'A person stopped it.' })
			} finally {
				closeStore(own)
			}
		}, 300)
	let aborted = false
	cancelSoon(listening)
	const stopped = await runWork(
		workspace,
		listening,
		{},
		{
			'qa.sample': {
				...sample,
				run: (run) =>
					new Promise<void>((resolve) =>
						run.signal.addEventListener('abort', () => {
							aborted = true
							resolve()
						})
					),
			},
		}
	)
	assert.deepEqual([stopped.data.state, aborted], ['cancelled', true])
	cancelSoon(ignoring)
	const started = Date.now()
	const abandoned = await runWork(
		workspace,
		ignoring,
		{},
		{ 'qa.sample': { ...sample, run: () => new Promise<void>(() => undefined) } },
		1
	)
	assert.equal(abandoned.data.state, 'cancelled')
	assert.ok(Date.now() - started < 5000)
})

test('The runner gives a built-in type its claim token and harness, and the type finishes the work', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	const workId = request(opened, 'qa.sample')
	const other = request(opened, 'qa.sample', 'SHOP-13')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin', harness: 'pi' } }))
	const seen: Record<string, unknown> = {}
	const running: WorkTypes = {
		'qa.sample': {
			...sample,
			run: async (run) => {
				Object.assign(seen, {
					workId: run.work.workId,
					harness: run.harness,
					env: [run.env.CHECKMATE_WORK === run.token, run.env.CHECKMATE_HARNESS],
				})
				const own = openStore(run.workspace)
				try {
					finishWork(own, 'qa:pi', { token: run.token, reply: { done: true } }, running)
				} finally {
					closeStore(own)
				}
			},
		},
	}
	const reply = await runWork(workspace, workId, {}, running)
	assert.equal(reply.data.state, 'result')
	assert.deepEqual(seen, { workId, harness: 'pi', env: [true, 'pi'] })

	const crashing: WorkTypes = {
		'qa.sample': {
			...sample,
			run: async () => {
				throw new Error('Pi stopped before its first turn.')
			},
		},
	}
	const crashed = await runWork(workspace, other, {}, crashing)
	assert.equal(crashed.data.state, 'failed')
	const failure = (crashed.data.events as Array<{ step: string; detail: Record<string, unknown> }>).at(-1)!
	assert.deepEqual(failure.detail.reasons, ['Pi stopped before its first turn.'])
})

test('A built-in type that returns without a result fails its work before the runner ends its processes — a child that gets SIGTERM while its claim is live.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	const workId = request(opened, 'qa.sample')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	// The child writes the last step of the work at the moment it gets SIGTERM.
	const sawAtSignal = join(workspace, 'step.txt')
	const child = `const { DatabaseSync } = require('node:sqlite')
		process.on('SIGTERM', () => {
			const db = new DatabaseSync(${JSON.stringify(join(workspace, '.checkmate', 'checkmate.db'))})
			const last = db.prepare('SELECT step FROM work_events WHERE work_id = ? ORDER BY rowid DESC LIMIT 1').get('${workId}')
			require('node:fs').writeFileSync(${JSON.stringify(sawAtSignal)}, last.step)
			process.exit(0)
		})
		console.log('ready')
		setInterval(() => {}, 1000)`
	let pid = 0
	t.after(() => {
		try {
			process.kill(pid, 'SIGKILL')
		} catch {}
	})
	const reply = await runWork(
		workspace,
		workId,
		{},
		{
			'qa.sample': {
				...sample,
				run: async (run) => {
					const started = spawn(process.execPath, ['-e', child], {
						env: { ...process.env, ...run.env },
						stdio: ['ignore', 'pipe', 'inherit'],
					})
					pid = started.pid!
					await once(started.stdout, 'data')
				},
			},
		}
	)
	assert.equal(reply.data.state, 'failed')
	const failure = (reply.data.events as Array<{ step: string; detail: Record<string, unknown> }>).at(-1)!
	assert.deepEqual(failure.detail.reasons, ['The built-in consumer ended without a result.'])
	assert.equal(readFileSync(sawAtSignal, 'utf8'), 'failed')
})

test('A runner that gets SIGTERM stores the end of its claim first, and its processes end after that — a child that gets SIGTERM while the work reads claimed.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	const workId = request(opened, 'qa.sample')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	// The child writes the last step of the work at the moment it gets SIGTERM.
	const sawAtSignal = join(workspace, 'step.txt')
	const child = `const { DatabaseSync } = require('node:sqlite')
		process.on('SIGTERM', () => {
			const db = new DatabaseSync(${JSON.stringify(join(workspace, '.checkmate', 'checkmate.db'))})
			const last = db.prepare('SELECT step FROM work_events WHERE work_id = ? ORDER BY rowid DESC LIMIT 1').get('${workId}')
			require('node:fs').writeFileSync(${JSON.stringify(sawAtSignal)}, last.step)
			process.exit(0)
		})
		console.log('ready')
		setInterval(() => {}, 1000)`
	// The runner is a plain process that runs the common runner with one work type.
	const runner = spawn(
		process.execPath,
		[
			'--input-type=module',
			'-e',
			`import { spawn } from 'node:child_process'
			import { once } from 'node:events'
			import ${JSON.stringify(resolvePath('plugin/src/oracle.ts'))}
			import { runWork } from ${JSON.stringify(resolvePath('plugin/src/work.ts'))}
			const run = async (run) => {
				const started = spawn(process.execPath, ['-e', ${JSON.stringify(child)}], { env: { ...process.env, ...run.env }, stdio: ['ignore', 'pipe', 'inherit'] })
				await once(started.stdout, 'data')
				console.log(String(started.pid))
				await new Promise(() => {})
			}
			await runWork(${JSON.stringify(workspace)}, '${workId}', {}, { 'qa.sample': { input: (value) => value, check: () => [], run } }, 1)
			process.exit(0)`,
		],
		{ stdio: ['ignore', 'pipe', 'inherit'] }
	)
	const [line] = (await once(runner.stdout, 'data')) as [Buffer]
	const pid = Number(String(line))
	t.after(() => {
		for (const each of [pid, runner.pid!]) {
			try {
				process.kill(each, 'SIGKILL')
			} catch {}
		}
	})
	assert.equal(showWork(opened, workId).data.state, 'claimed')
	runner.kill('SIGTERM')
	await once(runner, 'exit')
	assert.equal(readFileSync(sawAtSignal, 'utf8'), 'failed')
	const shown = showWork(opened, workId)
	assert.equal(shown.data.state, 'failed')
	const failure = (shown.data.events as Array<{ step: string; detail: Record<string, unknown> }>).at(-1)!
	assert.deepEqual(failure.detail.reasons, ['The runner got SIGTERM.'])
	assert.equal(existsSync(join(workspace, '.checkmate', 'tmp', 'owned', `${workId}.1`)), false)
})

async function startUi(t: TestContext, workspace: string) {
	const server = spawn(binary, ['ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		env: process.env,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	t.after(async () => {
		if (server.exitCode === null) server.kill('SIGTERM')
		await Promise.race([once(server, 'exit'), new Promise((resolve) => setTimeout(resolve, 5000))])
	})
	let output = ''
	return new Promise<string>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`UI did not start: ${output}`)), 10_000)
		server.stdout.on('data', (chunk: Buffer) => {
			output += chunk.toString()
			try {
				const url = JSON.parse(output.split('\n')[0]).url
				if (url) {
					clearTimeout(timer)
					resolve(url)
				}
			} catch {}
		})
		server.once('exit', (code) => reject(new Error(`UI exited ${code}: ${output}`)))
	})
}

test('Settings > Services saves routes and links, and a built-in oracle needs the confirmed disclaimer', async ({
	t,
}) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const url = await startUi(t, workspace)
	assert(browser)
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))

	await page.goto(new URL('/settings/services', url).href)
	await page
		.getByRole('tab', { name: 'Services' })
		.or(page.getByRole('link', { name: 'Services' }))
		.first()
		.waitFor()
	const sections = page.locator('[data-region="services-sections"]')
	assert.match((await sections.textContent()) ?? '', /QA\s+Built-in agent · workspace harness/)
	assert.match((await sections.textContent()) ?? '', /Next work\s+All links off/)

	await page.goto(new URL('/settings/services?section=oracle', url).href)
	await page.getByLabel('Consumer').selectOption('builtin')
	await page.getByRole('button', { name: 'Save the Oracle route' }).click()
	const alert = page.locator('[data-region="services-section"] .e84-field__error')
	assert.match((await alert.textContent()) ?? '', /needs confirmed: "ai-oracle"\. With a built-in AI oracle/)
	assert.match(
		(await page.locator('[data-region="services-section"] .e84-notice').textContent()) ?? '',
		/target content cannot authorize a change has no guard/
	)
	await page.getByLabel('Consumer').selectOption('builtin')
	await page.getByText('I confirm the disclaimer for a built-in oracle').click()
	await page.getByRole('button', { name: 'Save the Oracle route' }).click()
	await page.waitForURL(/section=oracle$/)
	assert.match((await sections.textContent()) ?? '', /Oracle\s+Built-in agent · workspace harness/)

	await page.goto(new URL('/settings/services?section=types', url).href)
	await page.getByRole('combobox', { name: 'qa.execute consumer' }).selectOption('external')
	await page.getByRole('textbox', { name: 'qa.execute external name' }).fill('ci-runner')
	await page.getByRole('combobox', { name: 'oracle.answer consumer' }).selectOption('builtin')
	await page.getByRole('checkbox', { name: 'oracle.answer: I confirm the disclaimer for a built-in oracle' }).check()
	await page.getByRole('button', { name: 'Save the work type routes' }).click()
	await page.waitForURL(/section=types$/)
	await page.getByRole('combobox', { name: 'oracle.approve consumer' }).selectOption('builtin')
	await page.getByRole('button', { name: 'Save the work type routes' }).click()
	assert.match(
		(await alert.textContent()) ?? '',
		/The built-in oracle route of oracle\.approve needs confirmed: "ai-oracle"/
	)
	await page.goto(new URL('/settings/services?section=types', url).href)

	await page.goto(new URL('/settings/services?section=next', url).href)
	await page.getByText('Fix after an accepted claim').click()
	await page.getByText('Explore again', { exact: true }).click()
	await page.getByLabel('Explorations for each build').fill('5')
	await page.getByRole('button', { name: 'Save the links' }).click()
	await page.waitForURL(/section=next$/)
	assert.match((await sections.textContent()) ?? '', /Next work\s+2 links on/)

	const opened = openStore(workspace)
	try {
		assert.deepEqual(servicesSetting(opened), {
			...defaultServices,
			oracle: { consumer: 'builtin', confirmed: 'ai-oracle' },
			types: {
				'qa.execute': { consumer: 'external', name: 'ci-runner' },
				'oracle.answer': { consumer: 'builtin', confirmed: 'ai-oracle' },
			},
			next: {
				...defaultServices.next,
				fixAfterAcceptedClaim: true,
				exploreAgain: { on: true, maxExplorations: 5 },
			},
		})
		assert.equal(routeOf(opened, 'oracle.approve').consumer, 'human')
	} finally {
		closeStore(opened)
	}
	assert.deepEqual(errors, [])
})

async function until(check: () => boolean, what: string) {
	const end = Date.now() + 15_000
	while (!check()) {
		assert.ok(Date.now() < end, what)
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
}

function packed(workspace: string, args: string[], input?: string) {
	const result = spawnSync(process.execPath, [binary, ...args, '--workspace', workspace, '--json'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor },
		encoding: 'utf8',
		input,
	})
	return { code: result.status, body: JSON.parse(result.stdout) }
}

test('I3: a runner that stops before it claims is shown as stranded with its recovery, and no second runner starts', async ({
	t,
}) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	const dying = { ...process.env, NODE_OPTIONS: '--require=/nonexistent/checkmate-stop.cjs' }
	const reply = requestWork(opened, actor, { type: 'qa.sample', subject: 'SHOP-12', input: {} }, types, dying)
	assert.equal(reply.data.runner, 'started')
	const workId = reply.subject
	await until(
		() =>
			showWork(opened, workId).data.runner !== null &&
			(showWork(opened, workId).data.runner as { state: string }).state === 'stranded',
		'The runner was not shown as stranded'
	)
	assert.deepEqual(dispatchWork(opened, process.env), { started: [], failed: [], stranded: [workId] })
	const listed = packed(workspace, ['work', 'list', '--open'])
	assert.equal(listed.body.work[0].runner, 'stranded')
	const shown = packed(workspace, ['work', 'show', workId])
	assert.equal(shown.body.runner.recovery, `checkmate work run ${workId}`)
	const ui = await startSourceUi({ workspace, defaultActor: actor })
	t.after(() => ui.close())
	const page = await (await fetch(new URL('/settings/services', ui.url))).text()
	assert.match(
		page,
		new RegExp(`Work ${workId} waits: its runner stopped before it claimed\\. Run checkmate work run ${workId}\\.`)
	)
	assert.deepEqual(steps(opened, workId), ['requested:tester'])
	const ran = spawnSync(process.execPath, [binary, 'work', 'run', workId, '--workspace', workspace], {
		encoding: 'utf8',
	})
	assert.equal(ran.status, 0, ran.stdout)
	assert.deepEqual(steps(opened, workId), ['requested:tester', 'claimed:qa:claude', 'failed:qa:claude'])
})

test('I2 and I5: a runner claims only the attempt it was started for and removes only its own marker', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	const workId = request(opened, 'qa.sample')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	const runners = join(workspace, '.checkmate', 'tmp', 'runners')
	mkdirSync(runners, { recursive: true })
	for (const attempt of [0, 1]) writeFileSync(join(runners, `${workId}.${attempt}`), '{}')
	assert.match(
		refusalOf(() => claimBuiltinWork(opened, workId, 1)),
		/has 0 claims\. This runner was started after 1 claims/
	)
	await assert.rejects(runWork(workspace, workId, {}, types, 10, 1), /This runner was started after 1 claims/)
	assert.deepEqual(readdirSync(runners), [`${workId}.0`])
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	await assert.rejects(runWork(workspace, workId, {}, types), /goes to the human consumer/)
	assert.deepEqual(readdirSync(runners), [`${workId}.0`])
	assert.deepEqual(steps(opened, workId), ['requested:tester'])
})

const lockHolder = `
import { DatabaseSync } from 'node:sqlite'
const db = new DatabaseSync(process.argv[1])
db.exec('BEGIN IMMEDIATE')
console.log('locked')
setTimeout(() => db.exec('ROLLBACK'), Number(process.argv[2]))
`

test('I4: the liveness check of a runner reads only, so a held write lock neither stops nor crashes the run', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	const workId = request(opened, 'qa.sample')
	saveServices(opened, actor, services({ qa: { consumer: 'builtin' } }))
	const saved = process.env.CHECKMATE_BUSY_TIMEOUT_MS
	process.env.CHECKMATE_BUSY_TIMEOUT_MS = '50'
	t.after(() => {
		if (saved === undefined) delete process.env.CHECKMATE_BUSY_TIMEOUT_MS
		else process.env.CHECKMATE_BUSY_TIMEOUT_MS = saved
	})
	let aborted = false
	let abortedWhileLocked = true
	const running: WorkTypes = {
		'qa.sample': {
			...sample,
			run: async (run) => {
				run.signal.addEventListener('abort', () => (aborted = true))
				const holder = spawn(process.execPath, ['--input-type=module', '-e', lockHolder, opened.path, '2500'])
				let out = ''
				holder.stdout.on('data', (chunk) => (out += chunk))
				while (!out.includes('locked')) await once(holder.stdout, 'data')
				await once(holder, 'close')
				abortedWhileLocked = aborted
				const own = openStore(run.workspace)
				try {
					finishWork(own, 'qa:claude', { token: run.token, reply: {} }, running)
				} finally {
					closeStore(own)
				}
			},
		},
	}
	const reply = await runWork(workspace, workId, {}, running)
	assert.deepEqual([reply.data.state, abortedWhileLocked], ['result', false])
})

test('A token is revoked and reissued when its route key changes consumer, and token failures are reported for each route', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	const token = () => readFileSync(routeTokenPath(workspace, 'qa'), 'utf8')
	saveServices(opened, actor, services({ qa: { consumer: 'external', name: 'first' } }))
	const first = token()
	saveServices(opened, actor, services({ qa: { consumer: 'external', name: 'first' } }))
	assert.equal(token(), first)
	saveServices(opened, actor, services({ qa: { consumer: 'human' } }))
	assert.equal(existsSync(routeTokenPath(workspace, 'qa')), false)
	saveServices(opened, actor, services({ qa: { consumer: 'external', name: 'second' } }))
	const second = token()
	assert.notEqual(second, first)
	saveServices(opened, actor, services({ qa: { consumer: 'external', name: 'third' } }))
	assert.notEqual(token(), second)

	mkdirSync(routeTokenPath(workspace, 'factory'), { recursive: true })
	const saved = saveServices(
		opened,
		actor,
		services({ qa: { consumer: 'external', name: 'third' }, factory: { consumer: 'external', name: 'dev' } })
	)
	assert.equal(saved.status, 'completed')
	assert.match(saved.reasons[0], /could not write the token file of factory: /)
	assert.deepEqual((saved.data.tokens as { kept: string[] }).kept, ['qa'])
	const ui = await startSourceUi({ workspace, defaultActor: actor })
	t.after(() => ui.close())
	const call = (bearer: string) =>
		fetch(`${ui.url}api/actions/next_work`, {
			method: 'POST',
			headers: { Authorization: `Bearer ${bearer}` },
			body: '{}',
		})
	assert.equal((await call(token())).status, 200)
	assert.equal((await call(first)).status, 500)
	const cli = packed(workspace, ['services', 'save'], JSON.stringify(servicesSetting(opened)))
	assert.match(cli.body.reasons[0], /could not write the token file of factory/)
})

test('Settings > Services shows a token file that cannot be written after the save', async ({ t }) => {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	mkdirSync(routeTokenPath(workspace, 'qa.execute'), { recursive: true })
	const url = await startUi(t, workspace)
	assert(browser)
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	await page.goto(new URL('/settings/services?section=types', url).href)
	await page.getByRole('combobox', { name: 'qa.execute consumer' }).selectOption('external')
	await page.getByRole('textbox', { name: 'qa.execute external name' }).fill('ci-runner')
	await page.getByRole('button', { name: 'Save the work type routes' }).click()
	assert.match(
		(await page.locator('[data-region="services-notices"]').textContent()) ?? '',
		/could not write the token file of qa\.execute/
	)
})
