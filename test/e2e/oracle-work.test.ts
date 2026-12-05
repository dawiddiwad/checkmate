import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from '../context.ts'
import {
	actor,
	approved,
	begin,
	candidate,
	check,
	cli,
	directory,
	evidenceFile,
	json,
	plan,
	revised,
	store,
	target,
} from '../support.ts'
import { done, ended, launched, openTest, stacks } from '../explorations.ts'
import { asking, bash, allOf, openOf, plainBody, waitOpen } from '../permissions.ts'
import { all, completed, digest, one, write, type Store } from '../../plugin/src/store.ts'
import { answerGap, approvePlan, patchPlan, recordApproval } from '../../plugin/src/plans.ts'
import { acceptResult, checkAssertion, closeTest, finishRun, rejectResult } from '../../plugin/src/runs.ts'
import { cancelWork, claimWork, failWork, guardWorkWrites, reportWork, requestWork } from '../../plugin/src/work.ts'
import { defaultServices, saveServices } from '../../plugin/src/settings.ts'
import { acceptWait, answerWait, approveWait, permitWait, triageWait } from '../../plugin/src/oracle.ts'
import { promotePlan } from '../../plugin/src/promotion.ts'
import {
	closeOpenPermissions,
	decidePermission,
	openPermissions,
	permissionOf,
	requestPermission,
} from '../../plugin/src/permissions.ts'
import { inbox, needsYou } from '../../plugin/src/views.ts'
import { startUi } from '../../plugin/src/ui/server.ts'

type Event = { step: string; who: string | null; detail: Record<string, unknown>; operation_id: string }

function works(opened: Store, key: string) {
	return all<{ work_id: string }>(opened, 'SELECT work_id FROM work WHERE dedupe_key = ? ORDER BY rowid', key).map(
		(row) => row.work_id
	)
}

function approveKey(opened: Store, revision: number) {
	const row = one<{ sha256: string }>(
		opened,
		"SELECT sha256 FROM plan_revisions WHERE plan_id = 'checkout' AND revision = ?",
		revision
	)!
	return approveWait('checkout', revision, row.sha256).key
}

function latest(opened: Store, key: string) {
	const found = works(opened, key).at(-1)
	assert(found, `No work for ${key}`)
	return found
}

function events(opened: Store, workId: string): Event[] {
	return all<Event & { detail: string }>(
		opened,
		'SELECT step, who, detail, operation_id FROM work_events WHERE work_id = ? ORDER BY rowid',
		workId
	).map((row) => ({ ...row, detail: JSON.parse(row.detail) }))
}

function steps(opened: Store, workId: string) {
	return events(opened, workId).map((event) => event.step)
}

function operationOf(opened: Store, command: string) {
	return one<{ id: string }>(opened, 'SELECT id FROM operations WHERE command = ? ORDER BY rowid DESC', command)!.id
}

function noChange(opened: Store) {
	write(opened, { actor, command: 'test nothing', subject: 'nothing', input: {} }, () => ({
		reply: completed('nothing'),
		subjects: [],
	}))
}

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

function planned(t: Parameters<typeof store>[0]) {
	const workspace = directory(t)
	const opened = store(t, workspace)
	target(opened)
	plan(opened)
	return { workspace, opened }
}

function answer(workspace: string, gapId: string, env: Record<string, string> = {}) {
	return cli(
		workspace,
		['gap', 'answer', 'checkout', gapId, '--kind', 'defer', '--value', 'Not in scope.', '--rationale', 'Scope.'],
		undefined,
		env
	)
}

function passRun(opened: Store, runId: string, build: string) {
	begin(opened, runId, ['T1'], build)
	check(opened, runId, 'T1.A1', 'passed', { observed: '400 PLN' })
	checkAssertion(opened, actor, {
		runId,
		testId: 'T1',
		assertionId: 'A2',
		observed: '1',
		evidence: [{ file: evidenceFile(opened, runId, 'items.txt', '1 item') }],
	})
	closeTest(opened, actor, { runId, testId: 'T1' })
	finishRun(opened, actor, { runId, completion: 'completed', cleanup: 'completed', cleanupReason: 'Closed.' })
}

function finishedPlan(t: Parameters<typeof store>[0]) {
	const { workspace, opened } = planned(t)
	revised(opened)
	approved(opened)
	return { workspace, opened }
}

function explored(t: Parameters<typeof store>[0]) {
	const { workspace, opened } = planned(t)
	openTest(opened, 'checkout', 'x-1', 'b1')
	launched(opened, 'x-1', 'a1')
	return { workspace, opened }
}

