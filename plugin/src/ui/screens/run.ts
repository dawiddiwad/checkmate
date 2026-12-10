import type { Store } from '../../store.ts'
import { evidenceBytes, inbox, planDetail, runDetail } from '../../views.ts'
import { decisionToken, planRevision, planRunGaps } from '../../plans.ts'
import type { EvidenceFile } from '../evidence.ts'
import type { FormState } from '../forms.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import type { Crumbs } from '../components/page-heading.ts'
import { resultCell } from '../components/board.ts'
import { button, formButton } from '../components/button.ts'
import { frame, sectionHeading } from '../components/frame.ts'
import type { TableCell } from '../components/data-table.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { evidenceList } from '../components/evidence-viewer.ts'
import { downloadMenu } from '../components/menu.ts'
import { notice } from '../components/notice.ts'
import { crumbBar } from '../components/page-heading.ts'
import { statusCounts, statusMark } from '../components/status-mark.ts'
import { testSteps } from '../components/test-steps.ts'
import { emptyState, heldNotice, recordPanel, returnFields, verdictPanel } from '../forms.ts'
import { costText, hasMetadata, html, join, metadataList, plural, short, time, words } from '../html.ts'
import { runStatus } from '../lists.ts'
import { navigator, reviewOf } from '../review.ts'
import { qaAction } from './plan.ts'

type Detail = ReturnType<typeof runDetail>
type Evidence = Detail['tests'][number]['evidence'][number]
type RunTest = Detail['tests'][number]
type Assertion = RunTest['assertions'][number]

function runFiles(store: Store, items: Evidence[]): EvidenceFile[] {
	return items.map((item) => ({
		name: item.name,
		mediaType: item.mediaType,
		size: item.size,
		href: `/evidence/${item.id}`,
		bytes: () => evidenceBytes(store, item.id).bytes,
	}))
}

function runEvidence(store: Store, items: Evidence[], supports: string) {
	return evidenceList({ files: runFiles(store, items), supports })
}

function tone(result: string | null) {
	if (result === 'failed') return ' e84-run-check--failed'
	if (result === 'inconclusive') return ' e84-run-check--unsure'
	if (result === 'not_checked') return ' e84-run-check--warn'
	return ''
}

function findingRefs(detail: Detail, reference: string) {
	const findings = detail.findings.filter((finding) => finding.assertionIds.includes(reference))
	if (!findings.length) return ''
	return html` ·
	${join(
		findings.map(
			(finding) =>
				html`<a href="${runItemHref(detail.runId, `finding:${finding.id}`)}" data-go>finding ${finding.id}</a>`
		),
		', '
	)}`
}

function shownId(test: RunTest, assertion: Assertion) {
	return `${test.testId}.${assertion.stepId ? `${assertion.stepId}.` : ''}${assertion.assertionId}`
}

function assertionRow(store: Store, detail: Detail, test: RunTest, assertion: Assertion) {
	const reference = `${test.testId}.${assertion.assertionId}`
	const aid = assertion.stepId ? `${assertion.stepId}.${assertion.assertionId}` : assertion.assertionId
	if (!assertion.result)
		return html`<li class="e84-run-check e84-run-check--waiting" id="${reference}" data-key="${reference}">
			<div class="e84-run-check__row">
				${resultCell({ result: null })}<span class="e84-run-check__id">${aid}</span>
				<div class="e84-run-check__text">
					${assertion.check}
					<div class="e84-run-check__seen">No result yet.</div>
				</div>
			</div>
		</li>`
	const open = assertion.result !== 'passed'
	return html`<li
		class="e84-run-check${tone(assertion.result)}"
		id="${reference}"
		data-key="${reference}"
		data-announce="${shownId(test, assertion)} ${words(assertion.result)}"
	>
		<details ${open ? html`open` : ''} data-open-key="${reference}">
			<summary class="e84-run-check__row">
				${resultCell({ result: assertion.result })}<span class="e84-run-check__id">${aid}</span>
				<div class="e84-run-check__text">
					${assertion.check}
					${
						assertion.observed
							? html`<div class="e84-run-check__seen">
									Observed: <code>${assertion.observed}</code>${findingRefs(detail, reference)}
								</div>`
							: ''
					}
				</div>
			</summary>
			<div class="e84-run-check__body">
				${assertion.reason ? html`<p class="e84-run-check__reason"><strong>Reason</strong> ${assertion.reason}</p>` : ''}
				<p class="e84-muted e84-note">${words(assertion.checkKind)} · ${words(assertion.result)}</p>
				${runEvidence(store, assertion.evidence, `${shownId(test, assertion)} ${assertion.check}`)}
			</div>
		</details>
	</li>`
}

