import type { Store } from '../../store.ts'
import type { WorkDetail, WorkEvent, WorkTypes } from '../../work.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import type { WorkField, WorkForm } from '../work-forms.ts'
import type { WorkQaExecute } from '../../types.ts'
import type { LeaseBoard, LeaseState, ShownLease } from '../../leases.ts'
import { leaseBoard, leasesSubject, workLeases } from '../../leases.ts'
import { slotKind } from '../../targets.ts'
import { isRouted } from '../../settings.ts'
import { needsYou } from '../../views.ts'
import { assertionResults, closeCauses, closeOutcomes, runAssertions, runOutcomes, runState } from '../../runs.ts'
import {
	checkWork,
	earlierRunnerText,
	failCauses,
	strandedText,
	workDetail,
	workService,
	workTypes,
	workUsage,
} from '../../work.ts'
import { stopWorkDialog } from '../actions.ts'
import { button } from '../components/button.ts'
import { linkLabel } from './settings.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { facts } from '../components/facts.ts'
import { textArea, textInput } from '../components/field.ts'
import { fold } from '../components/fold.ts'
import { sectionHeading } from '../components/frame.ts'
import { testSteps } from '../components/test-steps.ts'
import { testAssertions } from '../../contracts.ts'
import { notice } from '../components/notice.ts'
import { heading } from '../components/page-heading.ts'
import { statusMark } from '../components/status-mark.ts'
import { ago, clock, costText, duration, html, plural, shortId, time, words } from '../html.ts'
import { heldToken } from '../../work-claims.ts'
import { choiceRow, setupRow } from '../forms.ts'
import { replyField, workFormOf } from '../work-forms.ts'

export type WorkPageState = {
	status: number
	error: string | null
	field: string | null
	reasons: string[]
	values: Record<string, string>
	confirmFail: boolean
	notKept: boolean
}

export function emptyWorkState(): WorkPageState {
	return { status: 200, error: null, field: null, reasons: [], values: {}, confirmFail: false, notKept: false }
}

export const failLabels: Record<(typeof failCauses)[number], string> = {
	agent_unavailable: 'No agent available',
	tool_unavailable: 'No tool available',
	resource_unavailable: 'No resource available',
	refused: 'Refused',
	deadline: 'Deadline passed',
}

const terminalLooks: Record<string, [string, string]> = {
	result: ['completed', 'Finished'],
	failed: ['failed', 'Failed'],
	expired: ['not_run', 'Expired'],
	cancelled: ['stopped', 'Stopped'],
}

function look(detail: WorkDetail): [string, string] {
	if (detail.state === 'claimed') return ['running', 'Taken']
	if (detail.state !== 'requested') return terminalLooks[detail.state]
	if (detail.runner?.state === 'stranded') return ['blocking', 'Stranded']
	if (detail.route?.consumer === 'human') return ['blocking', 'Waits for a person']
	return ['queued', 'Requested']
}

export function workMark(detail: WorkDetail) {
	const [state, label] = look(detail)
	return statusMark({ state, label })
}

export function waitsForPerson(detail: WorkDetail) {
	return look(detail)[0] === 'blocking'
}

export function isOracleWork(type: string) {
	return workService(type) === 'oracle'
}

type ShownRoute = NonNullable<WorkDetail['route']>

function routeName(route: ShownRoute) {
	if (route.consumer === 'session') return 'host session'
	const name = route.harness ?? route.name
	return `${route.consumer}${name ? ` (${name})` : ''}`
}

export function routeText(route: WorkDetail['route']) {
	return route ? `route: ${routeName(route)}` : 'Core owns this work'
}

function expiresIn(detail: WorkDetail, now: number) {
	return Date.parse(detail.claim!.expiresAt) - now
}

export function expiresSoon(detail: WorkDetail, now: number) {
	return Boolean(detail.claim) && expiresIn(detail, now) < (detail.claim!.claimSeconds * 1000) / 4
}

export function claimWords(detail: WorkDetail, now: number) {
	const last = detail.lastReport ?? detail.claim!.claimedAt
	return [
		`last report ${duration(Math.max(0, now - Date.parse(last)))} ago`,
		`expires in ${duration(Math.max(0, expiresIn(detail, now)))}`,
		...(expiresSoon(detail, now) ? ['expires soon'] : []),
	]
}

function routeSentence(route: ShownRoute) {
	if (route.consumer === 'human') return 'This work waits for a person.'
	const where = {
		builtin: `the built-in agent (${route.harness})`,
		external: `the external consumer ${route.name}`,
		session: 'the host session',
		human: '',
	}[route.consumer]
	return `The route sends this work to ${where}. You can still take it.`
}

function deadlineOf(detail: WorkDetail) {
	const { deadlineSeconds, requestedAt } = detail.work
	if (deadlineSeconds === null) return false
	const at = new Date(Date.parse(requestedAt) + deadlineSeconds * 1000).toISOString()
	return time(at, clock(at))
}

