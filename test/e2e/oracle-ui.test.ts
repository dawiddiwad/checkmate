import { test, type TestContext } from '../context.ts'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { fixture } from '../fixture.ts'
import { once } from 'node:events'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Browser, BrowserContext, Page } from 'playwright-core'
import { all, closeStore, openStore } from '../../plugin/src/store.ts'
import { startUi as startSourceUi } from '../../plugin/src/ui/server.ts'
import { seedDemo } from '../../scripts/ui-demo.ts'
import { actor, directory, root, store, target, plan, evidenceFile, ready } from '../support.ts'
import { openTest, launched, entries, done, ended, stacks } from '../explorations.ts'
import { asking, bash, allOf, openOf, plainBody, waitOpen } from '../permissions.ts'
import { planDetail } from '../../plugin/src/index.ts'
import { answerGap } from '../../plugin/src/plans.ts'
import { mergedClaims } from '../../plugin/src/views.ts'
import { fakeClaude } from '../claude.ts'
import { binary as cli, stopProcess } from './packed-cli.ts'
import { beginRun, checkAssertion, closeTest, finishRun, rejectResult } from '../../plugin/src/runs.ts'

let browser: Browser

test.beforeAll(({ browser: shared }) => {
	browser = shared
})

function command(workspace: string, args: string[], env: Record<string, string | undefined> = {}, input?: string) {
	const result = spawnSync(process.execPath, [cli, ...args, '--workspace', workspace, '--json'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: 'oracle', ...env },
		input,
		encoding: 'utf8',
		timeout: 60_000,
	})
	return {
		code: result.status,
		out: result.stdout,
		err: result.stderr,
		body: result.stdout ? JSON.parse(result.stdout) : null,
	}
}

function must(workspace: string, args: string[], env: Record<string, string | undefined> = {}, input?: string) {
	const result = command(workspace, args, env, input)
	assert.equal(result.code, 0, result.err + result.out)
	return result.body
}

function read<T>(workspace: string, view: (opened: ReturnType<typeof openStore>) => T) {
	const opened = openStore(workspace)
	try {
		return view(opened)
	} finally {
		closeStore(opened)
	}
}

async function startUi(t: TestContext, workspace: string, env: NodeJS.ProcessEnv = {}) {
	const server = spawn(cli, ['ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		env: { ...process.env, ...env },
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	t.after(() => stopProcess(server))
	let output = ''
	let stderr = ''
	const url = await new Promise<string>((resolve, reject) => {
		const timer = setTimeout(() => reject(new Error(`UI did not start: ${output}${stderr}`)), 10_000)
		server.stdout.on('data', (chunk: Buffer) => {
			output += chunk.toString()
			const line = output.split('\n')[0]
			try {
				const result = JSON.parse(line)
				if (result.url) {
					clearTimeout(timer)
					resolve(result.url)
				}
			} catch {}
		})
		server.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
		server.once('error', reject)
		server.once('exit', (code) => reject(new Error(`UI exited ${code}: ${output}${stderr}`)))
	})
	return { server, url }
}

async function pageFor(t: TestContext, url: string, options: Parameters<Browser['newContext']>[0] = {}) {
	assert(browser)
	const context: BrowserContext = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...options })
	t.after(() => context.close())
	context.setDefaultTimeout(5000)
	await context.addCookies([{ name: 'checkmate_actor', value: 'oracle', url }])
	const page = await context.newPage()
	const errors: string[] = []
	page.on('pageerror', (error) => errors.push(error.message))
	t.after(() => assert.deepEqual(errors, [], 'packaged UI page errors'))
	return { context, page }
}

async function prepared(t: TestContext, seeded: 'plan' | 'demo' = 'plan', env: NodeJS.ProcessEnv = {}) {
	const workspace = directory(t)
	if (seeded === 'demo') seedDemo(workspace)
	else {
		const opened = store(t, workspace)
		target(opened)
		plan(opened)
		closeStore(opened)
	}
	const ui = await startUi(t, workspace, env)
	return { workspace, ...ui }
}

test('13–16 packaged oracle answers update the next actor, and the UI reflects the same record', async ({ t }) => {
	const workspace = directory(t)
	const app = await fixture()
	t.after(() => app.close())
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240. Decide whether promotion replaces loyalty.\n')
	const env = { CHECKMATE_HARNESS: 'pi' }
	must(workspace, ['setup', '--url', app.baseUrl, '--target', 'ticket', '--operations', 'read_catalog'], env)
	must(
		workspace,
		['plan', 'open', 'ticket', '--target', 'ticket@1', '--objective', 'Verify promotion.', '--source', 'ticket.md'],
		env
	)
	const candidate = {
		requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' }],
		tests: [
			{
				id: 'T1',
				title: 'Promotion quote',
				requirementIds: ['R1'],
				capability: 'http',
				operations: ['read_catalog'],
				dependsOn: [],

				body: 'Read the quote.',
				assertions: [
					{
						id: 'A1',
						check: 'Quote is 240.',
						checkKind: 'deterministic',
						observe: 'the value stated by the check',
						expected: '240',
					},
				],
			},
		],
		gaps: [
			{
				id: 'G1',
				severity: 'blocking',
				status: 'open',
				requirementIds: ['R1'],
				testIds: ['T1'],
				question: 'Does promotion replace loyalty?',
				consequence: 'Expected total is unclear.',
				decisionId: null,
			},
		],
	}
	must(workspace, ['plan', 'save', 'ticket'], env, JSON.stringify(candidate))
	const ui = await startUi(t, workspace)
	const page = await fetch(new URL('/plans/ticket@1', ui.url))
	assert.equal(page.status, 200)
	assert.match(await page.text(), /Does promotion replace loyalty\?/)
	must(
		workspace,
		[
			'gap',
			'answer',
			'ticket',
			'G1',
			'--kind',
			'clarify',
			'--value',
			'The promotion replaces loyalty.',
			'--source',
			'oracle',
			'--rationale',
			'Product decision.',
		],
		env
	)
	const nextActor = must(workspace, ['status', 'ticket'], env)
	assert.deepEqual([nextActor.state, nextActor.waitsOn], ['needs_revision', 'qa'])
	assert.match(nextActor.next.join(' '), /qa revise ticket/)
	must(workspace, ['plan', 'revise', 'ticket'], env, JSON.stringify({ tests: {} }))
	assert.equal(must(workspace, ['status', 'ticket'], env).revision, 2)
	must(workspace, ['plan', 'approve', 'ticket@2', '--rationale', 'Oracle accepts the revision.'], env)
	assert.equal(
		read(workspace, (db) => db.db.prepare('SELECT count(*) AS n FROM approvals').get()!.n),
		1
	)
})