function testState(test: RunTest, detail: Detail) {
	if (test.outcome) return statusMark({ state: test.outcome })
	if (detail.state === 'finalized') return statusMark({ state: 'not_run' })
	return test.assertions.some((assertion) => assertion.result)
		? statusMark({ state: 'running' })
		: statusMark({ state: 'waiting' })
}

function testShape(store: Store, detail: Detail, test: RunTest) {
	const planned = planRevision(store, detail.planId, detail.revision).plan.tests.find(
		(each) => each.id === test.testId
	)
	const row = (id: string) => {
		const assertion = test.assertions.find((each) => each.assertionId === id)
		return assertion ? assertionRow(store, detail, test, assertion) : ''
	}
	if (!planned)
		return html`<ul class="e84-run-checks">
			${test.assertions.map((assertion) => assertionRow(store, detail, test, assertion))}
		</ul>`
	return testSteps({
		testId: test.testId,
		body: planned.body,
		steps: planned.steps,
		assertions: planned.assertions,
		places: detail.request.environments[test.testId],
		assertion: (assertion) => row(assertion.id),
	})
}

function testCard(store: Store, detail: Detail, test: RunTest) {
	const passed = test.assertions.filter((assertion) => assertion.result === 'passed').length
	const recorded = test.assertions.filter((assertion) => assertion.result).length
	const announce = test.outcome ? `${test.testId} closed: ${words(test.outcome)}` : `${test.testId} running`
	return html`<article
		class="e84-run-card"
		id="${test.testId}"
		data-key="card:${test.testId}"
		data-announce="${announce}"
	>
		<header class="e84-run-card__head">
			${testState(test, detail)}
			<span class="e84-run-card__id">${test.testId}</span>
			<h3 class="e84-run-card__title">${test.title}</h3>
			<span class="e84-run-card__meta"
				>${passed} of ${test.assertions.length}
				passed${
					recorded < test.assertions.length ? ` · ${test.assertions.length - recorded} without result` : ''
				}</span
			>
		</header>
		${hasMetadata(test.metadata) ? html`<p class="e84-note">${metadataList(test.metadata)}</p>` : ''}
		${test.reason ? html`<p class="e84-note">${test.reason}</p>` : ''}
		${
			test.evidence.length
				? html`${sectionHeading({ title: 'Evidence', count: test.evidence.length })}
					${runEvidence(store, test.evidence, `${test.testId} ${test.title}`)}`
				: ''
		}
		${sectionHeading({ title: 'Checks', count: test.assertions.length })} ${testShape(store, detail, test)}
	</article>`
}

function outcomeCounts(detail: Detail) {
	const values: Record<string, number> = {}
	for (const test of detail.tests) if (test.outcome) values[test.outcome] = (values[test.outcome] ?? 0) + 1
	return values
}

function fact(label: string, value: Html | string) {
	return html`<div>
		<dt>${label}</dt>
		<dd>${value}</dd>
	</div>`
}

function strip(detail: Detail) {
	const result = detail.result
	return html`<dl class="e84-facts e84-facts--row" data-region="summary">
		${fact('Completion', result ? words(result.completion) : 'running')}
		${fact('Coverage', result ? words(result.coverage.status) : '—')}
		${fact('Tests', statusCounts({ counts: outcomeCounts(detail) }))}
		${fact('Cleanup', result ? words(result.cleanup.status) : '—')}
		${fact(detail.observedModels.length > 1 ? 'Dolls' : 'Doll', detail.observedModels.join(', ') || '—')}
		${fact('Cost', costText(detail.costUsd, detail.costPartial))}
	</dl>`
}

function runItemHref(runId: string, key: string, hash = '') {
	return `/runs/${runId}${key === 'summary' ? '' : `?item=${encodeURIComponent(key)}`}${hash}`
}

