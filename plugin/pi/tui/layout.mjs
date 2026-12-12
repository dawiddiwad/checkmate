import { findAll, hasClass, textOf } from './html.mjs'
import { styleOf } from './sheet.mjs'

const wide = [
	[0x1100, 0x115f],
	[0x2e80, 0xa4cf],
	[0xac00, 0xd7a3],
	[0xf900, 0xfaff],
	[0xfe30, 0xfe4f],
	[0xff00, 0xff60],
	[0xffe0, 0xffe6],
	[0x1f300, 0x1faff],
	[0x20000, 0x3fffd],
]
const joined = [
	[0x300, 0x36f],
	[0x200b, 0x200f],
	[0xfe00, 0xfe0f],
]
const within = (ranges, code) => ranges.some(([from, to]) => code >= from && code <= to)

export function cellsOf(text, ink) {
	const cells = []
	for (const char of text) {
		const code = char.codePointAt(0)
		if (code < 32 || code === 127) continue
		if (within(joined, code)) {
			if (cells.length) cells[cells.length - 1] = { ...cells.at(-1), ch: cells.at(-1).ch + char }
			continue
		}
		cells.push({ ...ink, ch: char === ' ' ? ' ' : char, glue: char === ' ' || ink.glue })
		if (within(wide, code)) cells.push({ ...ink, ch: '', glue: true })
	}
	return cells
}

function shown(text, ink) {
	return ink.keep ? text : text.toUpperCase()
}

function space(ink, count = 1) {
	return Array.from({ length: Math.max(0, count) }, () => ({ ...ink, ch: ' ', glue: false }))
}

function pad(cells, width, ink) {
	return cells.length >= width ? cells.slice(0, width) : [...cells, ...space(ink, width - cells.length)]
}

function cut(cells, width, ink) {
	if (cells.length <= width) return cells
	if (width < 1) return []
	return [...cells.slice(0, width - 1), { ...(cells[width - 1] ?? ink), ch: '…' }]
}

function trimEnd(cells) {
	let end = cells.length
	while (end > 0 && cells[end - 1].ch === ' ' && !cells[end - 1].glue && !cells[end - 1].field) end--
	return cells.slice(0, end)
}

export function wrap(cells, width) {
	const lines = []
	let current = []
	let word = []
	const flushWord = () => {
		if (current.length + word.length > width && current.length) {
			lines.push(trimEnd(current))
			current = []
		}
		while (word.length > width) {
			lines.push(word.slice(0, width))
			word = word.slice(width)
		}
		current.push(...word)
		word = []
	}
	for (const cell of cells) {
		if (cell.br) {
			flushWord()
			lines.push(trimEnd(current))
			current = []
		} else if (cell.ch === ' ' && !cell.glue && !cell.field) {
			flushWord()
			if (current.length && current.length < width) current.push(cell)
		} else word.push(cell)
	}
	flushWord()
	if (current.length) lines.push(trimEnd(current))
	return lines
}

function inkOf(node, style, ink, page) {
	return {
		fg: style.fg ?? ink.fg,
		bg: style.bg ?? ink.bg,
		keep: style.keep ?? ink.keep,
		glue: style.atom || ink.glue,
		target: page.focusable(node) ? node : ink.target,
		hit: page.hit(node) ? node : ink.hit,
		head: style.head ?? ink.head,
		under: style.underline ?? ink.under,
	}
}

function visible(node, style, page) {
	if (style.display === 'none' || page.suppressed(node)) return false
	if (style.hidden && !page.revealed(node)) return false
	if (style.focusOnly && !page.within(node)) return false
	if (style.picks && !page.picking()) return false
	return true
}

function control(node, ink, page, width) {
	const type = node.attrs.type ?? 'text'
	if (node.tag === 'select') {
		const options = node.children.filter((each) => each.tag === 'option')
		const chosen = options[page.selected(node)] ?? options[0]
		return cellsOf(`[ ${shown(chosen ? textOf(chosen).trim() : '', ink)} ▼ ]`, { ...ink, glue: true })
	}
	if (type === 'hidden') return []
	if (type === 'checkbox') return cellsOf(page.checked(node) ? '[█]' : '[ ]', { ...ink, glue: true })
	if (type === 'radio') return cellsOf(page.checked(node) ? '(•)' : '( )', { ...ink, glue: true })
	if (type === 'submit' || type === 'button')
		return cellsOf(`‹ ${node.attrs.value ?? 'Send'} ›`, { ...ink, glue: true })
	const size = Math.max(8, Math.min(width - 2, Number(node.attrs.size) || 40))
	return field(page.value(node), node.attrs.placeholder ?? '', size, ink, node, page)
}

