import type { Store } from '../../store.ts'
import type { Route } from '../../settings.ts'
import type { WorkDetail, WorkEvent, WorkTypes } from '../../work.ts'
import type { Context, Page } from '../layout.ts'
import type { WorkForm } from '../work-forms.ts'
import { isRouted } from '../../settings.ts'
import { needsYou } from '../../views.ts'
import {
	checkWork,
	earlierRunnerText,
	failCauses,
	strandedText,
	workDetail,
	workService,
	workTypes,
} from '../../work.ts'
import { stopWorkDialog } from '../actions.ts'
import { button } from '../components/button.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { facts } from '../components/facts.ts'
import { field, textArea, textInput } from '../components/field.ts'
import { fold } from '../components/fold.ts'
import { notice } from '../components/notice.ts'
import { heading } from '../components/page-heading.ts'
import { statusMark } from '../components/status-mark.ts'
import { ago, clock, duration, html, time } from '../html.ts'
import { heldToken } from '../work-claims.ts'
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
	return ['requested', 'Requested']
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

function routeName(route: Route) {
	const name = route.harness ?? route.name
	return `${route.consumer}${name ? ` (${name})` : ''}`
}

export function routeText(route: Route | null) {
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

function routeSentence(route: Route) {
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
			['State', workMark(detail)],
			['Route', detail.route ? routeName(detail.route) : 'Core owns this work'],
			['Requested', html`${work.requestedBy}, ${ago(work.requestedAt, now)}`],
			['Claims', detail.attempt ? String(detail.attempt) : false],
			['Attempts used', `${detail.spent} of ${work.attempts}`],
			['Deadline', deadlineOf(detail)],
			[
				'Taken by',
				claim
					? html`${claim.consumer} (${claim.kind}), until ${time(claim.expiresAt, clock(claim.expiresAt))}`
					: false,
			],
			['Last report', claim ? (detail.lastReport ? ago(detail.lastReport, now) : 'None yet') : false],
			['Caused by', work.cause ? html`<a href="/work/${work.cause}">${work.cause}</a>` : false],
		],
	})
}

function codeBlock(value: unknown) {
	return html`<pre class="sc-code">${JSON.stringify(value, null, 2)}</pre>`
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
	return html`<p class="sc-error" role="alert" ${state.field ? html`data-field="${state.field}"` : ''}>
		${state.error}
	</p>`
}

function stopChoice(n: number) {
	return choice(n, 'Stop this work…', { type: 'button', 'data-act': 'stop-work' }, 'quiet')
}

function oracleHref(store: Store, detail: WorkDetail) {
	if (detail.work.type === 'oracle.permit') return '/permissions'
	const item = needsYou(store).items.find((each) => each.workId === detail.work.workId)
	if (!item) return '/'
	return item.kind === 'permission' ? '/permissions' : `/?item=${encodeURIComponent(item.key)}`
}

function oracleMove(store: Store, detail: WorkDetail) {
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
	return html`<section class="sc-card" aria-labelledby="work-take-h">
		<h2 id="work-take-h">Take this work</h2>
		${detail.runner?.state === 'stranded' ? notice({ kind: 'warn', content: strandedText(detail.work.workId) }) : ''}
		<p>${routeSentence(route)}</p>
		<form method="post" action="/work/${detail.work.workId}/take" class="sc-form">
			${csrfField(context)}
			<div class="sc-row-btns" data-choose>
				${choice(1, 'Take this work', {}, you ? 'unblocks' : 'primary')} ${stopChoice(2)}
			</div>
		</form>
	</section>`
}

function takeOverMove(context: Context, detail: WorkDetail) {
	const claim = detail.claim!
	return html`<section class="sc-card" aria-labelledby="work-take-h">
		<h2 id="work-take-h">Take over</h2>
		${notice({
			kind: 'info',
			content: html`<p>
				${claim.consumer} has this work. The claim ends ${time(claim.expiresAt, clock(claim.expiresAt))}.
			</p>`,
		})}
		<form method="post" action="/work/${detail.work.workId}/take" class="sc-form">
			${csrfField(context)}
			<input type="hidden" name="over" value="${claim.attempt}" />
			<div class="sc-row-btns" data-choose>
				${choice(1, 'Take over', {
					'data-ask-title': `Take over ${detail.work.workId}?`,
					'data-ask-text': `Take this work over from ${claim.consumer}? Their claim ends. Checkmate refuses what they write after this.`,
					'data-ask-yes': 'Take over',
				})}
				${stopChoice(2)}
			</div>
		</form>
	</section>`
}

function checkPanel(store: Store, detail: WorkDetail, types: WorkTypes) {
	const { workId, type } = detail.work
	const check = checkWork(store, workId, null, types)
	const result = !check.known
		? html`<p>This version has no completion check for ${type}. It cannot be finished here.</p>`
		: check.reasons.length
			? html`<p>The completion check still needs:</p>
					<ul class="sc-steps">
						${check.reasons.map((reason) => html`<li>${reason}</li>`)}
					</ul>`
			: html`<p>The completion check passes now.</p>`
	return html`<section class="sc-card" aria-labelledby="work-finish-check-h">
		<h2 id="work-finish-check-h">To finish</h2>
		${result}
		<pre class="sc-code">export CHECKMATE_WORK="$(cat .checkmate/claims/${workId})"</pre>
		<p>Commands in that shell record under this work.</p>
	</section>`
}

