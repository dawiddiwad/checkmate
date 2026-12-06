import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from '../context.ts'
import { actor, directory, json, plan, store, target } from '../support.ts'
import { binary } from './packed-cli.ts'
import { fakeClaude, type FakeReplies } from '../claude.ts'
import { fixture } from '../fixture.ts'
import { coupon, done, ended, openTest, stacks } from '../explorations.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import { answerGap } from '../../plugin/src/plans.ts'

type Row = Record<string, string | number | null>

const quote = { text: 'The quote is 240 PLN.', source: 'ticket.md', area: 'Quote' }
const list = { text: 'The list is newest first.', source: 'ticket.md', area: 'List' }
const quoteSeen = {
	kind: 'criterion',
	id: 'C1',
	rule: 'R1',
	text: quote.text,
	source: 'ticket.md',
	verdict: 'ok',
	saw: 'The quote page showed 240 PLN.',
}
const listSeen = {
	kind: 'criterion',
	id: 'C2',
	rule: 'R2',
	text: list.text,
	source: 'ticket.md',
	verdict: 'ok',
	saw: 'The newest item was first.',
}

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

// A workspace with the target shop on a local fixture. The explorers are the controlled fake host.
async function prepared(t: TestContext, replies: FakeReplies = {}) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), '1. The quote is 240 PLN.\n2. The list is newest first.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, replies)
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = (args: string[], input = '', extra: NodeJS.ProcessEnv = {}) =>
		command(workspace, { ...env, ...extra }, args, input)
	const ok = async (args: string[], input = '', extra: NodeJS.ProcessEnv = {}) => {
		const result = await run(args, input, extra)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const refused = async (args: string[], reason: RegExp, extra: NodeJS.ProcessEnv = {}) => {
		const result = await run(args, '', extra)
		assert.equal(result.code, 1, result.output)
		assert.match(result.output, reason)
		return result.body
	}
	const query = async (sql: string) => (await ok(['query', sql])).rows as Row[]
	const humanQa = () => ok(['services', 'save'], JSON.stringify({ ...defaultServices, qa: { consumer: 'human' } }))
	const open = (planId: string, ...more: string[]) =>
		ok([
			'plan',
			'open',
			planId,
			'--target',
			'shop',
			'--objective',
			'Test the shop.',
			'--source',
			'ticket.md',
			...more,
		])
	await ok([
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
	])
	return { workspace, app, host, run, ok, refused, query, humanQa, open }
}

test('M1 and M6: qa plan on an exploratory plan is refused and writes no work; after plan mode plan it is accepted.', async ({
	t,
}) => {
	const { ok, refused, query, humanQa, open } = await prepared(t)
	await humanQa()
	const opened = await open('cart')
	assert.equal(opened.mode, 'exploratory')
	const body = await refused(
		['qa', 'plan', 'cart', '--build', 'b1'],
		/Plan cart is in exploratory mode\. qa\.plan writes the tests of a plan in plan mode\./
	)
	assert.equal(body.hint, 'The oracle changes the mode: checkmate plan mode cart plan --rationale "<why>"')
	assert.deepEqual(await query('SELECT work_id FROM work'), [])
	const changed = await ok(['plan', 'mode', 'cart', 'plan', '--rationale', 'Write the tests from the ticket.'])
	assert.deepEqual([changed.mode, changed.previous, changed.recorded], ['plan', 'exploratory', true])
	const requested = await ok(['qa', 'plan', 'cart', '--build', 'b1'])
	assert.equal(requested.recorded, true)
	const [work] = await query('SELECT type, subject, body FROM work')
	assert.deepEqual([work.type, work.subject], ['qa.plan', 'cart'])
	assert.equal(JSON.parse(String(work.body)).input.build, 'b1')
	assert.equal((await ok(['plan', 'request', 'cart'])).mode, 'plan')
})