function field(value, placeholder, size, ink, node, page) {
	const fieldInk = { fg: 'ink', bg: 'panel', keep: true, target: node, hit: node, field: true, glue: true }
	const caret = page.caret(node)
	const from = caret === null ? 0 : Math.max(0, caret - size + 1)
	const text = value ? [...value].slice(from, from + size).join('') : ''
	const cells = value ? cellsOf(text, fieldInk) : cellsOf(placeholder.slice(0, size), { ...fieldInk, fg: 'muted' })
	const padded = pad(cells, size, fieldInk)
	if (caret !== null && padded[caret - from]) padded[caret - from] = { ...padded[caret - from], caret: true }
	return padded
}

function textarea(node, width, page) {
	const fieldInk = { fg: 'ink', bg: 'panel', keep: true, target: node, hit: node, field: true }
	const value = page.value(node)
	const caret = page.caret(node)
	const cells = []
	let index = 0
	for (const char of value) {
		const at = caret === index
		if (char === '\n') cells.push({ ...fieldInk, ch: ' ', caret: at, glue: true }, { br: true })
		else cells.push(...cellsOf(char, fieldInk).map((cell, part) => ({ ...cell, caret: at && part === 0 })))
		index++
	}
	if (caret === index) cells.push({ ...fieldInk, ch: ' ', caret: true, glue: true })
	if (!value) cells.push(...cellsOf(node.attrs.placeholder ?? '', { ...fieldInk, fg: 'muted' }))
	const lines = wrap(cells, width)
	const rows = Math.max(Number(node.attrs.rows) || 2, lines.length)
	return Array.from({ length: rows }, (_, row) => pad(lines[row] ?? [], width, fieldInk))
}

function inlineCells(node, ink, page, width) {
	if (node.text !== undefined) {
		const text = shown(node.text.replace(/\s+/g, ' '), ink)
		return cellsOf(text, ink)
	}
	const style = styleOf(node)
	if (!visible(node, style, page)) return []
	const own = inkOf(node, style, ink, page)
	if (style.display === 'break') return [{ br: true }]
	if (style.display === 'control') return control(node, own, page, width)
	if (style.display === 'image')
		return cellsOf(shown(`[image ${node.attrs.alt ?? ''}]`, own), { ...own, fg: 'muted' })
	const cells = []
	if (style.logo) return cellsOf([...shown(textOf(node).trim(), own)].join(' '), { ...own, logo: true, glue: true })
	if (style.before) cells.push(...cellsOf(style.before, { ...own, glue: true }))
	cells.push(...inlineRun(node.children, own, page, width))
	if (style.after) cells.push(...cellsOf(style.after, { ...own, glue: style.after.trim() !== '' }))
	return cells
}

function tight(node) {
	return node.text !== undefined || Boolean(styleOf(node).tight)
}

function inlineRun(children, ink, page, width) {
	const cells = []
	children.forEach((child, at) => {
		const part = inlineCells(child, ink, page, width)
		cells.push(...part)
		const next = children[at + 1]
		if (part.length && next && !tight(child) && !tight(next)) cells.push({ ...ink, ch: ' ', glue: false })
	})
	return cells
}

function collapse(cells) {
	const kept = []
	for (const cell of cells) {
		const last = kept.at(-1)
		const blank = cell.ch === ' ' && !cell.glue && !cell.field
		if (blank && (!last || last.br || (last.ch === ' ' && !last.glue && !last.field))) continue
		kept.push(cell)
	}
	return kept
}

const inlines = new WeakMap()

function isInline(node) {
	if (node.text !== undefined) return true
	if (inlines.has(node)) return inlines.get(node)
	const display = styleOf(node).display
	const inline =
		display === 'none' ||
		(['inline', 'control', 'break', 'image'].includes(display) && node.children.every(isInline))
	inlines.set(node, inline)
	return inline
}

