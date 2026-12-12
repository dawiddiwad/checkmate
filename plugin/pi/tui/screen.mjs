import { closest, find, findAll, hasClass, parseHtml, textOf } from './html.mjs'
import { cellsOf, frameBox, layout, layoutChildren, wrap } from './layout.mjs'
import { paint, splitLogo } from './crt.mjs'
import { pictureCells } from './picture.mjs'
import { addItem, deleteSummary, moveItem, readRecord, recordChange, removeItem, savedNotes } from './records.mjs'
import { createDecoder, createPictures, createViewer } from './viewer.mjs'
import {
	catalogAddress,
	effortLevels,
	effortOf,
	filterOf,
	isEffortList,
	isModelList,
	modelChoices,
	modelOf,
} from './models.mjs'
import { bulkActions, bulkCopy, bulkRequest, defectsAddress } from './bulk.mjs'
import {
	alertText,
	focusable,
	formFields,
	formOf,
	initialChoice,
	initialValue,
	isControl,
	isRow,
	isRowControl,
	isTextField,
	keyOf,
	regionsOf,
	rowOf,
	titleOf,
} from './page.mjs'

const regionOrder = ['head', 'nav', 'main', 'side', 'bar']
const railWidth = 28
const glass = { ch: ' ', fg: 'ink', bg: 'glass' }
const pageKeptMs = 10_000
const pagesKept = 12
const warmAfterMs = 150
const slowAfterMs = 200

const keysHelp = [
	['↑ ↓ J K', 'Move the highlight in the region.'],
	['→ Enter', 'Open the highlighted row, link, or button. Edit the highlighted field.'],
	['← Esc', 'Go one step back. In a field, stop typing first.'],
	['Tab', 'Go to the next region: navigator, list, record, status line.'],
	['1 … 9', 'Choose a numbered option of the highlighted row or record.'],
	['N P', 'On an open record, open the next or previous record of the list.'],
	['Space', 'Select the highlighted record, to act on several records. Set or clear a check box.'],
	['Shift+↑ ↓', 'Select the records on the way.'],
	['[ ]', 'Go to the previous or next section of the list.'],
	['U', 'Undo the archive that the status line names.'],
	['Alt+↑ ↓', 'In an edit form, move the item where you are up or down in its list.'],
	['Alt+Enter', 'In an edit form, add an item after the item where you are. Alt+Delete removes it.'],
	['Mouse', 'Press a row, a link, or a button. The wheel scrolls.'],
	['PgUp PgDn', 'Scroll the region. Home and End go to its first and last stop.'],
	['E', 'Edit the record of the page.'],
	['/', 'Find a plan, a defect, or a question.'],
	['R', 'Read the page again.'],
	['T X', 'Change the theme. Switch the screen effects on and off.'],
	['F1 … F10', 'Press the keys of the bar at the bottom.'],
	['Ctrl+S', 'Send the form of the highlighted field. Ctrl+J starts a new line.'],
	['Q Ctrl+C', 'Leave the Checkmate TUI. The review UI server stays on.'],
]

function attr(name, value) {
	return (node) => (value === undefined ? node.attrs[name] !== undefined : node.attrs[name] === value)
}

function isFkey(node) {
	return Boolean(node.tag) && node.attrs['data-fkey'] !== undefined
}

function inside(box, x, y) {
	return Boolean(box) && x >= box.x && x < box.x + box.width && y >= box.y && y < box.y + box.height
}

function messageDoc(title, text) {
	const root = parseHtml(
		'<html><body><div class="e84-main"><main class="e84-frame"><h1 class="e84-frame__title"></h1><div data-scroll><pre></pre></div></main></div></body></html>'
	)
	find(root, (node) => node.tag === 'h1').children.push({ text: title })
	find(root, (node) => node.tag === 'pre').children.push({ text })
	return root
}

