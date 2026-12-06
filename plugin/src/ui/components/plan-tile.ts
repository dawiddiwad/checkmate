import type { Html } from '../html.ts'
import type { BoardBuild, BoardColumn } from './board.ts'
import { html } from '../html.ts'
import { boardCell } from './board.ts'
import { button } from './button.ts'

export type PlanRow = {
	index: number
	planId: string
	href: string
	status: Html | ''
	when: Html | string | null
	waitsOn: string | null
	objective: string
	summary: string
	cost: string | null
	board: Html
	cover: { checked: number; total: number }
	blocking: number
	findings: number
	defects: number
	next: { label: string; href: string; unblocks: boolean }
}

const meterCells = 10

export function planBoard({ builds, label, columns }: { builds: BoardBuild[]; label: string; columns: BoardColumn[] }) {
	if (!builds.length) return html`<span class="e84-planrow__board"></span>`
	return html`<span class="e84-board e84-board--text e84-planrow__board" role="img" aria-label="${label}">
		<span class="e84-board__row e84-board__cols" aria-hidden="true"
			>${columns.map((column) => html`<span class="e84-board__col" title="${column.title}">${column.label}</span>`)}</span
		>
		${builds.map(
			(build) =>
				html`<span class="e84-board__row" title="${build.build}"
					>${build.cells.map((state) => boardCell({ state, decorative: true }))}</span
				>`
		)}
	</span>`
}

export function coverMeter({ checked, total }: { checked: number; total: number }) {
	const share = total ? checked / total : 0
	const filled = Math.round(share * meterCells)
	const text = `${Math.round(share * 100)}% covered: ${checked} of ${total} rules checked on the latest build`
	return html`<span class="e84-meter e84-planrow__cover" role="img" aria-label="${text}" title="${text}"
		>${'▓'.repeat(filled)}${'░'.repeat(meterCells - filled)}</span
	>`
}

function count(value: number, name: string, waitsOnYou: boolean) {
	return html`<span class="e84-planrow__num${waitsOnYou ? ' e84-planrow__num--hot' : ''}" title="${value} ${name}"
		>${String(value).padStart(2, '0')}<span class="e84-sr"> ${name}</span></span
	>`
}

export const planRowHead = html`<div class="e84-frame__head e84-planrow__head" aria-hidden="true">
	<span></span><span>Plan</span><span>State</span><span>Subject</span><span class="e84-planrow__board">Board</span
	><span class="e84-planrow__cover">Cover</span><span class="e84-planrow__num">Blk</span
	><span class="e84-planrow__num">Def</span>
</div>`

export function planRow(row: PlanRow) {
	return html`<div
		class="e84-planrow"
		role="listitem"
		tabindex="-1"
		id="plan-${row.index}"
		data-row
		data-key="plan:${row.planId}"
		data-href="${row.href}"
		data-label="${row.planId}"
	>
		<span class="e84-planrow__pointer" aria-hidden="true"></span>
		<span class="e84-planrow__id e84-ell" title="${row.planId}">${row.planId}</span>
		<span class="e84-planrow__state">${row.status}</span>
		<h2 class="e84-planrow__subject" title="${row.objective}">${row.objective}</h2>
		${row.board} ${coverMeter(row.cover)} ${count(row.blocking, 'block testing', row.blocking > 0)}
		${count(row.defects, 'defects', false)}
		<div class="e84-planrow__more">
			<p class="e84-planrow__facts">
				${row.when ? html`<span class="e84-planrow__when">${row.when}</span>` : ''}
				${row.waitsOn ? html`<span class="e84-planrow__waits">· ${row.waitsOn}</span>` : ''}
				<span class="e84-planrow__sum" title="${row.summary}">${row.summary}</span>
				<span>${row.findings} to look at</span>
				${
					row.cost === null
						? ''
						: html`<span title="Reported cost across this plan’s explorations, chats, and structured runs"
								>Total cost ${row.cost}</span
							>`
				}
			</p>
			<div class="e84-planrow__act">
				${button({
					label: row.next.label,
					href: row.next.href,
					keyName: 1,
					emphasis: row.next.unblocks ? 'unblocks' : 'primary',
					mainAction: true,
					attrs: { 'data-option': true },
				})}
			</div>
		</div>
	</div>`
}

export function newChangeRow({ index }: { index: number }) {
	return html`<div
		class="e84-planrow e84-planrow--new"
		role="listitem"
		tabindex="-1"
		id="plan-${index}"
		data-row
		data-key="new:change"
		data-href="/new"
		data-label="New change"
	>
		<span class="e84-planrow__pointer" aria-hidden="true"></span>
		<h2 class="e84-planrow__id">New change</h2>
		<p class="e84-planrow__subject">Give a ticket. Checkmate makes a plan and starts the first test.</p>
		<div class="e84-planrow__more">
			<div class="e84-planrow__act">
				${button({
					label: 'New change',
					href: '/new',
					keyName: 1,
					emphasis: 'primary',
					mainAction: true,
					attrs: { 'data-option': true },
				})}
			</div>
		</div>
	</div>`
}