function flow(children, width, ink, page) {
	const lines = []
	let inline = []
	const flush = () => {
		const cells = collapse(inlineRun(inline, ink, page, width))
		if (cells.some((cell) => cell.br || cell.field || cell.ch !== ' ')) lines.push(...wrap(cells, width))
		inline = []
	}
	for (const child of children) {
		if (isInline(child)) inline.push(child)
		else {
			flush()
			lines.push(...block(child, width, ink, page))
		}
	}
	flush()
	return lines
}

function natural(node, ink, page) {
	const lines = block(node, 400, ink, page, true)
	return lines.reduce((most, each) => Math.max(most, trimEnd(each).length), 0)
}

function columns(parts, width, gap, ink, page) {
	const styles = parts.map((part) => styleOf(part))
	const sizes = styles.map((style, at) =>
		typeof style.w === 'number'
			? style.w + (style.pad ?? 0) * 2
			: style.w === 'fit'
				? Math.min(natural(parts[at], ink, page), style.max ?? width)
				: null
	)
	const taken = sizes.reduce((sum, size) => sum + (size ?? 0), 0) + gap * Math.max(0, parts.length - 1)
	const flexible = sizes.filter((size) => size === null).length
	const share = flexible ? Math.max(1, Math.floor((width - taken) / flexible)) : 0
	let spare = flexible ? Math.max(0, width - taken - share * flexible) : 0
	return sizes.map((size) => {
		if (size !== null) return size
		const extra = spare > 0 ? 1 : 0
		spare -= extra
		return share + extra
	})
}

function row(node, width, style, ink, page) {
	const parts = node.children.filter((child) => child.tag && visible(child, styleOf(child), page))
	const below = parts.filter((part) => styleOf(part).below)
	let across = parts.filter((part) => !styleOf(part).below)
	const gap = style.gap ?? 1
	let sizes = columns(across, width, gap, ink, page)
	const cramped = () => across.some((part, at) => styleOf(part).w === undefined && sizes[at] < 12)
	while (cramped() && across.some((part) => styleOf(part).optional)) {
		across = across.filter((part) => part !== across.findLast((each) => styleOf(each).optional))
		sizes = columns(across, width, gap, ink, page)
	}
	const cols = across.map((part, at) => {
		const partStyle = styleOf(part)
		const partInk = inkOf(part, partStyle, ink, page)
		const inner = Math.max(0, sizes[at] - (partStyle.pad ?? 0) * 2)
		const lines = block(part, inner, ink, page, true).map((each) => {
			const cells = partStyle.right
				? [...space(partInk, inner - each.length), ...each]
				: pad(each, inner, partInk)
			return [
				...space(partInk, partStyle.pad ?? 0),
				...cells.slice(0, inner),
				...space(partInk, partStyle.pad ?? 0),
			]
		})
		return { lines, size: sizes[at], ink: partInk }
	})
	const height = cols.reduce((most, col) => Math.max(most, col.lines.length), 0)
	const lines = []
	for (let at = 0; at < height; at++) {
		const cells = []
		cols.forEach((col, index) => {
			if (index) cells.push(...space(ink, gap))
			cells.push(...(col.lines[at] ?? space(ink, col.size)))
		})
		lines.push(pad(cells, width, ink))
	}
	for (const part of below) lines.push(...block(part, width, ink, page).map((each) => pad(each, width, ink)))
	return lines
}

function tableRows(node) {
	const rows = []
	const visit = (each) => {
		for (const child of each.children) {
			if (child.tag === 'tr') rows.push(child)
			else if (child.tag === 'thead' || child.tag === 'tbody' || child.tag === 'tfoot') visit(child)
		}
	}
	visit(node)
	return rows
}

