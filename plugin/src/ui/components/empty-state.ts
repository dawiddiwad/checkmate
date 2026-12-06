import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type EmptyNotice = { what: string; next: Html | string; extra?: Html | '' }

export function emptyNotice({ what, next, extra = '' }: EmptyNotice) {
	return html`<div class="e84-empty">
		<span class="e84-empty__art" aria-hidden="true">· · · · · · · · · ·</span>
		<b class="e84-empty__title">${what}</b>
		<p class="e84-empty__text">${next}</p>
		${extra}
	</div>`
}

export function emptyLine({ text }: { text: Html | string }) {
	return html`<p class="e84-empty e84-empty--line">${text}</p>`
}
