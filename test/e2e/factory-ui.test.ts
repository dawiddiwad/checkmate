import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { directory, endProcessesIn } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fakeClaude } from '../claude.ts'
import { fixture } from '../fixture.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import { startUi } from '../../plugin/src/ui/server.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

type Row = Record<string, string | number | null>

const finished = JSON.stringify({ reason: 'Nothing more to record.', rulesReason: 'The ticket has no rules.' })
const defect = (id: string, title: string) => ({
	kind: 'defect',
	id,
	title,
	severity: 'high',
	expected: 'The quote is 240 PLN.',
	actual: 'The quote is 250 PLN.',
	steps: ['Open the quote page.', 'Read the total.'],
})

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

// A workspace with the target shop on a local fixture. QA goes to the external consumer ci, so the test drives
// its claims. Factory keeps its default route: a person takes its work in the review UI. No agent runs.
async function factory(t: TestContext, data: string[]) {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, {})
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = (args: string[], input = '') => command(workspace, env, args, input)
	const ok = async (args: string[], input = '') => {
		const result = await run(args, input)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const query = async (sql: string) => (await ok(['query', sql])).rows as Row[]
	await ok(['setup', '--url', app.baseUrl, '--target', 'shop', ...data])
	await ok(['services', 'save'], JSON.stringify({ ...defaultServices, qa: { consumer: 'external', name: 'ci' } }))
	const entry = (await ok(['target', 'show', 'shop'])).profile.entryPoints[0].name as string
	const open = (planId: string, ...more: string[]) =>
		ok([
			'plan',
			'open',
			planId,
			'--target',
			'shop',
			'--objective',
			'Test the quote.',
			'--source',
			'ticket.md',
			...more,
		])
	const explore = async (planId: string) =>
		(await ok(['explore', 'start', planId, '--build', 'b1', '--level', 'smoke', '--allow', 'Read'])) as {
			workId: string
			explorationId: string
		}
	const claim = async (workId: string) =>
		(await ok(['work', 'claim', workId, '--consumer', 'ci', '--kind', 'external', '--seconds', '600']))
			.token as string
	const finish = (token: string, reply: unknown) =>
		run(['work', 'finish', '--token', token, '--reply'], JSON.stringify(reply))
	const lease = async (token: string) => (await run(['lease', 'request', '--token', token])).body
	const works = (type: string) =>
		query(`SELECT work_id, subject, body FROM work WHERE type = '${type}' ORDER BY rowid`)
	const ui = await startUi({ workspace })
	t.after(() => ui.close())
	return { workspace, app, ok, run, query, entry, open, explore, claim, finish, lease, works, url: ui.url }
}

type Factory = Awaited<ReturnType<typeof factory>>

async function browserPage(t: TestContext, url: string) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'Factory page errors'))
	return { page, at: (path: string) => new URL(path, url).href }
}

function block(page: Page) {
	return page.locator('section[aria-labelledby="qa-work"]')
}

async function takeWork(page: Page) {
	await page.getByRole('button', { name: '1: Take this work' }).click()
	await page.getByRole('heading', { name: 'Report progress' }).waitFor()
}

async function finishWork(page: Page) {
	await page.getByRole('button', { name: /^\d: Finish work$/ }).click()
	await page.getByRole('button', { name: 'Finish work' }).last().click()
}

// A plan with an exploration on build b1 and two accepted claims. The QA work is finished.
async function claimed({ ok, open, explore, claim, finish }: Factory, planId: string) {
	await open(planId)
	const started = await explore(planId)
	const token = await claim(started.workId)
	await ok(
		['explore', 'log', started.explorationId],
		JSON.stringify([defect('D1', 'The quote is 250 PLN'), defect('D2', 'The discount is lost')])
	)
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	const claims = (await ok(['claim', 'list', planId])).claims as Array<{ id: string; title: string }>
	for (const item of claims) await ok(['claim', 'accept', planId, item.id, '--rationale', 'A real defect.'])
	const id = (title: string) => claims.find((item) => item.title === title)!.id
	return { first: id('The quote is 250 PLN'), second: id('The discount is lost') }
}

const postForm = `fetch(process.argv[1], {
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' },
	body: process.argv[2],
	redirect: 'manual',
}).then(async (reply) => process.stdout.write(JSON.stringify({ status: reply.status, text: await reply.text(), toast: reply.headers.get('set-cookie') ?? '' })))`

function postFrom(mark: boolean, ...args: string[]) {
	const env = { ...process.env }
	delete env.CHECKMATE_OWNER
	const child = spawn(process.execPath, ['-e', postForm, ...args], {
		env: mark ? { ...env, CHECKMATE_OWNER: 'f'.repeat(32) } : env,
		timeout: 20000,
	})
	let output = ''
	let error = ''
	child.stdout.on('data', (part) => (output += part))
	child.stderr.on('data', (part) => (error += part))
	return new Promise<{ status: number; text: string; toast: string }>((resolve, reject) =>
		child.on('close', () => (output ? resolve(JSON.parse(output)) : reject(Error(error || 'No reply.'))))
	)
}

