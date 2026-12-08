import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from '@playwright/test'

const source = process.env.CHECKMATE_CATALOGUE_SOURCE ?? ''
const snapshots = process.env.CHECKMATE_CATALOGUE_SNAPSHOTS ?? ''
const accept = process.env.CHECKMATE_CATALOGUE_ACCEPT === 'true'

for (const theme of ['crt', 'contrast']) {
	test(`The ${theme} catalogue has the pixels of the baseline`, async ({ context, page }, testInfo) => {
		const baseline = testInfo.config.updateSnapshots === 'all'
		const server: typeof import('../../plugin/src/ui/server.ts') = await import(
			pathToFileURL(join(source, 'plugin/src/ui/server.ts')).href
		)
		const workspace = mkdtempSync(join(tmpdir(), 'checkmate-catalogue-'))
		const ui = await server.startUi({ workspace, catalogue: true })
		try {
			await context.addCookies([{ name: 'checkmate_theme', value: theme, url: ui.url }])
			await context.route('**/settings/harness/models?*', (route) =>
				route.fulfill({ json: { models: [], primary: null, defaultModel: null } })
			)
			await context.addInitScript(() => {
				Object.defineProperty(window, 'EventSource', {
					value: class extends EventTarget {
						onopen?: () => void
						constructor() {
							super()
							queueMicrotask(() => this.onopen?.())
						}
						close() {}
					},
				})
			})
			const address = new URL('/catalogue', ui.url).href
			const response = await page.goto(address)
			assert.ok(response?.ok(), `Catalogue route at ${address} returned HTTP ${response?.status()}`)
			await page.locator('[data-live]:not([hidden])').first().waitFor()
			if (!baseline) assert.equal(await page.locator('html').getAttribute('data-theme'), theme)
			await page.evaluate(() => document.fonts.ready)
			assert.ok(
				await page.evaluate(() => [...document.fonts].some((face) => face.status === 'loaded')),
				'The UI font did not load'
			)
			const height = await page.evaluate(
				() => (document.querySelector('[data-scroll]') ?? document.documentElement).scrollHeight
			)
			await page.setViewportSize({ width: 1280, height: height + 400 })
			await page.mouse.move(0, 0)

			const entries = await page.locator('[data-catalogue-entry]').all()
			assert.ok(entries.length, 'Catalogue has no component entries')
			test.setTimeout(30_000 + entries.length * 6_000)
			const files = new Set<string>()
			const changed: string[] = []
			for (const entry of entries) {
				const name = await entry.getAttribute('data-catalogue-entry')
				assert.ok(name && /^[a-z0-9-]+$/.test(name), `Invalid component name: ${name}`)
				const file = `${theme}-${name}.png`
				assert.ok(!files.has(file), `Duplicate catalogue entry: ${theme}/${name}`)
				files.add(file)
				if (!baseline && !existsSync(join(snapshots, file))) {
					console.log(`${theme}/${name}: new`)
					continue
				}
				if (baseline) {
					await entry.screenshot({ path: join(snapshots, file), animations: 'disabled', caret: 'hide' })
					continue
				}
				try {
					await expect(entry).toHaveScreenshot(file)
				} catch (error) {
					assert.match(String(error), /pixels|size|Expected an image/, String(error))
					changed.push(name)
				}
			}
			if (baseline) return
			for (const file of readdirSync(snapshots)) {
				if (file.startsWith(`${theme}-`) && !files.has(file)) console.log(`${file.replace('-', '/')}: removed`)
			}
			if (changed.length) console.log(`${theme}: 1% or more of the pixels changed in ${changed.join(', ')}`)
			if (changed.length && !accept)
				throw Error(`Catalogue difference reached 1% in ${theme}: ${changed.join(', ')}. Review the report.`)
		} finally {
			await ui.close()
			rmSync(workspace, { recursive: true, force: true })
		}
	})
}