function workFacts(detail: WorkDetail, now: number) {
	const { work, claim } = detail
	return facts({
		rows: [
			['Work ID', work.workId],
			['State', workMark(detail)],
			['Route', detail.route ? routeName(detail.route) : 'Core owns this work'],
			['Requested', html`${work.requestedBy}, ${ago(work.requestedAt, now)}`],
			['Claims', detail.attempt ? String(detail.attempt) : false],
			['Attempts used', `${detail.spent} of ${detail.attemptLimit}`],
			['Deadline', deadlineOf(detail)],
			[
				'Taken by',
				claim
					? html`${claim.consumer} (${claim.kind}), until ${time(claim.expiresAt, clock(claim.expiresAt))}`
					: false,
			],
			['Last report', claim ? (detail.lastReport ? ago(detail.lastReport, now) : 'None yet') : false],
			[
				'Host session',
				detail.hostSession
					? html`<b>${detail.hostSession.state}</b>.
							<span class="e84-lower">${detail.hostSession.text}</span>`
					: false,
			],
			[
				'Requested by a link',
				detail.link
					? html`<b>${linkLabel(detail.link.link)}</b>.
							<span class="e84-lower"
								>A link in <a href="/settings/services">Settings › Services</a> requested this work when
								its trigger was recorded. Nobody asked for it.</span
							>`
					: false,
			],
			[
				'Caused by',
				work.cause
					? html`<a href="/work/${work.cause}" title="${work.cause}">${shortId(work.cause)}</a>`
					: false,
			],
		],
	})
}

function codeBlock(label: string, text: string) {
	return html`<div class="e84-code">
		<div class="e84-code__bar"><span>${label}</span></div>
		<pre class="e84-code__pre" tabindex="0">${text}</pre>
	</div>`
}

function jsonBlock(label: string, value: unknown) {
	return codeBlock(label, JSON.stringify(value, null, 2))
}

function panel(id: string, title: string, body: Html, waitsOnYou = false) {
	return html`<section
		class="e84-frame e84-frame--single e84-frame--titled${waitsOnYou ? ' e84-frame--hot' : ''}"
		aria-labelledby="${id}"
	>
		<h2 class="e84-frame__title" id="${id}">${title}</h2>
		${body}
	</section>`
}

function reasonList(reasons: string[]) {
	return html`<ul class="e84-work__reasons e84-lower">
		${reasons.map((reason) => html`<li>${reason}</li>`)}
	</ul>`
}

type Look = 'primary' | 'unblocks' | 'quiet' | 'outline'

function choice(n: number, label: string, attrs: Record<string, string | boolean>, look: Look = 'outline') {
	return button({
		label,
		keyName: n,
		keySpoken: false,
		emphasis: look === 'primary' || look === 'unblocks' ? look : undefined,
		quiet: look === 'quiet',
		attrs: { ...attrs, 'data-option': true, 'aria-label': `${n}: ${label}` },
	})
}

function csrfField(context: Context) {
	return html`<input type="hidden" name="csrf" value="${context.csrf}" />`
}

function claimFields(context: Context, detail: WorkDetail) {
	return html`${csrfField(context)}<input type="hidden" name="claim" value="${detail.claim!.attempt}" />`
}

function errorLine(state: WorkPageState) {
	if (!state.error) return ''
	return html`<p class="e84-field__error" role="alert" ${state.field ? html`data-field="${state.field}"` : ''}>
		${state.error}
	</p>`
}

function stopChoice(n: number) {
	return choice(n, 'Stop this work…', { type: 'button', 'data-act': 'stop-work' }, 'quiet')
}

// A chat turn belongs to its chat. A person stops it here, and does not take it.
function turnMove(detail: WorkDetail) {
	const { chatId, requestId } = detail.work.input as { chatId: string; requestId: string }
	const open = detail.state === 'requested' || detail.state === 'claimed'
	return panel(
		'work-turn-h',
		'Chat turn',
		html`<p>
				Core owns this work. A person does not take it.
				<a href="/chats/${chatId}/messages/${requestId}">Open turn ${requestId} in its chat</a>
			</p>
			${open ? html`<div class="e84-actions" data-choose>${stopChoice(1)}</div>` : outcome(detail)}`
	)
}

function oracleHref(store: Store, detail: WorkDetail) {
	if (detail.work.type === 'oracle.permit') return '/permissions'
	const item = needsYou(store).items.find((each) => each.workId === detail.work.workId)
	if (!item) return '/'
	return item.kind === 'permission' ? '/permissions' : `/?item=${encodeURIComponent(item.key)}`
}

function oracleMove(store: Store, detail: WorkDetail) {
	if (detail.state === 'result') {
		const usage = workUsage(store, detail.work.workId)
		return panel(
			'work-outcome-h',
			'Decision',
			html`<p>${workMark(detail)}</p>
				${outcome(detail)}
				${facts({
					rows: [
						['Model', usage.observedModels?.join(', ') ?? false],
						[
							'Reported cost',
							usage.costUsd === undefined ? false : costText(usage.costUsd, usage.costPartial === true),
						],
					],
				})}`
		)
	}
	return notice({
		kind: 'info',
		content: html`<p>
			This work is a decision. Decide it in <a href="${oracleHref(store, detail)}">Needs you</a>. The decision
			takes the work.
		</p>`,
	})
}

