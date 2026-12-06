import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type SeededContext } from './seeded-workspace.ts'
import { actor, approved, begin, directory, json, plan, revised, store, target } from '../support.ts'
import { binary, fixtureCommand, fixtureResult, queryRows } from './packed-cli.ts'
import { fakeClaude, type FakeReplies } from '../claude.ts'
import { coupon, done, ended, openTest, stacks } from '../explorations.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import { answerGap, rejectPlan } from '../../plugin/src/plans.ts'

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
async function prepared(t: SeededContext, replies: FakeReplies = {}) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), '1. The quote is 240 PLN.\n2. The list is newest first.\n')
	const host = fakeClaude(t, replies)
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = async (args: string[], input = '', extra: NodeJS.ProcessEnv = {}) =>
		Object.keys(extra).length ||
		['test', 'explore', 'qa', 'setup'].includes(args[0]) ||
		(args[0] === 'work' && args[1] === 'wait')
			? command(workspace, { ...env, ...extra }, args, input)
			: fixtureResult(workspace, env, args, input)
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
	const query = (sql: string) => queryRows(workspace, sql) as Row[]
	const humanQa = () =>
		fixtureCommand(
			workspace,
			env,
			['services', 'save'],
			JSON.stringify({ ...defaultServices, qa: { consumer: 'human' } })
		)
	const open = (planId: string, ...more: string[]) =>
		fixtureCommand(workspace, env, [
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
	const explore = async (planId: string, build: string) => {
		const started = await ok(['test', planId, '--build', build, '--level', 'smoke', '--allow', 'Read'])
		assert.equal((await ok(['work', 'wait', started.workId, '--timeout', '60'])).status, 'completed')
		return started.explorationId as string
	}
	const revision = async (planId: string) => (await ok(['plan', 'show', planId])).plan.revision as number
	const app = await t.seed(workspace, ['plan-modes'], async (seed, url) => {
		const setup = await command(seed, env, [
			'setup',
			'--url',
			url,
			'--target',
			'shop',
			'--data',
			'environment',
			'--policy',
			'The test fixture keeps no records.',
		])
		assert.equal(setup.code, 0, setup.output)
	})
	return { workspace, app, host, run, ok, refused, query, humanQa, open, explore, revision }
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
		/Only a person runs checkmate plan mode\. This process has CHECKMATE_WORK, so it is an agent of a claim\./,
		{ CHECKMATE_WORK: token }
	)
	const owner = { CHECKMATE_OWNER: 'a'.repeat(32) }
	await refused(
		['plan', 'mode', 'cart', 'exploratory', '--rationale', 'An agent.'],
		/Only a person runs checkmate plan mode\./,
		owner
	)
	await refused(
		['plan', 'promote', 'cart@1', '--build', 'b1', '--rationale', 'An agent.'],
		/Only a person runs checkmate plan promote\./,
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
	assert.equal(waiting.next[0], 'checkmate factory build cart')
	assert.match(
		waiting.next[1],
		/^Or register the build by hand: checkmate target instance add shop <name> --entry \S+=<URL of b7> --build b7$/
	)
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
	assert.equal(ready.next[0], 'checkmate qa plan cart --build b7 --instance seven')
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
	assert.equal((await ok(['work', 'wait', first.workId, '--timeout', '60'])).status, 'completed')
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
	assert.equal((await ok(['work', 'wait', second.workId, '--timeout', '60'])).status, 'completed')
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

test('The clean rules name a revision that waits for approval or is rejected, and a started run of the plan.', async ({
	t,
}) => {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	openTest(opened, 'checkout', 'x-1', 'build-1')
	done(opened, 'x-1')
	const reasons = () => json(workspace, ['status', 'checkout']).body.clean.reasons as string[]
	assert.ok(reasons().includes('Revision checkout@1 waits for approval.'), reasons().join('\n'))
	rejectPlan(opened, actor, { reference: 'checkout@1', rationale: 'Not yet.' })
	assert.ok(reasons().includes('Revision checkout@1 is rejected.'), reasons().join('\n'))
	revised(opened)
	approved(opened)
	begin(opened, 'run-1', ['T1', 'T2'], 'build-1')
	const started = reasons()
	assert.ok(started.includes('Run run-1 is started.'), started.join('\n'))
	assert.equal(
		started.some((reason) => reason.startsWith('Revision checkout@2')),
		false
	)
})

test('M6: a plan in plan mode with no revision takes only qa.plan — the start of an exploration is refused and writes nothing, and a harvest of an opened exploration writes no revision and no rules.', async ({
	t,
}) => {
	const { ok, refused, query, humanQa, open } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen, listSeen],
	})
	await humanQa()
	await open('cart', '--mode', 'plan')
	const first = /Plan cart is in plan mode and has no plan yet\. QA writes it first\./
	const body = await refused(
		['test', 'cart', '--build', 'b1', '--mode', 'exploratory', '--level', 'smoke', '--allow', 'Read'],
		first
	)
	assert.equal(
		body.hint,
		'checkmate qa plan cart, or the oracle changes the mode: checkmate plan mode cart exploratory --rationale "<why>"'
	)
	await refused(['explore', 'start', 'cart', '--build', 'b1', '--level', 'smoke', '--allow', 'Read'], first)
	assert.deepEqual(await query('SELECT exploration_id FROM explorations'), [])
	assert.deepEqual(await query('SELECT work_id FROM work'), [])
	const opened = await ok(['explore', 'open', 'cart', '--build', 'b1'])
	await ok(
		['explore', 'log', opened.explorationId],
		JSON.stringify([
			{
				kind: 'defect',
				id: 'D1',
				title: 'The quote is wrong',
				severity: 'high',
				expected: '240 PLN',
				actual: '220 PLN',
			},
		])
	)
	const [claim] = (await ok(['claim', 'list', 'cart'])).claims
	await ok(['claim', 'accept', 'cart', claim.id, '--rationale', 'A real defect.'])
	await refused(['harvest', opened.explorationId], first)
	await refused(['explore', 'findings', opened.explorationId], first)
	assert.deepEqual(await query("SELECT revision FROM plan_revisions WHERE plan_id = 'cart'"), [])
	assert.deepEqual(await query("SELECT origin FROM plan_rules WHERE plan_id = 'cart'"), [])
	assert.equal((await query('SELECT count(*) AS n FROM journal_entries'))[0].n, 1)
	assert.equal((await ok(['qa', 'plan', 'cart', '--build', 'b1'])).recorded, true)
})

