import type { Store } from '../../store.ts'
import { buildStateWords } from '../../rulemap.ts'
import type { EvidenceFile } from '../evidence.ts'
import type { FormState } from '../forms.ts'
import type { Html } from '../html.ts'
import type { Context } from '../layout.ts'
import type { Item, Review } from '../review.ts'
import { notice } from '../components/notice.ts'
import type { Emphasis } from '../components/button.ts'
import { button } from '../components/button.ts'
import { closeButton, drawer, drawerHead } from '../components/drawer.ts'
import { evidenceFiles, evidencePreview } from '../components/evidence-viewer.ts'
import { recordFacts } from '../components/facts.ts'
import { wordMark } from '../components/status-mark.ts'
import { size } from '../evidence.ts'
import { keptText, returnFields } from '../forms.ts'
import { planDetail } from '../../views.ts'
import { html, plural, time, words } from '../html.ts'
import { buildLabel, itemTag, latestClaimBuild, optionsOf, outside, reviewHref } from '../review.ts'
import { claimEvidenceFiles } from './exploration.ts'
import { approvalPanel } from './plan.ts'
import { runDecision, runSummary } from './run.ts'

export type Refusal = { key: string; state: FormState; subject?: string }

function acrossBuilds(review: Review, item: Item) {
	const builds = item.detail?.builds ?? []
	if (!builds.length) return null
	return builds
		.map((on) => `${buildStateWords[on.state] ?? words(on.state)} in build ${buildLabel(review, on.build)}`)
		.join(', ')
		.replace(/^./, (first) => first.toUpperCase())
}

function ruleText(review: Review, rule: string | null) {
	if (rule === null || rule === outside) return 'Outside the rules of the plan.'
	const row = review.map.rows.find((each) => each.rule.id === rule)
	return row ? `${rule} ${row.rule.text}` : rule
}

export function filesOf(store: Store, review: Review, item: Item): EvidenceFile[] {
	return item.claim ? claimEvidenceFiles(store, review.planId, item.claim) : []
}

function hiddenFields(context: Context, item: Item, back: string, fields: Array<[string, string]>) {
	return html`<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="return" value="${back}" data-return />
		<input type="hidden" name="item" value="${item.key}" />
		${fields.map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`)}`
}

function textForm(
	context: Context,
	item: Item,
	back: string,
	spec: {
		id: string
		action: string
		label: string
		name: string
		send: string
		fields: Array<[string, string]>
		value?: string
		more?: Html
		missing: string
		emphasis: Emphasis
	}
) {
	return html`<form method="post" action="${spec.action}" class="e84-form" id="${spec.id}" data-field-form>
		${hiddenFields(context, item, back, spec.fields)}
		<label class="e84-field__label" for="${spec.id}-text">${spec.label}</label>
		<textarea
			class="e84-input"
			id="${spec.id}-text"
			name="${spec.name}"
			rows="3"
			required
			data-missing="${spec.missing}"
		>
