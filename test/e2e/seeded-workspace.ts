import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { databasePath } from '../../plugin/src/store.ts'
import { test as base, type TestContext } from '../context.ts'
import { fixture } from '../fixture.ts'

type Seed = (
	workspace: string,
	key: string[],
	prepare: (seed: string, url: string) => Promise<void>
) => Promise<{ baseUrl: string }>

export type SeededContext = TestContext & { seed: Seed }

export const test = base.extend<{ t: SeededContext }, { seed: Seed }>({
	seed: [
		async ({}, use) => {
			const folder = mkdtempSync(join(tmpdir(), 'checkmate-test-seeds-'))
			const app = await fixture()
			const databases = new Map<string, string>()
			try {
				await use(async (workspace, key, prepare) => {
					const name = JSON.stringify(key)
					let path = databases.get(name)
					if (!path) {
						const seed = mkdtempSync(join(folder, 'workspace-'))
						await prepare(seed, app.baseUrl)
						path = databasePath(seed)
						databases.set(name, path)
					}
					const destination = databasePath(workspace)
					mkdirSync(dirname(destination), { recursive: true })
					copyFileSync(path, destination)
					return { baseUrl: app.baseUrl }
				})
			} finally {
				await app.close()
				rmSync(folder, { recursive: true, force: true })
			}
		},
		{ scope: 'worker' },
	],
	t: async ({ t, seed }, use) => {
		const context: SeededContext = { ...t, seed }
		await use(context)
	},
})
