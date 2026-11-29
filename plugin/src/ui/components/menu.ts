import { html } from '../html.ts'

const downloadNames: Record<string, [string, string]> = {
	html: ['HTML', 'print-ready'],
	md: ['Markdown', '.md'],
	json: ['JSON', 'data'],
	junit: ['JUnit XML', 'for CI'],
}

export type DownloadMenu = { label: string; base: string; note: string; formats?: string[] }

export function downloadMenu({ label, base, note, formats = ['html', 'md', 'json'] }: DownloadMenu) {
	const item = (format: string) =>
		html`<a href="${base}.${format}" download data-download="${format}"
			>${downloadNames[format][0]} <span class="e84-muted">${downloadNames[format][1]}</span></a
		>`
	return html`<details class="e84-menu" data-menu>
		<summary class="e84-btn" title="${note}">${label}</summary>
		<div class="e84-menu__list">
			${formats.map(item)}
			<p class="e84-menu__note">${note}</p>
		</div>
	</details>`
}
