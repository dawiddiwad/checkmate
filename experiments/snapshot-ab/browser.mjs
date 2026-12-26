import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import { browserToolEnv } from '../../plugin/src/browser-tool.ts'
import { testerEnvironment } from '../../plugin/src/recipes.ts'

const execute = promisify(execFile)
const bin = resolve(process.env.AB_CLI_BIN ?? 'node_modules/.bin')
const tool = 'playwright-cli'
const wrapper = browserToolEnv({ PATH: bin + delimiter + process.env.PATH })
assert.equal(wrapper.CHECKMATE_PLAYWRIGHT_CLI, join(bin, tool))

export function browser() {
	const session = 'ab' + randomBytes(6).toString('hex')
	const workFolder = join('.checkmate', 'tmp', session)
	const env = {
		...process.env,
		NO_UPDATE_NOTIFIER: '1',
		...wrapper,
		...testerEnvironment(process.cwd(), { session, workFolder }, [tool]),
	}
	assert.equal(env.PLAYWRIGHT_CLI_SESSION, session)
	assert.equal(env.PLAYWRIGHT_MCP_OUTPUT_DIR, workFolder)
	const state = join(workFolder, '.browser-' + session + '.json')
	const config = join(workFolder, 'config.json')
	mkdirSync(workFolder, { recursive: true })
	const executablePath = process.env.CHECKMATE_BROWSER_EXECUTABLE
	writeFileSync(
		config,
		JSON.stringify({ browser: { browserName: 'chromium', launchOptions: { executablePath, headless: true } } })
	)
	const calls = []
	const command = async (...args) => {
		const start = performance.now()
		const { stdout, stderr } = await execute(tool, ['-s=' + session, ...args], {
			env,
			timeout: 30000,
			maxBuffer: 16 * 1024 * 1024,
		})
		calls.push({ args, ms: performance.now() - start, stdout, stderr })
		assert.doesNotMatch(stdout, /^### Error/m)
		return stdout
	}
	return {
		session,
		workFolder,
		calls,
		command,
		async open(url) {
			await command('open', url, '--config=' + config, '--idle-timeout=30000')
			assert.ok(existsSync(state))
		},
		async disconnect() {
			await execute(wrapper.CHECKMATE_PLAYWRIGHT_CLI, ['-s=' + session, 'close'], { env, timeout: 30000 })
		},
		async close() {
			await command('close')
			assert.ok(!existsSync(state))
			rmSync(workFolder, { recursive: true, force: true })
		},
	}
}
