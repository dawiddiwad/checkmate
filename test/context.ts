import { chromium, test as base, type Browser } from '@playwright/test'
import { removeWorkspaces } from './workspaces.ts'
import { claudeSessionName } from '../plugin/src/sessions.ts'

// The steps of a session test need the ID of a Claude Code host session. A test plays that host, so each
// process that the tests start has one, also outside Claude Code.
process.env[claudeSessionName] = 'test-host'

export type TestContext = {
	after(hook: () => unknown): void
	removeWorkspace(path: string): void
	diagnostic(message: string): void
}

export const test = base.extend<{ t: TestContext }, { browser: Browser }>({
	browser: [
		async ({}, use) => {
			const endpoint = process.env.CHECKMATE_E2E_BROWSER
			if (!endpoint) throw Error('Start the packaged test browser in global setup.')
			const browser = await chromium.connect(endpoint)
			try {
				await use(browser)
			} finally {
				await browser.close()
			}
		},
		{ scope: 'worker' },
	],
	t: async ({}, use, testInfo) => {
		const hooks: Array<() => unknown> = []
		const workspaces: string[] = []
		await use({
			after: (hook) => void hooks.push(hook),
			removeWorkspace: (path) => void workspaces.push(path),
			diagnostic: (message) => void testInfo.annotations.push({ type: 'diagnostic', description: message }),
		})
		const failures: unknown[] = []
		for (const hook of hooks) {
			try {
				await hook()
			} catch (error) {
				failures.push(error)
			}
		}
		try {
			removeWorkspaces(workspaces)
		} catch (error) {
			failures.push(error)
		}
		if (failures.length) throw failures[0]
	},
})
