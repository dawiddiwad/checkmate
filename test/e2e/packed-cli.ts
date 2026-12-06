import assert from 'node:assert/strict'
import { constants, accessSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { execFileSync, spawnSync, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from '@playwright/test'
import { pathWithoutRecipeTools, root } from '../support.ts'
import { closeStore, openReadOnlyStore } from '../../plugin/src/store.ts'
import { run } from '../../plugin/src/cli.ts'

export const project = process.env.CHECKMATE_E2E_PROJECT ?? ''
export const binary = join(project, 'node_modules/.bin/checkmate')

export function fixtureResult(workspace: string, env: NodeJS.ProcessEnv, args: string[], input = '') {
	const result = run([...args, '--json'], { cwd: workspace, env, stdin: () => input })
	return { ...result, body: JSON.parse(result.output) }
}

export function fixtureCommand(workspace: string, env: NodeJS.ProcessEnv, args: string[], input = '') {
	const result = fixtureResult(workspace, env, args, input)
	assert.equal(result.code, 0, result.output)
	return result.body
}

export function queryRows(workspace: string, sql: string) {
	const store = openReadOnlyStore(workspace)
	try {
		return store.db
			.prepare(sql)
			.all()
			.map((row) => ({ ...row }))
	} finally {
		closeStore(store)
	}
}

export async function stopProcess(child: ChildProcess) {
	if (child.exitCode !== null || child.signalCode !== null) return
	const exited = once(child, 'exit')
	child.kill('SIGTERM')
	await Promise.race([exited, delay(5000, undefined, { ref: false })])
}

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

export default async function installPackedCli() {
	requirePrerequisites()
	const build = ['../scripts/build-cli.ts']
	if (process.env.CHECKMATE_E2E_USE_BUILT_PLUGIN === '1') build.push('--use-built-plugin')
	execFileSync(process.execPath, build, { cwd: join(root, 'cli'), stdio: 'inherit' })
	const installed = mkdtempSync(join(tmpdir(), 'checkmate-e2e-package-'))
	const tools = pathWithoutRecipeTools()
	const remove = () => {
		rmSync(installed, { recursive: true, force: true })
		rmSync(tools.folder, { recursive: true, force: true })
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
		const browser = await chromium.launchServer({
			host: '127.0.0.1',
			executablePath: process.env.CHECKMATE_BROWSER_EXECUTABLE,
		})
		process.env.CHECKMATE_E2E_BROWSER = browser.wsEndpoint()
		process.env.CHECKMATE_E2E_PROJECT = installed
		process.env.NODE_COMPILE_CACHE = join(installed, 'compile-cache')
		process.env.PATH = tools.path
		return async () => {
			try {
				await browser.close()
			} finally {
				remove()
			}
		}
	} catch (error) {
		remove()
		throw error
	}
}
