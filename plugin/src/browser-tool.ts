import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { executableOnPath, pluginRoot, type Env } from './sessions.ts'

export function browserToolEnv(env: Env): Env {
	const browser = executableOnPath('playwright-cli', env)
	return browser
		? {
				PATH: `${join(pluginRoot, 'bin')}${delimiter}${env.PATH}`,
				CHECKMATE_PLAYWRIGHT_CLI: resolve(browser),
			}
		: {}
}

export function browserTool(args: string[], env: Env) {
	const executable = env.CHECKMATE_PLAYWRIGHT_CLI
	if (!executable) {
		process.stderr.write('Checkmate has no Playwright CLI executable.\n')
		return 1
	}
	const run = (words: string[]) =>
		spawnSync(executable, words, {
			encoding: 'utf8',
			maxBuffer: 16 * 1024 * 1024,
			stdio: ['inherit', 'pipe', 'pipe'],
		})
	const emit = (result: ReturnType<typeof run>) => {
		process.stdout.write(result.stdout ?? '')
		process.stderr.write(result.stderr || (result.error ? `${result.error.message}\n` : ''))
		return result.status ?? 1
	}
	const sessionArg = args.findIndex((word) => /^(-s|--session)(=|$)/.test(word))
	const separateSession = sessionArg >= 0 && !args[sessionArg].includes('=')
	const command = args.find((word, index) => !word.startsWith('-') && !(separateSession && index === sessionArg + 1))
	const session =
		(separateSession ? args[sessionArg + 1] : args[sessionArg]?.split('=')[1]) ?? env.PLAYWRIGHT_CLI_SESSION
	const folder = env.PLAYWRIGHT_MCP_OUTPUT_DIR
	const state = session && /^[\w-]+$/.test(session) && folder ? join(folder, `.browser-${session}.json`) : undefined
	const first = run(args)
	if (command === 'open' && !args.includes('--help') && !args.includes('-h')) {
		const opened = first.status === 0 || first.error ? first : run(args)
		if (opened.status === 0 && state && folder) {
			mkdirSync(folder, { recursive: true })
			writeFileSync(state, JSON.stringify(args), { mode: 0o600 })
		}
		return emit(opened)
	}
	if (command === 'close' && first.status === 0 && state) rmSync(state, { force: true })
	const closed = /browser '[^']+' is not open|browser session (?:is )?closed/i.test(
		`${first.stdout}\n${first.stderr}`
	)
	if (!closed || command === 'close' || !state) return emit(first)
	let open: string[]
	try {
		open = JSON.parse(readFileSync(state, 'utf8')) as string[]
	} catch {
		return emit(first)
	}
	const reopened = run(open)
	if (reopened.status !== 0) {
		emit(first)
		return emit(reopened)
	}
	if (command === 'snapshot') return emit(run(args))
	emit(first)
	process.stderr.write('Checkmate reopened the browser. Take a new snapshot before trying the action again.\n')
	return 1
}
