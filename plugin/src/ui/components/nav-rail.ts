import type { Html } from '../html.ts'
import type { BoardCell } from './board.ts'
import { html } from '../html.ts'
import { boardCell } from './board.ts'
import { key } from './key.ts'

export type RailRow = {
	target: string
	href: string
	id: Html | string
	text: string
	end: Html
	current: boolean
	focusable: boolean
	kind?: 'link' | 'area' | 'rule'
	level?: number
	area?: string
	expanded?: boolean
	hidden?: boolean
}

export function railRow(row: RailRow) {
	return html`<a
		${row.hidden ? html`hidden` : ''}
		class="e84-rail__item${row.kind ? ` e84-rail__item--${row.kind}` : ''}"
		role="treeitem"
		aria-level="${row.level ?? 1}"
		aria-selected="${row.current ? 'true' : 'false'}"
		${row.expanded === undefined ? '' : html`aria-expanded="${row.expanded ? 'true' : 'false'}"`}
		${row.area ? html`data-in-area="${row.area}"` : ''}
		tabindex="${row.focusable ? '0' : '-1'}"
		href="${row.href}"
		data-nav
		data-target="${row.target}"
		data-label="${row.text}"
		><span class="e84-rail__id">${row.id}</span
		><span class="e84-rail__text" title="${row.text}">${row.text}</span>${row.end}</a
	>`
}

export function railCount({
	value,
	waitsOnYou = false,
	title,
}: {
	value: number | string
	waitsOnYou?: boolean
	title?: string
}) {
	return title === undefined
		? html`<b class="e84-rail__count${waitsOnYou ? ' e84-rail__count--hot' : ''}">${value}</b>`
		: html`<b class="e84-rail__count${waitsOnYou ? ' e84-rail__count--hot' : ''}" title="${title}">${value}</b>`
}

export function railCells({ cells }: { cells: BoardCell[] }) {
	return html`<span class="e84-rail__cells">${cells.map(boardCell)}</span>`
}

export function railBuilds({ builds }: { builds: Array<{ build: string; label: string }> }) {
	return html`<div class="e84-rail__builds" aria-hidden="true">
		<span>Rule</span
		><span class="e84-rail__cells"
			>${builds.map(
				(item, index) =>
					html`<span class="e84-rail__build" title="${item.build}"
						>${key({ name: index + 1 })}<span class="e84-rail__build-label">${item.label}</span></span
					>`
			)}</span
		>
	</div>`
}

export type Rail = { planId: string; buildCount: number; pinned: Html; board: Html; builds: Html; links: Html }

export function navRail({ planId, buildCount, pinned, board, builds, links }: Rail) {
	return html`<nav
		class="e84-frame e84-frame--single e84-rail"
		aria-label="Plan ${planId}"
		data-navigator
		data-builds="${buildCount}"
		data-region="navigator"
	>
		<h2 class="e84-frame__title"><span class="e84-sr">Plan </span>${planId}</h2>
		<div class="e84-rail__tree" role="tree" aria-label="Views of ${planId}">
			<p class="e84-rail__section" aria-hidden="true">Views</p>
			<div class="e84-rail__nav e84-rail__nav--tree" role="none">${pinned}</div>
			<div class="e84-rail__sec" role="none">
				<p class="e84-rail__section" aria-hidden="true">Rules</p>
				${board}
			</div>
			${
				buildCount
					? html`<div class="e84-rail__sec" role="none">
							<p class="e84-rail__section" aria-hidden="true">Builds</p>
							${builds}
						</div>`
					: ''
			}
			<p class="e84-rail__section" aria-hidden="true">Plan</p>
			<div class="e84-rail__nav" role="none">${links}</div>
		</div>
	</nav>`
}
