import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { Browser, Page } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { directory } from '../support.ts'
import { binary as cli, stopProcess } from './packed-cli.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { closeStore, openStore } from '../../plugin/src/index.ts'
import { workFolder } from '../../plugin/src/explorations.ts'
import { keepWorkFiles } from '../../plugin/src/explorers.ts'
import { seedDemo, seedServices } from '../../scripts/ui-demo.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

async function startUi(t: TestContext, workspace: string) {
	const server = spawn(cli, ['ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	t.after(() => stopProcess(server))
	let output = ''
	return new Promise<string>((resolve, reject) => {
		server.stdout.on('data', (chunk: Buffer) => {
			output += chunk.toString()
			try {
				const url = JSON.parse(output.split('\n')[0]).url
				if (url) resolve(url)
			} catch {}
		})
		server.once('exit', (code) => reject(new Error(`UI exited ${code}: ${output}`)))
	})
}

function keepReport(workspace: string) {
	const folder = join(workspace, workFolder('x-2', 'a1'))
	mkdirSync(folder, { recursive: true })
	writeFileSync(join(folder, 'report.md'), '# Report of a1\n\nThe SPRING code stacks with the loyalty credit.\n')
	const store = openStore(workspace)
	try {
		keepWorkFiles(store, 'checkmate-agent', 'x-2', 'a1', 'test')
	} finally {
		closeStore(store)
	}
}

async function defectEvidence(t: TestContext, path = '/runs/run-7?item=finding%3AF1', ready = '[data-evidence]') {
	const workspace = directory(t)
	seedDemo(workspace)
	if (!path.startsWith('/runs/')) seedServices(workspace)
	if (path.startsWith('/explorations/')) keepReport(workspace)
	const url = await startUi(t, workspace)
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'evidence UI page errors'))
	await page.goto(new URL(path, url).href)
	await page.waitForFunction((wanted) => document.activeElement?.matches(wanted), ready)
	return { page, url }
}

function focusedLabel(page: Page) {
	return page.evaluate(() => document.activeElement?.getAttribute('data-label') ?? null)
}

function hintFor(page: Page, cap: string, text: string) {
	return page.waitForFunction(
		([wanted, said]) =>
			document.querySelector(`[data-hints] [data-cap="${wanted}"]`)?.textContent?.trim().endsWith(said),
		[cap, text]
	)
}

async function keyTo(page: Page, label: string) {
	for (let tries = 0; tries < 10 && (await focusedLabel(page)) !== label; tries++)
		await page.keyboard.press('ArrowDown')
	assert.equal(await focusedLabel(page), label)
}

function tile(page: Page, name: string) {
	return page.locator(`[data-evidence][data-label="${name}"]`)
}

test('Open the full view of the evidence of a defect from the keyboard and return to the same row', async ({ t }) => {
	const { page } = await defectEvidence(t)
	const viewer = page.locator('[data-viewer]')
	await keyTo(page, 'T2-quote.yaml')
	await hintFor(page, '→', 'full view')
	await page.keyboard.press('Enter')
	await viewer.waitFor({ state: 'visible' })
	assert.equal(await viewer.locator('[data-viewer-name]').textContent(), 'T2-quote.yaml')
	await hintFor(page, '←', 'preview')
	assert.match((await viewer.locator('[data-viewer-meta]').textContent()) ?? '', /^Text · 95 B · 2 of 6$/)
	assert.match(
		(await viewer.locator('[data-viewer-supports]').textContent()) ?? '',
		/Supports F1 The promotion stacks/
	)
	await page.keyboard.press('ArrowDown')
	await page.waitForFunction(() => document.querySelector('[data-viewer-name]')?.textContent === 'T2-server.txt')
	await page.keyboard.press('ArrowLeft')
	await viewer.waitFor({ state: 'hidden' })
	assert.equal(await focusedLabel(page), 'T2-server.txt')
	await page.keyboard.press('ArrowRight')
	await viewer.waitFor({ state: 'visible' })
	await page.keyboard.press('k')
	await page.waitForFunction(() => document.querySelector('[data-viewer-name]')?.textContent === 'T2-quote.yaml')
	await page.keyboard.press('Escape')
	await viewer.waitFor({ state: 'hidden' })
	assert.equal(await focusedLabel(page), 'T2-quote.yaml')
	await page.keyboard.press('?')
	assert.match(
		(await page.locator('[data-keys-table]').textContent()) ?? '',
		/In the full view of evidence[\s\S]*Show the previous or next evidence/
	)
})

