import type { Browser, Page } from 'playwright-core'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { requestHookName, uiFilePath } from '../plugin/src/sessions.ts'
import { startUi } from '../plugin/src/ui/server.ts'
import { damageOracleWork, human, seedDemo, seedServices, type ServiceStates } from './ui-demo.ts'

// click names an element to click before the screenshot, for a dialog or an open item.
type Shot = { screen: string; route: string; design: string; click?: string; waitFor?: string }
type Variant = keyof typeof variants

const variants = {
	crt: { theme: 'crt', effects: 'on' },
	contrast: { theme: 'contrast', effects: 'on' },
	plain: { theme: 'crt', effects: 'off' },
}
const viewport = { width: 1440, height: 900 }

const output = process.argv[2]
const only = process.argv.slice(3)
const executablePath = process.env.CHECKMATE_BROWSER_EXECUTABLE
if (!output) {
	console.error('Usage: node scripts/ui-screenshots.ts <output directory> [screen ...]')
	process.exit(1)
}

function liveShots(seeded: ServiceStates): Shot[] {
	return [
		{ screen: 'chat-live', route: `/chats/${seeded.chats.live}`, design: 'ScreenPlanChats' },
		{ screen: 'chats', route: '/chats', design: 'ScreenPlanChats' },
		{ screen: 'permissions', route: '/permissions', design: 'ScreenPermissions' },
		{ screen: 'activity', route: '/activity', design: 'ScreenActivity' },
	]
}

// Taken last: the store has an oracle work that cannot be read.
function problemShots(): Shot[] {
	return [
		{ screen: 'plans-problems', route: '/', design: 'ScreenPlans' },
		{ screen: 'plan-needs-problems', route: '/plans/search?view=needs', design: 'ScreenNeedsYou' },
	]
}

function planShots(): Shot[] {
	return [
		{ screen: 'plans', route: '/', design: 'ScreenPlans' },
		{ screen: 'setup', route: '/setup', design: 'ScreenTargets' },
		{ screen: 'new', route: '/new', design: 'ScreenNewRequest' },
		{ screen: 'actor', route: '/actor', design: 'SetupRow' },
		{ screen: 'plan-needs', route: '/plans/checkout?view=needs', design: 'ScreenNeedsYou' },
		{ screen: 'plan-all', route: '/plans/checkout?view=all', design: 'ScreenNeedsYou' },
		{ screen: 'plan-item', route: '/plans/checkout?view=needs&item=g:G2', design: 'ScreenItem' },
		{ screen: 'plan-expired-oracle', route: '/plans/coupons?view=needs', design: 'ScreenNeedsYou' },
		{ screen: 'plan-revision', route: '/plans/checkout@2', design: 'ScreenPlanOverview' },
		{ screen: 'plan-rules', route: '/plans/checkout?view=rules', design: 'ScreenPlanOverview' },
		{ screen: 'plan-rule', route: '/plans/checkout?view=rule:R2', design: 'ScreenPlanOverview' },
		{ screen: 'plan-history', route: '/plans/account@7?history=all#history', design: 'PlanVersion' },
		{ screen: 'plan-gap', route: '/plans/checkout@2/gaps/G2', design: 'ScreenItem' },
		{ screen: 'plan-edit', route: '/plans/checkout@2/edit', design: 'ScreenNewRequest' },
		{ screen: 'plan-request', route: '/plans/checkout/request', design: 'ScreenPlanOverview' },
		{ screen: 'plan-chats', route: '/plans/checkout?chat=list', design: 'ScreenPlanChats' },
		{ screen: 'plan-needs-build', route: '/plans/catalog-import/request', design: 'ScreenPlanOverview' },
		{ screen: 'plan-build-requested', route: '/plans/wishlist/request', design: 'ScreenPlanOverview' },
		{ screen: 'plan-qa-plan-taken', route: '/plans/loyalty/request', design: 'ScreenPlanOverview' },
		{ screen: 'plan-needs-revision', route: '/plans/gift-cards@1', design: 'ScreenPlanOverview' },
		{ screen: 'plan-links', route: '/plans/gift-cards@1#links', design: 'ScreenPlanOverview' },
		{ screen: 'plan-defects-fix', route: '/plans/gift-wrap@1', design: 'ScreenPlanOverview' },
		{ screen: 'plan-ready-to-promote', route: '/plans/shipping@1', design: 'ScreenPlanOverview' },
		{ screen: 'plan-steps', route: '/plans/return-approval@1#T1', design: 'ScreenPlanOverview' },
		{
			screen: 'plan-edit-steps',
			route: '/plans/return-approval@1/edit#edit-tests',
			design: 'ScreenNewRequest',
			click: '[data-noun="step"] [data-fold-toggle]',
		},
		{ screen: 'request-edit', route: '/plans/wishlist/request/edit', design: 'ScreenNewRequest' },
		{ screen: 'plans-archived', route: '/archived', design: 'ScreenPlans' },
		{
			screen: 'plan-delete',
			route: '/archived',
			design: 'ConfirmDialog',
			click: '[data-record-action="delete"]',
			waitFor: '[data-delete-summary]',
		},
	]
}