function table(node, width, ink, page) {
	const rows = tableRows(node).filter((each) => visible(each, styleOf(each), page))
	const cellsIn = (each) => each.children.filter((child) => child.tag === 'td' || child.tag === 'th')
	const count = rows.reduce((most, each) => Math.max(most, cellsIn(each).length), 0)
	if (!count) return []
	const wanted = Array.from({ length: count }, () => 1)
	for (const each of rows) {
		const cells = cellsIn(each)
		if (cells.length !== count) continue
		cells.forEach((cell, at) => {
			wanted[at] = Math.max(wanted[at], natural(cell, ink, page))
		})
	}
	const room = width - (count - 1)
	const sizes = wanted.map((size) => Math.min(size, Math.max(6, Math.floor(room / 2))))
	let over = sizes.reduce((sum, size) => sum + size, 0) - room
	while (over > 0) {
		const at = sizes.indexOf(Math.max(...sizes))
		if (sizes[at] <= 4) break
		sizes[at]--
		over--
	}
	const lines = []
	for (const each of rows) {
		const rowInk = inkOf(each, styleOf(each), ink, page)
		const cells = cellsIn(each)
		if (cells.length !== count) {
			for (const cell of cells)
				lines.push(...block(cell, width, rowInk, page).map((one) => pad(one, width, rowInk)))
			continue
		}
		const cols = cells.map((cell, at) => block(cell, sizes[at], rowInk, page, true))
		const height = cols.reduce((most, col) => Math.max(most, col.length), 0)
		for (let at = 0; at < height; at++) {
			const cellsOut = []
			cols.forEach((col, index) => {
				if (index) cellsOut.push(...space(rowInk, 1))
				cellsOut.push(...pad(col[at] ?? [], sizes[index], rowInk))
			})
			lines.push(pad(cellsOut, width, rowInk))
		}
	}
	return lines
}

function facts(node, width, ink, page) {
	const terms = findAll(node, (each) => each.tag === 'dt' || each.tag === 'dd')
	const names = terms.filter((each) => each.tag === 'dt')
	const size = Math.min(
		Math.floor(width / 2),
		names.reduce((most, each) => Math.max(most, natural(each, ink, page)), 0)
	)
	const lines = []
	for (let at = 0; at < terms.length; at++) {
		const term = terms[at]
		const value = terms[at + 1]?.tag === 'dd' ? terms[at + 1] : null
		if (term.tag !== 'dt' || !value) {
			lines.push(...block(term, width, ink, page))
			continue
		}
		at++
		const name = block(term, size, ink, page, true)
		const text = block(value, Math.max(1, width - size - 1), ink, page, true)
		for (let line = 0; line < Math.max(name.length, text.length); line++)
			lines.push([...pad(name[line] ?? [], size, ink), ...space(ink, 1), ...(text[line] ?? [])])
	}
	return lines
}

const frames = {
	double: { tl: '╔', tr: '╗', bl: '╚', br: '╝', h: '═', v: '║', open: '[ ', close: ' ]' },
	single: { tl: '┌', tr: '┐', bl: '└', br: '┘', h: '─', v: '│', open: '┤ ', close: ' ├' },
}

export function frameBox(lines, width, title, kind, ink, foot = '') {
	const set = frames[kind] ?? frames.double
	const edge = { fg: ink.fg, bg: ink.bg, keep: true }
	const inner = Math.max(0, width - 2)
	const name = cut(title, Math.max(0, inner - 6), ink)
	const head = name.length ? [...cellsOf(set.h + set.open, edge), ...name, ...cellsOf(set.close, edge)] : []
	const top = [
		...cellsOf(set.tl, edge),
		...head,
		...cellsOf(set.h.repeat(Math.max(0, inner - head.length)), edge),
		...cellsOf(set.tr, edge),
	]
	const note = foot ? ` ${foot} ` : ''
	const bottom = cellsOf(
		set.bl + set.h.repeat(Math.max(0, inner - note.length - (note ? 1 : 0))) + note + (note ? set.h : '') + set.br,
		edge
	)
	return [
		top,
		...lines.map((each) => [...cellsOf(set.v, edge), ...pad(each, inner, ink), ...cellsOf(set.v, edge)]),
		bottom.length > width ? cellsOf(set.bl + set.h.repeat(inner) + set.br, edge) : bottom,
	]
}

function titleOf(node, ink, page) {
	const title = node.children.find(
		(child) => child.tag && (hasClass(child, 'e84-frame__title') || hasClass(child, 'e84-card__title'))
	)
	if (!title) return []
	return collapse(inlineRun(title.children, { ...ink, glue: true }, page, 400))
}