function reportForm(context: Context, detail: WorkDetail, state: WorkPageState, now: number) {
	return html`<section class="sc-card" aria-labelledby="work-report-h">
		<h2 id="work-report-h">Report progress</h2>
		${
			expiresSoon(detail, now)
				? notice({
						kind: 'warn',
						content: `The claim ends ${duration(Math.max(0, expiresIn(detail, now)))} from now. Report to renew it.`,
					})
				: ''
		}
		<form method="post" action="/work/${detail.work.workId}/report" class="sc-form">
			${claimFields(context, detail)}
			<input type="hidden" name="seq" value="${detail.nextSeq}" />
			${field({ id: 'work-report-text', label: 'What you are doing', control: textInput({ id: 'work-report-text', name: 'text', value: state.values.text ?? '', attrs: { maxlength: 500, autocomplete: 'off' } }), help: 'A report renews the claim.' })}
			<div class="sc-row-btns" data-choose>${choice(1, 'Report', {})}</div>
		</form>
	</section>`
}

function formFields(form: WorkForm | null, state: WorkPageState) {
	const fields = form ? form.fields : [replyField]
	return fields.map((each) =>
		field({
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

function finishForm(context: Context, detail: WorkDetail, state: WorkPageState) {
	const { workId, type } = detail.work
	const form = workFormOf(type)
	const intro = form
		? html`<ol class="sc-steps">
				${form.steps.map((step) => html`<li>${step}</li>`)}
			</ol>`
		: html`<p>
				Checkmate has no form for ${type} yet. Do the work with the CLI under the claim. Then give the reply
				that its completion check asks for.
			</p>`
	return html`<section class="sc-card" aria-labelledby="work-finish-h">
		<h2 id="work-finish-h">Finish</h2>
		${intro}
		${
			state.reasons.length
				? notice({
						kind: 'fail',
						content: html`<div>
							<p>The completion check refused the finish. The claim stays yours.</p>
							<ul class="sc-steps">
								${state.reasons.map((reason) => html`<li>${reason}</li>`)}
							</ul>
						</div>`,
					})
				: ''
		}
		<form method="post" action="/work/${workId}/finish" class="sc-form">
			${claimFields(context, detail)} ${formFields(form, state)}
			<div class="sc-row-btns" data-choose>${choice(2, 'Finish work', finishAsk(workId), 'primary')}</div>
		</form>
	</section>`
}

function causeSelect(state: WorkPageState) {
	const chosen = state.values.cause || 'refused'
	return html`<div class="sc-field">
		<label class="sc-label" for="work-fail-cause">Cause</label>
		<select id="work-fail-cause" name="cause">
			${failCauses.map(
				(cause) =>
					html`<option value="${cause}" ${cause === chosen ? html`selected` : ''}>
						${failLabels[cause]}
					</option>`
			)}
		</select>
	</div>`
}

function failSummary(workId: string) {
	return `Checkmate records that ${workId} failed, with this cause and these reasons. The work ends.`
}

function failConfirm(context: Context, detail: WorkDetail, state: WorkPageState) {
	const { workId } = detail.work
	const cause = state.values.cause as (typeof failCauses)[number]
	return html`<form method="post" action="/work/${workId}/fail" class="sc-form">
		${claimFields(context, detail)}
		<input type="hidden" name="cause" value="${cause}" />
		<input type="hidden" name="reasons" value="${state.values.reasons ?? ''}" />
		<div class="confirm-box">
			<p class="sc-label">Confirm</p>
			<p>${failSummary(workId)}</p>
			<p>${failLabels[cause]}</p>
			<blockquote>${state.values.reasons ?? ''}</blockquote>
		</div>
		<div class="sc-row-btns" data-choose>
			${choice(3, 'Fail work', { name: 'confirmed', value: '1' }, 'primary')}
			${button({ label: 'Back', attrs: { name: 'back', value: '1', formnovalidate: true } })}
		</div>
	</form>`
}

function failChoose(context: Context, detail: WorkDetail, state: WorkPageState) {
	const { workId } = detail.work
	return html`<form method="post" action="/work/${workId}/fail" class="sc-form" data-verdict-form>
		${claimFields(context, detail)} ${causeSelect(state)}
		${field({ id: 'work-fail-reasons', label: 'Reason', control: textArea({ id: 'work-fail-reasons', name: 'reasons', rows: 3, value: state.values.reasons ?? '', attrs: { required: true, 'data-rationale': true, 'data-missing': 'Write at least one reason.' } }), help: 'Write one reason on each line. Give 1 to 10 reasons.' })}
		<div class="confirm-box" data-confirm hidden>
			<p class="sc-label">Confirm</p>
			<p data-confirm-summary></p>
		</div>
		<div class="sc-row-btns" data-choose>
			${choice(3, 'Fail work…', {
				name: 'verdict',
				value: 'fail',
				'data-needs-rationale': true,
				'data-confirm-label': 'Fail work',
				'data-summary': failSummary(workId),
			})}
		</div>
		<div class="sc-row-btns" data-choose data-confirm-buttons hidden>
			${choice(3, 'Fail work', { name: 'confirmed', value: '1', 'data-confirm-submit': true }, 'primary')}
			${button({ label: 'Back', attrs: { type: 'button', 'data-confirm-back': true } })}
		</div>
	</form>`
}

function failForm(context: Context, detail: WorkDetail, state: WorkPageState) {
	return html`<section class="sc-card" aria-labelledby="work-fail-h">
		<h2 id="work-fail-h">Fail</h2>
		${state.confirmFail ? failConfirm(context, detail, state) : failChoose(context, detail, state)}
	</section>`
}

function releaseForm(context: Context, detail: WorkDetail, state: WorkPageState) {
	const { workId } = detail.work
	return html`<section class="sc-card" aria-labelledby="work-release-h">
		<h2 id="work-release-h">Give this work back</h2>
		<form method="post" action="/work/${workId}/release" class="sc-form">
			${claimFields(context, detail)}
			${field({ id: 'work-release-reason', label: 'Reason (optional)', control: textInput({ id: 'work-release-reason', name: 'reason', value: state.values.reason ?? '', attrs: { maxlength: 500, autocomplete: 'off' } }), help: 'The work waits for a consumer again.' })}
			<div class="sc-row-btns" data-choose>${choice(4, 'Give back', {}, 'quiet')} ${stopChoice(5)}</div>
		</form>
	</section>`
}

function earlierRunnerNotice(detail: WorkDetail) {
	return notice({
		kind: 'warn',
		content: `${earlierRunnerText(detail.work.workId, detail.earlierRunner!)} Do not act on the target yet. You can finish after it ends.`,
	})
}

function ownMove(store: Store, context: Context, detail: WorkDetail, state: WorkPageState, types: WorkTypes) {
	const now = Date.now()
	const waits = detail.earlierRunner !== null
	return html`${waits ? earlierRunnerNotice(detail) : ''} ${checkPanel(store, detail, types)}
	${reportForm(context, detail, state, now)} ${waits ? '' : finishForm(context, detail, state)}
	${failForm(context, detail, state)} ${releaseForm(context, detail, state)}`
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
			${codeBlock({ reply: data.reply, completed: data.completed })}`
	if (step === 'failed')
		return html`<p>
				${who} failed this work, ${at}:
				${failLabels[data.cause as keyof typeof failLabels] ?? String(data.cause)}.
			</p>
			<ul class="sc-steps">
				${(data.reasons as string[]).map((reason) => html`<li>${reason}</li>`)}
			</ul>`
	if (step === 'expired')
		return html`<p>
			${data.limit === 'deadline' ? 'The deadline passed' : 'The claim ended, and no attempt was left'}, ${at}.
		</p>`
	return html`<p>Stopped by ${who}, ${at}: ${data.reason}</p>`
}

function outcomeMove(detail: WorkDetail) {
	return html`<section class="sc-card" aria-labelledby="work-outcome-h">
		<h2 id="work-outcome-h">Outcome</h2>
		${outcome(detail)}
	</section>`
}

function move(store: Store, context: Context, detail: WorkDetail, state: WorkPageState, types: WorkTypes) {
	const { type, workId } = detail.work
	if (isOracleWork(type)) return oracleMove(store, detail)
	if (!isRouted(type)) return html`<p>Core owns this work. A person does not take it.</p>`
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
	return ''
}

function eventsTable(detail: WorkDetail) {
	return dataTable({
		columns: ['Time', 'Step', 'Who', 'Detail'],
		rows: detail.events.map((event) =>
			tableRow({
				cells: [
					{ content: time(event.at, clock(event.at)), attrs: { class: 'is-mono' } },
					event.step,
					event.who ?? 'Checkmate',
					{ content: eventDetail(event), attrs: { class: 'is-muted' } },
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
	const stoppable = routed && (detail.state === 'requested' || detail.state === 'claimed')
	const crumbs: Array<[string, string | null]> = [
		['Activity', '/activity'],
		[workId, null],
	]
	return {
		title,
		section: 'activity',
		subjects: [workId, work.subject],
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
				${fold({ key: `work-input:${workId}`, title: 'Input', body: codeBlock(work.input) })}
			</div>
			<div data-region="work-move" data-stale-message="${workId} changed. Review it before you send.">
				<div>
					<div data-stale-slot></div>
					${errorLine(state)} ${move(store, context, detail, state, types)}
				</div>
			</div>
			<div data-region="work-dialogs">${stoppable ? stopWorkDialog(context, workId, title) : ''}</div>
			<section class="sc-sec" aria-labelledby="work-events-h" data-region="work-events">
				<h2 class="sc-sec-h" id="work-events-h">Events<b>${detail.events.length}</b></h2>
				${eventsTable(detail)}
			</section>`,
	}
}
