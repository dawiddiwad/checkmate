import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type Crumbs = Array<[string, string | null]>

export function crumbBar({ crumbs }: { crumbs: Crumbs | undefined }) {
	if (!crumbs?.length) return html``
	return html`<nav class="e84-crumb" aria-label="Path">
		${crumbs.map(([label, href], index) => [
			index ? html`<span class="e84-crumb__sep" aria-hidden="true"></span>` : '',
			href ? html`<a href="${href}">${label}</a>` : html`<span aria-current="page">${label}</span>`,
		])}
	</nav>`
}

export type Heading = {
	title: Html | string
	sub?: Html | string | null
	crumbs?: Crumbs
	meta?: Html | ''
	actions?: Html | ''
	extra?: Html | string
	references?: Html | ''
}

export function heading({ title, sub = null, crumbs, meta = '', actions = '', extra = '', references = '' }: Heading) {
	return html`<header class="e84-heading">
		<div class="e84-heading__text">
			${crumbs ? crumbBar({ crumbs }) : ''}
			<div class="e84-heading__title" data-heading>${title}</div>
			${meta ? html`<div class="e84-statline">${meta}</div>` : ''}
			${sub ? html`<p class="e84-lede">${sub}</p>` : ''}
		</div>
		${actions ? html`<div class="e84-actions">${actions}</div>` : ''}
		${references ? html`<div class="e84-heading__refs">${references}</div>` : ''} ${extra}
	</header>`
}
