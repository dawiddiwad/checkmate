import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { test } from '../context.ts'
import { binary, queryRows } from './packed-cli.ts'
import { actor, candidate, planRequest, root, store, target } from '../support.ts'
import { openPlan, savePlan } from '../../plugin/src/plans.ts'
import { saveServices, defaultServices } from '../../plugin/src/settings.ts'
import { entryValues } from '../../plugin/src/explorers.ts'
import { recordFinish } from '../../plugin/src/runs.ts'
import { createRecordFolder } from '../../plugin/src/record-folders.ts'
import { planRules, saveRules } from '../../plugin/src/rules.ts'
import { completed as receipt, execute, write } from '../../plugin/src/store.ts'
import { exportRun } from '../../plugin/src/render.ts'
import { runLeaseRules } from '../../plugin/src/leases.ts'
import { toolName } from '../../plugin/src/tool-names.ts'

function command(workspace: string, args: string[], input?: unknown, token?: string, env: NodeJS.ProcessEnv = {}) {
	const call = spawnSync(binary, [...args, '--json'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, CHECKMATE_WORK: token, ...env },
		input: input === undefined ? undefined : JSON.stringify(input),
		encoding: 'utf8',
	})
	assert.ifError(call.error)
	return { code: call.status, body: JSON.parse(call.stdout || call.stderr) }
}

function completed(workspace: string, args: string[], input?: unknown, token?: string) {
	const { code, body } = command(workspace, args, input, token)
	assert.equal(code, 0, JSON.stringify(body))
	return body
}

const targetId = 'checkout-local'
const planId = 'checkout'

function drafted(t: Parameters<typeof store>[0]) {
	const opened = store(t)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, references: ['Initial'], requirements: request.requirements!.slice(0, 1) },
	})
	savePlan(opened, actor, {
		planId,
		candidate: { tests: [{ ...candidate().tests[0], operations: ['read_catalog'] }], gaps: [] },
	})
	return opened
}

test('Compact instance lists include the deployed build', ({ t }) => {
	const { workspace } = drafted(t)
	completed(workspace, ['target', 'instance', 'edit', targetId, 'local'], { build: 'todo-b1' })
	const args = ['target', 'instance', 'list', targetId]
	const [local] = completed(workspace, args).instances
	const compact = spawnSync(binary, args, { cwd: workspace, encoding: 'utf8' })
	assert.ifError(compact.error)
	assert.equal(compact.status, 0, compact.stderr)
	assert.ok(compact.stdout.includes(`\tbuild=${local.build}\t`), compact.stdout)
})

test('A record edit cannot redirect a run or exploration that already started', ({ t }) => {
	const opened = drafted(t)
	const { workspace } = opened
	completed(workspace, ['run', 'begin', 'pin', `${planId}@1`, '--build', 'b1'])
	const { subject } = completed(workspace, ['explore', 'open', planId, '--build', 'b1'])
	completed(workspace, ['target', 'instance', 'edit', targetId, 'local'], {
		entries: { web: 'http://127.0.0.1:5321' },
	})
	completed(workspace, ['plan', 'edit', planId, '--patch'], { request: { references: ['Changed'] } })
	const run = completed(workspace, ['run', 'show', 'pin'])
	assert.match(run.instance.entries.web, /:4173$/)
	assert.deepEqual(run.request.planning.references, ['Initial'])
	assert.match(entryValues(opened, subject)[0].value, /:4173$/)
})

test('Resume checks the run revision after the operator edits the head', ({ t }) => {
	const { workspace } = drafted(t)
	completed(workspace, ['run', 'begin', 'resume', `${planId}@1`, '--build', 'b1'])
	completed(workspace, ['plan', 'edit', planId, '--patch'], { request: { title: 'Edited' } })
	assert.equal(completed(workspace, ['run', 'resume', 'resume']).attempt, 2)
})

test('Recovery removes orphan record folders and preserves folders with live records', ({ t }) => {
	const { workspace } = drafted(t)
	completed(workspace, ['run', 'begin', 'live', `${planId}@1`, '--build', 'b1'])
	for (const [area, owner] of [
		['work', 'exploration'],
		['tmp', 'run'],
	] as const) {
		createRecordFolder(workspace, join('.checkmate', area, 'orphan'), owner)
		mkdirSync(join(workspace, '.checkmate', area, 'operator-notes'), { recursive: true })
	}
	completed(workspace, ['work', 'recover'])
	for (const area of ['work', 'tmp']) {
		assert.equal(existsSync(join(workspace, '.checkmate', area, 'orphan')), false)
		assert.equal(existsSync(join(workspace, '.checkmate', area, 'operator-notes')), true)
	}
	assert.ok(existsSync(join(workspace, '.checkmate', 'tmp', 'live')))
})

test('A target used in another target plan history cannot be deleted', ({ t }) => {
	const opened = drafted(t)
	const { workspace } = opened
	target(opened, { targetId: 'new-target', approvals: { plan: 'none', result: 'none' } })
	completed(workspace, ['plan', 'edit', planId, '--patch'], { target: 'new-target' })
	const reply = command(workspace, ['target', 'delete', targetId, '--confirm', targetId])
	assert.match(reply.body.reasons.join(' '), /history of plans checkout/)
	assert.equal(completed(workspace, ['plan', 'request', planId]).target, 'new-target@1')
})

test('A changed gap replaces its queued answer and invalidates a displaced decision', ({ t }) => {
	const opened = drafted(t)
	const { workspace } = opened
	const gap = {
		severity: 'blocking',
		question: 'Which total?',
		consequence: 'Cannot verify the total.',
		requirementIds: ['R1'],
		testIds: ['T1'],
	}
	completed(workspace, ['plan', 'edit', planId, '--patch'], { gaps: { G1: gap, G2: gap } })
	const waiting = () => completed(workspace, ['inbox']).gaps
	const old = waiting().find((item: { gapId: string }) => item.gapId === 'G1').work.workId
	completed(workspace, [
		'gap',
		'answer',
		planId,
		'G2',
		'--kind',
		'defer',
		'--value',
		'Next build',
		'--rationale',
		'Waiting',
	])
	completed(workspace, ['plan', 'edit', planId, '--patch'], {
		gaps: { G1: { question: 'Which units?' }, G2: { question: 'Which currency?' } },
	})
	assert.notEqual(waiting().find((item: { gapId: string }) => item.gapId === 'G1').work.workId, old)
	assert.equal(completed(workspace, ['work', 'show', old]).state, 'cancelled')
	assert.equal(completed(workspace, ['plan', 'show', planId]).invalidatedDecisions[0].gapId, 'G2')
	assert.match(JSON.stringify(completed(workspace, ['inbox']).problems), /invalidated by revision/)
})

test('Run start refuses a reader whose tool the tester cannot use', ({ t }) => {
	const { workspace } = drafted(t)
	const profile = completed(workspace, ['target', 'show', targetId]).profile
	completed(workspace, ['target', 'edit', targetId], {
		tools: profile.tools.map((tool: { name: string }) =>
			tool.name === 'playwright-cli' ? { ...tool, kind: 'mcp' } : tool
		),
	})
	completed(workspace, ['plan', 'edit', planId, '--patch'], {
		target: `${targetId}@2`,
		tests: { T1: { assertions: { A1: { observeFrom: 'page' } } } },
	})
	const reply = command(workspace, ['run', 'begin', 'reader', `${planId}@2`, '--build', 'b1'])
	assert.match(reply.body.reasons.join(' '), /no page reader/)
})

