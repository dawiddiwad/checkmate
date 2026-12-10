import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type SeededContext } from './seeded-workspace.ts'
import {
	actor,
	begin,
	check,
	directory,
	evidenceFile,
	plan as supportPlan,
	ready as approvedPlan,
	target as supportTarget,
} from '../support.ts'
import { binary, fixtureCommand, fixtureResult, queryRows } from './packed-cli.ts'
import { fakeClaude } from '../claude.ts'
import { closeStore, execute, openStore } from '../../plugin/src/store.ts'
import { changesAfter } from '../../plugin/src/views.ts'
import { defaultServices } from '../../plugin/src/settings.ts'
import { requestFactoryCleanups } from '../../plugin/src/leases.ts'
import { cancelWork } from '../../plugin/src/work.ts'
import { checkAssertion, closeTest, finishRun, recordFinding } from '../../plugin/src/runs.ts'
import { runInstance } from '../../plugin/src/targets.ts'

type Row = Record<string, string | number | null>

const finished = JSON.stringify({ reason: 'Nothing more to record.', rulesReason: 'The ticket has no rules.' })
const defect = (id: string, title: string) => ({
	kind: 'defect',
	id,
	title,
	severity: 'high',
	expected: 'The quote is 240 PLN.',
	actual: 'The quote is 250 PLN.',
	steps: ['Open the quote page.', 'Read the total.'],
})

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

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

// A workspace with the target shop on a local fixture. QA goes to the external consumer ci and Factory to the
// external consumer dev, so each test drives the claims itself. No agent runs.
async function factory(t: SeededContext, data: string[], { packed = false } = {}) {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240 PLN.\n')
	const host = fakeClaude(t, {})
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'claude' }
	const run = async (args: string[], input = '', extra: NodeJS.ProcessEnv = {}) =>
		packed || Object.keys(extra).length
			? command(workspace, { ...env, ...extra }, args, input)
			: fixtureResult(workspace, env, args, input)
	const ok = async (args: string[], input = '') => {
		const result = await run(args, input)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const refused = async (args: string[], reason: RegExp, input = '', extra: NodeJS.ProcessEnv = {}) => {
		const result = await run(args, input, extra)
		assert.equal(result.code, 1, result.output)
		assert.match(result.body.reasons.join(' '), reason)
		return result.body
	}
	const query = (sql: string) => queryRows(workspace, sql) as Row[]
	const app = await t.seed(workspace, ['factory', ...data], async (seed, url) => {
		const setup = await command(seed, env, ['setup', '--url', url, '--target', 'shop', ...data])
		assert.equal(setup.code, 0, setup.output)
	})
	const seed = (args: string[], input = '') => fixtureCommand(workspace, env, args, input)
	seed(
		['services', 'save'],
		JSON.stringify({
			...defaultServices,
			qa: { consumer: 'external', name: 'ci' },
			factory: { consumer: 'external', name: 'dev' },
		})
	)
	const entry = seed(['target', 'show', 'shop']).profile.entryPoints[0].name as string
	const open = (planId: string, ...more: string[]) =>
		seed([
			'plan',
			'open',
			planId,
			'--target',
			'shop',
			'--objective',
			'Test the quote.',
			'--source',
			'ticket.md',
			...more,
		])
	const explore = async (planId: string, build = 'b1', ...more: string[]) =>
		(await ok(['explore', 'start', planId, '--build', build, '--level', 'smoke', '--allow', 'Read', ...more])) as {
			workId: string
			explorationId: string
		}
	const claim = (workId: string, consumer = 'ci', seconds = 600) =>
		seed(['work', 'claim', workId, '--consumer', consumer, '--kind', 'external', '--seconds', String(seconds)])
			.token as string
	const finish = (token: string, reply: unknown) =>
		run(['work', 'finish', '--token', token, '--reply'], JSON.stringify(reply))
	const lease = (token: string) => run(['lease', 'request', '--token', token])
	const state = async (workId: string) => (await ok(['work', 'show', workId])).state as string
	const works = (type: string) =>
		query(`SELECT work_id, subject, cause FROM work WHERE type = '${type}' ORDER BY rowid`)
	const opened = () => {
		const store = openStore(workspace)
		t.after(() => {
			if (store.db.isOpen) closeStore(store)
		})
		return store
	}
	return {
		workspace,
		app,
		env,
		run,
		ok,
		refused,
		query,
		entry,
		open,
		explore,
		claim,
		finish,
		lease,
		state,
		works,
		opened,
	}
}

type Factory = Awaited<ReturnType<typeof factory>>

// A finished run of the plan checkout with a failed check and its defect.
function defectiveRun(store: ReturnType<typeof openStore>, runId: string, instance = 'local') {
	begin(store, runId, ['T1'], 'build-1', { instance })
	const failed = check(store, runId, 'T1.A1', 'failed', { observed: '380 PLN' })
	checkAssertion(store, actor, {
		runId,
		testId: 'T1',
		assertionId: 'A2',
		observed: '1',
		evidence: [{ file: evidenceFile(store, runId, 'items.txt', '1 item') }],
	})
	recordFinding(store, actor, {
		runId,
		finding: {
			id: 'F1',
			type: 'defect',
			severity: 'high',
			assertionIds: ['T1.A1'],
			requirementIds: ['R1'],
			title: 'The total is wrong',
			expected: '400 PLN',
			observed: '380 PLN',
			reproduction: ['Complete checkout.'],
			evidenceIds: failed.data.evidenceIds as string[],
		},
	})
	closeTest(store, actor, { runId, testId: 'T1' })
	finishRun(store, actor, { runId, completion: 'completed', cleanup: 'completed', cleanupReason: 'Closed.' })
}

// A plan with an exploration on build b1 and three observed claims. The QA work is finished.
async function claimed({ ok, open, explore, claim, finish }: Factory, planId: string) {
	await open(planId)
	const started = await explore(planId)
	const token = await claim(started.workId)
	await ok(
		['explore', 'log', started.explorationId],
		JSON.stringify([
			defect('D1', 'The quote is 250 PLN'),
			defect('D2', 'The discount is lost'),
			defect('D3', 'The total rounds up'),
		])
	)
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	const claims = (await ok(['claim', 'list', planId])).claims as Array<{ id: string; title: string; state: string }>
	const id = (title: string) => claims.find((item) => item.title === title)!.id
	return { first: id('The quote is 250 PLN'), second: id('The discount is lost'), third: id('The total rounds up') }
}

test('F1: factory build records one request and rejects a tested build, a served build, or a build the plan does not await.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, refused, query, open, explore, entry, app } = ready
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const first = await ok(['factory', 'build', 'cart', '--source', 'main@abc123'])
	assert.deepEqual(
		[first.type, first.recorded, first.route, first.next],
		['factory.build', true, 'external', [`checkmate work show ${first.workId}`]]
	)
	const again = await ok(['factory', 'build', 'cart'])
	assert.deepEqual([again.workId, again.recorded], [first.workId, false])
	const [work] = await query(`SELECT body FROM work WHERE work_id = '${first.workId}'`)
	assert.deepEqual(JSON.parse(String(work.body)).input, {
		planId: 'cart',
		targetId: 'shop',
		build: 'b7',
		source: 'main@abc123',
	})
	const waiting = await ok(['status', 'cart'])
	assert.deepEqual([waiting.state, waiting.waitsOn], ['needs_build', 'factory'])
	assert.equal(
		waiting.why[0],
		`Plan cart waits for build b7. No active instance of shop serves it. Factory work ${first.workId} (factory.build) is requested.`
	)
	assert.equal(waiting.next[0], `checkmate work show ${first.workId}`)
	assert.match(waiting.next[1], /^Or register the build by hand: checkmate target instance add shop /)

	await open('basket', '--mode', 'plan', '--build', 'b7')
	await refused(['factory', 'build', 'basket', '--build', 'b9'], /Plan basket waits for build b7, not b9\./)
	assert.deepEqual(await query("SELECT work_id FROM work WHERE subject = 'basket'"), [])

	await open('p1')
	await explore('p1')
	await refused(['factory', 'build', 'p1', '--build', 'b1'], /Plan p1 has tested build b1\./)
	await ok(['target', 'instance', 'add', 'shop', 'eight', '--entry', `${entry}=${app.baseUrl}`, '--build', 'b8'])
	await refused(
		['factory', 'build', 'p1', '--build', 'b8'],
		/Instance shop\/eight serves build b8\. Nothing to build\./
	)
	assert.deepEqual(await query("SELECT work_id FROM work WHERE type = 'factory.build' AND subject = 'p1'"), [])
})