test('14 CLI and UI expose the same eligible follow-up and omit a consumed answer', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	openTest(opened, 'checkout', 'older', 'b1')
	entries(opened, 'older', 'a1', [{ kind: 'question', id: 'Q1', question: 'What is the refund window?' }])
	done(opened, 'older')
	openTest(opened, 'checkout', 'consumed', 'b1')
	answerGap(opened, 'oracle', {
		planId: 'checkout',
		gapId: 'a1/Q1',
		kind: 'clarify',
		value: 'Refunds are available for 14 days.',
		source: 'oracle',
		rationale: 'Product decision.',
	})
	done(opened, 'consumed')
	closeStore(opened)
	const { url } = await startUi(t, workspace)
	const cliStatus = must(workspace, ['status', 'checkout'])
	const page = await fetch(new URL('/plans/checkout', url))
	assert.equal(page.status, 200)
	const html = await page.text()
	const encoded = /data-qa-status="([^"]+)"/.exec(html)?.[1]
	assert(encoded)
	const uiStatus = JSON.parse(
		encoded
			.replaceAll('&quot;', '"')
			.replaceAll('&#39;', "'")
			.replaceAll('&lt;', '<')
			.replaceAll('&gt;', '>')
			.replaceAll('&amp;', '&')
	)
	assert.deepEqual(uiStatus, cliStatus.qa)
	assert.deepEqual(
		uiStatus.follow.map((item: { explorationId: string; available: boolean }) => [
			item.explorationId,
			item.available,
		]),
		[
			['older', true],
			['consumed', false],
		]
	)
	assert.match(html, /Test the answers \(1\)/)
})

test('15 the UI follow-up consumes the oracle answer and records a durable completion', async ({ t }) => {
	const fake = fakeClaude(t, { explorer: 'The build was inspected.', recorder: [] })
	const { workspace, url } = await prepared(t, 'plan', { ...fake.env, CHECKMATE_HARNESS: 'claude' })
	fake.reply({
		explorer: 'The build was inspected.',
		recorder: [{ kind: 'question', id: 'Q1', question: 'Does the promotion replace loyalty?' }],
	})
	const env = { ...fake.env, CHECKMATE_HARNESS: 'claude' }
	const started = must(
		workspace,
		[
			'explore',
			'start',
			'checkout',
			'--build',
			'build-follow',
			'--level',
			'smoke',
			'--explorers',
			'1',
			'--allow',
			'Read',
			'--allow',
			'Bash',
		],
		env
	)
	const explorationId = started.explorationId as string
	assert.equal(must(workspace, ['explore', 'wait', explorationId, '--timeout', '60'], env).state, 'completed')
	must(
		workspace,
		[
			'gap',
			'answer',
			'checkout',
			'a1/Q1',
			'--kind',
			'clarify',
			'--value',
			'The promotion replaces loyalty.',
			'--source',
			'Product owner',
			'--rationale',
			'The product owner decided the stacking rule.',
		],
		env
	)
	fake.reply({
		explorer: 'The build was inspected.',
		recorder: [{ kind: 'note', text: 'Retested: the promotion replaces loyalty, as the owner decided.' }],
		follower: 'I tested the owner answer on build-follow and recorded what it settles.',
		merger: [],
	})
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/plans/checkout', url).href)
	await page.getByRole('button', { name: /Test the answers \(1\)/ }).click()
	await page.getByRole('button', { name: /Test the 1 answer/ }).click()
	await page.waitForURL(new RegExp(`/explorations/${explorationId}$`))
	const finished = must(workspace, ['explore', 'wait', explorationId, '--timeout', '60'], env)
	assert.equal(finished.follow, 'completed')
	const calls = fake.called()
	const follower = calls.find((call) => call.role === 'follower')
	assert(follower, 'the follow-up host ran')
	assert.match(follower.toolSession, /^qa-[a-z0-9]{6}-x-\d+-a1$/)
	assert.equal(follower.toolSession, calls.find((call) => call.role === 'tester')?.toolSession)
	assert.match(follower.prompt, /The promotion replaces loyalty\./)
	assert.match(follower.prompt, /Does the promotion replace loyalty\?/)
	const show = must(workspace, ['explore', 'show', explorationId], env)
	const phases = show.phases as Array<{ step: string; status: string; detail: Record<string, unknown> }>
	const acknowledgment = phases.find((item) => item.step === 'followed')
	assert.equal(acknowledgment?.status, 'completed')
	assert.equal((acknowledgment?.detail as { answers?: number[] }).answers?.length, 1)
	assert.match(JSON.stringify(show), /Retested: the promotion replaces loyalty/)
	const status = must(workspace, ['status', 'checkout'], env)
	assert.equal(
		status.qa.follow.find((item: { explorationId: string }) => item.explorationId === explorationId)?.available,
		false
	)
	await page.goto(new URL('/plans/checkout', url).href)
	assert.doesNotMatch(await page.locator('body').innerText(), /Test the answers \(1\)/)
})

