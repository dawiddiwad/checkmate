import type { Store } from '../../store.ts'
import type { Plan } from '../../types.ts'
import type { QueueItem } from '../../views.ts'
import {
	inbox,
	mergedClaims,
	mergedQuestions,
	needsYou,
	planDetail,
	planExplorations,
	planHistory,
	planStatus,
} from '../../views.ts'
import { decisionToken, planRequest, planRunGaps } from '../../plans.ts'
import { gapsAffecting, testAssertions } from '../../contracts.ts'
import { planCost } from '../../costs.ts'
import type { FormState } from '../forms.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import type { QaType } from '../../qa-work.ts'
import { openQaWork } from '../../work.ts'
import { defectsOutsideFix, fixWorks } from '../../factory-work.ts'
import { buildWait } from '../../plan-mode.ts'
import { instanceList } from '../../targets.ts'
import { exploreAgainInstance, instanceChoice, instanceField } from '../actions.ts'
import { planLinks } from '../../links.ts'
import { blockingBanner } from '../components/banner.ts'
import { boardCell } from '../components/board.ts'
import { button, formButton } from '../components/button.ts'
import { linkLabel } from './settings.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { facts } from '../components/facts.ts'
import { field, textArea, textInput } from '../components/field.ts'
import { frame, sectionHeading } from '../components/frame.ts'
import { fold } from '../components/fold.ts'
import { downloadMenu } from '../components/menu.ts'
import { notice } from '../components/notice.ts'
import { heading } from '../components/page-heading.ts'
import { settledWord, statusCounts, statusMark } from '../components/status-mark.ts'
import { jumpLinks } from '../components/tabs.ts'
import { referenceList } from '../components/reference-chip.ts'
import { testSteps } from '../components/test-steps.ts'
import { recordAction, recordForm, recordRow } from '../record-form.ts'
import { referencesEditor } from './plan-edit.ts'
import { emptyState, gapPanel, heldNotice, recordPanel, verdictPanel } from '../forms.ts'
import { costText, glyph, hasMetadata, html, join, metadataList, plural, short, shortId, time, words } from '../html.ts'
import { loopState, runStatus } from '../lists.ts'
import type { Review } from '../review.ts'
import { navigator, openedHref, outside, reviewOf, ruleBoard } from '../review.ts'
import { claimsTable, explorationBanners, explorationsTable, questionsList } from './exploration.ts'

type Detail = ReturnType<typeof planDetail>
type Test = Plan['tests'][number]
type Gap = Plan['gaps'][number]

function testLink(planId: string, revision: number, reference: string) {
	const [owner, id] = reference.includes(':') ? reference.split(':') : [null, reference]
	return owner
		? html`<a href="/plans/${owner}#${id}">${reference}</a>`
		: html`<a href="/plans/${planId}@${revision}#${id}">${reference}</a>`
}

function ids(values: string[], link: (id: string) => Html) {
	return values.length ? join(values.map(link), ', ') : html`<span class="e84-muted">none</span>`
}

function removeTest(context: Context, detail: Detail, test: Test) {
	const subject = `${detail.planId}@${detail.revision}`
	const actor = context.actor
		? ''
		: html`${field({ id: `remove-actor-${test.id}`, label: 'Your name', control: textInput({ id: `remove-actor-${test.id}`, name: 'actor', attrs: { required: true, autocomplete: 'name' } }) })}`
	return html`<details class="e84-plan-test__remove" data-open-key="remove:${test.id}">
		${formButton({ label: `Remove ${test.id}`, element: 'summary', inline: true })}
		<form method="post" action="/plans/${subject}/edit" class="e84-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<input type="hidden" name="sha" value="${detail.sha256}" />
			<input type="hidden" name="mode" value="remove" />
			<input type="hidden" name="test" value="${test.id}" />
			${field({ id: `remove-${test.id}`, label: 'Reason for removal', control: textArea({ id: `remove-${test.id}`, name: 'rationale', rows: 2, attrs: { required: true, 'data-rationale': true } }) })}
			${actor}
			<p class="e84-field__help">
				Checkmate saves a new revision without ${test.id} and records who removed it and why.
			</p>
			<div class="e84-actions">
				${formButton({ label: `Remove ${test.id}`, attrs: { 'data-needs-rationale': true } })}
			</div>
		</form>
	</details>`
}

export function testCard(detail: Detail, test: Test, remove: Html | '' = '') {
	const { planId, revision } = detail
	return html`<article class="e84-plan-test" id="${test.id}" data-key="test:${test.id}">
		<header class="e84-plan-test__head">
			${statusMark({ state: test.readiness })}
			<a class="e84-plan-test__id" href="#${test.id}">${test.id}</a>
			<h3 class="e84-plan-test__title">${test.title}</h3>
			<span class="e84-muted"
				>${test.capability} ·
				${plural(testAssertions(test).length, 'assertion')}${
					test.steps?.length ? ` · ${plural(test.steps.length, 'step')}` : ''
				}</span
			>
		</header>
		${facts({
			rows: [
				['Requirements', ids(test.requirementIds, (id) => html`<a href="#${id}">${id}</a>`)],
				[
					'Depends on',
					test.dependsOn.length > 0 && ids(test.dependsOn, (id) => testLink(planId, revision, id)),
				],
				['Gaps', test.gapIds.length > 0 && ids(test.gapIds, (id) => html`<a href="#${id}">${id}</a>`)],
				['Operations', test.operations.length > 0 && html`<span>${test.operations.join(', ')}</span>`],
				['Metadata', hasMetadata(test.metadata) && metadataList(test.metadata)],
			],
		})}
		${testSteps({ testId: test.id, body: test.body, steps: test.steps, assertions: test.assertions })}
		${
			testAssertions(test).length
				? ''
				: html`<p class="e84-note">No assertions yet. A blocking gap must be answered first.</p>`
		}
		${remove}
	</article>`
}

function decisionFor(plan: Plan, gap: Gap) {
	return plan.decisions.find((decision) => decision.id === gap.decisionId)
}

function severityMark(gap: Gap) {
	return gap.status === 'open' ? statusMark({ state: gap.severity }) : settledWord({ state: gap.severity })
}

function gapHead(gap: Gap, waits: boolean) {
	const affects = [...gap.requirementIds, ...gap.testIds]
	return html`<span class="e84-gap__id${waits ? ' e84-hot' : ''}">${gap.id}</span>
		${severityMark(gap)} ${statusMark({ state: gap.status })}
		<span class="e84-muted">${affects.length ? `affects ${affects.join(', ')}` : 'affects the whole plan'}</span>`
}

function canAnswer(detail: Detail, gap: Gap) {
	const pending = detail.pendingDecisions.some((item) => item.gapId === gap.id)
	return gap.status === 'open' && !pending && detail.revision === detail.latestRevision
}

