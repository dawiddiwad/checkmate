import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import type { Browser, Page } from 'playwright-core'
import { test, type TestContext } from '../context.ts'
import { directory } from '../support.ts'
import { binary as cli, stopProcess } from './packed-cli.ts'
import { check, seedDemo } from '../../scripts/ui-demo.ts'
import { approvePlan, beginRun, openPlan, patchPlan } from '../../plugin/src/index.ts'
import { addResource, resourceList } from '../../plugin/src/leases.ts'
import { closeStore, one, openStore } from '../../plugin/src/store.ts'
import { planRequest, planRevision } from '../../plugin/src/plans.ts'
import { instanceList, targetRevision } from '../../plugin/src/targets.ts'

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

async function demo(t: TestContext) {
	const workspace = directory(t)
	seedDemo(workspace)
	const url = await startUi(t, workspace)
	const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'records UI page errors'))
	const go = (path: string) => page.goto(new URL(path, url).href)
	return { workspace, page, go }
}

function withStore<T>(workspace: string, view: (store: ReturnType<typeof openStore>) => T) {
	const store = openStore(workspace)
	try {
		return view(store)
	} finally {
		closeStore(store)
	}
}

function focused(page: Page) {
	return page.evaluate(() => document.activeElement?.getAttribute('data-key') ?? null)
}

async function pressUntil(page: Page, key: string, wanted: string) {
	for (let tries = 0; tries < 80 && (await focused(page)) !== wanted; tries++) await page.keyboard.press(key)
	assert.equal(await focused(page), wanted)
}

async function saved(page: Page, path: string) {
	const open = page.locator('[data-record-status] a.e84-btn')
	await Promise.race([page.waitForURL((address) => address.pathname === path), open.waitFor()])
	if (new URL(page.url()).pathname !== path) {
		await page.keyboard.press('Enter')
		await page.waitForURL((address) => address.pathname === path)
	}
}

test('Edit a plan test with ordered steps, environments and step assertions from the keyboard', async ({ t }) => {
	const { workspace, page, go } = await demo(t)
	await go('/plans/login@1')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await page.keyboard.press('e')
	await page.waitForURL((address) => address.pathname === '/plans/login@1/edit')
	await page.locator('#edit-title').fill('Sign-in and lockout')
	await page.locator('#edit-subject').fill('AUTH-7')
	const test = page.locator('[data-noun="test"]').first()
	const steps = test.locator('[data-noun="step"]')
	await test.locator('[data-list="steps"] > .e84-actions [data-list-add]').focus()
	await page.keyboard.press('Enter')
	assert.equal(await steps.first().locator('[data-path="id"]').inputValue(), 'S1')
	await page.keyboard.type('Open the sign-in page.')
	await page.keyboard.press('Alt+Enter')
	const added = steps.nth(1)
	assert.equal(await added.locator('[data-path="id"]').inputValue(), 'S2')
	await page.keyboard.type('Sign in to the back office as the clerk.')
	assert.equal(await steps.first().evaluate((item) => item.classList.contains('is-open')), false)
	assert.match(
		await steps.first().locator('[data-item-summary]').innerText(),
		/Open the sign-in page\.[\s\S]*0 assertions/i
	)
	await added.locator('[data-path="target"]').fill('shop-local')
	await added.locator('[data-path="instance"]').focus()
	assert.equal(await added.locator('[data-path="instance"]').getAttribute('list'), 'edit-instances-shop-local')
	await page.keyboard.type('staging')
	await added.locator('[data-path="accountRole.label"]').fill('clerk')
	await added.locator('[data-path="body"]').focus()
	await page.keyboard.press('Alt+ArrowUp')
	assert.equal(await steps.first().locator('[data-path="id"]').inputValue(), 'S2')
	const moved = steps.first()
	await moved.locator('[data-list-add]').first().focus()
	await page.keyboard.press('Enter')
	const assertion = moved.locator('[data-noun="assertion"]').first()
	await assertion.locator('[data-path="id"]').fill('A9')
	await assertion.locator('[data-path="check"]').fill('The back office lists the order.')
	await page.keyboard.press('Escape')
	assert.equal(await page.evaluate(() => document.activeElement?.matches('[data-fold-toggle]')), true)
	assert.match(
		await moved.locator('[data-item-summary]').innerText(),
		/shop-local · staging[\s\S]*clerk[\s\S]*1 assertion/i
	)
	await steps.nth(1).locator('[data-fold-toggle]').focus()
	assert.equal(await steps.nth(1).evaluate((item) => item.classList.contains('is-open')), true)
	assert.equal(await moved.evaluate((item) => item.classList.contains('is-open')), false)
	await steps.nth(1).locator('[data-path="accountRole.label"]').focus()
	assert.equal(await page.locator('#edit-roles option[value="clerk"]').count(), 1)
	await page.locator('[data-noun="test"]').nth(1).locator('[data-path="title"]').focus()
	await page.keyboard.press('Alt+ArrowUp')
	await page.keyboard.press('Control+Enter')
	await saved(page, '/plans/login@2')
	const plan = withStore(workspace, (store) => planRevision(store, 'login').plan)
	assert.deepEqual(
		plan.tests.map((each) => each.id),
		['T2', 'T1']
	)
	const changed = plan.tests[1]
	assert.deepEqual(
		changed.steps?.map((step) => step.id),
		['S2', 'S1']
	)
	assert.deepEqual(changed.steps?.[0], {
		id: 'S2',
		body: 'Sign in to the back office as the clerk.',
		target: 'shop-local',
		instance: 'staging',
		accountRole: { label: 'clerk' },
		assertions: [{ id: 'A9', check: 'The back office lists the order.', checkKind: 'agent_observation' }],
	})
	const shown = page.locator(`[data-test-steps="${changed.id}"] [data-step="S2"]`)
	assert.match((await shown.textContent()) ?? '', /shop-local[\s\S]*staging[\s\S]*clerk[\s\S]*S2\.A9/)
	await go('/plans/login@2/edit')
	assert.equal(await page.locator('#edit-title').inputValue(), 'Sign-in and lockout')
	assert.equal(await page.locator('#edit-subject').inputValue(), 'AUTH-7')
	const kept = page.locator('[data-noun="test"]').nth(1).locator('[data-noun="step"]').first()
	await kept.locator('[data-fold-toggle]').focus()
	await page.keyboard.press('ArrowRight')
	await kept.locator('[data-path="instance"]').fill('')
	await page.keyboard.press('Control+Enter')
	await saved(page, '/plans/login@3')
	const cleared = withStore(workspace, (store) => planRevision(store, 'login').plan.tests[1].steps?.[0])
	assert.equal(cleared?.instance, undefined)
	assert.equal(cleared?.target, 'shop-local')
})

