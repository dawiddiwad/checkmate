import type { Attrs, Html } from './html.ts'
import type { Context } from './layout.ts'
import { notice } from './components/notice.ts'
import { button, formButton } from './components/button.ts'
import { field, textArea, textInput } from './components/field.ts'
import { frame } from './components/frame.ts'
import { key } from './components/key.ts'
import { actorLimit, attributes, clock, html, short, time } from './html.ts'

export type FormState = {
	values: Record<string, string>
	error: string | null
	stale: Html | null
	confirm: boolean
}

export type Verdict = {
	action: string
	subject: string
	question: string
	sha256: string
	token: string
	digestLabel: string
	approve: { value: string; label: string; confirm: string; summary: string }
	reject: { value: string; label: string; confirm: string; summary: string }
	staleMessage: string
	intro?: Html | ''
	extra?: Html
	foot?: Html
}

type HeldWork = {
	state: string
	claim: { consumer: string; expiresAt: string } | null
	failure: { by: string | null; reasons: string[] } | null
}

export function heldNotice(work: HeldWork | null) {
	if (work?.state === 'failed')
		return notice({
			kind: 'warn',
			content: html`<p>
				${work.failure?.by ?? 'The consumer'} failed this work: ${work.failure?.reasons.join(' ') ?? ''}
				Checkmate does not request it again. Decide it here.
			</p>`,
		})
	if (work?.state === 'expired')
		return notice({
			kind: 'warn',
			content: html`<p>No consumer finished this work. Checkmate does not request it again. Decide it here.</p>`,
		})
	if (!work?.claim) return ''
	const claim = work.claim
	return notice({
		kind: 'info',
		content: html`<p>
			${claim.consumer} holds this work until ${time(claim.expiresAt, clock(claim.expiresAt))}. Your decision
			takes it over.
		</p>`,
	})
}

export function emptyState(): FormState {
	return { values: {}, error: null, stale: null, confirm: false }
}

export function hidden(context: Context, sha256: string, token = '') {
	return html`<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="sha" value="${sha256}" />
		${token ? html`<input type="hidden" name="decision" value="${token}" />` : ''}`
}

export function actorField(context: Context, state: FormState) {
	if (context.actor) return ''
	return html`${field({ id: 'actor', label: 'Your name', control: textInput({ id: 'actor', name: 'actor', value: state.values.actor ?? '', attrs: { required: true, maxlength: actorLimit, autocomplete: 'name', 'data-missing': 'Enter your name. Checkmate records it with your decision.' } }), help: 'Checkmate asks once, keeps it in a cookie, and records it with each decision.' })}`
}

export function messages(state: FormState) {
	return html`${state.stale ? notice({ kind: 'warn', content: state.stale }) : ''}
	${state.error ? html`<p class="e84-field__error" role="alert">${state.error}</p>` : ''}`
}

export function keptText(state: FormState) {
	const typed = state.values.value || state.values.rationale || ''
	if (!typed.trim()) return ''
	return html`<div class="e84-form__kept" data-kept>
		<p class="e84-field__label">Your text</p>
		<blockquote>${typed}</blockquote>
	</div>`
}

export function rationaleField(
	state: FormState,
	placeholder: string,
	missing = 'Write a rationale. Checkmate records it with your decision.'
) {
	return html`${field({ id: 'rationale', label: 'Rationale', help: 'The decision options are available when you write a rationale.', control: textArea({ id: 'rationale', name: 'rationale', rows: 4, value: state.values.rationale ?? '', attrs: { required: true, 'data-rationale': true, placeholder: placeholder, 'data-missing': missing } }) })}`
}

function confirmStep(context: Context, verdict: Verdict, state: FormState) {
	const choice = state.values.verdict === verdict.reject.value ? verdict.reject : verdict.approve
	return html`<form method="post" action="${verdict.action}" class="e84-form">
		${hidden(context, verdict.sha256, verdict.token)} ${verdict.extra ?? ''}
		<input type="hidden" name="verdict" value="${choice.value}" />
		<input type="hidden" name="rationale" value="${state.values.rationale ?? ''}" />
		${context.actor ? '' : html`<input type="hidden" name="actor" value="${state.values.actor ?? ''}" />`}
		<div class="e84-form__confirm">
			<p class="e84-field__label">Confirm</p>
			<p>${choice.summary}</p>
			<blockquote>${state.values.rationale ?? ''}</blockquote>
		</div>
		<div class="e84-actions">
			${formButton({ label: choice.confirm, emphasis: 'primary', attrs: { name: 'confirmed', value: '1' } })}
			${formButton({ label: 'Back', attrs: { name: 'back', value: '1', formnovalidate: true } })}
		</div>
	</form>`
}