test('A request-only plan accepts request edits without creating its first revision', ({ t }) => {
	const opened = store(t)
	target(opened)
	target(opened, { targetId: 'other' })
	openPlan(opened, actor, { planId, target: targetId, request: { ...planRequest(), mode: 'plan' } })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const { workId } = completed(opened.workspace, ['qa', 'plan', planId, '--build', 'b1'])
	const request = {
		title: 'Updated request',
		subject: 'Signed-in checkout',
		context: { sources: ['updated.md'] },
		references: ['SHOP-34'],
		build: 'b2',
		mode: 'plan',
	}
	const edited = completed(opened.workspace, ['plan', 'edit', planId, '--patch'], { target: 'other', request })
	assert.equal(edited.pinned.work[0].workId, workId)
	const shown = completed(opened.workspace, ['plan', 'request', planId])
	for (const [field, value] of Object.entries(request)) assert.deepEqual(shown[field], value)
	assert.equal(shown.target, 'other@1')
	assert.deepEqual(queryRows(opened.workspace, 'SELECT revision FROM plan_revisions'), [])
})

test('Instance patches use the current profile entries and retain earlier Factory builds', ({ t }) => {
	const opened = drafted(t)
	const { workspace } = opened
	write(opened, { actor, command: 'allocate fixture build', subject: targetId, input: {} }, (operationId) => {
		for (const build of ['old', 'current'])
			execute(opened, 'INSERT INTO instance_builds VALUES (?, ?, ?, ?)', targetId, 'local', build, operationId)
		return { reply: receipt(targetId), subjects: [] }
	})
	completed(workspace, ['target', 'edit', targetId], {
		entryPoints: [
			{ name: 'web', kind: 'url', purpose: 'The application.' },
			{ name: 'region', kind: 'value', purpose: 'Fixture region.' },
		],
	})
	completed(workspace, ['target', 'instance', 'edit', targetId, 'local'], {
		entries: { web: 'http://127.0.0.1:5321', region: 'west' },
	})
	completed(workspace, ['target', 'instance', 'edit', targetId, 'local'], { slots: 2 })
	const detail = completed(workspace, ['target', 'show', targetId, '--instance', 'local']).instance
	assert.equal(detail.entries.region, 'west')
	assert.deepEqual([detail.build, detail.earlierBuilds, detail.slots], ['current', ['old'], 2])
})

test('Ordering harvested rules includes the rules without a saved test', ({ t }) => {
	const opened = drafted(t)
	write(opened, { actor, command: 'harvest fixture rules', subject: planId, input: {} }, (operationId) => {
		saveRules(opened, operationId, planId, planRequest().requirements!.slice(0, 2), 'harvested')
		return { reply: receipt(planId), subjects: [] }
	})
	completed(opened.workspace, ['plan', 'edit', planId, '--patch'], { requirementsOrder: ['R2', 'R1'] })
	assert.deepEqual(
		planRules(opened, planId).rules.map(({ id }) => id),
		['R2', 'R1']
	)
})

test('Edit target and plan fields through the packaged CLI and retain the prior revisions', ({ t }) => {
	const opened = store(t)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	openPlan(opened, actor, { planId, target: targetId, request: planRequest() })
	savePlan(opened, actor, { planId, candidate: candidate() })
	const { workspace } = opened
	const edit = completed(workspace, ['target', 'edit', targetId], { cleanup: 'Close the session after the run.' })
	assert.equal(edit.revision, 2)
	assert.match(completed(workspace, ['target', 'show', `${targetId}@1`]).profile.cleanup, /fixture/)
	completed(workspace, ['target', 'instance', 'edit', targetId, 'local'], {
		entries: { web: 'http://127.0.0.1:5321' },
		build: 'b2',
		slots: 2,
	})
	assert.equal(
		completed(workspace, ['target', 'show', targetId, '--instance', 'local']).instance.entries.web,
		'http://127.0.0.1:5321'
	)
	completed(workspace, ['target', 'resource', 'add', targetId, 'local', 'account', 'buyer', '--facts', 'Read access'])
	completed(workspace, ['target', 'resource', 'edit', targetId, 'local', 'account', 'buyer'], {
		facts: 'Write access',
	})
	assert.equal(completed(workspace, ['target', 'resource', 'list', targetId]).resources[0].facts, 'Write access')
	completed(workspace, ['target', 'resource', 'edit', targetId, 'local', 'account', 'buyer'], {
		references: ['buyer-secret'],
	})
	assert.equal(completed(workspace, ['target', 'resource', 'list', targetId]).resources[0].facts, 'Write access')
	const renamed = completed(workspace, ['target', 'resource', 'edit', targetId, 'local', 'account', 'buyer'], {
		kind: 'account-admin',
		resourceId: 'admin',
	})
	assert.equal(renamed.resourceId, 'admin')
	const resources = completed(workspace, ['target', 'resource', 'list', targetId]).resources
	assert.deepEqual(
		resources.map((item: { resourceId: string; retired: boolean }) => [item.resourceId, item.retired]),
		[
			['buyer', true],
			['admin', false],
		]
	)
	assert.equal(resources[1].facts, 'Write access')
	const references = ['SHOP-12', 'See https://example.test/guide', '', 'SHOP-12']
	const edited = completed(workspace, ['plan', 'edit', planId, '--patch'], {
		target: `${targetId}@2`,
		request: { title: 'Checkout smoke test', references, build: 'b2', mode: 'plan' },
		requirementsOrder: ['R3', 'R1', 'R2'],
		testsOrder: ['T2', 'T1', 'T3'],
		gapsOrder: ['G2', 'G1'],
		tests: {
			T1: {
				title: 'Standard total including tax',
				assertions: { A2: { checkKind: 'agent_observation', observe: null, expected: null } },
			},
		},
	})
	assert.equal(edited.revision, 2)
	const saved = completed(workspace, ['plan', 'show', planId]).plan
	for (const [items, ids] of [
		[saved.requirements, ['R3', 'R1', 'R2']],
		[saved.tests, ['T2', 'T1', 'T3']],
		[saved.gaps, ['G2', 'G1']],
	])
		assert.deepEqual(
			items.map((item: { id: string }) => item.id),
			ids
		)
	assert.equal(saved.tests[1].assertions[1].expected, undefined)
	const request = completed(workspace, ['plan', 'request', planId])
	assert.deepEqual(
		[request.title, request.references, request.target, request.build, request.mode],
		['Checkout smoke test', references, `${targetId}@2`, 'b2', 'plan']
	)
	assert.deepEqual(completed(workspace, ['plan', 'show', planId]).plan.references, references)
	assert.deepEqual(completed(workspace, ['plan', 'show', `${planId}@1`]).plan.references, [])
})

