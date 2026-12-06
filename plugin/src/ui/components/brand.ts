import { html } from '../html.ts'

export function brand() {
	return html`<a class="e84-brand" href="/" aria-label="Checkmate, home"
		><span class="e84-brand__mark" aria-hidden="true"><i></i><i></i><i></i><i></i></span
		><span class="e84-brand__word">Checkmate</span></a
	>`
}

export function logo() {
	return html`<a class="e84-logo" href="/" aria-label="Checkmate, home">Checkmate</a>`
}