test('Edit a target profile, an instance, and a resource in place, each as its own save', async ({ t }) => {
	const { workspace, page, go } = await demo(t)
	withStore(workspace, (store) =>
		addResource(store, 'qa-lead', {
			targetId: 'shop-local',
			instanceId: 'staging',
			kind: 'account',
			resourceId: 'clerk-1',
			resource: { facts: 'Back office clerk.' },
		})
	)
	await go('/settings/targets/shop-local')
	await page.keyboard.press('e')
	await page.waitForURL((address) => address.pathname === '/settings/targets/shop-local/edit')
	await page.locator('#profile-cleanup').fill('Close the browser session and clear the cart.')
	await page.locator('#profile-cleanup').focus()
	await page.keyboard.press('Control+Enter')
	await saved(page, '/settings/targets/shop-local')
	const profile = withStore(workspace, (store) => targetRevision(store, 'shop-local'))
	assert.equal(profile.revision, 2)
	assert.equal(profile.profile.cleanup, 'Close the browser session and clear the cart.')
	await go('/settings/targets/shop-local/edit')
	await page.locator('#instance-staging-environment').fill('Shared staging, EU')
	await page.locator('#instance-staging-edit [data-list-add]').focus()
	await page.keyboard.press('Enter')
	await page.keyboard.type('EU_LOGIN')
	await page.keyboard.press('Control+Enter')
	await saved(page, '/settings/targets/shop-local')
	const staging = withStore(workspace, (store) =>
		instanceList(store, 'shop-local').find((instance) => instance.instanceId === 'staging')
	)
	assert.equal(staging?.environment, 'Shared staging, EU')
	assert.deepEqual(staging?.references, ['STAGING_LOGIN', 'EU_LOGIN'])
	await go('/settings/targets/shop-local/edit')
	const resource = page.locator('#resource-staging-account-clerk-1')
	await resource.locator('[data-path="resourceId"]').fill('clerk-2')
	await resource.locator('[data-path="facts"]').fill('')
	await resource.locator('[data-path="resourceId"]').focus()
	await page.keyboard.press('Control+Enter')
	await saved(page, '/settings/targets/shop-local')
	const renamed = withStore(workspace, (store) =>
		resourceList(store, 'shop-local', 'staging').filter((item) => !item.retired)
	)
	assert.deepEqual(
		renamed.map((item) => [item.kind, item.resourceId, item.facts ?? null]),
		[['account', 'clerk-2', null]]
	)
})

