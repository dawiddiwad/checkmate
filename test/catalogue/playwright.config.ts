import { join } from 'node:path'
import { defineConfig } from '@playwright/test'

const output = process.env.CHECKMATE_CATALOGUE_OUTPUT ?? 'test-results/catalogue'

export default defineConfig({
	testDir: '.',
	fullyParallel: true,
	forbidOnly: true,
	outputDir: join(output, 'results'),
	snapshotPathTemplate: join(process.env.CHECKMATE_CATALOGUE_SNAPSHOTS ?? '', '{arg}{ext}'),
	expect: { toHaveScreenshot: { maxDiffPixelRatio: 0.01, threshold: 0 } },
	use: {
		viewport: { width: 1280, height: 900 },
		deviceScaleFactor: 1,
		reducedMotion: 'reduce',
		launchOptions: { executablePath: process.env.CHECKMATE_BROWSER_EXECUTABLE },
	},
})