function gapContent(detail: Detail, gap: Gap) {
	const decision = decisionFor(detail.plan, gap)
	const pending = detail.pendingDecisions.find((item) => item.gapId === gap.id)
	const answerable = canAnswer(detail, gap)
	const answer = `/plans/${detail.planId}@${detail.revision}/gaps/${gap.id}`
	return html`<p class="e84-gap__why">${gap.consequence}</p>
		${
			decision
				? html`<p class="e84-gap__decision">
						${statusMark({ state: decision.kind })} <span class="e84-lower">${decision.value}</span>
						<span class="e84-muted">· ${decision.actor}</span>
					</p>`
				: ''
		}
		${
			pending
				? html`<p class="e84-gap__decision">
						${statusMark({ state: 'pending', label: 'decision pending' })} ${words(pending.kind)}:
						<span class="e84-lower">${pending.value}</span>
						<span class="e84-muted">· ${pending.actor} · applies in the next revision</span>
					</p>`
				: ''
		}
		${
			answerable
				? html`<div class="e84-actions">
						${button({ label: `Answer ${gap.id}`, href: answer, emphasis: 'unblocks', attrs: { 'data-option': true } })}
					</div>`
				: ''
		}`
}

function gapRow(detail: Detail, gap: Gap) {
	if (gap.status === 'open')
		return html`<li
			class="e84-gap"
			id="${gap.id}"
			data-key="gap:${gap.id}"
			data-row
			data-label="${gap.id}"
			${canAnswer(detail, gap) ? html`data-href="/plans/${detail.planId}@${detail.revision}/gaps/${gap.id}"` : ''}
		>
			<div class="e84-gap__head">${gapHead(gap, true)}</div>
			<p class="e84-gap__q">${gap.question}</p>
			${gapContent(detail, gap)}
		</li>`
	return html`<li
		class="e84-gap e84-gap--closed"
		id="${gap.id}"
		data-key="gap:${gap.id}"
		data-row
		data-label="${gap.id}"
	>
		<details data-open-key="gap:${gap.id}">
			<summary class="e84-gap__head">${gapHead(gap, false)}</summary>
			<div class="e84-gap__body">
				<p class="e84-gap__q">${gap.question}</p>
				${gapContent(detail, gap)}
			</div>
		</details>
	</li>`
}

function gapsList(detail: Detail) {
	const gaps = detail.plan.gaps
	const open = gaps.filter((gap) => gap.status === 'open')
	const closed = gaps.filter((gap) => gap.status !== 'open')
	return html`<ul class="e84-gaps">
		${[...open, ...closed].map((gap) => gapRow(detail, gap))}
	</ul>`
}

function awaitsAcceptance(run: Detail['runs'][number]) {
	return run.state !== 'started' && run.acceptance === 'pending'
}

function runsTable(detail: Detail) {
	if (!detail.runs.length)
		return html`<p class="e84-empty e84-empty--line">
			No run uses this plan yet. Approve the plan, then choose <strong>Test build…</strong> on its review page.
		</p>`
	return dataTable({
		columns: ['Run', 'Acceptance', 'Completion', 'Tests', 'Build', 'Instance', 'Revision', 'Started'],
		rows: [...detail.runs].reverse().map((run) =>
			tableRow({
				cells: [
					{ content: html`<a href="/runs/${run.runId}">${run.runId}</a>`, attrs: { class: 'e84-nowrap' } },
					runStatus(run),
					run.completion
						? statusMark({ state: run.completion })
						: html`<span class="e84-muted">running</span>`,
					{ content: statusCounts({ counts: run.counts }), attrs: { class: 'e84-nowrap' } },
					{ content: run.build, attrs: { class: 'e84-nowrap' } },
					{ content: run.instanceId, attrs: { class: 'e84-nowrap' } },
					{
						content: html`<a href="/plans/${detail.planId}@${run.revision}">@${run.revision}</a>`,
						attrs: { class: 'e84-nowrap' },
					},
					{ content: time(run.startedAt), attrs: { class: 'e84-nowrap e84-muted' } },
				],
				attrs: {
					class: awaitsAcceptance(run) ? 'e84-tr--hot' : undefined,
					'data-key': `run:${run.runId}`,
					'data-row': true,
					'data-label': run.runId,
					'data-href': `/runs/${run.runId}`,
				},
			})
		),
		scroll: true,
	})
}

function requirementsTable(plan: Plan) {
	return dataTable({
		columns: ['ID', 'Requirement', 'Tests', 'Coverage'],
		rows: plan.requirements.map((requirement) => {
			const coverage = plan.coverage.find((row) => row.requirementId === requirement.id)
			return tableRow({
				cells: [
					{ content: requirement.id, attrs: { class: 'e84-nowrap' } },
					html`${requirement.text}
						<div class="e84-muted">Source <code>${requirement.source}</code></div>
						${hasMetadata(requirement.metadata) ? html`<div class="e84-note">${metadataList(requirement.metadata)}</div>` : ''}`,
					{
						content: ids(coverage?.testIds ?? [], (id) => html`<a href="#${id}">${id}</a>`),
						attrs: { class: 'e84-nowrap' },
					},
					{ content: coverage ? statusMark({ state: coverage.status }) : '', attrs: { class: 'e84-nowrap' } },
				],
				attrs: {
					id: requirement.id,
					class: coverage?.status === 'blocked' ? 'e84-tr--hot' : undefined,
					'data-key': `requirement:${requirement.id}`,
					'data-row': true,
					'data-label': requirement.id,
				},
			})
		}),
		scroll: true,
	})
}

