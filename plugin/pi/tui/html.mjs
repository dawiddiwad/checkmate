const voidTags = new Set([
	'area',
	'base',
	'br',
	'col',
	'embed',
	'hr',
	'img',
	'input',
	'link',
	'meta',
	'source',
	'track',
	'wbr',
])
const rawTextTags = new Set(['script', 'style', 'textarea', 'title'])
const namedEntities = {
	amp: '&',
	lt: '<',
	gt: '>',
	quot: '"',
	apos: "'",
	nbsp: ' ',
	middot: '·',
	hellip: '…',
	ndash: '–',
	mdash: '—',
	lsquo: '‘',
	rsquo: '’',
	ldquo: '“',
	rdquo: '”',
	larr: '←',
	rarr: '→',
	copy: '©',
	times: '×',
}

export function decodeEntities(text) {
	return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, name) => {
		if (name[0] !== '#') return namedEntities[name] ?? whole
		const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : Number(name.slice(1))
		return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole
	})
}

function readAttributes(source) {
	const attrs = {}
	const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
	for (const match of source.matchAll(pattern))
		attrs[match[1].toLowerCase()] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? '')
	return attrs
}

function tagEnd(html, from) {
	let quote = ''
	for (let at = from; at < html.length; at++) {
		const char = html[at]
		if (quote) {
			if (char === quote) quote = ''
		} else if (char === '"' || char === "'") quote = char
		else if (char === '>') return at
	}
	return -1
}

export function parseHtml(html) {
	const root = { tag: '#root', attrs: {}, children: [], parent: null }
	const lower = html.toLowerCase()
	let open = root
	let at = 0
	const addText = (text) => {
		if (text) open.children.push({ text, parent: open })
	}
	while (at < html.length) {
		const start = html.indexOf('<', at)
		if (start < 0) {
			addText(decodeEntities(html.slice(at)))
			break
		}
		addText(decodeEntities(html.slice(at, start)))
		if (html.startsWith('<!--', start)) {
			const end = html.indexOf('-->', start + 4)
			at = end < 0 ? html.length : end + 3
			continue
		}
		const end = tagEnd(html, start + 1)
		if (end < 0) {
			addText(html.slice(start))
			break
		}
		const inner = html.slice(start + 1, end)
		at = end + 1
		if (inner[0] === '!' || inner[0] === '?') continue
		if (inner[0] === '/') {
			const name = inner.slice(1).trim().toLowerCase()
			let match = open
			while (match !== root && match.tag !== name) match = match.parent
			if (match !== root) open = match.parent
			continue
		}
		const name = /^[^\s/]+/.exec(inner)?.[0].toLowerCase()
		if (!name) {
			addText('<')
			at = start + 1
			continue
		}
		const node = { tag: name, attrs: readAttributes(inner.slice(name.length)), children: [], parent: open }
		open.children.push(node)
		if (voidTags.has(name) || inner.endsWith('/')) continue
		if (rawTextTags.has(name)) {
			const close = lower.indexOf(`</${name}`, at)
			const stop = close < 0 ? html.length : close
			const text = html.slice(at, stop)
			if (text)
				node.children.push({
					text: name === 'script' || name === 'style' ? text : decodeEntities(text),
					parent: node,
				})
			const closeEnd = close < 0 ? -1 : html.indexOf('>', close)
			at = closeEnd < 0 ? html.length : closeEnd + 1
			continue
		}
		open = node
	}
	return root
}

export function hasClass(node, name) {
	return Boolean(node.attrs?.class) && node.attrs.class.split(/\s+/).includes(name)
}

export function walk(node, visit) {
	if (visit(node) === false) return
	for (const child of node.children ?? []) if (child.tag !== 'template') walk(child, visit)
}

export function findAll(node, test) {
	const found = []
	walk(node, (each) => {
		if (each.tag && each !== node && test(each)) found.push(each)
	})
	return found
}

export function find(node, test) {
	return findAll(node, test)[0] ?? null
}

export function closest(node, test) {
	for (let each = node; each; each = each.parent) if (each.tag && test(each)) return each
	return null
}

export function textOf(node) {
	if (node.text !== undefined) return node.text
	return (node.children ?? []).map(textOf).join('')
}
