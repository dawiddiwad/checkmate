export function plural(count, one, many = `${one}s`) {
	return `${count} ${count === 1 ? one : many}`
}

const glyphText = { '●': '█', '○': '·', '▸': '►', '▾': '▼' }

const keyNames = { '↑': 'Up', '↓': 'Down', '←': 'Left', '→': 'Right' }

export function glyphHtml(text) {
	return text.replace(/[●○↑↓←→▸▾]/g, (symbol) => {
		const name = keyNames[symbol] ? `<span class="e84-sr">${keyNames[symbol]}</span>` : ''
		return `<span class="e84-glyph" aria-hidden="true">${glyphText[symbol] ?? symbol}</span>${name}`
	})
}

export function duration(ms) {
	const seconds = Math.round(ms / 1000)
	if (seconds < 60) return `${seconds} s`
	const minutes = Math.floor(seconds / 60)
	if (minutes < 60) return `${minutes} min ${seconds % 60} s`
	return `${Math.floor(minutes / 60)} h ${minutes % 60} min`
}
