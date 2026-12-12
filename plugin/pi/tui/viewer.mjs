import { closest, find, textOf } from './html.mjs'
import { cellsOf, wrap } from './layout.mjs'
import { keepFile, playFrames, stillPng } from './film.mjs'
import { Worker } from 'node:worker_threads'
import { fitScale, pictureCells, rawImage } from './picture.mjs'

const scales = [0.125, 0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4]
const textCap = { lines: 5000, chars: 1024 * 1024 }
const frameRate = 10
const kept = 40
const needsFfmpeg = 'Checkmate needs ffmpeg to show this file here. Install ffmpeg and start Pi again.'

function decodeText(bytes) {
	if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
	if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
	return new TextDecoder().decode(bytes)
}

function clock(seconds) {
	const whole = Math.floor(seconds)
	return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
}

export function createDecoder() {
	const waiting = new Map()
	let worker = null
	let asked = 0

	function start() {
		worker = new Worker(new URL('./picture-worker.mjs', import.meta.url))
		worker.unref()
		worker.on('message', ({ id, image }) => {
			waiting.get(id)?.(image)
			waiting.delete(id)
		})
		worker.on('error', stop)
	}

	function stop() {
		worker?.terminate()
		worker = null
		for (const done of waiting.values()) done(null)
		waiting.clear()
	}

	function decode(bytes) {
		if (!worker) start()
		const id = ++asked
		return new Promise((resolve) => {
			waiting.set(id, resolve)
			worker.postMessage({ id, bytes })
		})
	}

	return { decode, stop }
}

export function createPictures({ agent, ffmpeg, decoder, changed }) {
	const pictures = new Map()

	async function read(src) {
		const reply = await agent.bytes(src)
		if (reply.status >= 400) return { failed: 'Checkmate could not load this file.' }
		const image = await decoder.decode(reply.bytes)
		if (image) return { image }
		if (!ffmpeg) return { failed: needsFfmpeg }
		const file = keepFile(reply.bytes)
		try {
			const still = await stillPng(ffmpeg, file.path)
			const converted = still && (await decoder.decode(still))
			return converted ? { image: converted } : { failed: 'This image cannot be shown.' }
		} finally {
			file.drop()
		}
	}

	function get(src) {
		if (pictures.has(src)) return pictures.get(src)
		const entry = { loading: true }
		pictures.set(src, entry)
		if (pictures.size > kept) pictures.delete(pictures.keys().next().value)
		read(src)
			.catch(() => ({ failed: 'Checkmate could not load this file.' }))
			.then((result) => {
				Object.assign(entry, result, { loading: false })
				changed()
			})
		return entry
	}

	return { get }
}