test('A step run waits without a partial grant and records outcomes under its pinned account roles', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	const approvals = { plan: 'none', result: 'none' } as const
	target(opened, { approvals })
	target(opened, { targetId: 'backoffice', approvals })
	for (const target of [targetId, 'backoffice'])
		completed(workspace, ['target', 'instance', 'edit', target, 'local'], {
			entries: { web: 'http://127.0.0.1:5321' },
			build: 'b1',
			slots: 1,
		})
	completed(workspace, ['target', 'resource', 'add', targetId, 'local', 'account', 'buyer-one'])
	completed(workspace, ['target', 'resource', 'add', 'backoffice', 'local', 'account-admin', 'admin-one'])
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const request = planRequest()
	const first = candidate().tests[0]
	for (const [id, target] of [
		['hold', 'backoffice'],
		[planId, targetId],
	])
		openPlan(opened, actor, {
			planId: id,
			target,
			request: { ...request, requirements: request.requirements!.slice(0, 1) },
		})
	savePlan(opened, actor, { planId: 'hold', candidate: { tests: [first], gaps: [] } })
	savePlan(opened, actor, {
		planId,
		candidate: {
			tests: [
				{
					...first,
					body: 'Given a buyer, when the order is submitted, then an admin reviews it.',
					assertions: [],
					steps: [
						{
							id: 'login',
							body: 'Sign in and submit the order.',
							accountRole: { label: 'buyer' },
							assertions: [
								{
									id: 'submitted',
									check: 'Order is submitted.',
									checkKind: 'deterministic',
									observe: 'Order status',
									expected: 'submitted',
								},
							],
						},
						{
							id: 'review',
							body: 'Open the order in the back office.',
							target: 'backoffice',
							accountRole: { label: 'reviewer', kind: 'account-admin' },
							assertions: [
								{
									id: 'visible',
									check: 'Order is visible.',
									checkKind: 'deterministic',
									observe: 'Order status',
									expected: 'visible',
								},
							],
						},
						{
							id: 'outage',
							body: 'Observe an unavailable view.',
							target: 'backoffice',
						},
						{
							id: 'revisit',
							body: 'Check the buyer view from the back office.',
							target: 'backoffice',
							accountRole: { label: 'buyer' },
						},
					],
				},
				{
					...first,
					id: 'T2',
					title: 'Different buyer in a later test',
					steps: [{ id: 'login', body: 'Sign in.', accountRole: { label: 'later-buyer' } }],
				},
			],
			gaps: [],
		},
	})
	function claim(runId: string, planId: string) {
		completed(workspace, ['run', 'begin', runId, `${planId}@1`, '--build', 'b1'])
		const { workId } = completed(workspace, ['qa', 'execute', runId])
		const { token } = completed(workspace, ['work', 'claim', workId, '--consumer', 'tester', '--kind', 'human'])
		return { token, workId }
	}
	const blocker = claim('blocker', 'hold')
	assert.equal(completed(workspace, ['lease', 'request'], undefined, blocker.token).lease, 'granted')
	const run = claim('steps', planId)
	assert.equal(completed(workspace, ['lease', 'request'], undefined, run.token).lease, 'waiting')
	assert.deepEqual(
		queryRows(
			workspace,
			`SELECT e.step FROM lease_events e JOIN leases l USING (lease_id) WHERE l.work_id = '${run.workId}' AND e.step = 'granted'`
		),
		[]
	)
	completed(workspace, ['work', 'cancel', blocker.workId, '--reason', 'The slot is free.'])
	const grant = completed(workspace, ['lease', 'request'], undefined, run.token)
	assert.equal(grant.lease, 'granted')
	assert.deepEqual(
		grant.instances.map(({ targetId }: { targetId: string }) => targetId),
		[targetId, 'backoffice']
	)
	assert.deepEqual(
		grant.leases.flatMap((lease: { roles: { label: string }[]; resourceId: string }) =>
			lease.roles.map((role: { label: string }) => [role.label, lease.resourceId])
		),
		[
			['buyer', 'buyer-one'],
			['later-buyer', 'buyer-one'],
			['reviewer', 'admin-one'],
		]
	)
	const record = completed(
		workspace,
		['run', 'check', 'steps', 'T1', 'submitted', '--observed', 'submitted', '--evidence', '-'],
		'The buyer sees a submitted order.',
		run.token
	)
	assert.equal(record.stepId, 'login')
	completed(workspace, ['run', 'close', 'steps', 'T1', '--step', 'login'], undefined, run.token)
	const failed = completed(
		workspace,
		['run', 'check', 'steps', 'T1', 'visible', '--observed', 'hidden', '--evidence', '-'],
		'The reviewer sees a hidden order.',
		run.token
	)
	assert.deepEqual([failed.stepId, failed.result], ['review', 'failed'])
	completed(workspace, ['run', 'close', 'steps', 'T1', '--step', 'review'], undefined, run.token)
	completed(
		workspace,
		['run', 'finding', 'steps'],
		{
			id: 'F1',
			type: 'defect',
			severity: 'medium',
			assertionIds: ['T1.visible'],
			requirementIds: ['R1'],
			title: 'Order is hidden',
			expected: 'visible',
			observed: 'hidden',
			reproduction: ['Open the order in the back office'],
			evidenceIds: failed.evidenceIds,
		},
		run.token
	)
	const outage = completed(
		workspace,
		[
			'run',
			'close',
			'steps',
			'T1',
			'--step',
			'outage',
			'--outcome',
			'error',
			'--reason',
			'The tool stopped.',
			'--evidence',
			'-',
		],
		'The tool stopped before it could observe anything.',
		run.token
	)
	assert.equal(outage.outcome, 'failed')
	const premature = command(workspace, ['run', 'close', 'steps', 'T1'], undefined, run.token)
	assert.match(premature.body.reasons.join(' '), /Steps without an outcome: revisit/)
	completed(workspace, ['run', 'close', 'steps', 'T1', '--step', 'revisit'], undefined, run.token)
	completed(workspace, ['run', 'close', 'steps', 'T1'], undefined, run.token)
	completed(workspace, ['run', 'close', 'steps', 'T2', '--step', 'login'], undefined, run.token)
	completed(
		workspace,
		['run', 'check', 'steps', 'T2', 'A1', '--result', 'passed', '--observed', '400 PLN', '--evidence', '-'],
		'The total is 400 PLN.',
		run.token
	)
	completed(
		workspace,
		['run', 'check', 'steps', 'T2', 'A2', '--observed', '1', '--evidence', '-'],
		'The order has one item.',
		run.token
	)
	completed(workspace, ['run', 'close', 'steps', 'T2'], undefined, run.token)
	completed(workspace, ['work', 'finish'], undefined, run.token)
	const junit = exportRun(opened, 'steps', 'junit')
	assert.match(junit, /step.review.status" value="failed"/)
	assert.match(junit, /step.outage.status" value="failed"/)
	assert.match(junit, /step.revisit.status" value="passed"/)
	assert.match(junit, /step.review.assertion.visible/)
	const report = JSON.parse(exportRun(opened, 'steps', 'json'))
	assert.deepEqual(
		report.result.tests[0].steps.find((step: { stepId: string }) => step.stepId === 'review').environment,
		{
			targetId: 'backoffice',
			targetRevision: 1,
			targetSha256: completed(workspace, ['target', 'show', 'backoffice@1']).sha256,
			instanceId: 'local',
			build: 'b1',
		}
	)
	const shown = completed(workspace, ['run', 'show', 'steps'])
	assert.equal(
		shown.tests[0].assertions.find((item: { stepId: string }) => item.stepId === 'review').evidence[0].environment
			.targetId,
		'backoffice'
	)
	const outageView = shown.tests[0].steps.find((item: { stepId: string }) => item.stepId === 'outage')
	assert.equal(outageView.evidence[0].environment.targetId, 'backoffice')
	assert.match(junit, /Open the order in the back office/)
	assert.match(junit, /Step review: Order is hidden/)
	completed(workspace, ['plan', 'edit', planId, '--patch'], {
		tests: {
			T1: {
				stepsOrder: ['login', 'revisit', 'review', 'outage'],
				steps: { revisit: { target: null, accountRole: null }, review: { assertions: null } },
			},
		},
	})
	const revised = completed(workspace, ['plan', 'show', planId]).plan.tests.find(
		(item: { id: string }) => item.id === 'T1'
	)
	assert.deepEqual(
		revised.steps.map((item: { id: string }) => item.id),
		['login', 'revisit', 'review', 'outage']
	)
	assert.equal(revised.steps[1].target, undefined)
	assert.equal(revised.steps[1].accountRole, undefined)
	assert.equal(revised.steps[2].assertions, undefined)
})

test('A plan patch reorders test and step assertions by ID', ({ t }) => {
	const { workspace } = drafted(t)
	completed(workspace, ['plan', 'edit', planId, '--patch'], {
		tests: {
			T1: {
				steps: {
					review: {
						body: 'Review the submitted order.',
						assertions: {
							total: { check: 'Check the total.', checkKind: 'agent_observation' },
							items: { check: 'Check the items.', checkKind: 'agent_observation' },
						},
					},
				},
			},
		},
	})
	completed(workspace, ['plan', 'edit', planId, '--patch'], {
		tests: {
			T1: {
				assertionsOrder: ['A2', 'A1'],
				steps: { review: { assertionsOrder: ['items', 'total'] } },
			},
		},
	})
	const [test] = completed(workspace, ['plan', 'show', planId]).plan.tests
	assert.deepEqual(
		test.assertions.map(({ id }: { id: string }) => id),
		['A2', 'A1']
	)
	assert.deepEqual(
		test.steps[0].assertions.map(({ id }: { id: string }) => id),
		['items', 'total']
	)
})

test('A delegated step receives its own tool sessions, prepare facts, and leases', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	const bin = join(workspace, 'bin')
	const recipes = join(workspace, '.checkmate', 'recipes')
	mkdirSync(bin)
	mkdirSync(recipes, { recursive: true })
	copyFileSync(join(root, 'test/e2e/qa-host.mjs'), join(bin, 'claude'))
	chmodSync(join(bin, 'claude'), 0o755)
	writeFileSync(join(bin, 'review-cli'), '#!/bin/sh\nprintf "%s\n" "$1 $REVIEW_SESSION" >> "$QA_CLOSE_LOG"\n', {
		mode: 0o755,
	})
	const recipe = {
		purpose: 'Read the review fixture.',
		detect: 'path',
		entryPoints: [{ name: 'web', kind: 'url', purpose: 'The application.', pattern: '^https?://' }],
		environment: {},
		workspaceFolders: [],
		observeFrom: {},
		evidence: [],
	}
	writeFileSync(
		join(recipes, 'review-cli.json'),
		JSON.stringify({
			...recipe,
			name: 'review-cli',
			kind: 'cli',
			capability: 'http',
			environment: { REVIEW_SESSION: '{session}' },
			usage: ['Secondary CLI usage.'],
			closeSession: ['{session}'],
		})
	)
	writeFileSync(
		join(recipes, 'review-mcp.json'),
		JSON.stringify({
			...recipe,
			name: 'review-mcp',
			kind: 'mcp',
			capability: 'browser',
			usage: ['Read the review through mcp__review_mcp__check.'],
			server: { command: 'node', args: ['--version'], cwd: '{workFolder}' },
		})
	)
	writeFileSync(
		join(workspace, 'prepare.mjs'),
		[
			"import { appendFileSync } from 'node:fs'",
			"appendFileSync('prepared', (process.env.CHECKMATE_HOOK ? 'grant' : 'test') + '\\n')",
			"console.log('Back office data is ready.')",
		].join('\n')
	)
	const approvals = { plan: 'none', result: 'none' } as const
	target(opened, { approvals })
	target(opened, {
		targetId: 'backoffice',
		approvals,
		tools: [
			{ name: 'review-cli', kind: 'cli', purpose: 'Read the review API.', reachable: true },
			{ name: 'review-mcp', kind: 'mcp', purpose: 'Read the review UI.', reachable: true },
		],
		reset: { owner: 'checkmate', command: ['node', 'prepare.mjs'] },
	})
	completed(workspace, ['target', 'resource', 'add', 'backoffice', 'local', 'account', 'reviewer'])
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, requirements: request.requirements!.slice(0, 1), tools: ['node'] },
	})
	const first = candidate().tests[0]
	savePlan(opened, actor, {
		planId,
		candidate: {
			tests: [
				{
					...first,
					operations: ['read_catalog'],
					steps: [
						{
							id: 'review',
							body: 'Review the quote.',
							target: 'backoffice',
							accountRole: { label: 'review' },
						},
					],
					assertions: [
						{
							id: 'A1',
							check: 'The quote is 240.',
							checkKind: 'deterministic',
							observe: 'Quote',
							expected: '240',
						},
					],
				},
			],
			gaps: [],
		},
	})
	completed(workspace, ['run', 'begin', 'delegated', `${planId}@1`, '--build', 'b1'])
	const calls = join(workspace, 'workers.jsonl')
	const observed = join(workspace, 'env.jsonl')
	const closed = join(workspace, 'sessions')
	const env = {
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_HARNESS: 'claude',
		QA_MODE: 'step-environment',
		QA_LOG: calls,
		QA_ENV_LOG: observed,
		QA_CLOSE_LOG: closed,
	}
	const reply = command(workspace, ['qa', 'execute', 'delegated', '--wait', '60'], undefined, undefined, env)
	assert.equal(reply.code, 0, JSON.stringify(reply.body))
	const brief = readFileSync(calls, 'utf8')
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
		.find((call) => call.role === 'execute').prompt
	assert.match(brief, /review-cli .*on PATH/)
	assert.match(brief, /attached server review_mcp-step-1/)
	assert.match(brief, /--step <stepId> --actor .+ --outcome error/)
	assert.match(brief, /review-cli\.json/)
	assert.match(brief, /Read the review through mcp__review_mcp-step-1__check\./)
	assert.doesNotMatch(brief, /mcp__review_mcp__check|review-mcp\.json/)
	assert.match(brief, /Back office data is ready/)
	assert.match(brief, /Account role review: use leased account reviewer of backoffice\/local/)
	const { session, config } = JSON.parse(readFileSync(observed, 'utf8').trim())
	assert.match(session, /-step-1$/)
	assert.ok(config.mcpServers['review_mcp-step-1'].args.includes(session))
	assert.equal(readFileSync(closed, 'utf8').trim(), `${session} ${session}`)
	assert.deepEqual(readFileSync(join(workspace, 'prepared'), 'utf8').trim().split('\n'), ['grant', 'test'])
	completed(workspace, ['run', 'begin', 'native', `${planId}@1`, '--build', 'b1'])
	const requestWork = {
		method: 'tools/call',
		params: {
			name: toolName('request_work'),
			arguments: { type: 'qa.execute', subject: 'native', waitSeconds: 30 },
		},
	}
	const native = spawnSync(process.execPath, [binary, 'mcp'], {
		cwd: workspace,
		env: { ...process.env, ...env, CHECKMATE_ACTOR: actor, CLAUDE_PROJECT_DIR: workspace },
		input:
			[{ method: 'initialize', params: { protocolVersion: '2025-06-18' } }, requestWork]
				.map((request, index) => JSON.stringify({ jsonrpc: '2.0', id: index + 1, ...request }))
				.join('\n') + '\n',
		encoding: 'utf8',
	})
	assert.equal(native.status, 0, native.stdout || native.stderr)
	const typed = readFileSync(calls, 'utf8')
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
		.findLast((call) => call.role === 'execute').prompt
	assert.match(typed, /"stepId":"<stepId>","outcome":"error"/)
	assert.match(typed, /Omit outcome for a successful step/)
	assert.match(typed, /Read the review through mcp__review_mcp-step-1__check\./)
	assert.doesNotMatch(typed, /mcp__review_mcp__check|review-mcp\.json/)
	assert.doesNotMatch(typed, /only if the action failed or is blocked/)
})