test('M2 and M8: plan mode is a guarded oracle decision — one row for each change, a repeat records nothing, and an agent of a claim cannot change the mode or promote.', async ({
	t,
}) => {
	const { ok, refused, query, humanQa, open } = await prepared(t)
	await open('cart')
	const rows = () => query("SELECT mode, rationale, actor FROM plan_modes WHERE plan_id = 'cart'")
	const operations = () => query("SELECT status FROM operations WHERE command = 'plan mode' ORDER BY rowid")
	const first = await ok(['plan', 'mode', 'cart', 'plan', '--rationale', 'A build exists.'])
	assert.equal(first.recorded, true)
	assert.deepEqual(await rows(), [{ mode: 'plan', rationale: 'A build exists.', actor: 'oracle' }])
	assert.deepEqual(await operations(), [{ status: 'completed' }])
	const repeat = await ok(['plan', 'mode', 'cart', 'plan', '--rationale', 'Again.'])
	assert.deepEqual([repeat.mode, repeat.previous, repeat.recorded], ['plan', 'plan', false])
	assert.equal((await rows()).length, 1)
	await refused(['plan', 'mode', 'cart', 'fast', '--rationale', 'Why not.'], /Invalid plan mode: fast\./)
	await refused(['plan', 'mode', 'cart', 'exploratory', '--rationale', ''], /Missing rationale \(--rationale\)/)
	await refused(['plan', 'mode', 'nope', 'plan', '--rationale', 'Why.'], /Unknown plan: nope\./)
	await humanQa()
	const setup = await ok(['qa', 'setup', 'shop'])
	const { token } = await ok(['work', 'claim', setup.workId, '--consumer', 'ada', '--kind', 'human'])
	await refused(
		['plan', 'mode', 'cart', 'exploratory', '--rationale', 'Under a claim.'],
		/plan mode is guarded\. It stays with a person, so it cannot run under a work claim\./,
		{ CHECKMATE_WORK: token }
	)
	const owner = { CHECKMATE_OWNER: 'a'.repeat(32) }
	await refused(
		['plan', 'mode', 'cart', 'exploratory', '--rationale', 'An agent.'],
		/A process of a claim cannot run checkmate plan mode\./,
		owner
	)
	await refused(
		['plan', 'promote', 'cart@1', '--build', 'b1', '--rationale', 'An agent.'],
		/A process of a claim cannot run checkmate plan promote\./,
		owner
	)
	assert.equal((await rows()).length, 1)
	assert.equal((await ok(['status', 'cart'])).mode, 'plan')
})

test('M5: a plan in plan mode waits on the factory for the build of its request — no qa plan and no exploration starts — and waits on QA when an instance serves the build.', async ({
	t,
}) => {
	const { app, ok, refused, query, humanQa, open } = await prepared(t)
	await humanQa()
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const waiting = await ok(['status', 'cart'])
	assert.deepEqual([waiting.state, waiting.waitsOn], ['needs_build', 'factory'])
	assert.deepEqual(waiting.why, ['Plan cart waits for build b7. No active instance of shop serves it.'])
	assert.match(waiting.next[0], /^checkmate target instance add shop <name> --entry \S+=<URL of b7> --build b7$/)
	await refused(['qa', 'plan', 'cart'], /Plan cart waits for build b7\. No active instance of shop serves it\./)
	await refused(
		['explore', 'start', 'cart', '--build', 'b7', '--level', 'smoke', '--allow', 'Read'],
		/Plan cart waits for build b7\./
	)
	assert.deepEqual(await query('SELECT work_id FROM work'), [])
	assert.deepEqual(await query('SELECT exploration_id FROM explorations'), [])
	const entry = (await ok(['target', 'show', 'shop'])).profile.entryPoints[0].name
	await ok(['target', 'instance', 'add', 'shop', 'seven', '--entry', `${entry}=${app.baseUrl}`, '--build', 'b7'])
	const ready = await ok(['status', 'cart'])
	assert.deepEqual([ready.state, ready.waitsOn], ['needs_plan', 'qa'])
	assert.deepEqual(ready.why, ['Plan cart is in plan mode and has no plan yet.'])
	assert.equal(ready.next[0], 'checkmate qa plan cart --build b7')
	const requested = await ok(['qa', 'plan', 'cart', '--instance', 'seven'])
	assert.equal(requested.recorded, true)
	const [work] = await query('SELECT body FROM work')
	assert.deepEqual(
		[JSON.parse(String(work.body)).input.build, JSON.parse(String(work.body)).input.instance],
		['b7', 'seven']
	)
})