function takeMove(context: Context, detail: WorkDetail) {
	const route = detail.route!
	const you = waitsForPerson(detail)
	return panel(
		'work-take-h',
		'Take this work',
		html`${detail.runner?.state === 'stranded' ? notice({ kind: 'warn', content: strandedText(detail.work.workId) }) : ''}
			<p>${routeSentence(route)}</p>
			<form method="post" action="/work/${detail.work.workId}/take" class="e84-form">
				${csrfField(context)}
				<div class="e84-actions" data-choose>
					${choice(1, 'Take this work', {}, you ? 'unblocks' : 'primary')} ${stopChoice(2)}
				</div>
			</form>`,
		you
	)
}

function takeOverMove(context: Context, detail: WorkDetail) {
	const claim = detail.claim!
	return panel(
		'work-take-h',
		'Take over',
		html`${notice({
				kind: 'info',
				content: html`<p>
					${claim.consumer} has this work. The claim ends ${time(claim.expiresAt, clock(claim.expiresAt))}.
				</p>`,
			})}
			<form method="post" action="/work/${detail.work.workId}/take" class="e84-form">
				${csrfField(context)}
				<input type="hidden" name="over" value="${claim.attempt}" />
				<div class="e84-actions" data-choose>
					${choice(1, 'Take over', {
						'data-ask-title': `Take over ${detail.work.workId}?`,
						'data-ask-text': `Take this work over from ${claim.consumer}? Their claim ends. Checkmate refuses what they write after this.`,
						'data-ask-yes': 'Take over',
					})}
					${stopChoice(2)}
				</div>
			</form>`
	)
}

function checkPanel(store: Store, detail: WorkDetail, types: WorkTypes) {
	const { workId, type } = detail.work
	const check = checkWork(store, workId, null, types)
	const result = !check.known
		? html`<p>This version has no completion check for ${type}. It cannot be finished here.</p>`
		: check.reasons.length
			? html`<p>The completion check still needs:</p>
					${reasonList(check.reasons)}`
			: html`<p>The completion check passes now.</p>`
	return panel(
		'work-finish-check-h',
		'To finish',
		html`${result} ${codeBlock('Claim shell', `export CHECKMATE_WORK="$(cat .checkmate/claims/${workId})"`)}
			<p class="e84-note">Commands in that shell record under this work.</p>`
	)
}

function reportForm(context: Context, detail: WorkDetail, state: WorkPageState, now: number, n: number) {
	return panel(
		'work-report-h',
		'Report progress',
		html`${
				expiresSoon(detail, now)
					? notice({
							kind: 'warn',
							content: `The claim ends ${duration(Math.max(0, expiresIn(detail, now)))} from now. Report to renew it.`,
						})
					: ''
			}
			<form method="post" action="/work/${detail.work.workId}/report" class="e84-form">
				${claimFields(context, detail)}
				<input type="hidden" name="seq" value="${detail.nextSeq}" />
				<div class="e84-setup">
					${setupRow({ id: 'work-report-text', label: 'What you are doing', control: textInput({ id: 'work-report-text', name: 'text', value: state.values.text ?? '', attrs: { maxlength: 500, autocomplete: 'off' } }), help: 'A report renews the claim.' })}
				</div>
				<div class="e84-actions" data-choose>${choice(n, 'Report', {})}</div>
			</form>`
	)
}

function choiceField(each: WorkField, state: WorkPageState) {
	return selectField({
		id: `work-finish-${each.name}`,
		name: each.name,
		label: each.label,
		options: [['', 'Not given'], ...each.choices!.map((value): [string, string] => [value, words(value)])],
		chosen: state.values[each.name] ?? '',
		help: each.help,
	})
}

function formFields(form: WorkForm | null, state: WorkPageState) {
	const fields: WorkField[] = form ? form.fields : [replyField]
	return fields.map((each) =>
		each.choices
			? choiceField(each, state)
			: each.oneLine
				? setupRow({
						id: `work-finish-${each.name}`,
						label: each.label,
						control: textInput({
							id: `work-finish-${each.name}`,
							name: each.name,
							value: state.values[each.name] ?? '',
							attrs: { autocomplete: 'off' },
						}),
						help: each.help,
					})
				: setupRow({
						id: `work-finish-${each.name}`,
						label: each.label,
						control: textArea({
							id: `work-finish-${each.name}`,
							name: each.name,
							rows: form ? 3 : 6,
							value: state.values[each.name] ?? '',
							attrs: { autocomplete: 'off' },
						}),
						help: each.help,
						stack: true,
					})
	)
}

function finishAsk(workId: string) {
	return {
		'data-ask-title': `Finish ${workId}?`,
		'data-ask-text': 'Checkmate runs the completion check. When the check passes, the work ends with your reply.',
		'data-ask-yes': 'Finish work',
	}
}