test('A plan with only a request opens its editor with E and saves the request', async ({ t }) => {
	const { workspace, page, go } = await demo(t)
	withStore(workspace, (store) =>
		openPlan(store, 'qa-lead', {
			planId: 'wishlist',
			target: 'shop-local@1',
			request: { objective: 'Verify the wish list.', requirements: [] },
		})
	)
	await go('/plans/wishlist/request')
	await page.locator('[data-edit-key]').waitFor()
	await page.keyboard.press('e')
	await page.waitForURL((address) => address.pathname === '/plans/wishlist/request/edit')
	await page.locator('#edit-subject').fill('SHOP-9')
	await page.locator('[data-list="references"] [data-list-add]').focus()
	await page.keyboard.press('Enter')
	await page.keyboard.type('https://acme.atlassian.net/browse/SHOP-9')
	await page.keyboard.press('Control+Enter')
	await saved(page, '/plans/wishlist/request')
	assert.match(await page.locator('header.e84-heading .e84-refs').innerText(), /Jira[\s\S]*SHOP-9/i)
	const request = withStore(workspace, (store) => planRequest(store, 'wishlist').request)
	assert.equal(request.subject, 'SHOP-9')
	assert.deepEqual(request.references, ['https://acme.atlassian.net/browse/SHOP-9'])
})

test('Archive a plan with an undo notice, then restore it from the Archived view', async ({ t }) => {
	const { workspace, page, go } = await demo(t)
	const archived = () =>
		withStore(
			workspace,
			(store) =>
				one<{ archived: number }>(
					store,
					"SELECT archived FROM record_archives WHERE kind = 'plan' AND record_id = 'account' ORDER BY rowid DESC LIMIT 1"
				)?.archived
		)
	await go('/plans/account@7')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await pressUntil(page, 'j', 'record:lifecycle')
	await page.keyboard.press('1')
	await page.waitForURL((address) => address.pathname === '/')
	await page.locator('[data-undo]:not([hidden])').waitFor()
	assert.equal(archived(), 1)
	assert.equal(await page.locator('a[href^="/plans/account"]').count(), 0)
	await page.keyboard.press('u')
	await page.waitForURL((address) => address.pathname === '/plans/account')
	assert.equal(archived(), 0)
	await go('/plans/account@7')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await pressUntil(page, 'j', 'record:lifecycle')
	await page.keyboard.press('1')
	await page.waitForURL((address) => address.pathname === '/')
	await page.getByRole('link', { name: 'Archived 1' }).click()
	await page.waitForURL((address) => address.pathname === '/archived')
	await pressUntil(page, 'j', 'archived-plan:account')
	await page.keyboard.press('1')
	await page.waitForURL((address) => address.pathname === '/plans/account')
	assert.equal(archived(), 0)
})

test('Delete shows the dry run, needs the exact ID, and a refused delete links to what holds it', async ({ t }) => {
	const { workspace, page, go } = await demo(t)
	await go('/plans/checkout@2')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await pressUntil(page, 'j', 'record:lifecycle')
	await page.keyboard.press('2')
	const dialog = page.locator('[data-delete-dialog]')
	await dialog.locator('[data-delete-summary]').waitFor()
	await page.keyboard.type('checkout')
	await page.keyboard.press('Enter')
	const hold = dialog.locator('[data-delete-error] a[href^="/work/"]').first()
	await hold.waitFor()
	assert.match(await dialog.locator('[data-delete-title]').innerText(), /cannot delete checkout/i)
	await page.keyboard.press('Escape')
	assert.equal(await dialog.evaluate((element) => (element as HTMLDialogElement).open), false)

	await go('/plans/account@7')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await pressUntil(page, 'j', 'record:lifecycle')
	await page.keyboard.press('2')
	await dialog.locator('[data-delete-summary]').waitFor()
	assert.equal(await dialog.locator('[data-delete-input]').inputValue(), '')
	assert.equal(await dialog.locator('[data-delete-yes]').isDisabled(), true)
	assert.match(
		await dialog.locator('[data-delete-summary]').innerText(),
		/^1 plan, 7 revisions, 7 approvals, 21 events, 7 work items \(7 oracle\.approve\)$/
	)
	const work = await dialog.locator('[data-delete-section="work"] li').allInnerTexts()
	assert.equal(work.length, 6)
	assert.match(work[0], /^…\w{6} oracle\.approve \S+/)
	assert.equal(work[5], 'and 2 more')
	await page.keyboard.type('accoun')
	assert.equal(await dialog.locator('[data-delete-yes]').isDisabled(), true)
	await page.keyboard.press('Enter')
	assert.equal(
		withStore(workspace, (store) => Boolean(one(store, "SELECT 1 FROM plan_requests WHERE plan_id = 'account'"))),
		true
	)
	await page.keyboard.type('t')
	assert.equal(await dialog.locator('[data-delete-yes]').isDisabled(), false)
	await page.keyboard.press('Enter')
	await page.waitForURL((address) => address.pathname === '/')
	assert.equal(
		withStore(workspace, (store) => one(store, "SELECT 1 FROM plan_requests WHERE plan_id = 'account'")),
		undefined
	)
})