function decisionsList(plan: Plan) {
	if (!plan.decisions.length && !plan.assumptions.length)
		return html`<p class="e84-empty e84-empty--line">No decision applied yet.</p>`
	return html`${
		plan.decisions.length
			? dataTable({
					columns: ['Gap', 'Kind', 'Decision', 'By'],
					rows: plan.decisions.map((decision) =>
						tableRow({
							attrs: {
								title: decision.id,
								'data-key': `decision:${decision.id}`,
								'data-row': true,
								'data-label': decision.id,
								'data-href': `#${decision.gapId}`,
							},
							cells: [
								html`<a href="#${decision.gapId}">${decision.gapId}</a>`,
								{ content: statusMark({ state: decision.kind }), attrs: { class: 'e84-nowrap' } },
								html`<span class="e84-lower">${decision.value}</span>
									<div class="e84-note">
										Rationale:
										${decision.rationale}${decision.source ? html` · Source <code>${decision.source}</code>` : ''}
									</div>`,
								{ content: decision.actor, attrs: { class: 'e84-muted' } },
							],
						})
					),
					scroll: true,
				})
			: ''
	}
	${
		plan.assumptions.length
			? html`<h3 class="e84-section e84-section--sub">Assumptions</h3>
					<ul class="e84-plan-assumptions">
						${plan.assumptions.map((item) => html`<li>${item.text}</li>`)}
					</ul>`
			: ''
	}`
}

function plainValue(value: string) {
	if (!value.startsWith('"')) return value
	try {
		return String(JSON.parse(value))
	} catch {
		return value
	}
}

function changeLine(line: string) {
	const added = /^(\S+) (added|removed): (.*)$/.exec(line)
	if (added)
		return html`<li class="e84-diff__line e84-diff__line--${added[2] === 'added' ? 'add' : 'del'}">
			<span class="e84-diff__sign"><span class="e84-sr">${added[2]}</span></span>
			<span class="e84-diff__id">${added[1]}</span>
			<span class="${added[2] === 'added' ? 'e84-diff__now' : 'e84-diff__was'}">${plainValue(added[3])}</span>
		</li>`
	const changed = /^(\S+) (\S+): (.*) → (.*)$/.exec(line)
	if (!changed)
		return html`<li class="e84-diff__line">
			<span class="e84-diff__sign"></span><span class="e84-diff__id"></span
			><span class="e84-diff__now">${line}</span>
		</li>`
	return html`<li class="e84-diff__line e84-diff__line--chg">
		<span class="e84-diff__sign"><span class="e84-sr">changed</span></span>
		<span class="e84-diff__id">${changed[1]}</span>
		<span
			><span class="e84-diff__field">${changed[2]}:</span>
			<span class="e84-diff__was">${plainValue(changed[3])}</span>
			<span class="e84-diff__arrow">${glyph('→')}</span><span class="e84-sr">changed to</span>
			<span class="e84-diff__now">${plainValue(changed[4])}</span></span
		>
	</li>`
}

const historyShown = 6

export function planHistoryList(store: Store, detail: Detail, all: boolean) {
	const revisions = planHistory(store, detail.planId).reverse()
	const shown = all ? revisions : revisions.slice(0, historyShown)
	const hidden = revisions.length - shown.length
	const subject = `${detail.planId}@${detail.revision}`
	return html`<div class="e84-plan-history" data-history>
		<ol class="e84-versions">
			${shown.map(
				(item, index) =>
					html`<li
						class="e84-version${item.revision === detail.revision ? ' e84-version--current' : ''}"
						data-row
						data-key="revision:${item.revision}"
						data-label="${detail.planId}@${item.revision}"
						${item.revision === detail.revision ? '' : html`data-href="/plans/${detail.planId}@${item.revision}"`}
					>
						<details ${index === 0 ? html`open` : ''} data-open-key="revision:${item.revision}">
							<summary class="e84-version__head">
								<span class="e84-version__id">${detail.planId}@${item.revision}</span>
								${item.revision === detail.revision ? statusMark({ state: detail.approval.state }) : ''}
								<span class="e84-muted">by ${item.actor} · ${time(item.at)}</span>
								<span class="e84-version__sha" title="${item.sha256}"
									>sha256 ${short(item.sha256)}</span
								>
								<span class="e84-muted"
									>${item.changes.length ? plural(item.changes.length, 'change') : 'first revision'}</span
								>
							</summary>
							${
								item.changes.length
									? html`<ul class="e84-diff" aria-label="Changed rules">
											${item.changes.map(changeLine)}
										</ul>`
									: ''
							}
							${
								item.revision === detail.revision
									? ''
									: html`<p class="e84-version__open">
											<a href="/plans/${detail.planId}@${item.revision}"
												>Open ${detail.planId}@${item.revision}</a
											>
										</p>`
							}
						</details>
					</li>`
			)}
		</ol>
		${
			hidden
				? html`<a
						class="e84-version__more"
						href="/plans/${subject}?history=all#history"
						data-history-more="/plans/${subject}/history"
						>${formButton({ label: `Show full history · ${plural(hidden, 'earlier revision')}`, element: 'span', inline: true })}</a
					>`
				: ''
		}
	</div>`
}

export function approvalPanel(
	store: Store,
	context: Context,
	detail: Detail,
	state: FormState | null,
	extra: Html | null = null
) {
	const subject = `${detail.planId}@${detail.revision}`
	const latest = detail.approval.latest
	if (detail.approval.policy === 'none')
		return recordPanel(
			'Approval',
			html`<p class="e84-field__help">The target policy does not require plan approval.</p>`
		)
	if (latest && latest.sha256 === detail.sha256 && !state)
		return recordPanel(
			'Approval',
			html`<p class="e84-plan-subj">${statusMark({ state: latest.verdict })} ${subject}</p>
				<p class="e84-field__help">
					By ${latest.actor} · ${time(latest.at)} · sha256 <code>${short(latest.sha256)}</code>
				</p>
				<blockquote>${latest.rationale}</blockquote>
				${latest.sha256 !== detail.sha256 ? notice({ kind: 'warn', content: 'This decision was for another digest.' }) : ''}`,
			`${subject} was ${latest.verdict} by ${latest.actor}. Review it before you decide.`
		)
	return verdictPanel(
		context,
		{
			action: `/plans/${subject}`,
			subject,
			question: `Approve ${subject}?`,
			sha256: detail.sha256,
			token: decisionToken(store, 'plan', subject),
			digestLabel: 'Plan',
			approve: {
				value: 'approve',
				label: `Approve ${subject}`,
				confirm: 'Confirm approval',
				summary: `Approve ${subject}. Runs can then use this revision.`,
			},
			reject: {
				value: 'reject',
				label: 'Reject',
				confirm: 'Confirm rejection',
				summary: `Reject ${subject}. The agent must revise the plan.`,
			},
			staleMessage: `${detail.planId} changed. Review it before you decide.`,
			...(extra ? { extra } : {}),
			intro: html`${heldNotice(approvalClaim(store, detail))}
				<p class="e84-field__help">${planSummaryLine(detail.plan)}</p>`,
		},
		state ?? emptyState()
	)
}

function approvalClaim(store: Store, detail: Detail) {
	const wait = inbox(store).plans.find((plan) => plan.planId === detail.planId && plan.revision === detail.revision)
	return wait?.work ?? null
}

function planSummaryLine(plan: Plan) {
	const count = (readiness: string) => plan.tests.filter((test) => test.readiness === readiness).length
	const open = plan.gaps.filter((gap) => gap.status === 'open').length
	return `${plural(plan.tests.length, 'test')}: ${count('ready')} ready, ${count('blocked')} blocked, ${count('deferred')} deferred. ${plural(open, 'open gap')}.`
}

function newerBanner(detail: Detail) {
	if (detail.revision === detail.latestRevision) return ''
	return notice({
		kind: 'info',
		content: html`Revision ${detail.latestRevision} is available.
			<a href="/plans/${detail.planId}@${detail.latestRevision}"
				>Review ${detail.planId}@${detail.latestRevision}</a
			>`,
	})
}

function decide(content: Html, waitsOnYou: boolean) {
	return html`<div class="e84-plan-decide${waitsOnYou ? ' e84-plan-decide--hot' : ''}">${content}</div>`
}

type PlanContext = {
	waiting: QueueItem[]
	claims: ReturnType<typeof mergedClaims>
	questions: ReturnType<typeof mergedQuestions>
	explorations: ReturnType<typeof planExplorations>
	status: ReturnType<typeof planStatus>
}

function planContext(store: Store, planId: string): PlanContext {
	return {
		waiting: needsYou(store).items.filter((item) => item.planId === planId),
		claims: mergedClaims(store, planId),
		questions: mergedQuestions(store, planId),
		explorations: planExplorations(store, planId),
		status: planStatus(store, planId),
	}
}

function blockingTitle(items: Review['items']) {
	const one = items.length === 1
	if (items.every((item) => item.kind === 'gap')) return `open ${one ? 'gap blocks' : 'gaps block'} testing`
	if (items.every((item) => item.kind === 'question')) return `${one ? 'question blocks' : 'questions block'} testing`
	return `${one ? 'item blocks' : 'items block'} testing`
}

function planBanner(gaps: Gap[], review: Review) {
	const waiting = review.items.filter((item) => item.needs)
	const blocking = waiting.filter((item) => item.blocking)
	const first = blocking[0]
	if (first) {
		const holds = gaps.find((gap) => gap.id === first.id)?.testIds ?? []
		const more = waiting.length - 1
		return html`<div data-region="next">
			${blockingBanner({
				count: blocking.length,
				title: blockingTitle(blocking),
				text: `${first.id} “${first.title}”${holds.length ? ` holds ${holds.join(', ')}` : ''}.${more ? ` ${plural(more, 'more item')} ${more === 1 ? 'waits' : 'wait'} in Needs you.` : ''}`,
				action: `Answer ${first.id}`,
				href: openedHref(review, first, 'needs'),
			})}
		</div>`
	}
	return ''
}

type Status = ReturnType<typeof planStatus>

function qaChoice(n: number, label: string, href?: string) {
	return button({
		label,
		href,
		keyName: n,
		keySpoken: false,
		emphasis: n === 1 ? 'primary' : undefined,
		attrs: { 'data-option': true, 'aria-label': `${n}: ${label}` },
	})
}

export function qaAction(
	store: Store,
	context: Context,
	request: { type: QaType; subject: string; action: string; label: string; back: string; n?: number },
	fields: Html | '' = ''
) {
	const n = request.n ?? 1
	const workId = openQaWork(store, request.type, request.subject, new Date().toISOString())
	if (workId)
		return html`<div class="e84-actions" data-choose>
			${qaChoice(n, `Open work ${shortId(workId)}`, `/work/${workId}`)}
		</div>`
	return html`<form method="post" action="${request.action}" class="e84-form e84-qawork__form">
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="back" value="${request.back}" />
		${fields}
		<div class="e84-actions" data-choose>${qaChoice(n, request.label)}</div>
	</form>`
}

function openWorkChoice(n: number, workId: string) {
	return html`<div class="e84-actions" data-choose>
		${qaChoice(n, `Open work ${shortId(workId)}`, `/work/${workId}`)}
	</div>`
}

function factoryAction(context: Context, planId: string, kind: 'build' | 'fix', label: string, back: string) {
	return html`<form method="post" action="/plans/${planId}/factory-${kind}" class="e84-form e84-qawork__form">
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="back" value="${back}" />
		<div class="e84-actions" data-choose>${qaChoice(1, label)}</div>
	</form>`
}

// The Factory work of a plan with open defects or a delivery to retest: Request fix for the defects that Factory does
// not have, and each open fix.
function fixWork(store: Store, context: Context, planId: string, status: Status, back: string) {
	const outside = defectsOutsideFix(store, planId)
	const asks = outside.claimIds.length + outside.runIds.length > 0
	const open = fixWorks(store, planId).filter((work) => work.state === 'requested' || work.state === 'claimed')
	if (!asks && !open.length) return null
	const retests = status.state === 'needs_retest' ? status.next.map((line) => html`<code>${line}</code>`) : ''
	return html`${status.why.map((line) => html`<p class="e84-lower">${line}</p>`)}${retests}
	${asks ? factoryAction(context, planId, 'fix', 'Request fix', back) : ''}
	${open.map((work, index) => openWorkChoice(index + (asks ? 2 : 1), work.workId))}`
}

function planFields(store: Store, planId: string) {
	const { request, target } = planRequest(store, planId)
	const active = instanceList(store, target.profile.targetId).filter((instance) => !instance.retired)
	const build = request.build ?? (active.length === 1 ? (active[0].build ?? '') : '')
	const choice = instanceChoice(store, planId)
	const serving = active.find((instance) => build && instance.build === build)?.instanceId
	return html`${field({
		id: 'qa-plan-build',
		label: 'Build',
		control: textInput({
			id: 'qa-plan-build',
			name: 'build',
			value: build,
			attrs: { required: true, autocomplete: 'off', 'data-missing': 'Write the build name.' },
		}),
	})}
	${choice ? instanceField({ ...choice, chosen: serving ?? choice.chosen }, true) : ''}`
}

function exploreAgain(store: Store, context: Context, planId: string, build: string, back: string) {
	const instance = exploreAgainInstance(store, planId, build)
	return html`<form method="post" action="/plans/${planId}/test" class="e84-form e84-qawork__form">
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="back" value="${back}" />
		<input type="hidden" name="harness" value="${context.harness}" />
		<input type="hidden" name="build" value="${build}" />
		${instance ? html`<input type="hidden" name="instance" value="${instance}" />` : ''}
		<input type="hidden" name="rules" value="${context.testerRules}" />
		<div class="e84-actions" data-choose>${qaChoice(1, 'Explore again')}</div>
	</form>`
}

function qaWorkBody(store: Store, context: Context, planId: string, status: Status, back: string) {
	const why = status.why.map((line) => html`<p class="e84-lower">${line}</p>`)
	const next = status.next.map((line) => html`<code>${line}</code>`)
	const plan = (type: QaType, label: string, fields: Html | '' = '') =>
		qaAction(
			store,
			context,
			{ type, subject: planId, action: `/plans/${planId}/qa/${type.slice(3)}`, label, back },
			fields
		)
	if (status.state === 'needs_build') {
		const work = buildWait(store, planId)?.work
		return html`${why}${next}${work ? openWorkChoice(1, work.workId) : factoryAction(context, planId, 'build', 'Request build', back)}`
	}
	if (status.state === 'defects_open' || status.state === 'needs_retest')
		return fixWork(store, context, planId, status, back)
	if (status.state === 'ready_to_promote') return html`${why}${next}`
	if (status.state === 'needs_plan' && status.mode === 'plan')
		return html`${why}${plan('qa.plan', 'Request plan', planFields(store, planId))}`
	if (status.state === 'needs_revision') return html`${why}${plan('qa.revise', 'Request revision')}`
	if (status.state === 'run_in_progress')
		return html`${why}${status.openRuns.map((run, index) =>
			qaAction(store, context, {
				type: 'qa.execute',
				subject: run.runId,
				action: `/runs/${run.runId}/qa/execute`,
				label: `Execute ${run.runId}`,
				back,
				n: index + 1,
			})
		)}`
	if (status.state === 'ready_to_test' && status.clean)
		return html`${status.why
				.filter((line) => !status.clean?.reasons.includes(line))
				.map((line) => html`<p class="e84-lower">${line}</p>`)}
			<h3 class="e84-subgroup">Rules are not clean on build ${status.clean.build}</h3>
			<ul class="e84-qawork__reasons">
				${status.clean.reasons.map((reason) => html`<li class="e84-lower">${reason}</li>`)}
			</ul>
			${exploreAgain(store, context, planId, status.clean.build, back)}`
	return null
}

function qaWork(store: Store, context: Context, planId: string, status: Status, back: string, region: string) {
	const body = qaWorkBody(store, context, planId, status, back)
	if (!body) return null
	return html`<section
		class="e84-frame e84-frame--single e84-frame--titled e84-qawork"
		aria-labelledby="qa-work"
		data-region="${region}"
	>
		<h2 class="e84-frame__title" id="qa-work">${status.waitsOn === 'factory' ? 'Factory work' : 'QA work'}</h2>
		<div class="e84-statline">${loopState(status)}</div>
		${body}
	</section>`
}

function nextLine(store: Store, context: Context, subject: string, gaps: Gap[], review: Review, found: PlanContext) {
	const planId = review.planId
	const banner = planBanner(gaps, review)
	if (banner) return banner
	const work = qaWork(store, context, planId, found.status, `/plans/${subject}`, 'next')
	if (work) return work
	const waiting = review.items.filter((item) => item.needs)
	const why = found.status.why[0]
	const action = waiting.length
		? button({
				label: `Decide ${plural(waiting.length, 'item')} in Needs you`,
				href: `/plans/${planId}?view=needs&focus=list`,
				emphasis: 'unblocks',
			})
		: found.status.next[0]
			? html`<code>${found.status.next[0]}</code>`
			: ''
	return html`<div data-region="next">
		<div class="e84-statline e84-plan-next">
			${loopState(found.status)} ${why ? html`<span class="e84-lower">${why}</span>` : ''} ${action}
		</div>
	</div>`
}

// The links of Settings > Services that acted for the plan: the work that each requested, or why it requested none.
function linksList(store: Store, planId: string) {
	const records = planLinks(store, planId)
	const workLink = (workId: string) => html`<a href="/work/${workId}" title="${workId}">${shortId(workId)}</a>`
	const body = dataTable({
		columns: ['Link', 'After', 'Result'],
		rows: records.map((item) =>
			tableRow({
				cells: [
					{ content: linkLabel(item.link), attrs: { class: 'e84-nowrap' } },
					{ content: item.cause ? workLink(item.cause) : '—', attrs: { class: 'e84-nowrap' } },
					item.workId
						? html`Requested ${workLink(item.workId)}`
						: html`Requested nothing. <span class="e84-lower">${item.reason}</span>`,
				],
			})
		),
	})
	return { records, body }
}

function linksSection(store: Store, planId: string) {
	const { records, body } = linksList(store, planId)
	return recordSection(
		'links',
		'Links',
		records.length,
		body,
		records.some((item) => !item.workId),
		'links'
	)
}

function recordSection(
	id: string,
	title: string,
	count: number,
	body: Html,
	open: boolean,
	region = '',
	link: Html | '' = ''
) {
	if (count === 0) return html`<div id="${id}" ${region ? html`data-region="${region}"` : ''} hidden></div>`
	return fold({
		key: `section:${id}`,
		title,
		headingId: `${id}-h`,
		bodyId: id,
		link,
		count,
		open,
		region,
		row: true,
		body,
	})
}

function section(
	id: string,
	title: Html | string,
	count: number | null,
	body: Html,
	region = '',
	link: Html | '' = ''
) {
	if (count === 0) return html`<div id="${id}" ${region ? html`data-region="${region}"` : ''} hidden></div>`
	return html`<section
		class="e84-sec"
		id="${id}"
		aria-labelledby="${id}-h"
		${region ? html`data-region="${region}"` : ''}
	>
		${sectionHeading({ title, count: count ?? undefined, id: `${id}-h`, link })} ${body}
	</section>`
}

function rulesTable(review: Review) {
	const board = ruleBoard(review)
	if (!board.builds.length && board.rows.length <= 1)
		return html`<p class="e84-empty e84-empty--line">
			No rule is tested yet. Rules come from the first exploration.
		</p>`
	return dataTable({
		columns: ['Rule', 'Name', { label: 'Tests', attrs: { class: 'e84-num' } }, ...board.builds],
		rows: board.rows.map((row) =>
			tableRow({
				attrs: {
					class: row.id === outside ? 'e84-tr--dim' : undefined,
					'data-key': `rule:${row.id}`,
					'data-row': true,
					'data-label': row.id === outside ? 'Outside the rules' : row.id,
					'data-href': `/plans/${review.planId}?view=${encodeURIComponent(`rule:${row.id}`)}&focus=list`,
				},
				cells: [
					{ content: row.id === outside ? 'Out' : row.id, attrs: { class: 'e84-nowrap' } },
					row.text,
					{ content: row.storedTests || '—', attrs: { class: 'e84-num' } },
					...row.cells.map((cell) => boardCell(cell)),
				],
			})
		),
		scroll: true,
	})
}

function testsTable(detail: Detail) {
	const { plan } = detail
	if (!plan.tests.length) return html`<p class="e84-empty e84-empty--line">The plan has no test yet.</p>`
	return dataTable({
		columns: ['Test', 'Name', 'Requirements', 'Readiness', 'Checks'],
		rows: plan.tests.map((test) =>
			tableRow({
				attrs: {
					class: test.readiness === 'blocked' ? 'e84-tr--hot' : undefined,
					'data-key': `test-row:${test.id}`,
					'data-row': true,
					'data-label': test.id,
					'data-href': `#${test.id}`,
				},
				cells: [
					{ content: html`<a href="#${test.id}">${test.id}</a>`, attrs: { class: 'e84-nowrap' } },
					test.title,
					{ content: test.requirementIds.join(', ') || '—', attrs: { class: 'e84-muted' } },
					{
						content:
							test.gapIds.length && test.readiness === 'blocked'
								? statusMark({ state: 'blocking', label: `waits on ${test.gapIds.join(', ')}` })
								: statusMark({ state: test.readiness }),
						attrs: { class: 'e84-nowrap' },
					},
					{ content: plural(testAssertions(test).length, 'check'), attrs: { class: 'e84-nowrap e84-muted' } },
				],
			})
		),
		scroll: true,
	})
}