test('16 review requires a rejection reason, accepts another finding, and hands it off', async ({ t }) => {
	const workspace = directory(t)
	const reproduction = ['Add LAMP-01 to the cart.', 'Apply SPRING40.', 'Apply WELCOME10.']
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	openTest(opened, 'checkout', 'review', 'b1')
	launched(opened, 'review', 'tester')
	ended(opened, 'review', 'tester', [
		{
			...stacks,
			steps: reproduction,
			evidence: [evidenceFile(opened, 'review', 'quote.txt', 'HTTP 200: 220 PLN')],
		},
	])
	done(opened, 'review')
	openTest(opened, 'checkout', 'review-2', 'b1')
	launched(opened, 'review-2', 'tester2')
	ended(opened, 'review-2', 'tester2', [
		{
			...stacks,
			id: 'D2',
			title: 'Confirmation is missing',
			steps: reproduction,
			evidence: [evidenceFile(opened, 'review-2', 'confirmation.txt', 'Order not confirmed')],
		},
	])
	done(opened, 'review-2')
	const claimIds = mergedClaims(opened, 'checkout').map((item) => item.id)
	closeStore(opened)
	const { url } = await startUi(t, workspace)
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/plans/checkout?view=all', url).href)
	const claim = page.locator('[data-panel="all"] [data-row][data-key^="c:"][data-needs]').first()
	await claim.waitFor()
	await claim.click()
	await page.waitForURL((address) => address.searchParams.has('item'))
	const key = new URL(page.url()).searchParams.get('item')!
	assert.deepEqual(await page.locator('[data-drawer] ol li').allTextContents(), reproduction)
	await page.locator('[data-drawer] .e84-drawer__top [data-option]', { hasText: 'No' }).click()
	const reason = page.locator('[data-drawer] #reject-text')
	await reason.waitFor()
	await page.locator('[data-drawer]').getByRole('button', { name: 'Reject' }).click()
	await page.getByText('Write a short reason for the reject.').waitFor()
	assert.equal(await reason.inputValue(), '')
	await reason.fill('The defect does not reproduce on the pinned build.')
	await page.locator('[data-drawer]').getByRole('button', { name: 'Reject' }).click()
	await page
		.getByRole('status')
		.filter({ hasText: `Rejected checkout · ${key.slice(2)}` })
		.waitFor()
	const rejected = read(workspace, (reading) =>
		mergedClaims(reading, 'checkout').find((item) => `c:${item.id}` === key)!
	)
	assert.equal(rejected.state, 'rejected')
	assert.equal(rejected.decision?.actor, 'oracle')
	assert.match(rejected.decision?.rationale ?? '', /pinned build/)
	const secondClaim = claimIds.find((id) => id !== key.slice(2))!
	must(workspace, ['claim', 'accept', 'checkout', secondClaim, '--rationale', 'The confirmation is a known defect.'])
	must(workspace, ['claim', 'handoff', 'checkout', secondClaim])
	const accepted = read(workspace, (reading) =>
		mergedClaims(reading, 'checkout').find((item) => item.id === secondClaim)!
	)
	assert.equal(accepted.state, 'accepted')
	assert.equal(accepted.decision?.actor, 'oracle')
	assert.equal(accepted.fix?.state, 'requested')
})

test('17 an answered claim makes an open browser draft stale without losing its text', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	closeStore(opened)
	const ui = await startUi(t, workspace)
	assert(browser)
	const firstContext = await browser.newContext()
	const secondContext = await browser.newContext()
	firstContext.setDefaultTimeout(5000)
	secondContext.setDefaultTimeout(5000)
	await firstContext.addCookies([{ name: 'checkmate_actor', value: 'first-oracle', url: ui.url }])
	await secondContext.addCookies([{ name: 'checkmate_actor', value: 'second-oracle', url: ui.url }])
	const first = await firstContext.newPage()
	const second = await secondContext.newPage()
	t.after(async () => {
		await firstContext.close()
		await secondContext.close()
	})
	await Promise.all([
		first.goto(new URL('/plans/checkout@1/gaps/G2', ui.url).href),
		second.goto(new URL('/plans/checkout@1/gaps/G2', ui.url).href),
	])
	const draft = first.locator('#value')
	await draft.fill('Keep this answer after another oracle acts.')
	await first.locator('#source').fill('first oracle')
	await first.locator('#rationale').fill('first draft')
	await second.locator('#value').fill('Refund eligible for 14 days.')
	await second.locator('input[name="source"]').fill('second oracle')
	await second.locator('#rationale').fill('product decision')
	const answerPost = second.waitForResponse(
		(response) => response.request().method() === 'POST' && response.url().includes('/gaps/G2')
	)
	await second.getByRole('button', { name: /Record answer/ }).click()
	const answerResult = await answerPost
	assert.equal(answerResult.status(), 303)
	await first.getByRole('button', { name: /Record answer/ }).click()
	await first.getByRole('alert').waitFor()
	assert.equal(await draft.inputValue(), 'Keep this answer after another oracle acts.')
	assert.equal(
		read(workspace, (db) => planDetail(db, 'checkout').pendingDecisions.length),
		1
	)
})

test('18 keyboard review opens persisted finding evidence and returns to the claim', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	const exp = 'evidence-1'
	openTest(opened, 'checkout', exp, 'broken-build')
	launched(opened, exp, 'tester')
	ended(opened, exp, 'tester', [
		{
			kind: 'defect',
			id: 'D1',
			title: 'Promotion quote is wrong',
			severity: 'high',
			expected: '240 PLN',
			actual: '220 PLN',
			evidence: [evidenceFile(opened, exp, 'quote.txt', 'HTTP 200: totalPLN=220')],
		},
	])
	done(opened, exp)
	const key = `c:${mergedClaims(opened, 'checkout')[0].id}`
	openTest(opened, 'checkout', 'no-tester-yet', 'broken-build')
	closeStore(opened)
	const ui = await startUi(t, workspace)
	const { page } = await pageFor(t, ui.url)
	await page.goto(new URL(`/plans/checkout?view=all&at=${encodeURIComponent(key)}&focus=list`, ui.url).href)
	await page.waitForFunction((selected) => document.activeElement?.getAttribute('data-key') === selected, key)
	await page.keyboard.press('ArrowRight')
	await page.waitForURL((address) => address.searchParams.get('item') === key)
	await page.getByText('Promotion quote is wrong').first().waitFor()
	await page.locator('[data-drawer] [data-sub][data-label="quote.txt"]').click()
	await page.locator('.e84-viewer').waitFor()
	assert.match((await page.locator('.e84-viewer').textContent()) ?? '', /HTTP 200: totalPLN=220/)
	await page.waitForFunction(() => document.activeElement?.matches('[data-vfile]'))
	await page.keyboard.press('Enter')
	await page.locator('[data-viewer] [data-viewer-text]').filter({ hasText: 'HTTP 200: totalPLN=220' }).waitFor()
	await page.keyboard.press('Escape')
	await page.locator('[data-viewer]').waitFor({ state: 'hidden' })
	assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-label')), 'quote.txt')
	await page.keyboard.press('Escape')
	await page.locator('[data-drawer]').waitFor()
	// A running test with no tester shows its empty state as one line across the list.
	await page.goto(new URL('/explorations/no-tester-yet', ui.url).href)
	const empty = page.locator('.e84-list > .e84-empty')
	await empty.waitFor()
	const list = await page.locator('.e84-list').first().boundingBox()
	const line = await empty.boundingBox()
	assert(list && line)
	assert(line.width > list.width - 4, `The empty state is ${line.width}px wide in a list ${list.width}px wide.`)
	assert(line.height < 80, `The empty state is ${line.height}px tall.`)
})