function findingCard(store: Store, detail: Detail, finding: Detail['findings'][number]) {
	const evidence = detail.tests.flatMap((test) => [
		...test.evidence,
		...test.assertions.flatMap((assertion) => assertion.evidence),
	])
	return html`<article class="e84-run-card" id="${finding.id}" data-key="card:${finding.id}">
		<header class="e84-run-card__head">
			${statusMark({ state: finding.type })} <span class="e84-run-card__id">${finding.id}</span>
			<h3 class="e84-run-card__title">${finding.title}</h3>
			<span class="e84-run-card__meta">${statusMark({ state: finding.severity })}</span>
		</header>
		<div class="e84-run-card__body">
			<div class="e84-compare">
				<div class="e84-compare__side">
					<span class="e84-muted">Expected</span>
					<p class="e84-prose">${finding.expected}</p>
				</div>
				<div class="e84-compare__side">
					<span class="e84-muted">Observed</span>
					<p class="e84-prose">${finding.observed}</p>
				</div>
			</div>
			${
				finding.reproduction.length
					? html`<div>
							<span class="e84-muted">Reproduction</span>
							<ol class="e84-steps">
								${finding.reproduction.map((step) => html`<li>${step}</li>`)}
							</ol>
						</div>`
					: ''
			}
			<p class="e84-muted e84-note">
				Assertions
				${join(
					finding.assertionIds.map((id) => assertionLink(detail.runId, id)),
					', '
				)}${finding.requirementIds.length ? ` · requirements ${finding.requirementIds.join(', ')}` : ''}
			</p>
			${hasMetadata(finding.metadata) ? html`<p class="e84-note">${metadataList(finding.metadata)}</p>` : ''}
			${sectionHeading({ title: 'Evidence', count: finding.evidenceIds.length })}
			${runEvidence(
				store,
				evidence.filter((item) => finding.evidenceIds.includes(item.id)),
				`${finding.id} ${finding.title}`
			)}
		</div>
	</article>`
}

function assertionLink(runId: string, reference: string) {
	const testId = reference.split('.')[0]
	return html`<a href="${runItemHref(runId, `test:${testId}`, `#${reference}`)}" data-go>${reference}</a>`
}

export type AdoptError = { gapId: string; message: Html | string }

function adoptForm(context: Context, detail: Detail, gapId: string, sha256: string) {
	return html`<form method="post" action="/runs/${detail.runId}/gaps/${gapId}" class="e84-run-adopt">
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="sha" value="${sha256}" />
		${
			context.actor
				? ''
				: html`<input
						class="e84-input"
						name="actor"
						required
						autocomplete="name"
						placeholder="Your name"
						aria-label="Your name"
					/>`
		}
		${formButton({ label: 'Bring into plan', inline: true })}
	</form>`
}

function gapCard(
	store: Store,
	context: Context,
	detail: Detail,
	gap: Detail['newGaps'][number],
	adoptError: AdoptError | null
) {
	const revision = planRevision(store, detail.planId)
	const latest = `${detail.planId}@${revision.plan.revision}`
	const adopted = planRunGaps(store, detail.planId).some(
		(item) => item.runId === detail.runId && item.adopted && item.gap.id === gap.id
	)
	return html`<div class="e84-run-card" id="${gap.id}" data-key="card:${gap.id}">
		<div class="e84-run-card__head">
			<span class="e84-run-card__id">${gap.id}</span> ${statusMark({ state: gap.severity })}
			${statusMark({ state: gap.status })}
			<span class="e84-run-card__meta"
				>affects ${[...gap.requirementIds, ...gap.testIds].join(', ') || 'the plan'}</span
			>
		</div>
		<p class="e84-prose">${gap.question}</p>
		<p class="e84-note">${gap.consequence}</p>
		<div class="e84-actions">
			${
				adopted
					? html`${statusMark({ state: 'resolved', label: 'in plan' })}
							<a href="/plans/${latest}#${gap.id}">${latest}</a>`
					: html`${formButton({ label: 'Answer', href: `/plans/${latest}/gaps/${gap.id}#answer`, inline: true })}
						${adoptForm(context, detail, gap.id, revision.sha256)}`
			}
		</div>
		${adoptError?.gapId === gap.id ? html`<p class="e84-field__error" role="alert">${adoptError.message}</p>` : ''}
	</div>`
}