function finishForm(store: Store, context: Context, detail: WorkDetail, state: WorkPageState, n: number) {
	const { workId, type } = detail.work
	const form = workFormOf(type)
	const intro = form
		? html`<ol class="e84-steps">
				${form.steps(detail.work, store).map((step) => html`<li>${step}</li>`)}
			</ol>`
		: html`<p class="e84-lower">
				Checkmate has no form for ${type} yet. Do the work with the CLI under the claim. Then give the reply
				that its completion check asks for.
			</p>`
	const fields = formFields(form, state)
	return panel(
		'work-finish-h',
		'Finish',
		html`${intro}
			${
				state.reasons.length
					? notice({
							kind: 'fail',
							content: html`<div>
								<p>The completion check refused the finish. The claim stays yours.</p>
								${reasonList(state.reasons)}
							</div>`,
						})
					: ''
			}
			<form method="post" action="/work/${workId}/finish" class="e84-form">
				${claimFields(context, detail)} ${fields.length ? html`<div class="e84-setup">${fields}</div>` : ''}
				<div class="e84-actions" data-choose>${choice(n, 'Finish work', finishAsk(workId), 'primary')}</div>
			</form>`
	)
}

function causeSelect(state: WorkPageState) {
	return selectField({
		id: 'work-fail-cause',
		name: 'cause',
		label: 'Cause',
		options: failCauses.map((cause): Option => [cause, failLabels[cause]]),
		chosen: state.values.cause || 'refused',
	})
}

function failSummary(workId: string) {
	return `Checkmate records that ${workId} failed, with this cause and these reasons. The work ends.`
}

function failConfirm(context: Context, detail: WorkDetail, state: WorkPageState, n: number) {
	const { workId } = detail.work
	const cause = state.values.cause as (typeof failCauses)[number]
	return html`<form method="post" action="/work/${workId}/fail" class="e84-form">
		${claimFields(context, detail)}
		<input type="hidden" name="cause" value="${cause}" />
		<input type="hidden" name="reasons" value="${state.values.reasons ?? ''}" />
		<div class="e84-form__confirm">
			<p class="e84-field__label">Confirm</p>
			<p>${failSummary(workId)}</p>
			<p>${statusMark({ state: 'failed', label: failLabels[cause] })}</p>
			<blockquote>${state.values.reasons ?? ''}</blockquote>
		</div>
		<div class="e84-actions" data-choose>
			${choice(n, 'Fail work', { name: 'confirmed', value: '1' }, 'primary')}
			${button({ label: 'Back', attrs: { name: 'back', value: '1', formnovalidate: true } })}
		</div>
	</form>`
}

function failChoose(context: Context, detail: WorkDetail, state: WorkPageState, n: number) {
	const { workId } = detail.work
	return html`<form method="post" action="/work/${workId}/fail" class="e84-form" data-verdict-form>
		${claimFields(context, detail)}
		<div class="e84-setup">
			${causeSelect(state)}
			${setupRow({ id: 'work-fail-reasons', label: 'Reason', control: textArea({ id: 'work-fail-reasons', name: 'reasons', rows: 3, value: state.values.reasons ?? '', attrs: { required: true, 'data-rationale': true, 'data-missing': 'Write at least one reason.' } }), help: 'Write one reason on each line. Give 1 to 10 reasons.', stack: true })}
		</div>
		<div class="e84-form__confirm" data-confirm hidden>
			<p class="e84-field__label">Confirm</p>
			<p data-confirm-summary></p>
		</div>
		<div class="e84-actions" data-choose>
			${choice(n, 'Fail work…', {
				name: 'verdict',
				value: 'fail',
				'data-needs-rationale': true,
				'data-confirm-label': 'Fail work',
				'data-summary': failSummary(workId),
			})}
		</div>
		<div class="e84-actions" data-choose data-confirm-buttons hidden>
			${choice(n, 'Fail work', { name: 'confirmed', value: '1', 'data-confirm-submit': true }, 'primary')}
			${button({ label: 'Back', attrs: { type: 'button', 'data-confirm-back': true } })}
		</div>
	</form>`
}

function failForm(context: Context, detail: WorkDetail, state: WorkPageState, n: number) {
	return panel(
		'work-fail-h',
		'Fail',
		state.confirmFail ? failConfirm(context, detail, state, n) : failChoose(context, detail, state, n)
	)
}

function releaseForm(context: Context, detail: WorkDetail, state: WorkPageState, n: number) {
	const { workId } = detail.work
	return panel(
		'work-release-h',
		'Give this work back',
		html`<form method="post" action="/work/${workId}/release" class="e84-form">
			${claimFields(context, detail)}
			<div class="e84-setup">
				${setupRow({ id: 'work-release-reason', label: 'Reason (optional)', control: textInput({ id: 'work-release-reason', name: 'reason', value: state.values.reason ?? '', attrs: { maxlength: 500, autocomplete: 'off' } }), help: 'The work waits for a consumer again.' })}
			</div>
			<div class="e84-actions" data-choose>${choice(n, 'Give back', {}, 'quiet')} ${stopChoice(n + 1)}</div>
		</form>`
	)
}

function earlierRunnerNotice(detail: WorkDetail) {
	return notice({
		kind: 'warn',
		content: `${earlierRunnerText(detail.work.workId, detail.earlierRunner!)} Do not act on the target yet. You can finish after it ends.`,
	})
}

type Option = [value: string, text: string]