const lsof = !spawnSync('lsof', ['-v']).error

test('A person takes a factory.build work on the work page and finishes it with the form; a refused finish keeps the claim and the values, and the good finish records the instance and ends the build wait', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, open, entry, app, url, works } = ready
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const { page, at } = await browserPage(t, url)
	await page.goto(at('/plans/cart/request'))
	assert.match(await block(page).innerText(), /Factory work[\s\S]*Needs build\s+waits on factory/)
	await block(page).getByRole('button', { name: 'Request build' }).click()
	await page.waitForURL(/\/work\//)
	const [work] = await works('factory.build')
	assert.ok(page.url().endsWith(`/work/${work.work_id}`))
	await takeWork(page)
	const steps = await page.locator('section[aria-labelledby="work-finish-h"] ol').innerText()
	assert.match(steps, /Build b7 for plan cart of target shop\. Deliver this build and no other\./)
	assert.ok(steps.includes(`each entry point of shop: ${entry} (url)`), steps)
	assert.equal(await page.getByLabel('Reply as JSON').count(), 0)

	await page.getByLabel('Build', { exact: true }).fill('b8')
	await page.getByLabel('Instance ID').fill('seven')
	await page.getByLabel('Entries').fill(`${entry}=${app.baseUrl}`)
	await page.getByLabel('Environment (optional)').fill('staging')
	await finishWork(page)
	await page.getByText('The completion check refused the finish.').waitFor()
	assert.match(
		await page.locator('main').innerText(),
		new RegExp(`Work ${work.work_id} asks for build b7\\. The reply gives build b8\\.`)
	)
	assert.equal(await page.getByLabel('Build', { exact: true }).inputValue(), 'b8')
	assert.equal(await page.getByLabel('Entries').inputValue(), `${entry}=${app.baseUrl}`)
	assert.equal((await ok(['work', 'show', String(work.work_id)])).state, 'claimed')
	assert.deepEqual(await query("SELECT instance_id FROM instances WHERE instance_id = 'seven'"), [])

	await page.getByLabel('Entries').fill('no equals sign')
	await finishWork(page)
	await page.getByText('Entries: write each entry as name=value on its own line, not no equals sign.').waitFor()
	await page.getByLabel('Build', { exact: true }).fill('b7')
	await page.getByLabel('Entries').fill(`${entry}=${app.baseUrl}`)
	await finishWork(page)
	await page.getByRole('heading', { name: 'Outcome' }).waitFor()
	assert.equal((await ok(['work', 'show', String(work.work_id)])).state, 'result')
	const [instance] = await query("SELECT body FROM instances WHERE instance_id = 'seven'")
	assert.deepEqual(JSON.parse(String(instance.body)), {
		entries: { [entry]: app.baseUrl },
		environment: 'staging',
		build: 'b7',
		references: [],
	})
	const status = await ok(['status', 'cart'])
	assert.deepEqual([status.state, status.waitsOn], ['needs_plan', 'qa'])
	await page.goto(at('/plans/cart/request'))
	assert.match(await block(page).innerText(), /QA work[\s\S]*Needs plan\s+waits on QA/)
})

test('Request build on the plan page records one factory.build work and then links to it; the same post from a process of a claim is refused and records no work', async ({
	t,
}) => {
	const { open, url, works } = await factory(t, [
		'--data',
		'environment',
		'--policy',
		'The fixture keeps no records.',
	])
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const { page, at } = await browserPage(t, url)
	await page.goto(at('/plans/cart/request'))
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	const form = new URLSearchParams({ csrf, back: '/plans/cart/request' }).toString()
	const target = at('/plans/cart/factory-build')
	const marked = await postFrom(true, target, form)
	if (lsof) {
		assert.equal(marked.status, 422)
		assert.match(marked.text, /A process of a claim cannot send a form of the review UI\. Nothing is recorded\./)
		assert.deepEqual(await works('factory.build'), [])
	} else assert.equal(marked.status, 303)
	const person = await postFrom(false, target, form)
	assert.equal(person.status, 303)
	const requested = await works('factory.build')
	assert.equal(requested.length, 1)
	await page.reload()
	assert.equal(await block(page).getByRole('button', { name: 'Request build' }).count(), 0)
	assert.equal(
		await block(page)
			.getByRole('link', { name: `Open work ${requested[0].work_id}` })
			.getAttribute('href'),
		`/work/${requested[0].work_id}`
	)
	assert.match(
		await block(page).innerText(),
		new RegExp(`Factory work ${requested[0].work_id} \\(factory\\.build\\) is requested\\.`)
	)
	assert.equal((await postFrom(false, target, form)).status, 303)
	assert.equal((await works('factory.build')).length, 1)
})