test('F1 F7: claim handoff requests a fix of chosen claims and factory fix of each open defect — unknown and rejected claims are refused, one open fix for each claim, the same set again is not recorded, and the claim view gives the fix.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, refused, query } = ready
	const { first, second, third } = await claimed(ready, 'p1')
	const open = await ok(['status', 'p1'])
	assert.deepEqual([open.state, open.waitsOn], ['defects_open', 'factory'])
	assert.ok(
		open.next.some((line: string) => line.endsWith('checkmate factory fix p1')),
		open.next.join('\n')
	)
	assert.ok(
		open.next.includes('Or request a fix of chosen claims: checkmate claim handoff p1 <claimId...>'),
		open.next.join('\n')
	)

	await refused(['claim', 'handoff', 'p1', 'ghost'], /Unknown claim ghost of plan p1\./)
	await ok(['claim', 'reject', 'p1', third, '--rationale', 'The rounding is right.'])
	await refused(
		['claim', 'handoff', 'p1', third],
		new RegExp(`Claim ${third} is rejected\\. Factory fixes an observed, confirmed, or accepted claim\\.`)
	)
	const handed = await ok(['claim', 'handoff', 'p1', first])
	assert.deepEqual([handed.type, handed.recorded], ['factory.fix', true])
	const repeated = await ok(['claim', 'handoff', 'p1', first])
	assert.deepEqual([repeated.workId, repeated.recorded], [handed.workId, false])
	await refused(
		['claim', 'handoff', 'p1', first, second],
		new RegExp(`Claim ${first} is in open Factory work ${handed.workId}\\.`)
	)
	const all = await ok(['factory', 'fix', 'p1'])
	assert.equal(all.recorded, true)
	const [body] = await query(`SELECT body FROM work WHERE work_id = '${all.workId}'`)
	assert.deepEqual(JSON.parse(String(body.body)).input, {
		planId: 'p1',
		targetId: 'shop',
		claimIds: [second],
		runIds: [],
	})
	await refused(['factory', 'fix', 'p1'], /Plan p1 has no open defect outside Factory work\./)
	assert.deepEqual(
		(
			await query(
				"SELECT command FROM operations WHERE command IN ('claim handoff', 'factory fix') AND status = 'completed' ORDER BY rowid"
			)
		).map((row) => row.command),
		['claim handoff', 'claim handoff', 'factory fix']
	)

	const fixOf = async (id: string) =>
		((await ok(['claim', 'list', 'p1'])).claims as Array<{ id: string; fix: unknown }>).find(
			(item) => item.id === id
		)!.fix
	const pending = { workId: handed.workId, build: null, instanceId: null, testable: false }
	assert.deepEqual(await fixOf(first), { ...pending, state: 'requested' })
	const token = await ready.claim(handed.workId, 'dev')
	assert.deepEqual(await fixOf(first), { ...pending, state: 'claimed' })
	const done = await ready.finish(token, {
		build: 'b2',
		instanceId: 'two',
		instance: { entries: { [ready.entry]: ready.app.baseUrl } },
	})
	assert.equal(done.code, 0, done.output)
	assert.deepEqual(await fixOf(first), {
		workId: handed.workId,
		state: 'result',
		build: 'b2',
		instanceId: 'two',
		testable: true,
	})

	// A retest that found the claim fixed closes it. Factory fixes an open claim only.
	const retest = await ready.explore('p1', 'b2', '--instance', 'two')
	const retestToken = await ready.claim(retest.workId)
	await ok(
		['explore', 'log', retest.explorationId],
		JSON.stringify([{ kind: 'verdict', defect: first, result: 'fixed', saw: 'The quote is 240 PLN.' }])
	)
	assert.equal((await ready.finish(retestToken, JSON.parse(finished))).code, 0)
	const closed = ((await ok(['claim', 'list', 'p1', '--all'])).claims as Array<{ id: string; open: boolean }>).find(
		(item) => item.id === first
	)!
	assert.equal(closed.open, false)
	await refused(
		['claim', 'handoff', 'p1', first],
		new RegExp(`Claim ${first} is closed\\. Factory fixes an open claim\\.`)
	)
	assert.equal((await query("SELECT work_id FROM work WHERE type = 'factory.fix'")).length, 2)
})

test('F2: the build of a delivery is new and its instance is new or a redeploy — a build that an instance serves or served before, an instance with other values, a retired instance, and an unknown instance with no entries are rejected with nothing written and a live claim; the good finish records its own instance.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, open, finish, state, entry, app } = ready
	const entries = { [entry]: app.baseUrl }
	const rows = (instanceId: string) =>
		query(
			`SELECT i.instance_id, o.command, o.work_id FROM instances i JOIN operations o ON o.id = i.operation_id WHERE i.instance_id = '${instanceId}'`
		)
	const rejected = async (token: string, workId: string, reply: unknown, reasons: string[]) => {
		const answer = await finish(token, reply)
		assert.equal(answer.code, 1, answer.output)
		for (const reason of reasons)
			assert.ok(
				answer.body.reasons.some((text: string) => text.includes(reason)),
				`${reason} in ${answer.output}`
			)
		assert.equal(await state(workId), 'claimed')
	}

	const { first, second } = await claimed(ready, 'p1')
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const build = await ok(['factory', 'build', 'cart'])
	const buildToken = await ready.claim(build.workId, 'dev')
	// A person registers the build after the request.
	await ok(['target', 'instance', 'add', 'shop', 'seven', '--entry', `${entry}=${app.baseUrl}`, '--build', 'b7'])
	const served = `Instance shop/seven serves build b7 already. Deliver a build that is new.`
	const stop = `${served} If the build is there, stop the work: checkmate work cancel ${build.workId} --reason "<why>".`
	await rejected(buildToken, build.workId, { build: 'b7', instanceId: 'seven', instance: { entries } }, [stop])
	await rejected(buildToken, build.workId, { build: 'b7', instanceId: 'eight', instance: { entries } }, [stop])
	assert.deepEqual(await rows('seven'), [{ instance_id: 'seven', command: 'target instance add', work_id: null }])
	assert.deepEqual(await rows('eight'), [])

	const one = await ok(['claim', 'handoff', 'p1', first])
	const oneToken = await ready.claim(one.workId, 'dev')
	const fix = await ok(['claim', 'handoff', 'p1', second])
	const fixToken = await ready.claim(fix.workId, 'dev')
	await ok(['target', 'instance', 'add', 'shop', 'two', '--entry', `${entry}=${app.baseUrl}`, '--build', 'b2'])
	await rejected(oneToken, one.workId, { build: 'b2', instanceId: 'two' }, [
		'Instance shop/two serves build b2 already. Deliver a build that is new.',
	])
	assert.equal((await finish(oneToken, { build: 'b5', instanceId: 'two' })).code, 0)

	await rejected(fixToken, fix.workId, { build: 'b2', instanceId: 'three', instance: { entries } }, [
		'Instance shop/two served build b2 before. Deliver a build that is new.',
	])
	await rejected(
		fixToken,
		fix.workId,
		{ build: 'b4', instanceId: 'two', instance: { entries: { [entry]: 'http://127.0.0.1:9/other' } } },
		[
			'Instance shop/two exists with other values. An instance does not change. Leave instance out to redeploy, or use a new instance ID.',
		]
	)
	await ok(['target', 'instance', 'retire', 'shop', 'seven'])
	await rejected(fixToken, fix.workId, { build: 'b4', instanceId: 'seven' }, [
		'Instance shop/seven is retired. Deliver to an active instance or use a new instance ID.',
	])
	await rejected(fixToken, fix.workId, { build: 'b4', instanceId: 'nine' }, [
		'Instance shop/nine does not exist. Give its entries in instance.',
	])
	await rejected(
		fixToken,
		fix.workId,
		{ build: 'b3', instanceId: 'three', instance: { entries }, replaces: 'local' },
		['replaces']
	)
	assert.deepEqual(await rows('three'), [])
	assert.deepEqual(await rows('nine'), [])
	assert.deepEqual(await query('SELECT instance_id, build FROM instance_builds'), [
		{ instance_id: 'two', build: 'b5' },
	])
	assert.deepEqual(await query("SELECT instance_id FROM instance_retirements WHERE target_id = 'shop'"), [
		{ instance_id: 'seven' },
	])
	const done = await finish(fixToken, { build: 'b3', instanceId: 'three', instance: { entries } })
	assert.equal(done.code, 0, done.output)
	assert.equal(done.body.completed.redeployed, false)
	assert.deepEqual(await rows('three'), [{ instance_id: 'three', command: 'work finish', work_id: fix.workId }])
})

