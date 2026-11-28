import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import pngjs from 'pngjs'
import { report } from './check-catalogue.ts'

test('the 1% limit applies to each screenshot, including the boundary', (t) => {
	const output = mkdtempSync(join(tmpdir(), 'catalogue-limit-'))
	t.after(() => rmSync(output, { recursive: true, force: true }))
	t.mock.method(console, 'log', () => {})
	const previous = process.env.CHECKMATE_CATALOGUE_OUTPUT
	process.env.CHECKMATE_CATALOGUE_OUTPUT = output
	t.after(() => {
		if (previous === undefined) delete process.env.CHECKMATE_CATALOGUE_OUTPUT
		else process.env.CHECKMATE_CATALOGUE_OUTPUT = previous
	})

	function screenshot(changed: number) {
		const image = new pngjs.PNG({ width: 20, height: 10 })
		image.data.fill(255)
		for (let i = 0; i < changed; i++) image.data[i * 4] = 0
		return pngjs.PNG.sync.write(image)
	}

	const before = new Map([
		['light/button', screenshot(0)],
		['dark/button', screenshot(0)],
	])
	const after = new Map(before)
	after.set('light/button', screenshot(1))
	report(before, after)
	after.set('light/button', screenshot(2))
	assert.throws(() => report(before, after), /reached 1%/)
})