test('Saving a plan revision that waits on the oracle requests its oracle work in the same operation', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const saved = one<{ operation_id: string }>(opened, 'SELECT operation_id FROM plan_revisions')!.operation_id
	const keys = [answerWait('checkout', 'G1').key, answerWait('checkout', 'G2').key, approveKey(opened, 1)]
	for (const key of keys) {
		const [first] = events(opened, latest(opened, key))
		assert.deepEqual([first.step, first.operation_id], ['requested', saved], key)
	}
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.deepEqual(
		listed.body.gaps.map((gap: { gapId: string; work: { workId: string } }) => [gap.gapId, gap.work.workId]),
		[
			['G1', latest(opened, keys[0])],
			['G2', latest(opened, keys[1])],
		]
	)
	assert.equal(listed.body.plans[0].work.workId, latest(opened, keys[2]))
	assert.equal(listed.body.plans[0].work.claim, null)
	noChange(opened)
	for (const key of keys) assert.equal(works(opened, key).length, 1, key)
	assert.equal(one<{ n: number }>(opened, 'SELECT count(*) AS n FROM work')!.n, 3)
	const longPlan = `p${'l'.repeat(95)}`
	const longTester = 'a'.repeat(450)
	plan(opened, longPlan)
	openTest(opened, longPlan, 'x-long', 'b1')
	launched(opened, 'x-long', longTester)
	ended(opened, 'x-long', longTester, [{ kind: 'question', id: 'Q1', question: 'What is the refund window?' }])
	done(opened, 'x-long')
	const asked = inbox(opened).gaps.find((gap) => gap.planId === longPlan && gap.explorationId === 'x-long')
	assert(asked, 'The question of a tester with a long name has no oracle work.')
	assert(asked.gapId.length > 400 && asked.key.length <= 200, `The key has ${asked.key.length} characters.`)
	assert.deepEqual(steps(opened, asked.work.workId), ['requested'])
	assert.deepEqual(inbox(opened).problems, [])
})

test('A person answers a gap: the answer work gets its claim and result in the operation of the answer', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, answerWait('checkout', 'G1').key)
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	const decision = operationOf(opened, 'gap answer')
	const [, claimed, result] = events(opened, workId)
	assert.deepEqual(steps(opened, workId), ['requested', 'claimed', 'result'])
	assert.deepEqual(
		{ who: claimed.who, kind: claimed.detail.kind, consumer: claimed.detail.consumer },
		{ who: actor, kind: 'human', consumer: actor }
	)
	assert.deepEqual([claimed.operation_id, result.operation_id], [decision, decision])
	assert.deepEqual(result.detail.reply, { command: 'gap answer' })
	assert.deepEqual(
		inbox(opened).gaps.map((gap) => gap.gapId),
		['G2']
	)
})

test('A consumer that holds the answer work finishes it with the decision command, and finish alone is refused', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, answerWait('checkout', 'G1').key)
	const claimed = json(workspace, ['work', 'claim', workId, '--consumer', 'bot-a'])
	assert.equal(claimed.code, 0)
	const token = claimed.body.token as string
	assert.deepEqual(
		cli(workspace, ['inbox'])
			.lines.find((line) => line.startsWith('checkout@1/G1'))
			?.split('\t')
			.at(-1),
		'claimed:bot-a'
	)
	assert.equal(
		cli(workspace, ['inbox'])
			.lines.find((line) => line.startsWith('checkout@1/G2'))
			?.includes('claimed:'),
		false
	)
	const early = json(workspace, ['work', 'finish', '--token', token])
	assert.equal(early.body.status, 'rejected')
	assert.deepEqual(early.body.reasons, [
		'Oracle work is finished by its decision command: gap answer. Run it under this claim.',
	])
	const answered = answer(workspace, 'G1', { CHECKMATE_WORK: token })
	assert.equal(answered.code, 0, answered.output)
	const result = events(opened, workId).at(-1)!
	assert.deepEqual([result.step, result.who, result.detail.claim], ['result', 'bot-a', 1])
	assert.equal(
		one<{ work_id: string }>(opened, "SELECT work_id FROM operations WHERE command = 'gap answer'")!.work_id,
		workId
	)
	const finished = json(workspace, ['work', 'finish', '--token', token])
	assert.equal(finished.code, 0)
	assert.deepEqual([finished.body.recorded, finished.body.reply], [false, { command: 'gap answer' }])
	assert.deepEqual(steps(opened, workId), ['requested', 'claimed', 'result'])
})