test('F2: a redeploy is refused while a test uses the instance — a live lease names the holding work and a started run is named, nothing is written and the claim stays live, and after the lease has ended the same finish passes.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, open, explore, claim, finish, lease, state, entry, app } = ready
	await claimed(ready, 'p1')
	await open('p2')
	await ok(['target', 'instance', 'add', 'shop', 'stage', '--entry', `${entry}=${app.baseUrl}`, '--build', 'b2'])
	const qa = await explore('p2', 'b2', '--instance', 'stage')
	const qaToken = await claim(qa.workId)
	assert.equal((await lease(qaToken)).body.lease, 'granted')
	const { workId } = await ok(['factory', 'fix', 'p1'])
	const token = await claim(workId, 'dev')
	const redeploy = { build: 'b3', instanceId: 'stage' }
	const refused = await finish(token, redeploy)
	assert.equal(refused.code, 1, refused.output)
	assert.ok(
		refused.body.reasons.includes(
			`Instance shop/stage is in use, so its build cannot change now: Work ${qa.workId} holds a slot of shop/stage. Wait for the work, or stop it: checkmate work cancel ${qa.workId} --reason "<why>". Finish again when it is free, or deliver to a new instance ID.`
		),
		refused.output
	)
	assert.deepEqual(await query('SELECT instance_id FROM instance_builds'), [])
	assert.equal(await state(workId), 'claimed')

	assert.equal((await finish(qaToken, JSON.parse(finished))).code, 0)
	assert.deepEqual((await ok(['lease', 'list'])).held, [])
	const done = await finish(token, redeploy)
	assert.equal(done.code, 0, done.output)
	assert.equal(done.body.completed.redeployed, true)

	// A started run with no result uses its instance too.
	const store = ready.opened()
	approvedPlan(store)
	defectiveRun(store, 'run-1')
	begin(store, 'run-2', ['T1'], 'build-1', { instance: 'local' })
	closeStore(store)
	const fix = await ok(['factory', 'fix', 'checkout'])
	const fixToken = await claim(fix.workId, 'dev')
	const started = await finish(fixToken, { build: 'build-2', instanceId: 'local' })
	assert.equal(started.code, 1, started.output)
	assert.deepEqual(started.body.reasons, [
		'Instance checkout-local/local is in use, so its build cannot change now: run run-2 is started. Finish again when it is free, or deliver to a new instance ID.',
	])
	assert.equal(await state(fix.workId), 'claimed')
	assert.deepEqual(await query('SELECT instance_id, build FROM instance_builds'), [
		{ instance_id: 'stage', build: 'b3' },
	])
})

test('Factory cannot redeploy an instance with a queued plan, and a follow-up cannot lease its instance after a redeploy.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, open, explore, claim, finish, lease, state, entry, app } = ready
	await ok(['target', 'instance', 'add', 'shop', 'stage', '--entry', `${entry}=${app.baseUrl}`, '--build', 'b1'])
	await open('explored')
	const initial = await explore('explored', 'b1', '--instance', 'stage')
	const tester = await claim(initial.workId)
	assert.equal((await lease(tester)).body.lease, 'granted')
	await ok(
		['explore', 'log', initial.explorationId],
		JSON.stringify([{ kind: 'question', id: 'Q1', question: 'Does the discount stack?' }])
	)
	assert.equal((await finish(tester, JSON.parse(finished))).code, 0)
	await ok([
		'gap',
		'answer',
		'explored',
		'oracle/Q1',
		'--kind',
		'clarify',
		'--value',
		'Yes.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.',
	])
	await open('queued', '--mode', 'plan', '--build', 'b1')
	const plan = await ok(['qa', 'plan', 'queued', '--build', 'b1', '--instance', 'stage'])
	await open('next', '--mode', 'plan', '--build', 'b2')
	const build = await ok(['factory', 'build', 'next'])
	const factoryToken = await claim(build.workId, 'dev')
	const delivery = { build: 'b2', instanceId: 'stage' }
	const refused = await finish(factoryToken, delivery)
	assert.equal(refused.code, 1, refused.output)
	assert.ok(refused.body.reasons.join(' ').includes(`work ${plan.workId} (qa.plan) is open`), refused.output)
	await ok(['work', 'cancel', plan.workId, '--reason', 'The build will change.'])
	assert.equal((await finish(factoryToken, delivery)).code, 0)
	const follow = await ok(['explore', 'follow', initial.explorationId])
	const stale = await lease(await claim(follow.workId))
	assert.equal(stale.code, 1, stale.output)
	assert.match(stale.output, /Instance shop\/stage serves build b2\. This work needs build b1\./)
	assert.equal(await state(follow.workId), 'failed')
})

test('F2: a redeploy is refused while the Factory cleanup of a grant on the instance is not done — the reason names the cleanup work, nothing is written, and after the cleanup the same finish passes.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'factory'])
	const { ok, query, open, explore, claim, finish, lease, state, works } = ready
	await open('p1')
	await open('cart', '--mode', 'plan', '--build', 'b7')
	const qa = await explore('p1')
	const qaToken = await claim(qa.workId)
	assert.equal((await lease(qaToken)).body.lease, 'preparing')
	const [prepare] = await works('factory.prepare')
	assert.equal(
		(await finish(await claim(String(prepare.work_id), 'dev'), { status: 'completed', facts: '' })).code,
		0
	)
	assert.equal((await lease(qaToken)).body.lease, 'granted')
	assert.equal((await finish(qaToken, JSON.parse(finished))).code, 0)

	const { workId } = await ok(['factory', 'build', 'cart'])
	const token = await claim(workId, 'dev')
	const redeploy = { build: 'b7', instanceId: 'local' }
	const inUse = (hold: string) =>
		`Instance shop/local is in use, so its build cannot change now: ${hold}. Finish again when it is free, or deliver to a new instance ID.`
	// The finish of the QA work requested the Factory cleanup of its grant.
	const [cleanup] = await works('factory.cleanup')
	const requested = await finish(token, redeploy)
	assert.equal(requested.code, 1, requested.output)
	assert.deepEqual(requested.body.reasons, [
		inUse(
			`Work ${qa.workId} gave back a slot of shop/local, and Factory has not cleaned the data of ${qa.explorationId}: work ${cleanup.work_id} (factory.cleanup) is requested. Factory finishes it. A person can take it in the review UI, or drop the cleanup: checkmate work cancel ${cleanup.work_id} --reason "<why>"`
		),
	])
	assert.deepEqual(await query('SELECT instance_id FROM instance_builds'), [])
	assert.equal(await state(workId), 'claimed')

	assert.equal((await finish(await claim(String(cleanup.work_id), 'dev'), { status: 'completed' })).code, 0)
	const done = await finish(token, redeploy)
	assert.equal(done.code, 0, done.output)
	assert.equal(done.body.completed.redeployed, true)
	assert.equal((await ok(['target', 'show', 'shop', '--instance', 'local'])).instance.build, 'b7')
})

