import type { Store } from '../../store.ts'
import type { PlanListRow } from '../../views.ts'
import { findingList, needsYou, planList } from '../../views.ts'
import type { Page } from '../layout.ts'
import type { Review } from '../review.ts'
import { board, boardKey } from '../components/board.ts'
import { metrics } from '../components/metric.ts'
import { heading } from '../components/page-heading.ts'
import { newChangeTile, planTile } from '../components/plan-tile.ts'
import { statusMark, wordMark } from '../components/status-mark.ts'
import { costText, duration, html, plural, words } from '../html.ts'
import { boardColumns, buildLabel, reviewHref, reviewOf, verdictLine } from '../review.ts'
import { button } from '../components/button.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { planRequest } from '../../plans.ts'
import { archivedRecords } from '../../record-state.ts'
import { recordAction, recordRow } from '../record-form.ts'

function planBoard(review: Review) {
	const builds = review.map.builds.slice(-2)
	const from = review.map.builds.length - builds.length
	const cols = boardColumns(review)
	return board({
		label: `Rules against the last ${plural(builds.length, 'build')}`,
		columns: cols.map((column) => ({ label: column.label, title: column.title })),
		builds: builds.map((build, index) => ({
			build: build.build,
			label: buildLabel(review, build.build),
			cells: cols.map((column) => column.cells[from + index]),
		})),
	})
}

function nextStep(review: Review) {
	const verdict = verdictLine(review)
	const href = (view: string) => reviewHref(review.planId, view, '&focus=list')
	if (verdict.blocking)
		return { label: `Answer ${plural(verdict.blocking, 'blocking question')}`, href: href('needs'), unblocks: true }
	if (verdict.findings)
		return { label: `Look at ${plural(verdict.findings, 'finding')}`, href: href('needs'), unblocks: false }
	if (verdict.open)
		return { label: `Answer ${plural(verdict.open, 'question')}`, href: href('needs'), unblocks: false }
	if (review.items.some((item) => item.needs))
		return { label: 'Decide what waits', href: href('needs'), unblocks: false }
	if (review.running)
		return { label: 'Watch the testers', href: `/explorations/${review.running.explorationId}`, unblocks: false }
	return { label: 'Open the plan', href: href('all'), unblocks: false }
}

const roleWords: Record<string, string> = {
	oracle: 'oracle',
	qa: 'QA',
	factory: 'the factory',
	none: 'nobody',
}

function buildSummary(verdict: ReturnType<typeof verdictLine>, tested: boolean) {
	const parts = [
		verdict.defects
			? `${plural(verdict.defects, 'open defect')}${verdict.critical ? `, ${verdict.critical} critical` : ''}`
			: null,
		verdict.open ? `${plural(verdict.open, 'question')} open` : null,
	].filter(Boolean)
	if (parts.length) return parts.join(' · ')
	return tested ? 'Nothing open' : 'No build tested yet'
}

function tile(review: Review, plan: PlanListRow, runDefects: number, index: number) {
	const { loop, costUsd, costPartial } = plan
	const verdict = verdictLine(review)
	const latest = review.map.builds.at(-1)
	const last = review.explorations.at(-1)
	const ended = !review.running && last && ['stopped', 'interrupted'].includes(last.state) ? last : null
	const status = review.running
		? wordMark({ state: 'testing', label: 'Testing' })
		: ended
			? statusMark({ state: ended.state })
			: loop
				? statusMark({ state: loop.state })
				: ''
	const when = review.running
		? html`${review.phase ?? words(review.running.state)} ·
				<span data-since="${review.running.startedAt}"
					>${duration(Date.now() - Date.parse(review.running.startedAt))}</span
				>`
		: null
	return planTile({
		index,
		planId: review.planId,
		href: reviewHref(review.planId, 'needs'),
		status,
		when,
		waitsOn: loop && !review.running ? `waits on ${roleWords[loop.waitsOn]}` : null,
		objective: review.objective,
		summary: buildSummary(verdict, Boolean(latest)),
		cost: costUsd === null ? null : costText(costUsd, costPartial),
		board: planBoard(review),
		metrics: metrics({
			items: [
				{ value: verdict.blocking, name: 'block testing', waitsOnYou: verdict.blocking > 0 },
				{ value: verdict.findings, name: 'to look at', waitsOnYou: false },
				{ value: verdict.defects + runDefects, name: 'defects', waitsOnYou: false },
			],
		}),
		next: nextStep(review),
	})
}