function focused(page: Page) {
	return page.evaluate(() => {
		const element = document.activeElement as HTMLElement
		return element.dataset.key ?? element.dataset.target ?? element.tagName
	})
}

async function pressUntil(page: Page, key: string, wanted: string) {
	for (let tries = 0; tries < 60 && (await focused(page)) !== wanted; tries++) await page.keyboard.press(key)
	assert.equal(await focused(page), wanted)
}

async function demoWithBuilds(t: TestContext) {
	const workspace = directory(t)
	seedDemo(workspace)
	const opened = store(t, workspace)
	for (const [index, build] of ['build-a', 'build-b'].entries()) {
		const id = `keys-${build}`
		openTest(opened, 'checkout', id, build, 'local')
		launched(opened, id, 'tester')
		ended(opened, id, 'tester', [
			{
				kind: 'defect',
				id: `D${11 + index}`,
				title: `The total is wrong on ${build}`,
				severity: 'high',
				expected: '400 PLN',
				actual: '380 PLN',
				evidence: [evidenceFile(opened, id, 'total.txt', 'HTTP 200: total=380')],
			},
		])
		done(opened, id)
	}
	closeStore(opened)
	return { workspace, ...(await startUi(t, workspace)) }
}

test('A keyboard-only pass moves through the plan view, opens items and returns, and switches views, builds, and revisions', async ({
	t,
}) => {
	const { url } = await demoWithBuilds(t)
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/plans/checkout?view=needs&focus=list', url).href)
	await page.waitForFunction(() => document.activeElement?.matches('[data-panel="needs"] [data-row]'))
	const rows = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-panel="needs"] [data-row]')].map((row) => row.dataset.key!)
	)
	const starts = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-panel="needs"] .e84-group + [data-row]')].map(
			(row) => row.dataset.key!
		)
	)
	assert(starts.length > 2, 'The demo needs list has three sections.')
	await page.keyboard.press('j')
	assert.equal(await focused(page), rows[1])
	await page.keyboard.press('k')
	assert.equal(await focused(page), rows[0])
	await page.keyboard.press(']')
	assert.equal(await focused(page), starts[1])
	await page.keyboard.press('Enter')
	await page.waitForURL((address) => address.searchParams.get('item') === starts[1])
	await page.keyboard.press('n')
	await page.waitForURL((address) => address.searchParams.get('item') === starts[2])
	await page.keyboard.press('Escape')
	await page.waitForURL((address) => !address.searchParams.has('item'))
	await page.waitForFunction((key) => document.activeElement?.getAttribute('data-key') === key, starts[2])

	await page.keyboard.press('ArrowLeft')
	assert.equal(await focused(page), 'needs')
	await pressUntil(page, 'j', 'rules')
	await page.keyboard.press('ArrowRight')
	assert.equal(await focused(page), 'rule:R1')
	await page.keyboard.press('Enter')
	await page.waitForURL((address) => address.searchParams.get('view') === 'rule:R1')
	await page.keyboard.press('Escape')
	await page.waitForURL((address) => address.searchParams.get('view') === 'rules')
	assert.equal(await focused(page), 'rule:R1')

	await page.keyboard.press('ArrowLeft')
	await pressUntil(page, 'k', 'rule:R1')
	await page.keyboard.press('2')
	await page.waitForURL((address) => address.searchParams.get('build') === 'build-b')
	assert.equal(await focused(page), 'rule:R1')

	await pressUntil(page, 'j', 'plan')
	await page.keyboard.press('Enter')
	await page.waitForURL((address) => address.pathname === '/plans/checkout@2')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	// The version history is an open frame at the side of the plan. ] goes to its first row.
	await pressUntil(page, ']', 'revision:2')
	await pressUntil(page, 'j', 'revision:1')
	await page.keyboard.press('Enter')
	await page.waitForURL((address) => address.pathname === '/plans/checkout@1')
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await page.keyboard.press('Escape')
	await page.waitForURL((address) => address.pathname === '/plans/checkout')
	await page.waitForFunction(() => document.activeElement?.matches('[data-nav][data-target="plan"]'))
})

async function demoWithFindings(t: TestContext, count: number) {
	const workspace = directory(t)
	seedDemo(workspace)
	const opened = store(t, workspace)
	openTest(opened, 'checkout', 'many-findings', 'build-c', 'local')
	launched(opened, 'many-findings', 'tester')
	ended(
		opened,
		'many-findings',
		'tester',
		Array.from({ length: count }, (_, index) => ({
			kind: 'defect',
			id: `D${21 + index}`,
			title: `Line ${index + 1} of the order summary is wrong`,
			severity: 'medium',
			expected: '400 PLN',
			actual: '380 PLN',
			suspected: true,
			evidence: [evidenceFile(opened, 'many-findings', `line-${index + 1}.txt`, 'HTTP 200: total=380')],
		}))
	)
	done(opened, 'many-findings')
	closeStore(opened)
	return { workspace, ...(await startUi(t, workspace)) }
}

async function selectionShown(page: Page, view: string) {
	const bar = page.locator('[data-bulk]')
	await bar.waitFor()
	const shown = await page.evaluate((panel) => {
		const scroll = document.querySelector('[data-scroll]')!.getBoundingClientRect()
		const dock = document.querySelector('[data-bulk]')!.getBoundingClientRect()
		const foot = document.querySelector(`[data-panel="${panel}"] .e84-review__foot`)!.getBoundingClientRect()
		const row = document.querySelector(`[data-panel="${panel}"] .is-sel[data-row]`)!.getBoundingClientRect()
		const list = document.querySelector<HTMLElement>('[data-scroll]')!
		return {
			overflows: list.scrollHeight > list.clientHeight,
			barInFrame: dock.top >= scroll.top && dock.bottom <= scroll.bottom + 1,
			rowAboveDock: row.bottom <= Math.min(dock.top, foot.top) + 1,
		}
	}, view)
	assert.deepEqual(shown, { overflows: true, barInFrame: true, rowAboveDock: true })
	assert.match((await page.locator('[data-hints]').textContent()) ?? '', /1–\d+selection/)
	return ((await bar.textContent()) ?? '').replace(/\s+/g, ' ')
}