function selectField(spec: {
	id: string
	name: string
	label: string
	options: Option[]
	chosen: string
	help?: string
}) {
	return setupRow({
		id: spec.id,
		label: spec.label,
		control: html`<select id="${spec.id}" name="${spec.name}">
			${spec.options.map(
				([value, text]) =>
					html`<option value="${value}" ${value === spec.chosen ? html`selected` : ''}>${text}</option>`
			)}
		</select>`,
		help: spec.help,
	})
}

export const testFieldNames = [
	'checkAssertion',
	'checkObserved',
	'checkAbsent',
	'checkResult',
	'checkRequest',
	'checkReason',
	'checkEvidence',
	'closeTest',
	'closeOutcome',
	'closeReason',
	'closeCause',
	'closeEvidence',
]

function runTests(store: Store, detail: WorkDetail) {
	const { runId } = detail.work.input as WorkQaExecute
	const run = runState(store, runId)
	const outcomes = runOutcomes(store, runId)
	const results = runAssertions(store, runId)
	const tests = run.plan.tests
		.filter((test) => run.request.selectedTestIds.includes(test.id))
		.map((test) => ({
			...test,
			outcome: outcomes.get(test.id),
			checks: testAssertions(test),
			results: testAssertions(test).map((assertion) => results.get(`${test.id}.${assertion.id}`)),
		}))
	return { runId, finished: run.finished, tests }
}

type RunTests = ReturnType<typeof runTests>
type RunTest = RunTests['tests'][number]

function resultCellOf(row: RunTest['results'][number]) {
	if (!row) return statusMark({ state: 'queued', label: 'No result' })
	return html`${statusMark({ state: row.result })}
	${row.observed === null ? '' : html`<p class="e84-note">Observed: <code>${row.observed}</code></p>`}
	${row.reason ? html`<p class="e84-note">${row.reason}</p>` : ''}`
}

function testMark(test: RunTest) {
	if (test.outcome) return statusMark({ state: test.outcome.outcome })
	return test.results.some(Boolean)
		? statusMark({ state: 'running' })
		: statusMark({ state: 'queued', label: 'Waiting' })
}

function testFold(workId: string, test: RunTest) {
	const rows = test.checks.map((assertion, index) =>
		tableRow({
			cells: [
				{
					content: `${test.id}.${assertion.stepId ? `${assertion.stepId}.` : ''}${assertion.id}`,
					attrs: { class: 'e84-nowrap' },
				},
				{
					content: assertion.expected ?? 'None',
					attrs: { class: assertion.expected ? 'e84-lower' : 'e84-muted' },
				},
				html`${assertion.check}
				${assertion.observe ? html`<p class="e84-note">Observe: ${assertion.observe}</p>` : ''}`,
				resultCellOf(test.results[index]),
			],
		})
	)
	return fold({
		key: `work-test:${workId}:${test.id}`,
		title: html`${testMark(test)} ${test.id} · ${test.title}`,
		open: !test.outcome,
		body: html`${testSteps({
			testId: test.id,
			body: test.body,
			steps: test.steps?.map(({ assertions: _assertions, ...step }) => step),
			assertions: [],
		})}
		${test.outcome?.reason ? html`<p class="e84-prose">Reason: ${test.outcome.reason}</p>` : ''}
		${
			rows.length
				? dataTable({
						columns: ['Assertion', 'Expected', 'Check', 'Result'],
						rows,
						scroll: true,
						attrs: { 'aria-label': `Assertions of ${test.id}` },
					})
				: html`<p>This test has no assertions.</p>`
		}`,
	})
}

function testsPanel(detail: WorkDetail, run: RunTests) {
	const closed = run.tests.filter((test) => test.outcome).length
	return panel(
		'work-tests-h',
		`Tests of ${run.runId}`,
		html`<p>${closed} of ${run.tests.length} tests closed. <a href="/runs/${run.runId}">Open ${run.runId}</a></p>
			<div class="e84-work__tests">${run.tests.map((test) => testFold(detail.work.workId, test))}</div>`
	)
}

function openTests(run: RunTests) {
	return run.tests.filter((test) => !test.outcome)
}