export function homePage(store: Store): Page {
	const { problems } = needsYou(store)
	const runDefects = new Map<string, number>()
	for (const { planId } of findingList(store, { open: true }))
		runDefects.set(planId, (runDefects.get(planId) ?? 0) + 1)
	const latest = (review: ReturnType<typeof reviewOf>, since: string) =>
		[since, ...review.explorations.map((item) => item.startedAt)].sort().at(-1)!
	const listed = planList(store).map((plan) => {
		const review = reviewOf(store, plan.planId)
		return {
			plan,
			review,
			blocking: verdictLine(review).blocking,
			needs: review.items.some((item) => item.needs),
			at: latest(review, plan.since),
		}
	})
	listed.sort(
		(a, b) =>
			Number(b.blocking > 0) - Number(a.blocking > 0) ||
			Number(b.needs) - Number(a.needs) ||
			b.at.localeCompare(a.at) ||
			a.plan.planId.localeCompare(b.plan.planId)
	)
	const plans = listed.map((each) => each.plan)
	const archived = archivedRecords(store, 'plan').length
	const reviews = listed.map((each) => each.review)
	const blocking = reviews.reduce((sum, review) => sum + verdictLine(review).blocking, 0)
	const testing = reviews.filter((review) => review.running).length
	const subtitle = html`${plural(plans.length, 'plan')} · ${testing} testing
	now${
		blocking > 0
			? html` ·
					<b class="sc-hot"
						>${plural(blocking, 'question')} ${blocking === 1 ? 'blocks' : 'block'} testing</b
					>`
			: ''
	}`
	const body = html`<div class="sc-plans" role="list" aria-label="Plans" data-list>
		${listed.map(({ plan, review }, index) => tile(review, plan, runDefects.get(plan.planId) ?? 0, index))}${newChangeTile(
			{ index: reviews.length }
		)}
	</div>`
	return {
		title: 'Plans',
		section: 'home',
		subjects: [
			'inbox',
			...plans.map((plan) => `plan:${plan.planId}`),
			...reviews.flatMap((review) => review.explorations.map((item) => `exploration:${item.explorationId}`)),
		],
		crumbs: [['Plans', null]],
		back: null,
		body: html`<div data-region="home">
			${heading({
				title: 'Plans',
				sub: plans.length ? subtitle : null,
				extra: boardKey,
				actions: archived ? button({ label: `Archived ${archived}`, href: '/archived', quiet: true }) : '',
			})}
			${
				problems.length
					? html`<ul class="sc-note">
							${problems.map(({ reason }) => html`<li>${reason}</li>`)}
						</ul>`
					: ''
			}
			${body}
		</div>`,
	}
}

export function archivedPage(store: Store): Page {
	const plans = archivedRecords(store, 'plan')
	const rows = plans.map(({ id }) =>
		recordRow({
			key: `archived-plan:${id}`,
			label: id,
			title: html`<span class="sc-mono">${id}</span>`,
			note: planRequest(store, id).request.objective,
			actions: [
				recordAction({ action: 'unarchive', kind: 'plan', id, after: '/archived', n: 1 }),
				recordAction({ action: 'delete', kind: 'plan', id, after: '/archived', n: 2 }),
			],
		})
	)
	return {
		title: 'Archived plans',
		section: 'home',
		subjects: ['inbox', ...plans.map(({ id }) => `plan:${id}`)],
		crumbs: [
			['Plans', '/'],
			['Archived', null],
		],
		back: '/',
		body: html`<div data-region="archived">
			${heading({
				title: 'Archived plans',
				sub: 'An archived plan is hidden and gets no new work. Unarchive brings it back. Delete removes it for good.',
			})}
			${
				rows.length
					? html`<div class="sc-stack is-tight" role="list" aria-label="Archived plans" data-list>
							${rows}
						</div>`
					: emptyNotice({ what: 'No archived plan.', next: 'Archive a plan from its page.' })
			}
		</div>`,
	}
}
