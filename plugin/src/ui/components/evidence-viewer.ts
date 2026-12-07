import type { EvidenceFile, Opener } from '../evidence.ts'
import type { Html } from '../html.ts'
import { htmlType, imageTypes, shownAsText, size } from '../evidence.ts'
import { html } from '../html.ts'
import { formButton } from './button.ts'
import { key } from './key.ts'

export function htmlPreview(file: EvidenceFile) {
	if (!file.href || file.mediaType !== htmlType) return null
	return html`<iframe
		class="e84-evidence__frame"
		src="${file.href}?preview=1"
		title="Preview of ${file.name}"
		loading="lazy"
		sandbox=""
		referrerpolicy="no-referrer"
	></iframe>`
}

function kindOf(file: EvidenceFile) {
	if (imageTypes.includes(file.mediaType)) return 'Image'
	if (file.mediaType === htmlType) return 'HTML'
	if (file.mediaType.startsWith('text/') || file.mediaType.endsWith('json') || file.mediaType.endsWith('xml'))
		return 'Text'
	return 'File'
}

function download(file: EvidenceFile) {
	if (!file.href) return ''
	return formButton({
		label: 'Download',
		href: file.href,
		quiet: true,
		attrs: { download: file.name, 'aria-label': `Download ${file.name}` },
	})
}

function bar(file: EvidenceFile, open: Html | '' = '') {
	return html`<figcaption class="e84-evidence__bar">
		<span class="e84-evidence__title"
			><span class="e84-evidence__name e84-ell" title="${file.name}">${file.name}</span
			>${file.size ? html`<span class="e84-evidence__size">${size(file.size)}</span>` : ''}</span
		>
		<span class="e84-evidence__acts">${open}${download(file)}</span>
	</figcaption>`
}

export function viewLink(opener: Opener, content: Html | string, label = `View ${opener.name}`, extra = '') {
	return html`<a
		class="${extra}"
		href="${opener.page}"
		data-view="${opener.kind}"
		data-name="${opener.name}"
		data-src="${opener.src}"
		aria-label="${label}"
		>${content}</a
	>`
}

function figure(file: EvidenceFile, body: Html, open: Html | '' = '') {
	return html`<figure class="e84-evidence">
		${bar(file, open)}
		<div class="e84-evidence__body">${body}</div>
	</figure>`
}

function textOpener(file: EvidenceFile) {
	if (!file.href) return ''
	return viewLink(
		{ name: file.name, kind: 'text', page: file.href, src: file.href },
		'View',
		undefined,
		'e84-btn e84-btn--quiet'
	)
}

export function evidenceItem(file: EvidenceFile) {
	if (file.size === 0) return figure(file, html`<p class="e84-evidence__none">Empty file</p>`)
	if (file.href && imageTypes.includes(file.mediaType))
		return figure(
			file,
			html`<a
				class="e84-evidence__shot"
				href="${file.href}"
				data-view="image"
				data-name="${file.name}"
				data-src="${file.href}"
				aria-label="View ${file.name}"
			>
				<img src="${file.href}" alt="Evidence ${file.name}" loading="lazy" data-ev-image />
				<span class="e84-evidence__none" hidden>This image cannot be shown.</span>
			</a>`
		)
	const frame = htmlPreview(file)
	if (frame) return figure(file, frame)
	if (file.text && (!file.href || shownAsText(file.mediaType, file.size)))
		return figure(
			file,
			html`<pre class="e84-code__pre e84-evidence__text" tabindex="0" data-view-source>${file.text()}</pre>`,
			textOpener(file)
		)
	return figure(file, html`<p class="e84-evidence__none">No preview for this file type.</p>`)
}

export function evidenceList(files: EvidenceFile[], none: Html | string = '') {
	if (!files.length) return none ? html`<p class="e84-evidence__none">${none}</p>` : ''
	return html`<div class="e84-evidence-list">${files.map(evidenceItem)}</div>`
}

function zoomButton(glyph: string, zoom: string, label: string, title: string) {
	return formButton({
		label: key({ name: glyph, spoken: false }),
		quiet: true,
		attrs: { type: 'button', 'data-zoom': zoom, 'aria-label': label, title },
	})
}