test('A step can name an archived environment in the draft and run start explains why it cannot use it', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	const approvals = { plan: 'none', result: 'none' } as const
	target(opened, { approvals, reset: { owner: 'isolation', command: null, policy: { text: 'Use unique records.' } } })
	target(opened, { targetId: 'backoffice', approvals })
	completed(workspace, ['target', 'archive', 'backoffice'])
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, requirements: request.requirements!.slice(0, 1) },
	})
	const test = {
		...candidate().tests[0],
		steps: [{ id: 'review', body: 'Review the submitted order.', target: 'backoffice@1' }],
	}
	assert.equal(savePlan(opened, actor, { planId, candidate: { tests: [test], gaps: [] } }).status, 'completed')
	const args = ['run', 'begin', 'review', `${planId}@1`, '--build', 'b1']
	const archived = command(workspace, args)
	assert.notEqual(archived.code, 0)
	assert.match(archived.body.reasons.join(' '), /backoffice is archived/i)
	completed(workspace, ['target', 'unarchive', 'backoffice'])
	completed(workspace, ['target', 'instance', 'edit', 'backoffice', 'local'], {
		entries: { web: 'http://127.0.0.1:5321' },
		build: 'different',
	})
	const mismatched = command(workspace, args)
	assert.notEqual(mismatched.code, 0)
	assert.match(mismatched.body.reasons.join(' '), /backoffice\/local serves build different, not b1/)
	assert.deepEqual(queryRows(workspace, 'SELECT run_id FROM runs'), [])
	completed(workspace, ['target', 'instance', 'edit', 'backoffice', 'local'], { build: 'b1' })
	completed(workspace, ['target', 'edit', 'backoffice'], {
		entryPoints: [{ name: 'different', kind: 'value', purpose: 'Entry of the new profile.' }],
	})
	const started = completed(workspace, args)
	assert.equal(started.runId, 'review')
	completed(workspace, ['target', 'instance', 'edit', 'backoffice', 'local'], {
		entries: { different: 'For later runs only.' },
	})
	const resumed = command(workspace, ['run', 'resume', 'review'])
	assert.equal(resumed.body.status, 'needs_decision')
	assert.match(resumed.body.reasons.join(' '), /cannot reset the data of backoffice\/local/)
	const { request: pinned } = completed(workspace, ['run', 'show', 'review'])
	assert.equal(pinned.environments.T1.review.targetRevision, 1)
	assert.equal(pinned.environments.T1.review.entries.web, 'http://127.0.0.1:5321')
})