function questionsSection(planId: string, found: PlanContext, place: 'work' | 'record') {
	const open = found.questions.filter((question) => question.answer === null).length
	if ((place === 'work') !== open > 0) return ''
	const body = questionsList(planId, found.questions)
	return place === 'work'
		? section('questions', 'Questions', open, body, 'questions')
		: recordSection('questions', 'Questions', found.questions.length, body, false, 'questions')
}

function sideFrame(id: string, title: string, count: number | null, body: Html, region = '') {
	if (count === 0) return html`<div id="${id}" ${region ? html`data-region="${region}"` : ''} hidden></div>`
	return frame({
		title: html`${title}${count === null ? '' : html` <b>${count}</b>`}`,
		body,
		attrs: { id, ...(region ? { 'data-region': region } : {}) },
	})
}

function planSide(
	store: Store,
	context: Context,
	detail: Detail,
	found: PlanContext,
	state: FormState | null,
	allHistory: boolean
) {
	const approving = detail.approval.state === 'pending' || detail.approval.state === 'rejected'
	return html`<div class="e84-split__side e84-stack e84-plan-side">
		${decide(approvalPanel(store, context, detail, state), approving)}
		${sideFrame('gaps', 'Gaps of the plan', detail.plan.gaps.length, gapsList(detail), 'gaps')}
		${sideFrame('history', 'Version history', planHistory(store, detail.planId).length, planHistoryList(store, detail, allHistory), 'history')}
		${sideFrame('explorations', 'Explorations', found.explorations.length, explorationsTable(found.explorations), 'explorations')}
	</div>`
}