test('F2: a factory.fix reply with a build that the plan has tested is rejected; a delivered fix puts the plan in needs_retest on QA with the build and the instance.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'], {
		packed: true,
	})
	const { ok, finish, entry, app } = ready
	await claimed(ready, 'p1')
	const { workId } = await ok(['factory', 'fix', 'p1'])
	const token = await ready.claim(workId, 'dev')
	const tested = await finish(token, {
		build: 'b1',
		instanceId: 'one',
		instance: { entries: { [entry]: app.baseUrl } },
	})
	assert.equal(tested.code, 1, tested.output)
	assert.match(
		tested.body.reasons.join(' '),
		/Plan p1 has tested build b1\. Deliver a build that the plan has not tested\./
	)
	const done = await finish(token, {
		build: 'b2',
		instanceId: 'two',
		instance: { entries: { [entry]: app.baseUrl } },
	})
	assert.equal(done.code, 0, done.output)
	const status = await ok(['status', 'p1'])
	assert.deepEqual([status.state, status.waitsOn], ['needs_retest', 'qa'])
	assert.deepEqual(status.why, [
		`Factory delivered build b2 on instance two for ${done.body.completed.claimIds.join(', ')} (work ${workId}).`,
	])
	assert.deepEqual(status.next, ['checkmate test p1 --build b2 --instance two --allow Read --allow Bash'])
})

test('F3: Factory has no built-in agent — services save refuses a built-in factory route and a built-in factory.fix route, and a request refuses a stored built-in route in its write.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { refused, query, open, opened } = ready
	for (const [services, where] of [
		[{ ...defaultServices, factory: { consumer: 'builtin' } }, 'factory'],
		[{ ...defaultServices, types: { 'factory.fix': { consumer: 'builtin' } } }, 'factory.fix'],
	] as const)
		await refused(
			['services', 'save'],
			new RegExp(
				`Factory has no built-in agent in this version\\. Route ${where.replace('.', '\\.')} to an external consumer or to a person\\.`
			),
			JSON.stringify(services)
		)
	await open('cart', '--mode', 'plan', '--build', 'b7')
	// A setting that was stored before the rule: the write of the request refuses it.
	const store = opened()
	execute(
		store,
		"INSERT INTO workspace_settings (name, value, operation_id) SELECT 'services', ?, id FROM operations ORDER BY rowid DESC LIMIT 1",
		JSON.stringify({ ...defaultServices, factory: { consumer: 'builtin' } })
	)
	closeStore(store)
	await refused(
		['factory', 'build', 'cart'],
		/Factory has no built-in agent in this version\. Route factory to an external consumer or to a person\./
	)
	assert.deepEqual(await query("SELECT work_id FROM work WHERE type LIKE 'factory.%'"), [])
})

test('F4: the prepare of a Factory grant belongs to its grant — the grant requests one factory.prepare, the lease waits on it, its facts grant the lease, a bad reply is rejected, a failed prepare refuses the lease and releases the grant, and a cancelled QA work cancels its prepare in the same operation.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'factory'])
	const { ok, query, open, explore, claim, finish, lease, state, works, run } = ready
	await open('p1')
	const qa = await explore('p1')
	const token = await claim(qa.workId)
	const asked = await lease(token)
	assert.equal(asked.code, 0, asked.output)
	assert.equal(asked.body.lease, 'preparing', asked.output)
	const [prepare] = await works('factory.prepare')
	assert.deepEqual([prepare.subject, prepare.cause], [qa.explorationId, qa.workId])
	assert.deepEqual(asked.body.waitsFor, [
		`Factory prepares the data: work ${prepare.work_id} (factory.prepare) is requested.`,
	])
	assert.equal(asked.body.recoverable, false)
	assert.equal(asked.body.prepare, undefined)
	const [slot] = await query(
		`SELECT l.lease_id, e.detail FROM leases l JOIN lease_events e ON e.lease_id = l.lease_id AND e.step = 'granted' WHERE l.work_id = '${qa.workId}' AND l.kind = 'slot'`
	)
	assert.equal(JSON.parse(String(slot.detail)).reset, 'factory')
	const [body] = await query(`SELECT body, dedupe_key FROM work WHERE work_id = '${prepare.work_id}'`)
	assert.equal(body.dedupe_key, `factory.prepare:${slot.lease_id}`)
	assert.deepEqual(JSON.parse(String(body.body)).input, {
		targetId: 'shop',
		instanceId: 'local',
		marker: asked.body.marker,
		leaseId: slot.lease_id,
		resources: [],
	})
	assert.equal((await lease(token)).body.lease, 'preparing')
	assert.equal((await works('factory.prepare')).length, 1)

	const dev = await claim(String(prepare.work_id), 'dev')
	const bad = await finish(dev, { status: 'completed' })
	assert.equal(bad.code, 1, bad.output)
	assert.match(bad.body.reasons.join(' '), /A completed prepare needs facts/)
	assert.equal(await state(String(prepare.work_id)), 'claimed')
	assert.equal((await finish(dev, { status: 'completed', facts: 'user=alice' })).code, 0)
	const granted = await lease(token)
	assert.equal(granted.body.lease, 'granted', granted.output)
	assert.equal(granted.body.facts, 'user=alice')
	const [prepared] = await query(
		`SELECT e.detail FROM lease_events e WHERE e.lease_id = '${slot.lease_id}' AND e.step = 'prepared'`
	)
	assert.deepEqual(JSON.parse(String(prepared.detail)), { facts: 'user=alice', work: prepare.work_id })

	// Each failed end of the prepare refuses the lease and gives the grant back. The data of the grant still needs
	// its cleanup, so the next grant of the claim waits for it. A release requests no cleanup: work recover does.
	const cleanUp = async () => {
		await ok(['work', 'recover'])
		const cleanup = (await works('factory.cleanup')).at(-1)!
		assert.equal((await finish(await claim(String(cleanup.work_id), 'dev'), { status: 'completed' })).code, 0)
	}
	await ok(['lease', 'release', '--token', token])
	await cleanUp()
	assert.equal((await lease(token)).body.lease, 'preparing')
	const current = (await works('factory.prepare')).at(-1)!
	const prepareFailed = await finish(claim(String(current.work_id), 'dev'), {
		status: 'failed',
		reason: 'The seed failed.',
	})
	assert.equal(prepareFailed.code, 0, prepareFailed.output)
	const refused = await lease(token)
	assert.equal(refused.code, 1, refused.output)
	assert.equal(refused.body.lease, 'refused')
	assert.match(refused.body.reasons.join(' '), /Factory could not prepare the data \(work \S+\): The seed failed\./)
	const [released] = query(
		`SELECT e.detail FROM leases l JOIN lease_events e ON e.lease_id = l.lease_id WHERE l.work_id = '${qa.workId}' AND l.kind = 'slot' AND e.step = 'released' ORDER BY e.rowid DESC LIMIT 1`
	)
	assert.equal(JSON.parse(String(released.detail)).cause, 'prepare_failed')
	assert.equal((await lease(token)).body.lease, 'waiting')
	await cleanUp()

	assert.equal((await lease(token)).body.lease, 'preparing')
	const pending = (await works('factory.prepare')).at(-1)!
	const cancelled = await run(['work', 'cancel', qa.workId, '--reason', 'Stop the test.'])
	assert.equal(cancelled.code, 0, cancelled.output)
	assert.equal(await state(String(pending.work_id)), 'cancelled')
	const events = await query(
		`SELECT work_id, operation_id, detail FROM work_events WHERE step = 'cancelled' AND work_id IN ('${qa.workId}', '${pending.work_id}') ORDER BY rowid`
	)
	assert.equal(events.length, 2)
	assert.equal(events[0].operation_id, events[1].operation_id)
	const prepareEvent = events.find((event) => event.work_id === pending.work_id)!
	assert.equal(JSON.parse(String(prepareEvent.detail)).reason, `The lease of work ${qa.workId} ended.`)
})

