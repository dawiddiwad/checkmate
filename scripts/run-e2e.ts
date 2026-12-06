import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

type Suite = { suites?: Suite[]; specs?: Array<{ title: string }> }

const report = 'test-results/results.json'
const reporters = ['list', 'json', 'junit', ...(process.env.GITHUB_ACTIONS ? ['github'] : [])]
const result = spawnSync(
	process.execPath,
	['node_modules/@playwright/test/cli.js', 'test', `--reporter=${reporters.join(',')}`],
	{
		stdio: 'inherit',
		env: {
			...process.env,
			CHECKMATE_E2E_USE_BUILT_PLUGIN: process.argv.includes('--use-built-plugin') ? '1' : '',
			PLAYWRIGHT_JSON_OUTPUT_FILE: report,
			PLAYWRIGHT_JUNIT_OUTPUT_FILE: 'test-results/junit.xml',
		},
	}
)
if (result.error) throw result.error
if (result.status !== 0) process.exit(result.status ?? 1)

const { stats, suites } = JSON.parse(readFileSync(report, 'utf8')) as {
	stats: { expected: number; skipped: number; flaky: number }
	suites: Suite[]
}
const expected = 234
if (stats.expected !== expected || stats.skipped !== 0 || stats.flaky !== 0)
	throw Error(
		`Expected ${expected} passed cases with no skips; got ${stats.expected} passed, ${stats.skipped} skipped, and ${stats.flaky} flaky.`
	)
const titles = (suite: Suite): string[] => [
	...(suite.specs ?? []).map((spec) => spec.title),
	...(suite.suites ?? []).flatMap(titles),
]
const executed = new Set(suites.flatMap(titles))
const catalog = JSON.parse(readFileSync('test/e2e/scenarios.json', 'utf8')) as Array<{ test?: string }>
if (catalog.length !== 64) throw Error(`Expected 64 proposal scenarios; got ${catalog.length}.`)
for (const scenario of catalog) {
	if (scenario.test && !executed.has(scenario.test))
		throw Error(`Required scenario case did not execute: ${scenario.test}`)
}
