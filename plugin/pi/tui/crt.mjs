const themes = {
	crt: {
		glass: [10, 6, 0],
		panel: [26, 18, 0],
		hover: [36, 24, 0],
		ink: [255, 176, 0],
		muted: [179, 122, 0],
		you: [0, 229, 255],
		fail: [255, 90, 60],
		faint: [58, 42, 0],
		magenta: [255, 60, 120],
		shadow: [0, 0, 0],
	},
	contrast: {
		glass: [0, 0, 0],
		panel: [20, 14, 0],
		hover: [28, 19, 0],
		ink: [255, 194, 71],
		muted: [217, 150, 0],
		you: [61, 240, 255],
		fail: [255, 122, 92],
		faint: [138, 98, 0],
		magenta: [255, 60, 120],
		shadow: [0, 0, 0],
	},
}
const fills = { fill: 'ink', 'fill-you': 'you', 'fill-fail': 'fail', 'fill-muted': 'muted' }
const scanline = 0.8
const bloom = 0.05
const vignetteDepth = 0.45
const shades = 24

function mix(from, to, amount) {
	return [0, 1, 2].map((at) => from[at] + (to[at] - from[at]) * amount)
}

function colours(cell, palette, focused) {
	const filled = fills[cell.bg]
	let fg = palette[cell.fg === 'on' ? 'glass' : (cell.fg ?? 'ink')] ?? palette.ink
	let bg = palette[filled ?? cell.bg ?? 'glass'] ?? palette.glass
	if (focused && !cell.field && !filled) {
		fg = palette.glass
		bg = palette.ink
	}
	if (cell.caret) [fg, bg] = [palette.glass, palette.ink]
	return [fg, bg]
}

function vignette(x, y, width, height) {
	const dx = (x - (width - 1) / 2) / (width / 2)
	const dy = (y - (height - 1) / 2) / (height / 2)
	const distance = Math.min(1, Math.sqrt((dx * dx + dy * dy) / 2))
	return 1 - vignetteDepth * distance ** 3
}

function sgr(fg, bg, depth) {
	if (depth === 'truecolor') return `\x1b[0;38;2;${fg.join(';')};48;2;${bg.join(';')}m`
	const cube = (rgb) => 16 + 36 * Math.round(rgb[0] / 51) + 6 * Math.round(rgb[1] / 51) + Math.round(rgb[2] / 51)
	return `\x1b[0;38;5;${cube(fg)};48;5;${cube(bg)}m`
}

export function colourDepth(env) {
	return /truecolor|24bit/i.test(env.COLORTERM ?? '') || /direct|kitty|ghostty|wezterm/i.test(env.TERM ?? '')
		? 'truecolor'
		: '256'
}

export function splitLogo(grid) {
	for (const cells of grid) {
		const first = cells.findIndex((cell) => cell.logo && cell.ch !== ' ')
		if (first > 0 && cells[first - 1].ch === ' ')
			cells[first - 1] = { ...cells[first - 1], ch: cells[first].ch, fg: 'you', ghost: true }
		for (let at = 0; at < cells.length - 1; at++) {
			const after = cells[at + 1]
			if (cells[at].logo && cells[at].ch !== ' ' && !cells[at].ghost && after.ch === ' ')
				cells[at + 1] = { ...after, ch: cells[at].ch, fg: 'magenta', ghost: true }
		}
	}
}

export function paint(grid, options) {
	const palette = themes[options.theme] ?? themes.crt
	const height = grid.length
	const lines = []
	for (let y = 0; y < height; y++) {
		const cells = grid[y]
		const width = cells.length
		let out = ''
		let last = ''
		for (let x = 0; x < width; x++) {
			const cell = cells[x]
			if (cell.ch === '') continue
			const marked = Boolean(cell.target) && options.marked.has(cell.target)
			let [fg, bg] = cell.rgb ?? colours(cell, palette, marked)
			if (options.effects) {
				const lit = cell.ch !== ' ' || cells[x - 1]?.ch > ' ' || cells[x + 1]?.ch > ' '
				if (lit && !fills[cell.bg] && !marked && !cell.rgb)
					bg = mix(bg, fg, cell.ch !== ' ' ? bloom : bloom / 2)
				const shade =
					Math.round(
						vignette(x, y, width, height) * options.dim * (y % 2 && !cell.rgb ? scanline : 1) * shades
					) / shades
				fg = mix(palette.shadow, fg, cell.ghost ? shade * 0.4 : shade)
				bg = mix(palette.shadow, bg, shade)
			}
			const code = sgr(fg.map(Math.round), bg.map(Math.round), options.depth)
			if (code !== last) out += code
			last = code
			out += cell.ch
		}
		lines.push(out + '\x1b[0m')
	}
	return lines
}