function recordShots(seeded: ServiceStates): Shot[] {
	return [
		{ screen: 'plan-chat', route: `/plans/checkout?chat=${seeded.chats.planChat}`, design: 'ScreenPlanChats' },
		{ screen: 'chat-ended', route: `/chats/${seeded.chats.ended}`, design: 'ScreenPlanChats' },
		{ screen: 'request-failed', route: `/requests/${seeded.chats.failed}`, design: 'ScreenPlanChats' },
		{ screen: 'exploration', route: '/explorations/x-2', design: 'ScreenTesters' },
		{
			screen: 'exploration-lease-wait',
			route: `/explorations/${seeded.explorations.leaseWait}`,
			design: 'ScreenTesters',
		},
		{ screen: 'exploration-question', route: '/explorations/x-4/questions/k1/Q1', design: 'ScreenItem' },
		{ screen: 'exploration-claim', route: '/explorations/x-2/claims/a1/D1', design: 'ScreenItemDefect' },
		{
			screen: 'exploration-evidence',
			route: '/plans/checkout?view=all&item=c:a1/D1&file=0',
			design: 'EvidenceViewer',
		},
		{
			screen: 'plan-rule-evidence',
			route: '/plans/coupons?view=rule:C3&item=c:k1/D3&file=0',
			design: 'EvidenceViewer',
		},
		{ screen: 'runs', route: '/runs', design: 'ScreenRuns' },
		{ screen: 'run', route: '/runs/run-7', design: 'ScreenRunDetail' },
		{ screen: 'run-gap', route: '/runs/run-7?item=gap:G4', design: 'ScreenRunDetail' },
		{ screen: 'run-finding', route: '/runs/run-7?item=finding%3AF1', design: 'ScreenRunDetail' },
		{
			screen: 'run-evidence-full',
			route: '/runs/run-7?item=finding%3AF1',
			design: 'EvidenceViewer',
			click: '[data-label="T2-quote.yaml"] a[data-view]',
			waitFor: '[data-viewer-text]',
		},
		{ screen: 'run-execute', route: '/runs/run-9', design: 'ScreenRunDetail' },
		{ screen: 'run-execute-requested', route: '/runs/run-8', design: 'ScreenRunDetail' },
		{ screen: 'run-steps', route: '/runs/run-12?item=test%3AT1', design: 'ScreenRunDetail' },
		{ screen: 'log', route: '/log', design: 'ScreenLog' },
		{ screen: 'permission-decided', route: seeded.permissions.decided, design: 'ScreenPermissions' },
	]
}

function settingsShots(): Shot[] {
	return [
		{ screen: 'settings-targets', route: '/settings/targets', design: 'ScreenTargets' },
		{ screen: 'settings-target', route: '/settings/targets/shop-local', design: 'ScreenTargets' },
		{ screen: 'settings-target-leases', route: '/settings/targets/crm-local', design: 'ScreenTargets' },
		{ screen: 'settings-target-edit', route: '/settings/targets/shop-local/edit', design: 'ScreenTargets' },
		{ screen: 'settings-recipes', route: '/settings/recipes', design: 'ScreenRecipes' },
		{ screen: 'settings-recipe', route: '/settings/recipes/playwright-cli', design: 'ScreenRecipes' },
		{ screen: 'settings-harness', route: '/settings/harness', design: 'ScreenSettingsHarness' },
		{ screen: 'settings-services', route: '/settings/services', design: 'none — SetupRow BIOS page' },
		{
			screen: 'settings-services-next',
			route: '/settings/services?section=next',
			design: 'none — SetupRow BIOS page',
		},
	]
}

function workShots(seeded: ServiceStates): Shot[] {
	const work = (screen: string, workId: string) => ({
		screen,
		route: `/work/${workId}`,
		design: 'none — ScreenItem / ScreenNewRequest pattern',
	})
	return [
		work('work-human-route', seeded.work.factoryBuild),
		work('work-taken', seeded.work.qaPlan),
		work('work-oracle-answer', seeded.work.oracleAnswer),
		work('work-qa-execute', seeded.work.qaExecute),
		work('work-factory-fix', seeded.work.factoryFix),
		work('work-factory-delivered', seeded.work.factoryDelivered),
		work('work-failed', seeded.work.failed),
		work('work-expired', seeded.work.expired),
		work('work-lease-wait', seeded.work.leaseWait),
		work('work-fenced', seeded.work.fenced),
		work('work-link', seeded.work.linked),
		work('work-ai-decision', seeded.work.aiDecision),
	]
}

async function openVariant(browser: Browser, url: string, variant: Variant) {
	const context = await browser.newContext({ viewport, deviceScaleFactor: 1 })
	await context.addCookies([
		{ name: 'checkmate_actor', value: human, url },
		{ name: 'checkmate_theme', value: variants[variant].theme, url },
		{ name: 'checkmate_effects', value: variants[variant].effects, url },
	])
	return context.newPage()
}