test('G2: a verdict counts only for the rule text that the exploration tested — after R1 changes under its ID, the plan is not clean and promote is refused until an exploration tests the new text.', async ({
	t,
}) => {
	const { ok, refused, host, open, explore, revision } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen, listSeen],
	})
	await open('cart')
	await explore('cart', 'b1')
	assert.equal((await ok(['status', 'cart'])).state, 'ready_to_promote')
	const changed = 'The quote is 300 PLN.'
	await ok(
		['plan', 'edit', `cart@${await revision('cart')}`, '--patch'],
		JSON.stringify({
			requirements: { R1: { text: changed } },
			tests: { TR1: { title: changed, assertions: { A1: { check: changed } } } },
		})
	)
	const stale = 'Rule R1 changed after build b1 was explored. No exploration tested its current text.'
	const status = await ok(['status', 'cart'])
	assert.equal(status.state, 'ready_to_test')
	assert.ok(status.clean.reasons.includes(stale), status.clean.reasons.join('\n'))
	await refused(
		['plan', 'promote', `cart@${await revision('cart')}`, '--build', 'b1', '--rationale', 'Old evidence.'],
		/Rule R1 changed after build b1 was explored\. No exploration tested its current text\./
	)
	host.reply({
		rules: [quote, list],
		recorder: [{ ...quoteSeen, text: changed, saw: 'The quote page showed 300 PLN.' }, listSeen],
	})
	await explore('cart', 'b1')
	const clean = await ok(['status', 'cart'])
	assert.deepEqual([clean.state, clean.clean.reasons], ['ready_to_promote', []])
	const promoted = await ok([
		'plan',
		'promote',
		`cart@${await revision('cart')}`,
		'--build',
		'b1',
		'--rationale',
		'The new text is tested.',
	])
	assert.equal(promoted.recorded, true)
})