test('On All items, Shift+Down selects several findings, the selection bar shows in the frame, and 1 accepts them all', async ({
	t,
}) => {
	const { workspace, url } = await demoWithFindings(t, 8)
	const { page } = await pageFor(t, url, { viewport: { width: 1280, height: 720 } })
	const claims = read(workspace, (reading) => mergedClaims(reading, 'checkout').map((claim) => `c:${claim.id}`))
	assert.equal(claims.length, 8)
	await page.goto(new URL(`/plans/checkout?view=all&at=${encodeURIComponent(claims[0])}&focus=list`, url).href)
	await page.waitForFunction(() => document.activeElement?.matches('[data-panel="all"] [data-row]'))
	const first = await focused(page)
	for (let step = 1; step < 8; step++) await page.keyboard.press('Shift+ArrowDown')
	const picked = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-panel="all"] [data-row].is-picked')].map(
			(row) => row.dataset.key!
		)
	)
	assert.equal(picked.length, 8)
	assert(picked.includes(first))
	assert(picked.every((key) => key.startsWith('c:')))
	const bar = await selectionShown(page, 'all')
	assert.match(bar, /8 selected/)
	assert.match(bar, /1\W*Accept 8 findings as defects/)
	assert.match(bar, /Clear the selection/)
	assert.match((await page.locator('[data-panel="all"] .is-sel[data-row]').textContent()) ?? '', /Yes, a defect/)
	await page.keyboard.press('1')
	await page.locator('[data-confirm]').getByText('Accept 8 findings as defects?').waitFor()
	await page.keyboard.press('Enter')
	await page.waitForFunction(() => !document.querySelector('[data-panel="all"] [data-row].is-picked'))
	const states = read(workspace, (reading) => mergedClaims(reading, 'checkout').map((claim) => claim.state))
	assert.deepEqual(states, Array(8).fill('accepted'))
})

test('On Needs you, Space selects questions far apart in a long list, the selection bar shows in the frame, and 2 defers them', async ({
	t,
}) => {
	const { workspace, url } = await demoWithFindings(t, 8)
	const { page } = await pageFor(t, url, { viewport: { width: 1280, height: 720 } })
	await page.goto(new URL('/plans/checkout?view=needs&focus=list', url).href)
	await page.waitForFunction(() => document.activeElement?.matches('[data-panel="needs"] [data-row]'))
	const gaps = await page.evaluate(() =>
		[...document.querySelectorAll<HTMLElement>('[data-panel="needs"] [data-row][data-pick^="gap:"]')].map(
			(row) => row.dataset.key!
		)
	)
	assert.equal(gaps.length, 2)
	await pressUntil(page, 'j', gaps[0])
	await page.keyboard.press(' ')
	await pressUntil(page, 'j', gaps[1])
	await page.keyboard.press(' ')
	const bar = await selectionShown(page, 'needs')
	assert.match(bar, /2 selected/)
	assert.match(bar, /1\W*2 questions right as built/)
	assert.match(bar, /2\W*Defer 2 questions/)
	assert.match(bar, /3\W*Clear the selection/)
	await page.keyboard.press('2')
	await page.locator('[data-confirm]').getByText('Defer 2 questions?').waitFor()
	await page.keyboard.press('Enter')
	await page.waitForFunction(() => !document.querySelector('[data-panel="needs"] [data-row].is-picked'))
	const deferred = read(workspace, (reading) =>
		all<{ gap_id: string; actor: string }>(
			reading,
			"SELECT gap_id, actor FROM decisions WHERE plan_id = 'checkout' AND kind = 'defer' ORDER BY gap_id"
		)
	)
	assert.deepEqual(
		deferred.map((row) => [row.gap_id, row.actor]),
		gaps.map((key) => [key.slice(2), 'oracle'])
	)
})

test('Keyboard focus in the plan rail survives a live refresh, and Tab returns to the highlighted row', async ({
	t,
}) => {
	const { workspace, url } = await demoWithBuilds(t)
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/plans/checkout@2', url).href)
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	const row = await focused(page)
	assert.equal(await page.locator('[data-nav][tabindex="0"]').count(), 1)
	for (
		let tries = 0;
		tries < 60 && !(await page.evaluate(() => document.activeElement?.matches('[data-nav]')));
		tries++
	)
		await page.keyboard.press('Shift+Tab')
	assert.equal(await focused(page), 'plan')
	await page.keyboard.press('k')
	const rail = await focused(page)
	assert.notEqual(rail, 'plan')
	const count = await page.locator('[data-nav][data-target="needs"]').textContent()
	const opened = openStore(workspace)
	rejectResult(opened, 'oracle', { runId: 'run-7', rationale: 'Keyboard refresh check.' })
	closeStore(opened)
	await page.waitForFunction(
		(before) => document.querySelector('[data-nav][data-target="needs"]')?.textContent !== before,
		count
	)
	assert.equal(await focused(page), rail)
	await page.keyboard.press('j')
	assert.equal(await focused(page), 'plan')
	for (let tries = 0; tries < 60 && (await focused(page)) !== row; tries++) await page.keyboard.press('Tab')
	assert.equal(await focused(page), row)
})

test('25 one browser answer resolves a real host permission request', async ({ t }) => {
	const { workspace, url } = await prepared(t)
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], {
		detached: true,
		stdio: 'ignore',
	})
	t.after(() => {
		try {
			process.kill(-child.pid!, 'SIGKILL')
		} catch {}
	})
	const opened = openStore(workspace)
	openTest(opened, 'checkout', 'perm-e2e', 'b1')
	launched(opened, 'perm-e2e', 'a1')
	launched(opened, 'perm-e2e', 'a2')
	closeStore(opened)
	const answer = asking({ url }, workspace, 'perm-e2e', 'a1', bash('curl http://127.0.0.1/'))
	await waitOpen(workspace, 1)
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/plans/checkout?view=needs&focus=list', url).href)
	await page.waitForFunction(() => document.activeElement?.matches('[data-row]'))
	await page.keyboard.press('1')
	assert.deepEqual(await answer, { status: 200, body: plainBody('{"behavior":"allow"}') })
	assert.equal(openOf(workspace).length, 0)
	const denial = asking({ url }, workspace, 'perm-e2e', 'a2', bash('curl http://127.0.0.1/private'))
	await waitOpen(workspace, 1)
	const { page: denialPage } = await pageFor(t, url)
	await denialPage.goto(new URL('/permissions/perm-e2e/P2', url).href)
	await denialPage.waitForFunction(() => document.activeElement?.matches('[data-sub]'))
	await denialPage.keyboard.press('3')
	await denialPage.locator('#deny-text').fill('The private path is outside this test.')
	await denialPage.getByRole('button', { name: 'Deny', exact: true }).click()
	assert.deepEqual(await denial, {
		status: 200,
		body: plainBody('{"behavior":"deny","message":"The private path is outside this test."}'),
	})
	assert.equal(openOf(workspace).length, 0)
	assert.deepEqual(
		allOf(workspace, 'perm-e2e').map((item) => item.decision?.kind),
		['allow', 'deny']
	)
})