function checkForm(context: Context, detail: WorkDetail, state: WorkPageState, run: RunTests, n: number) {
	const tests = openTests(run)
	const options = tests.flatMap((test) =>
		test.checks.map((assertion): Option => {
			const reference = `${test.id}.${assertion.id}`
			return [reference, `${reference} · ${assertion.observe ?? assertion.check}`]
		})
	)
	const values = state.values
	const requests = tests.some((test) => test.checks.some((assertion) => assertion.request))
	return panel(
		'work-check-h',
		'Record a check',
		html`<form method="post" action="/work/${detail.work.workId}/check" class="e84-form">
			${claimFields(context, detail)}
			<div class="e84-setup">
				${selectField({ id: 'work-check-assertion', name: 'checkAssertion', label: 'Assertion', options, chosen: values.checkAssertion ?? '' })}
				${setupRow({ id: 'work-check-observed', label: 'Observed value', control: textInput({ id: 'work-check-observed', name: 'checkObserved', value: values.checkObserved ?? '', attrs: { autocomplete: 'off' } }), help: 'Give only the value that you saw. Checkmate compares it with the expected value.' })}
				${choiceRow(
					html`<label class="e84-check"
						><input
							type="checkbox"
							name="checkAbsent"
							value="1"
							${values.checkAbsent ? html`checked` : ''}
						/><span class="e84-check__box" aria-hidden="true"></span>The value is absent</label
					>`
				)}
				${selectField({
					id: 'work-check-result',
					name: 'checkResult',
					label: 'Result',
					options: [
						['', 'From the expected value'],
						...assertionResults.map((value): Option => [value, words(value)]),
					],
					chosen: values.checkResult ?? '',
					help: 'Choose a result for an assertion with no expected value. Choose not checked when you did not see the value.',
				})}
				${requests ? setupRow({ id: 'work-check-request', label: 'Request', control: textInput({ id: 'work-check-request', name: 'checkRequest', value: values.checkRequest ?? '', attrs: { autocomplete: 'off' } }), help: 'Give the request that you sent, for example GET /quote. Only for an assertion that names a request.' }) : ''}
				${setupRow({ id: 'work-check-reason', label: 'Reason', control: textInput({ id: 'work-check-reason', name: 'checkReason', value: values.checkReason ?? '', attrs: { autocomplete: 'off' } }), help: 'Necessary for inconclusive, for not checked, and for a correction of an earlier result.' })}
				${setupRow({ id: 'work-check-evidence', label: 'Evidence', control: textArea({ id: 'work-check-evidence', name: 'checkEvidence', rows: 3, value: values.checkEvidence ?? '', attrs: { autocomplete: 'off' } }), help: 'Paste what you saw: the page text, the response, or the tool output. A result other than not checked needs it.', stack: true })}
			</div>
			<div class="e84-actions" data-choose>${choice(n, 'Record check', {})}</div>
		</form>`
	)
}

function closeAsk(workId: string) {
	return {
		'data-ask-title': `Close the test of ${workId}?`,
		'data-ask-text': 'Checkmate records the outcome of the test. A test outcome is final.',
		'data-ask-yes': 'Close test',
	}
}

function closeForm(context: Context, detail: WorkDetail, state: WorkPageState, run: RunTests, n: number) {
	const values = state.values
	return panel(
		'work-close-h',
		'Close a test',
		html`<form method="post" action="/work/${detail.work.workId}/close" class="e84-form">
			${claimFields(context, detail)}
			<div class="e84-setup">
				${selectField({
					id: 'work-close-test',
					name: 'closeTest',
					label: 'Test',
					options: openTests(run).map((test): Option => [test.id, `${test.id} · ${test.title}`]),
					chosen: values.closeTest ?? '',
				})}
				${selectField({
					id: 'work-close-outcome',
					name: 'closeOutcome',
					label: 'Outcome',
					options: [['', 'From the checks'], ...closeOutcomes.map((value): Option => [value, words(value)])],
					chosen: values.closeOutcome ?? '',
					help: 'The checks give passed, failed, or inconclusive. Choose another outcome only when the test could not run.',
				})}
				${setupRow({ id: 'work-close-reason', label: 'Reason', control: textInput({ id: 'work-close-reason', name: 'closeReason', value: values.closeReason ?? '', attrs: { autocomplete: 'off' } }), help: 'Necessary for error, blocked, and not run.' })}
				${selectField({
					id: 'work-close-cause',
					name: 'closeCause',
					label: 'Cause',
					options: [['', 'None'], ...closeCauses.map((value): Option => [value, words(value)])],
					chosen: values.closeCause ?? '',
					help: 'Only for not run: the deadline is used up.',
				})}
				${setupRow({ id: 'work-close-evidence', label: 'Tool output', control: textArea({ id: 'work-close-evidence', name: 'closeEvidence', rows: 3, value: values.closeEvidence ?? '', attrs: { autocomplete: 'off' } }), help: 'Only for error: paste the output of the failed tool.', stack: true })}
			</div>
			<div class="e84-actions" data-choose>${choice(n, 'Close test', closeAsk(detail.work.workId))}</div>
		</form>`
	)
}

function ownMove(store: Store, context: Context, detail: WorkDetail, state: WorkPageState, types: WorkTypes) {
	const now = Date.now()
	const waits = detail.earlierRunner !== null
	const run = detail.work.type === 'qa.execute' ? runTests(store, detail) : null
	const forms = run !== null && !waits && !run.finished && run.tests.some((test) => !test.outcome)
	const n = forms ? 3 : 1
	return html`${waits ? earlierRunnerNotice(detail) : ''} ${checkPanel(store, detail, types)}
	${run ? testsPanel(detail, run) : ''}
	${forms && run ? html`${checkForm(context, detail, state, run, 1)} ${closeForm(context, detail, state, run, 2)}` : ''}
	${reportForm(context, detail, state, now, n)} ${waits ? '' : finishForm(store, context, detail, state, n + 1)}
	${failForm(context, detail, state, n + 2)} ${releaseForm(context, detail, state, n + 3)}`
}

function terminalEvent(detail: WorkDetail) {
	return detail.events.find((event) => terminalLooks[event.step])
}

