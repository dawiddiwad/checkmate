import type { Store } from '../../store.ts'
import { pagedRuns, runList } from '../../views.ts'
import type { Page } from '../layout.ts'
import type { ListState, RunRow } from '../lists.ts'
import { blockingBanner } from '../components/banner.ts'
import type { TableColumn } from '../components/data-table.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { statusCounts } from '../components/status-mark.ts'
import { costText, html, time, words } from '../html.ts'
import { filterBar, listHref, listPage, listRegion, listState, pageTrail, runStatus, runsSpec } from '../lists.ts'

function rowLook(row: RunRow) {
	if (row.acceptance === 'pending') return 'e84-tr--hot'
	if (row.acceptance === 'approved') return 'e84-tr--dim'
	return undefined
}

function runRow(row: RunRow) {
	const href = `/runs/${row.runId}`
	const model = row.observedModels.join(', ') || '—'
	return tableRow({
		attrs: {
			'data-row': true,
			'data-key': `run:${row.runId}`,
			'data-href': href,
			'data-label': row.runId,
			class: rowLook(row),
		},
		cells: [
			{ content: html`<a class="e84-run-link" href="${href}">${row.runId}</a>`, attrs: { class: 'e84-nowrap' } },
			{ content: `${row.planId}@${row.revision}`, attrs: { class: 'e84-nowrap' } },
			runStatus(row),
			statusCounts({ counts: row.counts }),
			{ content: row.build, attrs: { class: 'e84-nowrap' } },
			{ content: row.instanceId, attrs: { class: 'e84-nowrap' } },
			row.coverage ? words(row.coverage) : 'running',
			{ content: html`${model} · ${costText(row.costUsd, row.costPartial)}`, attrs: { class: 'e84-nowrap' } },
			{ content: time(row.startedAt), attrs: { class: 'e84-num e84-nowrap' } },
		],
	})
}

const columns: Array<[string, string | null]> = [
	['Run', 'run'],
	['Plan', 'plan'],
	['State', 'status'],
	['Tests', null],
	['Build', 'build'],
	['Instance', 'instance'],
	['Coverage', 'coverage'],
	['Model · Cost', null],
	['Started', 'started'],
]

function header(state: ListState): TableColumn[] {
	return columns.map(([label, sort]) => {
		const sorted = sort === state.sort
		const look = label === 'Started' ? 'e84-num' : undefined
		if (!sorted) return { label, attrs: { class: look } }
		return {
			label: html`<span class="e84-run-sorted">${label}</span>`,
			attrs: { class: look, 'aria-sort': state.direction === 'asc' ? 'ascending' : 'descending' },
		}
	})
}

function waiting(store: Store) {
	const pending = runList(store).filter((row) => row.acceptance === 'pending')
	if (!pending.length) return ''
	const first = pending[0]
	return blockingBanner({
		count: pending.length,
		title: pending.length === 1 ? 'run awaits your decision' : 'runs await your decision',
		text: pending.map((row) => `${row.runId} of ${row.planId}@${row.revision}`).join(', '),
		action: `Open ${first.runId}`,
		href: `/runs/${first.runId}#decide`,
	})
}

export function runsPage(store: Store, params: URLSearchParams): Page {
	const spec = runsSpec(store)
	const { page, state } = listPage(listState(params, spec), (query) => pagedRuns(store, query))
	return {
		title: 'Runs',
		frame: 'Runs',
		section: 'runs',
		subjects: ['*'],
		address: listHref(spec, state),
		...pageTrail(spec, state, page.total, 'Runs'),
		body: html`${waiting(store)}
			<p class="e84-lede">Every run of every plan.</p>
			${filterBar(spec, state)}
			${listRegion(
				spec,
				state,
				page.total,
				dataTable({ columns: header(state), rows: page.rows.map(runRow), scroll: true })
			)}`,
	}
}