function referencesSection(context: Context, detail: Detail, latest: boolean) {
	const references = detail.plan.references ?? []
	const subject = `${detail.planId}@${detail.revision}`
	const editor = latest
		? recordForm({
				context,
				kind: 'references',
				id: 'references-edit',
				label: `References of ${subject}`,
				action: '/records/plan/edit',
				input: { reference: subject, expectSha256: detail.sha256 },
				next: `/plans/${subject}`,
				body: referencesEditor('refs', references),
				save: 'Save references',
			})
		: ''
	return fold({
		key: 'section:references',
		title: 'References',
		headingId: 'references-h',
		bodyId: 'references',
		count: references.length,
		row: true,
		body: html`${referenceList(references) || html`<p class="e84-empty e84-empty--line">No reference yet.</p>`}
		${editor}`,
	})
}

function lifecycleRow(planId: string) {
	return recordRow({
		key: 'record:lifecycle',
		label: 'Archive or delete',
		title: 'Archive or delete',
		note: `Archive hides ${planId} and stops new work. Delete removes it for good.`,
		actions: [
			recordAction({ action: 'archive', kind: 'plan', id: planId, after: '/', n: 1 }),
			recordAction({ action: 'delete', kind: 'plan', id: planId, after: '/', n: 2 }),
		],
	})
}