${spec.value ?? ''}</textarea>
		${spec.more ?? ''}
		<span class="e84-field__help">Enter sends. Shift+Enter starts a new line.</span>
		<div class="e84-drawer__actions">${button({ label: spec.send, emphasis: spec.emphasis })}</div>
	</form>`
}

function claimAction(item: Item) {
	return `/explorations/${item.claim!.explorationId}/claims/${item.claim!.id}`
}

function questionAction(review: Review, item: Item) {
	if (item.question) return `/explorations/${item.question.explorationId}/questions/${item.question.id}`
	return `/plans/${review.planId}@${review.revision}/gaps/${item.id}`
}

function claimBody(
	context: Context,
	store: Store,
	review: Review,
	item: Item,
	base: string,
	back: string,
	state: FormState | null
) {
	const claim = item.claim!
	const detail = item.detail
	const files = filesOf(store, review, item)
	const uncertain = detail?.uncertain ?? []
	const decided = claim.decision
		? `${claim.decision.verdict === 'approved' ? 'Accepted' : 'Rejected'} by ${claim.decision.actor}: ${claim.decision.rationale}`
		: null
	return html`${
			uncertain.length
				? notice({
						kind: 'info',
						content: uncertain
							.map((reason) => `${words(reason.reason)}${reason.text ? `: ${reason.text}` : ''}`)
							.join(' · '),
					})
				: ''
		}
		<div class="e84-compare">
			<section class="e84-frame e84-frame--single">
				<h3 class="e84-frame__title">Expected</h3>
				<p class="e84-lower">${claim.expected}</p>
			</section>
			<section class="e84-frame e84-frame--single">
				<h3 class="e84-frame__title">Actual</h3>
				<p class="e84-lower">${claim.actual}</p>
			</section>
		</div>
		${
			claim.steps?.length
				? html`<div class="e84-record__part">
						<span class="e84-record__label">Steps</span>
						<ol class="e84-steps e84-lower">
							${(Array.isArray(claim.steps) ? claim.steps : [claim.steps]).map((step) => html`<li>${step}</li>`)}
						</ol>
					</div>`
				: ''
		}
		<div class="e84-record__part">
			<span class="e84-record__label">Evidence</span>${evidenceFiles({ files, base, current: null })}
		</div>
		${recordFacts({
			rows: [
				['Across builds', acrossBuilds(review, item)],
				['Rule', ruleText(review, item.rule)],
				['Seen by', claim.actors.join(', ')],
				['State', words(claim.state)],
				['Decision', decided],
				['Handed over', claim.handoff ? `To ${claim.handoff.to}, by ${claim.handoff.actor}` : null],
			],
		})}
		${
			item.kind === 'finding'
				? textForm(context, item, back, {
						id: 'reject',
						action: claimAction(item),
						label: 'Why is it not a defect?',
						name: 'rationale',
						send: 'Reject',
						emphasis: 'primary',
						missing: 'Write a short reason for the reject.',
						fields: [['verdict', 'rejected']],
						value: state?.values.rationale,
					})
				: ''
		}
		${
			item.kind === 'defect' && !claim.handoff
				? textForm(context, item, back, {
						id: 'handoff',
						action: `/plans/${review.planId}/handoff`,
						label: 'Hand over to whom?',
						name: 'to',
						send: 'Hand over',
						emphasis: 'primary',
						missing: 'Name who takes the defect.',
						fields: [['claim', item.id]],
					})
				: ''
		}`
}

function questionFacts(review: Review, item: Item) {
	const question = item.question
	const members = question?.members ?? []
	return recordFacts({
		rows: [
			['Rule', item.kind === 'gap' ? null : ruleText(review, item.rule)],
			['Topic', item.topic],
			['Asked on', question?.builds.map((build) => `${buildLabel(review, build)} ${build}`).join(', ') ?? null],
			[
				'Asked by',
				members.length > 1
					? `${plural(members.length, 'question')}: ${members.join(', ')}. One answer answers all of them.`
					: (members[0] ?? null),
			],
			['Blocks testing', item.blocking ? 'Yes' : null],
			[
				'From',
				item.waiting?.runId ? html`run <a href="/runs/${item.waiting.runId}">${item.waiting.runId}</a>` : null,
			],
			['Answer', question?.answer ?? null],
		],
	})
}

function questionBody(
	context: Context,
	review: Review,
	item: Item,
	back: string,
	state: FormState | null,
	options: Html[]
) {
	const question = item.question
	const open = item.kind === 'question' || item.kind === 'gap' || item.kind === 'deferred'
	const more = html`<details class="e84-fold">
		<summary>Source and reason</summary>
		<div class="e84-form">
			<label class="e84-field__label" for="answer-source">Source</label>
			<input
				class="e84-input"
				id="answer-source"
				name="source"
				value="${state?.values.source ?? ''}"
				placeholder="${context.actor ?? 'You'}, in the review UI"
			/>
			<label class="e84-field__label" for="answer-rationale">Reason</label>
			<input class="e84-input" id="answer-rationale" name="rationale" value="${state?.values.rationale ?? ''}" />
		</div>
	</details>`
	return html`${
		question?.actual
			? html`<p class="e84-record__part">
					<span class="e84-record__label">What the build does</span
					><span class="e84-lower">${question.actual}</span>
				</p>`
			: ''
	}
	${optionsSection(options)}
	${
		open
			? textForm(context, item, back, {
					id: 'answer',
					action: questionAction(review, item),
					label: 'How it should be, in one sentence',
					name: 'value',
					send: 'Send the answer',
					emphasis: 'unblocks',
					missing: 'Write the answer.',
					fields: [
						...(item.kind === 'gap' ? [['sha', review.sha] as [string, string]] : []),
						['kind', 'clarify'],
					],
					value: state?.values.kind === 'clarify' ? state.values.value : undefined,
					more,
				})
			: ''
	}`
}

function approvalBody(store: Store, context: Context, item: Item, back: string, state: FormState | null) {
	const extra = returnFields(item, back)
	if (item.key.startsWith('p:')) {
		const [planId, revision] = item.id.split('@')
		const detail = planDetail(store, planId, Number(revision))
		return html`<p class="e84-lower">${detail.plan.objective}</p>
			${approvalPanel(store, context, detail, state, extra)}
			<p class="e84-field__help"><a href="${item.href}">Open the full plan</a></p>`
	}
	return html`${runSummary(store, item.id)} ${runDecision(store, context, item.id, state, extra)}
		<p class="e84-field__help"><a href="${item.href}">Open the full run</a></p>`
}

function optionsSection(options: Html[]) {
	if (!options.length) return ''
	return html`<div class="e84-options__section">
		<div class="e84-options" aria-label="Options">${options}</div>
	</div>`
}

export function recordDrawer(
	store: Store,
	context: Context,
	review: Review,
	item: Item,
	view: string,
	refusal: Refusal | null
) {
	const list = reviewHref(review.planId, view, `&at=${encodeURIComponent(item.key)}&focus=list`)
	const base = reviewHref(review.planId, view, `&item=${encodeURIComponent(item.key)}`)
	const state = refusal?.key === item.key ? refusal.state : null
	const options = optionsOf({ ...context, path: list }, review, item)
	const body = item.claim
		? claimBody(context, store, review, item, base, list, state)
		: item.kind === 'approval'
			? approvalBody(store, context, item, list, state)
			: questionBody(context, review, item, list, state, options)
	const when = item.claim ? null : (item.question?.at ?? item.waiting?.since ?? null)
	return drawer({
		back: list,
		key: `record:${item.key}`,
		label: item.id,
		path: `${review.planId} › ${view === 'needs' ? 'Needs you' : view.replace(/^[a-z]+:/, '')} › ${item.id}`,
		slot:
			state && item.kind !== 'approval'
				? html`<div data-stale-slot>
						${state.stale ? notice({ kind: 'warn', content: state.stale }) : ''}${state.error ? html`<p class="e84-field__error" role="alert">${state.error}</p>` : ''}${keptText(state)}
					</div>`
				: html`<div data-stale-slot></div>`,
		head: drawerHead({
			label: item.id,
			tags: html`${itemTag(item)}
				${item.detail && item.kind !== 'rejected' ? wordMark({ state: 'build_state', label: buildStateWords[latestClaimBuild(item.detail)?.state ?? ''] ?? '' }) : ''}
				${item.claim?.handoff ? wordMark({ state: 'handed_over', label: 'Handed over' }) : ''}
				<span class="e84-row__id">${item.id}</span>
				${when ? html`<span class="e84-row__id">${time(when)}</span>` : ''}`,
			title: item.title,
			facts:
				item.claim || item.kind === 'approval'
					? ''
					: html`<div class="e84-drawer__facts">${questionFacts(review, item)}</div>`,
			options: item.claim ? options : [],
		}),
		body,
	})
}

export function evidenceViewer(store: Store, review: Review, item: Item, view: string, index: number) {
	const files = filesOf(store, review, item)
	const base = reviewHref(review.planId, view, `&item=${encodeURIComponent(item.key)}`)
	const shown = Math.min(Math.max(0, index), files.length - 1)
	return html`<section class="e84-viewer" aria-label="Evidence of ${item.id}" data-viewer-pane data-back="${base}">
		<p class="e84-frame__title" aria-hidden="true">Evidence ${item.id}</p>
		<div class="e84-viewer__bar">
			<p class="e84-crumb e84-viewer__path">
				${review.planId} › ${item.id} › Evidence › <span data-file-name>${files[shown]?.name ?? ''}</span>
			</p>
			${closeButton({ href: base })}
		</div>
		<div class="e84-viewer__body">
			${evidenceFiles({ files, base, current: shown, inViewer: true })}
			<div class="e84-viewer__figures">
				${files.map(
					(file, n) =>
						html`<figure class="e84-viewer__shot" data-vfig="${n}" ${n === shown ? '' : html`hidden`}>
							${evidencePreview({ file })}
							<figcaption class="e84-viewer__caption">
								<span class="e84-ell" title="${file.name}"
									>${file.name}${file.size ? ` · ${size(file.size)}` : ''}</span
								>
								${file.href ? button({ label: 'Download', href: file.href, attrs: { download: file.name } }) : ''}
							</figcaption>
						</figure>`
				)}
			</div>
		</div>
	</section>`
}
