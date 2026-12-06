import { defineConfig } from '@playwright/test'

export default defineConfig({
	testDir: '.',
	testMatch: 'test/e2e/*.test.ts',
	globalSetup: './test/e2e/packed-cli.ts',
	fullyParallel: true,
	workers: process.env.CHECKMATE_TEST_WORKERS ?? '100%',
	forbidOnly: true,
	timeout: 120_000,
	reporter: 'list',
	use: {
		launchOptions: { executablePath: process.env.CHECKMATE_BROWSER_EXECUTABLE },
	},
})
