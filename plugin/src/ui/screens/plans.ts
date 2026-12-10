import type { Store } from '../../store.ts'
import type { PlanListRow } from '../../views.ts'
import { findingList, needsYou, planList } from '../../views.ts'
import type { Page } from '../layout.ts'
import type { Review } from '../review.ts'
import { basename } from 'node:path'
import { blockingBanner } from '../components/banner.ts'
import { boardKey } from '../components/board.ts'
import { logo } from '../components/brand.ts'
import { frame } from '../components/frame.ts'
import { key } from '../components/key.ts'
import { metrics } from '../components/metric.ts'
import { notice } from '../components/notice.ts'
import { newChangeRow, planBoard, planRow, planRowHead } from '../components/plan-tile.ts'
import { statusMark, wordMark } from '../components/status-mark.ts'
import { costText, duration, html, plural, words } from '../html.ts'
import { boardColumns, buildLabel, reviewHref, reviewOf, verdictLine } from '../review.ts'
import { button } from '../components/button.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { planRequest } from '../../plans.ts'
import { archivedRecords } from '../../record-state.ts'
import { recordAction, recordRow } from '../record-form.ts'

function boardOf(review: Review) {
	const builds = review.map.builds.slice(-2)
	const from = review.map.builds.length - builds.length
	const cols = boardColumns(review)
	return planBoard({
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
		return { label: 'Watch the replicants', href: `/explorations/${review.running.explorationId}`, unblocks: false }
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

function coverOf(review: Review) {
	const cells = review.map.rows.map((row) => row.cells.at(-1)?.status ?? 'not_checked')
	return { checked: cells.filter((status) => status !== 'not_checked').length, total: cells.length }
}

function row(review: Review, plan: PlanListRow, runDefects: number, index: number) {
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
	return planRow({
		index,
		planId: review.planId,
		href: reviewHref(review.planId, 'needs'),
		status,
		when,
		waitsOn: loop && !review.running ? `waits on ${roleWords[loop.waitsOn]}` : null,
		objective: review.objective,
		summary: buildSummary(verdict, Boolean(latest)),
		cost: costUsd === null ? null : costText(costUsd, costPartial),
		board: boardOf(review),
		cover: coverOf(review),
		blocking: verdict.blocking,
		findings: verdict.findings,
		defects: verdict.defects + runDefects,
		next: nextStep(review),
	})
}

const keys = html`<div class="e84-hints">
	<span class="e84-hint">${key({ name: '↑' })}${key({ name: '↓' })} Move</span>
	<span class="e84-hint">${key({ name: '↵' })} Open</span>
	<span class="e84-hint">${key({ name: '1' })} Next step</span>
	<span class="e84-hint"><kbd class="e84-key e84-key--hot">8</kbd> Answer</span>
	<span class="e84-hint">${key({ name: '/' })} Find</span>
	<span class="e84-hint">${key({ name: '?' })} Keys</span>
</div>`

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
	const blocked = listed.filter((each) => each.blocking > 0)
	const blocking = blocked.reduce((sum, each) => sum + each.blocking, 0)
	const testing = reviews.filter((review) => review.running).length
	const waiting = reviews.reduce((sum, review) => sum + review.items.filter((item) => item.needs).length, 0)
	const defects = listed.reduce(
		(sum, each) => sum + verdictLine(each.review).defects + (runDefects.get(each.plan.planId) ?? 0),
		0
	)
	const costs = plans.filter((plan) => plan.costUsd !== null)
	const cost = costs.reduce((sum, plan) => sum + (plan.costUsd ?? 0), 0)
	const banner = blocked.length
		? blockingBanner({
				count: blocking,
				title: `${blocking === 1 ? 'Question blocks' : 'Questions block'} testing`,
				text: `in ${plural(blocked.length, 'plan')}`,
				action: 'Answer',
				href: reviewHref(blocked[0].plan.planId, 'needs', '&focus=list'),
				form: 'dialog',
			})
		: ''
	const totals = frame({
		title: 'Totals',
		body: html`${metrics({
			items: [
				{ value: waiting, name: waiting === 1 ? 'item needs you' : 'items need you', waitsOnYou: waiting > 0 },
				{ value: defects, name: defects === 1 ? 'open defect' : 'open defects', waitsOnYou: false },
				{ value: testing, name: 'testing now', waitsOnYou: false },
			],
		})}${
			costs.length
				? html`<div class="e84-muted" title="Reported cost across all plans">
						${costText(
							cost,
							costs.some((plan) => plan.costPartial)
						)}
						spent
					</div>`
				: ''
		}`,
	})
	return {
		title: 'Plans',
		frame: 'Plans — what waits on you first',
		section: 'home',
		subjects: [
			'inbox',
			...plans.map((plan) => `plan:${plan.planId}`),
			...reviews.flatMap((review) => review.explorations.map((item) => `exploration:${item.explorationId}`)),
		],
		crumbs: [['Plans', null]],
		back: null,
		head: html`<header class="e84-head" data-region="home-head">
			${logo()}
			<span class="e84-muted"
				>Workspace ${basename(store.workspace)} · ${plural(plans.length, 'plan')} · ${testing} testing now</span
			>
			${archived ? button({ label: `Archived ${archived}`, href: '/archived', quiet: true }) : ''}
		</header>`,
		side: html`<aside class="e84-col e84-col--side" aria-label="Summary" data-region="home-side">
			${banner} ${totals} ${frame({ title: 'Keys', body: keys })}
		</aside>`,
		body: html`<div class="e84-plans" data-region="home">
			${
				problems.length
					? notice({
							kind: 'warn',
							content: html`${problems.map(({ reason }) => html`<p class="e84-lower">${reason}</p>`)}`,
						})
					: ''
			}
			<div class="e84-plans__list" role="list" aria-label="Plans" data-list data-scroll-inner>
				${planRowHead}
				${listed.map(({ plan, review }, index) => row(review, plan, runDefects.get(plan.planId) ?? 0, index))}${newChangeRow(
					{ index: reviews.length }
				)}
			</div>
			<div class="e84-frame__foot"><span>Board:</span> ${boardKey}</div>
		</div>`,
	}
}

export function archivedPage(store: Store): Page {
	const plans = archivedRecords(store, 'plan')
	const rows = plans.map(({ id }) =>
		recordRow({
			key: `archived-plan:${id}`,
			label: id,
			title: id,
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
		body: html`<div class="e84-stack" data-region="archived">
			<p class="e84-lede">
				An archived plan is hidden and gets no new work. Unarchive brings it back. Delete removes it for good.
			</p>
			${
				rows.length
					? html`<div class="e84-stack e84-stack--tight" role="list" aria-label="Archived plans" data-list>
							${rows}
						</div>`
					: emptyNotice({ what: 'No archived plan.', next: 'Archive a plan from its page.' })
			}
		</div>`,
	}
}
