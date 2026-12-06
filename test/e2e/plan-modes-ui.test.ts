import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { actor, begin, cli, directory, endProcessesIn, planRequest, ready, store, target } from '../support.ts'
import { done, ended, event, launch, launched } from '../explorations.ts'
import { all, type Store } from '../../plugin/src/store.ts'
import { openExploration } from '../../plugin/src/explorations.ts'
import { openPlan, planRequest as storedRequest } from '../../plugin/src/plans.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
import { planStatus } from '../../plugin/src/views.ts'
import { startUi } from '../../plugin/src/ui/server.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

function prepared(t: TestContext) {
	const workspace = directory(t)
	t.after(() => endProcessesIn(workspace))
	const opened = store(t, workspace)
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	return { workspace, opened }
}

async function browserPage(t: TestContext, workspace: string) {
	const ui = await startUi({ workspace })
	t.after(() => ui.close())
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url: ui.url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'plan mode page errors'))
	return { page, url: (path: string) => new URL(path, ui.url).href }
}

function work(opened: Store) {
	return all<{ work_id: string; type: string; subject: string }>(
		opened,
		"SELECT work_id, type, subject FROM work WHERE type LIKE 'qa.%' ORDER BY rowid"
	).map((row) => ({ ...row }))
}

function openPlanMode(opened: Store, planId: string) {
	openPlan(opened, actor, {
		planId,
		target: 'checkout-local@1',
		request: { ...planRequest(), mode: 'plan', build: 'b7' },
	})
}

async function post(page: Page, url: string, fields: Record<string, string>) {
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	return page.request.post(url, { form: { csrf, ...fields } })
}

function qaWork(page: Page) {
	return page.locator('section[aria-labelledby="qa-work"]')
}

test('The New change form in plan mode opens a plan-mode plan and starts no exploration and no work', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	target(opened)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	const { page, url } = await browserPage(t, workspace)
	await page.goto(url('/new'))
	const help = page.locator('[data-mode-help]')
	assert.equal((await help.innerText()).trim(), 'QA explores the target now and sets the rules from what it finds.')
	await page.getByLabel('Ticket file').fill('ticket.md')
	await page.getByLabel('Build', { exact: true }).fill('b7')
	await page.getByText('Plan after the build').click()
	assert.equal(
		(await help.innerText()).trim(),
		'QA waits for the build, then writes the rules and the tests from the context. Checkmate opens the plan and starts no test.'
	)
	await page.getByRole('button', { name: 'Start the test' }).click()
	await page.waitForURL(/\/plans\/ticket\/request$/)
	assert.match(await qaWork(page).innerText(), /Needs build[\s\S]*Plan ticket waits for build b7\./)
	assert.match(await page.locator('#request').innerText(), /Mode\s+plan/)
	const { request } = storedRequest(opened, 'ticket')
	assert.deepEqual([request.mode, request.build], ['plan', 'b7'])
	assert.deepEqual(all(opened, 'SELECT exploration_id FROM explorations'), [])
	assert.deepEqual(all(opened, 'SELECT work_id FROM work'), [])
})