test('M5: an exploratory plan waits for the build of its request only when the profile says startup.waitForBuild.', async ({
	t,
}) => {
	const { ok, refused, open } = await prepared(t)
	const shown = await ok(['target', 'show', 'shop'])
	const save = (waitForBuild: boolean) =>
		ok(
			['target', 'save', 'shop'],
			JSON.stringify({
				...shown.profile,
				revision: shown.revision + (waitForBuild ? 1 : 2),
				startup: { ...shown.profile.startup, waitForBuild },
			})
		)
	await save(true)
	await open('built', '--build', 'b9')
	const waiting = await ok(['status', 'built'])
	assert.deepEqual([waiting.state, waiting.waitsOn, waiting.mode], ['needs_build', 'factory', 'exploratory'])
	assert.deepEqual(waiting.why, ['Plan built waits for build b9. No active instance of shop serves it.'])
	await refused(
		['explore', 'start', 'built', '--build', 'b9', '--level', 'smoke', '--allow', 'Read'],
		/Plan built waits for build b9\./
	)
	await open('unbuilt')
	assert.equal((await ok(['status', 'unbuilt'])).state, 'ready_to_test')
	await save(false)
	assert.equal((await ok(['status', 'built'])).state, 'ready_to_test')
})

test('Exploratory loop: the plan edit after each exploration adds the test of a rule with a verdict, the status shows what is not clean, and the clean rules promote with no run.', async ({
	t,
}) => {
	const { ok, refused, query, host, open } = await prepared(t, { rules: [quote, list], recorder: [quoteSeen] })
	await open('cart')
	const first = await ok(['test', 'cart', '--build', 'b1', '--level', 'smoke', '--allow', 'Read'])
	assert.equal(first.mode, 'exploratory')
	assert.equal((await ok(['explore', 'wait', first.explorationId, '--timeout', '60'])).state, 'completed')
	const unclean = await ok(['status', 'cart'])
	assert.deepEqual([unclean.state, unclean.waitsOn, unclean.mode], ['ready_to_test', 'qa', 'exploratory'])
	assert.equal(unclean.clean.clean, false)
	assert.equal(unclean.clean.explorationId, first.explorationId)
	for (const reason of ['Rule R2 has no test.', 'Rule R2 has no verdict on build b1.'])
		assert.ok(unclean.clean.reasons.includes(reason), unclean.clean.reasons.join(' '))
	assert.ok(unclean.clean.reasons.some((reason: string) => /^Gap UR2 is open: /.test(reason)))
	assert.deepEqual(unclean.why, unclean.clean.reasons)
	assert.match(unclean.next.join('\n'), /checkmate test cart --build b1 --allow Read --allow Bash/)
	const notClean = await refused(
		['plan', 'promote', 'cart@1', '--build', 'b1', '--rationale', 'Too early.'],
		/The rules of cart are not clean on build b1\. .*Rule R2 has no test\./
	)
	assert.equal(notClean.refusal, 'prohibited')
	host.reply({ rules: [quote, list], recorder: [quoteSeen, listSeen] })
	const second = await ok(['test', 'cart', '--build', 'b1', '--level', 'smoke', '--allow', 'Read'])
	assert.deepEqual([second.mode, second.chosenBy, second.run], ['exploratory', 'auto', null])
	assert.equal((await ok(['explore', 'wait', second.explorationId, '--timeout', '60'])).state, 'completed')
	const edited = (await ok(['plan', 'show', 'cart'])).plan
	assert.deepEqual(
		edited.tests.map((item: { id: string }) => item.id),
		['TR1', 'TR2']
	)
	assert.equal(
		edited.gaps.some((gap: { id: string }) => gap.id === 'UR2'),
		false
	)
	const clean = await ok(['status', 'cart'])
	assert.deepEqual([clean.state, clean.waitsOn], ['ready_to_promote', 'oracle'])
	assert.deepEqual(clean.clean, { build: 'b1', explorationId: second.explorationId, clean: true, reasons: [] })
	assert.deepEqual(clean.why, ['The rules of cart are clean on build b1.'])
	assert.ok(
		clean.next.includes(`checkmate plan promote cart@${edited.revision} --build b1 --rationale "<why>"`),
		clean.next.join('\n')
	)
	await refused(
		['plan', 'promote', `cart@${edited.revision}`, '--run', 'run-1', '--build', 'b1', '--rationale', 'With a run.'],
		/Plan cart is in exploratory mode\. Its promotion uses the clean-rules gate and names no run\./
	)
	const promote = ['plan', 'promote', `cart@${edited.revision}`, '--build', 'b1', '--rationale', 'Rules are clean.']
	const promoted = await ok(promote)
	assert.deepEqual(
		[promoted.revision, promoted.explorationId, promoted.tests, promoted.recorded],
		[edited.revision + 1, second.explorationId, ['TR1', 'TR2'], true]
	)
	assert.equal((await ok(promote)).recorded, false)
	const [row] = await query(
		"SELECT run_id, result_sha256, exploration_id, length(rules_sha256) AS digest FROM plan_promotions WHERE plan_id = 'cart'"
	)
	assert.deepEqual(row, { run_id: null, result_sha256: null, exploration_id: second.explorationId, digest: 64 })
	const [listed] = (await ok(['plan', 'promotions', 'cart'])).promotions
	assert.deepEqual(
		[listed.basis, listed.explorationId, listed.runId, listed.accepted],
		['exploration', second.explorationId, null, true]
	)
	const passed = await ok(['status', 'cart'])
	assert.deepEqual(
		[passed.state, passed.waitsOn, passed.why],
		['passed', 'none', [`cart@${edited.revision + 1} is promoted. Its tests are permanent.`]]
	)
	const permanent = await ok(['run', 'permanent', 'run-p', 'cart', '--build', 'b1'])
	assert.deepEqual(permanent.tests, ['TR1', 'TR2'])
})

