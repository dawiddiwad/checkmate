import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type Tab = { href: string; label: Html | string; count?: number; hot?: boolean }

function tabLabel(tab: Tab) {
	return html`${tab.label}${tab.count === undefined ? '' : html` <b class="e84-tab__n">${tab.count}</b>`}`
}

export function pageTabs({ label, tabs, current }: { label: string; tabs: Tab[]; current: string }) {
	return html`<nav class="e84-tabs" aria-label="${label}">
		${tabs.map(
			(tab) =>
				html`<a class="e84-tab" href="${tab.href}" ${tab.href === current ? html`aria-current="page"` : ''}
					>${tabLabel(tab)}</a
				>`
		)}
	</nav>`
}

export function jumpLinks({ links }: { links: Tab[] }) {
	return html`<nav class="e84-tabs" aria-label="On this page">
		${links.map((link) => html`<a class="e84-tab${link.hot ? ' e84-tab--hot' : ''}" href="${link.href}">${tabLabel(link)}</a>`)}
	</nav>`
}
