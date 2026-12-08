export type EvidenceFile = {
	name: string
	mediaType: string
	size: number
	href: string | null
	bytes: () => Uint8Array
}

export type Opener = { name: string; kind: Look['kind']; page: string; src: string }

export type Excerpt = { text: string; lines: number; total: number }

export type Look =
	| { kind: 'empty'; label: string }
	| { kind: 'image'; label: string; type: string }
	| { kind: 'video'; label: string; type: string }
	| { kind: 'html'; label: string; text: string }
	| { kind: 'text'; label: string; text: string }
	| { kind: 'binary'; label: string }

export const imageTypes = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']
export const htmlType = 'text/html'
export const inlineCap = { lines: 200, chars: 64 * 1024 }
const sniffBytes = 8192
const videoTypes: Record<string, string> = {
	mp4: 'video/mp4',
	m4v: 'video/mp4',
	webm: 'video/webm',
	mov: 'video/quicktime',
	ogv: 'video/ogg',
}

export function size(bytes: number) {
	if (bytes < 1024) return `${bytes} B`
	if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
	return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function textFile(name: string, text: string): EvidenceFile {
	return { name, mediaType: 'text/plain', size: 0, href: null, bytes: () => new TextEncoder().encode(text) }
}

function extensionOf(name: string) {
	const dot = name.lastIndexOf('.')
	return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

function startsWith(bytes: Uint8Array, prefix: number[], at = 0) {
	return prefix.every((byte, index) => bytes[at + index] === byte)
}

function imageType(bytes: Uint8Array, mediaType: string) {
	if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47])) return 'image/png'
	if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
	if (startsWith(bytes, [0x47, 0x49, 0x46, 0x38])) return 'image/gif'
	if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
		return 'image/webp'
	return imageTypes.includes(mediaType) ? mediaType : null
}

function videoType(bytes: Uint8Array, name: string, mediaType: string) {
	if (startsWith(bytes, [0x1a, 0x45, 0xdf, 0xa3])) return 'video/webm'
	if (startsWith(bytes, [0x66, 0x74, 0x79, 0x70], 4))
		return startsWith(bytes, [0x71, 0x74], 8) ? 'video/quicktime' : 'video/mp4'
	if (mediaType.startsWith('video/')) return mediaType
	return videoTypes[extensionOf(name)] ?? null
}

function controlBytes(bytes: Uint8Array) {
	let count = 0
	for (const byte of bytes) if (byte < 7 || (byte > 13 && byte < 32 && byte !== 27)) count++
	return count
}

export function textOf(bytes: Uint8Array) {
	if (startsWith(bytes, [0xff, 0xfe])) return new TextDecoder('utf-16le').decode(bytes)
	if (startsWith(bytes, [0xfe, 0xff])) return new TextDecoder('utf-16be').decode(bytes)
	const head = bytes.subarray(0, sniffBytes)
	if (head.includes(0) || controlBytes(head) * 100 > head.length) return null
	try {
		return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
	} catch {
		return null
	}
}

function binaryLabel(name: string) {
	const extension = extensionOf(name)
	return extension ? `${extension.toUpperCase()} file` : 'Binary file'
}

export function lookOf(name: string, mediaType: string, bytes: Uint8Array): Look {
	if (!bytes.length) return { kind: 'empty', label: 'Empty file' }
	const image = imageType(bytes, mediaType)
	if (image) return { kind: 'image', label: 'Image', type: image }
	const text = textOf(bytes)
	const video = text === null ? videoType(bytes, name, mediaType) : null
	if (video) return { kind: 'video', label: 'Video', type: video }
	if (text === null) return { kind: 'binary', label: binaryLabel(name) }
	if (mediaType === htmlType || ['html', 'htm'].includes(extensionOf(name)))
		return { kind: 'html', label: 'HTML', text }
	return { kind: 'text', label: 'Text', text }
}

export function excerpt(text: string, cap: { lines: number; chars: number }): Excerpt {
	const all = text.split('\n')
	const total = all.length - (text.endsWith('\n') ? 1 : 0)
	const cut = all.slice(0, cap.lines).join('\n').slice(0, cap.chars)
	if (cut.length >= text.length - (text.endsWith('\n') ? 1 : 0)) return { text, lines: total, total }
	return { text: cut, lines: cut.split('\n').length, total }
}