test('39 the packaged activity stream replays only events after its cursor', async ({ t }) => {
	const { workspace, url } = await prepared(t)
	const response = await fetch(new URL('/events?subjects=plan:checkout', url), {
		headers: { Accept: 'text/event-stream' },
	})
	assert.equal(response.status, 200)
	assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/)
	const reader = response.body!.getReader()
	assert.match(new TextDecoder().decode((await reader.read()).value), /retry: 2000/)
	const next = reader.read()
	must(workspace, [
		'gap',
		'answer',
		'checkout',
		'G2',
		'--kind',
		'defer',
		'--value',
		'Out of scope.',
		'--rationale',
		'Fixture decision.',
	])
	const live = new TextDecoder().decode((await next).value)
	const id = /^id: (\d+)$/m.exec(live)?.[1]
	assert.equal(/^data: plan:checkout$/m.test(live), true)
	assert(id)
	must(workspace, [
		'gap',
		'answer',
		'checkout',
		'G1',
		'--kind',
		'clarify',
		'--value',
		'Promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Fixture decision.',
	])
	const replay = await fetch(new URL('/events?subjects=plan:checkout', url), {
		headers: { 'Last-Event-ID': id, Accept: 'text/event-stream' },
	})
	assert.equal(replay.status, 200)
	const replayReader = replay.body!.getReader()
	let replayed = ''
	for (let attempt = 0; attempt < 5 && !/data: plan:checkout/.test(replayed); attempt++)
		replayed += new TextDecoder().decode((await replayReader.read()).value)
	assert.match(replayed, /data: plan:checkout/)
	assert(Number(/^id: (\d+)$/m.exec(replayed)?.[1]) > Number(id))
	await replayReader.cancel()
	await reader.cancel()
})

test('39b a page of a plan refreshes on a write of its work, and a work write is no change of the plan record', async ({
	t,
}) => {
	const { workspace, url } = await prepared(t)
	const response = await fetch(new URL('/events?subjects=plan:checkout', url), {
		headers: { Accept: 'text/event-stream' },
	})
	const reader = response.body!.getReader()
	assert.match(new TextDecoder().decode((await reader.read()).value), /retry: 2000/)
	const opened = openStore(workspace)
	openTest(opened, 'checkout', 'live', 'b1')
	closeStore(opened)
	let live = ''
	for (let attempt = 0; attempt < 10 && !/^data: .*work:plan:checkout/m.test(live); attempt++)
		live += new TextDecoder().decode((await reader.read()).value)
	assert.match(live, /^data: .*work:plan:checkout/m)
	await reader.cancel()
	const subjects = read(workspace, (db) =>
		db.db
			.prepare("SELECT subjects FROM operations WHERE command = 'work take'")
			.all()
			.map((row) => JSON.parse(String(row.subjects)) as string[])
	)
	assert.equal(subjects.length, 1)
	assert.ok(subjects[0].includes('work:plan:checkout'), subjects[0].join(', '))
	assert.ok(!subjects[0].includes('plan:checkout'), subjects[0].join(', '))
})

test('40 select the current build and download its evidence-backed report for offline review', async ({ t }) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	ready(opened)
	const record = (runId: string, build: string, marker: string) => {
		beginRun(opened, actor, { runId, reference: 'checkout@2', tests: ['T1'], build, instance: 'local' })
		const evidence = checkAssertion(opened, actor, {
			runId,
			testId: 'T1',
			assertionId: 'A1',
			result: 'passed',
			observed: `${marker} The confirmation shows 400 PLN.`,
			evidence: [{ text: marker }],
		})
		checkAssertion(opened, actor, {
			runId,
			testId: 'T1',
			assertionId: 'A2',
			observed: '1',
			evidence: [{ text: `${build} order record is correct` }],
		})
		closeTest(opened, actor, { runId, testId: 'T1' })
		finishRun(opened, actor, {
			runId,
			completion: 'completed',
			cleanup: 'completed',
			cleanupReason: 'No browser or test data was left open.',
		})
		return (evidence.data.evidenceIds as string[])[0]
	}
	record('old-run', 'build-old', 'OLD_BUILD_EVIDENCE totalPLN=240 must not appear in the selected report.')
	const evidenceId = record('current-run', 'build-current', 'CURRENT_BUILD_EVIDENCE: HTTP 200, totalPLN=240.')
	closeStore(opened)
	const { url, server } = await startUi(t, workspace)
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/runs?build=build-current', url).href)
	const rows = page.locator('[data-row][data-href^="/runs/"]')
	assert.equal(await rows.count(), 1)
	assert.equal(await rows.getAttribute('data-href'), '/runs/current-run')
	await rows.click()
	await page.waitForURL(/\/runs\/current-run$/)
	await page.locator('details[data-menu] summary').filter({ hasText: 'Download report' }).click()
	const [download] = await Promise.all([
		page.waitForEvent('download'),
		page.locator('a[data-download="html"]').click(),
	])
	const reportPath = join(workspace, 'current-run-report.html')
	await download.saveAs(reportPath)
	const response = await fetch(new URL(`/evidence/${evidenceId}`, url))
	assert.equal(response.status, 200)
	const evidencePath = join(workspace, 'current-run-evidence.txt')
	writeFileSync(evidencePath, Buffer.from(await response.arrayBuffer()))
	const stop = once(server, 'exit')
	server.kill('SIGTERM')
	await stop
	const html = readFileSync(reportPath, 'utf8')
	assert.match(html, /Test report: current-run/)
	assert.match(html, /build-current/)
	assert.match(html, /CURRENT_BUILD_EVIDENCE: HTTP 200, totalPLN=240/)
	assert.doesNotMatch(html, /OLD_BUILD_EVIDENCE/)
	assert.match(html, /Content-Security-Policy" content="default-src 'none'/)
	assert.doesNotMatch(html, /<(?:script|link|img)[^>]+(?:src|href)="https?:\/\//i)
	assert.equal(readFileSync(evidencePath, 'utf8'), 'CURRENT_BUILD_EVIDENCE: HTTP 200, totalPLN=240.')
	await assert.rejects(fetch(url), /fetch failed|ECONNREFUSED/)
	const external: string[] = []
	page.on('request', (request) => {
		if (/^https?:/.test(request.url())) external.push(request.url())
	})
	await page.goto(pathToFileURL(reportPath).href)
	assert.equal(await page.getByRole('heading', { name: 'Test report: current-run' }).count(), 1)
	assert.ok((await page.getByText('CURRENT_BUILD_EVIDENCE: HTTP 200, totalPLN=240.').count()) > 0)
	assert.deepEqual(external, [])
})

