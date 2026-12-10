import type { Attrs, Html } from '../html.ts'
import { attributes, html } from '../html.ts'

export type Frame = {
	title?: Html | string
	body: Html | string
	waitsOnYou?: boolean
	danger?: boolean
	element?: 'section' | 'div' | 'aside' | 'fieldset' | 'form'
	headingLevel?: 2 | 3
	attrs?: Attrs
}

export function frame({ title, body, waitsOnYou, danger, element = 'section', headingLevel = 2, attrs }: Frame) {
	const { class: extra, ...rest } = attrs ?? {}
	const look = `e84-frame e84-frame--single${title === undefined ? '' : ' e84-frame--titled'}${waitsOnYou ? ' e84-frame--hot' : ''}${danger ? ' e84-frame--danger' : ''}${extra ? ` ${extra}` : ''}`
	const heading =
		title === undefined
			? ''
			: element === 'fieldset'
				? html`<legend class="e84-frame__title">${title}</legend>`
				: headingLevel === 3
					? html`<h3 class="e84-frame__title">${title}</h3>`
					: html`<h2 class="e84-frame__title">${title}</h2>`
	const inner = html`${heading}${body}`
	if (element === 'div') return html`<div class="${look}" ${attributes(rest)}>${inner}</div>`
	if (element === 'aside') return html`<aside class="${look}" ${attributes(rest)}>${inner}</aside>`
	if (element === 'fieldset') return html`<fieldset class="${look}" ${attributes(rest)}>${inner}</fieldset>`
	if (element === 'form') return html`<form class="${look}" ${attributes(rest)}>${inner}</form>`
	return html`<section class="${look}" ${attributes(rest)}>${inner}</section>`
}

export function sectionHeading({
	title,
	count,
	id,
	link = '',
}: {
	title: Html | string
	count?: number
	id?: string
	link?: Html | ''
}) {
	return html`<h2 class="e84-section" ${attributes({ id })}>
		<span>${title}${count === undefined ? '' : html` <b>${count}</b>`}</span>${link}
	</h2>`
}
