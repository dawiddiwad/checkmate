import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type InstanceCard = {
	id: string
	mark: Html
	address: Html | string
	note: Html | string
	action: Html | string
	retired?: boolean
}

export function instanceCard({ id, mark, address, note, action, retired = false }: InstanceCard) {
	return html`<div
		class="e84-instance${retired ? ' e84-instance--retired' : ''}"
		role="listitem"
		id="instance-${id}"
		data-key="instance:${id}"
		aria-labelledby="instance-${id}-id"
	>
		<span class="e84-instance__mark">${mark}</span>
		<span class="e84-instance__id" id="instance-${id}-id">${id}</span>
		<span class="e84-instance__url">${address}</span>
		<span class="e84-instance__act">${action}</span>
		<span class="e84-instance__note">${note}</span>
	</div>`
}

export function instanceCards(rows: Html[]) {
	return html`<div class="e84-instances" role="list">${rows}</div>`
}