test('A person takes over the answer work that another consumer holds, and the old token dies', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const workId = latest(opened, answerWait('checkout', 'G1').key)
	const held = claimWork(opened, actor, { workId, consumer: 'bot-a' })
	const token = held.data.token as string
	assert.equal(answer(workspace, 'G1').code, 0)
	const list = events(opened, workId)
	assert.deepEqual(
		list.map((event) => event.step),
		['requested', 'claimed', 'requeued', 'claimed', 'result']
	)
	assert.deepEqual(list[2].detail, { claim: 1, cause: 'taken_over', by: actor })
	assert.deepEqual([list[3].detail.claim, list[3].detail.kind, list[4].who], [2, 'human', actor])
	assert.throws(() => reportWork(opened, actor, { token, seq: 1 }), /is not live: result/)
})

test('A decision under an answer claim that expired is refused before any record changes', async ({ t }) => {
	const { opened } = planned(t)
	const workId = latest(opened, answerWait('checkout', 'G1').key)
	const held = claimWork(opened, actor, { workId, consumer: 'bot-a', claimSeconds: 1 })
	guardWorkWrites(opened, held.data.token as string)
	await sleep(1100)
	const before = steps(opened, workId)
	assert.throws(
		() =>
			answerGap(opened, actor, {
				planId: 'checkout',
				gapId: 'G1',
				kind: 'defer',
				value: 'Not in scope.',
				rationale: 'Scope.',
			}),
		/is not live/
	)
	opened.work = undefined
	assert.equal(one(opened, 'SELECT 1 FROM decisions'), undefined)
	assert.deepEqual(steps(opened, workId), before)
})

test('A wait that ends with no decision cancels its work, and a rejected plan leaves the inbox', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const first = latest(opened, approveKey(opened, 1))
	revised(opened)
	const revise = operationOf(opened, 'plan revise')
	const cancelled = events(opened, first).at(-1)!
	assert.deepEqual([cancelled.step, cancelled.operation_id], ['cancelled', revise])
	assert.equal(cancelled.detail.reason, 'The wait ended with no decision under this work.')
	const second = latest(opened, approveKey(opened, 2))
	assert.deepEqual([events(opened, second)[0].step, events(opened, second)[0].operation_id], ['requested', revise])
	const rejected = cli(workspace, ['plan', 'reject', 'checkout@2', '--rationale', 'Missing the refund case.'])
	assert.equal(rejected.code, 0, rejected.output)
	assert.deepEqual(steps(opened, second), ['requested', 'claimed', 'result'])
	assert.deepEqual(inbox(opened).plans, [])
	assert.equal(
		needsYou(opened).items.some((item) => item.kind === 'plan'),
		false
	)
})

test('Accepting a result finishes its accept work, and rejecting a claim finishes its triage work', async ({ t }) => {
	const { workspace, opened } = finishedPlan(t)
	passRun(opened, 'run-1', 'build-1')
	const accept = latest(opened, acceptWait('run-1').key)
	assert.deepEqual(events(opened, accept)[0].detail.sha256 !== undefined, true)
	const accepted = cli(workspace, ['result', 'accept', 'run-1', '--rationale', 'Looks right.'])
	assert.equal(accepted.code, 0, accepted.output)
	assert.deepEqual(steps(opened, accept), ['requested', 'claimed', 'result'])
	openTest(opened, 'checkout', 'x-1', 'b1')
	launched(opened, 'x-1', 'a1')
	ended(opened, 'x-1', 'a1', [stacks])
	done(opened, 'x-1')
	const triage = latest(opened, triageWait('checkout', 'a1/D1').key)
	const rejected = cli(workspace, ['claim', 'reject', 'checkout', 'a1/D1', '--rationale', 'Intended.'])
	assert.equal(rejected.code, 0, rejected.output)
	assert.deepEqual(steps(opened, triage), ['requested', 'claimed', 'result'])
	assert.deepEqual(events(opened, triage).at(-1)!.detail.reply, { command: 'claim reject' })
	assert.deepEqual(inbox(opened).claims, [])
})

test('A decision command on one subject does not give a result to the oracle work of another subject', async ({
	t,
}) => {
	const { opened } = finishedPlan(t)
	passRun(opened, 'run-1', 'build-1')
	const workId = latest(opened, acceptWait('run-1').key)
	const sha256 = one<{ sha256: string }>(opened, "SELECT sha256 FROM results WHERE run_id = 'run-1'")!.sha256
	write(opened, { actor, command: 'result accept', subject: 'run-2', input: {} }, (operationId, _at, writer) => ({
		reply: recordApproval(opened, writer, operationId, {
			kind: 'result',
			subject: 'run-1',
			sha256,
			verdict: 'approved',
			rationale: 'Accepted through another subject.',
		}),
		subjects: [],
	}))
	assert.deepEqual(steps(opened, workId), ['requested', 'cancelled'])
})

