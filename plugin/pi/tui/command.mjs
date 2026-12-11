import { parseKey } from '@earendil-works/pi-tui'
import { createAgent } from './agent.mjs'
import { colourDepth } from './crt.mjs'
import { createScreen } from './screen.mjs'

const pasteMarks = ['\x1b[200~', '\x1b[201~']

function typed(data) {
	const text = pasteMarks.reduce((rest, mark) => rest.replaceAll(mark, ''), data)
	const control = [...text].some((char) => char !== '\n' && (char.codePointAt(0) < 32 || char === '\x7f'))
	return control ? '' : text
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
					screen.close()
					done()
				},
				depth: colourDepth(process.env),
			})
			screen.open('/')
			screen.start()
			return {
				render: (width) => screen.render(width),
				handleInput(data) {
					const name = data.includes(pasteMarks[0]) ? '' : (parseKey(data) ?? '')
					screen.key(name, name.length > 1 && name !== 'space' ? '' : typed(data))
				},
				invalidate: () => screen.invalidate(),
				dispose: () => screen.close(),
			}
		},
		{ overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left' } }
	)
}