test('Stop on the work page is refused from a process of a claim and records no cancel; the same post of a person stops the work', async ({
	t,
}) => {
	const { ok, open, url } = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const { workId } = await ok(['factory', 'build', 'cart'])
	const { page, at } = await browserPage(t, url)
	await page.goto(at(`/work/${workId}`))
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	const form = new URLSearchParams({ csrf, reason: 'The build is not needed.' }).toString()
	const target = at(`/work/${workId}/stop`)
	const marked = await postFrom(true, target, form)
	if (lsof) {
		assert.equal(marked.status, 422)
		assert.match(marked.text, /A process of a claim cannot send a form of the review UI\. Nothing is recorded\./)
		assert.equal((await ok(['work', 'show', workId])).state, 'requested')
	} else assert.equal(marked.status, 303)
	const person = await postFrom(false, target, form)
	assert.equal(person.status, 303)
	assert.equal((await ok(['work', 'show', workId])).state, 'cancelled')
})

test('Request fix on a defect records factory.fix work with no name to give, and the defect then shows the fix state with a link to the work; Request fix on the plan page asks for the other defects; both posts are refused from a process of a claim', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { url, works, ok } = ready
	const { first, second } = await claimed(ready, 'p1')
	const { page, at } = await browserPage(t, url)
	const item = (id: string) => at(`/plans/p1?view=all&item=${encodeURIComponent(`c:${id}`)}`)
	await page.goto(item(first))
	const drawer = page.locator('[data-drawer]')
	assert.equal(await drawer.getByLabel('Hand over to whom?').count(), 0)
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	const handoff = new URLSearchParams({ csrf, claim: first, return: '/plans/p1' }).toString()
	const marked = await postFrom(true, at('/plans/p1/handoff'), handoff)
	if (lsof) {
		assert.equal(marked.status, 422)
		assert.match(marked.text, /A process of a claim cannot send a form of the review UI\. Nothing is recorded\./)
		assert.deepEqual(await works('factory.fix'), [])
	}
	const fix = new URLSearchParams({ csrf, back: '/plans/p1' }).toString()
	const planFix = await postFrom(true, at('/plans/p1/factory-fix'), fix)
	if (lsof) {
		assert.equal(planFix.status, 422)
		assert.match(planFix.text, /A process of a claim cannot send a form of the review UI\. Nothing is recorded\./)
		assert.deepEqual(await works('factory.fix'), [])
	}
	await page.goto(item(first))
	await drawer.getByRole('button', { name: '1: Request a Factory fix' }).click()
	await page.getByText(`Request a fix of ${first}?`).waitFor()
	await page.getByRole('button', { name: 'Request fix' }).last().click()
	await page.getByRole('status').filter({ hasText: 'Requested a Factory fix of' }).waitFor()
	const [requested] = await works('factory.fix')
	assert.deepEqual(JSON.parse(String(requested.body)).input.claimIds, [first])
	await page.goto(item(first))
	assert.match(await drawer.innerText(), /Fix requested/)
	assert.equal(
		await drawer.getByRole('link', { name: 'Fix requested' }).first().getAttribute('href'),
		`/work/${requested.work_id}`
	)
	assert.equal(await drawer.getByRole('button', { name: '1: Request a Factory fix' }).count(), 0)

	await page.goto(at('/plans/p1/request'))
	const plan = block(page)
	assert.match(await plan.innerText(), /Factory work[\s\S]*Defects open/i)
	await plan.getByRole('button', { name: 'Request fix' }).click()
	await page.waitForURL(/\/work\//)
	const both = await works('factory.fix')
	assert.equal(both.length, 2)
	assert.deepEqual(JSON.parse(String(both[1].body)).input.claimIds, [second])
	await page.goto(at('/plans/p1/request'))
	assert.equal(await plan.getByRole('button', { name: 'Request fix' }).count(), 0)
	for (const each of both)
		assert.equal(
			await plan.getByRole('link', { name: `Open work ${each.work_id}` }).getAttribute('href'),
			`/work/${each.work_id}`
		)
	assert.equal((await ok(['claim', 'list', 'p1'])).claims.length, 2)
})

