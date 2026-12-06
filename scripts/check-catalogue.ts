import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const accept = process.argv.includes('--report-only') || process.env.CHECKMATE_CATALOGUE_ACCEPT === 'true'
const output = process.env.CHECKMATE_CATALOGUE_OUTPUT ?? mkdtempSync(join(tmpdir(), 'checkmate-catalogue-diff-'))

function git(...args: string[]) {
	return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function baselineRevision() {
	const pushedFrom = process.env.CHECKMATE_CATALOGUE_BASELINE
	if (pushedFrom && !/^0+$/.test(pushedFrom)) return git('rev-parse', '--verify', pushedFrom + '^{commit}')
	if (process.env.GITHUB_EVENT_NAME === 'pull_request' && process.env.GITHUB_EVENT_PATH) {
		const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')) as {
			pull_request: { base: { sha: string } }
		}
		return git('rev-parse', '--verify', event.pull_request.base.sha + '^{commit}')
	}
	const upstream = git('rev-parse', 'origin/main')
	return git('rev-parse', 'HEAD') === upstream ? git('rev-parse', 'HEAD^1') : git('merge-base', 'HEAD', upstream)
}

function screenshots(source: string, snapshots: string, ...args: string[]) {
	const result = spawnSync(
		process.execPath,
		['node_modules/@playwright/test/cli.js', 'test', '--config', 'test/catalogue/playwright.config.ts', ...args],
		{
			cwd: root,
			stdio: 'inherit',
			env: {
				...process.env,
				CHECKMATE_CATALOGUE_SOURCE: source,
				CHECKMATE_CATALOGUE_SNAPSHOTS: snapshots,
				CHECKMATE_CATALOGUE_OUTPUT: output,
				CHECKMATE_CATALOGUE_ACCEPT: String(accept),
				PLAYWRIGHT_HTML_OUTPUT_DIR: join(output, 'report'),
				PLAYWRIGHT_HTML_OPEN: 'never',
			},
		}
	)
	return result.status === 0
}

function main() {
	const revision = baselineRevision()
	console.log(`Catalogue baseline ${revision} vs working tree at ${git('rev-parse', 'HEAD')}`)
	const scratch = mkdtempSync(join(tmpdir(), 'checkmate-catalogue-'))
	const source = join(scratch, 'baseline')
	const snapshots = join(scratch, 'snapshots')
	try {
		git('worktree', 'add', '--detach', source, revision)
		try {
			if (readFileSync(join(root, 'package-lock.json')).equals(readFileSync(join(source, 'package-lock.json')))) {
				symlinkSync(join(root, 'node_modules'), join(source, 'node_modules'), 'dir')
			} else {
				execFileSync('npm', ['ci'], { cwd: source, stdio: 'inherit' })
			}
			execFileSync('npm', ['run', 'build'], { cwd: source, stdio: 'inherit' })
			if (!screenshots(source, snapshots, '--update-snapshots=all', '--reporter=dot'))
				throw Error('Could not render the baseline catalogue.')
			const same = screenshots(root, snapshots, '--reporter=list,html')
			console.log(`Catalogue report: npx playwright show-report ${join(output, 'report')}`)
			if (!same) throw Error('The catalogue comparison did not pass.')
		} finally {
			git('worktree', 'remove', '--force', source)
		}
	} finally {
		rmSync(scratch, { recursive: true, force: true })
	}
}

try {
	main()
} catch (error) {
	console.error('Could not pass the catalogue comparison.', error)
	process.exitCode = 1
}
