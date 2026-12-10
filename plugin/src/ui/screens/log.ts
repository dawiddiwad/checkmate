import type { Store } from '../../store.ts'
import { pagedOperations } from '../../views.ts'
import type { Page } from '../layout.ts'
import type { ListState } from '../lists.ts'
import type { TableColumn } from '../components/data-table.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { statusMark } from '../components/status-mark.ts'
import { html, join, shortId, time, words } from '../html.ts'
import { filterBar, listHref, listPage, listRegion, listState, logSpec, pageTrail, subjectLink } from '../lists.ts'

function reasons(response: unknown) {
	const list = (response as { reasons?: unknown })?.reasons
	return Array.isArray(list) ? list.map(String) : []
}

type LogRow = ReturnType<typeof pagedOperations>['rows'][number]

function logRow(row: LogRow) {
	const subjects = row.subjects.filter((subject) => subject !== `chat:${row.viaChat}`)
	const via = row.viaChat ? html` <a href="/chats/${row.viaChat}">via chat</a>` : ''
	return tableRow({
		attrs: { 'data-row': true, 'data-key': `op:${row.rowid}`, 'data-label': String(row.rowid) },
		cells: [
			{ content: row.command, attrs: { class: 'e84-nowrap' } },
			html`${statusMark({ state: row.status === 'rejected' ? 'rejected_operation' : row.status, label: words(row.status) })}${
				row.status === 'rejected' ? html`<p class="e84-note">${reasons(row.response).join(' ')}</p>` : ''
			}`,
			{ content: time(row.at), attrs: { class: 'e84-nowrap' } },
			{ content: html`${row.actor}${via}`, attrs: { class: 'e84-nowrap' } },
			subjects.length ? join(subjects.map(subjectLink), ' ') : html`<span class="e84-muted">no subject</span>`,
			{ content: html`<span title="${row.id}">${shortId(row.id)}</span>`, attrs: { class: 'e84-nowrap' } },
		],
	})
}

const columns: Array<[string, string | null]> = [
	['Command', 'command'],
	['Status', 'status'],
	['Time', 'time'],
	['Actor', 'actor'],
	['Subjects', null],
	['Operation', null],
]

function header(state: ListState): TableColumn[] {
	return columns.map(([label, sort]) =>
		sort === state.sort
			? {
					label: html`<span class="e84-run-sorted">${label}</span>`,
					attrs: { 'aria-sort': state.direction === 'asc' ? 'ascending' : 'descending' },
				}
			: label
	)
}

export function logPage(store: Store, params: URLSearchParams): Page {
	const spec = logSpec(store)
	const { page, state } = listPage(listState(params, spec), (query) => pagedOperations(store, query))
	return {
		title: 'Log',
		frame: 'Log',
		section: 'log',
		subjects: ['*'],
		address: listHref(spec, state),
		...pageTrail(spec, state, page.total, 'Log'),
		body: html`<p class="e84-lede">Every write to the workspace.</p>
			${filterBar(spec, state)}
			${listRegion(
				spec,
				state,
				page.total,
				dataTable({ columns: header(state), rows: page.rows.map(logRow), scroll: true })
			)}`,
	}
}