const testRefusalApprovals = { plan: 'none', result: 'none' } as const
const isolatedData = { owner: 'isolation', command: null, policy: { text: 'Use unique records.' } } as const

function steppedPlan(
	opened: ReturnType<typeof store>,
	options: {
		target?: string
		role?: string
		plain?: boolean
		secondStep?: boolean
		laterStep?: boolean
	} = {}
) {
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, requirements: request.requirements!.slice(0, 1) },
	})
	const original = candidate().tests[0]
	const assertion = original.assertions[1]
	const first = {
		...original,
		assertions: [],
		steps: [
			{
				id: 'check',
				body: 'Observe the submitted order.',
				...(options.target ? { target: options.target } : {}),
				...(options.role ? { accountRole: { label: options.role } } : {}),
				assertions: [assertion],
			},
			...(options.laterStep ? [{ id: 'later', body: 'Review the order.' }] : []),
		],
	}
	savePlan(opened, actor, {
		planId,
		candidate: {
			tests: [
				first,
				...(options.plain
					? [{ ...original, id: 'T2', title: 'Check the account without an explicit role' }]
					: []),
				...(options.secondStep
					? [
							{
								...first,
								id: 'T2',
								title: 'Review the submitted order',
								dependsOn: [],
							},
						]
					: []),
			],
			gaps: [],
		},
	})
	return assertion.id
}

function claimRun(workspace: string, runId: string) {
	const { workId } = completed(workspace, ['qa', 'execute', runId])
	const { token } = completed(workspace, ['work', 'claim', workId, '--consumer', 'tester', '--kind', 'human'])
	const grant = completed(workspace, ['lease', 'request'], undefined, token)
	assert.equal(grant.lease, 'granted')
	return { workId, token, grant }
}

test('Run lease briefs use the claim and instance even when a run ID resembles another environment', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals })
	target(opened, { targetId: 'backoffice', approvals: testRefusalApprovals })
	completed(workspace, ['target', 'resource', 'add', 'backoffice', 'local', 'account', 'right'])
	target(opened, {
		targetId: 'other',
		approvals: testRefusalApprovals,
		leases: { account: { per: 'work', required: true } },
	})
	completed(workspace, ['target', 'resource', 'add', 'other', 'local', 'account', 'wrong'])
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	steppedPlan(opened, { target: 'backoffice', role: 'reviewer' })
	const request = planRequest()
	openPlan(opened, actor, {
		planId: 'other-plan',
		target: 'other',
		request: { ...request, requirements: request.requirements!.slice(0, 1) },
	})
	savePlan(opened, actor, { planId: 'other-plan', candidate: { tests: candidate().tests.slice(0, 1), gaps: [] } })
	completed(workspace, ['run', 'begin', 'multi', `${planId}@1`, '--build', 'b1'])
	const { workId, grant } = claimRun(workspace, 'multi')
	completed(workspace, ['run', 'begin', 'multi-env-1', 'other-plan@1', '--build', 'b1'])
	const second = claimRun(workspace, 'multi-env-1')
	assert.notEqual(grant.instances[1].marker, second.grant.marker)
	const key = { workId, claim: grant.claim, targetId: 'backoffice', instanceId: 'local' }
	assert.match(runLeaseRules(opened, key, 'T1').join(' '), /reviewer: use leased account right/)
	assert.equal(grant.instances[1].marker, `${grant.instances[0].marker}-env-1`)
	assert.notEqual(grant.instances[0].marker, grant.instances[1].marker)
})