function chooseStep(context: Context, verdict: Verdict, state: FormState) {
	const choose = (choice: Verdict['approve'], n: number) =>
		button({
			label: choice.label,
			keyName: n,
			keySpoken: false,
			emphasis: n === 1 ? 'primary' : undefined,
			attrs: {
				name: 'verdict',
				value: choice.value,
				'data-option': true,
				'aria-label': `${n}: ${choice.label}`,
				'data-needs-rationale': true,
				'data-confirm-label': choice.confirm,
				'data-summary': choice.summary,
			},
		})
	return html`<form method="post" action="${verdict.action}" class="e84-form" data-verdict-form>
		${hidden(context, verdict.sha256, verdict.token)} ${verdict.extra ?? ''} ${actorField(context, state)}
		${rationaleField(state, 'Why do you decide this?')}
		<div class="e84-form__confirm" data-confirm hidden>
			<p class="e84-field__label">Confirm</p>
			<p data-confirm-summary></p>
		</div>
		<div class="e84-actions" data-choose>${choose(verdict.approve, 1)} ${choose(verdict.reject, 2)}</div>
		<div class="e84-actions" data-confirm-buttons hidden>
			${formButton({ label: 'Confirm', emphasis: 'primary', attrs: { name: 'confirmed', value: '1', 'data-confirm-submit': true } })}
			${formButton({ label: 'Back', attrs: { type: 'button', 'data-confirm-back': true } })}
		</div>
	</form>`
}

export function verdictPanel(context: Context, verdict: Verdict, state: FormState) {
	return html`<section
		class="e84-card e84-decision"
		id="decide"
		aria-labelledby="decide-title"
		data-region="decision"
		data-stale-message="${verdict.staleMessage}"
	>
		<h2 class="e84-card__title" id="decide-title">${verdict.question}</h2>
		<p class="e84-note">
			${verdict.digestLabel} sha256 <code title="${verdict.sha256}">${short(verdict.sha256)}</code>. Your decision
			is recorded in the log.
		</p>
		<div data-stale-slot>${messages(state)}</div>
		${verdict.intro ?? ''}
		${state.confirm ? confirmStep(context, verdict, state) : chooseStep(context, verdict, state)}
		${verdict.foot ?? ''}
	</section>`
}

const kinds = [
	{
		value: 'clarify',
		label: 'Clarify',
		help: 'Clarify gives the expected behaviour. The agent updates the affected assertions in the next revision.',
	},
	{
		value: 'accept_assumption',
		label: 'Accept assumption',
		help: 'Accept assumption records your answer as an assumption. Tests run on it, and reports list it.',
	},
	{
		value: 'defer',
		label: 'Defer',
		help: 'Defer moves the gap out of this scope. The affected tests become deferred and do not run.',
	},
]

export type GapForm = {
	action: string
	cancel: string
	sha256: string
	title: Html | ''
	question: string
	staleMessage: string
	extra?: Html
}

