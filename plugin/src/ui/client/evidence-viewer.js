import { mark, plainClick, showFile, shown } from './navigation.js'
import { state } from './page-state.js'
import { showHints, tell } from './status-bar.js'

export const viewer = document.querySelector('[data-viewer]')

const viewerStage = viewer?.querySelector('[data-viewer-body]')

const viewerImage = viewer?.querySelector('[data-viewer-image]')

const viewerVideo = viewer?.querySelector('[data-viewer-video]')

const viewerFull = viewer?.querySelector('[data-viewer-full]')

const viewerText = viewer?.querySelector('[data-viewer-text]')

const viewerCut = viewer?.querySelector('[data-viewer-cut]')

const viewerNote = viewer?.querySelector('[data-viewer-note]')

const viewerScales = [0, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]

const fullCap = { lines: 5000, chars: 1024 * 1024 }

let viewerOpener = null

let viewerRow = null

let viewerScale = 0

function zoomViewer(step) {
	if (viewerImage.hidden) return
	const index = viewerScales.indexOf(viewerScale)
	if (step === 'fit') viewerScale = 0
	else if (step === 'actual') viewerScale = 1
	else if (step === 'in') viewerScale = index === 0 ? 1 : viewerScales[Math.min(viewerScales.length - 1, index + 1)]
	else if (step === 'out') viewerScale = index <= 1 ? 0 : viewerScales[index - 1]
	viewer.querySelector('[data-viewer-scale]').textContent = viewerScale ? `${Math.round(viewerScale * 100)} %` : 'Fit'
	viewer.dataset.zoomed = viewerScale ? '1' : ''
	viewerImage.style.width = viewerScale ? `${Math.round(viewerImage.naturalWidth * viewerScale)}px` : ''
}

function wrapViewer(on) {
	viewer.querySelector('[data-viewer-wrap]').checked = on
	viewerText.classList.toggle('is-nowrap', !on)
}

function decode(buffer) {
	const bytes = new Uint8Array(buffer)
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new window.TextDecoder('utf-16le').decode(bytes)
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new window.TextDecoder('utf-16be').decode(bytes)
	return new window.TextDecoder().decode(bytes)
}

async function viewerSource(link) {
	const inline = link.closest('figure')?.querySelector('[data-view-source]')
	if (inline) return inline.content ? inline.content.textContent : inline.textContent
	const response = await fetch(link.dataset.src, { cache: 'no-store' })
	if (!response.ok) throw new Error(String(response.status))
	return decode(await response.arrayBuffer())
}

function excerpt(text) {
	const all = text.split('\n')
	const total = all.length - (text.endsWith('\n') ? 1 : 0)
	const cut = all.slice(0, fullCap.lines).join('\n').slice(0, fullCap.chars)
	if (cut.length >= text.length - (text.endsWith('\n') ? 1 : 0)) return { text, lines: total, total }
	return { text: cut, lines: cut.split('\n').length, total }
}

function showText(link) {
	viewerText.textContent = 'Loading…'
	viewerCut.hidden = true
	viewerSource(link)
		.then((text) => {
			if (viewerOpener !== link) return
			if (!text) return viewerMessage('Empty file.')
			const part = excerpt(text)
			viewerText.textContent = part.text
			viewerCut.hidden = part.lines === part.total
			viewerCut.textContent = `Showing the first ${part.lines} of ${part.total} lines. Download the file to see all of it.`
		})
		.catch(() => viewerOpener === link && viewerMessage('Checkmate could not load this file.'))
}

function viewerMessage(text) {
	for (const tools of viewer.querySelectorAll('[data-viewer-tools]')) tools.hidden = true
	viewerImage.hidden = true
	viewerVideo.hidden = true
	viewerFull.hidden = true
	viewerNote.querySelector('[data-viewer-message]').textContent = text
	viewerNote.querySelector('[data-viewer-note-download]').hidden = !viewerOpener?.dataset.src
	viewerNote.hidden = false
}