function details(node, width, ink, page) {
	const summary = node.children.find((child) => child.tag === 'summary')
	const open = page.open(node)
	const rest = node.children.filter((child) => child !== summary)
	const lines = []
	if (summary) {
		const own = inkOf(summary, styleOf(summary), ink, page)
		const cells = collapse([
			...cellsOf(open ? '▼ ' : '► ', { ...own, glue: true }),
			...inlineRun(summary.children, own, page, width),
		])
		lines.push(...wrap(cells, width).map((each) => pad(each, width, own)))
	}
	if (open) lines.push(...flow(rest, Math.max(1, width - 2), ink, page).map((each) => [...space(ink, 2), ...each]))
	return lines
}

function pre(node, width, ink, style) {
	const text = textOf(node).replace(/\t/g, '    ').replace(/\n$/, '')
	return text.split('\n').flatMap((each) => {
		const cells = cellsOf(each, { ...ink, glue: !style.wrap })
		if (!cells.length) return [[]]
		if (style.wrap) return wrap(cells, width)
		const lines = []
		for (let at = 0; at < cells.length; at += width) lines.push(cells.slice(at, at + width))
		return lines
	})
}

export function block(node, width, ink, page, bare = false) {
	if (node.text !== undefined) return wrap(collapse(inlineCells(node, ink, page, width)), width)
	const style = styleOf(node)
	if (!visible(node, style, page)) return []
	const own = inkOf(node, style, ink, page)
	const indent = bare ? 0 : (style.indent ?? 0)
	const inner = Math.max(1, width - indent)
	let lines
	if (style.logo) lines = [inlineCells(node, ink, page, inner)]
	else if (style.display === 'row') lines = row(node, inner, style, own, page)
	else if (style.display === 'table') lines = table(node, inner, own, page)
	else if (style.display === 'facts') lines = facts(node, inner, own, page)
	else if (style.display === 'details') lines = details(node, inner, own, page)
	else if (style.display === 'textarea') lines = textarea(node, inner, page)
	else if (style.display === 'pre') lines = pre(node, inner, own, style)
	else if (style.display === 'picture')
		lines = page
			.picture(node, inner)
			.map((cells) => cells.map((cell) => ({ ...cell, target: own.target, hit: own.hit })))
	else if (style.display === 'rule') lines = [cellsOf('─'.repeat(inner), { ...own, fg: 'faint' })]
	else if (style.display === 'frame') {
		const body = flow(node.children, Math.max(1, inner - 4), own, page).map((each) => [...space(own, 1), ...each])
		lines = frameBox(body, inner, titleOf(node, own, page), style.frame, own)
	} else if (style.display === 'block' || style.display === 'inline' || bare) {
		const cells = style.before ? cellsOf(style.before, { ...own, glue: true }) : []
		const after = style.after ? cellsOf(style.after, { ...own, glue: true }) : []
		const mixed = node.children.every(isInline)
		if (mixed) {
			const run = collapse([...cells, ...inlineRun(node.children, own, page, inner), ...after])
			lines = run.some((cell) => cell.br || cell.field || cell.ch !== ' ')
				? wrap(run, style.single ? 4000 : inner)
				: []
		} else {
			lines = flow(node.children, Math.max(1, inner - cells.length), own, page)
			if (cells.length) lines = lines.map((each, at) => [...(at ? space(own, cells.length) : cells), ...each])
		}
		if (style.single && lines.length) lines = [cut(lines[0], inner, own)]
		if (style.fillRule && lines.length === 1 && lines[0].length < inner - 1)
			lines[0] = [...lines[0], ...cellsOf(` ${'─'.repeat(inner - lines[0].length - 1)}`, { ...own, fg: 'faint' })]
		if (own.bg !== ink.bg || own.target !== ink.target) lines = lines.map((each) => pad(each, inner, own))
	} else lines = wrap(collapse(inlineCells(node, ink, page, inner)), inner)
	if (indent) lines = lines.map((each) => [...space(ink, indent), ...each])
	if (style.above && lines.length && !bare) lines = [...Array.from({ length: style.above }, () => []), ...lines]
	return lines
}

export function layout(node, width, page) {
	const ink = { fg: 'ink', bg: 'glass', keep: false, glue: false, target: null, hit: null }
	return block(node, width, ink, page).map((each) => each.slice(0, width))
}

export function layoutChildren(nodes, width, page) {
	const ink = { fg: 'ink', bg: 'glass', keep: false, glue: false, target: null, hit: null }
	return flow(nodes, width, ink, page).map((each) => each.slice(0, width))
}