async function failingRun(
	ok: (args: string[], input?: string) => Promise<ReturnType<typeof JSON.parse>>,
	runId: string,
	reference: string
) {
	await ok(['run', 'begin', runId, reference, '--build', 'b1', '--tests', 'TR1'])
	const failed = await ok(
		['run', 'check', runId, 'TR1', 'A1', '--result', 'failed', '--observed', '220 PLN', '--evidence', '-'],
		'The quote page showed 220 PLN.'
	)
	await ok(
		['run', 'finding', runId],
		JSON.stringify({
			id: 'F1',
			type: 'defect',
			severity: 'high',
			assertionIds: ['TR1.A1'],
			requirementIds: ['R1'],
			title: 'The quote is wrong',
			expected: '240 PLN',
			observed: '220 PLN',
			reproduction: ['Open the quote page.'],
			evidenceIds: failed.evidenceIds,
		})
	)
	await ok(['run', 'close', runId, 'TR1'])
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
}

for (const named of ['an ordinary run', 'a run named as a findings run'])
	test(`G1: a run defect holds the gate — ${named} with a defect on the explored build keeps the plan defects_open, and promote names the defect.`, async ({
		t,
	}) => {
		const { ok, refused, open, explore, revision } = await prepared(t, {
			rules: [quote, list],
			recorder: [quoteSeen, listSeen],
		})
		await open('cart')
		const explorationId = await explore('cart', 'b1')
		const reference = `cart@${await revision('cart')}`
		const runId = named === 'an ordinary run' ? 'run-1' : `findings-${explorationId}`
		await failingRun(ok, runId, reference)
		const status = await ok(['status', 'cart'])
		assert.deepEqual([status.state, status.waitsOn], ['defects_open', 'factory'])
		const reason = `Run ${runId} has an open defect F1: The quote is wrong.`
		assert.ok(
			status.clean.reasons.some((item: string) => item.startsWith(reason)),
			status.clean.reasons.join('\n')
		)
		await refused(
			['plan', 'promote', reference, '--build', 'b1', '--rationale', 'Defect open.'],
			new RegExp(`Run ${runId} has an open defect F1: The quote is wrong\\.`)
		)
	})

test('G1: a findings run that the exploration stored keeps its defect after the claim is closed, so promote is refused while the run defect is open.', async ({
	t,
}) => {
	const defect = {
		kind: 'defect',
		id: 'D1',
		title: 'The list is oldest first',
		severity: 'high',
		expected: 'The newest item is first.',
		actual: 'The oldest item is first.',
	}
	const { ok, refused, open, explore, revision } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen, listSeen, defect],
	})
	await open('cart')
	const explorationId = await explore('cart', 'b1')
	const [claim] = (await ok(['claim', 'list', 'cart'])).claims
	await ok(['claim', 'accept', 'cart', claim.id, '--rationale', 'A real defect.'])
	const runId = (await ok(['explore', 'findings', explorationId])).runId
	assert.equal(runId, `findings-${explorationId}`)
	await ok(['claim', 'reject', 'cart', claim.id, '--rationale', 'Not for this ticket.'])
	assert.equal((await ok(['claim', 'list', 'cart'])).claims.length, 0)
	await refused(
		['plan', 'promote', `cart@${await revision('cart')}`, '--build', 'b1', '--rationale', 'Claim closed.'],
		new RegExp(`Run ${runId} has an open defect F1: The list is oldest first\\.`)
	)
})