function outcome(detail: WorkDetail) {
	const event = terminalEvent(detail)
	if (!event) return html`<p>The work has expired. Checkmate records the expiry at the next check.</p>`
	const { step, who, detail: data } = event
	const at = time(event.at, clock(event.at))
	if (step === 'result')
		return html`<p>Finished by ${who}, ${at}.</p>
			${jsonBlock('Reply', { reply: data.reply, completed: data.completed })}`
	if (step === 'failed')
		return html`<p>
				${who} failed this work, ${at}:
				${failLabels[data.cause as keyof typeof failLabels] ?? String(data.cause)}.
			</p>
			${reasonList(data.reasons as string[])}`
	if (step === 'expired')
		return html`<p>
			${data.limit === 'deadline' ? 'The deadline passed' : 'The claim ended, and no attempt was left'}, ${at}.
		</p>`
	return html`<p>Stopped by ${who}, ${at}: <span class="e84-lower">${data.reason}</span></p>`
}

function outcomeMove(detail: WorkDetail) {
	return panel(
		'work-outcome-h',
		'Outcome',
		html`<p>${workMark(detail)}</p>
			${outcome(detail)}`
	)
}

function move(store: Store, context: Context, detail: WorkDetail, state: WorkPageState, types: WorkTypes) {
	const { type, workId } = detail.work
	if (isOracleWork(type)) return oracleMove(store, detail)
	if (type === 'assistant.turn') return turnMove(detail)
	if (!isRouted(type)) return notice({ kind: 'info', content: 'Core owns this work. A person does not take it.' })
	if (detail.state === 'requested') return takeMove(context, detail)
	if (detail.state !== 'claimed') return outcomeMove(detail)
	const token = heldToken(store, store.workspace, workId, context.actor)
	if (!token) return takeOverMove(context, detail)
	return ownMove(store, context, detail, state, types)
}

function items(detail: Record<string, unknown>) {
	const list = (detail.items as Array<Record<string, unknown>>) ?? []
	if (!list.length) return 'renewed the claim'
	return list
		.map((item) => {
			if (item.kind === 'step') return `step ${item.step} ${item.status}`
			if (item.kind === 'activity') return String(item.text)
			if (item.kind === 'process') return `process ${item.pid}`
			return 'usage'
		})
		.join('; ')
}

function requeuedWords(detail: Record<string, unknown>) {
	if (detail.cause === 'taken_over') return `taken over by ${detail.by}`
	if (detail.cause === 'released') return `given back by ${detail.by}${detail.reason ? `: ${detail.reason}` : ''}`
	return 'claim expired'
}

function eventDetail(event: WorkEvent) {
	const detail = event.detail
	if (event.step === 'claimed') return `${detail.kind}, until ${clock(detail.expiresAt as string)}`
	if (event.step === 'progress') return items(detail)
	if (event.step === 'requeued') return requeuedWords(detail)
	if (event.step === 'result') return 'the completion check passed'
	if (event.step === 'failed')
		return `${failLabels[detail.cause as keyof typeof failLabels] ?? detail.cause}: ${(detail.reasons as string[])[0]}`
	if (event.step === 'expired') return detail.limit === 'deadline' ? 'deadline passed' : 'claim expired'
	if (event.step === 'cancelled') return String(detail.reason)
	if (event.step === 'wait_ended') return 'the wait ended'
	if (event.step === 'lease') return leaseEventWords(detail)
	return ''
}

const leaseLooks: Record<LeaseState, [string, string]> = {
	granted: ['running', 'Granted'],
	waiting: ['queued', 'Waiting'],
	released: ['not_run', 'Released'],
	refused: ['rejected', 'Refused'],
}

// A lease that its work gave back can still hold its resource: a fence, a prepare, or a cleanup.
export function leaseMark(state: LeaseState, hold: string | null = null) {
	const [look, label] = state === 'released' && hold ? ['waiting', 'Held'] : leaseLooks[state]
	return statusMark({ state: look, label })
}

export function resourceWords(item: { kind: string; resourceId: string | null }) {
	if (item.kind === slotKind) return 'slot'
	return item.resourceId ? `${item.kind} ${item.resourceId}` : item.kind
}

export function unitWords(units: Array<{ kind: string; count: number }>) {
	return units.map((unit) => plural(unit.count, unit.kind)).join(', ')
}

const causeWords: Record<string, string> = {
	result: 'the work finished',
	failed: 'the work failed',
	cancelled: 'the work was stopped',
	expired: 'the claim expired',
	requeued: 'the claim was given back or taken over',
	released: 'the consumer gave it back',
	need_changed: 'the work asked for other resources',
	prepare_failed: 'the prepare command failed',
}

export function causeText(cause: string) {
	return causeWords[cause] ?? cause
}

function leaseTimes(item: ShownLease) {
	const parts = [
		item.requestedAt ? html`asked ${time(item.requestedAt, clock(item.requestedAt))}` : null,
		item.grantedAt ? html`granted ${time(item.grantedAt, clock(item.grantedAt))}` : null,
		item.limitAt ? html`limit ${time(item.limitAt, clock(item.limitAt))}` : null,
		item.endedAt ? html`ended ${time(item.endedAt, clock(item.endedAt))}` : null,
	].filter((part) => part !== null)
	return html`${parts.map((part, index) => (index ? html` · ${part}` : part))}`
}