test('Resume protects the default environment when every assertion is on a secondary target', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals })
	target(opened, { targetId: 'backoffice', approvals: testRefusalApprovals, reset: isolatedData })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	steppedPlan(opened, { target: 'backoffice' })
	completed(workspace, ['run', 'begin', 'default', `${planId}@1`, '--build', 'b1'])
	const { workId } = claimRun(workspace, 'default')
	completed(workspace, ['work', 'cancel', workId, '--reason', 'The tester was interrupted.'])
	const resumed = command(workspace, ['run', 'resume', 'default'])
	assert.equal(resumed.body.status, 'needs_decision')
	assert.match(resumed.body.reasons.join(' '), /cannot reset the data of checkout-local\/local/)
	const executeAgain = command(workspace, ['qa', 'execute', 'default'])
	assert.equal(executeAgain.code, 1, JSON.stringify(executeAgain.body))
	assert.match(executeAgain.body.reasons.join(' '), new RegExp(`Work ${workId} ended before T1 finished`))
	assert.match(executeAgain.body.hint, /checkmate run resume default/)
})

test('An interrupted stepped test replays its checks and steps in the next attempt', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals, reset: isolatedData })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const assertion = steppedPlan(opened, { secondStep: true })
	completed(workspace, ['run', 'begin', 'replay', `${planId}@1`, '--build', 'b1'])
	const first = claimRun(workspace, 'replay')
	const check = ['run', 'check', 'replay', 'T1', assertion, '--observed', '1', '--evidence', '-']
	const close = ['run', 'close', 'replay', 'T1', '--step', 'check']
	completed(workspace, check, 'Observation from the first attempt.', first.token)
	completed(workspace, close, undefined, first.token)
	completed(
		workspace,
		['run', 'check', 'replay', 'T2', assertion, '--observed', '1', '--evidence', '-'],
		'Closed before restart.',
		first.token
	)
	completed(workspace, ['run', 'close', 'replay', 'T2', '--step', 'check'], undefined, first.token)
	completed(workspace, ['run', 'close', 'replay', 'T2'], undefined, first.token)
	completed(workspace, ['work', 'cancel', first.workId, '--reason', 'The tester was interrupted.'])
	const resumed = completed(workspace, ['run', 'resume', 'replay'])
	assert.equal(resumed.tests[0].recorded, 0)
	const second = claimRun(workspace, 'replay')
	completed(workspace, check, 'Observation from the second attempt.', second.token)
	completed(workspace, close, undefined, second.token)
	completed(workspace, ['run', 'close', 'replay', 'T1'], undefined, second.token)
	completed(workspace, ['work', 'finish'], undefined, second.token)
	assert.deepEqual(
		queryRows(workspace, "SELECT attempt FROM run_step_outcomes WHERE test_id = 'T1' ORDER BY attempt"),
		[{ attempt: 1 }, { attempt: 2 }]
	)
	const result = JSON.parse(exportRun(opened, 'replay', 'json')).result
	assert.equal(result.evidence.length, 2)
	assert.equal(result.tests[1].steps[0].outcome, 'passed')
	assert.equal(result.tests[0].steps[0].outcome, 'passed')
})

test('Replay checks the whole prerequisite chain with the current attempt marker', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals, reset: isolatedData })
	target(opened, { targetId: 'backoffice', approvals: testRefusalApprovals, reset: isolatedData })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, requirements: request.requirements!.slice(0, 1) },
	})
	const original = candidate().tests[0]
	const assertion = { ...original.assertions[1], expected: '{{marker}}-T1-order' }
	savePlan(opened, actor, {
		planId,
		candidate: {
			tests: ['T1', 'T2', 'T3', 'T4'].map((id, index) => ({
				...original,
				id,
				title: `Observe the order for ${id}`,
				dependsOn: index === 1 ? ['T1'] : index === 2 ? ['T2'] : [],
				assertions: [],
				steps: [
					{
						id: 'check',
						target: 'backoffice',
						body: 'Observe the submitted order.',
						assertions: [id === 'T4' ? original.assertions[1] : assertion],
					},
				],
			})),
			gaps: [],
		},
	})
	completed(workspace, ['run', 'begin', 'dependency', `${planId}@1`, '--build', 'b1'])
	const first = claimRun(workspace, 'dependency')
	const originalMarker = first.grant.instances[1].marker
	const originalName = `${originalMarker}-T1-order`
	writeFileSync(join(workspace, originalName), originalName, { flag: 'wx' })
	for (const [id, observed] of [
		['T1', originalName],
		['T2', originalName],
		['T4', '1'],
	]) {
		completed(
			workspace,
			['run', 'check', 'dependency', id, assertion.id, '--observed', observed, '--evidence', '-'],
			observed,
			first.token
		)
		completed(workspace, ['run', 'close', 'dependency', id, '--step', 'check'], undefined, first.token)
		completed(workspace, ['run', 'close', 'dependency', id], undefined, first.token)
	}
	completed(workspace, ['work', 'cancel', first.workId, '--reason', 'The tester was interrupted.'])

	const resumed = completed(workspace, ['run', 'resume', 'dependency'])
	assert.deepEqual(
		resumed.tests.map(({ testId }: { testId: string }) => testId),
		['T1', 'T2', 'T3']
	)
	saveServices(opened, actor, defaultServices)
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	writeFileSync(
		join(bin, 'claude'),
		`#!/usr/bin/env node
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const prompt = readFileSync(0, 'utf8')
if (process.env.CHECKMATE_TOOL_ROLE === 'execute') {
	const marker = process.env.CHECKMATE_STEP_1_CHECKMATE_MARKER
	const id = process.env.CHECKMATE_TOOL_TEST
	assert.ok(['T1', 'T2', 'T3'].includes(id))
	assert.equal(marker, ${JSON.stringify(originalMarker)} + '-attempt-2')
	const order = marker + '-T1-order'
	assert.ok(prompt.includes('Expected value: ' + order))
	assert.ok(!prompt.includes('used data prefix'))
	if (id === 'T1') writeFileSync(order, order, { flag: 'wx' })
	const observed = readFileSync(order, 'utf8')
	const plugin = process.argv[process.argv.indexOf('--plugin-dir') + 1]
	const record = (args, input) => execFileSync(process.execPath, [plugin + '/dist/checkmate.js', ...args], { input })
	record(['run', 'check', 'dependency', id, ${JSON.stringify(assertion.id)}, '--observed', observed, '--evidence', '-'], observed)
	record(['run', 'close', 'dependency', id, '--step', 'check'])
	record(['run', 'close', 'dependency', id])
}
console.log(JSON.stringify({ type: 'result', subtype: 'success', structured_output: { status: 'completed', subject: 'dependency', reasons: [] } }))
`,
		{ mode: 0o755 }
	)
	const result = command(workspace, ['qa', 'execute', 'dependency', '--wait', '60'], undefined, undefined, {
		PATH: bin + delimiter + process.env.PATH,
		CHECKMATE_HARNESS: 'claude',
	})
	assert.equal(result.code, 0, JSON.stringify(result.body))
	const report = JSON.parse(exportRun(opened, 'dependency', 'json')).result
	assert.deepEqual(
		report.tests.map(({ testId, outcome }: { testId: string; outcome: string }) => [testId, outcome]),
		[
			['T1', 'passed'],
			['T2', 'passed'],
			['T3', 'passed'],
			['T4', 'passed'],
		]
	)
	assert.equal(report.evidence.length, 4)
	assert.deepEqual(queryRows(workspace, 'SELECT test_id, attempt FROM outcomes ORDER BY attempt, test_id'), [
		{ test_id: 'T1', attempt: 1 },
		{ test_id: 'T2', attempt: 1 },
		{ test_id: 'T4', attempt: 1 },
		{ test_id: 'T1', attempt: 2 },
		{ test_id: 'T2', attempt: 2 },
		{ test_id: 'T3', attempt: 2 },
	])
})