test('YAML, txt, and text with no extension render as text inline and in the full view', async ({ t }) => {
	const { page } = await defectEvidence(t)
	for (const [name, text] of [
		['T2-quote.yaml', 'loyaltyPLN: 20'],
		['T2-server.txt', 'loyalty credit applied (-20 PLN)'],
		['T2-response-headers', 'x-pricing-rule: stack'],
	]) {
		const shown = tile(page, name)
		assert.match((await shown.locator('pre').textContent()) ?? '', new RegExp(text.replace(/[()]/g, '\\$&')))
		assert.equal(await shown.getByText('Checkmate does not preview').count(), 0)
	}
	await keyTo(page, 'T2-response-headers')
	await page.keyboard.press('Enter')
	const full = page.locator('[data-viewer] [data-viewer-text]')
	await full.filter({ hasText: 'x-pricing-rule: stack' }).waitFor()
	assert.equal(await page.locator('[data-viewer] [data-viewer-note]').isHidden(), true)
})

test('A binary file is never previewed, and a video shows a player', async ({ t }) => {
	const { page, url } = await defectEvidence(t)
	const archive = tile(page, 'T2-trace.zip')
	assert.equal(
		(await archive.locator('.e84-evidence__none').innerText()).replace(/\s+/g, ' ').trim(),
		'ZIP file · 40 B. Checkmate does not preview a binary file.'
	)
	assert.equal(await archive.locator('pre, img, iframe, video').count(), 0)
	const href = await archive.locator('a[download]').getAttribute('href')
	const served = await fetch(new URL(href!, url))
	assert.match(served.headers.get('content-disposition') ?? '', /^attachment;/)
	await keyTo(page, 'T2-trace.zip')
	await page.keyboard.press('Enter')
	const viewer = page.locator('[data-viewer]')
	await viewer.locator('[data-viewer-note]').waitFor({ state: 'visible' })
	assert.equal(await viewer.locator('[data-viewer-full]').isHidden(), true)
	assert.equal(await viewer.locator('[data-viewer-text]').textContent(), '')
	await page.keyboard.press('Escape')
	await viewer.waitFor({ state: 'hidden' })
	const clip = tile(page, 'T2-checkout.webm')
	assert.equal(await clip.locator('video').count(), 1)
	assert.equal(await clip.locator('.e84-evidence__play').count(), 1)
	await page.keyboard.press('ArrowUp')
	assert.equal(await focusedLabel(page), 'T2-checkout.webm')
	await page.keyboard.press('Enter')
	const player = viewer.locator('[data-viewer-video]')
	await player.waitFor({ state: 'visible' })
	assert.equal(await player.getAttribute('controls'), '')
	assert.match((await player.getAttribute('src')) ?? '', /^\/evidence\//)
	const video = await fetch(new URL((await player.getAttribute('src'))!, url))
	assert.equal(video.headers.get('content-type'), 'video/webm')
})

test('In the items list, the first Enter on a file shows its preview and the next Enter opens the full view', async ({
	t,
}) => {
	const { page } = await defectEvidence(t, '/plans/checkout?view=all&item=c%3Aa1%2FD1', '[data-sub]')
	const viewer = page.locator('[data-viewer]')
	await keyTo(page, 'a1-checkout.png')
	await hintFor(page, '→', 'preview')
	await page.keyboard.press('ArrowRight')
	await page.waitForURL((address) => address.searchParams.get('file') === '0')
	await page.waitForFunction(() => document.activeElement?.matches('[data-vfile]'))
	assert.equal(await page.locator('[data-vfig="0"] img').isVisible(), true)
	assert.equal(await viewer.isHidden(), true)
	await hintFor(page, '→', 'full view')
	await page.keyboard.press('ArrowRight')
	await viewer.waitFor({ state: 'visible' })
	assert.equal(await viewer.locator('[data-viewer-name]').textContent(), 'a1-checkout.png')
	assert.match((await viewer.locator('[data-viewer-supports]').textContent()) ?? '', /Supports a1\/D1/)
	await page.waitForFunction(() => document.querySelector('[data-viewer-scale]')?.textContent === '100 %')
	await hintFor(page, '←', 'preview')
	assert.match((await viewer.locator('[data-viewer-close]').textContent()) ?? '', /Back to preview/)
	await page.keyboard.press('ArrowDown')
	await viewer.locator('[data-viewer-text]').filter({ hasText: 'SPRING' }).waitFor()
	await page.keyboard.press('Escape')
	await viewer.waitFor({ state: 'hidden' })
	assert.equal(await focusedLabel(page), 'a1-quote.json')
	assert.equal(await page.locator('[data-vfig="1"]').isVisible(), true)
	await page.keyboard.press('ArrowLeft')
	await page.waitForFunction(() => document.activeElement?.matches('[data-sub]'))
	assert.equal(await focusedLabel(page), 'a1-quote.json')
	await page.keyboard.press('Enter')
	await page.waitForURL((address) => address.searchParams.get('file') === '1')
	await page.waitForFunction(() => document.activeElement?.matches('[data-vfile]'))
	await page.keyboard.press('Enter')
	await viewer.locator('[data-viewer-text]').filter({ hasText: 'SPRING' }).waitFor()
	await page.keyboard.press('ArrowLeft')
	await viewer.waitFor({ state: 'hidden' })
	assert.equal(await focusedLabel(page), 'a1-quote.json')
	await page.keyboard.press('Escape')
	await page.waitForFunction(() => document.activeElement?.matches('[data-sub]'))
	assert.equal(await focusedLabel(page), 'a1-quote.json')
})

test('On the replicants page, a tile shows its preview and Enter opens the full view of a found file and a saved file', async ({
	t,
}) => {
	const { page } = await defectEvidence(t, '/explorations/x-2?item=explorer%3Aa1', '[data-row]')
	const viewer = page.locator('[data-viewer]')
	for (const [name, text] of [
		['a1-quote.json', 'SPRING'],
		['report.md', 'loyalty credit'],
	]) {
		await keyTo(page, name)
		assert.equal(await tile(page, name).locator('.e84-evidence__body').isVisible(), true)
		await hintFor(page, '→', 'full view')
		await page.keyboard.press('Enter')
		await viewer.locator('[data-viewer-text]').filter({ hasText: text }).waitFor()
		await hintFor(page, '←', 'preview')
		await page.keyboard.press('ArrowLeft')
		await viewer.waitFor({ state: 'hidden' })
		assert.equal(await focusedLabel(page), name)
	}
	await page.goto(new URL('/explorations/x-2', page.url()).href)
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await keyTo(page, 'a1 · report.md')
	assert.match((await tile(page, 'a1 · report.md').locator('pre').textContent()) ?? '', /SPRING code stacks/)
	await page.keyboard.press('ArrowRight')
	await viewer.locator('[data-viewer-text]').filter({ hasText: 'loyalty credit' }).waitFor()
	await page.keyboard.press('Escape')
	await viewer.waitFor({ state: 'hidden' })
	assert.equal(await focusedLabel(page), 'a1 · report.md')
})
