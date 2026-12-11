import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { stripVTControlCharacters } from 'node:util'
import { test, type TestContext } from '../context.ts'
import { directory } from '../support.ts'
import { binary as cli, project, queryRows, stopProcess } from './packed-cli.ts'
import { seedDemo } from '../../scripts/ui-demo.ts'

type Screen = {
	render(width: number): string[]
	key(name: string, text?: string): void
	open(path: string): Promise<void>
	close(): void
}

const packed = (name: string) =>
	import(pathToFileURL(join(project, 'node_modules/@xoxoai/checkmate/plugin/pi/tui', name)).href)

async function startUi(t: TestContext, workspace: string) {
	const server = spawn(cli, ['ui', '--port', '0', '--json', '--workspace', workspace], {
		cwd: workspace,
		stdio: ['ignore', 'pipe', 'pipe'],
	})
	t.after(() => stopProcess(server))
	let output = ''
	return new Promise<string>((resolve, reject) => {
		server.stdout.on('data', (chunk: Buffer) => {
			output += chunk.toString()
			try {
				const url = JSON.parse(output.split('\n')[0]).url
				if (url) resolve(url)
			} catch {}
		})
		server.once('exit', (code) => reject(new Error(`UI exited ${code}: ${output}`)))
	})
}

async function terminal(t: TestContext, columns: number, rows: number) {
	const workspace = directory(t)
	seedDemo(workspace)
	const url = await startUi(t, workspace)
	const { createAgent } = await packed('agent.mjs')
	const { createScreen } = await packed('screen.mjs')
	let left = false
	const screen: Screen = createScreen({
		agent: createAgent(url),
		size: () => ({ rows }),
		requestRender: () => {},
		leave: () => {
			left = true
		},
	})
	t.after(() => screen.close())
	const lines = () => screen.render(columns)
	const text = () => lines().map(stripVTControlCharacters).join('\n')
	const shows = async (wanted: RegExp) => {
		const deadline = Date.now() + 10_000
		while (Date.now() < deadline) {
			if (wanted.test(text())) return
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
		assert.match(text(), wanted)
	}
	const type = (value: string) => {
		for (const char of value) screen.key(char === ' ' ? 'space' : char, char)
	}
	return { workspace, screen, lines, text, shows, type, left: () => left }
}

test('Answer a blocking question in the Pi terminal view — the answer is lost or the screen stays stale.', async ({
	t,
}) => {
	const { workspace, screen, text, shows, type, left } = await terminal(t, 150, 44)
	await screen.open('/')
	await shows(/PLANS — WHAT WAITS ON YOU FIRST/)
	assert.match(text(), /CHECKOUT\s+\[!\] NEEDS ANSWERS/)
	assert.match(text(), /1 HELP\s+2 PLANS\s+3 RUNS/)

	screen.key('enter')
	await shows(/CHECKOUT\\NEEDS YOU 3/)
	assert.match(text(), /QUESTIONS THAT BLOCK TESTING ── 1/)
	screen.key('enter')
	await shows(/EXAMINE G2/)
	assert.match(text(), /Which orders can a customer refund/)

	screen.key('2')
	type('Within 30 days')
	screen.key('enter')
	await shows(/CHECKOUT\\NEEDS YOU 2/)
	assert.doesNotMatch(text(), /EXAMINE G2/)
	const answers = queryRows(workspace, "select arguments from operations where command = 'gap answer'").map((row) =>
		JSON.parse(String(row.arguments))
	)
	assert.deepEqual(
		answers.filter((answer) => answer.gapId === 'G2').map(({ kind, value }) => ({ kind, value })),
		[{ kind: 'clarify', value: 'Within 30 days' }]
	)

	screen.key('f3')
	await shows(/═\[ RUNS \]═/)
	screen.key('/')
	type('refund')
	await shows(/PLAN\s+checkout/i)
	screen.key('enter')
	await shows(/CHECKOUT\\NEEDS YOU 2/)
	screen.key('q')
	assert.equal(left(), true)
})

test('Keep each line of the Pi terminal view inside the terminal — a wide or narrow page breaks the screen.', async ({
	t,
}) => {
	const { screen, lines, text, shows } = await terminal(t, 80, 24)
	const { parseHtml, textOf } = await packed('html.mjs')
	assert.equal(
		textOf(parseHtml('<p title="a &gt; b">1 &lt; 2 &amp; <b>3</b><br><textarea><i></textarea></p>')),
		'1 < 2 & 3<i>'
	)

	for (const path of ['/', '/plans/checkout?view=needs&item=g:G2', '/runs/run-7', '/new', '/settings/targets']) {
		await screen.open(path)
		await shows(/1 HELP/)
		for (const width of [60, 80, 132, 200]) {
			const rendered = screen.render(width)
			assert.equal(rendered.length, 24, `${path} at ${width}`)
			for (const line of rendered) {
				const plain = stripVTControlCharacters(line)
				assert.equal([...plain].length, width, `${path} at ${width}: ${plain}`)
			}
		}
	}

	await screen.open('/')
	await shows(/FX:ON/)
	const shaded = new Set(
		lines()
			.join('')
			.match(/38;2;\d+;\d+;\d+/g)
	)
	screen.key('x')
	await shows(/FX:OFF/)
	const flat = new Set(
		lines()
			.join('')
			.match(/38;2;\d+;\d+;\d+/g)
	)
	assert.ok(shaded.size > flat.size * 4, `${shaded.size} shades with effects, ${flat.size} without`)
	assert.match(text(), /THEME:CRT/)
})
