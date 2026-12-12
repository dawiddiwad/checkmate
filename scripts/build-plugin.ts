import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const shared = {
	absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
	bundle: true,
	legalComments: 'none',
	write: false,
} as const
const cli = await build({
	...shared,
	entryPoints: [fileURLToPath(new URL('../cli/src/main.ts', import.meta.url))],
	platform: 'node',
	format: 'esm',
	target: 'node24',
	banner: { js: '#!/usr/bin/env node' },
})
const client = await build({
	...shared,
	entryPoints: [fileURLToPath(new URL('../plugin/src/ui/client/main.js', import.meta.url))],
	platform: 'browser',
	format: 'iife',
})
const recordPatch = await build({
	...shared,
	entryPoints: [fileURLToPath(new URL('../plugin/src/ui/client/record-patch.js', import.meta.url))],
	platform: 'neutral',
	format: 'esm',
})
// The review UI serves one stylesheet: these files of plugin/src/ui/, joined in this order.
// tokens.css comes first. The order after it keeps the cascade: when two rules in different files
// can set the same property of one element with the same specificity, the file of the rule that
// must win comes later. Check the cascade before you move a file.
const stylesheets = [
	'tokens.css',
	'base.css',
	'layout.css',
	'components/glyph.css',
	'components/key.css',
	'components/brand.css',
	'components/status-mark.css',
	'components/button.css',
	'components/field.css',
	'components/radio-group.css',
	'components/panel.css',
	'components/facts.css',
	'components/fold.css',
	'components/data-table.css',
	'components/filters.css',
	'components/tabs.css',
	'components/chips.css',
	'components/code-block.css',
	'components/stepper.css',
	'components/empty-state.css',
	'components/notice.css',
	'components/banner.css',
	'components/metric.css',
	'components/board.css',
	'components/menu.css',
	'components/nav-rail.css',
	'components/list-row.css',
	'components/review.css',
	'components/record-list.css',
	'components/exploration.css',
	'components/console.css',
	'components/run.css',
	'components/settings.css',
	'components/request-record.css',
	'components/work.css',
	'components/qa-work.css',
	'components/start-form.css',
	'components/plan-tile.css',
	'components/evidence-viewer.css',
	'components/chat-workspace.css',
	'components/chat-turn.css',
	'components/composer.css',
	'components/tester-card.css',
	'components/instance-card.css',
	'components/drawer.css',
	'components/bulk-bar.css',
	'components/confirm-dialog.css',
	'components/keys-help.css',
	'components/find-palette.css',
	'components/status-bar.css',
	'components/reference-chip.css',
	'components/test-steps.css',
	'components/list-editor.css',
	'components/delete-dialog.css',
	'screens/catalogue.css',
	'pressed.css',
	'forced-colors.css',
	'print.css',
]
const ui = new URL('../plugin/src/ui/', import.meta.url)
const found = (await readdir(ui, { recursive: true })).filter((name) => name.endsWith('.css')).sort()
assert.deepEqual(
	found,
	[...stylesheets].sort(),
	'List each stylesheet of plugin/src/ui/ once in scripts/build-plugin.ts'
)
const parts = await Promise.all(
	stylesheets.map(async (name) => `/* ${name} */\n${await readFile(new URL(name, ui), 'utf8')}`)
)
const style = parts.join('\n')
const outputs: Array<[URL, string]> = [
	[new URL('../plugin/dist/checkmate.js', import.meta.url), cli.outputFiles[0].text],
	[new URL('../plugin/dist/client.js', import.meta.url), client.outputFiles[0].text],
	[new URL('../plugin/dist/record-patch.js', import.meta.url), recordPatch.outputFiles[0].text],
	[new URL('../plugin/dist/style.css', import.meta.url), style],
]
for (const [output, text] of outputs) {
	if (process.argv.includes('--check')) {
		assert.equal(await readFile(output, 'utf8').catch(() => ''), text, 'Run npm run build')
	} else {
		await mkdir(new URL('.', output), { recursive: true })
		await writeFile(output, text)
	}
}
