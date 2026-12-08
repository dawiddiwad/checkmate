import type { Html } from '../html.ts'
import { html } from '../html.ts'
import type { EvidenceFile } from '../evidence.ts'
import { textFile } from '../evidence.ts'
import {
	evidenceFiles,
	evidenceLinkRow,
	evidenceList,
	evidenceOverlay,
	evidencePane,
	evidencePreview,
} from './evidence-viewer.ts'

const pixel =
	'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

function file(name: string, mediaType: string, content: string | number[], href: string | null = null) {
	const bytes = typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content)
	return { name, mediaType, size: bytes.length, href, bytes: () => bytes }
}

const pixelBytes = [...Buffer.from(pixel.slice(pixel.indexOf(',') + 1), 'base64')]
const longLog = Array.from({ length: 240 }, (_, line) => `GET /api/items/${line} 200`).join('\n')

const files: EvidenceFile[] = [
	file('T1-account.png', 'image/png', pixelBytes, pixel),
	textFile('console.log', 'GET /account 200\nGET /api 500'),
	file('quote.yaml', 'application/octet-stream', 'total: 220\ncurrency: PLN\ncredit: 20\n'),
	file('server.log', 'text/plain', longLog),
	file('checkout.webm', 'application/octet-stream', [0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]),
	file('trace.zip', 'application/zip', [0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00]),
	file('empty.txt', 'text/plain', ''),
]

export const examples: Array<[string, Html | string]> = [
	['evidenceFiles in a drawer', evidenceFiles({ files, base: '#', current: null })],
	['evidenceFiles in the viewer, second chosen', evidenceFiles({ files, base: '#', current: 1, inViewer: true })],
	['evidenceFiles empty', evidenceFiles({ files: [], base: '#', current: null })],
	...files.map((each): [string, Html | string] => [`evidencePreview ${each.name}`, evidencePreview({ file: each })]),
	['evidenceList', evidenceList({ files, supports: 'T2.A4 totalPLN equals 240.' })],
	['evidenceList empty', evidenceList({ files: [], none: 'The replicant gave no evidence.' })],
	['evidencePane, third file shown', evidencePane({ files, base: '#', shown: 2, supports: 'D1 The quote stacks' })],
	[
		'evidenceLinkRow',
		html`<ul class="e84-files">
			${evidenceLinkRow({ opener: { name: 'q1 · report.md', kind: 'text', page: '#', src: '#' }, label: 'q1: report.md' })}
		</ul>`,
	],
	['evidenceOverlay (hidden until a file is opened)', evidenceOverlay],
]