test('References show each string as written with known links named, and edit in place on the plan view', async ({
	t,
}) => {
	const { workspace, page, go } = await demo(t)
	await go('/plans/checkout@2')
	const header = page.locator('header.e84-heading .e84-refs')
	const links = await header
		.locator('a')
		.evaluateAll((items) =>
			items.map((item) => [item.textContent?.replace(/\s+/g, ' ').trim(), item.getAttribute('href')])
		)
	assert.deepEqual(links, [
		['Jira SHOP-142', 'https://acme.atlassian.net/browse/SHOP-142'],
		['Confluence Refund policy', 'https://acme.atlassian.net/wiki/spaces/QA/pages/12345/Refund+policy'],
		['GitHub acme/shop#88', 'https://github.com/acme/shop/pull/88'],
	])
	assert.match(await header.innerText(), /Refund rules:[\s\S]*Release 2\.4/)
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await pressUntil(page, 'j', 'section:references')
	await page.keyboard.press('ArrowRight')
	await page.locator('#references-edit [data-path="value"]').first().focus()
	await page.keyboard.press('Alt+Delete')
	await page.keyboard.press('Control+Enter')
	const held = page.locator('#references-edit [role="alert"]')
	await held.locator('a[href^="/work/"]').waitFor()
	assert.match(await held.innerText(), /holds claim/)

	await go('/plans/login@1')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await pressUntil(page, 'j', 'section:references')
	await page.keyboard.press('ArrowRight')
	const form = page.locator('#references-edit')
	await form.locator('[data-list-add]').focus()
	await page.keyboard.press('Enter')
	await page.keyboard.type('SHOP-7')
	await page.keyboard.press('Alt+Enter')
	await page.keyboard.type('Ticket https://linear.app/acme/issue/SHOP-9/stack-discounts')
	await page.keyboard.press('Alt+ArrowUp')
	await page.keyboard.press('Control+Enter')
	await saved(page, '/plans/login@2')
	assert.deepEqual(
		withStore(workspace, (store) => planRevision(store, 'login').plan.references),
		['Ticket https://linear.app/acme/issue/SHOP-9/stack-discounts', 'SHOP-7']
	)
	assert.equal(await page.locator('header.e84-heading .e84-refs a', { hasText: 'Linear SHOP-9' }).count(), 1)
})

test('A failed step assertion names its step on the run, and the test card shows the step environment', async ({
	t,
}) => {
	const { workspace, page, go } = await demo(t)
	withStore(workspace, (store) => {
		patchPlan(store, 'qa-lead', {
			reference: 'search',
			patch: {
				tests: {
					T1: {
						steps: {
							S1: { body: 'The fixture catalog is loaded.' },
							S2: {
								body: 'Pin LAMP-01 in the back office.',
								target: 'shop-local',
								instance: 'staging',
								assertions: {
									A3: {
										check: 'The back office shows LAMP-01 as pinned.',
										checkKind: 'agent_observation',
									},
								},
							},
						},
						stepsOrder: ['S1', 'S2'],
					},
				},
			},
		})
		approvePlan(store, 'qa-lead', { reference: 'search@2', rationale: 'The steps are clear.' })
		beginRun(store, 'qa-agent', {
			runId: 'run-9',
			reference: 'search@2',
			tests: ['T1'],
			build: 'fixture-build-2',
			instance: 'staging',
		})
		check(store, 'run-9', 'T1.A3', 'failed', 'LAMP-01 is not pinned.', ['T1-pin.txt', 'pinned: false'])
	})
	await go('/runs/run-9')
	const failed = page.locator('tr', { hasText: 'Failed' }).filter({ hasText: 'LAMP-01 is not pinned.' })
	assert.match(await failed.innerText(), /T1\.S2\.A3/)
	await go('/runs/run-9?item=test%3AT1')
	const step = page.locator('[data-test-steps="T1"] [data-step="S2"]')
	assert.match((await step.textContent()) ?? '', /shop-local@1[\s\S]*staging · fixture-build-2[\s\S]*S2\.A3/)
	await go('/plans/search@2')
	const card = page.locator('[data-test-steps="T1"] [data-step="S2"]')
	assert.match((await card.textContent()) ?? '', /shop-local[\s\S]*staging[\s\S]*S2\.A3/)
})