test('The plan page shows the build wait, then the Plan form; Request plan records one qa.plan work, and a second post records none', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	target(opened)
	openPlanMode(opened, 'SHOP-12')
	const { page, url } = await browserPage(t, workspace)
	await page.goto(url('/plans/SHOP-12/request'))
	const block = qaWork(page)
	assert.match(
		await block.innerText(),
		/Needs build\s+waits on factory[\s\S]*checkmate target instance add checkout-local/
	)
	assert.deepEqual(
		(await block.getByRole('button').allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim()),
		['1 Request build']
	)
	const added = cli(workspace, [
		'target',
		'instance',
		'add',
		'checkout-local',
		'b7box',
		'--entry',
		'web=http://127.0.0.1:4174',
		'--build',
		'b7',
	])
	assert.equal(added.code, 0, added.output)
	await page.reload()
	assert.match(await block.innerText(), /Needs plan\s+waits on QA/)
	assert.equal(await block.getByLabel('Build', { exact: true }).inputValue(), 'b7')
	assert.equal(await block.locator('input[name="instance"]:checked').inputValue(), 'b7box')
	await block.getByRole('button', { name: 'Request plan' }).click()
	await page.waitForURL(/\/work\//)
	const [requested] = work(opened)
	assert.deepEqual(work(opened), [{ work_id: requested.work_id, type: 'qa.plan', subject: 'SHOP-12' }])
	assert.ok(page.url().endsWith(`/work/${requested.work_id}`))
	await page.goto(url('/plans/SHOP-12/request'))
	assert.equal(
		await block.getByRole('link', { name: `Open work ${requested.work_id}` }).getAttribute('href'),
		`/work/${requested.work_id}`
	)
	const again = await post(page, url('/plans/SHOP-12/qa/plan'), {
		back: '/plans/SHOP-12/request',
		build: 'b7',
		instance: 'b7box',
	})
	assert.ok(again.url().endsWith(`/work/${requested.work_id}`))
	assert.equal(work(opened).length, 1)
})

test('A refused QA request renders the refusal and records no work', async ({ t }) => {
	const { workspace, opened } = prepared(t)
	target(opened)
	openPlan(opened, actor, { planId: 'SHOP-13', target: 'checkout-local@1', request: planRequest() })
	const { page, url } = await browserPage(t, workspace)
	await page.goto(url('/plans/SHOP-13/request'))
	assert.match(await page.locator('#request').innerText(), /Mode\s+exploratory/)
	const refused = await post(page, url('/plans/SHOP-13/qa/plan'), { back: '/plans/SHOP-13/request', build: 'b7' })
	assert.equal(refused.status(), 422)
	const text = await refused.text()
	assert.match(text, /Nothing was done/)
	assert.match(text, /Plan SHOP-13 is in exploratory mode\. qa\.plan writes the tests of a plan in plan mode\./)
	assert.match(text, /href="\/plans\/SHOP-13\/request"/)
	assert.deepEqual(work(opened), [])
})

test('Execute on the run page of a started run requests qa.execute work, and the plan page then links to it', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	ready(opened)
	begin(opened, 'run-1', ['T1', 'T2'])
	const { page, url } = await browserPage(t, workspace)
	await page.goto(url('/plans/checkout@2'))
	assert.match(await qaWork(page).innerText(), /Run in progress[\s\S]*Execute run-1/)
	await page.goto(url('/runs/run-1'))
	await page.getByRole('button', { name: 'Execute run-1' }).click()
	await page.waitForURL(/\/work\//)
	const [requested] = work(opened)
	assert.deepEqual(work(opened), [{ work_id: requested.work_id, type: 'qa.execute', subject: 'run-1' }])
	await page.goto(url('/plans/checkout@2'))
	assert.equal(
		await qaWork(page)
			.getByRole('link', { name: `Open work ${requested.work_id}` })
			.getAttribute('href'),
		`/work/${requested.work_id}`
	)
})