export function gapPanel(context: Context, form: GapForm, state: FormState) {
	const selected = state.values.kind ?? 'clarify'
	return html`<section
		class="e84-card e84-decision"
		id="answer"
		aria-labelledby="answer-title"
		data-region="decision"
		data-stale-message="${form.staleMessage}"
	>
		<h2 class="e84-card__title" id="answer-title">Answer gap</h2>
		${form.title ? html`<p class="e84-form__subject">${form.title}</p>` : ''}
		${form.question ? html`<p class="e84-field__help">${form.question}</p>` : ''}
		<div data-stale-slot>${messages(state)}</div>
		<form method="post" action="${form.action}" class="e84-form" data-gap-form>
			${hidden(context, form.sha256)} ${form.extra ?? ''}
			<fieldset>
				<legend class="e84-field__label">Kind of answer</legend>
				<div class="e84-radios">
					${kinds.map(
						(kind) =>
							html`<label class="e84-radio"
								><input
									type="radio"
									id="kind-${kind.value}"
									name="kind"
									value="${kind.value}"
									${selected === kind.value ? html`checked` : ''}
								/><span class="e84-radio__dot" aria-hidden="true"></span
								><span class="e84-radio__label">${kind.label}</span></label
							>`
					)}
				</div>
			</fieldset>
			${kinds.map((kind) => html`<p class="e84-field__help e84-form__kind" data-kind="${kind.value}">${kind.help}</p>`)}
			${field({ id: 'value', label: 'Answer', control: textArea({ id: 'value', name: 'value', rows: 3, value: state.values.value ?? '', attrs: { required: true, 'data-missing': 'Write the answer.' } }) })}
			<div class="e84-field e84-form__source">
				<label class="e84-field__label" for="source"
					>Source <span class="e84-form__req">required for Clarify</span></label
				>
				<input
					class="e84-input"
					id="source"
					name="source"
					value="${state.values.source ?? ''}"
					placeholder="oracle://refund-policy#window"
					data-source
					data-missing="A clarification needs a source. Name where the answer comes from."
				/>
				<p class="e84-field__help">Where the answer comes from: a document, a ticket, or a person.</p>
			</div>
			${rationaleField(state, 'Why is this the right answer?', 'Write a rationale. Checkmate records it with your answer.')}
			${actorField(context, state)}
			<div class="e84-actions">
				${formButton({ label: 'Record answer', emphasis: 'primary', attrs: { 'data-needs-rationale': true } })}
				${formButton({ label: 'Cancel', href: form.cancel })}
			</div>
		</form>
	</section>`
}

export function recordPanel(title: string, content: Html, decided = '') {
	return html`<section
		class="e84-card e84-decision"
		aria-labelledby="decide-title"
		data-region="decision"
		${decided ? html`data-decided-message="${decided}"` : ''}
	>
		<h2 class="e84-card__title" id="decide-title">${title}</h2>
		${content}
	</section>`
}

export function returnFields(item: { key: string }, back: string) {
	return html`<input type="hidden" name="item" value="${item.key}" />
		<input type="hidden" name="return" value="${back}" />`
}

export function sourceAndReason(context: Context, state: FormState, reasonLabel: string) {
	const used = Boolean(state.values.source || state.values.rationale)
	return html`<details class="e84-details e84-form__more" data-more ${used ? html`open` : ''}>
		<summary>Add source and reason</summary>
		${field({ id: 'source', label: 'Source', control: textInput({ id: 'source', name: 'source', value: state.values.source ?? '', attrs: { placeholder: `Default: ${context.actor ?? 'you'}, in the review UI` } }) })}
		${field({ id: 'rationale', label: reasonLabel, control: textArea({ id: 'rationale', name: 'rationale', rows: 2, value: state.values.rationale ?? '' }) })}
	</details>`
}

export type SetupRow = {
	id: string
	label: Html | string
	control: Html
	help?: Html | string
	helpId?: string
	stack?: boolean
	attrs?: Attrs
}

export function setupRow({ id, label, control, help, helpId, stack = false, attrs }: SetupRow) {
	const note =
		help === undefined
			? ''
			: helpId === undefined
				? html`<p class="e84-setup__help">${help}</p>`
				: html`<p class="e84-setup__help" id="${helpId}">${help}</p>`
	return html`<div class="e84-setup__row${stack ? ' e84-setup__row--stack' : ''}" ${attributes(attrs)}>
		<label class="e84-setup__label" for="${id}">${label}</label>
		<div class="e84-setup__value">${control}</div>
		${note}
	</div>`
}

export function choiceRow(choice: Html) {
	return html`<div class="e84-setup__row e84-setup__row--stack">${choice}</div>`
}

export function setupSide({ help, keys = [] }: { help: Html; keys?: Array<[string, string]> }) {
	return html`<div class="e84-split__side e84-stack">
		<aside class="e84-setuphelp" aria-label="Item help">
			<h2 class="e84-frame__title">Item help</h2>
			${help}
		</aside>
		${
			keys.length
				? frame({
						title: 'Keys',
						body: html`<div class="e84-hints">
							${keys.map(([name, label]) => html`<span class="e84-hint">${key({ name })} ${label}</span>`)}
						</div>`,
					})
				: ''
		}
	</div>`
}
