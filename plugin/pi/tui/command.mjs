import { parseKey } from '@earendil-works/pi-tui'
import { createAgent } from './agent.mjs'
import { colourDepth } from './crt.mjs'
import { findFfmpeg } from './film.mjs'
import { createScreen } from './screen.mjs'

const pasteMarks = ['\x1b[200~', '\x1b[201~']

function typed(data) {
	const text = pasteMarks.reduce((rest, mark) => rest.replaceAll(mark, ''), data)
	const control = [...text].some((char) => char !== '\n' && (char.codePointAt(0) < 32 || char === '\x7f'))
	return control ? '' : text
}

const mouseOn = '\x1b[?1000h\x1b[?1006h'
const mouseOff = '\x1b[?1006l\x1b[?1000l'

function mouseOf(data) {
	if (!data.startsWith('\x1b[<') || !/^\d+;\d+;\d+[Mm]$/.test(data.slice(3))) return null
	const [code, column, row] = data.slice(3, -1).split(';').map(Number)
	const at = { x: column - 1, y: row - 1 }
	if (code & 64) return { type: 'wheel', delta: code & 1 ? 1 : -1, ...at }
	return { type: data.endsWith('M') && (code & 35) === 0 ? 'press' : 'other', ...at }
}

const agents = new Map()

function agentOf(url) {
	if (!agents.has(url)) agents.set(url, createAgent(url))
	return agents.get(url)
}

export function showTui(ctx, url) {
	return ctx.ui.custom(
		(tui, _theme, _keybindings, done) => {
			const screen = createScreen({
				agent: agentOf(url),
				size: () => ({ rows: tui.terminal.rows }),
				requestRender: () => tui.requestRender(),
				leave: () => {
					close()
					done()
				},
				depth: colourDepth(process.env),
				ffmpeg: findFfmpeg(process.env),
				copy: (text) => tui.terminal.write(`\x1b]52;c;${Buffer.from(text).toString('base64')}\x07`),
			})
			const guard = (run) => {
				try {
					run()
				} catch (error) {
					screen.say(`The Checkmate TUI failed here: ${error.message}`)
				}
			}
			const ownMouse = !tui.mouseEnabled
			const close = () => {
				if (ownMouse) tui.terminal.write(mouseOff)
				screen.close()
			}
			if (ownMouse) tui.terminal.write(mouseOn)
			screen.open('/')
			screen.start()
			return {
				render: (width) => screen.render(width),
				handleMouse(event) {
					const wheel = event.type === 'wheel'
					if (!wheel && !(event.type === 'press' && event.button === 'left')) return undefined
					guard(() =>
						screen.mouse({
							type: event.type,
							x: event.x,
							y: event.y,
							delta: Math.sign(event.wheelDelta ?? 0),
						})
					)
					return { handled: true }
				},
				handleInput(data) {
					const pointer = mouseOf(data)
					if (pointer) return guard(() => screen.mouse(pointer))
					const name = data.includes(pasteMarks[0]) ? '' : (parseKey(data) ?? '')
					guard(() => screen.key(name, name.length > 1 && name !== 'space' ? '' : typed(data)))
				},
				invalidate: () => screen.invalidate(),
				dispose: close,
			}
		},
		{ overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left' } }
	)
}
