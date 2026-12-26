import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { browser } from './browser.mjs'
import { fixture } from './fixture.mjs'
import { revision, ref, delta } from './observe.mjs'

const server = fixture().listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port + '/8/clean/'
const first = browser()
const second = browser()
try {
	await first.open(origin + 'Alpha')
	await second.open(origin + 'Bravo')
	const blank = await first.command('snapshot')
	await first.command('fill', ref(blank, 'Coupon'), 'SAVE')
	const initial = await first.command('snapshot')
	assert.match(initial, /Shop Alpha/)
	const apply = initial.match(/button "Apply" .*?ref=(e\d+)/)[1]
	const action = await first.command('click', apply)
	assert.match(action, /Snapshot changes since r\d+\n```diff/)
	assert.match(action, /^- .*button "Apply"/m)
	assert.match(action, /^\+ .*button "Ship"/m)
	const accept = (reply, base = revision(initial)) => delta(reply, base, origin + 'Alpha', 'Apply', 'Ship')
	const added = accept(action)
	assert.ok(added, action)
	assert.ok(ref(added, 'Ship'))
	assert.equal(ref(added, 'Apply'), undefined)
	assert.equal(accept(action, revision(initial) + 1), undefined)
	assert.equal(accept(action.replace('Alpha', 'Bravo')), undefined)
	assert.equal(accept(action.slice(0, action.lastIndexOf('```'))), undefined)
	assert.equal(accept(action.replace(/\+ .*button "Ship".*/, '...')), undefined)
	assert.equal(accept(action.replace(/\+ .*heading .*/, '- None')), undefined)
	assert.equal(accept(action.replace(/\+ .*heading .*/, '$&\n$&')), undefined)
	assert.equal(accept(action.replace(/```diff[\s\S]+/, '- None')), undefined)
	console.log('PASS revision, page, truncation, omitted ref, missing or ambiguous value and None guards')
	await assert.rejects(first.command('click', apply), (e) => e.code === 1 && /Ref .* not found/.test(e.stdout))
	const before = await first.command('snapshot')
	assert.match(before, /button "Ship"/)
	const other = await second.command('snapshot')
	assert.match(other, /Shop Bravo/)
	assert.match(other, /button "Apply"/)
	assert.doesNotMatch(other, /Shop Alpha/)
	const shot = join(first.workFolder, 'proof.png')
	await first.command('screenshot', '--filename=' + shot)
	assert.equal(readFileSync(shot).subarray(1, 4).toString(), 'PNG')
	await first.command('tracing-start')
	await first.command('snapshot')
	await first.command('tracing-stop')
	assert.ok(
		readdirSync(join(first.workFolder, 'traces')).some(
			(name) => name.endsWith('.trace') && readFileSync(join(first.workFolder, 'traces', name)).length > 0
		)
	)
	assert.ok(readdirSync(second.workFolder).every((name) => !name.endsWith('.png') && name !== 'traces'))
	console.log('PASS isolated sessions, current refs, stale ref rejection, screenshot and trace')
	await first.disconnect()
	await assert.rejects(
		first.command('click', apply),
		(e) => e.code === 1 && /Checkmate reopened the browser/.test(e.stderr)
	)
	const reset = await first.command('snapshot')
	assert.match(reset, /Shop Alpha/)
	assert.match(reset, /button "Apply"/)
	await second.disconnect()
	const recovered = await second.command('snapshot')
	assert.match(recovered, /Shop Bravo/)
	assert.match(recovered, /```yaml/)
	assert.doesNotMatch(recovered, /Snapshot changes since/)
	console.log('PASS recovery without action replay and full snapshot after reconnect')
} finally {
	server.close()
	await Promise.all([first.close(), second.close()])
}
