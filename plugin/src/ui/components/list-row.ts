import type { Attrs, Html } from '../html.ts'
import { attributes, glyph, html, plural } from '../html.ts'

export type ListRow = {
	id: string
	key: string
	href: string
	label: string
	inListbox?: boolean
	settled?: boolean
	current?: boolean
	blocking?: boolean
	attrs?: Attrs
	pickLabel?: string
	tag: Html | string
	shownId: Html | string
	idTitle?: string
	title: Html | string
	titleText: string
	titleHref?: string
	meta: Html | string
	metaText?: string
	options?: Html | ''
	extra?: Html | ''
}

function rowClass({ settled, current, blocking }: ListRow) {
	return `e84-row${settled ? ' e84-row--dim' : ''}${current ? ' is-open' : ''}${blocking ? ' e84-row--blocking' : ''}`
}

export function listRow(row: ListRow) {
	const role = row.inListbox ? html`role="option" aria-selected="false"` : html`role="listitem"`
	const title = row.titleHref
		? html`<a class="e84-row__title" title="${row.titleText}" tabindex="-1" href="${row.titleHref}"
				>${row.title}</a
			>`
		: html`<span class="e84-row__title" title="${row.titleText}">${row.title}</span>`
	return html`<div
		class="${rowClass(row)}"
		${role}
		tabindex="-1"
		id="${row.id}"
		data-row
		data-key="${row.key}"
		data-href="${row.href}"
		data-label="${row.label}"
		${attributes(row.attrs)}
	>
		${
			row.pickLabel === undefined
				? html`<span class="e84-row__check"></span>`
				: html`<label class="e84-row__check e84-check"
						><input type="checkbox" tabindex="-1" aria-label="Select ${row.pickLabel}" data-pick-box /><span
							class="e84-check__box"
							aria-hidden="true"
						></span
					></label>`
		}
		<span class="e84-row__mark">${row.tag}</span>
		${
			row.idTitle === undefined
				? html`<span class="e84-row__id">${row.shownId}</span>`
				: html`<span class="e84-row__id" title="${row.idTitle}">${row.shownId}</span>`
		}
		${title}
		${
			row.metaText === undefined
				? html`<span class="e84-row__meta">${row.meta}</span>`
				: html`<span class="e84-row__meta" title="${row.metaText}">${row.meta}</span>`
		}
		${row.options ?? ''} ${row.extra ?? ''}
	</div>`
}

export function groupHeader({ label, count }: { label: Html | string; count: number }) {
	return html`<div class="e84-group" role="presentation">${label}<b>${count}</b></div>`
}

export type ListPageRow = {
	key: string
	href: string | null
	top: Html | string
	tags: Html | string
	lines: Array<Html | string>
	open?: boolean
}

export function listPageRow({ key, href, top, tags, lines, open = false }: ListPageRow) {
	const inner = html`<span class="e84-recipe__head">${top} ${tags}</span>
		${lines.map((line, index) => html`<span class="${index ? 'e84-recipe__meta' : 'e84-recipe__summary'}">${line}</span>`)}`
	const label = key.slice(key.indexOf(':') + 1)
	return html`<li data-key="${key}" data-nav-row>
		${
			href
				? html`<a
						class="e84-recipe${open ? ' is-open' : ''}"
						href="${href}"
						data-row
						data-href="${href}"
						data-label="${label}"
						>${inner}</a
					>`
				: html`<div class="e84-recipe" tabindex="-1" data-row data-label="${label}">${inner}</div>`
		}
	</li>`
}

export function optionsBox(items: Html[]) {
	if (!items.length) return ''
	return html`<div class="e84-row__options" aria-label="Options" data-fit>
		${items}<span class="e84-row__more" aria-hidden="true">${glyph('→')} ${plural(items.length, 'option')}</span>
	</div>`
}
