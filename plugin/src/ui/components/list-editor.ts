import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type ListEditor = {
	name: string
	label: string
	items: Html[]
	template: Html
	add: string
	scalar?: boolean
	keyBy?: string
	help?: string
}

export type ListItem = {
	title: Html | string
	body: Html
	base?: unknown
	noun: string
	fixed?: boolean
	summary?: Html | string
}

export function listItem({ title, body, base, noun, fixed = false, summary }: ListItem) {
	const moves = html`<button
			type="button"
			class="e84-btn e84-btn--quiet e84-btn--inline"
			data-item-move="-1"
			title="Alt+↑"
		>
			Move up
		</button>
		<button type="button" class="e84-btn e84-btn--quiet e84-btn--inline" data-item-move="1" title="Alt+↓">
			Move down
		</button>`
	const folded = summary !== undefined
	const head = folded
		? html`<button
				type="button"
				class="e84-list-ed__toggle"
				data-fold-toggle
				aria-expanded="false"
				title="→ opens, ← closes"
			>
				<span class="e84-list-ed__title" data-item-title>${title}</span>
				<span class="e84-list-ed__sum" data-item-summary>${summary}</span>
			</button>`
		: html`<span class="e84-list-ed__title" data-item-title>${title}</span>`
	return html`<li
		class="e84-list-ed__item"
		data-item
		data-noun="${noun}"
		${folded ? html`data-fold` : ''}
		${base === undefined ? '' : html`data-base="${JSON.stringify(base)}"`}
	>
		<div class="e84-list-ed__head">
			${head}
			<span class="e84-list-ed__btns">
				${fixed ? '' : moves}
				<button
					type="button"
					class="e84-btn e84-btn--quiet e84-btn--inline"
					data-item-remove
					title="Alt+Delete"
				>
					Remove
				</button>
			</span>
		</div>
		${folded ? html`<div class="e84-list-ed__body" data-item-body>${body}</div>` : body}
	</li>`
}

export function listEditor({ name, label, items, template, add, scalar = false, keyBy, help }: ListEditor) {
	return html`<div
		class="e84-list-ed"
		data-list="${name}"
		${scalar ? html`data-scalar` : ''}
		${keyBy ? html`data-key-by="${keyBy}"` : ''}
	>
		<p class="e84-list-ed__label">${label} <b data-list-count>${items.length}</b></p>
		${help ? html`<p class="e84-field__help">${help}</p>` : ''}
		<ol class="e84-list-ed__items" data-items>
			${items}
		</ol>
		<template data-template>${template}</template>
		<div class="e84-actions">
			<button type="button" class="e84-btn e84-btn--inline" data-list-add title="Alt+Enter">${add}</button>
		</div>
	</div>`
}