export const evidenceOverlay = html`<div
	class="e84-evidence e84-evidence--overlay"
	data-viewer
	hidden
	role="dialog"
	aria-modal="true"
	aria-label="Evidence viewer"
>
	<div class="e84-evidence__bar">
		<span class="e84-evidence__name" data-viewer-name></span>
		<span class="e84-evidence__acts">
			<span class="e84-evidence__tools" data-viewer-tools="image">
				${zoomButton('-', 'out', 'Zoom out', 'Zoom out (-)')}
				<span class="e84-evidence__scale" data-viewer-scale>Fit</span>
				${zoomButton('+', 'in', 'Zoom in', 'Zoom in (+)')}
				${formButton({ label: html`${key({ name: '0', spoken: false })} Fit`, quiet: true, attrs: { type: 'button', 'data-zoom': 'fit', title: 'Fit to the window (0)' } })}
			</span>
			<label class="e84-evidence__tools e84-check" data-viewer-tools="text"
				><input type="checkbox" data-viewer-wrap checked /><span
					class="e84-check__box"
					aria-hidden="true"
				></span>
				Wrap lines ${key({ name: 'w' })}</label
			>
			${formButton({ label: 'Download', href: '#', quiet: true, attrs: { 'data-viewer-download': true, download: true } })}
			${formButton({ label: html`${key({ name: 'Esc' })} Close`, quiet: true, attrs: { type: 'button', 'data-viewer-close': true } })}
		</span>
	</div>
	<div class="e84-evidence__stage" data-viewer-body>
		<img data-viewer-image alt="" hidden />
		<pre class="e84-code__pre e84-evidence__text" data-viewer-text tabindex="0" hidden></pre>
		<div class="e84-evidence__note" data-viewer-note hidden>
			<p data-viewer-message></p>
			${formButton({ label: 'Download', href: '#', attrs: { 'data-viewer-note-download': true, download: true } })}
		</div>
	</div>
</div>`

export type EvidenceFiles = { files: EvidenceFile[]; base: string; current: number | null; inViewer?: boolean }

export function evidenceFiles({ files, base, current, inViewer: viewer = false }: EvidenceFiles) {
	if (!files.length) return html`<p class="e84-evidence__none">The replicant gave no evidence.</p>`
	return html`<div class="e84-files" role="listbox" aria-label="Evidence">
		${files.map(
			(file, index) =>
				html`<a
					class="e84-file${current === index ? ' is-sel' : ''}"
					role="option"
					aria-selected="${current === index ? 'true' : 'false'}"
					tabindex="-1"
					href="${`${base}&file=${index}`}"
					${viewer ? html`data-vfile="${index}"` : html`data-sub data-href="${`${base}&file=${index}`}"`}
					data-label="${file.name}"
					><span class="e84-file__n">${index + 1}</span
					><span class="e84-file__name e84-ell" title="${file.name}">${file.name}</span
					><span class="e84-file__size">${file.size ? size(file.size) : ''}</span
					><span class="e84-file__kind">${kindOf(file)}</span
					><span class="e84-file__open"
						>${viewer ? '' : html`${key({ name: '↵', spoken: false })} View`}</span
					></a
				>`
		)}
	</div>`
}

export function evidencePreview({ file }: { file: EvidenceFile }) {
	if (file.size === 0 && file.href) return html`<p class="e84-evidence__none">Empty file.</p>`
	if (file.href && imageTypes.includes(file.mediaType))
		return html`<img class="e84-evidence__img" src="${file.href}" alt="Evidence ${file.name}" data-ev-image /><span
				class="e84-evidence__none"
				hidden
				>This image cannot be shown.</span
			>`
	if (file.text && (!file.href || shownAsText(file.mediaType, file.size)))
		return html`<pre class="e84-code__pre e84-evidence__text" tabindex="0">${file.text()}</pre>`
	return htmlPreview(file) ?? html`<p class="e84-evidence__none">No preview for this file type.</p>`
}
