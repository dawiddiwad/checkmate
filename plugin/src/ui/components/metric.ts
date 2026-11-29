import { html } from '../html.ts'

export type Metric = { value: number; name: string; waitsOnYou: boolean }

export function metrics({ items }: { items: Metric[] }) {
	return html`<div class="e84-metrics">
		${items.map(
			({ value, name, waitsOnYou }) =>
				html`<div
					class="e84-metric e84-metric--inline${waitsOnYou ? ' e84-metric--hot' : value ? '' : ' e84-metric--zero'}"
				>
					<span class="e84-metric__n">${String(value).padStart(2, '0')}</span
					><span class="e84-metric__label">${name}</span>
				</div>`
		)}
	</div>`
}