test('An explored exploratory plan shows why its rules are not clean and offers Explore again on the build', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	target(opened)
	openPlan(opened, actor, { planId: 'SHOP-14', target: 'checkout-local@1', request: planRequest() })
	openExploration(opened, 'checkmate', { planId: 'SHOP-14', build: 'b5', explorationId: 'x-1', instance: 'local' })
	event(opened, 'x-1', { step: 'start', detail: { ...launch, explorers: 1 } })
	event(opened, 'x-1', { step: 'supervisor', detail: { pid: process.pid } })
	launched(opened, 'x-1', 'k1')
	ended(opened, 'x-1', 'k1', [
		{ kind: 'criterion', id: 'C1', rule: 'R1', text: 'Checked R1.', verdict: 'ok', saw: 'The total is 400 PLN.' },
	])
	done(opened, 'x-1')
	const status = planStatus(opened, 'SHOP-14')
	assert.equal(status.state, 'ready_to_test')
	assert.equal(status.clean?.clean, false)
	const added = cli(workspace, [
		'target',
		'instance',
		'add',
		'checkout-local',
		'b5box',
		'--entry',
		'web=http://127.0.0.1:4174',
		'--build',
		'b5',
	])
	assert.equal(added.code, 0, added.output)
	const { page, url } = await browserPage(t, workspace)
	await page.goto(url('/plans/SHOP-14/request'))
	const block = qaWork(page)
	await block.getByRole('heading', { name: 'Rules are not clean on build b5' }).waitFor()
	assert.deepEqual(
		(await block.locator('ul li').allInnerTexts()).map((line) => line.trim()),
		status.clean?.reasons
	)
	const again = block.locator('form[action="/plans/SHOP-14/test"]')
	assert.equal(await again.locator('input[name="build"]').inputValue(), 'b5')
	assert.equal(await again.locator('input[name="instance"]').inputValue(), 'b5box')
	assert.equal(await again.getByRole('button', { name: 'Explore again' }).count(), 1)
	assert.deepEqual(work(opened), [])
})

const postForm = `fetch(process.argv[1], {
	method: 'POST',
	headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' },
	body: process.argv[2],
	redirect: 'manual',
}).then(async (reply) => process.stdout.write(JSON.stringify({ status: reply.status, text: await reply.text() })))`

const viaParent = `const { spawnSync } = require('node:child_process')
const env = { ...process.env }
delete env.CHECKMATE_OWNER
const child = spawnSync(process.execPath, ['-e', process.argv[1], ...process.argv.slice(2)], { env, encoding: 'utf8' })
process.stdout.write(child.stdout)`

function postFrom(code: string, mark: boolean, ...args: string[]) {
	const env = { ...process.env }
	delete env.CHECKMATE_OWNER
	const child = spawn(process.execPath, ['-e', code, ...args], {
		env: mark ? { ...env, CHECKMATE_OWNER: 'f'.repeat(32) } : env,
		timeout: 20000,
	})
	let output = ''
	let error = ''
	child.stdout.on('data', (part) => (output += part))
	child.stderr.on('data', (part) => (error += part))
	return new Promise<{ status: number; text: string }>((resolve, reject) =>
		child.on('close', () => (output ? resolve(JSON.parse(output)) : reject(Error(error || 'No reply.'))))
	)
}

test('A QA request from a process of a claim is refused and records no work, also from a child of a marked process; the same post from an unmarked process is accepted', async ({
	t,
}) => {
	const { workspace, opened } = prepared(t)
	target(opened)
	openPlan(opened, actor, {
		planId: 'SHOP-15',
		target: 'checkout-local@1',
		request: { ...planRequest(), mode: 'plan' },
	})
	const { page, url } = await browserPage(t, workspace)
	await page.goto(url('/plans/SHOP-15/request'))
	const csrf = await page.locator('input[name="csrf"]').first().inputValue()
	const form = new URLSearchParams({ csrf, back: '/plans/SHOP-15/request', build: 'b1' }).toString()
	const target15 = url('/plans/SHOP-15/qa/plan')
	const lsof = !spawnSync('lsof', ['-v']).error
	const marked = await postFrom(postForm, true, target15, form)
	const nested = await postFrom(viaParent, true, postForm, target15, form)
	if (lsof) {
		for (const refused of [marked, nested]) {
			assert.equal(refused.status, 422)
			assert.match(
				refused.text,
				/A process of a claim cannot send a form of the review UI\. Nothing is recorded\./
			)
		}
		assert.deepEqual(work(opened), [])
	} else assert.equal(marked.status, 303)
	const person = await postFrom(postForm, false, target15, form)
	assert.equal(person.status, 303)
	assert.deepEqual(
		work(opened).map((item) => item.type),
		['qa.plan']
	)
})