export function createViewer({ agent, ffmpeg, pictures, decoder, changed }) {
	let shown = null
	let room = { width: 80, height: 20 }
	let opened = 0

	const ink = { fg: 'ink', bg: 'glass', keep: true }
	const line = (text, fg = 'ink') => cellsOf(text, { ...ink, fg })

	function stopFilm() {
		shown?.film?.stop?.()
		if (shown?.film) shown.film.stop = null
	}

	function close() {
		stopFilm()
		shown?.film?.file.drop()
		shown = null
	}

	async function loadText(entry) {
		const figure = closest(entry.link, (node) => node.tag === 'figure')
		const inline = figure && find(figure, (node) => node.attrs['data-view-source'] !== undefined)
		let text = inline ? textOf(inline) : null
		if (text === null) {
			const reply = await agent.bytes(entry.src)
			if (reply.status >= 400) throw new Error('refused')
			text = decodeText(reply.bytes)
		}
		const all = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n')
		if (all.at(-1) === '') all.pop()
		entry.total = all.length
		entry.text = all.slice(0, textCap.lines).join('\n').slice(0, textCap.chars).split('\n')
		if (!all.length) entry.note = 'Empty file.'
	}

	async function loadVideo(entry) {
		if (!ffmpeg) return void (entry.note = needsFfmpeg)
		const reply = await agent.bytes(entry.src)
		if (reply.status >= 400) throw new Error('refused')
		const file = keepFile(reply.bytes)
		const still = await stillPng(ffmpeg, file.path)
		const poster = still && (await decoder.decode(still))
		if (!poster || shown !== entry) {
			file.drop()
			entry.note = 'ffmpeg cannot read this video.'
			return
		}
		entry.image = poster
		entry.film = { file, stop: null, second: 0, ended: false, size: poster }
	}

	function open(link, links) {
		close()
		const kind = link.attrs['data-view']
		const entry = {
			link,
			links,
			kind,
			src: link.attrs['data-src'] || link.attrs.href,
			name: link.attrs['data-name'] ?? '',
			label: link.attrs['data-kind'] ?? '',
			size: link.attrs['data-size'] ?? '',
			supports: link.attrs['data-supports'] ?? '',
			wrapped: true,
			scroll: 0,
			scale: 0,
			x: 0,
			y: 0,
			note: '',
			loading: kind === 'text' || kind === 'html' || kind === 'video',
		}
		shown = entry
		const ticket = ++opened
		if (kind === 'empty') entry.note = 'Empty file.'
		else if (!['image', 'video', 'text', 'html'].includes(kind))
			entry.note = `${entry.label}${entry.size ? ` · ${entry.size}` : ''}. Checkmate does not preview a binary file. Press D for its address.`
		if (!entry.loading) return changed()
		;(kind === 'video' ? loadVideo(entry) : loadText(entry))
			.catch(() => {
				entry.note = 'Checkmate could not load this file.'
			})
			.then(() => {
				entry.loading = false
				if (ticket === opened) changed()
			})
		changed()
	}

	function openText(name, text) {
		close()
		const all = text.replace(/\r\n?/g, '\n').split('\n')
		shown = { links: [], kind: 'text', name, label: 'Text', wrapped: true, scroll: 0, text: all, total: all.length }
		changed()
	}

	function imageNow() {
		if (shown.kind !== 'image') return shown.image ?? null
		const picture = pictures.get(shown.src)
		if (picture.failed) shown.note = picture.failed
		return picture.image ?? null
	}

	function scaleNow(image) {
		return shown.scale || fitScale(image, room.width, room.height)
	}

	function pan(image) {
		const scale = scaleNow(image)
		const mostX = Math.max(0, image.width - room.width / scale)
		const mostY = Math.max(0, image.height - (room.height * 2) / scale)
		shown.x = Math.max(0, Math.min(mostX, shown.x))
		shown.y = Math.max(0, Math.min(mostY, shown.y))
	}

	function centre(lines, width, height) {
		const across = lines[0]?.length ?? 0
		const left = Math.max(0, Math.floor((width - across) / 2))
		const top = Math.max(0, Math.floor((height - lines.length) / 2))
		const blank = { ...ink, ch: ' ' }
		return [
			...Array.from({ length: top }, () => []),
			...lines.map((cells) => [...Array.from({ length: left }, () => blank), ...cells]),
		]
	}

	function textLines(width, height) {
		const all = shown.text.flatMap((each) => {
			const cells = cellsOf(each, { ...ink, glue: !shown.wrapped })
			if (!cells.length) return [[]]
			if (shown.wrapped) return wrap(cells, width)
			return [cells.length > width ? [...cells.slice(0, width - 1), { ...ink, ch: '…' }] : cells]
		})
		if (shown.text.length < shown.total)
			all.push([], line(`Showing the first ${shown.text.length} of ${shown.total} lines.`, 'muted'))
		shown.most = Math.max(0, all.length - height)
		shown.scroll = Math.max(0, Math.min(shown.most, shown.scroll))
		return all.slice(shown.scroll, shown.scroll + height)
	}

	function body(width, height) {
		room = { width, height }
		if (shown.note) return centre(wrap(line(shown.note, 'muted'), width), width, height)
		if (shown.loading) return centre([line('LOADING…', 'muted')], width, height)
		if (shown.text) return textLines(width, height)
		const image = imageNow()
		if (shown.note) return centre(wrap(line(shown.note, 'muted'), width), width, height)
		if (!image) return centre([line('LOADING…', 'muted')], width, height)
		if (shown.kind === 'image' && !shown.sized) {
			shown.sized = true
			const acrossScreen = Math.min(1, width / image.width)
			if (acrossScreen > fitScale(image, width, height) * 1.5) shown.scale = acrossScreen
		}
		pan(image)
		return centre(
			pictureCells(image, width, height, { scale: scaleNow(image), x: shown.x, y: shown.y }),
			width,
			height
		)
	}

	function lines(width, height) {
		const at = shown.links.indexOf(shown.link)
		const facts = [shown.label, shown.size, at < 0 ? '' : `${at + 1} OF ${shown.links.length}`]
		if (shown.kind === 'image' && shown.scale) facts.push(`${Math.round(shown.scale * 100)} %`)
		if (shown.film) facts.push(shown.film.stop ? `▶ ${clock(shown.film.second)}` : `❚❚ ${clock(shown.film.second)}`)
		const head = [line(facts.filter(Boolean).join(' · ').toUpperCase(), 'muted')]
		if (shown.supports) head.push(...wrap(line(`Supports ${shown.supports}`, 'muted'), width).slice(0, 2))
		const rows = body(width, Math.max(1, height - head.length - 1))
		return [...head, [], ...rows]
	}

	function hints() {
		const own = {
			image: shown.scale ? '[←↑↓→] MOVE  [+ -] ZOOM  [0] FIT' : '[+ -] ZOOM',
			video: shown.film ? '[SPACE] PLAY OR PAUSE' : '',
			text: '[W] WRAP  [PGUP PGDN] SCROLL',
			html: '[W] WRAP  [PGUP PGDN] SCROLL',
		}[shown.kind]
		const files = shown.links.length ? [shown.scale ? '[N P] FILES' : '[↑↓] FILES', own, '[D] ADDRESS'] : [own]
		return [...files, '[ESC] BACK'].filter(Boolean).join('  ')
	}

	function step(by) {
		if (!shown.links.length) return {}
		const next = shown.links[shown.links.indexOf(shown.link) + by]
		if (!next) return { say: by > 0 ? 'This is the last evidence.' : 'This is the first evidence.' }
		open(next, shown.links)
		return {}
	}

	function zoom(direction) {
		const image = imageNow()
		if (shown.kind !== 'image' || !image) return {}
		const fit = fitScale(image, room.width, room.height)
		const now = scaleNow(image)
		const centreX = shown.x + room.width / now / 2
		const centreY = shown.y + room.height / now
		const next =
			direction > 0
				? (scales.find((each) => each > now * 1.01) ?? now)
				: (scales.findLast((each) => each < now * 0.99 && each > fit) ?? 0)
		shown.scale = direction === 0 ? 0 : next
		const after = scaleNow(image)
		shown.x = centreX - room.width / after / 2
		shown.y = centreY - room.height / after
		changed()
		return {}
	}

	function move(dx, dy) {
		const image = imageNow()
		if (!image) return {}
		const scale = scaleNow(image)
		shown.x += (dx * room.width) / scale / 4
		shown.y += (dy * room.height * 2) / scale / 4
		changed()
		return {}
	}

	function scroll(by) {
		if (shown.text) shown.scroll = Math.max(0, Math.min(shown.most ?? 0, shown.scroll + by))
		else if (shown.kind === 'image' && shown.scale) return move(0, Math.sign(by))
		changed()
		return {}
	}

	function play() {
		const film = shown.film
		if (!film) return {}
		if (film.stop) {
			stopFilm()
			changed()
			return {}
		}
		if (film.ended) film.second = 0
		film.ended = false
		const scale = fitScale(film.size, room.width, room.height)
		const width = Math.max(2, Math.round(film.size.width * scale) * 2)
		const height = Math.max(2, Math.round(film.size.height * scale) * 2)
		const entry = shown
		film.stop = playFrames(
			ffmpeg,
			film.file.path,
			{ width, height, rate: frameRate, from: film.second },
			(frame) => {
				if (shown !== entry) return
				entry.image = rawImage(width, height, frame)
				film.second += 1 / frameRate
				changed()
			},
			() => {
				film.stop = null
				film.ended = true
				changed()
			}
		)
		changed()
		return {}
	}

	function key(name) {
		if (name === 'escape' || name === 'q') return { close: true }
		if (name === 'n') return step(1)
		if (name === 'p') return step(-1)
		if (name === 'd') return shown.src ? { say: `${agent.origin}${shown.src}` } : {}
		const zoomed = shown.kind === 'image' && shown.scale
		if (zoomed && ['left', 'right', 'up', 'down'].includes(name)) {
			const by = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] }[name]
			return move(...by)
		}
		if (name === 'left') return { close: true }
		if (name === 'down' || name === 'j') return step(1)
		if (name === 'up' || name === 'k') return step(-1)
		if (name === '+' || name === '=') return zoom(1)
		if (name === '-') return zoom(-1)
		if (name === '0') return zoom(0)
		if (name === 'space') return play()
		if (name === 'pageDown') return scroll(Math.max(1, room.height - 2))
		if (name === 'pageUp') return scroll(-Math.max(1, room.height - 2))
		if (name === 'home') return scroll(-Infinity)
		if (name === 'end') return scroll(Infinity)
		if (name === 'w' && shown.text) {
			shown.wrapped = !shown.wrapped
			changed()
		}
		return {}
	}

	return {
		open,
		openText,
		close,
		lines,
		hints,
		key,
		scroll,
		title: () => shown?.name ?? '',
		isOpen: () => Boolean(shown),
	}
}
