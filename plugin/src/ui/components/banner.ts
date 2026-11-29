import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type BlockingBanner = {
	count: number
	title: string
	text: Html | string
	action: string
	href: string
	form?: 'bar' | 'dialog'
}

export function blockingBanner({ count, title, text, action, href, form = 'bar' }: BlockingBanner) {
	const answer = html`<div class="e84-banner__actions">
		<a class="e84-btn e84-btn--inverse" href="${href}">${action}</a>
	</div>`
	if (form === 'dialog')
		return html`<div class="e84-banner">
			<div class="e84-banner__box">
				<span class="e84-banner__tag" aria-hidden="true">Attention</span>
				<b class="e84-banner__figure">${String(count).padStart(2, '0')}</b>
				<b class="e84-banner__title">${title}</b>
				<span class="e84-banner__text">${text}</span>
				${answer}
			</div>
		</div>`
	return html`<div class="e84-banner e84-banner--bar">
		<div class="e84-banner__box">
			<div class="e84-banner__line">
				<b class="e84-banner__n">${count}</b> <b class="e84-banner__title">${title}.</b>
				<span class="e84-banner__text">${text}</span>
			</div>
			${answer}
		</div>
	</div>`
}