test('Replay reopens a test blocked by a replayed prerequisite', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals, reset: isolatedData })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, requirements: request.requirements!.slice(0, 1) },
	})
	const original = candidate().tests[0]
	const assertion = original.assertions[1]
	savePlan(opened, actor, {
		planId,
		candidate: {
			tests: ['T1', 'T2', 'T3'].map((id) => ({
				...original,
				id,
				title: `Check the order for ${id}`,
				dependsOn: id === 'T1' ? [] : ['T1'],
				assertions: [assertion],
			})),
			gaps: [],
		},
	})
	completed(workspace, ['run', 'begin', 'fork', `${planId}@1`, '--build', 'b1'])
	const checkAndClose = (token: string, id: string, observed: string) => {
		completed(
			workspace,
			['run', 'check', 'fork', id, assertion.id, '--observed', observed, '--evidence', '-'],
			observed,
			token
		)
		return completed(workspace, ['run', 'close', 'fork', id], undefined, token)
	}
	const first = claimRun(workspace, 'fork')
	assert.equal(checkAndClose(first.token, 'T1', '2').outcome, 'failed')
	completed(
		workspace,
		['run', 'close', 'fork', 'T2', '--outcome', 'blocked', '--reason', 'Prerequisite T1 failed.'],
		undefined,
		first.token
	)
	completed(workspace, ['work', 'cancel', first.workId, '--reason', 'The tester was interrupted.'])

	const resumed = completed(workspace, ['run', 'resume', 'fork'])
	assert.deepEqual(
		resumed.tests.map(({ testId }: { testId: string }) => testId),
		['T1', 'T2', 'T3']
	)
	const second = claimRun(workspace, 'fork')
	for (const id of ['T1', 'T2', 'T3']) assert.equal(checkAndClose(second.token, id, '1').outcome, 'passed')
	assert.equal(completed(workspace, ['work', 'finish'], undefined, second.token).completed.completion, 'completed')
	assert.deepEqual(
		queryRows(workspace, "SELECT attempt, outcome FROM outcomes WHERE test_id = 'T2' ORDER BY attempt"),
		[
			{ attempt: 1, outcome: 'blocked' },
			{ attempt: 2, outcome: 'passed' },
		]
	)
})

test('Releasing an execute lease ends the claim and requires resume', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals, reset: isolatedData })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const assertion = steppedPlan(opened)
	completed(workspace, ['run', 'begin', 'release', `${planId}@1`, '--build', 'b1'])
	const first = claimRun(workspace, 'release')
	completed(
		workspace,
		['run', 'check', 'release', 'T1', assertion, '--observed', '1', '--evidence', '-'],
		'The first attempt read the order.',
		first.token
	)
	completed(workspace, ['run', 'close', 'release', 'T1', '--step', 'check'], undefined, first.token)
	const released = completed(workspace, ['lease', 'release'], undefined, first.token)
	assert.equal(released.state, 'cancelled')
	assert.equal(completed(workspace, ['work', 'show', first.workId]).state, 'cancelled')
	const reacquire = command(workspace, ['lease', 'request'], undefined, first.token)
	assert.match(reacquire.body.reasons.join(' '), /claim .* is not live: cancelled/)
	const executeAgain = command(workspace, ['qa', 'execute', 'release'])
	assert.match(executeAgain.body.hint, /checkmate run resume release/)
	assert.equal(completed(workspace, ['run', 'resume', 'release']).tests[0].recorded, 0)
})

test('Cancelling an unclaimed execute request does not interrupt the run', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	steppedPlan(opened)
	completed(workspace, ['run', 'begin', 'untouched', `${planId}@1`, '--build', 'b1'])
	const first = completed(workspace, ['qa', 'execute', 'untouched'])
	completed(workspace, ['work', 'cancel', first.workId, '--reason', 'No tester was available.'])
	const second = completed(workspace, ['qa', 'execute', 'untouched'])
	assert.notEqual(second.workId, first.workId)
})

test('Resume protects externally managed data after a manual interruption and unclaimed cancellation', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	steppedPlan(opened)
	completed(workspace, ['run', 'begin', 'manual', `${planId}@1`, '--build', 'b1'])
	writeFileSync(join(workspace, 'order'), 'Order from the manual tester.', { flag: 'wx' })
	const request = completed(workspace, ['qa', 'execute', 'manual'])
	completed(workspace, ['work', 'cancel', request.workId, '--reason', 'No tester was available.'])
	const resumed = command(workspace, ['run', 'resume', 'manual'])
	assert.equal(resumed.body.status, 'needs_decision')
	assert.match(resumed.body.reasons.join(' '), /cannot reset the data of checkout-local\/local/)
})

test('Resume error keeps the completed step and evidence on the interrupted attempt', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals, reset: isolatedData })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const assertion = steppedPlan(opened, { laterStep: true })
	completed(workspace, ['run', 'begin', 'error-close', `${planId}@1`, '--build', 'b1'])
	const first = claimRun(workspace, 'error-close')
	const recorded = completed(
		workspace,
		['run', 'check', 'error-close', 'T1', assertion, '--observed', '1', '--evidence', '-'],
		'The initial check passed.',
		first.token
	)
	completed(workspace, ['run', 'close', 'error-close', 'T1', '--step', 'check'], undefined, first.token)
	completed(workspace, ['work', 'cancel', first.workId, '--reason', 'The tester was interrupted.'])
	const reason = 'The host stopped during the later step.'
	const resumed = completed(workspace, ['run', 'resume', 'error-close', '--error', 'T1', '--reason', reason])
	assert.equal(resumed.attempt, 1)
	assert.deepEqual(resumed.tests, [])

	const finished = command(workspace, [
		'run',
		'finish',
		'error-close',
		'--completion',
		'operational_error',
		'--cleanup',
		'not_applicable',
		'--cleanup-reason',
		'No tool session was opened.',
	])
	assert.equal(finished.body.completion, 'operational_error', JSON.stringify(finished.body))
	const result = JSON.parse(exportRun(opened, 'error-close', 'json')).result
	assert.equal(result.tests[0].outcome, 'error')
	assert.deepEqual(
		result.tests[0].steps.map(
			({ stepId, outcome, reason }: { stepId: string; outcome: string; reason: string | null }) => [
				stepId,
				outcome,
				reason,
			]
		),
		[
			['check', 'passed', null],
			['later', 'not_run', reason],
		]
	)
	assert.deepEqual(
		result.evidence.map(({ id }: { id: string }) => id),
		recorded.evidenceIds
	)
})

test('A skipped step ends the work with its operational reason', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	steppedPlan(opened)
	completed(workspace, ['run', 'begin', 'skip', `${planId}@1`, '--build', 'b1'])
	const { token } = claimRun(workspace, 'skip')
	completed(
		workspace,
		['run', 'close', 'skip', 'T1', '--step', 'check', '--outcome', 'not_run', '--reason', 'Fixture unavailable'],
		undefined,
		token
	)
	completed(workspace, ['run', 'close', 'skip', 'T1'], undefined, token)
	completed(workspace, ['work', 'finish'], undefined, token)
	const { result } = completed(workspace, ['run', 'show', 'skip'])
	assert.equal(result.completion, 'operational_error')
	assert.match(result.completionReason, /Fixture unavailable/)
})

