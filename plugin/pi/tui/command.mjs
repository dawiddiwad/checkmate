import { parseKey } from '@earendil-works/pi-tui'
import { createAgent } from './agent.mjs'
import { colourDepth } from './crt.mjs'
import { createScreen } from './screen.mjs'

const paste = /\x1b\[20[01]~/g

function typed(data) {
	const text = data.replace(paste, '')
	return text && ![...text].some((char) => char !== '\n' && char.codePointAt(0) < 32) && !text.includes('\x7f') ? text : ''
}

export function showTui(ctx, url) {
	return ctx.ui.custom(
		(tui, _theme, _keybindings, done) => {
			const screen = createScreen({
				agent: createAgent(url),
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
					const pasted = paste.test(data)
					paste.lastIndex = 0
					const name = pasted ? '' : (parseKey(data) ?? '')
					screen.key(name, name.length > 1 && name !== 'space' ? '' : typed(data))
				},
				invalidate: () => screen.invalidate(),
				dispose: () => screen.close(),
			}
		},
		{ overlay: true, overlayOptions: { width: '100%', maxHeight: '100%', anchor: 'top-left' } }
	)
}