test('A cancelled oracle work whose wait is still real is replaced in the same operation', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const first = latest(opened, answerWait('checkout', 'G1').key)
	const cancelled = cli(workspace, ['work', 'cancel', first, '--reason', 'Wrong consumer.'])
	assert.equal(cancelled.code, 0, cancelled.output)
	const cancel = operationOf(opened, 'work cancel')
	assert.deepEqual(steps(opened, first), ['requested', 'cancelled'])
	const replaced = latest(opened, answerWait('checkout', 'G1').key)
	assert.notEqual(replaced, first)
	assert.deepEqual(
		[events(opened, replaced)[0].step, events(opened, replaced)[0].operation_id],
		['requested', cancel]
	)
	const gap = inbox(opened).gaps.find((item) => item.gapId === 'G1')
	assert.equal(gap?.work.workId, replaced)
})

test('A held permission request is oracle.permit work: a permit finishes it, a close or a cancel ends it', async ({
	t,
}) => {
	const { workspace, opened } = explored(t)
	launched(opened, 'x-1', 'a2')
	launched(opened, 'x-1', 'a3')
	const ui = await startUi({ workspace, holdMilliseconds: 1500 })
	t.after(() => ui.close())
	const allowed = asking(ui, workspace, 'x-1', 'a1', bash('curl http://127.0.0.1/'))
	await waitOpen(workspace, 1)
	const permit = latest(opened, permitWait('x-1', 'P1').key)
	assert.deepEqual(
		JSON.parse(one<{ body: string }>(opened, 'SELECT body FROM work WHERE work_id = ?', permit)!.body)
			.deadlineSeconds,
		2
	)
	const decided = cli(workspace, ['explore', 'permit', 'x-1', 'P1', '--allow'])
	assert.equal(decided.code, 0, decided.output)
	assert.deepEqual(await allowed, { status: 200, body: plainBody('{"behavior":"allow"}') })
	assert.deepEqual(steps(opened, permit), ['requested', 'claimed', 'result'])
	assert.deepEqual(events(opened, permit).at(-1)!.detail.reply, { command: 'explore permit', decision: 'allow' })

	const timedOut = await asking(ui, workspace, 'x-1', 'a2', bash('curl http://127.0.0.1/slow'))
	assert.deepEqual(timedOut, { status: 200, body: '' })
	assert.equal(permissionOf(opened, 'x-1', 'P2')?.decision?.cause, 'timeout')
	assert.equal(steps(opened, latest(opened, permitWait('x-1', 'P2').key)).at(-1), 'expired')

	const withdrawn = asking(ui, workspace, 'x-1', 'a3', bash('curl http://127.0.0.1/other'))
	await waitOpen(workspace, 1)
	const cancel = cli(workspace, [
		'work',
		'cancel',
		latest(opened, permitWait('x-1', 'P3').key),
		'--reason',
		'No one.',
	])
	assert.equal(cancel.code, 0, cancel.output)
	assert.deepEqual(await withdrawn, { status: 200, body: '' })
	assert.deepEqual(
		allOf(workspace, 'x-1').map((item) => [item.decision?.kind, item.decision?.cause]),
		[
			['allow', null],
			['closed', 'timeout'],
			['closed', 'withdrawn'],
		]
	)
	assert.deepEqual(openOf(workspace), [])
})

test('A permission decision after the deadline of its work is refused as a timeout', async ({ t }) => {
	const { opened } = explored(t)
	const made = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'ls' },
		suggestions: [],
		holdSeconds: 1,
	})
	await sleep(1100)
	assert.throws(
		() => decidePermission(opened, actor, { askerId: 'x-1', requestId: made.id, decision: 'allow' }, () => {}),
		/closed because no answer in 10 minutes/
	)
	assert.equal(permissionOf(opened, 'x-1', made.id)?.decision, null)
	assert.deepEqual(openPermissions(opened), [])
})

test('Needs you lists a permission only while its work is open, with the claim of its consumer', async ({ t }) => {
	const { opened } = explored(t)
	const made = requestPermission(opened, {
		askerId: 'x-1',
		who: 'a1',
		tool: 'Bash',
		input: { command: 'ls' },
		suggestions: [],
	})
	const workId = latest(opened, permitWait('x-1', made.id).key)
	assert.equal(openPermissions(opened)[0].work.workId, workId)
	claimWork(opened, actor, { workId, consumer: 'bot-a' })
	const item = needsYou(opened).items.find((entry) => entry.kind === 'permission')!
	assert.deepEqual([item.workId, item.claim?.consumer, item.claim?.kind], [workId, 'bot-a', 'external'])
	cancelWork(opened, actor, { workId, reason: 'Not needed.' })
	assert.deepEqual(openPermissions(opened), [])
	assert.equal(
		needsYou(opened).items.some((entry) => entry.kind === 'permission'),
		false
	)
	closeOpenPermissions(opened, 'ui-stopped')
	assert.equal(permissionOf(opened, 'x-1', made.id)?.decision?.cause, 'ui-stopped')
})