test('A factory.prepare work finished from its form gives the waiting QA lease its facts; Activity and the work pages show the Factory prepare and the Factory cleanup hold, and the cleanup form frees the slot', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'factory'])
	const { ok, open, explore, claim, finish, lease, works, url } = ready
	await open('p1')
	const qa = await explore('p1')
	const token = await claim(qa.workId)
	assert.equal((await lease(token)).lease, 'preparing')
	const [prepare] = await works('factory.prepare')
	const { marker } = JSON.parse(String(prepare.body)).input as { marker: string }
	const { page, at } = await browserPage(t, url)
	const sentence = `Work ${qa.workId} holds a slot of shop/local. It waits for Factory to prepare the data: work ${prepare.work_id} (factory.prepare) is requested.`
	await page.goto(at('/activity'))
	const held = page.getByRole('table', { name: 'Held leases' })
	assert.ok((await held.innerText()).replace(/\s+/g, ' ').includes(sentence), await held.innerText())
	await page.goto(at(`/work/${qa.workId}`))
	const own = page.getByRole('table', { name: 'Leases of this work' })
	assert.ok((await own.innerText()).replace(/\s+/g, ' ').includes(sentence), await own.innerText())
	assert.equal(
		await own.getByRole('link', { name: String(prepare.work_id) }).getAttribute('href'),
		`/work/${prepare.work_id}`
	)

	await page.goto(at(`/work/${prepare.work_id}`))
	await takeWork(page)
	const steps = await page.locator('section[aria-labelledby="work-finish-h"] ol').innerText()
	assert.match(steps, new RegExp(`Prepare the test data of ${marker} on instance shop/local\\.`))
	await page.getByLabel('Status', { exact: true }).selectOption('failed')
	await finishWork(page)
	await page.getByText('A failed prepare needs the reason.').waitFor()
	assert.equal(await page.getByLabel('Status', { exact: true }).inputValue(), 'failed')
	await page.getByLabel('Status', { exact: true }).selectOption('completed')
	await page.getByLabel('Facts for the testers').fill('user=alice')
	await finishWork(page)
	await page.getByRole('heading', { name: 'Outcome' }).waitFor()
	const granted = await lease(token)
	assert.deepEqual([granted.lease, granted.facts], ['granted', 'user=alice'])

	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	await ok(['work', 'recover'])
	const [cleanup] = await works('factory.cleanup')
	const hold = `Factory has not cleaned the data of ${qa.explorationId}: work ${cleanup.work_id} (factory.cleanup) is requested.`
	await page.goto(at('/activity'))
	assert.ok((await held.innerText()).replace(/\s+/g, ' ').includes(hold), await held.innerText())
	await page.goto(at(`/work/${qa.workId}`))
	assert.ok((await own.innerText()).replace(/\s+/g, ' ').includes(hold), await own.innerText())

	await page.goto(at(`/work/${cleanup.work_id}`))
	await takeWork(page)
	assert.match(
		await page.locator('section[aria-labelledby="work-finish-h"] ol').innerText(),
		new RegExp(`Clean the test data of ${marker} on instance shop/local\\.`)
	)
	assert.equal(await page.getByLabel('Status', { exact: true }).count(), 0)
	await finishWork(page)
	await page.getByRole('heading', { name: 'Outcome' }).waitFor()
	assert.deepEqual(JSON.parse(String((await works('factory.cleanup'))[0].body)).input.marker, marker)
	await page.goto(at('/activity'))
	assert.equal(await held.count(), 0)
})

test('Settings > Services offers no built-in agent for Factory and its types, and a refused save of a built-in Factory route shows its sentence', async ({
	t,
}) => {
	const { url } = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { page, at } = await browserPage(t, url)
	await page.goto(at('/settings/services?section=factory'))
	const consumer = page.locator('#service-factory-consumer option')
	assert.deepEqual(await consumer.evaluateAll((options) => options.map((option) => option.getAttribute('value'))), [
		'session',
		'external',
		'human',
	])
	assert.equal(await page.locator('#service-factory-harness').count(), 0)
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	const refused = await page.request.post(at('/settings/services'), {
		form: { csrf, section: 'factory', consumer: 'builtin' },
	})
	assert.equal(refused.status(), 422)
	assert.match(
		await refused.text(),
		/Factory has no built-in agent in this version\. Route factory to an external consumer or to a person\./
	)
	await page.goto(at('/settings/services?section=types'))
	const fixConsumer = page.getByLabel('factory.fix consumer').locator('option')
	assert.equal(
		await fixConsumer.evaluateAll((options) =>
			options.some((option) => option.getAttribute('value') === 'builtin')
		),
		false
	)
	assert.equal(await page.getByLabel('factory.fix harness').count(), 0)
	assert.equal(await page.getByLabel('qa.plan harness').count(), 1)
	const types = await page.request.post(at('/settings/services'), {
		form: { csrf, section: 'types', 'factory.fix.consumer': 'builtin' },
	})
	assert.equal(types.status(), 422)
	assert.match(
		await types.text(),
		/Factory has no built-in agent in this version\. Route factory\.fix to an external consumer or to a person\./
	)
})
