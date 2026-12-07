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
	const moves = html`<button type="button" class="sc-btn is-quiet is-inline" data-item-move="-1" title="Alt+↑">
			Move up
		</button>
		<button type="button" class="sc-btn is-quiet is-inline" data-item-move="1" title="Alt+↓">Move down</button>`
	const folded = summary !== undefined
	const head = folded
		? html`<button
				type="button"
				class="sc-list-ed-toggle"
				data-fold-toggle
				aria-expanded="false"
				title="→ opens, ← closes"
			>
				<span class="sc-list-ed-title" data-item-title>${title}</span>
				<span class="sc-list-ed-sum" data-item-summary>${summary}</span>
			</button>`
		: html`<span class="sc-list-ed-title" data-item-title>${title}</span>`
	return html`<li
		class="sc-list-ed-item"
		data-item
		data-noun="${noun}"
		${folded ? html`data-fold` : ''}
		${base === undefined ? '' : html`data-base="${JSON.stringify(base)}"`}
	>
		<div class="sc-list-ed-h">
			${head}
			<span class="sc-list-ed-btns">
				${fixed ? '' : moves}
				<button type="button" class="sc-btn is-quiet is-inline" data-item-remove title="Alt+Delete">
					Remove
				</button>
			</span>
		</div>
		${folded ? html`<div class="sc-list-ed-body" data-item-body>${body}</div>` : body}
	</li>`
}

export function listEditor({ name, label, items, template, add, scalar = false, keyBy, help }: ListEditor) {
	return html`<div
		class="sc-list-ed"
		data-list="${name}"
		${scalar ? html`data-scalar` : ''}
		${keyBy ? html`data-key-by="${keyBy}"` : ''}
	>
		<p class="sc-label">${label} <span class="sc-count-n" data-list-count>${items.length}</span></p>
		${help ? html`<p class="sc-help">${help}</p>` : ''}
		<ol class="sc-list-ed-items" data-items>
			${items}
		</ol>
		<template data-template>${template}</template>
		<div class="sc-row-btns">
			<button type="button" class="sc-btn is-inline" data-list-add title="Alt+Enter">${add}</button>
		</div>
	</div>`
}