test('G4: the plan edit after an exploration removes only the generated gap of a rule — a gap that a person wrote stays open and holds promotion.', async ({
	t,
}) => {
	const { ok, refused, host, open, explore, revision } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen],
	})
	await open('cart')
	await explore('cart', 'b1')
	await ok(
		['plan', 'edit', `cart@${await revision('cart')}`, '--patch'],
		JSON.stringify({
			gaps: {
				UR1: {
					severity: 'non_blocking',
					requirementIds: ['R1'],
					testIds: ['TR1'],
					question: 'Does the quote apply to a foreign currency?',
					consequence: 'The quote in EUR is not checked.',
				},
			},
		})
	)
	host.reply({ rules: [quote, list], recorder: [quoteSeen, listSeen] })
	await explore('cart', 'b1')
	const { plan: edited } = await ok(['plan', 'show', 'cart'])
	assert.deepEqual(
		edited.gaps.filter((gap: { status: string }) => gap.status === 'open').map((gap: { id: string }) => gap.id),
		['UR1']
	)
	await refused(
		['plan', 'promote', `cart@${edited.revision}`, '--build', 'b1', '--rationale', 'Gap open.'],
		/Gap UR1 is open: Does the quote apply to a foreign currency\?/
	)
})

const vat = { kind: 'question', id: 'Q1', question: 'Does the quote include VAT?' }

function answerArgs(planId: string, questionId: string) {
	return [
		'gap',
		'answer',
		planId,
		questionId,
		'--kind',
		'clarify',
		'--value',
		'The quote includes VAT.',
		'--source',
		'decisions#vat',
		'--rationale',
		'Product decision.',
	]
}

test('G3: an answer to a question of an earlier build holds the gate until an exploration on the promotion build tests it.', async ({
	t,
}) => {
	const { ok, refused, host, open, explore, revision } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen, listSeen, vat],
	})
	await open('cart')
	await explore('cart', 'b1')
	host.reply({ rules: [quote, list], recorder: [quoteSeen, listSeen] })
	await explore('cart', 'b2')
	const [question] = (await ok(['status', 'cart'])).questions
	await ok(answerArgs('cart', question.id))
	const status = await ok(['status', 'cart'])
	assert.equal(status.state, 'ready_to_test')
	const untested = status.clean.reasons.find((item: string) => item.startsWith('Answer '))
	assert.match(untested, new RegExp(`^Answer \\S+ to ${question.id} is not tested on build b2\\.$`))
	await refused(
		['plan', 'promote', `cart@${await revision('cart')}`, '--build', 'b2', '--rationale', 'Answered.'],
		/is not tested on build b2\./
	)
	await explore('cart', 'b2')
	const clean = await ok(['status', 'cart'])
	assert.deepEqual([clean.state, clean.clean.reasons], ['ready_to_promote', []])
})

test('A follow-up that gives the verdicts adds the tests of the rules: the answers are tested and the plan is clean with no new exploration.', async ({
	t,
}) => {
	const { ok, host, open, explore } = await prepared(t, { rules: [quote, list], recorder: [vat] })
	await open('cart')
	const explorationId = await explore('cart', 'b1')
	assert.deepEqual((await ok(['plan', 'show', 'cart'])).plan.tests, [])
	const [question] = (await ok(['status', 'cart'])).questions
	await ok(answerArgs('cart', question.id))
	host.reply({ recorder: [quoteSeen, listSeen] })
	await ok(['explore', 'follow', explorationId, '--allow', 'Read'])
	assert.equal((await ok(['explore', 'wait', explorationId, '--timeout', '60'])).state, 'completed')
	const plan = (await ok(['plan', 'show', 'cart'])).plan
	assert.deepEqual(
		plan.tests.map((test: { id: string }) => test.id),
		['TR1', 'TR2']
	)
	const status = await ok(['status', 'cart'])
	assert.deepEqual([status.state, status.clean.reasons], ['ready_to_promote', []])
})