test('F5 F6: the debt of a Factory grant is its cleanup — no cleanup while a process record of the claim exists, lease list and work show say what holds the slot, work recover requests one cleanup, a later work waits for it, and its own prepare is visible after the cleanup.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'factory'])
	const { ok, open, explore, claim, finish, lease, works, workspace, opened } = ready
	const prepared = async (token: string) => {
		assert.equal((await lease(token)).body.lease, 'preparing')
		const prepare = (await works('factory.prepare')).at(-1)!
		assert.equal(
			(await finish(await claim(String(prepare.work_id), 'dev'), { status: 'completed', facts: '' })).code,
			0
		)
		const granted = await lease(token)
		assert.equal(granted.body.lease, 'granted', granted.output)
		return prepare
	}
	const held = async () =>
		(await ok(['lease', 'list'])).held as Array<{ workId: string; kind: string; holds: string; text: string }>
	const leaseHold = async (workId: string) =>
		((await ok(['work', 'show', workId])).leases as Array<{ kind: string; hold: string | null }>).find(
			(item) => item.kind === 'slot'
		)!.hold
	await open('p1')
	await open('p2')
	const first = await explore('p1')
	const token = claim(first.workId)
	await prepared(token)
	const owned = join(workspace, '.checkmate', 'runtime', 'owned')
	mkdirSync(owned, { recursive: true })
	const record = join(owned, `${first.workId}.1`)
	writeFileSync(record, JSON.stringify({ owner: randomBytes(8).toString('hex'), seen: [] }))
	const store = opened()
	cancelWork(store, 'oracle', { workId: first.workId, reason: 'The test ended.' })
	assert.deepEqual(requestFactoryCleanups(store), [])
	closeStore(store)
	assert.deepEqual(
		(await held()).map((item) => item.holds),
		['processes']
	)
	assert.deepEqual(await works('factory.cleanup'), [])

	rmSync(record)
	const notRequested = `Work ${first.workId} gave back a slot of shop/local, and the Factory cleanup of ${first.explorationId} is not requested yet. Run checkmate work recover.`
	assert.deepEqual(
		(await held()).map((item) => [item.holds, item.text]),
		[['factory', notRequested]]
	)
	assert.equal(await leaseHold(first.workId), notRequested)
	await ok(['work', 'recover'])
	await ok(['work', 'recover'])
	const [cleanup] = await works('factory.cleanup')
	assert.equal((await works('factory.cleanup')).length, 1)
	assert.deepEqual([cleanup.subject, cleanup.cause], [first.explorationId, first.workId])
	const openText = (workId: unknown, state: string) =>
		`Work ${first.workId} gave back a slot of shop/local, and Factory has not cleaned the data of ${first.explorationId}: work ${workId} (factory.cleanup) is ${state}. Factory finishes it. A person can take it in the review UI, or drop the cleanup: checkmate work cancel ${workId} --reason "<why>".`
	assert.deepEqual(
		(await held()).map((item) => item.text),
		[openText(cleanup.work_id, 'requested')]
	)
	assert.equal(await leaseHold(first.workId), openText(cleanup.work_id, 'requested'))

	const second = await explore('p2')
	const next = await claim(second.workId)
	const waiting = await lease(next)
	assert.equal(waiting.body.lease, 'waiting', waiting.output)
	assert.deepEqual(waiting.body.waitsFor, [openText(cleanup.work_id, 'requested')])
	assert.equal(waiting.body.recoverable, false)

	assert.equal((await finish(claim(String(cleanup.work_id), 'dev'), { status: 'completed' })).code, 0)
	assert.deepEqual(await held(), [])
	assert.equal((await lease(next)).body.lease, 'preparing')
	const pending = (await works('factory.prepare')).at(-1)!

	const holding = `Work ${second.workId} holds a slot of shop/local. It waits for Factory to prepare the data: work ${pending.work_id} (factory.prepare)`
	const slotHold = async () =>
		((await ok(['work', 'show', second.workId])).leases as Array<{ kind: string; hold: string | null }>)
			.filter((item) => item.kind === 'slot')
			.at(-1)!.hold
	assert.deepEqual(
		(await held()).map((item) => item.text),
		[`${holding} is requested.`]
	)
	assert.equal(await slotHold(), `${holding} is requested.`)
	await ok(['work', 'cancel', String(pending.work_id), '--reason', 'No seed today.'])
	const ended = `${holding} ended as cancelled. The next lease request of work ${second.workId} gives the slot back. To free it now: checkmate work cancel ${second.workId} --reason "<why>".`
	assert.deepEqual(
		(await held()).map((item) => item.text),
		[ended]
	)
	assert.equal(await slotHold(), ended)
})

test('F5: a failed cleanup never frees the slot — a cleanup reply with status failed is refused and keeps the claim, a failed and an expired cleanup leave the hold and are requested again, and only a completed cleanup or the cancel of a person frees the slot.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'factory'])
	const { ok, open, explore, claim, finish, lease, state, works } = ready
	const prepared = async (token: string) => {
		assert.equal((await lease(token)).body.lease, 'preparing')
		const prepare = (await works('factory.prepare')).at(-1)!
		assert.equal(
			(await finish(await claim(String(prepare.work_id), 'dev'), { status: 'completed', facts: '' })).code,
			0
		)
		assert.equal((await lease(token)).body.lease, 'granted')
	}
	const cleanups = async () => (await works('factory.cleanup')).map((row) => String(row.work_id))
	await open('p1')
	await open('p2')
	const first = await explore('p1')
	const token = await claim(first.workId)
	await prepared(token)
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	await ok(['work', 'recover'])
	const [cleanup] = await cleanups()
	const second = await explore('p2')
	const next = await claim(second.workId)
	assert.equal((await lease(next)).body.lease, 'waiting')

	const dev = await claim(cleanup, 'dev')
	const failed = await finish(dev, { status: 'failed', reason: 'The database is down.' })
	assert.equal(failed.code, 1, failed.output)
	assert.deepEqual(failed.body.reasons, [
		'A cleanup that failed is not a result. Fail the work with checkmate work fail: the slot stays held, and Checkmate requests the cleanup again.',
	])
	assert.equal(await state(cleanup), 'claimed')
	assert.equal((await lease(next)).body.lease, 'waiting')

	await ok(['work', 'fail', '--token', dev, '--cause', 'refused', '--reason', 'The database is down.'])
	assert.equal((await lease(next)).body.lease, 'waiting')
	await ok(['work', 'recover'])
	const [, again] = await cleanups()
	assert.ok(again)
	for (const attempt of [1, 2]) {
		await claim(again, 'dev', 1)
		await sleep(1100)
		await ok(['work', 'recover'])
		assert.equal((await lease(next)).body.lease, 'waiting', `attempt ${attempt}`)
	}
	assert.equal(await state(again), 'expired')
	const [, , third] = await cleanups()
	assert.ok(third)
	assert.equal((await finish(await claim(third, 'dev'), { status: 'completed' })).code, 0)
	await prepared(next)

	assert.equal((await finish(next, JSON.parse(finished))).code, 0)
	await ok(['work', 'recover'])
	const last = (await cleanups()).at(-1)!
	assert.equal((await ok(['lease', 'list'])).held.length, 1)
	await ok(['work', 'cancel', last, '--reason', 'The data of p2 can stay.'])
	assert.deepEqual((await ok(['lease', 'list'])).held, [])
})