test('M3: one gate for each mode — a plan in plan mode needs --run, and the run gate still promotes it; test routes a plan in plan mode with ready tests to the run.', async ({
	t,
}) => {
	const { workspace, ok, refused, query } = await prepared(t)
	writeFileSync(join(workspace, 'quote.md'), 'The quote is 240.\n')
	await ok([
		'plan',
		'open',
		'quote',
		'--target',
		'shop',
		'--objective',
		'Test the quote.',
		'--source',
		'quote.md',
		'--mode',
		'plan',
	])
	await ok(
		['plan', 'save', 'quote'],
		JSON.stringify({
			requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'quote.md' }],
			tests: [
				{
					id: 'T1',
					title: 'Quote',
					requirementIds: ['R1'],
					capability: 'http',
					operations: ['any_test_operation'],
					dependsOn: [],
					preconditions: [],
					action: 'Read the quote.',
					assertions: [
						{
							id: 'A1',
							check: 'The quote is 240.',
							checkKind: 'deterministic',
							observe: 'the quote',
							expected: '240',
						},
					],
				},
			],
			gaps: [],
		})
	)
	await refused(
		['plan', 'promote', 'quote@1', '--build', 'b1', '--rationale', 'No run.'],
		/Name the run with --run <runId>\./
	)
	const routed = await ok(['test', 'quote', '--build', 'b1', '--allow', 'Read'])
	assert.equal(routed.mode, 'regression')
	assert.deepEqual(routed.run.tests, ['T1'])
	assert.deepEqual(await query('SELECT exploration_id FROM explorations'), [])
	const runId = routed.run.runId
	await ok(['run', 'check', runId, 'T1', 'A1', '--observed', '240', '--evidence', '-'], 'GET /quote returned 240.')
	await ok(['run', 'close', runId, 'T1'])
	await ok([
		'run',
		'finish',
		runId,
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	await ok(['result', 'accept', runId, '--rationale', 'It passed.'])
	const promoted = await ok([
		'plan',
		'promote',
		'quote@1',
		'--run',
		runId,
		'--build',
		'b1',
		'--rationale',
		'The run passed.',
	])
	assert.deepEqual([promoted.revision, promoted.runId, promoted.recorded], [2, runId, true])
	const [listed] = (await ok(['plan', 'promotions', 'quote'])).promotions
	assert.deepEqual([listed.basis, listed.runId, listed.explorationId, listed.accepted], ['run', runId, null, true])
})

