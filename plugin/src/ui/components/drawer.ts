import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { button } from './button.ts'

export function closeButton({ href }: { href: string }) {
	return button({ label: 'Close', href, keyName: 'Esc', quiet: true, attrs: { 'data-close': true } })
}

export type Drawer = {
	back: string
	key: string
	label?: string
	path: Html | string
	slot: Html
	head: Html
	body: Html
}

export function drawer({ back, key, label, path, slot, head, body }: Drawer) {
	return html`<aside
		class="e84-drawer"
		aria-labelledby="record-title"
		data-drawer
		data-back="${back}"
		data-region="record"
		data-key="${key}"
	>
		<p class="e84-frame__title" aria-hidden="true">Examine${label ? ` ${label}` : ''}</p>
		<div class="e84-drawer__head">
			<p class="e84-drawer__path">${path}</p>
			${closeButton({ href: back })}
		</div>
		<div class="e84-drawer__body">${slot} ${head} ${body}</div>
	</aside>`
}

export type DrawerHead = {
	label: string
	tags: Html
	title: string
	titleText?: string
	facts?: Html | ''
	options?: Html[]
	onOwnPage?: boolean
}

export function drawerHead({ label, tags, title, titleText, facts = '', options = [], onOwnPage = false }: DrawerHead) {
	const heading = onOwnPage
		? html`<h1
				id="record-title"
				class="e84-drawer__question"
				${titleText === undefined ? '' : html`title="${titleText}"`}
			>
				${title}
			</h1>`
		: html`<h2 id="record-title" class="e84-drawer__question">${title}</h2>`
	return html`<section class="e84-drawer__top" tabindex="-1" data-sub data-label="${label}">
		<div class="e84-statline">${tags}</div>
		${heading} ${options.length ? html`<div class="e84-options" aria-label="Options">${options}</div>` : ''}
		${facts}
	</section>`
}
