import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from '../context.ts'
import { binary, queryRows } from './packed-cli.ts'
import { actor, candidate, planRequest, store, target } from '../support.ts'
import { openPlan, savePlan } from '../../plugin/src/plans.ts'
import { saveServices, defaultServices } from '../../plugin/src/settings.ts'

function command(workspace: string, args: string[], input?: unknown) {
	const call = spawnSync(binary, [...args, '--json'], {
		cwd: workspace,
		env: { ...process.env, CHECKMATE_ACTOR: actor, CHECKMATE_WORK: undefined },
		input: input === undefined ? undefined : JSON.stringify(input),
		encoding: 'utf8',
	})
	assert.ifError(call.error)
	return { code: call.status, body: JSON.parse(call.stdout || call.stderr) }
}

function completed(workspace: string, args: string[], input?: unknown) {
	const { code, body } = command(workspace, args, input)
	assert.equal(code, 0, JSON.stringify(body))
	return body
}

const targetId = 'checkout-local'
const planId = 'checkout'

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
	const references = ['SHOP-12', 'See https://example.test/guide', '', 'SHOP-12']
	const edited = completed(workspace, ['plan', 'edit', planId, '--patch'], {
		target: `${targetId}@2`,
		request: { title: 'Checkout smoke test', references, build: 'b2', mode: 'plan' },
		tests: { T1: { title: 'Standard total including tax' } },
	})
	assert.equal(edited.revision, 2)
	const request = completed(workspace, ['plan', 'request', planId])
	assert.deepEqual(
		[request.title, request.references, request.target, request.build, request.mode],
		['Checkout smoke test', references, `${targetId}@2`, 'b2', 'plan']
	)
	assert.deepEqual(completed(workspace, ['plan', 'show', planId]).plan.references, references)
	assert.deepEqual(completed(workspace, ['plan', 'show', `${planId}@1`]).plan.references, [])
})

test('Archive filters plans, targets and instances and stops work until restored', ({ t }) => {
	const opened = store(t)
	target(opened, { approvals: { plan: 'none', result: 'none' } })
	openPlan(opened, actor, { planId, target: targetId, request: planRequest() })
	const { workspace } = opened
	completed(workspace, ['plan', 'archive', planId])
	assert.deepEqual(completed(workspace, ['plan', 'list']).plans, [])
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
	completed(workspace, ['run', 'begin', 'run-1', `${planId}@1`, '--build', 'b1', '--tests', 'T1'])
	const exploration = completed(workspace, ['explore', 'open', planId, '--build', 'b1']).subject
	const folder = join(workspace, '.checkmate', 'work', exploration)
	mkdirSync(folder, { recursive: true })
	writeFileSync(join(folder, 'evidence.txt'), 'fixture')
	const preview = completed(workspace, ['target', 'delete', targetId])
	assert.equal(preview.dryRun, true)
	assert.deepEqual(preview.plans, [planId])
	assert.deepEqual(preview.explorations, [exploration])
	assert.deepEqual(preview.runs, ['run-1'])
	assert.ok(existsSync(folder))
	assert.notEqual(command(workspace, ['target', 'delete', targetId, '--confirm', planId]).code, 0)
	completed(workspace, ['target', 'delete', targetId, '--confirm', targetId])
	assert.equal(existsSync(folder), false)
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
	completed(workspace, ['work', 'claim', work, '--consumer', 'ada', '--kind', 'human'])
	assert.match(
		command(workspace, ['plan', 'edit', planId, '--patch'], patch).body.reasons.join(' '),
		/ada holds claim/
	)
	completed(workspace, ['work', 'cancel', work, '--reason', 'Operator changed the plan.'])
	completed(workspace, ['plan', 'archive', planId])
})