function stopVideo() {
	viewerVideo.pause()
	viewerVideo.removeAttribute('src')
	viewerVideo.load()
}

export function openerOf(row) {
	if (!row) return null
	if (row.matches('[data-vfile]')) return document.querySelector(`[data-vfig="${row.dataset.vfile}"] a[data-view]`)
	return row.matches('a[data-view]') ? row : row.querySelector('a[data-view]')
}

function rowOf(link) {
	const figure = link.closest('[data-vfig]')
	if (figure) return document.querySelector(`[data-vfile="${figure.dataset.vfig}"]`)
	return link.closest('[data-evidence]')
}

function markRow(row) {
	const level = row.matches('[data-vfile]') ? 'viewer' : row.matches('[data-sub]') ? 'detail' : 'list'
	state.level = level
	mark(row, level)
	if (level === 'viewer') showFile(row)
}

function evidenceRows() {
	return [...document.querySelectorAll('[data-evidence]')].filter(shown)
}

function viewerMeta(link) {
	const rows = evidenceRows()
	const at = rows.indexOf(viewerRow)
	return [link.dataset.kind, link.dataset.size, at < 0 ? '' : `${at + 1} of ${rows.length}`]
		.filter(Boolean)
		.join(' · ')
}

function showEvidence(link) {
	viewerOpener = link
	viewerRow = rowOf(link)
	const kind = link.dataset.view
	const text = kind === 'text' || kind === 'html'
	viewer.dataset.kind = kind
	viewer.querySelector('[data-viewer-name]').textContent = link.dataset.name ?? ''
	viewer.querySelector('[data-viewer-meta]').textContent = viewerMeta(link)
	const supports = viewer.querySelector('[data-viewer-supports]')
	supports.textContent = link.dataset.supports ? `Supports ${link.dataset.supports}` : ''
	supports.hidden = !link.dataset.supports
	for (const download of viewer.querySelectorAll('[data-viewer-download], [data-viewer-note-download]')) {
		download.href = link.dataset.src || link.href
		download.setAttribute('download', link.dataset.name ?? '')
	}
	viewer.querySelector('[data-viewer-download]').hidden = !link.dataset.src
	for (const tools of viewer.querySelectorAll('[data-viewer-tools]'))
		tools.hidden = tools.dataset.viewerTools !== (text ? 'text' : kind)
	stopVideo()
	viewerImage.hidden = kind !== 'image'
	viewerVideo.hidden = kind !== 'video'
	viewerFull.hidden = !text
	viewerNote.hidden = true
	viewerStage.scrollTo(0, 0)
	if (kind === 'image') {
		viewerImage.src = link.dataset.src || link.href
		viewerImage.alt = link.querySelector('img')?.alt ?? link.dataset.name ?? ''
		zoomViewer('fit')
		if (viewerImage.complete && viewerImage.naturalWidth) zoomViewer('actual')
	} else if (kind === 'video') {
		viewerVideo.src = link.dataset.src
		viewerVideo.setAttribute('aria-label', `Evidence ${link.dataset.name}`)
	} else if (text) {
		wrapViewer(true)
		showText(link)
	} else
		viewerMessage(
			kind === 'empty'
				? 'Empty file.'
				: `${link.dataset.kind}${link.dataset.size ? ` · ${link.dataset.size}` : ''}. Checkmate does not preview a binary file. Download it to open it.`
		)
	if (viewerRow) markRow(viewerRow)
	const focus = kind === 'video' ? viewerVideo : viewerStage
	focus.focus({ preventScroll: true })
	showHints()
}

export function openViewer(link) {
	if (!viewer) return false
	viewer.hidden = false
	document.querySelector('main').inert = true
	showEvidence(link)
	return true
}