test('F8: a hold is decided from the lease as it was granted — a Factory grant keeps its one slot while Factory prepares and while its cleanup is owed, also after the data policy of the target changes, and the next grant decides from the profile that its exploration is pinned to.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'factory'])
	const { ok, query, open, explore, claim, finish, lease, works } = ready
	const environment = () =>
		ok(['setup', '--target', 'shop', '--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const slotsOf = async (workId: string) =>
		(
			await query(
				`SELECT e.detail FROM leases l JOIN lease_events e ON e.lease_id = l.lease_id AND e.step = 'granted' WHERE l.work_id = '${workId}' AND l.kind = 'slot'`
			)
		).map((row) => JSON.parse(String(row.detail)).slots)
	await open('p1')
	await open('p2')
	const first = await explore('p1')
	const token = await claim(first.workId)
	assert.equal((await lease(token)).body.lease, 'preparing')
	assert.deepEqual(await slotsOf(first.workId), [1])

	await environment()
	const second = await explore('p2')
	const next = await claim(second.workId)
	const waiting = await lease(next)
	assert.equal(waiting.body.lease, 'waiting', waiting.output)

	// Factory prepares the data, and the first work ends. Its cleanup is owed under the next profile change too.
	await ok(['setup', '--target', 'shop', '--data', 'factory'])
	const [prepare] = await works('factory.prepare')
	assert.equal(
		(await finish(await claim(String(prepare.work_id), 'dev'), { status: 'completed', facts: '' })).code,
		0
	)
	assert.equal((await lease(token)).body.lease, 'granted')
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	await ok(['work', 'recover'])
	const [cleanup] = await works('factory.cleanup')
	await environment()
	assert.equal((await lease(next)).body.lease, 'waiting')
	assert.equal((await finish(await claim(String(cleanup.work_id), 'dev'), { status: 'completed' })).code, 0)
	// The plan of p2 was opened under the Factory profile: its grant asks Factory to prepare, whatever the profile says now.
	const granted = await lease(next)
	assert.equal(granted.body.lease, 'preparing', granted.output)
	assert.deepEqual(await slotsOf(second.workId), [1])
})

test('F9: retest guidance names only a delivery that QA can test, for the defects that it names — a fix of one claim leaves the other with Factory, a delivery of each puts the plan on QA, and a retired instance gives its claim back to Factory.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, finish, entry, app } = ready
	const { first, second, third } = await claimed(ready, 'p1')
	for (const id of [first, second]) await ok(['claim', 'accept', 'p1', id, '--rationale', 'A real defect.'])
	await ok(['claim', 'reject', 'p1', third, '--rationale', 'The rounding is right.'])
	const deliver = async (workId: string, build: string, instanceId: string) => {
		const done = await finish(await ready.claim(workId, 'dev'), {
			build,
			instanceId,
			instance: { entries: { [entry]: app.baseUrl } },
		})
		assert.equal(done.code, 0, done.output)
	}
	const inputOf = async (workId: string) =>
		JSON.parse(String((await query(`SELECT body FROM work WHERE work_id = '${workId}'`))[0].body)).input
	const test = (build: string, instanceId: string) =>
		`checkmate test p1 --build ${build} --instance ${instanceId} --allow Read --allow Bash`

	const one = await ok(['claim', 'handoff', 'p1', first])
	await deliver(one.workId, 'b2', 'two')
	const oneText = `Factory delivered build b2 on instance two for ${first} (work ${one.workId}).`
	const partly = await ok(['status', 'p1'])
	assert.deepEqual([partly.state, partly.waitsOn], ['defects_open', 'factory'])
	assert.deepEqual(
		partly.why.filter((line: string) => line.startsWith('Factory delivered')),
		[oneText]
	)
	assert.ok(partly.next.includes(test('b2', 'two')), partly.next.join('\n'))
	assert.ok(
		partly.next.some((line: string) => line.endsWith('checkmate factory fix p1')),
		partly.next.join('\n')
	)
	const other = await ok(['factory', 'fix', 'p1'])
	assert.deepEqual((await inputOf(other.workId)).claimIds, [second])

	await deliver(other.workId, 'b3', 'three')
	const otherText = `Factory delivered build b3 on instance three for ${second} (work ${other.workId}).`
	const both = await ok(['status', 'p1'])
	assert.deepEqual([both.state, both.waitsOn], ['needs_retest', 'qa'])
	assert.deepEqual(both.why, [oneText, otherText])
	assert.deepEqual(both.next, [test('b2', 'two'), test('b3', 'three')])
	const outside = await ready.run(['factory', 'fix', 'p1'])
	assert.equal(outside.code, 1, outside.output)

	await ok(['target', 'instance', 'retire', 'shop', 'two'])
	const retired = await ok(['status', 'p1'])
	assert.deepEqual([retired.state, retired.waitsOn], ['defects_open', 'factory'])
	assert.deepEqual(
		[...retired.why, ...retired.next].filter((line: string) => line.includes('instance two')),
		[]
	)
	assert.ok(retired.why.includes(otherText), retired.why.join('\n'))
	const again = await ok(['factory', 'fix', 'p1'])
	assert.deepEqual((await inputOf(again.workId)).claimIds, [first])
})

test('F2 F9: guidance after a redeploy names the build that the instance serves now — a later fix that redeploys the instance of an earlier fix takes the retest, the earlier build is in no guidance and no run, and its claim goes back to Factory.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, finish, entry, app } = ready
	const { first, second, third } = await claimed(ready, 'p1')
	await ok(['claim', 'reject', 'p1', third, '--rationale', 'The rounding is right.'])
	const entries = { [entry]: app.baseUrl }
	const one = await ok(['claim', 'handoff', 'p1', first])
	assert.equal(
		(
			await finish(await ready.claim(one.workId, 'dev'), {
				build: 'b2',
				instanceId: 'stage',
				instance: { entries },
			})
		).code,
		0
	)
	const two = await ok(['claim', 'handoff', 'p1', second])
	const done = await finish(await ready.claim(two.workId, 'dev'), {
		build: 'b3',
		instanceId: 'stage',
		instance: { entries },
	})
	assert.equal(done.code, 0, done.output)
	assert.equal(done.body.completed.redeployed, true)

	const status = await ok(['status', 'p1'])
	assert.deepEqual([status.state, status.waitsOn], ['defects_open', 'factory'])
	assert.ok(
		status.why.includes(`Factory delivered build b3 on instance stage for ${second} (work ${two.workId}).`),
		status.why.join('\n')
	)
	assert.ok(
		status.next.includes('checkmate test p1 --build b3 --instance stage --allow Read --allow Bash'),
		status.next.join('\n')
	)
	assert.deepEqual(
		[...status.why, ...status.next].filter((line: string) => /build b2\b|--build b2\b/.test(line)),
		[]
	)
	const fixOf = async (id: string) =>
		((await ok(['claim', 'list', 'p1'])).claims as Array<{ id: string; fix: unknown }>).find(
			(item) => item.id === id
		)!.fix
	assert.deepEqual(await fixOf(first), {
		workId: one.workId,
		state: 'result',
		build: 'b2',
		instanceId: 'stage',
		testable: false,
	})
	const store = ready.opened()
	assert.throws(() => runInstance(store, 'shop', 'stage', 'b2'), /Instance shop\/stage serves build b3, not b2\./)
	closeStore(store)
	const again = await ok(['factory', 'fix', 'p1'])
	const [work] = await query(`SELECT body FROM work WHERE work_id = '${again.workId}'`)
	assert.deepEqual(JSON.parse(String(work.body)).input.claimIds, [first])
})