export function planPage(
	store: Store,
	context: Context,
	planId: string,
	revision: number,
	state: FormState | null = null,
	allHistory = false,
	chatting = false
): Page {
	const detail = planDetail(store, planId, revision)
	const { plan } = detail
	const subject = `${planId}@${revision}`
	const latest = detail.revision === detail.latestRevision
	const found = planContext(store, planId)
	const review = reviewOf(store, planId)
	const cost = planCost(store, planId)
	const meta = html`
		${statusMark({ state: detail.approval.state })}
		<span class="e84-muted">target <code>${plan.target.targetId}@${plan.target.revision}</code></span>
		<span class="e84-muted">mode <code>${found.status.mode}</code></span>
		<span class="e84-muted" title="${detail.sha256}">sha256 <code>${short(detail.sha256)}</code></span>
	`
	const pending = detail.pendingDecisions.length
		? notice({
				kind: 'info',
				content: html`${plural(detail.pendingDecisions.length, 'decision')}
				${detail.pendingDecisions.length === 1 ? 'waits' : 'wait'} for the next revision:
				${detail.pendingDecisions.map((item) => `${item.gapId} ${words(item.kind)}`).join(', ')}.`,
			})
		: ''
	const invalidated = detail.invalidatedDecisions.length
		? notice({
				kind: 'info',
				content: html`An edit invalidated decisions for
				${detail.invalidatedDecisions.map((item) => item.gapId).join(', ')}.`,
			})
		: ''
	const approving = detail.approval.state === 'pending' || detail.approval.state === 'rejected'
	const versions = planHistory(store, planId).length
	const actions = html`${latest ? formButton({ label: 'Edit plan', href: `/plans/${subject}/edit`, inline: true, attrs: { 'data-edit-key': true } }) : ''}
	${downloadMenu({ label: 'Export', base: `/plans/${subject}/export`, note: 'The HTML export is print-ready. Open it and print to PDF.' })}
	${recordAction({ action: 'archive', kind: 'plan', id: planId, after: '/' })}
	${recordAction({ action: 'delete', kind: 'plan', id: planId, after: '/' })}`
	const editLink = (hash: string) =>
		latest ? html`<a class="e84-section__link" href="/plans/${subject}/edit#${hash}">Edit</a>` : ''
	const rules = ruleBoard(review).rows.filter((row) => row.id !== outside).length
	const tabs = jumpLinks({
		links: [
			{ href: '#rules', label: 'Rules', count: rules },
			{ href: '#tests', label: 'Tests', count: plan.tests.length },
			{
				href: '#claims',
				label: 'Claims',
				count: found.claims.length,
				hot: found.waiting.some((item) => item.kind === 'claim'),
			},
			{
				href: found.questions.length ? '#questions' : '#gaps',
				label: 'Questions',
				count:
					found.questions.filter((question) => question.answer === null).length +
					plan.gaps.filter((gap) => gap.status === 'open').length,
				hot: review.items.some((item) => item.needs && item.blocking),
			},
			{ href: '#explorations', label: 'Explorations', count: found.explorations.length },
			{ href: '#runs', label: 'Runs', count: detail.runs.length },
			{ href: '#history', label: 'Versions', count: versions },
		].filter((link) => link.count > 0),
	})
	const main = html`<div class="e84-stack e84-plan-main">
		<p class="e84-lede">${plan.objective}</p>
		${questionsSection(planId, found, 'work')}
		${section('runs', 'Runs', detail.runs.length, runsTable(detail), 'plan-runs')}
		<section class="e84-sec" aria-labelledby="record-h">
			${sectionHeading({ title: 'Record', id: 'record-h' })}
			<div class="e84-stack e84-stack--tight">
				${recordSection('rules', 'Rules and builds', rules, rulesTable(review), approving)}
				${recordSection(
					'requirements',
					'Requirements and coverage',
					plan.requirements.length,
					html`<p class="e84-field__help">${planSummaryLine(plan)}</p>
						${requirementsTable(plan)}`,
					approving,
					'',
					editLink('edit-requirements')
				)}
				${recordSection(
					'tests',
					'Permanent tests',
					plan.tests.length,
					html`${testsTable(detail)}
					${fold({
						key: 'section:test-steps',
						title: 'Steps and checks of each test',
						headingId: 'test-steps',
						row: true,
						count: null,
						open: approving,
						body: html`<div class="e84-stack">
							${plan.tests.map((test) => testCard(detail, test, latest ? removeTest(context, detail, test) : ''))}
						</div>`,
					})}`,
					approving,
					'tests',
					editLink('edit-tests')
				)}
				${recordSection(
					'claims',
					'Claims',
					found.claims.length,
					html`<p class="e84-field__help">
							The merged claims of completed explorations.
							<a href="/plans/${planId}?view=all">Open them in All items</a>.
						</p>
						${claimsTable(planId, found.claims)}`,
					false,
					'claims'
				)}
				${questionsSection(planId, found, 'record')}
				${recordSection('decisions', 'Decisions', plan.decisions.length, decisionsList(plan), approving)}
				${linksSection(store, planId)} ${referencesSection(context, detail, latest)}
			</div>
			${lifecycleRow(planId)}
		</section>
		<p class="e84-note" data-region="plan-cost">
			Total cost ${cost.costUsd === null ? '—' : costText(cost.costUsd, cost.costPartial)}
		</p>
	</div>`
	const body = html`${heading({
			title: subject,
			crumbs: [
				['Plans', '/'],
				[planId, `/plans/${planId}`],
				[subject, null],
			],
			sub: null,
			meta,
			actions,
			references: referenceList(plan.references ?? []),
		})}
		${nextLine(store, context, subject, plan.gaps, review, found)} ${tabs}
		<div data-region="banners">
			${newerBanner(detail)} ${pending} ${invalidated} ${explorationBanners(found.explorations)}
		</div>
		<div class="e84-split e84-plan">${main} ${planSide(store, context, detail, found, state, allHistory)}</div>`
	return {
		title: subject,
		section: 'home',
		subjects: [
			`plan:${planId}`,
			'inbox',
			...detail.runs.map((run) => `run:${run.runId}`),
			...found.explorations.map((item) => `exploration:${item.explorationId}`),
		],
		body,
		crumbs: [
			['Plans', '/'],
			[planId, `/plans/${planId}`],
			[subject, null],
		],
		frame: `${planId}\\Plan @${revision}`,
		back: `/plans/${planId}?nav=plan`,
		nav: navigator(review, 'plan', null, {
			href: `/plans/${subject}?chat=list${allHistory ? '&history=all' : ''}`,
			active: chatting,
		}),
	}
}