// The hold text of a lease, with a link to the factory.prepare work that the hold waits for.
export function holdWithLink(text: string, prepareWork: string | null) {
	const at = prepareWork ? text.indexOf(prepareWork) : -1
	if (!prepareWork || at < 0) return html`${text}`
	return html`${text.slice(0, at)}<a href="/work/${prepareWork}">${prepareWork}</a
		>${text.slice(at + prepareWork.length)}`
}

function leaseNote(item: ReturnType<typeof workLeases>[number], board: LeaseBoard) {
	if (item.state === 'waiting') {
		const waits = board.waiting.find((each) => each.workId === item.workId && each.claim === item.claim)
		return waits?.waitsFor.length
			? html`${waits.waitsFor.map((line) => html`<p class="e84-lower">${line}</p>`)}`
			: ''
	}
	const cause = item.cause && !item.hold ? html`<p class="e84-lower">Released: ${causeText(item.cause)}.</p>` : ''
	return html`${cause}${item.reasons.map((reason) => html`<p class="e84-lower">${reason}</p>`)}${
		item.hold && (item.state !== 'granted' || item.prepareWork)
			? html`<p class="e84-lower">${holdWithLink(item.hold, item.prepareWork)}</p>`
			: ''
	}`
}

function leasesSection(store: Store, workId: string) {
	const items = workLeases(store, workId)
	if (!items.length) return ''
	const board = leaseBoard(store)
	return html`<section class="e84-sec" aria-labelledby="work-leases-h">
		${sectionHeading({ title: 'Leases', count: items.length, id: 'work-leases-h' })}
		${dataTable({
			columns: ['State', 'Resource', 'Claim', 'Times', 'Why'],
			rows: items.map((item) =>
				tableRow({
					attrs: { 'data-key': `lease:${item.leaseId}` },
					cells: [
						leaseMark(item.state, item.hold),
						html`${resourceWords(item)}
							<span class="e84-muted">of ${item.targetId}/${item.instanceId}</span>`,
						{ content: String(item.claim), attrs: { class: 'e84-nowrap' } },
						{ content: leaseTimes(item), attrs: { class: 'e84-muted' } },
						leaseNote(item, board),
					],
				})
			),
			scroll: true,
			attrs: { 'aria-label': 'Leases of this work' },
		})}
	</section>`
}

function leaseEventWords(detail: Record<string, unknown>) {
	const count = Array.isArray(detail.leases) ? detail.leases.length : 0
	const limit = typeof detail.limitAt === 'string' ? `, until ${clock(detail.limitAt)}` : ''
	return `${plural(count, 'lease')} granted${limit}`
}

function eventsTable(detail: WorkDetail) {
	return dataTable({
		columns: ['Time', 'Step', 'Who', 'Detail'],
		rows: detail.events.map((event) =>
			tableRow({
				cells: [
					{ content: time(event.at, clock(event.at)), attrs: { class: 'e84-nowrap' } },
					event.step,
					event.who ?? 'Checkmate',
					{ content: eventDetail(event), attrs: { class: 'e84-muted e84-lower' } },
				],
			})
		),
		scroll: true,
		attrs: { 'aria-label': 'Events of this work' },
	})
}

export function workPage(
	store: Store,
	context: Context,
	workId: string,
	state = emptyWorkState(),
	types: WorkTypes = workTypes
): Page {
	const detail = workDetail(store, workId)
	const { work } = detail
	const title = `${work.type} · ${work.subject}`
	const routed = isRouted(work.type) && !isOracleWork(work.type)
	const stoppable =
		(routed || work.type === 'assistant.turn') && (detail.state === 'requested' || detail.state === 'claimed')
	const crumbs: Array<[string, string | null]> = [
		['Activity', '/activity'],
		[title, null],
	]
	return {
		title,
		frame: title,
		section: 'activity',
		subjects: [`work:${workId}`, leasesSubject],
		status: state.status,
		crumbs,
		body: html`${heading({ title, crumbs })}
			<div data-region="work-facts">
				${
					state.notKept
						? notice({
								kind: 'fail',
								content: `Checkmate recorded your claim, but it could not keep the claim token in .checkmate/claims/${workId}. Take the work over to get a new token.`,
							})
						: ''
				}
				${workFacts(detail, Date.now())}
				${fold({ key: `work-input:${workId}`, title: 'Input', body: jsonBlock('Input', work.input) })}
			</div>
			<div data-region="work-leases">${leasesSection(store, workId)}</div>
			<div data-region="work-move" data-stale-message="${workId} changed. Review it before you send.">
				<div class="e84-stack">
					<div data-stale-slot></div>
					${errorLine(state)} ${move(store, context, detail, state, types)}
				</div>
			</div>
			<div data-region="work-dialogs">${stoppable ? stopWorkDialog(context, workId, title) : ''}</div>
			<section class="e84-sec" aria-labelledby="work-events-h" data-region="work-events">
				${sectionHeading({ title: 'Events', count: detail.events.length, id: 'work-events-h' })}
				${eventsTable(detail)}
			</section>`,
	}
}