// Links of Settings > Services. Each link is off unless a test turns it on.
const linked = (ready: Factory, next: Partial<typeof defaultServices.next>) =>
	ready.ok(
		['services', 'save'],
		JSON.stringify({
			...defaultServices,
			qa: { consumer: 'external', name: 'ci' },
			factory: { consumer: 'external', name: 'dev' },
			next: { ...defaultServices.next, ...next },
		})
	)

type LinkRow = { link: string; cause: string | null; work_id: string | null; reason: string | null }
const linkRows = (ready: Factory) =>
	ready.query('SELECT link, cause, work_id, reason FROM work_links ORDER BY rowid') as LinkRow[]
const requestedBy = async (ready: Factory, workId: string) => {
	const [row] = await ready.query(`SELECT body FROM work WHERE work_id = '${workId}'`)
	return JSON.parse(String(row.body)).requestedBy as string
}

test('Link fixAfterAcceptedClaim: off, an accepted claim requests nothing; on, it requests one factory.fix for that claim in the write of the accept, also when the accept is repeated.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, works } = ready
	const claims = await claimed(ready, 'p1')
	await ok(['claim', 'accept', 'p1', claims.first, '--rationale', 'A defect.'])
	assert.deepEqual(await works('factory.fix'), [])
	assert.deepEqual(await linkRows(ready), [])
	await linked(ready, { fixAfterAcceptedClaim: true })
	const accepted = await ok(['claim', 'accept', 'p1', claims.second, '--rationale', 'A defect.'])
	await ok(['claim', 'accept', 'p1', claims.second, '--rationale', 'Again.'])
	const fixes = await works('factory.fix')
	assert.equal(fixes.length, 1, JSON.stringify(fixes))
	const [fix] = await ready.query(`SELECT body, operation_id FROM work WHERE work_id = '${fixes[0].work_id}'`)
	assert.deepEqual(JSON.parse(String(fix.body)).input.claimIds, [claims.second])
	const [accept] = await ready.query(
		`SELECT id FROM operations WHERE command = 'claim accept' AND response ->> '$.data.approvalId' = '${accepted.approvalId}'`
	)
	assert.equal(fix.operation_id, accept.id, 'The link did not request in the write of the accept.')
	// The live reader of the review UI names the requested work in the change of the accept.
	const opened = ready.opened()
	const change = changesAfter(opened, 0).find((item) => item.id === accept.id)
	closeStore(opened)
	assert.ok(change?.subjects.includes(`work:${fixes[0].work_id}`), JSON.stringify(change))
	assert.equal(await requestedBy(ready, String(fixes[0].work_id)), 'checkmate:link:fixAfterAcceptedClaim')
	const rows = await linkRows(ready)
	assert.deepEqual(
		rows.map((row) => [row.link, row.work_id]),
		[['fixAfterAcceptedClaim', fixes[0].work_id]]
	)
	const shown = await ok(['work', 'show', String(fixes[0].work_id)])
	assert.equal(shown.link.link, 'fixAfterAcceptedClaim')
})

test('Link retestAfterBuild: off, a delivered fix requests nothing; on, a delivered fix of claims requests one exploration on the new build and instance, and a repeated finish requests no second one.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, finish, entry, app, works } = ready
	await claimed(ready, 'p1')
	await linked(ready, { retestAfterBuild: false })
	const off = await ok(['factory', 'fix', 'p1'])
	const offToken = await ready.claim(off.workId, 'dev')
	const reply = { build: 'b2', instanceId: 'two', instance: { entries: { [entry]: app.baseUrl } } }
	assert.equal((await finish(offToken, reply)).code, 0)
	assert.equal((await works('qa.explore')).length, 1)
	await ok(['target', 'instance', 'retire', 'shop', 'two'])
	await linked(ready, { retestAfterBuild: true })
	const on = await ok(['factory', 'fix', 'p1'])
	const token = await ready.claim(on.workId, 'dev')
	const second = { build: 'b3', instanceId: 'three', instance: { entries: { [entry]: app.baseUrl } } }
	assert.equal((await finish(token, second)).code, 0)
	assert.equal((await finish(token, second)).code, 0)
	const explorations = await works('qa.explore')
	assert.equal(explorations.length, 2, JSON.stringify(await linkRows(ready)))
	const retest = explorations[1]
	assert.equal(retest.cause, on.workId)
	const [body] = await ready.query(`SELECT body FROM work WHERE work_id = '${retest.work_id}'`)
	const input = JSON.parse(String(body.body)).input
	assert.deepEqual([input.build, input.instance], ['b3', 'three'])
	assert.equal(await requestedBy(ready, String(retest.work_id)), 'checkmate:link:retestAfterBuild')
})

test('A cancelled linked retest without evidence leaves the Factory delivery testable and requests no duplicate fix.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, run, finish, entry, app, claim, works } = ready
	await claimed(ready, 'p1')
	await linked(ready, { retestAfterBuild: true })
	const fix = await ok(['factory', 'fix', 'p1'])
	const delivery = await finish(await claim(fix.workId, 'dev'), {
		build: 'b2',
		instanceId: 'two',
		instance: { entries: { [entry]: app.baseUrl } },
	})
	assert.equal(delivery.code, 0, delivery.output)
	const retest = (await works('qa.explore')).find((work) => work.cause === fix.workId)!
	await ok(['work', 'cancel', String(retest.work_id), '--reason', 'The tester was unavailable.'])
	const { state, next } = await ok(['status', 'p1'])
	assert.equal(state, 'needs_retest')
	assert.ok(
		next.some((line: string) => line.includes('--build b2 --instance two')),
		next.join('\n')
	)
	await run(['factory', 'fix', 'p1'])
	assert.equal((await works('factory.fix')).length, 1)
	const retry = await ready.explore('p1', 'b2', '--instance', 'two')
	await ok(['explore', 'log', retry.explorationId], JSON.stringify([{ kind: 'note', text: 'Read the quote.' }]))
	assert.equal((await finish(await claim(retry.workId), JSON.parse(finished))).code, 0)
	await ok(['factory', 'fix', 'p1'])
	assert.equal((await works('factory.fix')).length, 2)
})

test('Link retestAfterBuild: a delivered fix of a run begins one retest run on the new build and instance and requests its qa.execute.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, finish, app, works } = ready
	const store = ready.opened()
	approvedPlan(store)
	defectiveRun(store, 'run-1')
	closeStore(store)
	await linked(ready, { retestAfterBuild: true })
	const { workId } = await ok(['factory', 'fix', 'checkout'])
	const done = await finish(await ready.claim(workId, 'dev'), {
		build: 'build-2',
		instanceId: 'two',
		instance: { entries: { web: app.baseUrl } },
	})
	assert.equal(done.code, 0, done.output)
	const [run] = await query(
		"SELECT run_id, application_build, instance_id, request ->> '$.retestOf' AS retest FROM runs WHERE run_id <> 'run-1'"
	)
	assert.deepEqual(run, {
		run_id: 'run-1-retest-1',
		application_build: 'build-2',
		instance_id: 'two',
		retest: 'run-1',
	})
	const executes = await works('qa.execute')
	assert.deepEqual(
		executes.map((row) => [row.subject, row.cause]),
		[['run-1-retest-1', workId]]
	)
})