async function capture(page: Page, url: string, directory: string, shot: Shot, variant: Variant) {
	const response = await page.goto(new URL(shot.route, url).href)
	await page.locator('[data-live]:not([hidden])').waitFor()
	await page.evaluate(() => document.fonts.ready)
	await page.getByText('Loading models').waitFor({ state: 'hidden' })
	if (shot.click) await page.locator(shot.click).first().click()
	if (shot.waitFor) await page.locator(shot.waitFor).first().waitFor()
	const name = `${shot.screen}--${variant}.png`
	await page.screenshot({ path: join(directory, name) })
	const status = response?.status() ?? 0
	if (status >= 400) console.error(`${shot.route} answered HTTP ${status}`)
	return { name, status }
}

async function captureAll(pages: Record<Variant, Page>, url: string, directory: string, shot: Shot) {
	const [crt, contrast, plain] = await Promise.all(
		(['crt', 'contrast', 'plain'] as const).map((variant) => capture(pages[variant], url, directory, shot, variant))
	)
	console.log(join(directory, crt.name))
	return {
		...shot,
		files: { crt: crt.name, contrast: contrast.name, plain: plain.name },
		...([crt, contrast, plain].some((item) => item.status >= 400) ? { status: crt.status } : {}),
	}
}

const catalogOnly = `#!${process.execPath}
const args = process.argv.slice(2)
if (!args.includes('--no-session-persistence') || !args.includes('{"disableAllHooks":true}')) {
	console.error('The screenshot workspace runs no agent.')
	process.exit(1)
}
const models = [
	{ value: 'haiku', displayName: 'Haiku', supportedEffortLevels: [] },
	{ value: 'sonnet', displayName: 'Sonnet', supportedEffortLevels: ['low', 'medium', 'high'] },
	{ value: 'opus', displayName: 'Opus', supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'] },
]
console.log(JSON.stringify({ type: 'control_response', response: { request_id: 'checkmate-models', subtype: 'success', response: { models } } }))
`

function noAgentPath() {
	const folder = mkdtempSync(join(tmpdir(), 'checkmate-no-agent-'))
	writeFileSync(join(folder, 'claude'), catalogOnly, { mode: 0o755 })
	return folder
}

function askPermission(url: string, workspace: string, requestId: string) {
	const { hookToken } = JSON.parse(readFileSync(uiFilePath(workspace), 'utf8')) as { hookToken: string }
	fetch(new URL(`/hooks/permission/${requestHookName}/${requestId}`, url), {
		method: 'POST',
		headers: { Authorization: `Bearer ${hookToken}`, 'Content-Type': 'application/json' },
		body: JSON.stringify({
			hook_event_name: 'PermissionRequest',
			tool_name: 'Bash',
			tool_input: { command: 'git log --oneline -5' },
			cwd: workspace,
		}),
	}).catch(() => {})
}

async function untilPermissionOpen(url: string) {
	for (let tries = 0; tries < 100; tries++) {
		const reply = await fetch(new URL('/permissions', url), { redirect: 'manual' })
		if (reply.headers.get('location')?.startsWith('/permissions/')) return
		await setTimeout(50)
	}
	throw Error('The permission request of the running chat turn did not open.')
}

const directory = resolve(output)
mkdirSync(directory, { recursive: true })
const workspace = mkdtempSync(join(tmpdir(), 'checkmate-ui-demo-'))
const noAgent = noAgentPath()
seedDemo(workspace)
const seeded = seedServices(workspace)
const ui = await startUi({ workspace, env: { ...process.env, PATH: noAgent } })
const browser = await chromium.launch({ executablePath })

try {
	askPermission(ui.url, workspace, seeded.chats.running)
	await untilPermissionOpen(ui.url)
	const pages = {
		crt: await openVariant(browser, ui.url, 'crt'),
		contrast: await openVariant(browser, ui.url, 'contrast'),
		plain: await openVariant(browser, ui.url, 'plain'),
	}
	const shots = [
		...liveShots(seeded),
		...planShots(),
		...recordShots(seeded),
		...settingsShots(),
		...workShots(seeded),
	]
	const index = []
	for (const shot of shots.filter((item) => !only.length || only.includes(item.screen)))
		index.push(await captureAll(pages, ui.url, directory, shot))
	const damaged = problemShots().filter((item) => !only.length || only.includes(item.screen))
	if (damaged.length) damageOracleWork(workspace)
	for (const shot of damaged) index.push(await captureAll(pages, ui.url, directory, shot))
	if (!only.length) writeFileSync(join(directory, 'index.json'), JSON.stringify(index, null, 2) + '\n')
	if (index.some((item) => 'status' in item)) process.exitCode = 1
} finally {
	await browser.close()
	await ui.close()
	rmSync(workspace, { recursive: true, force: true })
	rmSync(noAgent, { recursive: true, force: true })
}