test('A claim token for one wait cannot decide another wait', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const first = latest(opened, answerWait('checkout', 'G1').key)
	const second = latest(opened, answerWait('checkout', 'G2').key)
	const held = claimWork(opened, actor, { workId: first, consumer: 'bot-a' }).data.token as string
	claimWork(opened, actor, { workId: second, consumer: 'bot-b' })
	const refused = answer(workspace, 'G2', { CHECKMATE_WORK: held })
	assert.notEqual(refused.code, 0, refused.output)
	assert.match(refused.output, /The claim token is for work .* It cannot decide another wait/)
	assert.equal(one(opened, 'SELECT 1 FROM decisions'), undefined)
	assert.deepEqual(steps(opened, first), ['requested', 'claimed'])
	assert.deepEqual(steps(opened, second), ['requested', 'claimed'])
	assert.equal(answer(workspace, 'G1', { CHECKMATE_WORK: held }).code, 0)
	assert.deepEqual(steps(opened, first), ['requested', 'claimed', 'result'])
	assert.deepEqual(steps(opened, second), ['requested', 'claimed'])
})

function closeWork(opened: Store, workId: string, step: 'expired' | 'cancelled') {
	opened.db
		.prepare(
			`INSERT INTO work_events (work_id, at, step, who, status, detail, operation_id)
			SELECT work_id, at, ?, NULL, 'stopped', '{}', operation_id FROM work_events WHERE work_id = ? LIMIT 1`
		)
		.run(step, workId)
}

test('A claim token for one wait cannot decide another wait whose work is failed, expired, ended, or missing', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	patchGap(opened, refundLimit)
	const held = claimWork(opened, actor, {
		workId: latest(opened, answerWait('checkout', 'G1').key),
		consumer: 'bot-a',
	})
	const env = { CHECKMATE_WORK: held.data.token as string }
	failed(opened, answerWait('checkout', 'G2').key, 'bot-b')
	closeWork(opened, latest(opened, answerWait('checkout', 'G3').key), 'cancelled')
	closeWork(opened, latest(opened, approveKey(opened, 1)), 'expired')
	const refusals = [
		answer(workspace, 'G2', env),
		answer(workspace, 'G3', env),
		cli(workspace, ['plan', 'approve', 'checkout@1', '--rationale', 'Reviewed.'], undefined, env),
		cli(workspace, ['plan', 'reject', 'checkout@1', '--rationale', 'No.'], undefined, env),
	]
	for (const refused of refusals) {
		assert.notEqual(refused.code, 0, refused.output)
		assert.match(refused.output, /The claim token is for work .* It cannot decide another wait/)
	}
	assert.equal(one(opened, 'SELECT 1 FROM decisions'), undefined)
	assert.equal(one(opened, 'SELECT 1 FROM approvals'), undefined)
	const person = answer(workspace, 'G2')
	assert.equal(person.code, 0, person.output)
})

test('A claim token for one wait cannot decide the result of another wait', async ({ t }) => {
	const { opened } = finishedPlan(t)
	passRun(opened, 'run-1', 'b1')
	closeWork(opened, latest(opened, acceptWait('run-1').key), 'expired')
	const other = requestWork(opened, actor, {
		type: 'oracle.answer',
		subject: 'checkout',
		input: { planId: 'checkout', gapId: 'G9' },
	}).subject
	guardWorkWrites(opened, claimWork(opened, actor, { workId: other, consumer: 'bot-a' }).data.token as string)
	const sha256 = one<{ sha256: string }>(opened, "SELECT sha256 FROM results WHERE run_id = 'run-1'")!.sha256
	assert.throws(
		() => acceptResult(opened, actor, { runId: 'run-1', expectSha256: sha256, rationale: 'Passed.' }),
		/It cannot decide another wait/
	)
	assert.throws(
		() => rejectResult(opened, actor, { runId: 'run-1', expectSha256: sha256, rationale: 'No.' }),
		/It cannot decide another wait/
	)
	assert.equal(one(opened, "SELECT 1 FROM approvals WHERE subject_kind = 'result'"), undefined)
})

