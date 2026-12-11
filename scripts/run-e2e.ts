import { readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

type Shard = { current: number; total: number }
type Spec = { id: string; title: string }
type Suite = { suites?: Suite[]; specs?: Spec[] }
type Report = {
	config: { shard: Shard | null }
	stats: { expected: number; skipped: number; flaky: number; unexpected: number }
	suites: Suite[]
}

const expected = 330
const shardCount = 4
const reportPath = 'test-results/results.json'
const args = process.argv.slice(2)
const aggregate = args[0] === '--aggregate'
const shardArg = args.find((arg) => arg.startsWith('--shard='))
const specs = (suite: Suite): Spec[] => [...(suite.specs ?? []), ...(suite.suites ?? []).flatMap(specs)]

function readReport(path: string, shard: Shard | null) {
	const report = JSON.parse(readFileSync(path, 'utf8')) as Report
	const actual = report.config.shard
	if (shard ? actual?.current !== shard.current || actual.total !== shard.total : actual !== null)
		throw Error(`Unexpected shard in ${path}: ${JSON.stringify(actual)}`)
	const cases = report.suites.flatMap(specs)
	const { expected: passed, skipped, flaky, unexpected } = report.stats
	if (!passed || cases.length !== passed || skipped || flaky || unexpected)
		throw Error(`Invalid case results in ${path}: ${JSON.stringify(report.stats)}`)
	return cases
}

function verifyCases(cases: Spec[]) {
	if (cases.length !== expected || new Set(cases.map((test) => test.id)).size !== expected)
		throw Error(`Expected ${expected} distinct passed cases; got ${cases.length} case results.`)
	const executed = new Set(cases.map((test) => test.title))
	const catalog = JSON.parse(readFileSync('test/e2e/scenarios.json', 'utf8')) as Array<{ test?: string }>
	if (catalog.length !== 101) throw Error(`Expected 101 packaged scenarios; got ${catalog.length}.`)
	for (const scenario of catalog) {
		if (scenario.test && !executed.has(scenario.test))
			throw Error(`Required scenario case did not execute: ${scenario.test}`)
	}
	console.log(`Verified ${expected} cases and ${catalog.length} scenarios.`)
}

if (aggregate) {
	const directory = args[1]
	if (!directory) throw Error('Give the directory of the downloaded shard reports.')
	const cases: Spec[] = []
	for (let current = 1; current <= shardCount; current++) {
		cases.push(
			...readReport(join(directory, `test-results-${current}`, 'results.json'), { current, total: shardCount })
		)
	}
	verifyCases(cases)
} else {
	const reporters = ['list', 'json', 'junit', ...(process.env.GITHUB_ACTIONS ? ['github'] : [])]
	const result = spawnSync(
		process.execPath,
		[
			'node_modules/@playwright/test/cli.js',
			'test',
			`--reporter=${reporters.join(',')}`,
			...(shardArg ? [shardArg] : []),
		],
		{
			stdio: 'inherit',
			env: {
				...process.env,
				CHECKMATE_E2E_USE_BUILT_PLUGIN: args.includes('--use-built-plugin') ? '1' : '',
				PLAYWRIGHT_JSON_OUTPUT_FILE: reportPath,
				PLAYWRIGHT_JUNIT_OUTPUT_FILE: 'test-results/junit.xml',
			},
		}
	)
	if (result.error) throw result.error
	if (result.status !== 0) process.exit(result.status ?? 1)
	if (shardArg) {
		const [current, total] = shardArg.slice('--shard='.length).split('/').map(Number)
		if (total !== shardCount) throw Error(`Expected ${shardCount} shards.`)
		readReport(reportPath, { current, total })
	} else verifyCases(readReport(reportPath, null))
}