test('The clean rules name each open claim, open question, open gap, pending decision, wrong verdict, and an exploration that is not completed.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	plan(opened)
	openTest(opened, 'checkout', 'x-1', 'b1')
	ended(opened, 'x-1', 'tester-1', [
		stacks,
		coupon,
		{ kind: 'criterion', id: 'C1', rule: 'R1', text: 'The total is 400 PLN.', verdict: 'wrong', saw: '380 PLN.' },
		{ kind: 'criterion', id: 'C2', rule: 'R2', text: 'The promotion applies.', verdict: 'ok' },
	])
	const reasons = () => {
		const status = json(workspace, ['status', 'checkout'])
		assert.equal(status.code, 0, JSON.stringify(status.body))
		return status.body.clean.reasons as string[]
	}
	const running = reasons()
	assert.ok(
		running.some((reason) => /^Exploration x-1 on build b1 is (?!completed)\w+\.$/.test(reason)),
		running.join('\n')
	)
	done(opened, 'x-1')
	const found = reasons()
	for (const pattern of [
		/^Claim \S+ is suspected: Two coupons stack$/,
		/^Question \S+ is open: Can a coupon apply to a sale item\?$/,
		/^Gap G1 is open: /,
		/^Rule R1 has a wrong verdict on build b1\.$/,
		/^The verdict of rule R2 on build b1 has no evidence\.$/,
	])
		assert.ok(
			found.some((reason) => pattern.test(reason)),
			`${pattern} in:\n${found.join('\n')}`
		)
	assert.equal(
		found.some((reason) => reason.startsWith('Exploration x-1')),
		false
	)
	answerGap(opened, actor, {
		planId: 'checkout',
		gapId: 'G1',
		kind: 'clarify',
		value: 'The promotion replaces loyalty.',
		source: 'decisions#promotion',
		rationale: 'Product decision.',
	})
	const decided = reasons()
	assert.ok(decided.includes('Gap G1 has a pending clarify decision.'), decided.join('\n'))
	assert.equal(
		decided.some((reason) => /^Gap G1 is open: /.test(reason)),
		false
	)
})

test('An exploration of a plan in plan mode writes no first revision: the plan still waits on QA for qa plan, and the result of the exploration says why.', async ({
	t,
}) => {
	const { ok, query, open } = await prepared(t, { rules: [quote, list], recorder: [quoteSeen, listSeen] })
	await open('cart', '--mode', 'plan')
	const started = await ok([
		'test',
		'cart',
		'--build',
		'b1',
		'--mode',
		'exploratory',
		'--level',
		'smoke',
		'--allow',
		'Read',
	])
	assert.equal((await ok(['explore', 'wait', started.explorationId, '--timeout', '60'])).state, 'completed')
	assert.deepEqual(await query("SELECT revision FROM plan_revisions WHERE plan_id = 'cart'"), [])
	const [saved] = await query(
		"SELECT status, response FROM operations WHERE command = 'plan save' ORDER BY rowid DESC LIMIT 1"
	)
	assert.equal(saved.status, 'rejected')
	assert.match(
		String(saved.response),
		/Plan cart is in plan mode\. An exploration does not write its first revision\./
	)
	const status = await ok(['status', 'cart'])
	assert.deepEqual([status.state, status.waitsOn, status.mode], ['needs_plan', 'qa', 'plan'])
	assert.match(status.next.join('\n'), /checkmate qa plan cart/)
})