test('Reorder the assertions of a test and of a step from the keyboard', async ({ t }) => {
	const { workspace, page, go } = await demo(t)
	withStore(workspace, (store) =>
		patchPlan(store, 'qa-lead', {
			reference: 'login',
			patch: {
				tests: {
					T1: {
						steps: {
							S1: {
								body: 'Open the account page.',
								assertions: {
									A3: { check: 'The page shows the name.', checkKind: 'agent_observation' },
									A4: { check: 'The page shows the email.', checkKind: 'agent_observation' },
								},
							},
						},
					},
				},
			},
		})
	)
	await go('/plans/login@2/edit')
	const test = page.locator('[data-noun="test"]').first()
	const own = test
		.locator('[data-list="assertions"]')
		.last()
		.locator(':scope > [data-items] > [data-noun="assertion"]')
	await own.nth(1).locator('[data-path="check"]').focus()
	await page.keyboard.press('Alt+ArrowUp')
	assert.equal(await own.first().locator('[data-path="id"]').inputValue(), 'A2')
	const step = test.locator('[data-noun="step"]').first()
	await step.locator('[data-fold-toggle]').focus()
	const checks = step.locator('[data-noun="assertion"]')
	await checks.nth(1).locator('[data-path="check"]').focus()
	await page.keyboard.press('Alt+ArrowUp')
	assert.equal(await checks.first().locator('[data-path="id"]').inputValue(), 'A4')
	await page.keyboard.press('Control+Enter')
	await saved(page, '/plans/login@3')
	const changed = withStore(workspace, (store) => planRevision(store, 'login').plan.tests[0])
	assert.deepEqual(
		changed.assertions.map((assertion) => assertion.id),
		['A2', 'A1']
	)
	assert.deepEqual(
		changed.steps?.[0].assertions?.map((assertion) => assertion.id),
		['A4', 'A3']
	)
})

test('A split view window shows each page without a sideways scroll and keeps the key bar and the highlight in view', async ({
	t,
}) => {
	const { page, go } = await demo(t)
	const fits = () =>
		page.evaluate(() => {
			const bar = document.querySelector('.e84-fbar')!.getBoundingClientRect()
			const row = document.querySelector('.is-sel')?.getBoundingClientRect()
			return {
				sideways: document.documentElement.scrollWidth > window.innerWidth,
				barInView: bar.top >= 0 && bar.bottom <= window.innerHeight,
				rowInView: !row || (row.top >= 0 && row.bottom <= bar.top),
			}
		})
	for (const width of [960, 640]) {
		await page.setViewportSize({ width, height: 800 })
		for (const path of ['/', '/plans/checkout', '/runs', '/activity', '/log', '/settings/targets']) {
			await go(path)
			assert.deepEqual(await fits(), { sideways: false, barInView: true, rowInView: true }, `${path} at ${width}`)
		}
		await go('/plans/checkout?view=all')
		await page.keyboard.press('ArrowRight')
		await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
		await page.keyboard.press('End')
		assert.deepEqual(await fits(), { sideways: false, barInView: true, rowInView: true }, `last row at ${width}`)
	}
})

test('Home and End go to the first and the last row, and F9 on a Setup page opens the next Setup page', async ({
	t,
}) => {
	const { page, go } = await demo(t)
	await go('/plans/checkout?view=all')
	await page.keyboard.press('ArrowRight')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	const keys = await page
		.locator('[data-list] [data-row]:visible')
		.evaluateAll((rows) => rows.map((row) => row.getAttribute('data-key')))
	await page.keyboard.press('End')
	assert.equal(await focused(page), keys.at(-1))
	await page.keyboard.press('Home')
	assert.equal(await focused(page), keys[0])
	await go('/settings/targets')
	for (const next of ['/settings/recipes', '/settings/harness', '/settings/services', '/settings/targets']) {
		await page.keyboard.press('F9')
		await page.waitForURL((address) => address.pathname === next)
	}
})