function coverage(store: Store, detail: Detail) {
	const result = detail.result
	if (!result) return html`<p class="e84-empty e84-empty--line">Coverage is known when the run finishes.</p>`
	const plan = planDetail(store, detail.planId, detail.revision).plan
	const requirements = new Map(plan.requirements.map((item) => [item.id, item]))
	return dataTable({
		columns: ['ID', 'Requirement', 'Tests', 'Coverage'],
		rows: result.coverage.requirements.map((row) =>
			tableRow({
				cells: [
					{ content: row.requirementId, attrs: { class: 'e84-nowrap' } },
					html`${requirements.get(row.requirementId)?.text ?? ''}
					${row.reason ? html`<div class="e84-muted e84-note">${row.reason}</div>` : ''}
					${
						hasMetadata(requirements.get(row.requirementId)?.metadata)
							? html`<div class="e84-note">
									${metadataList(requirements.get(row.requirementId)?.metadata)}
								</div>`
							: ''
					}`,
					{ content: row.testIds.join(', ') || '–', attrs: { class: 'e84-nowrap' } },
					statusMark({ state: row.status }),
				],
			})
		),
		scroll: true,
		attrs: { class: 'e84-run-table' },
	})
}

function cleanup(detail: Detail) {
	const result = detail.result
	return html`<dl class="e84-facts e84-facts--wide">
		<dt>Cleanup</dt>
		<dd>
			${result ? html`${statusMark({ state: result.cleanup.status })} ${result.cleanup.reason}` : html`<span class="e84-muted">Not finished.</span>`}
		</dd>

		<dt>Attempts</dt>
		<dd>
			<ul class="e84-run-attempts">
				${detail.attempts.map(
					(attempt) =>
						html`<li>
							Attempt ${attempt.attempt} · ${time(attempt.startedAt)} · ${attempt.actor}
							${
								attempt.workerInterruptedAt
									? html` · Delegated worker interrupted ${time(attempt.workerInterruptedAt)}`
									: ''
							}
						</li>`
				)}
			</ul>
		</dd>

		<dt>Tool session</dt>
		<dd>${detail.toolSession}</dd>

		<dt>Target</dt>
		<dd>${detail.target}</dd>

		<dt>Instance</dt>
		<dd>
			<a href="/settings/targets/${detail.instance.targetId}#instance-${detail.instance.instanceId}"
				>${detail.instance.instanceId}</a
			>${detail.instance.environment ? html` · ${detail.instance.environment}` : ''}${detail.instance.retired ? html` · ${statusMark({ state: 'retired' })}` : ''}
		</dd>

		${
			detail.request.retestOf
				? html`
						<dt>Retest of</dt>
						<dd>
							<a href="/runs/${detail.request.retestOf}">${detail.request.retestOf}</a>
						</dd>
					`
				: ''
		}
	</dl>`
}

function inconclusiveList(detail: Detail) {
	const rows = detail.tests.flatMap((test) =>
		test.assertions
			.filter((assertion) => assertion.result === 'inconclusive')
			.map((assertion) => ({
				reference: `${test.testId}.${assertion.assertionId}`,
				reason: assertion.reason ?? '',
			}))
	)
	if (!rows.length) return ''
	return notice({
		kind: 'warn',
		content: html`<p>
			${plural(rows.length, 'check')} ${rows.length === 1 ? 'is' : 'are'} inconclusive:
			${join(
				rows.map((row) => html`${assertionLink(detail.runId, row.reference)} ${row.reason}`),
				'; '
			)}
		</p>`,
	})
}

function retestList(detail: Detail) {
	if (!detail.retest.length) return ''
	const labels = { fixed: 'Fixed', not_fixed: 'Not fixed', not_retested: 'Not retested' }
	return html`<div class="e84-field">
		<p class="e84-field__label">Retest verdicts</p>
		<ul class="e84-run-retests">
			${detail.retest.map((item) => html`<li><a href="/runs/${encodeURIComponent(item.runId)}?item=finding%3A${encodeURIComponent(item.findingId)}">${item.runId}/${item.findingId}</a> · ${item.title} · ${labels[item.verdict]} · ${item.testIds.join(', ')}</li>`)}
		</ul>
	</div>`
}

function acceptanceClaim(store: Store, runId: string) {
	return inbox(store).results.find((result) => result.runId === runId)?.work ?? null
}

