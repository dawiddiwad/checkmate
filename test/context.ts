import { test as base } from '@playwright/test'

export type TestContext = {
	after(hook: () => unknown): void
	diagnostic(message: string): void
}

export const test = base.extend<{ t: TestContext }>({
	t: async ({}, use, testInfo) => {
		const hooks: Array<() => unknown> = []
		await use({
			after: (hook) => void hooks.push(hook),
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
		if (failures.length) throw failures[0]
	},
})