export function createScreen({
	agent,
	size,
	requestRender,
	leave,
	depth = 'truecolor',
	ffmpeg = null,
	copy = () => {},
}) {
	const state = {
		path: '/',
		doc: parseHtml(''),
		regions: regionsOf(parseHtml('')),
		region: 'main',
		focus: {},
		focusKeys: {},
		scroll: {},
		built: null,
		typing: false,
		caret: 0,
		drafts: new Map(),
		checks: new Map(),
		choices: new Map(),
		selects: new Map(),
		folds: new Map(),
		revealed: new Set(),
		overlay: null,
		message: '',
		history: [],
		busy: false,
		dim: 1,
		stopEvents: null,
		timers: new Set(),
		closed: false,
		loads: 0,
		picks: new Set(),
		anchor: null,
		rangeBase: null,
		undo: null,
		before: new Map(),
		lists: new Map(),
		catalogs: new Map(),
		testers: new Map(),
		made: 0,
		pages: new Map(),
		slow: false,
		warming: null,
		flash: '',
	}

	const decoder = createDecoder()
	const pictures = createPictures({ agent, ffmpeg, decoder, changed })
	const viewer = createViewer({ agent, ffmpeg, pictures, decoder, changed })
	const groupKey = (node) => `radio:${formOf(node)?.attrs.action ?? ''}|${node.attrs.name ?? ''}`
	const extraKey = (node) => `extra:${rowOf(node)?.attrs['data-key'] ?? ''}:${node.attrs['data-extra']}`
	const focusNode = () => (state.overlay?.kind === 'dialog' ? state.overlay.focus : state.focus[state.region]) ?? null

	function instancesOf(node) {
		if (state.overlay?.plan) return state.overlay.plan
		const form = formOf(node)
		const target = form && find(form, (each) => each.tag === 'select' && each.attrs.name === 'target')
		const option = target?.children.filter((each) => each.tag === 'option')[view.selected(target)]
		return option ? (option.attrs.value ?? textOf(option).trim()) : undefined
	}

	const asSent = {
		value: initialValue,
		checked: (node) => node.attrs.checked !== undefined,
		selected: initialChoice,
	}

	const view = {
		focusable: (node) => focusable(node) || (isRowControl(node) && view.within(node)),
		hit: (node) => isRow(node) || isControl(node),
		picking: () => state.picks.size > 0,
		revealed(node) {
			if (node === state.overlay?.node) return true
			if (node.attrs['data-extra'] !== undefined) return state.revealed.has(extraKey(node))
			if (node.attrs['data-instances'] !== undefined) return true
			const listed = (each) => each.tag === 'select' && state.lists.has(keyOf(each))
			return findAll(node, listed).some((select) => closest(select, attr('hidden')) === node)
		},
		suppressed: (node) =>
			node.attrs['data-instances'] !== undefined && node.attrs['data-instances'] !== instancesOf(node),
		within(node) {
			const row = rowOf(node)
			const focus = focusNode()
			return Boolean(row && focus && (focus === row || rowOf(focus) === row))
		},
		value: (node) => state.drafts.get(keyOf(node)) ?? initialValue(node),
		caret: (node) => (state.typing && node === focusNode() ? state.caret : null),
		checked(node) {
			if (node.attrs['data-pick-box'] !== undefined) return state.picks.has(rowOf(node)?.attrs['data-pick'])
			if (node.attrs.type === 'radio' && state.choices.has(groupKey(node)))
				return state.choices.get(groupKey(node)) === (node.attrs.value ?? 'on')
			return state.checks.get(keyOf(node)) ?? node.attrs.checked !== undefined
		},
		selected: (node) => state.selects.get(keyOf(node)) ?? initialChoice(node),
		open: (node) => state.folds.get(keyOf(node)) ?? node.attrs.open !== undefined,
		picture(node, width) {
			const note = (text) => [cellsOf(text, { fg: 'muted', bg: 'glass', keep: true })]
			const src = (node.attrs.src ?? '').split('#')[0]
			if (node.tag !== 'img' || !src) return note('▶ VIDEO')
			const entry = pictures.get(src)
			if (entry.image) {
				const columns = Math.min(width, 100)
				return pictureCells(entry.image, columns, 14, { scale: Math.min(1, columns / entry.image.width) })
			}
			return note(entry.loading ? 'LOADING THE IMAGE…' : (entry.failed ?? 'This image cannot be shown.'))
		},
		enabled: (fieldset) => fieldset.attrs.disabled === undefined && !view.suppressed(fieldset),
		visible: () => true,
	}

	function changed() {
		state.built = null
		requestRender()
	}

	function say(text) {
		state.message = text
		changed()
	}

	function targetsOf(lines) {
		const targets = []
		const seen = new Map()
		lines.forEach((cells, at) => {
			for (const cell of cells) {
				if (!cell.target) continue
				const known = seen.get(cell.target)
				if (known) known.bottom = at
				else {
					const target = { node: cell.target, top: at, bottom: at }
					seen.set(cell.target, target)
					targets.push(target)
				}
			}
		})
		return targets
	}

	function inlineOf(node) {
		return node ? (layoutChildren(node.children, 400, view)[0] ?? []) : []
	}

	function regionContent(name, width) {
		const { head, nav, scroll, side, drawer, prompt } = state.regions
		if (name === 'head') return head ? layout(head, width, view) : []
		if (name === 'nav') return nav ? layoutChildren(nav.children, width, view) : []
		if (name === 'side') return side ? layoutChildren(side.children, width, view) : []
		if (name === 'bar') return prompt ? layout(prompt, width, view).slice(0, 1) : []
		const children = drawer ? withoutNode(scroll, drawer) : scroll.children
		return layoutChildren(children, width, view)
	}

	function withoutNode(parent, gone) {
		const kept = []
		for (const child of parent.children) {
			if (child === gone) continue
			if (child.tag && find(child, (each) => each === gone))
				kept.push({ ...child, children: withoutNode(child, gone) })
			else kept.push(child)
		}
		return kept
	}

	function plan(width, height) {
		const { nav, side, drawer, main } = state.regions
		const narrow = width < 100
		const sideOnly = Boolean(side) && narrow && (state.region === 'side' || Boolean(drawer))
		const share = drawer?.attrs['data-viewer-pane'] !== undefined ? 0.55 : 0.4
		const sideWidth = side
			? sideOnly
				? width
				: Math.max(36, Math.min(share > 0.5 ? 96 : 64, Math.floor(width * share)))
			: 0
		const showNav = Boolean(nav) && !sideOnly && width - sideWidth >= 90
		const navWidth = showNav ? railWidth : 0
		const mainWidth = sideOnly ? 0 : width - navWidth - sideWidth
		return { navWidth, mainWidth: main ? mainWidth : 0, sideWidth, height }
	}

	function pickFocus(name, targets) {
		const now = state.focus[name]
		if (now && targets.some((target) => target.node === now)) return
		const key = state.focusKeys[name]
		const byKey = key && targets.find((target) => keyOf(target.node) === key)
		const preferred =
			byKey ??
			targets.find((target) => target.node.attrs['aria-selected'] === 'true') ??
			(name === 'main' ? targets.find((target) => isRow(target.node)) : null) ??
			(name === 'side' ? targets.find((target) => target.node.attrs['data-close'] === undefined) : null) ??
			targets[0]
		state.focus[name] = preferred?.node ?? null
	}

	function buildRegion(name, width) {
		if (width < 4) return { lines: [], targets: [] }
		let lines = regionContent(name, width)
		let targets = targetsOf(lines)
		const before = state.focus[name]
		pickFocus(name, targets)
		if (state.focus[name] !== before) {
			lines = regionContent(name, width)
			targets = targetsOf(lines)
		}
		return { lines, targets }
	}

	function keepVisible(name, region, room) {
		const most = Math.max(0, region.lines.length - room)
		let scroll = Math.min(state.scroll[name] ?? 0, most)
		const target = region.targets.find((each) => each.node === state.focus[name])
		if (target && name === state.region && !state.freeScroll) {
			if (target.bottom >= scroll + room) scroll = target.bottom - room + 1
			if (target.top < scroll) scroll = target.top
		}
		state.scroll[name] = Math.max(0, Math.min(scroll, most))
		return state.scroll[name]
	}

	function put(grid, lines, x, y, width, height) {
		for (let row = 0; row < Math.min(height, lines.length); row++) {
			if (y + row < 0 || y + row >= grid.length) continue
			const cells = lines[row]
			for (let col = 0; col < Math.min(width, cells.length); col++)
				if (x + col < grid[y + row].length) grid[y + row][x + col] = cells[col]
		}
	}

	function framed(name, node, x, y, width, height, grid, built) {
		if (width < 8 || height < 3) return
		const region = buildRegion(name, width - 4)
		built[name] = region
		const room = height - 2
		built.rects.push({ name, x, y, width, height })
		const scroll = keepVisible(name, region, room)
		region.room = room
		const active = state.region === name && !state.overlay
		const tone = node.attrs['data-drawer'] !== undefined ? 'you' : active ? 'ink' : 'muted'
		const ink = { fg: tone, bg: 'glass' }
		const title = inlineOf(titleOf(node)).map((cell) => ({
			...cell,
			fg: cell.fg === 'you' ? 'you' : tone,
			target: null,
		}))
		const body = region.lines.slice(scroll, scroll + room).map((each) => [{ ...glass }, ...each])
		while (body.length < room) body.push([])
		const more = scroll + room < region.lines.length ? '▼ MORE' : ''
		const kind = hasClass(node, 'e84-frame--single') ? 'single' : 'double'
		put(grid, frameBox(body, width, title, kind, ink, more), x, y, width, height)
	}

	function overlayLines(width) {
		const overlay = state.overlay
		const ink = { fg: 'ink', bg: 'glass', keep: true }
		const text = (value, tone = 'ink') => cellsOf(value, { ...ink, fg: tone })
		const caretCell = { ...glass, caret: true }
		const choice = (label, at) =>
			cellsOf(label.slice(0, width).padEnd(width), {
				...(at === overlay.at ? { fg: 'on', bg: 'fill' } : ink),
				keep: true,
				click: at,
			})
		if (overlay.kind === 'dialog') {
			const lines = layoutChildren(overlay.node.children, width, view)
			overlay.targets = targetsOf(lines)
			if (!overlay.targets.some((target) => target.node === overlay.focus)) {
				overlay.focus =
					(overlay.targets.find((target) => isTextField(target.node)) ?? overlay.targets[0])?.node ?? null
				return overlayLines(width)
			}
			const target = overlay.targets.find((each) => each.node === overlay.focus)
			return { title: overlay.title.toUpperCase(), lines, top: target?.top, bottom: target?.bottom }
		}
		if (overlay.kind === 'viewer') return { title: viewer.title(), lines: viewer.lines(width, overlay.rows) }
		if (overlay.kind === 'confirm') {
			const field =
				overlay.field === undefined
					? []
					: [[], text(`${overlay.field}:`, 'muted'), [...text('> '), ...text(overlay.value), caretCell]]
			return {
				title: overlay.title.toUpperCase(),
				lines: [
					...overlay.text.split('\n').flatMap((each) => (each ? wrap(text(each), width) : [[]])),
					...field,
					[],
					[
						...cellsOf(`[ENTER] ${overlay.yes.toUpperCase()}`, { ...ink, fg: 'you', click: 'yes' }),
						...text('    '),
						...cellsOf('[ESC] CANCEL', { ...ink, fg: 'you', click: 'no' }),
					],
				],
			}
		}
		if (overlay.kind === 'keys')
			return {
				title: 'KEYS',
				lines: [
					...keysHelp.flatMap(([cap, help]) =>
						wrap(text(help), Math.max(8, width - 12)).map((each, at) => [
							...text((at ? '' : cap).padEnd(12), 'you'),
							...each,
						])
					),
					[],
					text('[↑↓] SCROLL   [ESC] CLOSE', 'muted'),
				],
				top: overlay.at,
				bottom: overlay.at + overlay.rows - 1,
			}
		if (overlay.kind === 'pick')
			return {
				title: overlay.title.toUpperCase(),
				lines: [
					...overlay.options.map((option, at) => choice(` ${option}`, at)),
					[],
					text('[↑↓] CHOOSE   [ENTER] TAKE   [ESC] CLOSE', 'muted'),
				],
				top: overlay.at,
				bottom: overlay.at,
			}
		const field = [...text('> '), ...text(overlay.query), caretCell]
		const results = findEntries(overlay).map((entry, at) =>
			choice(
				`${entry.kind.toUpperCase().padEnd(9)} ${String(entry.id).padEnd(18).slice(0, 18)} ${entry.title}`,
				at
			)
		)
		const note = overlay.note ? [text(overlay.note, 'muted')] : []
		return {
			title: overlay.mode === 'ask' ? 'ASK A FOLLOW-UP' : 'FIND',
			lines: [field, [], ...results, ...note, [], text('[↑↓] CHOOSE   [ENTER] GO   [ESC] CLOSE', 'muted')],
		}
	}

	function putOverlay(grid, width, height) {
		const overlay = state.overlay
		const whole = overlay.kind === 'viewer'
		const boxWidth = whole ? width : Math.min(width - 4, 86)
		const room = Math.max(1, height - (whole ? 2 : 6))
		overlay.rows = room
		const { title, lines, top, bottom } = overlayLines(boxWidth - 4)
		let scroll = Math.min(overlay.scroll ?? 0, Math.max(0, lines.length - room))
		if (bottom !== undefined && bottom >= scroll + room) scroll = Math.min(bottom - room + 1, lines.length - room)
		if (top !== undefined && top < scroll) scroll = top
		overlay.scroll = Math.max(0, scroll)
		scroll = overlay.scroll
		const ink = { fg: 'ink', bg: 'glass' }
		const body = lines.slice(scroll, scroll + room).map((each) => [{ ...glass }, ...each])
		while (whole && body.length < room) body.push([])
		const foot = whole ? viewer.hints() : ''
		const box = frameBox(body, boxWidth, cellsOf(title, { ...ink, keep: true }), 'double', ink, foot)
		const x = Math.floor((width - boxWidth) / 2)
		const y = whole ? 0 : Math.max(1, Math.floor((height - box.length) / 2))
		const shadow = Array.from({ length: box.length }, () =>
			Array.from({ length: boxWidth }, () => ({ ch: ' ', fg: 'ink', bg: 'shadow' }))
		)
		put(grid, shadow, x + 2, y + 1, boxWidth, box.length)
		put(grid, box, x, y, boxWidth, box.length)
		return { x, y, width: boxWidth, height: box.length }
	}

	function notice(width) {
		const text = state.message || (state.slow ? 'Loading…' : '')
		if (!text) return []
		const cells = cellsOf(` ${text}`, { fg: 'you', bg: 'panel', keep: true })
		return wrap(cells, width - 1)
			.slice(0, 4)
			.map((each) => [...each, ...Array.from({ length: width - each.length }, () => ({ ch: ' ', bg: 'panel' }))])
	}

	function bulkStrip(width) {
		if (!state.picks.size) return []
		const tone = { fg: 'on', bg: 'fill-you', keep: true }
		const cells = cellsOf(` ${state.picks.size} SELECTED `, tone)
		bulkActions(state.picks).forEach(({ action, label }, at) => {
			cells.push(...cellsOf(` [${at + 1}] ${label.toUpperCase()} `, { ...tone, click: action }))
		})
		while (cells.length < width) cells.push({ ...tone, ch: ' ' })
		return [cells.slice(0, width)]
	}

	function promptLine(width) {
		const { prompt } = state.regions
		if (!prompt) return []
		const status = find(prompt, (node) => hasClass(node, 'e84-prompt__status'))
		const path = find(prompt, (node) => hasClass(node, 'e84-prompt__path'))
		const right = status ? (layout(status, 400, view)[0] ?? []) : []
		const room = Math.max(0, width - right.length - 1)
		const left = path ? (layout(path, 400, view)[0] ?? []) : []
		const shownLeft = left.length > room ? [...left.slice(0, Math.max(0, room - 1)), { ...glass, ch: '…' }] : left
		const gap = Array.from({ length: Math.max(1, width - shownLeft.length - right.length) }, () => ({ ...glass }))
		return [...shownLeft, ...gap, ...right].slice(0, width)
	}

	function build(width, height) {
		const grid = Array.from({ length: height }, () => Array.from({ length: width }, () => ({ ...glass })))
		const built = { rects: [], overlayBox: null }
		const { head, nav, main, drawer, fbar } = state.regions
		let top = 0
		if (head) {
			built.head = buildRegion('head', width - 2)
			put(grid, built.head.lines, 1, 0, width - 2, 2)
			top = Math.min(2, built.head.lines.length) + 1
			built.rects.push({ name: 'head', x: 0, y: 0, width, height: top })
		}
		const strips = [...notice(width), ...bulkStrip(width)]
		const middle = height - top - 2 - strips.length
		put(grid, strips, 0, height - 2 - strips.length, width, strips.length)
		const { navWidth, mainWidth, sideWidth } = plan(width, middle)
		if (navWidth) framed('nav', nav, 0, top, navWidth - 1, middle, grid, built)
		if (mainWidth) framed('main', main, navWidth, top, mainWidth - (sideWidth ? 1 : 0), middle, grid, built)
		if (sideWidth && drawer) framed('side', drawer, width - sideWidth, top, sideWidth, middle, grid, built)
		else if (sideWidth) {
			built.side = buildRegion('side', sideWidth - 1)
			built.side.room = middle
			built.rects.push({ name: 'side', x: width - sideWidth, y: top, width: sideWidth, height: middle })
			const scroll = keepVisible('side', built.side, middle)
			put(
				grid,
				built.side.lines.slice(scroll, scroll + middle),
				width - sideWidth + 1,
				top,
				sideWidth - 1,
				middle
			)
		}
		const line = promptLine(width)
		built.bar = { lines: [line], targets: targetsOf([line]), room: 1 }
		pickFocus('bar', built.bar.targets)
		put(grid, [line], 0, height - 2, width, 1)
		built.rects.push({ name: 'bar', x: 0, y: height - 2, width, height: 1 })
		if (fbar) put(grid, layout(fbar, width, view), 0, height - 1, width, 1)
		if (state.overlay) built.overlayBox = putOverlay(grid, width, middle + top)
		for (const name of regionOrder) if (state.focus[name]) state.focusKeys[name] = keyOf(state.focus[name])
		if (!built[state.region]?.targets.length && !state.overlay) {
			const next = ['main', 'side', 'nav', 'head', 'bar'].find((name) => built[name]?.targets.length)
			if (next && next !== state.region && !built[state.region]?.lines.length) {
				state.region = next
				return build(width, height)
			}
		}
		return { grid, regions: built, rects: built.rects, overlayBox: built.overlayBox, width, height }
	}

	function marked() {
		const nodes = new Set([focusNode()])
		if (state.overlay) return nodes
		if (state.focus.nav?.attrs['aria-selected'] === 'true') nodes.add(state.focus.nav)
		if (state.regions.drawer && state.focus.main) nodes.add(state.focus.main)
		return nodes
	}

	function render(width) {
		const height = Math.max(8, size().rows)
		if (!state.built || state.built.width !== width || state.built.height !== height)
			state.built = build(width, height)
		const html = state.regions.html
		const effects = html?.attrs['data-effects'] !== 'off'
		const grid = effects ? state.built.grid.map((cells) => cells.slice()) : state.built.grid
		if (effects) splitLogo(grid)
		return paint(grid, {
			theme: html?.attrs['data-theme'] === 'contrast' ? 'contrast' : 'crt',
			effects,
			dim: state.dim,
			depth,
			marked: marked(),
		})
	}

	function listen() {
		state.stopEvents?.()
		state.stopEvents = null
		const subjects = state.regions.body.attrs?.['data-subjects']
		if (!subjects || state.closed) return
		const cursor = state.regions.body.attrs['data-cursor'] ?? ''
		let waiting = null
		state.stopEvents = agent.events(
			`/events?subjects=${encodeURIComponent(subjects)}&after=${encodeURIComponent(cursor)}`,
			() => {
				if (waiting) return
				state.pages.clear()
				waiting = later(300, () => {
					waiting = null
					refresh()
				})
			}
		)
	}

	function later(ms, run) {
		const timer = setTimeout(() => {
			state.timers.delete(timer)
			if (!state.closed) run()
		}, ms)
		state.timers.add(timer)
		return timer
	}

	function show(reply, { fresh }) {
		const samePage = reply.path.split('?')[0] === state.path.split('?')[0]
		state.path = reply.path
		state.doc =
			reply.type === 'text/html'
				? parseHtml(reply.text)
				: messageDoc(
						reply.path,
						reply.text ||
							`Checkmate cannot show this file here (${reply.type}). Open ${agent.origin}${reply.path} in a browser.`
					)
		state.regions = regionsOf(state.doc)
		if (fresh && !samePage) state.lists.clear()
		for (const select of findAll(state.doc, (node) => node.tag === 'select'))
			if (state.lists.has(keyOf(select))) dress(select, state.lists.get(keyOf(select)))
		state.before = new Map(findAll(state.doc, attr('data-record')).map((form) => [form, readRecord(form, asSent)]))
		state.focus = {}
		state.typing = false
		if (fresh) {
			if (!samePage) state.focusKeys = {}
			state.scroll = samePage ? state.scroll : {}
			state.revealed = new Set()
			state.overlay = null
			const at = new URL(reply.path, agent.origin).searchParams.get('at')
			const open = find(state.doc, attr('data-open'))?.attrs['data-open']
			if (at ?? open) state.focusKeys.main = `key:${at ?? open}`
			state.region = state.regions.drawer ? 'side' : 'main'
			const toast = state.regions.toast
			state.message =
				state.flash || (reply.status >= 400 && alertText(state.doc)) || (toast ? textOf(toast).trim() : '')
			state.flash = ''
			if (!samePage) clearPicks()
		} else if (state.overlay?.kind === 'dialog') {
			const again = find(state.doc, attr('data-act-dialog', state.overlay.name))
			state.overlay = again ? { ...state.overlay, node: again, focus: null } : null
			if (!again) state.message = 'This changed. Nothing was done.'
		}
		for (const pick of state.picks) if (!find(state.doc, attr('data-pick', pick))) state.picks.delete(pick)
		if (state.regions.html?.attrs['data-effects'] === 'off') state.dim = 1
		listen()
		changed()
		warm()
	}

	function fetchPage(path) {
		const kept = state.pages.get(path)
		if (kept && Date.now() - kept.at < pageKeptMs) return kept.reply
		const reply = agent.get(path)
		reply.catch(() => state.pages.delete(path))
		state.pages.delete(path)
		state.pages.set(path, { reply, at: Date.now() })
		if (state.pages.size > pagesKept) state.pages.delete(state.pages.keys().next().value)
		return reply
	}

	function warm() {
		clearTimeout(state.warming)
		state.timers.delete(state.warming)
		const mine = later(warmAfterMs, async () => {
			const rows = (state.built?.regions.main?.targets ?? []).filter((target) => isRow(target.node))
			const at = rows.findIndex((target) => target.node === state.focus.main)
			if (at < 0) return
			for (const row of [rows[at], rows[at + 1], rows[at - 1]]) {
				const href = row?.node.attrs['data-href']
				if (state.busy || state.warming !== mine) return
				if (href?.startsWith('/plans/') && href !== state.path) await fetchPage(href).catch(() => {})
			}
		})
		state.warming = mine
	}

	async function load(path, { push = true, fresh = true } = {}) {
		const ticket = ++state.loads
		const slow = fresh
			? later(slowAfterMs, () => {
					state.slow = true
					changed()
				})
			: null
		if (fresh) state.busy = true
		try {
			const reply = await (fresh ? fetchPage(path) : agent.get(path))
			state.pages.delete(path)
			if (state.closed || ticket !== state.loads) return
			if (push && fresh && reply.path !== state.path) state.history.push(state.path)
			show(reply, { fresh })
		} catch (error) {
			if (fresh && ticket === state.loads) say(`Checkmate did not answer. ${error.message}`)
		} finally {
			clearTimeout(slow)
			state.timers.delete(slow)
			if (fresh && ticket === state.loads) {
				state.busy = false
				state.slow = false
			}
		}
	}

	function refresh() {
		if (state.busy || state.typing || ['confirm', 'find', 'viewer'].includes(state.overlay?.kind)) return
		if (state.before.size) return
		load(state.path, { push: false, fresh: false })
	}

	function external(href) {
		return /^[a-z][a-z0-9+.-]*:/i.test(href) && !href.startsWith(agent.origin)
	}

	function jumpTo(id) {
		const place = find(state.doc, attr('id', id))
		const targets = state.built?.regions[state.region]?.targets ?? []
		const target = place && targets.find((each) => closest(each.node, (node) => node === place))
		if (!target) return say('This part is not on the screen.')
		setFocus(target.node)
		state.scroll[state.region] = target.top
		state.freeScroll = true
	}

	function open(href) {
		if (href?.startsWith('#') && href.length > 1) return jumpTo(href.slice(1))
		if (!href || href.startsWith('#')) return
		if (external(href)) return say(`Outside link: ${href}`)
		const url = new URL(href, new URL(state.path, agent.origin))
		load(url.pathname + url.search)
	}

	function back() {
		const target = state.regions.drawer?.attrs['data-back'] ?? state.regions.body.attrs?.['data-back']
		if (target) return load(target, { push: false })
		const last = state.history.pop()
		if (last) return load(last, { push: false })
		say('This is the first view. Q leaves the Checkmate TUI.')
	}

	function csrfNow() {
		const field = find(state.doc, attr('name', 'csrf'))
		return field?.attrs.value ?? find(state.doc, attr('data-csrf'))?.attrs['data-csrf'] ?? ''
	}

	async function send(path, fields) {
		state.pages.clear()
		const reply = await agent.post(path, fields)
		if (reply.status !== 403) return reply
		const page = await agent.get(state.path)
		const token = find(parseHtml(page.text), attr('name', 'csrf'))?.attrs.value
		if (!token) return reply
		return agent.post(
			path,
			fields.map(([name, value]) => (name === 'csrf' ? [name, token] : [name, value]))
		)
	}

	async function act(path, fields, done) {
		if (state.busy) return
		state.busy = true
		state.loads++
		state.pages.clear()
		try {
			const reply = await send(path, fields)
			if (state.closed) return
			if (reply.status >= 400)
				return say(alertText(parseHtml(reply.text)) || 'Checkmate refused the action. Nothing is recorded.')
			done?.()
			show(reply, { fresh: true })
		} catch {
			say('Checkmate did not answer. Check the record before you try again.')
		} finally {
			state.busy = false
		}
	}

	function submit(form, submitter) {
		if (form.attrs['data-record'] !== undefined) return saveRecord(form)
		const { fields, missing } = formFields(form, submitter, view)
		if (missing.length) {
			setFocus(missing[0])
			return say('Write the text first, then send.')
		}
		const action = submitter?.attrs.formaction ?? state.overlay?.action ?? form.attrs.action ?? state.path
		const url = new URL(action, new URL(state.path, agent.origin))
		if ((form.attrs.method ?? 'get').toLowerCase() === 'post')
			return act(url.pathname + url.search, fields, () => {
				for (const node of findAll(form, isTextField)) state.drafts.delete(keyOf(node))
			})
		const plain = form.attrs['data-list-form'] === undefined
		for (const node of findAll(form, attr('name'))) {
			const [, value] = fields.find(([name]) => name === node.attrs.name) ?? []
			if (value !== undefined && (plain || (value !== '' && value !== (node.attrs['data-default'] ?? ''))))
				url.searchParams.set(node.attrs.name, value)
		}
		return load(url.pathname + url.search)
	}

	function firstField(item) {
		const fields = findAll(item, (node) => isTextField(node) || node.tag === 'select')
		const text = fields.find((node) => node.tag === 'textarea')
		if (text) return text
		return (
			fields.find((node) => node.attrs.readonly === undefined && node.attrs['data-next-id'] === undefined) ??
			fields[0]
		)
	}

	function addTo(list, after) {
		state.made += 1
		const item = addItem(list, after, `n${state.made}`, view)
		setFocus(firstField(item) ?? list)
	}

	function dropItem(item) {
		const list = closest(item, attr('data-list'))
		const next = removeItem(item)
		setFocus((next && firstField(next)) ?? find(list, attr('data-list-add')) ?? list)
	}

	function shiftItem(item, step) {
		if (find(item, attr('data-item-move')) && moveItem(item, step)) changed()
	}

	function recordKey(name, focus) {
		const item = focus && closest(focus, attr('data-item'))
		if (!item || !closest(item, attr('data-record'))) return false
		if (name === 'alt+up' || name === 'alt+down') shiftItem(item, name === 'alt+up' ? -1 : 1)
		else if (name === 'alt+enter') addTo(closest(item, attr('data-list')), item)
		else if (name === 'alt+delete' || name === 'alt+backspace') dropItem(item)
		else return false
		return true
	}

	async function saveRecord(form) {
		const empty = findAll(form, (node) => node.attrs['data-path'] && node.attrs.required !== undefined).find(
			(node) => isTextField(node) && !view.value(node).trim()
		)
		if (empty) {
			setFocus(empty)
			return say('Fill in this field first, then save.')
		}
		let input
		try {
			input = recordChange(form, state.before.get(form), view)
		} catch (error) {
			return say(error.message)
		}
		if (!input) return say('No changes. Nothing is saved.')
		const { reply, error } = await record(form.attrs.action, input)
		if (error) return say(error)
		const data = reply.data ?? {}
		for (const node of findAll(form, attr('data-path'))) {
			state.drafts.delete(keyOf(node))
			state.checks.delete(keyOf(node))
			state.selects.delete(keyOf(node))
		}
		state.flash = [`Saved ${reply.subject}.`, ...savedNotes(reply)].join(' · ')
		load(data.planId && data.revision ? `/plans/${data.planId}@${data.revision}` : form.attrs['data-next'], {
			push: false,
		})
	}

	function setFocus(node) {
		if (state.overlay?.kind === 'dialog') state.overlay.focus = node
		else {
			state.focus[state.region] = node
			state.focusKeys[state.region] = keyOf(node)
		}
		state.freeScroll = false
		state.typing = isTextField(node)
		state.caret = [...view.value(node)].length
		changed()
		warm()
	}

	function openDialog(button) {
		const name = button.attrs['data-act']
		const node = find(state.doc, attr('data-act-dialog', name))
		if (!node) return say('Checkmate cannot open this form here.')
		const form = find(node, attr('data-act-form'))
		const titleNode = find(node, attr('data-act-title')) ?? titleOf(node)
		state.overlay = {
			kind: 'dialog',
			name,
			node,
			focus: null,
			action: button.attrs['data-action'] ?? form?.attrs.action,
			plan: button.attrs['data-plan'],
			title: button.attrs['data-title'] ?? (titleNode ? textOf(titleNode).trim() : name),
		}
		try {
			const fill = JSON.parse(button.attrs['data-fill'] ?? '{}')
			for (const [field, value] of Object.entries(fill)) {
				const input = form && find(form, attr('name', field))
				if (input) state.drafts.set(keyOf(input), String(value))
			}
		} catch {}
		state.typing = false
		changed()
	}

	function openViewer(link) {
		const links = findAll(state.doc, attr('data-view'))
		viewer.open(link, links)
		state.overlay = { kind: 'viewer' }
		state.typing = false
		changed()
	}

	function viewerKey(name) {
		const reply = viewer.key(name)
		if (reply.close) return closeOverlay()
		if (reply.say) say(reply.say)
	}

	function closeOverlay() {
		if (state.overlay?.kind === 'viewer') viewer.close()
		state.overlay = null
		state.typing = false
		changed()
	}

	function ask({ title, text = '', yes = 'Confirm', field, match }) {
		return new Promise((resolve) => {
			const back = state.overlay?.kind === 'dialog' ? state.overlay : null
			state.overlay = { kind: 'confirm', title, text, yes, field, match, value: '', resolve, back }
			state.typing = false
			changed()
		})
	}

	function press(button) {
		const has = (name) => button.attrs[name] !== undefined
		if (has('data-keys-open')) {
			state.overlay = { kind: 'keys', at: 0 }
			return changed()
		}
		if (has('data-find-open')) return openFind()
		if (has('data-ask-follow')) return openFind('ask')
		if (has('data-act')) return openDialog(button)
		if (['data-act-cancel', 'data-keys-close', 'data-confirm-no'].some(has)) return closeOverlay()
		if (has('data-copy')) return copyDefects(defectsAddress(planOf(), [button.attrs['data-copy']]), '1 defect')
		if (has('data-record-action')) return recordAct(button)
		if (has('data-model-refresh') || has('data-tester-model-refresh')) {
			state.catalogs.clear()
			return say('Checkmate loads the dolls again when you open a list.')
		}
		if (has('data-list-add')) return addTo(closest(button, attr('data-list')), null)
		if (has('data-item-remove')) return dropItem(closest(button, attr('data-item')))
		if (has('data-item-move'))
			return shiftItem(closest(button, attr('data-item')), Number(button.attrs['data-item-move']))
		const form = formOf(button)
		if (!form) return say('This control needs the review UI in a browser.')
		if ((button.attrs.type ?? 'submit') !== 'submit') return say('This control needs the review UI in a browser.')
		if (!has('data-ask-title')) return submit(form, button)
		ask({
			title: button.attrs['data-ask-title'],
			text: button.attrs['data-ask-text'] ?? '',
			yes: button.attrs['data-ask-yes'] ?? 'Yes',
		}).then((answer) => (answer ? submit(form, button) : say('Nothing is recorded.')))
	}

	function planOf() {
		return (
			find(state.doc, attr('data-review'))?.attrs['data-plan'] ??
			find(state.doc, attr('data-bulk'))?.attrs['data-plan']
		)
	}

	async function copyDefects(address, count) {
		try {
			const reply = await agent.get(address)
			if (reply.status >= 400) return say('Checkmate could not make the text. Nothing is copied.')
			copy(reply.text)
			viewer.openText(`Copied ${count}`, reply.text)
			state.overlay = { kind: 'viewer' }
			changed()
		} catch {
			say('Checkmate did not answer. Nothing is copied.')
		}
	}

	async function record(path, input) {
		const actor = find(state.doc, attr('data-actor'))
		const fields = [
			['csrf', csrfNow()],
			['input', JSON.stringify(input)],
			...(actor && view.value(actor).trim() ? [['actor', view.value(actor).trim()]] : []),
		]
		try {
			const reply = await send(path, fields)
			const body = JSON.parse(reply.text || '{}')
			if (reply.status < 400) return { reply: body }
			const holds = (body.holds ?? []).map((hold) => hold.label).join(', ')
			return {
				error: `${body.error ?? 'Checkmate refused the change. Nothing is recorded.'}${holds ? ` What holds it: ${holds}.` : ''}`,
			}
		} catch {
			return { error: 'Checkmate did not answer. Check the record before you try again.' }
		}
	}

	function recordAddress(key) {
		if (key.kind === 'plan') return `/plans/${key.id}`
		return `/settings/targets/${key.kind === 'target' ? key.id : key.targetId}`
	}

	async function archive(key, name, archived, after) {
		const { error } = await record('/records/archive', { ...key, archived })
		if (error) return say(error)
		state.undo = archived ? { key, name } : null
		state.flash = archived ? `Archived ${name}. U undoes the archive.` : `Restored ${name}.`
		load(archived ? after : recordAddress(key), { push: false })
	}

	async function recordAct(button) {
		const action = button.attrs['data-record-action']
		const id = button.attrs['data-record-id']
		const targetId = button.attrs['data-record-target']
		const key = { kind: button.attrs['data-record-kind'], id, ...(targetId ? { targetId } : {}) }
		const name = targetId ? `${targetId}/${id}` : id
		const after = button.attrs['data-record-after']
		if (action !== 'delete') return archive(key, name, action === 'archive', after)
		const preview = await record('/records/delete', key)
		if (preview.error) return say(preview.error)
		const answer = await ask({
			title: `Delete ${name}?`,
			text: `Checkmate removes these records and their files for good. This cannot be undone. To keep them, archive instead.\n\n${deleteSummary(preview.reply.data ?? {})}`,
			field: `Type ${id} to delete it`,
			match: id,
			yes: 'Delete',
		})
		if (!answer) return say('Nothing is deleted.')
		const { error } = await record('/records/delete', { ...key, confirm: id })
		if (error) return say(error)
		state.flash = `Deleted ${name}.`
		load(after, { push: false })
	}

	function undo() {
		const { key, name } = state.undo
		state.undo = null
		return archive(key, name, false)
	}

	function reveal(link) {
		const row = rowOf(link)
		const extra = row && find(row, attr('data-extra', link.attrs['data-reveal']))
		const beside = !row && state.regions.side && find(state.regions.side, isTextField)
		if (beside) return setFocus(beside)
		if (!extra) return open(link.attrs.href)
		state.revealed.add(extraKey(extra))
		const field = find(extra, isTextField)
		if (field) setFocus(field)
		else changed()
	}

	function activate(node) {
		if (!node) return
		if (isRow(node)) {
			if (node.attrs['data-href']) return open(node.attrs['data-href'])
			const opener = find(node, attr('data-view'))
			if (opener) return openViewer(opener)
			const fold = find(node, (each) => each.tag === 'summary')
			if (fold) return activate(fold)
			const first = options(node)[0]
			return first ? activate(first) : undefined
		}
		if (node.tag === 'a' && node.attrs['data-view'] !== undefined) return openViewer(node)
		if (node.tag === 'a' && node.attrs.download !== undefined)
			return say(`Download: ${agent.origin}${node.attrs.href}`)
		if (node.tag === 'a') return node.attrs['data-reveal'] !== undefined ? reveal(node) : open(node.attrs.href)
		if (node.tag === 'button') return press(node)
		if (node.tag === 'summary') {
			const fold = node.parent
			state.folds.set(keyOf(fold), !view.open(fold))
			if (fold.attrs['data-tester-models'] !== undefined && view.open(fold)) loadTesters(fold)
			return changed()
		}
		if (isTextField(node)) return setFocus(node)
		if (node.tag === 'select') return pick(node)
		if (node.attrs.type === 'radio') state.choices.set(groupKey(node), node.attrs.value ?? 'on')
		else if (node.attrs.type === 'checkbox') state.checks.set(keyOf(node), !view.checked(node))
		else if (node.attrs.type === 'submit') return formOf(node) ? submit(formOf(node), node) : undefined
		changed()
	}

	function options(scope) {
		return findAll(scope, (node) => node.attrs['data-option'] !== undefined && node.attrs.disabled === undefined)
	}

	function choose(number) {
		if (state.picks.size && !state.overlay) {
			const entry = bulkActions(state.picks)[number - 1]
			return entry ? bulk(entry.action) : say(`No option ${number} for the selection.`)
		}
		const focus = focusNode()
		const row = focus && rowOf(focus)
		const dialog = state.overlay?.kind === 'dialog' ? state.overlay.node : null
		const scope = dialog ?? row ?? state.regions.side ?? state.regions.scroll
		const keyed = find(scope, attr('data-key-n', String(number)))
		const choice = keyed ?? options(scope)[number - 1] ?? (row ? null : options(state.regions.scroll)[number - 1])
		if (!choice) return say(`No option ${number} here.`)
		activate(choice)
	}

	function letterKey(letter) {
		const scopes = [state.regions.side, state.regions.scroll, state.regions.nav].filter(Boolean)
		const named = (node) =>
			(node.tag === 'a' || node.tag === 'button') &&
			node.attrs.disabled === undefined &&
			node.attrs['data-close'] === undefined &&
			node.children.some(
				(child) => child.tag === 'kbd' && textOf(child).trim().toLowerCase() === letter.toLowerCase()
			)
		for (const scope of scopes) {
			const match = find(scope, named)
			if (match) return match
		}
		return null
	}

	function targetsNow() {
		if (state.overlay?.kind === 'dialog') return state.overlay.targets ?? []
		return state.built?.regions[state.region]?.targets ?? []
	}

	function move(step) {
		const targets = targetsNow()
		const region = state.built?.regions[state.region]
		const at = targets.findIndex((target) => target.node === focusNode())
		const next = targets[at + step]
		const room = region?.room ?? 1
		const scroll = state.scroll[state.region] ?? 0
		if (!state.overlay && region && (!next || next.top >= scroll + room * 2 || next.bottom < scroll - room)) {
			const most = Math.max(0, region.lines.length - room)
			const moved = Math.max(0, Math.min(most, scroll + step * 3))
			if (moved === scroll && !next) return
			state.scroll[state.region] = moved
			state.freeScroll = true
			if (!next) return changed()
		}
		if (next) setFocus(next.node)
	}

	function page(step) {
		const region = state.built?.regions[state.region]
		if (!region || state.overlay) return
		const room = region.room ?? 1
		const most = Math.max(0, region.lines.length - room)
		const scroll = Math.max(0, Math.min(most, (state.scroll[state.region] ?? 0) + step * Math.max(1, room - 2)))
		state.scroll[state.region] = scroll
		state.freeScroll = true
		const inView = region.targets.find((target) => target.top >= scroll && target.top < scroll + room)
		if (inView) {
			state.focus[state.region] = inView.node
			state.typing = false
		}
		changed()
	}

	function nextRegion(step) {
		const names = regionOrder.filter((name) => state.built?.regions[name]?.targets.length)
		if (!names.length) return
		const at = names.indexOf(state.region)
		state.region = names[(at + step + names.length) % names.length]
		state.typing = false
		state.freeScroll = false
		changed()
	}

	function clearPicks() {
		state.picks.clear()
		state.anchor = null
		state.rangeBase = null
	}

	function togglePick() {
		const row = focusNode()
		const pick = row && isRow(row) ? row.attrs['data-pick'] : null
		if (!pick) return say('This record cannot be selected.')
		if (!state.picks.delete(pick)) state.picks.add(pick)
		state.anchor = null
		state.rangeBase = null
		changed()
	}

	function extendPicks(step) {
		const rows = targetsNow()
			.map((target) => target.node)
			.filter(isRow)
		const at = rows.indexOf(focusNode())
		const next = rows[at + step]
		if (at < 0 || !next || state.overlay) return
		if (!state.anchor) {
			state.anchor = keyOf(rows[at])
			state.rangeBase = new Set(state.picks)
		}
		const from = rows.findIndex((row) => keyOf(row) === state.anchor)
		const to = rows.indexOf(next)
		state.picks = new Set(state.rangeBase)
		for (const row of rows.slice(Math.min(from, to), Math.max(from, to) + 1))
			if (row.attrs['data-pick']) state.picks.add(row.attrs['data-pick'])
		setFocus(next)
	}

	async function bulk(action) {
		if (action === 'clear') {
			clearPicks()
			return say('The selection is cleared.')
		}
		if (action === 'copy') {
			const { address, count } = bulkCopy(state.picks, planOf())
			return copyDefects(address, count)
		}
		const request = bulkRequest(action, state.picks, planOf())
		const answer = await ask({ ...request.ask })
		if (!answer) return say('Nothing is recorded. The selection stays.')
		const fields = [['csrf', csrfNow()], ['return', state.path], ...request.fields]
		if (request.reason) fields.push(['reason', answer.value])
		act(request.path, fields, clearPicks)
	}

	function jumpSection(step) {
		const targets = targetsNow()
		const lines = state.built?.regions[state.region]?.lines ?? []
		const heads = lines.flatMap((cells, at) => (cells.some((cell) => cell.head) ? [at] : []))
		const starts = heads
			.map((head) => targets.find((target) => target.top > head))
			.filter((target, at, all) => target && all.indexOf(target) === at)
		const now = targets.find((target) => target.node === focusNode())
		if (!starts.length || !now) return say('This list has no sections.')
		const next =
			step > 0 ? starts.find((target) => target.top > now.top) : starts.findLast((target) => target.top < now.top)
		if (next) setFocus(next.node)
	}

	function stepItem(step) {
		const rows = (state.built?.regions.main?.targets ?? []).filter((target) => isRow(target.node))
		const at = rows.findIndex((target) => target.node === state.focus.main)
		const next = rows[at + step]
		if (!state.regions.drawer || !next) return say('No more records in this list.')
		open(next.node.attrs['data-href'])
	}

	function openFind(mode = 'find') {
		state.overlay = { kind: 'find', mode, query: '', results: [], at: 0, note: '' }
		changed()
	}

	function findEntries(overlay) {
		const query = overlay.query.trim()
		const ask = query ? [{ kind: 'ask', id: '', title: `Ask Checkmate: ${query}`, ask: true }] : []
		return [...(overlay.mode === 'ask' ? [] : overlay.results), ...ask]
	}

	async function askNow(overlay) {
		const query = overlay.query.trim()
		if (!query || overlay.asking) return
		overlay.asking = true
		overlay.note = 'Sending…'
		changed()
		const fields = [
			['csrf', csrfNow()],
			['text', query],
			['chat', '1'],
			['harness', find(state.doc, attr('data-find'))?.attrs['data-harness'] ?? ''],
			['screen', find(state.doc, attr('data-chat-back'))?.attrs['data-chat-back'] ?? state.path],
		]
		try {
			const reply = await send('/requests', fields)
			if (state.overlay !== overlay) return
			if (reply.status < 400 && /^\/(chats|plans)\/[^/]+$/.test(reply.path.split('?')[0])) {
				state.history.push(state.path)
				return show(reply, { fresh: true })
			}
			overlay.note = alertText(parseHtml(reply.text)) || 'Checkmate could not send the message.'
		} catch {
			overlay.note = 'Checkmate did not answer.'
		}
		overlay.asking = false
		changed()
	}

	const optionsOf = (select) => select.children.filter((child) => child.tag === 'option')
	const valueOf = (option) => option.attrs.value ?? textOf(option).trim()
	const choicesOf = (select) =>
		optionsOf(select).map((option) => ({ label: textOf(option).trim(), value: valueOf(option) }))

	function chosen(select) {
		const option = optionsOf(select)[view.selected(select)]
		return option ? valueOf(option) : ''
	}

	function dress(select, choices) {
		select.children = choices.map((choice) => ({
			tag: 'option',
			attrs: { value: choice.value },
			children: [{ text: choice.label }],
			parent: select,
		}))
		delete select.attrs.disabled
	}

	function setChoices(select, choices, value) {
		state.lists.set(keyOf(select), choices)
		dress(select, choices)
		state.selects.set(
			keyOf(select),
			Math.max(
				0,
				choices.findIndex((choice) => choice.value === value)
			)
		)
	}

	async function catalogOf(select) {
		const harness = find(formOf(select) ?? state.doc, attr('data-chat-harness'))
		const address = catalogAddress(select, harness ? chosen(harness) : '')
		if (!address) return null
		if (state.catalogs.has(address)) return state.catalogs.get(address)
		say('Loading dolls…')
		const reply = await agent.get(address)
		const data = JSON.parse(reply.text || '{}')
		if (reply.status >= 400) throw Error(data.error || 'Could not load dolls. Try again.')
		state.catalogs.set(address, data)
		state.message = ''
		return data
	}

	function emptyLabel(select, fallback) {
		return choicesOf(select).find((choice) => choice.value === '')?.label || fallback
	}

	async function fillModels(select) {
		const catalog = await catalogOf(select)
		if (!catalog) return
		const filter = filterOf(select)
		const selected = chosen(select)
		const choices = modelChoices(catalog, {
			selected,
			query: filter ? view.value(filter).trim().toLowerCase() : '',
			defaultLabel: emptyLabel(select, 'Host default'),
			primaryOnly: select.attrs['data-chat-model'] !== undefined,
		})
		setChoices(select, choices, selected)
	}

	async function fillEffort(effort) {
		const model = modelOf(effort)
		const catalog = model && (await catalogOf(model))
		if (!catalog) return false
		const panel = closest(model, attr('data-model-catalog'))
		const testers = closest(model, attr('data-tester-models'))
		const usual =
			model.attrs.id === 'tester-model'
				? panel?.attrs['data-tester-default']
				: testers && state.testers.get(keyOf(testers))?.model
		const levels = effortLevels(catalog, chosen(model) || usual || '')
		if (!levels.length) return false
		const first = emptyLabel(effort, effort.attrs['data-chat-effort'] !== undefined ? 'Host default' : 'Default')
		setChoices(
			effort,
			[{ label: first, value: '' }, ...levels.map((level) => ({ label: level, value: level }))],
			chosen(effort)
		)
		return true
	}

	async function loadTesters(details) {
		const form = formOf(details)
		const { fields } = formFields(form, null, view)
		const field = (name) => fields.find((each) => each[0] === name)?.[1]
		const params = new URLSearchParams({
			harness: details.attrs['data-harness'],
			level: field('level') ?? 'normal',
		})
		const plan = /^\/plans\/([^/]+)\/test$/.exec(state.overlay?.action ?? form.attrs.action ?? '')
		if (plan) params.set('plan', decodeURIComponent(plan[1]))
		else params.set('target', field('target') ?? '')
		try {
			const reply = await agent.get(`/settings/harness/tester-count?${params}`)
			const data = JSON.parse(reply.text || '{}')
			if (reply.status >= 400) return say(data.error || 'Could not load replicants.')
			state.testers.set(keyOf(details), data)
			for (const row of findAll(details, attr('data-tester-model-row'))) {
				const select = find(row, attr('data-tester-model-select'))
				if (Number(row.attrs['data-tester-model-row']) <= data.count)
					setChoices(select, choicesOf(select), chosen(select))
			}
			changed()
		} catch {
			say('Could not load replicants.')
		}
	}

	async function pick(select) {
		try {
			if (isModelList(select)) await fillModels(select)
			if (isEffortList(select) && !(await fillEffort(select))) return say('This doll has no effort levels.')
		} catch (error) {
			say(error.message)
		}
		openPick(select)
	}

	async function afterPick(select) {
		const composer = select.attrs['data-chat-harness'] !== undefined && formOf(select)
		const lists = composer
			? findAll(composer, (node) => node.tag === 'select' && (isModelList(node) || isEffortList(node)))
			: []
		for (const list of lists) {
			setChoices(list, [{ label: 'Host default', value: '' }], '')
			if (isEffortList(list)) state.lists.delete(keyOf(list))
		}
		const effort = isModelList(select) && effortOf(select)
		if (effort) await fillEffort(effort).catch(() => false)
		changed()
	}

	function openPick(select) {
		const options = optionsOf(select)
		const label = find(formOf(select) ?? state.doc, attr('for', select.attrs.id ?? ' '))
		state.overlay = {
			kind: 'pick',
			select,
			back: state.overlay,
			title: label ? textOf(label).trim() : (select.attrs['aria-label'] ?? select.attrs.name ?? 'Choose'),
			options: options.map((option) => textOf(option).trim() || '—'),
			at: view.selected(select),
		}
		changed()
	}

	function pickKey(name, text) {
		const overlay = state.overlay
		const last = overlay.options.length - 1
		const to = (at) => {
			overlay.at = Math.max(0, Math.min(last, at))
			changed()
		}
		if (name === 'up' || name === 'k') return to(overlay.at - 1)
		if (name === 'down' || name === 'j') return to(overlay.at + 1)
		if (name === 'home' || name === 'pageUp') return to(0)
		if (name === 'end' || name === 'pageDown') return to(last)
		if (name === 'enter' || name === 'space' || name === 'right') {
			state.selects.set(keyOf(overlay.select), overlay.at)
			state.overlay = overlay.back
			afterPick(overlay.select)
			const form = formOf(overlay.select)
			return form?.attrs['data-list-form'] !== undefined ? submit(form, null) : undefined
		}
		if (name === 'escape' || name === 'left') {
			state.overlay = overlay.back
			return changed()
		}
		const letter = text.toLowerCase()
		const from = overlay.options.findIndex(
			(option, at) => at > overlay.at && option.toLowerCase().startsWith(letter)
		)
		const found = from < 0 ? overlay.options.findIndex((option) => option.toLowerCase().startsWith(letter)) : from
		if (letter && found >= 0) to(found)
	}

	async function findNow() {
		const overlay = state.overlay
		const query = overlay.query
		if (!query.trim()) {
			overlay.results = []
			return changed()
		}
		try {
			const reply = await agent.get(`/find?q=${encodeURIComponent(query)}`)
			if (state.overlay !== overlay || overlay.query !== query) return
			const found = JSON.parse(reply.text)
			overlay.results = found.results ?? []
			overlay.at = 0
			overlay.note = found.more ? `${found.more} more. Type more words to narrow the list.` : ''
		} catch {
			overlay.note = 'Checkmate did not answer.'
		}
		changed()
	}

	function findKey(name, text) {
		const overlay = state.overlay
		if (name === 'escape') return closeOverlay()
		if (overlay.asking) return
		const entries = findEntries(overlay)
		if (name === 'up' || name === 'down') {
			const step = name === 'down' ? 1 : -1
			overlay.at = Math.max(0, Math.min(entries.length - 1, overlay.at + step))
			return changed()
		}
		if (name === 'enter') {
			const entry = entries[overlay.at]
			if (!entry) return
			if (entry.ask) return askNow(overlay)
			closeOverlay()
			return open(entry.href)
		}
		if (name === 'backspace') overlay.query = [...overlay.query].slice(0, -1).join('')
		else if (text) overlay.query += text
		else return
		overlay.at = 0
		overlay.note = ''
		changed()
		if (overlay.mode !== 'ask') findNow()
	}

	function edit(node, name, text) {
		const chars = [...view.value(node)]
		const at = Math.min(state.caret, chars.length)
		const multiline = node.tag === 'textarea'
		const store = (next, caret) => {
			if (node.attrs.readonly !== undefined) return say('Checkmate sets this field.')
			state.drafts.set(keyOf(node), next.join(''))
			state.caret = caret
			changed()
		}
		if (name === 'escape') {
			state.typing = false
			const row = rowOf(node)
			if (row && state.region !== 'side' && !state.overlay) {
				const extra = closest(node, attr('data-extra'))
				if (extra) state.revealed.delete(extraKey(extra))
				state.focus[state.region] = row
			}
			return changed()
		}
		if (name === 'left') return store(chars, Math.max(0, at - 1))
		if (name === 'right') return store(chars, Math.min(chars.length, at + 1))
		if (name === 'home' || name === 'ctrl+a') return store(chars, 0)
		if (name === 'end' || name === 'ctrl+e') return store(chars, chars.length)
		if (name === 'backspace') return at ? store([...chars.slice(0, at - 1), ...chars.slice(at)], at - 1) : undefined
		if (name === 'delete') return store([...chars.slice(0, at), ...chars.slice(at + 1)], at)
		const form = formOf(node)
		if (name === 'ctrl+s' || (name === 'enter' && (!multiline || form?.attrs['data-field-form'] !== undefined))) {
			if (!form) return
			const asks = find(form, attr('data-ask-title'))
			return asks
				? press(asks)
				: submit(
						form,
						find(form, (each) => each.tag === 'button' && (each.attrs.type ?? 'submit') === 'submit')
					)
		}
		const typed = name === 'enter' || name === 'ctrl+j' ? '\n' : text
		if (!typed) return false
		const added = [...(multiline ? typed : typed.replace(/[\r\n]+/g, ' '))]
		return store([...chars.slice(0, at), ...added, ...chars.slice(at)], at + added.length)
	}

	function confirmKey(name, text) {
		const overlay = state.overlay
		const typing = overlay.field !== undefined
		const done = (answer) => {
			state.overlay = overlay.back
			changed()
			overlay.resolve(answer)
		}
		if (name === 'escape' || (!typing && (name === 'left' || name === 'n'))) return done(null)
		if (name === 'enter' || (!typing && (name === 'y' || name === '1'))) {
			const value = overlay.value.trim()
			if (typing && (!value || (overlay.match && value !== overlay.match))) return undefined
			return done({ value })
		}
		if (!typing) return undefined
		if (name === 'backspace') overlay.value = [...overlay.value].slice(0, -1).join('')
		else if (text) overlay.value += text.replace(/[\r\n]+/g, ' ')
		changed()
	}

	function fkey(number) {
		const key = state.regions.fbar && find(state.regions.fbar, attr('data-fkey', String(number)))
		if (!key) return
		if (key.tag === 'a' && key.attrs.href === state.path && number === 10) return leave()
		activate(key)
	}

	function key(name, text = '') {
		if (state.closed) return
		if (name === 'ctrl+c') return leave()
		const overlay = state.overlay
		const hadMessage = state.message
		if (hadMessage) state.message = ''
		if (overlay?.kind === 'viewer') return name === '?' ? fkey(1) : viewerKey(name)
		if (overlay?.kind === 'find') return findKey(name, text)
		if (overlay?.kind === 'pick') return pickKey(name, text)
		if (overlay?.kind === 'keys') {
			if (name !== 'up' && name !== 'down') return closeOverlay()
			overlay.at = Math.max(0, overlay.at + (name === 'down' ? 3 : -3))
			return changed()
		}
		if (overlay?.kind === 'confirm') return confirmKey(name, text)
		const focus = focusNode()
		if (!overlay && recordKey(name, focus)) return
		if (
			focus &&
			state.typing &&
			isTextField(focus) &&
			!['up', 'down', 'tab', 'shift+tab', 'pageUp', 'pageDown'].includes(name) &&
			!/^f\d+$/.test(name)
		) {
			if (edit(focus, name, text) !== false) return
		}
		const function_ = /^f(\d{1,2})$/.exec(name)
		if (function_) return fkey(Number(function_[1]))
		if (name === 'up' || name === 'k') return move(-1)
		if (name === 'down' || name === 'j') return move(1)
		if (name === 'enter' || name === 'right') return activate(focus)
		if (name === 'space') return focus && !isRow(focus) ? activate(focus) : togglePick()
		if (name === 'shift+up' || name === 'shift+down') return extendPicks(name === 'shift+down' ? 1 : -1)
		if (/^[1-9]$/.test(name)) return choose(Number(name))
		if (name === 'ctrl+s' && focus && formOf(focus)) return submit(formOf(focus), null)
		if (overlay?.kind === 'dialog') {
			if (name === 'escape' || name === 'left') return closeOverlay()
			if (name === 'tab') return move(1)
			if (name === 'shift+tab') return move(-1)
			return hadMessage ? changed() : undefined
		}
		if (name === 'escape' && state.picks.size) return bulk('clear')
		if (name === 'u' && state.undo) return undo()
		if (name === '[' || name === ']') return jumpSection(name === ']' ? 1 : -1)
		const keyed = /^[a-z]$/i.test(name) ? letterKey(name) : null
		if (keyed) return activate(keyed)
		if (name === 'left' && state.region === 'main' && state.built?.regions.nav?.targets.length) {
			state.region = 'nav'
			return changed()
		}
		if (name === 'escape' || name === 'left') return back()
		if (name === 'tab') return nextRegion(1)
		if (name === 'shift+tab') return nextRegion(-1)
		if (name === 'home' || name === 'end') {
			const edge = targetsNow().at(name === 'home' ? 0 : -1)
			return edge ? setFocus(edge.node) : undefined
		}
		if (name === 'pageDown') return page(1)
		if (name === 'pageUp') return page(-1)
		if (name === '/' || name === 'ctrl+k') return openFind()
		if (name === '?') return fkey(1)
		if (name === 'n') return stepItem(1)
		if (name === 'p') return stepItem(-1)
		if (name === 'r') return load(state.path, { push: false, fresh: false })
		if (name === 'q') return leave()
		if (name === 't' || name === 'x') {
			const button =
				state.regions.prompt && find(state.regions.prompt, attr('name', name === 't' ? 'theme' : 'effects'))
			return button ? press(button) : undefined
		}
		if (name === 'e') {
			const link = find(state.doc, attr('data-edit-key'))
			return link ? open(link.attrs.href) : say('Nothing to edit here.')
		}
		if (hadMessage) changed()
	}

	function scrollBy(name, lines) {
		const region = state.built?.regions[name]
		if (!region?.room) return
		const most = Math.max(0, region.lines.length - region.room)
		state.scroll[name] = Math.max(0, Math.min(most, (state.scroll[name] ?? 0) + lines))
		if (name === state.region) state.freeScroll = true
		changed()
	}

	function overlayPress(cell, within) {
		const overlay = state.overlay
		if (overlay.kind === 'viewer') return undefined
		if (!within || overlay.kind === 'keys') return key('escape')
		if (overlay.kind === 'confirm' && cell.click) return key(cell.click === 'yes' ? 'enter' : 'escape')
		if (typeof cell.click === 'number') {
			overlay.at = cell.click
			return key('enter')
		}
		const node = cell.hit ?? cell.target
		if (overlay.kind !== 'dialog' || !node) return undefined
		if (cell.target) setFocus(cell.target)
		if (!isTextField(node)) activate(node)
	}

	function mouse({ type, x, y, delta = 0 }) {
		const built = state.built
		const cell = built?.grid[y]?.[x]
		if (state.closed || !cell) return
		const rect = built.rects.find((each) => inside(each, x, y))
		if (type === 'wheel') {
			if (state.overlay?.kind === 'viewer') return void viewer.scroll(delta * 3)
			if (state.overlay) return key(delta > 0 ? 'down' : 'up')
			return rect ? scrollBy(rect.name, delta * 3) : undefined
		}
		if (type !== 'press') return
		state.message = ''
		if (state.overlay) return overlayPress(cell, inside(built.overlayBox, x, y))
		const node = cell.hit ?? cell.target
		if (typeof cell.click === 'string') return bulk(cell.click)
		if (node && isFkey(node)) return fkey(Number(node.attrs['data-fkey']))
		if (!rect) return changed()
		state.region = rect.name
		state.typing = false
		if (!node) return changed()
		if (cell.target) setFocus(cell.target)
		if (!isTextField(node)) activate(node)
	}

	function flicker() {
		const dip = (after, depth, hold) =>
			later(after, () => {
				if (state.regions.html?.attrs['data-effects'] === 'off') return
				state.dim = depth
				requestRender()
				later(hold, () => {
					state.dim = 1
					requestRender()
				})
			})
		dip(5460, 0.9, 120)
		dip(5820, 0.93, 180)
		later(6000, flicker)
	}

	function close() {
		state.closed = true
		viewer.close()
		decoder.stop()
		state.stopEvents?.()
		for (const timer of state.timers) clearTimeout(timer)
		state.timers.clear()
	}

	return {
		render,
		key,
		mouse,
		say,
		open: (path) => load(path, { push: false }),
		start: flicker,
		close,
		invalidate: () => {
			state.built = null
		},
	}
}