test('A claim token of work that is not oracle work decides an unguarded wait as a person, and no guarded wait', async ({
	t,
}) => {
	const { opened } = planned(t)
	const sample = { input: (value: unknown) => value, check: () => [] }
	const other = requestWork(
		opened,
		actor,
		{ type: 'qa.sample', subject: 'checkout', input: {} },
		{ 'qa.sample': sample }
	)
	const token = claimWork(opened, actor, { workId: other.subject, consumer: 'qa:claude', kind: 'external' })
	guardWorkWrites(opened, token.data.token as string)
	assert.throws(
		() => approvePlan(opened, actor, { reference: 'checkout@1', rationale: 'Reviewed.' }),
		/oracle.approve is guarded. A consumer decides it only under a claim of its own work/
	)
	assert.equal(one(opened, 'SELECT 1 FROM approvals'), undefined)
	answerGap(opened, actor, { planId: 'checkout', gapId: 'G2', kind: 'defer', value: 'Later.', rationale: 'Scope.' })
	opened.work = undefined
	const decided = events(opened, latest(opened, answerWait('checkout', 'G2').key))
	assert.deepEqual(
		decided.map((event) => [event.step, event.detail.kind ?? null]),
		[
			['requested', null],
			['claimed', 'human'],
			['result', null],
		]
	)
	assert.deepEqual(steps(opened, other.subject), ['requested', 'claimed'])
})

test('Two waits whose names could be read as one name get their own keys and their own work', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const longPlan = `p${'l'.repeat(95)}`
	const longTester = 'a'.repeat(450)
	plan(opened, longPlan)
	openTest(opened, longPlan, 'x-long', 'b1')
	launched(opened, 'x-long', longTester)
	ended(opened, 'x-long', longTester, [{ kind: 'question', id: 'Q1', question: 'What is the refund window?' }])
	done(opened, 'x-long')
	const long = inbox(opened).gaps.find((gap) => gap.planId === longPlan && gap.explorationId === 'x-long')!
	const twin = digest(`${longPlan}:${long.gapId}`)
	const full = candidate()
	plan(opened, 'sha256', { ...full, gaps: full.gaps.map((gap) => (gap.id === 'G2' ? { ...gap, id: twin } : gap)) })
	const listed = inbox(opened)
	assert.deepEqual(listed.problems, [])
	const waits = [...listed.gaps, ...listed.plans]
	assert.equal(new Set(waits.map((wait) => wait.key)).size, waits.length)
	assert.equal(new Set(waits.map((wait) => wait.work.workId)).size, waits.length)
	const other = listed.gaps.find((gap) => gap.planId === 'sha256' && gap.gapId === twin)!
	assert.notEqual(other.work.workId, long.work.workId)
	const token = claimWork(opened, actor, { workId: long.work.workId, consumer: 'bot-a' }).data.token as string
	const refused = cli(
		workspace,
		['gap', 'answer', 'sha256', twin, '--kind', 'defer', '--value', 'Not in scope.', '--rationale', 'Scope.'],
		undefined,
		{ CHECKMATE_WORK: token }
	)
	assert.notEqual(refused.code, 0, refused.output)
	assert.deepEqual(steps(opened, other.work.workId), ['requested'])
})

test('A plan whose latest revision is not valid JSON changes nothing for another plan', async ({ t }) => {
	const { workspace, opened } = planned(t)
	plan(opened, 'broken')
	const kept = latest(opened, answerWait('broken', 'G1').key)
	opened.db.exec('DROP TRIGGER plan_revisions_update')
	opened.db.exec("UPDATE plan_revisions SET body = '{' WHERE plan_id = 'broken'")
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, latest(opened, answerWait('checkout', 'G1').key)), [
		'requested',
		'claimed',
		'result',
	])
	openTest(opened, 'checkout', 'x-1', 'b1')
	launched(opened, 'x-1', 'a1')
	ended(opened, 'x-1', 'a1', [{ kind: 'question', id: 'Q1', question: 'What is the refund window?' }])
	done(opened, 'x-1')
	const asked = inbox(opened).gaps.find((gap) => gap.explorationId === 'x-1')!
	assert.deepEqual(steps(opened, asked.work.workId), ['requested'])
	assert.deepEqual(steps(opened, kept), ['requested'])
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.deepEqual(
		listed.body.plans.map((item: { planId: string; revision: number }) => `${item.planId}@${item.revision}`),
		['checkout@1']
	)
	assert.equal(listed.body.problems.length, 1)
	assert.equal(listed.body.problems[0].planId, 'broken')
	assert.match(cli(workspace, ['inbox']).output, /broken\tproblem\t/)
})

