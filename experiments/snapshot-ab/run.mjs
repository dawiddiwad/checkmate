import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { filled, recipesFor } from '../../plugin/src/recipes.ts'
import { browser } from './browser.mjs'
import { fixture } from './fixture.mjs'
import { revision, ref, read, delta } from './observe.mjs'

const require = createRequire(import.meta.url)
const encoding = require('js-tiktoken').getEncoding('o200k_base')
const tokens = (text) => encoding.encode(text).length
const base = 'v1.0.2'
const A = JSON.parse(execFileSync('git', ['show', base + ':plugin/recipes/playwright-cli.json'], { encoding: 'utf8' }))
const [B] = recipesFor(process.cwd(), ['playwright-cli'])
assert.match(A.delegatedInstruction, /After each action, snapshot again/)
for (const text of [B.delegatedInstruction, B.usage.join('\n')]) {
	for (const rule of [/diff/i, /revision/i, /absence/i, /reopen/i, /never replay/i]) assert.match(text, rule)
}
for (const key of ['environment', 'closeSession', 'evidence', 'evidenceExtensions', 'observeFrom'])
	assert.deepEqual(A[key], B[key])

const checks = [
	['Coupon', 'SAVE'],
	['Apply', 90],
	['Ship', 110],
	['Tax', 120],
	['Review', 120],
	['Publish', 'absent'],
	['Refresh', 130],
	['Confirm', 130],
]
const defects = new Map([
	['Apply', 95],
	['Tax', 115],
	['Publish', 'present'],
	['Refresh', 140],
])

async function run(origin, policy, rows, version, round) {
	const b = browser()
	const recipe = policy === 'A' ? A : B
	const prompt = filled(recipe.delegatedInstruction, b) + '\n' + recipe.usage.join('\n')
	const url = origin + '/' + rows + '/' + version + '/orders'
	const observations = []
	const start = performance.now()
	try {
		await b.open(url)
		let view = await b.command('snapshot')
		let previous = revision(view)
		assert.ok(previous && view.includes('Shop orders') && view.includes('- Page URL: ' + url + '\n'))
		for (const [i, [name, expected]] of checks.entries()) {
			const current = ref(view, name)
			assert.ok(current, 'No current ref for ' + name + ' in ' + view)
			const reply = await b.command(...(name === 'Coupon' ? ['fill', current, 'SAVE'] : ['click', current]))
			if (name === 'Refresh') await delay(800)
			const added = policy === 'B' && delta(reply, previous, url, name, checks[i + 1]?.[0])
			view = added || (await b.command('snapshot'))
			const rev = revision(added ? reply : view)
			assert.ok(rev)
			if (!added) {
				assert.match(view, /```yaml\n[\s\S]+\n```\s*$/)
				assert.ok(view.includes('Shop orders') && view.includes('- Page URL: ' + url + '\n'))
			}
			const observed = read(view, name)
			assert.notEqual(observed, undefined)
			const evidence = view
				.split('\n')
				.filter((line) =>
					name === 'Publish'
						? /Draft|button "Refresh"|heading "Total/.test(line)
						: line.includes(name === 'Coupon' ? 'textbox "Coupon"' : 'heading "Total')
				)
				.join('\n')
			assert.ok(evidence)
			const actualDefect = observed !== expected
			const seeded = version === 'broken' && defects.has(name)
			const groundTruth = seeded ? defects.get(name) : expected
			observations.push({
				name,
				current,
				expected,
				observed,
				groundTruth,
				seeded,
				actualDefect,
				source: added ? 'diff' : 'full',
				previous,
				rev,
				evidence,
				call: b.calls.length - 1,
			})
			previous = rev
		}
	} finally {
		await b.close()
	}
	const ms = performance.now() - start
	const outputTokens = b.calls.reduce((sum, c) => sum + tokens(c.stdout) + tokens(c.stderr), 0)
	return {
		policy,
		round,
		rows,
		version,
		ms,
		outputTokens,
		promptTokens: tokens(prompt),
		tokens: outputTokens + tokens(prompt),
		snapshots: b.calls.filter((c) => c.args[0] === 'snapshot').length,
		observations,
		calls: b.calls,
	}
}

function stats(runs) {
	const obs = runs.flatMap((r) => r.observations)
	const sum = (key) => runs.reduce((total, r) => total + r[key], 0)
	const count = (seeded, detected) => obs.filter((o) => o.seeded === seeded && o.actualDefect === detected).length
	return {
		runs: runs.length,
		ms: sum('ms'),
		snapshots: sum('snapshots'),
		outputTokens: sum('outputTokens'),
		promptTokens: sum('promptTokens'),
		tokens: sum('tokens'),
		assertions: obs.length,
		wrongValues: obs.filter((o) => o.observed !== o.groundTruth).length,
		tp: count(true, true),
		fp: count(false, true),
		fn: count(true, false),
		tn: count(false, false),
		defects: [...new Set(obs.filter((o) => o.seeded && o.actualDefect).map((o) => o.name))],
	}
}

const rounds = Number(process.argv[2] ?? 2)
assert.ok(Number.isInteger(rounds) && rounds > 0)
const server = fixture().listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const runs = []
try {
	for (let round = 0; round < rounds; round++) {
		for (const rows of [4, 80]) {
			for (const version of ['clean', 'broken']) {
				const order = (round + Number(version === 'broken') + Number(rows === 80)) % 2 ? 'BA' : 'AB'
				for (const policy of order) {
					const result = await run(origin, policy, rows, version, round)
					runs.push(result)
					console.log(round, rows, version, policy, stats([result]))
				}
			}
		}
	}
} finally {
	server.close()
}
const summary = Object.fromEntries(['A', 'B'].map((p) => [p, stats(runs.filter((r) => r.policy === p))]))
console.log(summary)
writeFileSync(
	process.argv[3] ?? 'snapshot-ab.json',
	JSON.stringify({ base, node: process.version, rounds, tokenizer: 'o200k_base', summary, runs }, null, 2) + '\n'
)
for (const s of Object.values(summary)) {
	assert.equal(s.wrongValues, 0)
	assert.equal(s.fn + s.fp, 0)
	assert.equal(s.defects.length, defects.size)
}
assert.ok(summary.B.snapshots < summary.A.snapshots)
for (const run of runs) {
	assert.equal(run.observations.length, checks.length)
	for (const item of run.observations) {
		if (run.policy === 'A' || ['Coupon', 'Publish', 'Refresh'].includes(item.name))
			assert.equal(item.source, 'full')
		if (item.source === 'diff') assert.ok(item.rev > item.previous)
	}
}