test('Link retestAfterBuild: a fix of a claim and two runs whose second retest the store refuses begins no retest, writes no file of the exploration or of the first run, and records the reason.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, query, finish, app, works, workspace, explore, claim } = ready
	const runId = 'r'.repeat(95)
	const store = ready.opened()
	approvedPlan(store)
	defectiveRun(store, 'run-1')
	defectiveRun(store, runId)
	closeStore(store)
	// An earlier exploration with an accepted claim: the retest exploration of the fix gets a known-state file.
	const earlier = await explore('checkout')
	const token = await claim(earlier.workId)
	await ok(['explore', 'log', earlier.explorationId], JSON.stringify([defect('D1', 'The quote is 250 PLN')]))
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	const [found] = (await ok(['claim', 'list', 'checkout'])).claims as Array<{ id: string }>
	await ok(['claim', 'accept', 'checkout', found.id, '--rationale', 'A defect.'])
	await linked(ready, { retestAfterBuild: true })
	const { workId } = await ok(['factory', 'fix', 'checkout'])
	const done = await finish(await ready.claim(workId, 'dev'), {
		build: 'build-2',
		instanceId: 'two',
		instance: { entries: { web: app.baseUrl } },
	})
	assert.equal(done.code, 0, done.output)
	assert.deepEqual(await query(`SELECT run_id FROM runs WHERE run_id NOT IN ('run-1', '${runId}')`), [])
	assert.deepEqual(await works('qa.execute'), [])
	const [row] = await linkRows(ready)
	assert.deepEqual([row.link, row.work_id], ['retestAfterBuild', null])
	assert.match(String(row.reason), /Invalid run ID/)
	assert.deepEqual(
		(await works('qa.explore')).map((row) => row.work_id),
		[earlier.workId]
	)
	assert.equal(existsSync(join(workspace, '.checkmate/tmp/run-1-retest-1')), false)
	assert.equal(existsSync(join(workspace, '.checkmate/work/x-2')), false)
})

test('Link planAfterBuild: off, a delivered first build requests nothing; on, it requests qa.plan of the plan in plan mode on the delivered build and instance.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, finish, entry, app, works } = ready
	for (const [planId, on] of [
		['off', false],
		['on', true],
	] as const) {
		await linked(ready, { planAfterBuild: on })
		await ready.open(planId, '--mode', 'plan')
		const { workId } = await ok(['factory', 'build', planId])
		const done = await finish(await ready.claim(workId, 'dev'), {
			build: `${planId}-1`,
			instanceId: planId,
			instance: { entries: { [entry]: app.baseUrl } },
		})
		assert.equal(done.code, 0, done.output)
	}
	const plans = await works('qa.plan')
	assert.deepEqual(
		plans.map((row) => row.subject),
		['on'],
		JSON.stringify(await linkRows(ready))
	)
	const [body] = await ready.query(`SELECT body FROM work WHERE work_id = '${plans[0].work_id}'`)
	const input = JSON.parse(String(body.body)).input
	assert.deepEqual([input.build, input.instance], ['on-1', 'on'])
})

test('Link reviseAfterAnswer: an answer requests one qa.revise with the oracle work as its cause; an answer after the open reviser saves starts one more revision after it finishes.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, run, works } = ready
	const store = ready.opened()
	supportTarget(store)
	supportPlan(store)
	closeStore(store)
	const answer = (gapId: string) =>
		run([
			'gap',
			'answer',
			'checkout',
			gapId,
			'--kind',
			'defer',
			'--value',
			'Not in scope.',
			'--rationale',
			'Scope.',
		])
	await linked(ready, { reviseAfterAnswer: true })
	assert.equal((await answer('G1')).code, 0)
	const [first] = await works('qa.revise')
	const held = await ok(['work', 'claim', String(first.work_id), '--consumer', 'qa-fixture'])
	const revised = await run(['plan', 'revise', 'checkout'], JSON.stringify({ tests: {} }), {
		CHECKMATE_WORK: held.token,
	})
	assert.equal(revised.code, 0, revised.output)
	assert.equal((await answer('G2')).code, 0)
	const revisions = await works('qa.revise')
	assert.equal(revisions.length, 1, JSON.stringify(await linkRows(ready)))
	assert.deepEqual(
		(await linkRows(ready)).map((row) => [row.work_id, row.reason]),
		[
			[revisions[0].work_id, null],
			[null, `Work ${revisions[0].work_id} was already open, so the link requested nothing.`],
		]
	)
	const [cause] = await ready.query(`SELECT type FROM work WHERE work_id = '${revisions[0].cause}'`)
	assert.equal(cause.type, 'oracle.answer')
	await ok(['work', 'finish', '--token', held.token])
	const after = await works('qa.revise')
	assert.equal(after.length, 2)
	assert.equal(after[1].cause, first.work_id)
})

test('Link reviseAfterAnswer requests one more revise when cancellation leaves an answer unapplied', async ({ t }) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { ok, works } = ready
	const store = ready.opened()
	supportTarget(store)
	supportPlan(store)
	closeStore(store)
	await linked(ready, { reviseAfterAnswer: true })
	await ok([
		'gap',
		'answer',
		'checkout',
		'G1',
		'--kind',
		'defer',
		'--value',
		'Out of scope.',
		'--rationale',
		'Scope.',
	])
	const [first] = await works('qa.revise')
	await ok(['work', 'cancel', String(first.work_id), '--reason', 'The consumer stopped.'])
	const revisions = await works('qa.revise')
	assert.equal(revisions.length, 2)
	assert.equal(revisions[1].cause, first.work_id)
	await ok(['work', 'cancel', String(revisions[1].work_id), '--reason', 'Stop the replacement.'])
	assert.equal((await works('qa.revise')).length, 2)
})

test('Link exploreAgain: an exploration whose rules are not clean requests the next exploration on its build until the limit, then records why it requested none; off, it requests nothing.', async ({
	t,
}) => {
	const ready = await factory(t, ['--data', 'environment', '--policy', 'The fixture keeps no records.'])
	const { finish, works, explore, claim } = ready
	await ready.open('off')
	const first = await explore('off')
	assert.equal((await finish(await claim(first.workId), JSON.parse(finished))).code, 0)
	assert.equal((await works('qa.explore')).length, 1)
	await linked(ready, { exploreAgain: { on: true, maxExplorations: 2 } })
	await ready.open('p1')
	const started = await explore('p1')
	const token = await claim(started.workId)
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	assert.equal((await finish(token, JSON.parse(finished))).code, 0)
	const again = (await works('qa.explore')).filter((row) => row.subject === 'p1')
	assert.equal(again.length, 2, JSON.stringify(again))
	assert.equal(again[1].cause, started.workId)
	assert.equal(await requestedBy(ready, String(again[1].work_id)), 'checkmate:link:exploreAgain')
	assert.equal((await finish(await claim(String(again[1].work_id)), JSON.parse(finished))).code, 0)
	assert.equal((await works('qa.explore')).filter((row) => row.subject === 'p1').length, 2)
	const rows = await linkRows(ready)
	assert.deepEqual(
		rows.map((row) => [row.link, row.cause, row.work_id]),
		[
			['exploreAgain', started.workId, again[1].work_id],
			['exploreAgain', again[1].work_id, null],
		]
	)
	assert.match(String(rows[1].reason), /Plan p1 has 2 explorations on build b1, the limit of exploreAgain \(2\)\./)
})
