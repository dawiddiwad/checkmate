import type { Page } from 'playwright-core'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { chromium } from 'playwright-core'
import { startUi } from '../plugin/src/ui/server.ts'
import { human, seedDemo } from './ui-demo.ts'

const output = process.argv[2]
const executablePath = process.env.CHECKMATE_BROWSER_EXECUTABLE
if (!output) {
	console.error('Usage: node scripts/ui-screenshots.ts <output directory>')
	process.exit(1)
}

const directory = resolve(output)
mkdirSync(directory, { recursive: true })
const workspace = mkdtempSync(join(tmpdir(), 'checkmate-ui-demo-'))
seedDemo(workspace)
const ui = await startUi({ workspace })
const browser = await chromium.launch({ executablePath })

async function open(theme: 'crt' | 'contrast', width: number, height = 900) {
	const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2 })
	await context.addCookies([
		{ name: 'checkmate_actor', value: human, url: ui.url },
		{ name: 'checkmate_theme', value: theme, url: ui.url },
	])
	return context.newPage()
}

async function shot(page: Page, path: string, name: string, fullPage = true) {
	await page.goto(new URL(path, ui.url).href)
	await page.locator('[data-live]:not([hidden])').waitFor()
	await page.evaluate(() => document.fonts.ready)
	await page.screenshot({ path: join(directory, `${name}.png`), fullPage })
	console.log(join(directory, `${name}.png`))
}

try {
	const page = await open('crt', 1280)
	await shot(page, '/', 'plans')
	await shot(page, '/plans/checkout', 'needs')
	await shot(page, '/plans/checkout@2', 'plan-detail')
	await shot(page, '/plans/account@7', 'plan-history')
	await shot(page, '/plans/checkout@2/edit', 'plan-edit')
	await shot(page, '/plans/checkout@2/gaps/G2', 'gap-answer')
	await shot(page, '/runs', 'runs')
	await shot(page, '/runs/run-7', 'run-detail')
	await page.goto(new URL('/runs/run-7', ui.url).href)
	await page.locator('#rationale').fill('The failure is the known stacking defect. Release is blocked by F1.')
	await page.getByRole('button', { name: 'Accept run-7' }).click()
	await page.screenshot({ path: join(directory, 'run-confirm.png'), fullPage: false })
	console.log(join(directory, 'run-confirm.png'))
	await shot(page, '/log', 'log')
	await page.goto(new URL('/runs/run-7', ui.url).href)
	await page.getByText('Download report').click()
	await page.screenshot({ path: join(directory, 'run-download.png'), fullPage: false })
	console.log(join(directory, 'run-download.png'))
	const phone = await open('crt', 390, 844)
	await shot(phone, '/runs/run-7', 'run-phone')
	await shot(phone, '/', 'plans-phone')
	await shot(phone, '/plans/search@1/edit', 'plan-edit-phone')
	const contrast = await open('contrast', 1280)
	await shot(contrast, '/', 'plans-contrast')
	await shot(contrast, '/plans/checkout', 'needs-contrast')
	await shot(contrast, '/plans/checkout@2', 'plan-contrast', false)
	await shot(contrast, '/runs/run-7', 'run-contrast')
	await contrast.evaluate(() => document.querySelector('#findings')?.scrollIntoView({ block: 'start' }))
	await contrast.screenshot({ path: join(directory, 'run-gap-contrast.png') })
	console.log(join(directory, 'run-gap-contrast.png'))
	await shot(contrast, '/settings/targets', 'settings-targets-contrast')
	await shot(contrast, '/settings/targets/shop-local', 'settings-target-contrast', false)
} finally {
	await browser.close()
	await ui.close()
	rmSync(workspace, { recursive: true, force: true })
}