test('G3: a question of an exploration that did not complete holds the gate, gap answer finds it, and its answer must be tested before promotion.', async ({
	t,
}) => {
	const { workspace, ok, refused, open, explore, revision } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen, listSeen],
	})
	await open('cart')
	const opened = store(t, workspace)
	openTest(opened, 'cart', 'x-0', 'b1')
	ended(opened, 'x-0', 'tester-1', [vat])
	done(opened, 'x-0', 'failed')
	await explore('cart', 'b1')
	const status = await ok(['status', 'cart'])
	assert.deepEqual(status.questions, [])
	const pending = status.clean.reasons.find((item: string) => item.startsWith('Question '))
	assert.match(pending, /^Question tester-1\/Q1 is open: Does the quote include VAT\? .*checkmate gap answer cart /)
	await refused(
		['plan', 'promote', `cart@${await revision('cart')}`, '--build', 'b1', '--rationale', 'Too early.'],
		/Question tester-1\/Q1 is open: Does the quote include VAT\?/
	)
	await ok(answerArgs('cart', 'tester-1/Q1'))
	const answered = (await ok(['status', 'cart'])).clean.reasons
	assert.ok(
		answered.some((item: string) => /^Answer \S+ to tester-1\/Q1 is not tested on build b1\.$/.test(item)),
		answered.join('\n')
	)
	await explore('cart', 'b1')
	assert.equal((await ok(['status', 'cart'])).state, 'ready_to_promote')
})

test('A question of the first exploration is never lost by the first revision: it is in the status, in the inbox as oracle.answer work, holds promotion, and is in no plan gap.', async ({
	t,
}) => {
	const { ok, refused, query, open, explore, revision } = await prepared(t, {
		rules: [quote, list],
		recorder: [quoteSeen, listSeen, vat],
	})
	await open('cart')
	await explore('cart', 'b1')
	const status = await ok(['status', 'cart'])
	const [question] = status.questions
	assert.equal(question.question, vat.question)
	const work = await query("SELECT body FROM work WHERE type = 'oracle.answer'")
	assert.ok(
		work.some((row) => JSON.parse(String(row.body)).input.gapId === question.id),
		JSON.stringify(work)
	)
	await refused(
		['plan', 'promote', `cart@${await revision('cart')}`, '--build', 'b1', '--rationale', 'Too early.'],
		new RegExp(`Question ${question.id} is open: Does the quote include VAT\\?`)
	)
	const { plan: saved } = await ok(['plan', 'show', 'cart'])
	assert.equal(
		saved.gaps.some((gap: { question: string }) => gap.question === vat.question),
		false
	)
})

test('M2: plan mode is refused while QA work of the plan is open, writes nothing, and is accepted after the work ends.', async ({
	t,
}) => {
	const { ok, refused, query, humanQa, open } = await prepared(t)
	await humanQa()
	await open('cart', '--mode', 'plan')
	const { workId } = await ok(['qa', 'plan', 'cart', '--build', 'b1'])
	await ok(['work', 'claim', workId, '--consumer', 'ada', '--kind', 'human'])
	const body = await refused(
		['plan', 'mode', 'cart', 'exploratory', '--rationale', 'No plan.'],
		new RegExp(`Plan cart has open QA work ${workId} \\(qa\\.plan\\)\\. The mode cannot change while it is open\\.`)
	)
	assert.equal(body.hint, `Wait for it, or stop it: checkmate work cancel ${workId} --reason "<why>"`)
	assert.deepEqual(await query('SELECT mode FROM plan_modes'), [])
	await ok(['work', 'cancel', workId, '--reason', 'The ticket changed.'])
	assert.equal((await ok(['plan', 'mode', 'cart', 'exploratory', '--rationale', 'No plan.'])).recorded, true)
})

test('M5: explore open waits for the first build — no exploration row is written, qa plan is still refused, and the plan still needs its build.', async ({
	t,
}) => {
	const { ok, refused, query, humanQa, open } = await prepared(t)
	await humanQa()
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const waits = /Plan cart waits for build b7\. No active instance of shop serves it\./
	await refused(['explore', 'open', 'cart', '--build', 'b7'], waits)
	assert.deepEqual(await query('SELECT exploration_id FROM explorations'), [])
	await refused(['qa', 'plan', 'cart'], waits)
	assert.equal((await ok(['status', 'cart'])).state, 'needs_build')
})
