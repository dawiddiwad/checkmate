import { inflateSync } from 'node:zlib'

const signature = [137, 80, 78, 71, 13, 10, 26, 10]
const channelsOf = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }

function chunksOf(bytes) {
	const chunks = []
	let at = 8
	while (at + 8 <= bytes.length) {
		const size = bytes.readUInt32BE(at)
		chunks.push({ type: bytes.toString('latin1', at + 4, at + 8), data: bytes.subarray(at + 8, at + 8 + size) })
		at += size + 12
	}
	return chunks
}

function paeth(left, up, corner) {
	const guess = left + up - corner
	const toLeft = Math.abs(guess - left)
	const toUp = Math.abs(guess - up)
	const toCorner = Math.abs(guess - corner)
	return toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner
}

function unfilter(raw, stride, step, height) {
	const out = Buffer.alloc(stride * height)
	for (let y = 0; y < height; y++) {
		const filter = raw[y * (stride + 1)]
		const from = y * (stride + 1) + 1
		const to = y * stride
		for (let x = 0; x < stride; x++) {
			const left = x >= step ? out[to + x - step] : 0
			const up = y ? out[to + x - stride] : 0
			let add = 0
			if (filter === 1) add = left
			else if (filter === 2) add = up
			else if (filter === 3) add = (left + up) >> 1
			else if (filter === 4) add = paeth(left, up, x >= step && y ? out[to + x - stride - step] : 0)
			out[to + x] = (raw[from + x] + add) & 255
		}
	}
	return out
}

function sample(row, at, depth) {
	if (depth === 8) return row[at]
	if (depth === 16) return row[at * 2]
	const bit = at * depth
	return (row[bit >> 3] >> (8 - depth - (bit & 7))) & ((1 << depth) - 1)
}

export function decodePng(bytes) {
	if (bytes.length < 33 || signature.some((byte, at) => bytes[at] !== byte)) return null
	const chunks = chunksOf(bytes)
	const head = chunks.find((chunk) => chunk.type === 'IHDR')?.data
	if (!head) return null
	const width = head.readUInt32BE(0)
	const height = head.readUInt32BE(4)
	const depth = head[8]
	const kind = head[9]
	const channels = channelsOf[kind]
	if (!channels || head[12] !== 0 || !width || !height || width * height > 64_000_000) return null
	const palette = chunks.find((chunk) => chunk.type === 'PLTE')?.data
	const alphas = chunks.find((chunk) => chunk.type === 'tRNS')?.data
	let raw
	try {
		raw = inflateSync(Buffer.concat(chunks.filter((chunk) => chunk.type === 'IDAT').map((chunk) => chunk.data)))
	} catch {
		return null
	}
	const stride = Math.ceil((width * channels * depth) / 8)
	if (raw.length < (stride + 1) * height) return null
	const lines = unfilter(raw, stride, Math.max(1, (channels * depth) >> 3), height)
	const data = Buffer.alloc(width * height * 4)
	const full = (1 << Math.min(depth, 8)) - 1
	for (let y = 0; y < height; y++) {
		const row = lines.subarray(y * stride, (y + 1) * stride)
		for (let x = 0; x < width; x++) {
			const to = (y * width + x) * 4
			const read = (channel) => sample(row, x * channels + channel, depth)
			if (kind === 3) {
				const index = read(0)
				data[to] = palette?.[index * 3] ?? 0
				data[to + 1] = palette?.[index * 3 + 1] ?? 0
				data[to + 2] = palette?.[index * 3 + 2] ?? 0
				data[to + 3] = alphas?.[index] ?? 255
				continue
			}
			const grey = kind === 0 || kind === 4
			const scale = (value) => (depth < 8 ? Math.round((value * 255) / full) : value)
			data[to] = scale(read(0))
			data[to + 1] = grey ? data[to] : scale(read(1))
			data[to + 2] = grey ? data[to] : scale(read(2))
			data[to + 3] = kind === 4 ? read(1) : kind === 6 ? read(3) : 255
		}
	}
	return { width, height, data }
}

export function rawImage(width, height, rgb) {
	const data = Buffer.alloc(width * height * 4, 255)
	for (let at = 0; at < width * height; at++) rgb.copy(data, at * 4, at * 3, at * 3 + 3)
	return { width, height, data }
}

function average(image, left, top, right, bottom) {
	const fromX = Math.max(0, Math.min(image.width - 1, Math.floor(left)))
	const fromY = Math.max(0, Math.min(image.height - 1, Math.floor(top)))
	const toX = Math.max(fromX + 1, Math.min(image.width, Math.ceil(right)))
	const toY = Math.max(fromY + 1, Math.min(image.height, Math.ceil(bottom)))
	const stepX = Math.max(1, Math.floor((toX - fromX) / 4))
	const stepY = Math.max(1, Math.floor((toY - fromY) / 4))
	const sum = [0, 0, 0]
	let count = 0
	for (let y = fromY; y < toY; y += stepY)
		for (let x = fromX; x < toX; x += stepX) {
			const at = (y * image.width + x) * 4
			const alpha = image.data[at + 3] / 255
			for (let channel = 0; channel < 3; channel++) sum[channel] += image.data[at + channel] * alpha
			count++
		}
	return sum.map((value) => Math.round(value / count))
}

export function fitScale(image, columns, rows) {
	return Math.min(1, columns / image.width, (rows * 2) / image.height)
}

const quadrants = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█']

function distance(a, b) {
	return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2
}

function mean(colours) {
	return [0, 1, 2].map((channel) =>
		Math.round(colours.reduce((sum, each) => sum + each[channel], 0) / colours.length)
	)
}

function quadrantCell(colours) {
	let far = [0, 0]
	for (let a = 0; a < 4; a++)
		for (let b = a + 1; b < 4; b++)
			if (distance(colours[a], colours[b]) > distance(colours[far[0]], colours[far[1]])) far = [a, b]
	const lit = colours.map((each) => distance(each, colours[far[0]]) <= distance(each, colours[far[1]]))
	const mask = lit.reduce((bits, on, at) => bits | (on ? 1 << at : 0), 0)
	const ink = mean(colours.filter((_, at) => lit[at]))
	const paper = mask === 15 ? ink : mean(colours.filter((_, at) => !lit[at]))
	return { ch: quadrants[mask], rgb: [ink, paper], glue: true, keep: true }
}

export function pictureCells(image, columns, rows, { scale = fitScale(image, columns, rows), x = 0, y = 0 } = {}) {
	const across = Math.max(1, Math.min(columns, Math.round(image.width * scale)))
	const down = Math.max(1, Math.min(rows, Math.ceil((image.height * scale) / 2)))
	const wide = 1 / scale / 2
	const tall = 1 / scale
	const lines = []
	for (let row = 0; row < down; row++) {
		const cells = []
		for (let column = 0; column < across; column++) {
			const left = x + column * wide * 2
			const top = y + row * tall * 2
			const dot = (dx, dy) =>
				top + dy * tall < image.height
					? average(image, left + dx * wide, top + dy * tall, left + (dx + 1) * wide, top + (dy + 1) * tall)
					: [0, 0, 0]
			cells.push(quadrantCell([dot(0, 0), dot(1, 0), dot(0, 1), dot(1, 1)]))
		}
		lines.push(cells)
	}
	return lines
}