export function decisionPanel(
	store: Store,
	context: Context,
	detail: Detail,
	state: FormState | null,
	extra: Html,
	foot: Html
) {
	const result = detail.result
	if (!result)
		return recordPanel(
			'Decision',
			html`<p class="e84-run-decision__subject">${detail.runId} is in progress.</p>
				<p class="e84-field__help">The decision opens when the run finishes. This page updates live.</p>
				${foot}`
		)
	if (result.acceptance === 'not_required')
		return recordPanel(
			'Decision',
			html`<p class="e84-field__help">The target policy does not require result acceptance.</p>
				${retestList(detail)} ${foot}`
		)
	const latest = result.latestDecision
	if (latest && !state)
		return recordPanel(
			'Decision',
			html`<p class="e84-run-decision__subject">
					${statusMark({ state: latest.verdict, label: latest.verdict === 'approved' ? 'accepted' : 'rejected' })}
					${detail.runId}
				</p>
				<p class="e84-field__help">
					By ${latest.actor} · ${time(latest.at)} · sha256 <code>${short(latest.sha256)}</code>
				</p>
				<blockquote class="e84-run-decision__quote">${latest.rationale}</blockquote>
				${retestList(detail)} ${foot}`,
			`${detail.runId} was ${latest.verdict === 'approved' ? 'accepted' : 'rejected'} by ${latest.actor}. Review it before you decide.`
		)
	return verdictPanel(
		context,
		{
			action: `/runs/${detail.runId}`,
			subject: detail.runId,
			question: `Accept ${detail.runId}?`,
			sha256: result.sha256,
			token: decisionToken(store, 'result', detail.runId),
			digestLabel: 'Result',
			approve: {
				value: 'accept',
				label: `Accept ${detail.runId}`,
				confirm: 'Confirm acceptance',
				summary: `Accept ${detail.runId} as the record of build ${detail.build}.`,
			},
			reject: {
				value: 'reject',
				label: 'Reject',
				confirm: 'Confirm rejection',
				summary: `Reject ${detail.runId}. Dependent plans stay blocked.`,
			},
			staleMessage: `${detail.runId} has a new result. Review it before you decide.`,
			extra,
			foot,
			intro: html`${heldNotice(acceptanceClaim(store, detail.runId))}${retestList(detail)}${inconclusiveList(detail)}`,
		},
		state ?? emptyState()
	)
}

function itemRow(
	runId: string,
	key: string,
	selected: string,
	label: string,
	cells: TableCell[],
	href = runItemHref(runId, key)
) {
	return tableRow({
		attrs: {
			'data-row': true,
			'data-key': key,
			'data-href': href,
			'data-label': label,
			class: key === selected ? 'is-open' : undefined,
		},
		cells: cells.map((value, index) =>
			index === 1
				? { content: html`<a class="e84-run-link" href="${href}">${label}</a>`, attrs: { class: 'e84-nowrap' } }
				: value
		),
	})
}

function section(id: string, title: string, rows: Html[], columns: string[]) {
	if (!rows.length) return ''
	return html`<section class="e84-sec" aria-labelledby="${id}">
		${sectionHeading({ title, count: rows.length, id })}
		${dataTable({ columns, rows, scroll: true, attrs: { class: 'e84-run-table' } })}
	</section>`
}

function passedCount(test: RunTest) {
	const passed = test.assertions.filter((assertion) => assertion.result === 'passed').length
	return `${passed} of ${test.assertions.length} checks passed`
}

function sentence(text: string) {
	return /[.!?]$/.test(text) ? text : `${text}.`
}

function nowrap(content: Html | string) {
	return { content, attrs: { class: 'e84-nowrap' } }
}

function notPassed(detail: Detail, selected: string) {
	const rows = detail.tests.flatMap((test) =>
		test.assertions
			.filter((assertion) => assertion.result && assertion.result !== 'passed')
			.map((assertion) => {
				const reference = `${test.testId}.${assertion.assertionId}`
				return itemRow(
					detail.runId,
					`check:${reference}`,
					selected,
					shownId(test, assertion),
					[
						nowrap(statusMark({ state: assertion.result ?? 'waiting' })),
						'',
						html`${sentence(assertion.check)}${
							assertion.observed
								? html` <span class="e84-muted">Observed: ${assertion.observed}</span>`
								: ''
						}`,
						nowrap(words(assertion.result ?? '')),
					],
					runItemHref(detail.runId, `test:${test.testId}`, `#${reference}`)
				)
			})
	)
	return section('not-passed', 'Not passed', rows, ['Result', 'Check', 'What happened', 'Kind'])
}

