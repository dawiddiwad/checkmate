// A sample external consumer. It takes one work over the HTTP binding of the UI server:
// it waits for the next work of its route, claims it, reports progress, and finishes it.
// Usage: node http-consumer.mjs <workspace> <route>
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const [workspace, route] = process.argv.slice(2)
const { port } = JSON.parse(readFileSync(join(workspace, '.checkmate', 'ui.json'), 'utf8'))
const token = readFileSync(join(workspace, '.checkmate', 'routes', `${route}.token`), 'utf8').trim()

async function call(action, input, query = '') {
	const response = await fetch(`http://127.0.0.1:${port}/api/actions/${action}${query}`, {
		method: 'POST',
		headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
		body: JSON.stringify(input),
	})
	const reply = await response.json()
	if (reply.status !== 'completed') throw new Error(`${action}: ${reply.reasons.join(' ')}`)
	return reply.data
}

const { work } = await call('next_work', {}, '?wait=10')
if (!work) throw new Error('No work waits for this route.')
const claim = await call('claim_work', { workId: work.workId, consumer: route, claimSeconds: 60 })
await call('report_work', { token: claim.token, seq: 1, items: [{ kind: 'activity', text: 'Sample consumer works' }] })
const finished = await call('finish_work', { token: claim.token, reply: { done: true } })
console.log(JSON.stringify({ workId: work.workId, claim: claim.claim, state: finished.state }))
