import type { EvidenceFile, Look, Opener } from '../evidence.ts'
import type { Attrs, Html } from '../html.ts'
import { excerpt, inlineCap, lookOf, size } from '../evidence.ts'
import { attributes, html } from '../html.ts'
import { formButton } from './button.ts'
import { key } from './key.ts'

const fullCap = { lines: 5000, chars: 1024 * 1024 }

export function htmlPreview(file: EvidenceFile) {
	if (!file.href) return null
	return html`<iframe
		class="e84-evidence__frame"
		src="${file.href}?preview=1"
		title="Preview of ${file.name}"
		loading="lazy"
		sandbox=""
		referrerpolicy="no-referrer"
	></iframe>`
}

function lookOfFile(file: EvidenceFile) {
	return lookOf(file.name, file.mediaType, file.bytes())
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

function openerAttrs(file: EvidenceFile, look: Look, supports: string): Attrs {
	return {
		'data-view': look.kind,
		'data-name': file.name,
		'data-src': file.href ?? '',
		'data-kind': look.label,
		'data-size': file.size ? size(file.size) : '',
		'data-type': look.kind === 'video' || look.kind === 'image' ? look.type : '',
		'data-supports': supports,
		'aria-label': `View ${file.name}`,
	}
}

export function evidenceLinkRow({ opener, label }: { opener: Opener; label: string }) {
	return html`<li
		class="e84-file e84-file--link"
		tabindex="-1"
		data-row
		data-evidence
		data-key="evidence:${opener.page}"
		data-label="${label}"
	>
		<span class="e84-file__name e84-ell" title="${label}">${label}</span>
		<span class="e84-file__open">${viewLink(opener, 'View')}</span>
	</li>`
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

export function evidenceOpener(file: EvidenceFile, supports: string, label: Html | string = 'View') {
	const look = lookOfFile(file)
	if (look.kind === 'empty') return ''
	return formButton({ label, href: file.href ?? '#', quiet: true, attrs: openerAttrs(file, look, supports) })
}

function cutNote(part: { lines: number; total: number }, more: string) {
	if (part.lines === part.total) return ''
	return html`<p class="e84-evidence__cut" data-evidence-cut>
		Showing the first ${part.lines} of ${part.total} lines. ${more}
	</p>`
}

function binaryNote(file: EvidenceFile, look: Look) {
	return html`<p class="e84-evidence__none">
		${look.label}${file.size ? ` · ${size(file.size)}` : ''}. Checkmate does not preview a binary file.
	</p>`
}

function tileBody(file: EvidenceFile, look: Look, open: Attrs) {
	if (look.kind === 'empty') return html`<p class="e84-evidence__none">Empty file</p>`
	if (look.kind === 'image')
		return html`<a class="e84-evidence__shot" href="${file.href ?? '#'}" ${attributes(open)} tabindex="-1">
			<img src="${file.href ?? ''}" alt="Evidence ${file.name}" loading="lazy" data-ev-image />
			<span class="e84-evidence__none" hidden>This image cannot be shown.</span>
		</a>`
	if (look.kind === 'video')
		return html`<a class="e84-evidence__shot" href="${file.href ?? '#'}" ${attributes(open)} tabindex="-1">
			<video src="${file.href ?? ''}#t=0.1" preload="metadata" muted playsinline data-ev-video></video>
			<span class="e84-evidence__play" aria-hidden="true">▶</span>
		</a>`
	if (look.kind === 'html') return htmlPreview(file) ?? binaryNote(file, look)
	if (look.kind === 'text') {
		const part = excerpt(look.text, inlineCap)
		const source =
			!file.href && part.lines < part.total
				? html`<template data-view-source>${excerpt(look.text, fullCap).text}</template>`
				: ''
		const whole = part.lines === part.total ? html`data-view-source` : ''
		return html`<pre class="e84-code__pre e84-evidence__text" tabindex="-1" ${whole}>${part.text}</pre>
			${cutNote(part, 'View shows more.')}${source}`
	}
	return binaryNote(file, look)
}

export function evidenceItem(file: EvidenceFile, supports = '') {
	const look = lookOfFile(file)
	const open = openerAttrs(file, look, supports)
	const view = evidenceOpener(file, supports)
	return html`<figure
		class="e84-evidence"
		tabindex="-1"
		data-row
		data-evidence
		data-key="evidence:${file.href ?? `${supports}:${file.name}`}"
		data-label="${file.name}"
	>
		<figcaption class="e84-evidence__bar">
			<span class="e84-evidence__title"
				><span class="e84-evidence__name e84-ell" title="${file.name}">${file.name}</span
				><span class="e84-evidence__size">${look.label}${file.size ? ` · ${size(file.size)}` : ''}</span></span
			>
			<span class="e84-evidence__acts">${view}${download(file)}</span>
		</figcaption>
		<div class="e84-evidence__body">${tileBody(file, look, open)}</div>
	</figure>`
}

export type EvidenceList = { files: EvidenceFile[]; supports?: string; none?: Html | string }

export function evidenceList({ files, supports = '', none = '' }: EvidenceList) {
	if (!files.length) return none ? html`<p class="e84-evidence__none">${none}</p>` : ''
	return html`<div class="e84-evidence-list">${files.map((file) => evidenceItem(file, supports))}</div>`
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
	aria-labelledby="viewer-name"
>
	<div class="e84-evidence__bar">
		<span class="e84-evidence__head">
			<span class="e84-evidence__name" id="viewer-name" data-viewer-name></span>
			<span class="e84-evidence__size" data-viewer-meta></span>
		</span>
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
			${formButton({ label: html`${key({ name: '↑', spoken: false })} Previous`, quiet: true, attrs: { type: 'button', 'data-viewer-step': '-1', 'aria-label': 'Previous evidence' } })}
			${formButton({ label: html`${key({ name: '↓', spoken: false })} Next`, quiet: true, attrs: { type: 'button', 'data-viewer-step': '1', 'aria-label': 'Next evidence' } })}
			${formButton({ label: 'Download', href: '#', quiet: true, attrs: { 'data-viewer-download': true, download: true } })}
			${formButton({ label: html`${key({ name: 'Esc' })} Close`, quiet: true, attrs: { type: 'button', 'data-viewer-close': true } })}
		</span>
	</div>
	<p class="e84-evidence__supports" data-viewer-supports hidden></p>
	<div class="e84-evidence__stage" data-viewer-body tabindex="0">
		<img data-viewer-image alt="" hidden />
		<video data-viewer-video controls preload="metadata" hidden></video>
		<div class="e84-evidence__full" data-viewer-full hidden>
			<pre class="e84-code__pre e84-evidence__text" data-viewer-text></pre>
			<p class="e84-evidence__cut" data-viewer-cut hidden></p>
		</div>
		<div class="e84-evidence__note" data-viewer-note hidden>
			<p data-viewer-message></p>
			${formButton({ label: 'Download', href: '#', attrs: { 'data-viewer-note-download': true, download: true } })}
		</div>
	</div>
</div>`

export type EvidenceFiles = {
	files: EvidenceFile[]
	base: string
	current: number | null
	inViewer?: boolean
	supports?: string
}

export function evidenceFiles({ files, base, current, inViewer: viewer = false, supports = '' }: EvidenceFiles) {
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
					data-evidence
					${viewer ? html`data-vfile="${index}"` : html`id="file-${index}" data-sub ${attributes({ ...openerAttrs(file, lookOfFile(file), supports), 'aria-label': null })}`}
					data-label="${file.name}"
					><span class="e84-file__n">${index + 1}</span
					><span class="e84-file__name e84-ell" title="${file.name}">${file.name}</span
					><span class="e84-file__size">${file.size ? size(file.size) : ''}</span
					><span class="e84-file__kind">${lookOfFile(file).label}</span
					><span class="e84-file__open"
						>${viewer ? '' : html`${key({ name: '↵', spoken: false })} View`}</span
					></a
				>`
		)}
	</div>`
}

export function evidencePreview({ file }: { file: EvidenceFile }) {
	const look = lookOfFile(file)
	if (look.kind === 'empty') return html`<p class="e84-evidence__none">Empty file.</p>`
	if (look.kind === 'image')
		return html`<img
				class="e84-evidence__img"
				src="${file.href ?? ''}"
				alt="Evidence ${file.name}"
				data-ev-image
			/><span class="e84-evidence__none" hidden>This image cannot be shown.</span>`
	if (look.kind === 'video')
		return html`<video
			class="e84-evidence__video"
			src="${file.href ?? ''}"
			controls
			preload="metadata"
			aria-label="Evidence ${file.name}"
		></video>`
	if (look.kind === 'html') return htmlPreview(file) ?? binaryNote(file, look)
	if (look.kind === 'text') {
		const part = excerpt(look.text, fullCap)
		return html`<pre class="e84-code__pre e84-evidence__text" tabindex="0">${part.text}</pre>
			${cutNote(part, 'Download the file to see all of it.')}`
	}
	return binaryNote(file, look)
}

export type EvidencePane = { files: EvidenceFile[]; base: string; shown: number; supports: string }

export function evidencePane({ files, base, shown, supports }: EvidencePane) {
	return html`<div class="e84-viewer__body">
		${evidenceFiles({ files, base, current: shown, inViewer: true })}
		<div class="e84-viewer__figures">
			${files.map(
				(file, n) =>
					html`<figure class="e84-viewer__shot" data-vfig="${n}" ${n === shown ? '' : html`hidden`}>
						${evidencePreview({ file })}
						<figcaption class="e84-viewer__caption">
							<span class="e84-ell" title="${file.name}"
								>${file.name}${file.size ? ` · ${size(file.size)}` : ''}</span
							>
							${evidenceOpener(file, supports, html`${key({ name: '↵', spoken: false })} Full view`)}
							${download(file)}
						</figcaption>
					</figure>`
			)}
		</div>
	</div>`
}