test('An oracle work that cannot be read changes nothing for another wait, and the inbox names it', async ({ t }) => {
	const { workspace, opened } = planned(t)
	const key = answerWait('checkout', 'G2').key
	opened.db.exec('DROP TRIGGER work_update')
	opened.db.prepare("UPDATE work SET body = '{' WHERE dedupe_key = ?").run(key)
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, latest(opened, answerWait('checkout', 'G1').key)), [
		'requested',
		'claimed',
		'result',
	])
	assert.equal(works(opened, key).length, 1)
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.equal(listed.body.plans.length, 1)
	assert.deepEqual(listed.body.gaps, [])
	assert.equal(listed.body.problems.length, 1)
	assert.match(listed.body.problems[0].reason, /^Question G2 has oracle work that cannot be read\./)
})

test('A plan whose waits cannot be derived does not block other writes, keeps its work, and shows as a problem', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	plan(opened, 'broken')
	const kept = latest(opened, answerWait('broken', 'G1').key)
	opened.db.exec('DROP TRIGGER plan_revisions_update')
	opened.db.exec("UPDATE plan_revisions SET body = json_set(body, '$.gaps', json('null')) WHERE plan_id = 'broken'")
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, latest(opened, answerWait('checkout', 'G1').key)), [
		'requested',
		'claimed',
		'result',
	])
	assert.deepEqual(steps(opened, kept), ['requested'])
	const listed = json(workspace, ['inbox'])
	assert.equal(listed.code, 0)
	assert.deepEqual(
		listed.body.gaps.map((gap: { planId: string; gapId: string }) => `${gap.planId}:${gap.gapId}`),
		['checkout:G2']
	)
	assert.equal(listed.body.problems.length, 1)
	assert.equal(listed.body.problems[0].planId, 'broken')
	assert.match(cli(workspace, ['inbox']).output, /broken\tproblem\t/)
	assert.equal(needsYou(opened).problems.length, 1)
})

function failed(opened: Store, key: string, consumer = 'bot-a') {
	const workId = latest(opened, key)
	const token = claimWork(opened, actor, { workId, consumer }).data.token as string
	failWork(opened, actor, { token, cause: 'refused', reasons: ['The source does not say.'] })
	return workId
}

test('A failed oracle work is not requested again: the inbox says what happened, and a person decides the wait', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const workId = failed(opened, answerWait('checkout', 'G1').key)
	noChange(opened)
	assert.deepEqual(works(opened, answerWait('checkout', 'G1').key), [workId])
	const waiting = inbox(opened).gaps.find((gap) => gap.gapId === 'G1')!
	assert.deepEqual(
		[waiting.work.state, waiting.work.failure],
		['failed', { by: 'bot-a', reasons: ['The source does not say.'] }]
	)
	assert.match(
		cli(workspace, ['inbox']).output,
		/checkout@1\/G1\tgap\t.*\tbot-a failed this work: The source does not say\. Checkmate does not request it again\. Decide it yourself\./
	)
	const answered = answer(workspace, 'G1')
	assert.equal(answered.code, 0, answered.output)
	assert.equal(one<{ n: number }>(opened, "SELECT count(*) AS n FROM decisions WHERE gap_id = 'G1'")!.n, 1)
	assert.deepEqual(steps(opened, workId), ['requested', 'claimed', 'failed', 'wait_ended'])
	assert.equal(events(opened, workId).at(-1)!.operation_id, operationOf(opened, 'gap answer'))
	assert.equal(
		inbox(opened).gaps.some((gap) => gap.gapId === 'G1'),
		false
	)
	assert.doesNotMatch(cli(workspace, ['inbox']).output, /G1/)
})

test('An expired oracle work is not requested again: the inbox says what happened, and a person decides the wait', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const key = approveKey(opened, 1)
	const workId = latest(opened, key)
	opened.db
		.prepare(
			`INSERT INTO work_events (work_id, at, step, who, status, detail, operation_id)
			SELECT work_id, at, 'expired', NULL, 'failed', '{"limit":"claim","claim":10}', operation_id
			FROM work_events WHERE work_id = ?`
		)
		.run(workId)
	noChange(opened)
	assert.deepEqual(works(opened, key), [workId])
	assert.equal(inbox(opened).plans[0].work.state, 'expired')
	assert.match(
		cli(workspace, ['inbox']).output,
		/checkout@1\tplan\t.*\tNo consumer finished this work\. Checkmate does not request it again\. Decide it yourself\./
	)
	const approved = cli(workspace, ['plan', 'approve', 'checkout@1', '--rationale', 'Reviewed.'])
	assert.equal(approved.code, 0, approved.output)
	assert.deepEqual(steps(opened, workId), ['requested', 'expired', 'wait_ended'])
	assert.deepEqual(inbox(opened).plans, [])
})

