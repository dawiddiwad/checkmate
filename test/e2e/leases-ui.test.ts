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

const prepareScript = "console.log('seeded ' + process.env.CHECKMATE_MARKER)\n"
const finished = JSON.stringify({ reason: 'Nothing to record.', rulesReason: 'The ticket has no rules.' })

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

// The target shop has a reset command, so its instance local has one slot, and each work needs one account.
// The instance empty has no account, so a work on it is refused. The external consumer ci holds the claims.
async function leased(t: TestContext) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	writeFileSync(join(workspace, 'prepare.mjs'), prepareScript)
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, {})
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = (args: string[], input = '') => command(workspace, env, args, input)
	const ok = async (...args: string[]) => {
		const result = await run(args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok('setup', '--url', app.baseUrl, '--target', 'shop', '--reset', `${process.execPath} prepare.mjs`)
	await ok('target', 'lease', 'set', 'shop', 'account', '--per', 'work')
	await ok('target', 'resource', 'add', 'shop', 'local', 'account', 'acc1', '--facts', 'Sales user')
	await ok('target', 'instance', 'add', 'shop', 'empty', '--entry', `web=${app.baseUrl}`)
	const saved = await run(
		['services', 'save'],
		JSON.stringify({ ...defaultServices, qa: { consumer: 'external', name: 'ci' } })
	)
	assert.equal(saved.code, 0, saved.output)
	const explore = async (planId: string, instance = 'local') => {
		await ok('plan', 'open', planId, '--target', 'shop', '--objective', 'Test the quote.', '--source', 'ticket.md')
		return (await ok(
			'explore',
			'start',
			planId,
			'--build',
			'b1',
			'--level',
			'smoke',
			'--allow',
			'Read',
			'--instance',
			instance
		)) as { workId: string; explorationId: string }
	}
	const claim = async (workId: string) =>
		(await ok('work', 'claim', workId, '--consumer', 'ci', '--kind', 'external', '--seconds', '600'))
			.token as string
	const lease = async (token: string) => (await run(['lease', 'request', '--token', token])).body
	const finish = async (token: string) => {
		const result = await run(['work', 'finish', '--token', token, '--reply'], finished)
		assert.equal(result.code, 0, result.output)
	}
	return { workspace, ok, explore, claim, lease, finish }
}

async function browserPage(t: TestContext, url: string) {
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'lease page errors'))
	return page
}

function leaseRows(page: Page, part: string) {
	return page.getByRole('table', { name: `${part} leases` }).locator('tbody tr')
}

async function rowTexts(page: Page, part: string) {
	return (await leaseRows(page, part).allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').trim())
}

async function linkOf(page: Page, part: string, workId: string) {
	return leaseRows(page, part)
		.getByRole('link', { name: shortId(workId) })
		.first()
		.getAttribute('href')
}

test('The review UI shows who holds a lease, which work waits and why, and which request was refused; a reload after the holder finishes shows the new holder', async ({
	t,
}) => {
	const { workspace, explore, claim, lease, finish } = await leased(t)
	const holder = await explore('p1')
	const waiter = await explore('p2')
	const refused = await explore('p3', 'empty')
	const holderToken = await claim(holder.workId)
	const waiterToken = await claim(waiter.workId)
	assert.equal((await lease(holderToken)).lease, 'granted')
	assert.equal((await lease(waiterToken)).lease, 'waiting')
	assert.equal((await lease(await claim(refused.workId))).status, 'rejected')
	const waitsFor = `Work ${holder.workId} holds a slot of shop/local. Wait for the work, or stop it: checkmate work cancel ${holder.workId} --reason "<why>".`

	const ui = await startUi({ workspace })
	t.after(() => ui.close())
	const page = await browserPage(t, ui.url)
	await page.goto(new URL('/activity', ui.url).href)
	const held = await rowTexts(page, 'Held')
	assert.deepEqual(
		held.map((text) => [text.split(' ')[0], /(slot|account acc1) of shop\/local/.exec(text)?.[0]]),
		[
			[shortId(holder.workId), 'slot of shop/local'],
			[shortId(holder.workId), 'account acc1 of shop/local'],
		]
	)
	assert.match(held[0], /qa\.explore · p1 .* ci ·/i)
	const waiting = await rowTexts(page, 'Waiting')
	assert.equal(waiting.length, 1)
	assert.match(
		waiting[0],
		new RegExp(`^${shortId(waiter.workId)} qa\\.explore · p2 1 slot, 1 account of shop/local next · `, 'i')
	)
	assert.ok(waiting[0].includes(waitsFor), waiting[0])
	const refusals = await rowTexts(page, 'Refused')
	assert.equal(refusals.length, 1)
	assert.match(refusals[0], new RegExp(`^${shortId(refused.workId)} qa\\.explore · p3 `, 'i'))
	assert.ok(refusals[0].includes('The work needs 1 of the kind account, and instance shop/empty has 0.'), refusals[0])
	assert.equal(await linkOf(page, 'Held', holder.workId), `/work/${holder.workId}`)
	assert.equal(await linkOf(page, 'Waiting', waiter.workId), `/work/${waiter.workId}`)
	assert.equal(await linkOf(page, 'Refused', refused.workId), `/work/${refused.workId}`)
	const open = page.getByRole('table', { name: 'Open work' })
	assert.match(await open.locator(`[data-key="work:${holder.workId}"]`).innerText(), /lease granted/i)
	assert.match(await open.locator(`[data-key="work:${waiter.workId}"]`).innerText(), /lease waiting/i)

	await page.goto(new URL(`/work/${waiter.workId}`, ui.url).href)
	const own = page.getByRole('table', { name: 'Leases of this work' }).locator('tbody tr')
	assert.equal(await own.count(), 2)
	assert.match(await own.first().innerText(), /Waiting\s+slot of shop\/local/i)
	assert.ok((await own.first().innerText()).includes(waitsFor))
	await page.goto(new URL(`/work/${holder.workId}`, ui.url).href)
	assert.match(
		await page.getByRole('table', { name: 'Events of this work' }).innerText(),
		/lease\s+ci\s+2 leases granted/i
	)
	await page.goto(new URL(`/work/${refused.workId}`, ui.url).href)
	assert.match(
		await page.getByRole('table', { name: 'Leases of this work' }).innerText(),
		/Refused[\s\S]*instance shop\/empty has 0\./i
	)

	await page.goto(new URL(`/explorations/${waiter.explorationId}`, ui.url).href)
	const banner = page.locator('[data-key="lease-wait"]')
	assert.match(await banner.innerText(), new RegExp(`Waits for a lease\\. ${waitsFor}`))
	assert.equal(await banner.getByRole('link').getAttribute('href'), `/work/${waiter.workId}`)

	await finish(holderToken)
	assert.equal((await lease(waiterToken)).lease, 'granted')
	await page.goto(new URL('/activity', ui.url).href)
	assert.deepEqual(
		(await rowTexts(page, 'Held')).map((text) => text.split(' ')[0]),
		[shortId(waiter.workId), shortId(waiter.workId)]
	)
	assert.equal(await page.getByRole('table', { name: 'Waiting leases' }).count(), 0)
	await page.goto(new URL(`/explorations/${waiter.explorationId}`, ui.url).href)
	await page.locator('[data-region="exploration-banner"]').waitFor()
	assert.equal(await page.locator('[data-key="lease-wait"]').count(), 0)
})