function runSections(detail: Detail, selected: string) {
	const result = detail.result
	const tests = detail.tests.map((test) =>
		itemRow(detail.runId, `test:${test.testId}`, selected, test.testId, [
			nowrap(testState(test, detail)),
			'',
			test.title,
			nowrap(passedCount(test)),
		])
	)
	const found = detail.findings.map((finding) =>
		itemRow(detail.runId, `finding:${finding.id}`, selected, finding.id, [
			nowrap(statusMark({ state: finding.severity })),
			'',
			finding.title,
			nowrap(words(finding.type)),
		])
	)
	const gaps = detail.newGaps.map((gap) =>
		itemRow(detail.runId, `gap:${gap.id}`, selected, gap.id, [
			nowrap(statusMark({ state: gap.severity })),
			'',
			gap.question,
			nowrap(words(gap.status)),
		])
	)
	const record = [
		itemRow(detail.runId, 'coverage', selected, 'Coverage', [
			nowrap(
				result
					? statusMark({ state: result.coverage.status })
					: statusMark({ state: 'pending', label: 'not known yet' })
			),
			'',
			result ? plural(result.coverage.requirements.length, 'requirement') : 'Known when the run finishes.',
		]),
		itemRow(detail.runId, 'cleanup', selected, 'Cleanup', [
			nowrap(
				result
					? statusMark({ state: result.cleanup.status })
					: statusMark({ state: 'pending', label: 'not finished' })
			),
			'',
			plural(detail.attempts.length, 'attempt'),
		]),
	]
	return html`<section class="e84-sec" aria-labelledby="overview">
			${sectionHeading({ title: 'Overview', id: 'overview' })} ${strip(detail)}
		</section>
		${notPassed(detail, selected)} ${section('tests', 'Tests', tests, ['Result', 'Test', 'Name', 'Checks'])}
		${section('findings', 'Findings', found, ['Severity', 'Finding', 'Title', 'Kind'])}
		${section('new-gaps', 'New gaps', gaps, ['State', 'Gap', 'Question', 'Kind'])}
		${section('record', 'Record', record, ['State', 'Record', 'Detail'])}`
}

function runCrumbs(detail: Detail, label: string | null): Crumbs {
	return [
		['Runs', '/runs'],
		[`${detail.planId}@${detail.revision}`, `/plans/${detail.planId}@${detail.revision}`],
		[detail.runId, label ? `/runs/${detail.runId}` : null],
		...(label ? [[label, null] as [string, null]] : []),
	]
}

function runHead(detail: Detail, label: string | null, execute: Html | '') {
	const result = detail.result
	return html`${crumbBar({ crumbs: runCrumbs(detail, label) })}
		<header class="e84-heading">
			<div class="e84-heading__text">
				<h2 class="e84-heading__title">${label ? `${detail.runId} · ${label}` : detail.runId}</h2>
				<p class="e84-statline" data-region="state">
					${runStatus({ state: detail.state, acceptance: detail.result?.acceptance ?? null })}
					<span class="e84-muted"
						>started ${time(detail.startedAt)}${result ? html` · finished ${time(result.finishedAt)}` : ''}
						· build ${detail.build} · instance ${detail.instance.instanceId}</span
					>
				</p>
			</div>
			${
				result?.acceptance === 'pending'
					? html`<div class="e84-actions">
							${button({ label: `Decide on ${detail.runId}`, href: '#decide', emphasis: 'unblocks' })}
						</div>`
					: ''
			}
			${execute ? html`<div class="e84-actions">${execute}</div>` : ''}
		</header>`
}

function waitsOnYou(detail: Detail) {
	return detail.result?.acceptance === 'pending' && !detail.result.latestDecision
}

function decisionSide(store: Store, context: Context, detail: Detail, state: FormState | null, selected: string) {
	const report = detail.result
		? downloadMenu({
				label: 'Download report',
				base: `/runs/${detail.runId}/report`,
				note: 'The HTML report is self-contained and print-ready. Open it and print to PDF. JUnit XML is for CI.',
				formats: ['html', 'md', 'json', 'junit'],
			})
		: html`<span class="e84-note">The report is ready when the run finishes.</span>`
	return html`<div class="e84-split__side">
		${frame({
			title: 'Decision',
			waitsOnYou: waitsOnYou(detail),
			element: 'div',
			attrs: { class: 'e84-run-decision' },
			body: decisionPanel(
				store,
				context,
				detail,
				state,
				returnFields({ key: selected }, runItemHref(detail.runId, selected)),
				html`<div class="e84-actions e84-run-decision__report">${report}</div>`
			),
		})}
	</div>`
}