function patchGap(opened: Store, gap: object | null) {
	const reply = patchPlan(opened, actor, { reference: 'checkout@1', patch: { gaps: { G3: gap } } })
	assert.equal(reply.status, 'completed', reply.reasons.join(' '))
}

const refundLimit = {
	severity: 'blocking',
	requirementIds: ['R3'],
	testIds: ['T3'],
	question: 'Is there a refund limit?',
	consequence: 'The refund total cannot be asserted.',
}

test('A wait that opens again after its failed work ended gets new work, and the inbox shows no old failure', async ({
	t,
}) => {
	const { workspace, opened } = planned(t)
	const key = answerWait('checkout', 'G3').key
	patchGap(opened, refundLimit)
	const old = failed(opened, key)
	patchGap(opened, null)
	assert.deepEqual(steps(opened, old), ['requested', 'claimed', 'failed', 'wait_ended'])
	assert.deepEqual(works(opened, key), [old])
	patchGap(opened, { ...refundLimit, question: 'Is there a refund limit for each order?' })
	const fresh = latest(opened, key)
	assert.notEqual(fresh, old)
	assert.deepEqual(steps(opened, fresh), ['requested'])
	const waiting = inbox(opened).gaps.find((gap) => gap.gapId === 'G3')!
	assert.deepEqual([waiting.work.workId, waiting.work.state, waiting.work.failure], [fresh, 'requested', null])
	assert.doesNotMatch(cli(workspace, ['inbox']).output, /failed this work/)
	const token = claimWork(opened, actor, { workId: fresh, consumer: 'bot-b' }).data.token as string
	const answered = answer(workspace, 'G3', { CHECKMATE_WORK: token })
	assert.equal(answered.code, 0, answered.output)
	assert.deepEqual(steps(opened, fresh), ['requested', 'claimed', 'result'])
})

test('A plan that changes after its approval work failed gets new approval work for the new content', async ({ t }) => {
	const { opened } = planned(t)
	const before = approveKey(opened, 1)
	const old = failed(opened, before)
	patchGap(opened, refundLimit)
	const after = approveKey(opened, 1)
	assert.notEqual(after, before)
	assert.deepEqual(steps(opened, old), ['requested', 'claimed', 'failed', 'wait_ended'])
	const waiting = inbox(opened).plans[0]
	assert.deepEqual(
		[waiting.work.workId, waiting.work.state, waiting.work.failure],
		[latest(opened, after), 'requested', null]
	)
})

test('A guarded approval is decided under a claim only by the consumer that its own route names, and plan promote runs under no claim', async ({
	t,
}) => {
	const { opened } = planned(t)
	const key = approveKey(opened, 1)
	const approve = () => approvePlan(opened, actor, { reference: 'checkout@1', rationale: 'Reviewed.' })
	const held = claimWork(opened, actor, { workId: latest(opened, key), consumer: 'bot-a' })
	guardWorkWrites(opened, held.data.token as string)
	assert.throws(approve, /oracle.approve is guarded. Its route is human/)
	assert.equal(one(opened, "SELECT 1 FROM approvals WHERE subject_kind = 'plan'"), undefined)
	assert.throws(
		() =>
			promotePlan(opened, actor, { reference: 'checkout@1', runId: 'run-1', build: 'b1', rationale: 'Passed.' }),
		/plan promote is guarded/
	)
	opened.work = undefined
	saveServices(opened, actor, {
		...defaultServices,
		types: { 'oracle.approve': { consumer: 'external', name: 'bot-a' } },
	})
	guardWorkWrites(opened, held.data.token as string)
	approve()
	opened.work = undefined
	assert.deepEqual(steps(opened, latest(opened, key)), ['requested', 'claimed', 'result'])
})

test('A report on oracle work names the inbox, so the review UI shows the renewed claim', async ({ t }) => {
	const { opened } = planned(t)
	const workId = latest(opened, answerWait('checkout', 'G1').key)
	const token = claimWork(opened, actor, { workId, consumer: 'bot-a' }).data.token as string
	reportWork(opened, actor, { token, seq: 1 })
	const subjects = one<{ subjects: string }>(
		opened,
		"SELECT subjects FROM operations WHERE command = 'work report' ORDER BY rowid DESC"
	)!.subjects
	assert.deepEqual(JSON.parse(subjects), [workId, 'checkout', 'inbox'])
})

test('A store opens only when the oracle work rule is loaded', async ({ t }) => {
	const script = "import('./plugin/src/store.ts').then((store) => store.openStore(process.argv[1]))"
	const opened = spawnSync(process.execPath, ['-e', script, directory(t)], { encoding: 'utf8' })
	assert.notEqual(opened.status, 0)
	assert.match(opened.stderr, /No oracle work rule is loaded/)
})
