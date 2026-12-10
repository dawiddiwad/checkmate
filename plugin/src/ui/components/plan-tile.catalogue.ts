import type { Html } from '../html.ts'
import type { PlanRow } from './plan-tile.ts'
import { html } from '../html.ts'
import { newChangeRow, planBoard, planRow, planRowHead } from './plan-tile.ts'
import { statusMark, wordMark } from './status-mark.ts'

const row: PlanRow = {
	index: 0,
	planId: 'checkout',
	href: '#',
	status: statusMark({ state: 'needs_answers' }),
	when: null,
	waitsOn: 'waits on oracle',
	objective: 'Checkout applies coupons before tax',
	summary: '2 open defects · 3 questions open',
	cost: '$0.42',
	board: planBoard({
		label: 'Rules against the last 2 builds',
		columns: [
			{ label: 'R1', title: 'A standard order totals 400 PLN.' },
			{ label: 'Out', title: 'Outside the rules' },
		],
		builds: [
			{ build: 'build-1', label: 'B1', cells: ['passed', 'not_checked'] },
			{ build: 'build-2', label: 'B2', cells: ['failed', 'question'] },
		],
	}),
	cover: { checked: 1, total: 2 },
	blocking: 1,
	findings: 2,
	defects: 0,
	next: { label: 'Answer 1 blocking question', href: '#', unblocks: true },
}

function list(content: Html) {
	return html`<div class="e84-plans__list" role="list" aria-label="Example">${planRowHead}${content}</div>`
}

function selected(content: Html) {
	return list({ html: content.html.replace('class="e84-planrow"', 'class="e84-planrow is-sel"') })
}

export const examples: Array<[string, Html | string]> = [
	['planRow blocked', list(planRow(row))],
	['planRow blocked, selected', selected(planRow(row))],
	[
		'planRow testing',
		list(
			planRow({
				...row,
				index: 1,
				planId: 'login',
				status: wordMark({ state: 'testing', label: 'Testing' }),
				waitsOn: null,
				cost: null,
				blocking: 0,
				next: { label: 'Watch the replicants', href: '#', unblocks: false },
			})
		),
	],
	[
		'planRow long title and long head line',
		selected(
			planRow({
				...row,
				index: 3,
				planId: 'basket',
				when: 'B2 fixture-build-2-with-a-long-name · 3 h',
				objective:
					'Explore the basket, coupons, and the gift card flow: merging a guest basket at sign-in, stacking a coupon with a gift card, and the refund of a split payment.',
			})
		),
	],
	['newChangeRow', list(newChangeRow({ index: 2 }))],
]