test('41 no-JS refused decision keeps the entered text for correction', async ({ t }) => {
	const { workspace, url } = await prepared(t)
	const { page } = await pageFor(t, url, { javaScriptEnabled: false })
	await page.goto(new URL('/plans/checkout@1/gaps/G2', url).href)
	const answer = page.getByLabel('Answer', { exact: true })
	await answer.fill('Keep the answer while I correct its missing rationale.')
	await page.getByLabel(/Source/).fill('')
	await page.getByLabel('Rationale').fill('The owner has confirmed the refund window.')
	await page.getByRole('button', { name: /Record answer/ }).click()
	await page
		.getByRole('alert')
		.filter({ hasText: /source/i })
		.waitFor()
	assert.equal(await answer.inputValue(), 'Keep the answer while I correct its missing rationale.')
	await page.getByLabel(/Source/).fill('Product owner')
	await page.getByRole('button', { name: /Record answer/ }).click()
	await page.getByRole('status').filter({ hasText: 'Answered checkout' }).waitFor()
	assert.equal(
		read(workspace, (db) => planDetail(db, 'checkout').pendingDecisions[0].gapId),
		'G2'
	)
})

test('42 the packaged UI restarts and accepts a form using persisted record state', async ({ t }) => {
	const workspace = directory(t)
	seedDemo(workspace)
	const historyBefore = Number(
		read(workspace, (db) => db.db.prepare('SELECT count(*) AS n FROM operations').get()!.n)
	)
	assert(historyBefore > 0, 'the existing run has recorded operation history')
	const first = await startUi(t, workspace)
	const { page } = await pageFor(t, first.url)
	await page.goto(new URL('/plans/checkout?item=g%3AG2', first.url).href)
	const token = await page.locator('input[name="csrf"]').first().inputValue()
	await stopProcess(first.server)
	const second = await startUi(t, workspace)
	await page.goto(new URL('/plans/checkout?item=g%3AG2', second.url).href)
	await page.locator('input[name="csrf"]').first().waitFor({ state: 'attached' })
	assert.notEqual(await page.locator('input[name="csrf"]').first().inputValue(), token)
	await page.locator('#answer-text').fill('Refunds are outside this test scope.')
	await page.getByRole('button', { name: /Send the answer/ }).click()
	await page
		.getByRole('status')
		.filter({ hasText: /Answered checkout/ })
		.waitFor()
	assert.equal(
		read(workspace, (db) => planDetail(db, 'checkout').pendingDecisions.length),
		1
	)
	assert.equal(
		Number(read(workspace, (db) => db.db.prepare('SELECT count(*) AS n FROM operations').get()!.n)),
		historyBefore + 1
	)
})

