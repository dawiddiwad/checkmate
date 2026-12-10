import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { directory } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fakeClaude } from '../claude.ts'
import { fixture } from '../fixture.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import { startUi } from '../../plugin/src/ui/server.ts'
import { shortId } from '../../plugin/src/ui/html.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

type Row = Record<string, string | number | null>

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

const postForm = `fetch(process.argv[1], {
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' },
	body: process.argv[2],
	redirect: 'manual',
}).then(async (reply) => process.stdout.write(JSON.stringify({ status: reply.status, text: await reply.text(), toast: reply.headers.get('set-cookie') ?? '' })))`

function post(...args: string[]) {
	const child = spawn(process.execPath, ['-e', postForm, ...args], {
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

test('A person takes a factory.build work on the work page and finishes it with the form; a refused finish keeps the claim and the values, and the good finish records the instance and ends the build wait', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, open, entry, app, url, works } = ready
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const { page, at } = await browserPage(t, url)
	await page.goto(at('/plans/cart/request'))
	assert.match(await block(page).innerText(), /Factory work[\s\S]*Needs build\s+waits on factory/i)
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
	assert.match(await block(page).innerText(), /QA work[\s\S]*Needs plan\s+waits on QA/i)
})

test('Stop on the work page cancels the work', async ({ t }) => {
	const { ok, open, url } = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const { workId } = await ok(['factory', 'build', 'cart'])
	const { page, at } = await browserPage(t, url)
	await page.goto(at(`/work/${workId}`))
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	const form = new URLSearchParams({ csrf, reason: 'The build is not needed.' }).toString()
	const target = at(`/work/${workId}/stop`)
	const person = await post(target, form)
	assert.equal(person.status, 303)
	assert.equal((await ok(['work', 'show', workId])).state, 'cancelled')
})

test('A work that a link requested shows "Requested by a link" on its work page, and the plan page lists each link of the plan with its work or the reason it requested none', async ({
	t,
}) => {
	const { ok, open, explore, claim, finish, works, url } = await factory(t, [
		'--data',
		'environment',
		'--policy',
		'The fixture keeps no records.',
	])
	const next = {
		...defaultServices.next,
		fixAfterAcceptedClaim: true,
		exploreAgain: { on: true, maxExplorations: 1 },
	}
	const services = { ...defaultServices, qa: { consumer: 'external', name: 'ci' }, next }
	await ok(['services', 'save'], JSON.stringify(services))
	await open('p1')
	const started = await explore('p1')
	const token = await claim(started.workId)
	const defect = {
		kind: 'defect',
		id: 'D1',
		title: 'The quote is 250 PLN',
		severity: 'high',
		expected: 'The quote is 240 PLN.',
		actual: 'The quote is 250 PLN.',
		steps: ['Open the quote page.', 'Read the total.'],
	}
	await ok(['explore', 'log', started.explorationId], JSON.stringify([defect]))
	const reply = { reason: 'Nothing more to record.', rulesReason: 'The ticket has no rules.' }
	assert.equal((await finish(token, reply)).code, 0)
	const [item] = (await ok(['claim', 'list', 'p1'])).claims as Array<{ id: string }>
	await ok(['claim', 'accept', 'p1', item.id, '--rationale', 'A real defect.'])
	const [fix] = await works('factory.fix')
	const { page, at } = await browserPage(t, url)
	await page.goto(at(`/work/${fix.work_id}`))
	assert.match(
		await page.locator('main').innerText(),
		/Requested by a link:?\s+Fix after an accepted claim\. A link in Settings › Services requested this work/i
	)
	await page.goto(at('/plans/p1/request'))
	const links = page.locator('[data-region="links"]')
	const text = await links.innerText()
	assert.match(text, /Links\s*2/i)
	assert.match(
		text,
		/Explore again\s+[0-9A-Z…]+\s+Requested nothing\. Plan p1 has 1 explorations on build b1, the limit of exploreAgain \(1\)\./i
	)
	assert.equal(await links.getByRole('link', { name: shortId(String(fix.work_id)) }).count(), 1)
})