function storedTestsEmpty(planId: string, completed: string | undefined) {
	return html`<div data-key="no-tests">
		${emptyNotice({
			what: 'No stored tests yet.',
			next: html`A stored test comes from the claims of a completed exploration. To store them, run
				<code>checkmate harvest ${completed ?? '<explorationId>'}</code>. To write a plan with tests, run
				<code>checkmate plan mode ${planId} plan --rationale "&lt;why&gt;"</code>, then
				<code>checkmate qa plan ${planId} --build &lt;build&gt;</code>.`,
		})}
	</div>`
}

export function requestPage(store: Store, context: Context, planId: string): Page {
	const { request, target } = planRequest(store, planId)
	const found = planContext(store, planId)
	const targetRef = `${target.profile.targetId}@${target.revision}`
	const targetLink = html`<a href="/settings/targets/${target.profile.targetId}?revision=${target.revision}"
		>${targetRef}</a
	>`
	const instances = [...new Set(found.explorations.map((item) => item.instanceId))]
	const sources = [...(request.context?.sources ?? []), ...(request.sourceContext ?? []).map((item) => item.uri)]
	const completed = found.explorations.filter((item) => item.state === 'completed').at(-1)?.explorationId
	const meta = html` ${statusMark({ state: 'requested', label: 'no revision yet' })}
		<span>target <code>${targetRef}</code></span>`
	const overview = facts({
		rows: [
			['Objective', request.objective],
			['Mode', found.status.mode],
			['Target', targetLink],
			[
				'Instance',
				instances.length
					? html`<span>${instances.join(', ')}</span>`
					: html`<span class="e84-muted">none yet</span>`,
			],
			[
				'Sources',
				sources.length
					? html`<ul>
							${sources.map((source) => html`<li><code>${source}</code></li>`)}
						</ul>`
					: html`<span class="e84-muted">none</span>`,
			],
			['Instructions', request.context?.instructions || false],
			[
				'Requirements',
				(request.requirements ?? []).length > 0 &&
					html`<ul>
						${(request.requirements ?? []).map((item) => html`<li><span>${item.id}</span> ${item.text}</li>`)}
					</ul>`,
			],
		],
	})
	const review = reviewOf(store, planId)
	const links = linksList(store, planId)
	const next =
		qaWork(store, context, planId, found.status, `/plans/${planId}/request`, 'request-next') ??
		html`<section
			class="e84-frame e84-frame--single e84-frame--titled"
			aria-labelledby="request-next"
			data-region="request-next"
		>
			<h2 class="e84-frame__title" id="request-next">Next</h2>
			${found.status.why.map((line) => html`<p class="e84-lower">${line}</p>`)}
			${found.status.next.map((line) => html`<code>${line}</code>`)}
		</section>`
	const actions = formButton({
		label: 'Edit request',
		href: `/plans/${planId}/request/edit`,
		inline: true,
		attrs: { 'data-edit-key': true },
	})
	const body = html`${heading({ title: planId, sub: request.objective, meta, actions, references: referenceList(request.references ?? []) })}
		${planBanner([], review)} ${next}
		${jumpLinks({
			links: [
				{ href: '#request', label: 'Request' },
				{ href: '#claims', label: 'Claims', count: found.claims.length },
				{
					href: '#questions',
					label: 'Questions',
					count: found.questions.filter((question) => question.answer === null).length,
				},
				{ href: '#explorations', label: 'Explorations', count: found.explorations.length },
				{ href: '#tests', label: 'Stored tests', count: 0 },
			],
		})}
		<div data-region="banners">${explorationBanners(found.explorations)}</div>
		<div class="e84-stack e84-stack--loose">
			${section('request', 'Request', null, overview)}
			${section(
				'claims',
				'Claims',
				found.claims.length,
				html`<p class="e84-field__help">The merged claims of completed explorations.</p>
					${claimsTable(planId, found.claims)}`,
				'claims'
			)}
			${section('questions', 'Questions', found.questions.length, questionsList(planId, found.questions), 'questions')}
			${section('explorations', 'Explorations', found.explorations.length, explorationsTable(found.explorations), 'explorations')}
			${section('links', 'Links', links.records.length, links.body, 'links')}
			${section('tests', 'Stored tests', 0, storedTestsEmpty(planId, completed), 'tests')}
		</div>`
	return {
		title: planId,
		section: 'home',
		subjects: [`plan:${planId}`, 'inbox', ...found.explorations.map((item) => `exploration:${item.explorationId}`)],
		body,
		crumbs: [
			['Plans', '/'],
			[planId, `/plans/${planId}`],
			['Request', null],
		],
		frame: `${planId}\\Plan request`,
		back: `/plans/${planId}?nav=plan`,
		nav: navigator(review, 'plan'),
	}
}