test('A plain test can use the required account assigned to another test’s role', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	target(opened, { approvals: testRefusalApprovals, leases: { account: { per: 'work', required: true } } })
	completed(workspace, ['target', 'resource', 'add', targetId, 'local', 'account', 'one', '--facts', 'Read access'])
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	steppedPlan(opened, { role: 'buyer', plain: true })
	completed(workspace, ['run', 'begin', 'implicit', `${planId}@1`, '--build', 'b1'])
	const { workId, grant } = claimRun(workspace, 'implicit')
	const key = { workId, claim: grant.claim, targetId, instanceId: 'local' }
	assert.match(runLeaseRules(opened, key, 'T2').join(' '), /Leased account: one.*Facts: Read access/)
	assert.equal(grant.leases.filter((item: { kind: string }) => item.kind === 'account').length, 1)
})

test('Archive filters plans, targets and instances and stops work until restored', ({ t }) => {
	const opened = store(t)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	openPlan(opened, actor, { planId, target: targetId, request: planRequest() })
	savePlan(opened, actor, { planId, candidate: candidate() })
	const { workspace } = opened
	const waiting = completed(workspace, ['inbox']).gaps[0].work.workId
	completed(workspace, ['plan', 'archive', planId])
	assert.deepEqual(completed(workspace, ['plan', 'list']).plans, [])
	assert.equal(completed(workspace, ['inbox']).gaps[0].work.workId, waiting)
	assert.equal(completed(workspace, ['plan', 'show', planId]).plan.planId, planId)
	assert.equal(completed(workspace, ['plan', 'request', planId]).planId, planId)
	assert.match(command(workspace, ['explore', 'open', planId, '--build', 'b1']).body.reasons.join(' '), /archived/)
	completed(workspace, ['plan', 'unarchive', planId])
	completed(workspace, ['target', 'instance', 'archive', targetId, 'local'])
	assert.deepEqual(completed(workspace, ['target', 'show', targetId]).instances, [])
	completed(workspace, ['target', 'instance', 'unarchive', targetId, 'local'])
	completed(workspace, ['target', 'archive', targetId])
	assert.deepEqual(completed(workspace, ['target', 'list']).targets, [])
	assert.equal(completed(workspace, ['plan', 'list']).plans.length, 1)
	assert.match(command(workspace, ['explore', 'open', planId, '--build', 'b1']).body.reasons.join(' '), /archived/)
	completed(workspace, ['target', 'unarchive', targetId])
	assert.equal(completed(workspace, ['target', 'show', targetId]).instances.length, 1)
})

test('Delete previews the cascade, requires the exact ID, and removes its evidence directory', ({ t }) => {
	const opened = store(t)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	const request = planRequest()
	openPlan(opened, actor, {
		planId,
		target: targetId,
		request: { ...request, requirements: request.requirements!.slice(0, 1) },
	})
	savePlan(opened, actor, { planId, candidate: { tests: candidate().tests.slice(0, 1), gaps: [] } })
	const { workspace } = opened
	completed(workspace, ['run', 'begin', 'hooks', `${planId}@1`, '--build', 'b1', '--tests', 'T1'])
	const exploration = completed(workspace, ['explore', 'open', planId, '--build', 'b1']).subject
	const folder = join(workspace, '.checkmate', 'work', exploration)
	mkdirSync(folder, { recursive: true })
	writeFileSync(join(folder, 'evidence.txt'), 'fixture')
	const evidence = join(workspace, '.checkmate', 'tmp', 'hooks')
	writeFileSync(join(evidence, 'run.txt'), 'fixture')
	const notes = join(workspace, '.checkmate', 'work', 'operator-notes')
	mkdirSync(notes, { recursive: true })
	const orphan = join('.checkmate', 'tmp', 'finished-deletion')
	createRecordFolder(workspace, orphan, 'run')
	const count = () => queryRows(workspace, 'SELECT count(*) AS count FROM operations')
	const before = count()
	const preview = completed(workspace, ['target', 'delete', targetId])
	assert.deepEqual(count(), before)
	assert.equal(preview.dryRun, true)
	assert.deepEqual(preview.plans, [planId])
	assert.deepEqual(preview.explorations, [exploration])
	assert.deepEqual(preview.runs, ['hooks'])
	assert.ok(existsSync(folder))
	assert.deepEqual(
		[...preview.files].sort(),
		[join('.checkmate', 'work', exploration), join('.checkmate', 'tmp', 'hooks'), orphan].sort()
	)
	assert.notEqual(command(workspace, ['target', 'delete', targetId, '--confirm', planId]).code, 0)
	assert.match(
		command(workspace, ['target', 'delete', targetId, '--confirm', targetId]).body.reasons.join(' '),
		/Run hooks is started/
	)
	assert.ok(existsSync(notes))
	assert.ok(existsSync(join(workspace, orphan)))
	// The result was committed, but the process exited before cleaning its evidence folder.
	const finished = write(opened, { actor, command: 'run finish', subject: 'hooks', input: {} }, (operationId, at) =>
		recordFinish(opened, operationId, at, {
			runId: 'hooks',
			completion: 'interrupted',
			cause: 'host_stopped',
			reason: 'Stopped for deletion.',
			cleanup: 'not_applicable',
			cleanupReason: 'No state changed.',
		})
	)
	assert.equal(finished.status, 'interrupted')
	const deleted = completed(workspace, ['target', 'delete', targetId, '--confirm', targetId])
	assert.deepEqual(deleted.files, preview.files)
	assert.ok(existsSync(notes))
	assert.equal(existsSync(join(workspace, orphan)), false)
	assert.equal(existsSync(folder), false)
	assert.equal(existsSync(evidence), false)
	assert.deepEqual(completed(workspace, ['plan', 'list']).plans, [])
	assert.deepEqual(queryRows(workspace, 'PRAGMA foreign_key_check'), [])
})

test('Open work blocks archive and a live plan writer blocks edits until cancelled', ({ t }) => {
	const opened = store(t)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	openPlan(opened, actor, { planId, target: targetId, request: { ...planRequest(), mode: 'plan' } })
	saveServices(opened, actor, { ...defaultServices, qa: { consumer: 'human' } })
	const { workspace } = opened
	const work = completed(workspace, ['qa', 'plan', planId, '--build', 'b1']).workId
	const archive = command(workspace, ['plan', 'archive', planId])
	assert.match(archive.body.reasons.join(' '), new RegExp(work))
	assert.match(archive.body.hint, /work cancel/)
	const patch = { request: { references: ['OPS-1'] } }
	completed(workspace, ['plan', 'edit', planId, '--patch'], patch)
	completed(workspace, ['target', 'lease', 'set', targetId, 'account', '--per', 'work'])
	const { token } = completed(workspace, ['work', 'claim', work, '--consumer', 'ada', '--kind', 'human'])
	assert.deepEqual(completed(workspace, ['plan', 'request', planId], undefined, token).references, [])
	assert.equal(completed(workspace, ['lease', 'request'], undefined, token).lease, 'granted')
	assert.match(
		command(workspace, ['plan', 'edit', planId, '--patch'], patch).body.reasons.join(' '),
		/ada holds claim/
	)
	completed(workspace, ['work', 'cancel', work, '--reason', 'Operator changed the plan.'])
	completed(workspace, ['plan', 'archive', planId])
})
