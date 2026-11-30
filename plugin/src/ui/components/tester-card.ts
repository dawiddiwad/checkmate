import type { Attrs, Html } from '../html.ts'
import { attributes, html } from '../html.ts'

export type TesterCard = {
	id: string
	key: string
	href: string
	label: string
	mark: Html
	phase: Html | string
	line: Html | string
	stats: Array<Html | string>
	options?: Html | ''
	done?: boolean
	waitsOnYou?: boolean
	attrs?: Attrs
}

const meterCells = 10

export function meter({ done, total }: { done: number; total: number }) {
	const filled = total > 0 ? Math.round((Math.min(done, total) / total) * meterCells) : 0
	return html`<span class="e84-meter" aria-hidden="true"
		>${'▓'.repeat(filled)}${'░'.repeat(meterCells - filled)}</span
	>`
}

function cardClass(waitsOnYou: boolean, done: boolean) {
	return `e84-tcard${waitsOnYou ? ' e84-tcard--hot' : ''}${done ? ' e84-tcard--dim' : ''}`
}

export function testerCard({
	id,
	key,
	href,
	label,
	mark,
	phase,
	line,
	stats,
	options = '',
	done = false,
	waitsOnYou = false,
	attrs,
}: TesterCard) {
	return html`<article
		class="${cardClass(waitsOnYou, done)}"
		role="option"
		aria-selected="false"
		tabindex="-1"
		id="${id}"
		data-row
		data-key="${key}"
		data-href="${href}"
		data-label="${label}"
		${attributes(attrs)}
	>
		<h3 class="e84-frame__title"><a href="${href}" tabindex="-1">${label}</a></h3>
		<div class="e84-tcard__head">${mark}<span class="e84-tcard__phase">${phase}</span></div>
		<div class="e84-tcard__line">${line}</div>
		<div class="e84-tcard__stats">${stats.map((stat) => html`<span>${stat}</span>`)}</div>
		${options}
	</article>`
}

export type TimelineEvent = {
	id: string
	key: string
	href: string
	label: string
	mark: Html
	text: Html | string
	meta: string
	dim?: boolean
	current?: boolean
}

function stepClass(event: TimelineEvent) {
	return `e84-step${event.current ? ' e84-step--now' : ''}${event.dim ? ' e84-step--dim' : ''}`
}

export function timeline({ label, events }: { label: string; events: TimelineEvent[] }) {
	return html`<ol class="e84-timeline" aria-label="${label}">
		${events.map(
			(event) =>
				html`<li
					class="${stepClass(event)}"
					tabindex="-1"
					id="${event.id}"
					data-row
					data-key="${event.key}"
					data-href="${event.href}"
					data-label="${event.label}"
				>
					<span class="e84-step__rail" aria-hidden="true"></span>${event.mark}<a
						class="e84-step__name"
						href="${event.href}"
						tabindex="-1"
						>${event.label}</a
					><span class="e84-step__text">${event.text}</span><span class="e84-step__meta">${event.meta}</span>
				</li>`
		)}
	</ol>`
}
