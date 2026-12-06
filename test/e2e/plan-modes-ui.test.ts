import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import type { Browser } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { actor, directory, endProcessesIn, planRequest, store, target } from '../support.ts'
import { all, type Store } from '../../plugin/src/store.ts'
import { openPlan } from '../../plugin/src/plans.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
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
			assert.match(refused.text, /Only a person sends a form of the review UI\. .* Nothing is recorded\./)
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
