import { constants, accessSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathWithoutRecipeTools, root } from '../support.ts'

export const project = process.env.CHECKMATE_E2E_PROJECT ?? ''
export const binary = join(project, 'node_modules/.bin/checkmate')

function requirePrerequisites() {
	const browser = process.env.CHECKMATE_BROWSER_EXECUTABLE
	if (browser) {
		try {
			accessSync(browser, constants.X_OK)
		} catch {
			throw Error(`Cannot execute Chromium at ${browser}. Correct or unset CHECKMATE_BROWSER_EXECUTABLE.`)
		}
	}
	const pi = spawnSync('pi', ['--version'], { encoding: 'utf8' })
	if (pi.error || pi.status !== 0) throw Error('Install the Pi CLI and ensure pi --version works on PATH.')
}

export default function installPackedCli() {
	requirePrerequisites()
	execFileSync(process.execPath, ['../scripts/build-cli.ts'], { cwd: join(root, 'cli'), stdio: 'inherit' })
	const installed = mkdtempSync(join(tmpdir(), 'checkmate-e2e-package-'))
	const tools = pathWithoutRecipeTools()
	const remove = () => {
		rmSync(installed, { recursive: true, force: true })
		rmSync(tools, { recursive: true, force: true })
	}
	try {
		const packed = JSON.parse(
			execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', installed], {
				cwd: join(root, 'cli'),
				encoding: 'utf8',
			})
		)[0].filename as string
		writeFileSync(join(installed, 'package.json'), '{"private":true}\n')
		execFileSync('npm', ['install', '--no-audit', '--no-fund', join(installed, packed)], {
			cwd: installed,
			stdio: 'ignore',
		})
	} catch (error) {
		remove()
		throw error
	}
	process.env.CHECKMATE_E2E_PROJECT = installed
	process.env.NODE_COMPILE_CACHE = join(installed, 'compile-cache')
	process.env.PATH = tools
	return remove
}