export function gapPage(
	store: Store,
	context: Context,
	planId: string,
	revision: number,
	gapId: string,
	state: FormState | null = null
): Page {
	const detail = planDetail(store, planId, revision)
	const { plan } = detail
	const latest = detail.revision === detail.latestRevision
	const fromRun =
		plan.gaps.some((item) => item.id === gapId) || !latest ? null : unadoptedRunGap(store, planId, gapId)
	const gap = plan.gaps.find((item) => item.id === gapId) ?? fromRun?.gap
	if (!gap) throw new Error(`Unknown gap ${gapId} in ${planId}@${revision}`)
	const subject = `${planId}@${revision}`
	const pending = detail.pendingDecisions.find((item) => item.gapId === gap.id)
	const decision = decisionFor(plan, gap)
	const tests = plan.tests.filter((test) => gapsAffecting([gap], test).length > 0)
	const requirements = plan.requirements.filter((requirement) => gap.requirementIds.includes(requirement.id))
	const runBanner = fromRun
		? notice({
				kind: 'info',
				content: html`This gap comes from run <a href="/runs/${fromRun.runId}">${fromRun.runId}</a>. Your answer
					adds it to ${planId}.`,
			})
		: ''
	let panel: Html
	const waits = Boolean(state || (latest && gap.status === 'open' && !pending))
	if (waits)
		panel = gapPanel(
			context,
			{
				action: `/plans/${subject}/gaps/${gap.id}`,
				cancel: `/plans/${subject}#${gap.id}`,
				sha256: detail.sha256,
				title: html`${planId} · ${gap.id} · ${words(gap.severity)}`,
				question: gap.question,
				staleMessage: `${planId} changed. Review it before you answer.`,
			},
			state ?? emptyState()
		)
	else if (pending)
		panel = recordPanel(
			'Answer recorded',
			html`<p class="e84-plan-subj">${statusMark({ state: pending.kind })} ${gap.id}</p>
				<blockquote>${pending.value}</blockquote>
				<p class="e84-field__help">
					By ${pending.actor}. The agent applies it in the next revision of ${planId}.
				</p>`
		)
	else if (decision)
		panel = recordPanel(
			'Decision',
			html`<p class="e84-plan-subj">${statusMark({ state: decision.kind })} ${gap.id}</p>
				<blockquote>${decision.value}</blockquote>
				<p class="e84-field__help">By ${decision.actor}. Rationale: ${decision.rationale}</p>`
		)
	else
		panel = recordPanel(
			'Answer gap',
			html`<p class="e84-field__help">Answer this gap on the latest revision.</p>
				<p>
					${formButton({ label: `Open ${planId}@${detail.latestRevision}`, href: `/plans/${planId}@${detail.latestRevision}/gaps/${gap.id}` })}
				</p>`
		)
	const meta = html` ${severityMark(gap)} ${statusMark({ state: gap.status })}
		<a href="/plans/${subject}">${subject}</a>`
	const work =
		latest && gap.status === 'open' && !pending
			? inbox(store).gaps.find((item) => item.planId === planId && item.gapId === gapId)?.work
			: null
	const body = html`${heading({ title: html`${planId} · ${gap.id}`, sub: gap.question, meta })}
		<div data-region="banners">${newerBanner(detail)} ${runBanner}</div>
		<div class="e84-split">
			<div class="e84-stack">
				<section class="e84-sec" aria-labelledby="consequence">
					${sectionHeading({ title: 'Consequence', id: 'consequence' })}
					<p class="e84-lede">${gap.consequence}</p>
				</section>
				${
					requirements.length
						? html`<section class="e84-sec" aria-labelledby="gap-requirements">
								${sectionHeading({ title: 'Requirements', id: 'gap-requirements' })}
								${dataTable({
									columns: ['ID', 'Requirement'],
									rows: requirements.map((requirement) =>
										tableRow({
											cells: [
												{ content: requirement.id, attrs: { class: 'e84-nowrap' } },
												html`${requirement.text}
													<div class="e84-muted">
														Source <code>${requirement.source}</code>
													</div>`,
											],
										})
									),
									scroll: true,
								})}
							</section>`
						: ''
				}
				<section class="e84-sec" aria-labelledby="gap-tests">
					${sectionHeading({ title: 'Affected tests', count: tests.length, id: 'gap-tests' })}
					${
						tests.length
							? html`<div class="e84-stack">${tests.map((test) => testCard(detail, test))}</div>`
							: html`<p class="e84-empty e84-empty--line">No test names this gap.</p>`
					}
				</section>
			</div>
			<aside class="e84-split__side" aria-label="Decision">
				${decide(html`${heldNotice(work ?? null)}${panel}`, waits)}
			</aside>
		</div>`
	return {
		title: `${planId} ${gap.id}`,
		section: 'home',
		crumbs: [
			['Plans', '/'],
			[planId, `/plans/${planId}`],
			[subject, `/plans/${subject}`],
			[gap.id, null],
		],
		frame: `${planId}\\${gap.id}`,
		back: `/plans/${subject}`,
		nav: navigator(reviewOf(store, planId), 'plan'),
		subjects: [`plan:${planId}`, 'inbox', ...(fromRun ? [`run:${fromRun.runId}`] : [])],
		body,
	}
}

function unadoptedRunGap(store: Store, planId: string, gapId: string) {
	const found = planRunGaps(store, planId).filter((item) => item.gap.id === gapId && !item.adopted)
	return found.length === 1 ? found[0] : null
}