export function runPage(
	store: Store,
	context: Context,
	runId: string,
	params: URLSearchParams = new URLSearchParams(),
	state: FormState | null = null,
	adoptError: AdoptError | null = null
): Page {
	const detail = runDetail(store, runId)
	const interruption = detail.attempts.at(-1)?.workerInterruptedAt
	const asked = adoptError ? `gap:${adoptError.gapId}` : (params.get('item') ?? 'summary')
	const test = detail.tests.find((item) => `test:${item.testId}` === asked)
	const finding = detail.findings.find((item) => `finding:${item.id}` === asked)
	const gap = detail.newGaps.find((item) => `gap:${item.id}` === asked)
	const record = asked === 'coverage' || asked === 'cleanup'
	const selected = test || finding || gap || record ? asked : 'summary'
	const label =
		test?.testId ?? finding?.id ?? gap?.id ?? (asked === 'coverage' ? 'Coverage' : record ? 'Cleanup' : null)
	const list = `/runs/${runId}`
	const main = test
		? testCard(store, detail, test)
		: finding
			? findingCard(store, detail, finding)
			: gap
				? gapCard(store, context, detail, gap, adoptError)
				: asked === 'coverage'
					? html`<section class="e84-sec" aria-labelledby="coverage">
							${sectionHeading({ title: 'Coverage', id: 'coverage' })} ${coverage(store, detail)}
						</section>`
					: asked === 'cleanup'
						? html`<section class="e84-sec" aria-labelledby="cleanup">
								${sectionHeading({ title: 'Cleanup and attempts', id: 'cleanup' })} ${cleanup(detail)}
							</section>`
						: runSections(detail, selected)
	return {
		title: label ? `${runId} · ${label}` : runId,
		frame: label ? `Runs\\${runId}\\${label}` : `Runs\\${runId}`,
		section: 'runs',
		subjects: [`run:${runId}`, 'inbox', ...(detail.result ? [] : [`plan:${detail.planId}`])],
		status: adoptError ? 422 : undefined,
		crumbs: [
			['Plans', '/'],
			[detail.planId, `/plans/${detail.planId}`],
			[runId, label ? list : null],
			...(label ? [[label, null] as [string, null]] : []),
		],
		back: label ? list : `/plans/${detail.planId}@${detail.revision}`,
		nav: navigator(reviewOf(store, detail.planId), 'plan'),
		body: html`${runHead(
				detail,
				label,
				detail.result
					? ''
					: qaAction(store, context, {
							type: 'qa.execute',
							subject: runId,
							action: `/runs/${runId}/qa/execute`,
							label: `Execute ${runId}`,
							back: `/runs/${runId}`,
						})
			)}
			${
				!detail.result && interruption
					? notice({
							kind: 'info',
							content: html`<b>Delegated worker interrupted ${time(interruption)}.</b> Recorded results
								stay. Run <code>checkmate run resume ${runId}</code> to continue. To end the run, use
								<code>checkmate run finish ${runId}</code> with a completion and cleanup result.`,
						})
					: ''
			}
			<div class="e84-split">
				<div
					class="e84-stack"
					aria-label="${label ?? 'Overview'}"
					data-region="run-detail"
					data-key="detail:${selected}"
					data-stale-message="This run changed. Review it before you decide."
				>
					${main}
				</div>
				${decisionSide(store, context, detail, state, selected)}
			</div>`,
	}
}

export function runSummary(store: Store, runId: string) {
	const detail = runDetail(store, runId)
	const failed = detail.tests.flatMap((test) =>
		test.assertions
			.filter((assertion) => assertion.result && assertion.result !== 'passed')
			.map(
				(assertion) =>
					html`<dt><code>${shownId(test, assertion)}</code></dt>
						<dd>
							${statusMark({ state: assertion.result ?? 'waiting' })}
							${sentence(assertion.check)}${assertion.observed ? html` Observed: ${assertion.observed}` : ''}
						</dd>`
			)
	)
	return html`${strip(detail)}
	${failed.length ? html`<dl class="e84-facts" aria-label="Not passed">${failed}</dl>` : ''}`
}

export function runDecision(store: Store, context: Context, runId: string, state: FormState | null, extra: Html) {
	return decisionPanel(store, context, runDetail(store, runId), state, extra, html``)
}