test('Show built-in and custom tool recipes read-only in the review UI — a custom recipe is missing, unmarked, or its text runs as HTML.', async ({
	t,
}) => {
	const workspace = realpathSync(directory(t))
	must(workspace, ['init'])
	const { url } = await startUi(t, workspace)
	const { page } = await pageFor(t, url)
	await page.goto(new URL('/settings/recipes', url).href)
	await page.locator('[data-live]:not(.down):not([hidden])').waitFor()
	const builtIn = ['maestro-mcp', 'maestro', 'node', 'playwright-cli']
	const sources = () =>
		page
			.locator('[data-region="recipes"] [data-row]')
			.evaluateAll((rows) =>
				rows.map((row) => [
					row.getAttribute('data-label'),
					row.querySelector('[data-source]')?.getAttribute('data-source'),
				])
			)
	assert.deepEqual(
		await sources(),
		builtIn.map((name) => [name, 'built-in'])
	)
	const empty = page.locator('[data-region="recipes"] .e84-empty')
	assert.match((await empty.textContent()) ?? '', /No custom recipe yet\.[\s\S]*Drop a recipe JSON file in/)
	assert.equal(await page.locator('main form, main button').count(), 0)

	const injected = `<img src=x onerror="document.body.dataset.injected='yes'">`
	const usage = `# Acme\n\nRun acme stock --store <store>.\n\n<script>document.body.dataset.injected = 'script'</script>\n${injected}\n`
	const recipe = {
		name: 'acme',
		capability: 'inventory',
		kind: 'cli',
		purpose: `Read stock levels ${injected}`,
		detect: 'path',
		entryPoints: [{ name: 'store', kind: 'value', purpose: 'The store code.', pattern: '^[A-Z]{3}$' }],
		reachable: [{ check: 'command', run: ['acme', 'ping', '{store}'], contains: ['pong'] }],
		environment: {},
		workspaceFolders: [],
		observeFrom: { stock: 'state' },
		evidence: ['stock_report'],
		usage: usage.split('\n'),
	}
	const json = JSON.stringify(recipe, null, 2) + '\n'
	const folder = join(workspace, '.checkmate', 'recipes')
	const path = join(folder, 'acme.json')
	mkdirSync(folder, { recursive: true })
	writeFileSync(path, json)
	await page.locator('[data-region="recipes"] [data-label="acme"]').waitFor()
	assert.deepEqual(await sources(), [...builtIn.map((name) => [name, 'built-in']), ['acme', 'custom']])
	assert.equal(await empty.count(), 0)
	assert.match(
		(await page.locator('[data-label="acme"]').textContent()) ?? '',
		/Read stock levels <img src=x onerror=/
	)

	await page.locator('[data-label="acme"]').click()
	await page.waitForURL(/\/settings\/recipes\/acme$/)
	const facts = await page.locator('#recipe + .e84-facts').innerText()
	assert.equal(await page.locator('#recipe + .e84-facts [data-source]').getAttribute('data-source'), 'custom')
	assert.ok(facts.includes(path), facts)
	assert.match(facts, /inventory · command-line tool/)
	assert.match(facts, /acme on PATH/)
	const requires = await page.locator('section[aria-labelledby="requires"]').innerText()
	assert.match(requires, /store · value · format \^\[A-Z\]\{3\}\$/)
	assert.match(requires, /Command acme ping \{store\} exits with code 0, and its output contains pong\./)
	assert.equal(await page.locator('[data-usage]').textContent(), usage)
	assert.equal(await page.locator('[data-json]').isVisible(), false)
	assert.equal(await page.locator('[data-json]').textContent(), json)
	assert.equal(await page.locator('main img, main script').count(), 0)
	assert.equal(await page.locator('main form, main button').count(), 0)
	assert.equal(await page.evaluate(() => document.body.dataset.injected ?? null), null)

	const { usage: _usage, ...withoutUsage } = recipe
	writeFileSync(path, JSON.stringify(withoutUsage))
	await page.reload()
	assert.equal(await page.locator('[data-usage], a[href="#usage"]').count(), 0)
	assert.equal(await page.locator('[data-json]').textContent(), JSON.stringify(withoutUsage))

	await page.goto(new URL('/settings/recipes/node', url).href)
	const nodeFacts = await page.locator('#recipe + .e84-facts').innerText()
	assert.equal(await page.locator('#recipe + .e84-facts [data-source]').getAttribute('data-source'), 'built-in')
	assert.match(nodeFacts, /The Node\.js that runs Checkmate/)
	assert.doesNotMatch(nodeFacts, /FILE/)
	const nodeUsage = (await page.locator('[data-usage]').textContent()) ?? ''
	assert.match(nodeUsage, /^# HTTP recipe\n\n\S/)
	assert.doesNotMatch(nodeUsage, /Agent only/)
	assert.equal((await fetch(new URL('/settings/recipes/missing', url))).status, 404)

	await page.goto(new URL('/settings/recipes', url).href)
	await page.locator('[data-live]:not(.down):not([hidden])').waitFor()
	writeFileSync(join(workspace, '.checkmate', 'recipes', 'bad.json'), injected)
	const bad = page.locator('[data-region="recipes"] [data-label="bad.json"]')
	await bad.waitFor()
	assert.deepEqual(await sources(), [
		...builtIn.map((name) => [name, 'built-in']),
		['acme', 'custom'],
		['bad.json', 'invalid'],
	])
	assert.equal(await page.locator('.e84-notice').count(), 0)
	assert.match((await bad.textContent()) ?? '', /bad\.json is not valid: Cannot read JSON: .*<img src=x/)
	await bad.click()
	await page.waitForURL(/\/settings\/invalid-recipes\?file=bad\.json$/)
	const error = (await page.locator('[data-error]').textContent()) ?? ''
	assert.ok(
		error.startsWith(
			`Tool recipe ${join(workspace, '.checkmate', 'recipes', 'bad.json')} is not valid: Cannot read JSON: `
		),
		error
	)
	assert.match(error, /<img src=x/)
	assert.ok(
		(await page.locator('main .e84-facts').innerText()).includes(
			join(workspace, '.checkmate', 'recipes', 'bad.json')
		)
	)
	assert.equal(await page.locator('main img, main form, main button').count(), 0)
	assert.equal(await page.evaluate(() => document.body.dataset.injected ?? null), null)
	assert.equal((await fetch(new URL('/settings/invalid-recipes?file=acme.json', url))).status, 404)
	assert.match(await page.locator('main .e84-facts').innerText(), /Edit this JSON file to fix the listed problems/)
	await page.goto(new URL('/settings/recipes', url).href)
	await page.locator('[data-live]:not(.down):not([hidden])').waitFor()
	writeFileSync(join(folder, 'bad.json'), JSON.stringify({ ...recipe, name: 'bad' }))
	await page.locator('[data-label="bad"] [data-source="custom"]').waitFor()
	rmSync(join(folder, 'bad.json'))
	rmSync(path)
	await page.locator('[data-region="recipes"] .e84-empty').waitFor()
})

test('The dev-only component catalogue shows every component in light and dark without console errors, and checkmate ui does not serve it.', async ({
	t,
}) => {
	const components = readdirSync(join(root, 'plugin/src/ui/components'))
		.filter((name) => name.endsWith('.ts') && !name.endsWith('.catalogue.ts'))
		.map((name) => name.slice(0, -'.ts'.length))
	assert.ok(components.length > 0)
	const plain = await startSourceUi({ workspace: directory(t) })
	t.after(() => plain.close())
	assert.equal((await fetch(new URL('/catalogue', plain.url))).status, 404)
	const ui = await startSourceUi({ workspace: directory(t), catalogue: true })
	t.after(() => ui.close())
	assert(browser)
	for (const theme of ['crt', 'contrast']) {
		const context = await browser.newContext({
			viewport: { width: 1280, height: 900 },
			reducedMotion: 'reduce',
		})
		t.after(() => context.close())
		await context.addCookies([{ name: 'checkmate_theme', value: theme, url: ui.url }])
		await context.route('**/settings/harness/models?*', (route) =>
			route.fulfill({ json: { models: [], primary: null, defaultModel: null } })
		)
		const page = await context.newPage()
		const errors: string[] = []
		page.on('console', (message) => {
			if (message.type() === 'error') errors.push(message.text())
		})
		page.on('pageerror', (error) => errors.push(String(error)))
		await page.goto(new URL('/catalogue', ui.url).href)
		await page.locator('[data-live]:not([hidden])').first().waitFor()
		assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
		for (const name of components) {
			const entry = page.locator(`[data-catalogue-entry="${name}"]`)
			assert.equal(await entry.count(), 1, `${name} has no catalogue entry in ${theme}`)
			assert.ok(await entry.locator('[data-catalogue-example]').count(), `${name} has no example in ${theme}`)
		}
		assert.deepEqual(errors, [], `console errors in ${theme}`)
	}
})
