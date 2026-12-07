import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '../context.ts'
import { binary, queryRows } from './packed-cli.ts'
import { actor, candidate, planRequest, store, target } from '../support.ts'
import { openPlan, savePlan } from '../../plugin/src/plans.ts'
import { saveServices, defaultServices } from '../../plugin/src/settings.ts'
import { entryValues } from '../../plugin/src/explorers.ts'
import { recordFinish } from '../../plugin/src/runs.ts'
import { createRecordFolder } from '../../plugin/src/record-folders.ts'
import { planRules, saveRules } from '../../plugin/src/rules.ts'
import { completed as receipt, execute, write } from '../../plugin/src/store.ts'
import { exportRun } from '../../plugin/src/render.ts'

function command(workspace: string, args: string[], input?: unknown, token?: string) {
	const call = spawnSync(binary, [...args, '--json'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, CHECKMATE_WORK: token },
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
							id: 'revisit',
							body: 'Check the buyer view from the back office.',
							target: 'backoffice',
							accountRole: { label: 'buyer' },
						},
					],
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
		grant.leases.flatMap((lease: { role?: { label: string }; resourceId: string }) =>
			lease.roles.map((role: { label: string }) => [role.label, lease.resourceId])
		),
		[
			['buyer', 'buyer-one'],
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
	const failed = completed(
		workspace,
		['run', 'check', 'steps', 'T1', 'visible', '--observed', 'hidden', '--evidence', '-'],
		'The reviewer sees a hidden order.',
		run.token
	)
	assert.deepEqual([failed.stepId, failed.result], ['review', 'failed'])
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
	completed(workspace, ['run', 'close', 'steps', 'T1'], undefined, run.token)
	completed(workspace, ['work', 'finish'], undefined, run.token)
	const junit = exportRun(opened, 'steps', 'junit')
	assert.match(junit, /step.review.assertion.visible/)
	assert.match(junit, /Open the order in the back office/)
	assert.match(junit, /Step review: Order is hidden/)
})

test('A step can name an archived environment in the draft and run start explains why it cannot use it', ({ t }) => {
	const opened = store(t)
	const { workspace } = opened
	const approvals = { plan: 'none', result: 'none' } as const
	target(opened, { approvals })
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
		steps: [{ id: 'review', body: 'Review the submitted order.', target: 'backoffice' }],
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