function stepViewer(by) {
	const rows = evidenceRows()
	const at = rows.indexOf(viewerRow)
	const next = at < 0 ? null : rows[at + by]
	const link = openerOf(next)
	if (!link) return tell(by > 0 ? 'This is the last evidence.' : 'This is the first evidence.')
	showEvidence(link)
}

export function trapViewer(event) {
	if (!viewer || viewer.hidden || event.key !== 'Tab') return false
	const stops = [...viewer.querySelectorAll('a[href], button, input, video, [tabindex="0"]')].filter(
		(element) => !element.closest('[hidden]') && !element.hidden
	)
	const first = stops[0]
	const last = stops[stops.length - 1]
	if (event.shiftKey && document.activeElement === first) last.focus()
	else if (!event.shiftKey && document.activeElement === last) first.focus()
	else if (!viewer.contains(document.activeElement)) first.focus()
	else return false
	event.preventDefault()
	return true
}

export function closeViewer() {
	if (!viewer || viewer.hidden) return false
	viewer.hidden = true
	document.querySelector('main').inert = false
	viewerImage.removeAttribute('src')
	viewerImage.style.width = ''
	stopVideo()
	viewerText.textContent = ''
	if (viewerRow?.isConnected) markRow(viewerRow)
	else viewerOpener?.focus()
	showHints()
	return true
}

const viewerSteps = { ArrowDown: 1, j: 1, n: 1, ArrowUp: -1, k: -1, p: -1 }

const viewerZooms = { '+': 'in', '=': 'in', '-': 'out', 0: 'fit' }

export function viewerKey(event) {
	if (!viewer || viewer.hidden) return false
	if (event.ctrlKey || event.metaKey || event.altKey) return true
	const key = event.key
	if (key === 'Escape' || key === 'ArrowLeft') closeViewer()
	else if (key in viewerSteps && !(event.shiftKey && key.startsWith('Arrow'))) stepViewer(viewerSteps[key])
	else if (key === 'w' && !viewerFull.hidden) wrapViewer(!viewer.querySelector('[data-viewer-wrap]').checked)
	else if (key in viewerZooms && !viewerImage.hidden) zoomViewer(viewerZooms[key])
	else return true
	event.preventDefault()
	return true
}

function brokenImage(image) {
	image.hidden = true
	image.nextElementSibling.hidden = false
}

export function attachEvidenceViewer() {
	viewerImage?.addEventListener('load', () => {
		if (!viewer.hidden && viewerScale === 0) zoomViewer('actual')
	})
	viewerImage?.addEventListener('error', () => {
		if (!viewer.hidden && viewerImage.getAttribute('src')) viewerMessage('This image cannot be shown.')
	})
	viewerVideo?.addEventListener('error', () => {
		if (!viewer.hidden && viewerVideo.getAttribute('src'))
			viewerMessage('This browser cannot play this video. Download it to open it.')
	})
	document.addEventListener('change', (event) => {
		if (event.target.matches('[data-viewer-wrap]')) wrapViewer(event.target.checked)
	})
	document.addEventListener(
		'error',
		(event) => {
			if (event.target.matches?.('[data-ev-image]')) brokenImage(event.target)
		},
		true
	)
	for (const image of document.querySelectorAll('[data-ev-image]'))
		if (image.complete && !image.naturalWidth) brokenImage(image)
	document.addEventListener('click', (event) => {
		const opener = event.target.closest('a[data-view]')
		if (opener && viewer && plainClick(event)) {
			event.preventDefault()
			return openViewer(opener)
		}
		const step = event.target.closest('[data-viewer-step]')
		if (step) return stepViewer(Number(step.dataset.viewerStep))
		const zoom = event.target.closest('[data-zoom]')
		if (zoom) zoomViewer(zoom.dataset.zoom)
		if (event.target.matches?.('[data-viewer-image]')) zoomViewer(viewerScale === 0 ? 'actual' : 'fit')
		if (event.target.closest('[data-viewer-close]') || event.target.matches?.('[data-viewer]')) closeViewer()
	})
}
