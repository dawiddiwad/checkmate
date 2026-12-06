import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from 'node:fs'
import { createServer } from 'node:http'
import { createInterface } from 'node:readline'
import { delimiter, join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { DatabaseSync } from 'node:sqlite'
import { test } from '../context.ts'
import { directory, root } from '../support.ts'
import { binary, project } from './packed-cli.ts'
import { fakeClaude } from '../claude.ts'
import { fixture } from '../fixture.ts'

function command(workspace: string, env: NodeJS.ProcessEnv, ...args: string[]) {
	return inputCommand(workspace, env, '', ...args)
}

// The chat turns with the state of each, from the work of the turn: requested is waiting, claimed is
// running, result is answered.
async function turnStates(workspace: string, env: NodeJS.ProcessEnv) {
	const result = await command(
		workspace,
		env,
		'query',
		`SELECT r.request_id AS id, r.conversation, r.text, w.work_id AS workId,
			(SELECT e.step FROM work_events e WHERE e.work_id = w.work_id AND e.step != 'progress' ORDER BY e.rowid DESC LIMIT 1) AS step
		FROM requests r JOIN work w ON w.dedupe_key = 'assistant.turn:' || r.request_id ORDER BY r.rowid`
	)
	assert.equal(result.code, 0, result.output)
	const states: Record<string, string> = {
		requested: 'waiting',
		claimed: 'running',
		result: 'answered',
		failed: 'failed',
		cancelled: 'stopped',
		expired: 'interrupted',
	}
	return (
		result.body.rows as Array<{ id: string; conversation: string; text: string; workId: string; step: string }>
	).map((row) => ({ ...row, state: states[row.step] ?? row.step }))
}

// Requests a QA stage and waits for the end of its work.
function qa(workspace: string, env: NodeJS.ProcessEnv, ...args: string[]) {
	return command(workspace, env, 'qa', ...args, '--wait', '60')
}

function inputCommand(workspace: string, env: NodeJS.ProcessEnv, input: string, ...args: string[]) {
	return invoke(binary, workspace, env, input, args)
}

function invoke(entry: string, workspace: string, env: NodeJS.ProcessEnv, input: string, args: string[]) {
	return new Promise<{ code: number | null; body: ReturnType<typeof JSON.parse>; output: string }>(
		(resolve, reject) => {
			const child = spawn(process.execPath, [entry, ...args, '--json'], { cwd: workspace, env, timeout: 70000 })
			child.stdin.end(input)
			let output = ''
			let error = ''
			child.stdout.on('data', (part) => (output += part))
			child.stderr.on('data', (part) => (error += part))
			child.on('error', reject)
			child.on('close', (code) => {
				try {
					resolve({ code, body: JSON.parse(output), output: output + error })
				} catch {
					reject(Error(output + error))
				}
			})
		}
	)
}

async function mcpCalls(
	workspace: string,
	env: NodeJS.ProcessEnv,
	calls: Array<[name: string, arguments_: object]>,
	cwd = workspace
) {
	const child = spawn(process.execPath, [binary, 'mcp'], {
		cwd,
		env: { ...env, CLAUDE_PROJECT_DIR: workspace },
		timeout: 70000,
	})
	const requests = [
		{ method: 'initialize', params: { protocolVersion: '2025-06-18' } },
		{ method: 'tools/list' },
		...calls.map(([name, arguments_]) => ({ method: 'tools/call', params: { name, arguments: arguments_ } })),
	]
	child.stdin.end(
		requests.map((request, index) => JSON.stringify({ jsonrpc: '2.0', id: index + 1, ...request })).join('\n') +
			'\n'
	)
	let output = ''
	child.stdout.on('data', (bytes) => (output += bytes))
	const [exit] = await once(child, 'close')
	assert.equal(exit, 0, output)
	return output
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
}

test('Install packed npm CLI and open the empty UI — installed assets or skills missing.', async ({ t }) => {
	const workspace = directory(t)
	const installed = join(project, 'node_modules/@xoxoai/checkmate')
	assert(existsSync(join(installed, 'plugin/pi/skills/checkmate/SKILL.md')))
	const bundled = join(installed, 'plugin/dist/checkmate.js')
	assert.equal(realpathSync(binary), realpathSync(bundled))
	assert.deepEqual(readFileSync(bundled), readFileSync(join(root, 'plugin/dist/checkmate.js')))
	assert.equal(existsSync(join(installed, 'dist/checkmate.js')), false)
	const child = spawn(process.execPath, [binary, 'ui'], { cwd: workspace, env: process.env })
	try {
		const [data] = (await once(child.stdout, 'data')) as [Buffer]
		const url = /^completed ui url=(\S+)$/m.exec(data.toString())?.[1]
		assert(url, data.toString())
		const page = await fetch(url)
		assert.equal(page.status, 200)
		assert.match(await page.text(), /target|setup|start/i)
	} finally {
		child.kill('SIGTERM')
		await once(child, 'close')
	}
})

test('Expose packaged Pi tools by role and validate the same setup input as the CLI.', async ({ t }) => {
	const workspace = directory(t)
	const packageRoot = join(project, 'node_modules/@xoxoai/checkmate/plugin')
	const extension = join(packageRoot, 'pi/checkmate-tools.mjs')
	const inspect = join(workspace, 'inspect.mjs')
	const inventory = join(workspace, 'inventory.json')
	const { pathToFileURL } = await import('node:url')
	writeFileSync(
		inspect,
		`
import { writeFileSync } from 'node:fs'
import { callActionTool } from ${JSON.stringify(pathToFileURL(join(packageRoot, 'dist/checkmate.js')).href)}
export default (pi) => pi.on('session_start', async (_event, ctx) => {
	const tools = pi.getAllTools().filter(tool => tool.name.startsWith('checkmate_')).map(tool => tool.name)
	const refused = await callActionTool('checkmate_setup', { url: 'not-a-url' }, ctx.cwd, process.env)
	writeFileSync(${JSON.stringify(inventory)}, JSON.stringify({ tools, refused }))
})
`
	)
	const env = { ...process.env, PI_CODING_AGENT_DIR: join(workspace, 'pi'), PI_OFFLINE: '1' }
	const inspectTools = (role?: string) => {
		const child = spawnSync(
			'pi',
			['--mode', 'rpc', '--no-session', '--no-extensions', '-e', extension, '-e', inspect],
			{
				cwd: workspace,
				env: { ...env, CHECKMATE_TOOL_ROLE: role },
				input: '{"type":"get_state"}\n',
				encoding: 'utf8',
				timeout: 15000,
			}
		)
		assert.equal(child.status, 0, child.stderr)
		return JSON.parse(readFileSync(inventory, 'utf8'))
	}
	const main = inspectTools()
	assert(main.tools.includes('checkmate_setup'))
	assert(!main.tools.includes('checkmate_record_check'))
	assert(main.tools.includes('checkmate_inbox'))
	assert.equal(main.refused.refusal, 'malformed')
	const cli = await command(workspace, env, 'setup', '--url', 'not-a-url')
	assert.deepEqual(cli.body.nextAction, main.refused.nextAction)
	assert.equal(existsSync(join(workspace, '.checkmate/checkmate.db')), false)
	const planner = inspectTools('plan')
	assert.deepEqual(planner.tools.sort(), [
		'checkmate_read_plan_request',
		'checkmate_save_plan',
		'checkmate_show_target',
	])
	assert.match(planner.refused.reasons.join(' '), /unavailable/)
	assert.deepEqual(inspectTools('clerk').tools, [])
})

test('Expose packaged Claude MCP tools by role and keep their workspace bound to the host.', async ({ t }) => {
	const workspace = directory(t)
	const other = directory(t)
	const app = await fixture()
	t.after(() => app.close())
	const url = `${app.baseUrl}/quote`
	const [, , badTarget] = await mcpCalls(workspace, process.env, [
		['checkmate_setup', { url, targetId: 'bad target' }],
	])
	assert.equal(badTarget.result.structuredContent.refusal, 'malformed')
	assert.equal(app.actions(), 0)
	assert.equal(existsSync(join(workspace, '.checkmate')), false)
	const mcpConfig = JSON.parse(readFileSync(join(project, 'node_modules/@xoxoai/checkmate/plugin/.mcp.json'), 'utf8'))
	assert.deepEqual(mcpConfig.mcpServers.actions.args.slice(-1), ['mcp'])
	const batches = (role?: string) =>
		mcpCalls(
			workspace,
			{ ...process.env, CHECKMATE_TOOL_ROLE: role },
			[
				['checkmate_setup', { url: 'not-a-url' }],
				['checkmate_setup', { url: app.baseUrl, targetId: 'fixture', operations: ['read_health'] }],
			],
			other
		)
	const [, inventory, invalid, saved] = await batches()
	assert(inventory.result.tools.some((tool: { name: string }) => tool.name === 'checkmate_setup'))
	assert.equal(invalid.result.structuredContent.refusal, 'malformed')
	assert.equal(invalid.result.structuredContent.nextAction.action, 'setup')
	assert.equal(saved.result.structuredContent.targetId, 'fixture')
	assert.equal((await command(workspace, process.env, 'target', 'show', 'fixture')).body.targetId, 'fixture')
	assert.equal(existsSync(join(workspace, '.checkmate/checkmate.db')), true)
	assert.equal(existsSync(join(other, '.checkmate/checkmate.db')), false)
	const [, tester, refused] = await batches('execute')
	assert(tester.result.tools.some((tool: { name: string }) => tool.name === 'checkmate_record_check'))
	assert(!tester.result.tools.some((tool: { name: string }) => tool.name === 'checkmate_finish_run'))
	assert.equal(refused.result.structuredContent.refusal, 'prohibited')
	const [, clerk] = await batches('clerk')
	assert.deepEqual(clerk.result.tools, [])
	const { childArgs } = await import('../../plugin/src/sessions.ts')
	const clean = childArgs({ harness: 'claude', hiddenPlugin: null, claudeArgs: [] }, [])
	assert.equal(clean[clean.indexOf('--disallowedTools') + 1], 'mcp__plugin_checkmate_actions__*')
})

test('Recover after missing host or missing ticket source — unexplained partial records or duplicates.', async ({
	t,
}) => {
	const workspace = directory(t)
	const env = { ...process.env, PATH: '', CHECKMATE_HARNESS: 'pi', CHECKMATE_ACTOR: 'oracle' }
	const base = [
		'test',
		'cart',
		'--url',
		'http://127.0.0.1:9',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--build',
		'b1',
		'--allow',
		'Read',
	]
	const source = await command(workspace, env, ...base, '--objective', 'Check the cart.')
	assert.equal(source.code, 1)
	assert.match(source.output, /needs requirements or context sources/)
	const host = await command(workspace, env, ...base, '--source', 'ticket.md')
	assert.equal(host.code, 1)
	assert.match(host.output, /No pi executable on PATH/)
	assert.equal(existsSync(join(workspace, '.checkmate', 'checkmate.db')), true)
	const result = await command(
		workspace,
		env,
		'query',
		'SELECT (SELECT count(*) FROM target_requests) AS targets, (SELECT count(*) FROM plan_requests) AS plans, (SELECT count(*) FROM explorations) AS explorations, (SELECT count(*) FROM operations) AS operations'
	)
	assert.equal(result.code, 0, result.output)
	assert.deepEqual(result.body.rows, [{ targets: 0, plans: 0, explorations: 0, operations: 0 }])
})

test('Record a defect with replayable evidence — report text cannot become a reviewable claim.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(
		t,
		{
			rules: 'Missing JSON.',
			'rules-repair': [
				{ text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' },
				{ text: 'An unrelated rule.', source: 'ticket.md.bak', area: 'Other' },
			],
			verifier: 'Missing JSON.',
			repair: [
				{ id: 'a1/D1', seen: true, saw: 'The quote was 220 PLN again.' },
				{ id: 'a1/D1', seen: false, saw: 'Duplicate answer.' },
			],
		},
		'pi'
	)
	const env = {
		...process.env,
		...host.env,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		FAKE_CLAUDE_REPLAY: join(root, 'test/local-replay.mjs'),
		QA_REPLAY_DIR: directory(t),
		QA_APP_URL: app.baseUrl,
		QA_WORKSPACE: workspace,
		QA_CLI: binary,
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const start = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'broken',
		'--level',
		'normal',
		'--explorers',
		'1',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', start.explorationId, '--timeout', '60')).state, 'completed')
	const stages = (
		await ok(
			'query',
			"SELECT step, detail FROM exploration_events WHERE step IN ('rules', 'verify') ORDER BY rowid"
		)
	).rows.map((row: { detail: string }) => JSON.parse(row.detail))
	assert.equal(stages[0].calls, 2)
	assert.equal(stages[0].rules, 1)
	assert.match(stages[0].reason, /rules\[1\]\/source.*ticket\.md\.bak/)
	assert.equal(stages[1].verified, 1)
	assert.match(stages[1].reason, /verification\[1\]\/id.*a1\/D1/)
	const status = await ok('status', 'cart')
	assert.deepEqual([status.state, status.waitsOn], ['defects_open', 'factory'])
	assert.match(status.why.join('\n'), new RegExp(`findings-${start.explorationId} has 1 defect`))
	const revision = await ok('plan', 'show', 'cart')
	assert.equal(revision.revision, 1, 'The test flow must save revision 1')
	await ok('export', 'run', `findings-${start.explorationId}`, '--format', 'junit', '--out', 'findings.xml')
	const findingsXml = readFileSync(join(workspace, 'findings.xml'), 'utf8')
	assert.match(findingsXml, /<failure/)
	assert.match(findingsXml, /Wrong quote|defect/i)
	const records = await ok('query', 'SELECT exploration_id, build, kind, body FROM journal_entries ORDER BY rowid')
	const defect = records.rows.find((row: { kind: string }) => row.kind === 'defect')
	assert.deepEqual([defect.exploration_id, defect.build], [start.explorationId, 'broken'])
	assert.match(defect.body, /HTTP 200.*220/)
	assert.equal((await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()).totalPLN, 220)
	assert.match(JSON.stringify(await ok('explore', 'show', start.explorationId)), /220/)
	app.fix()
	const without = await ok(
		'test',
		'cart',
		'--mode',
		'exploratory',
		'--build',
		'fixed',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', without.explorationId, '--timeout', '60')).state, 'completed')
	const beforeAnswer = await ok(
		'query',
		`SELECT body FROM journal_entries WHERE exploration_id = '${without.explorationId}' AND kind = 'criterion'`
	)
	assert.equal(beforeAnswer.rows.length, 0)
	await ok(
		'gap',
		'answer',
		'cart',
		'a1/Q1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Product decision.'
	)
	const after = await ok(
		'test',
		'cart',
		'--mode',
		'exploratory',
		'--build',
		'fixed',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', after.explorationId, '--timeout', '60')).state, 'completed')
	const latest = await ok('query', 'SELECT exploration_id, build, kind, body FROM journal_entries ORDER BY rowid')
	const criterion = latest.rows.find(
		(row: { exploration_id: string; kind: string }) =>
			row.exploration_id === after.explorationId && row.kind === 'criterion'
	)
	assert.deepEqual(
		[criterion.build, JSON.parse(criterion.body).rule, JSON.parse(criterion.body).verdict],
		['fixed', 'R1', 'ok']
	)
	assert.match(criterion.body, /240/)
	const report = await ok('explore', 'show', after.explorationId)
	assert.ok(
		report.retests.some(
			(item: { defect: string; result: string }) => item.defect === 'a1/D1' && item.result === 'fixed'
		)
	)
	const supervisors = await ok('query', "SELECT detail FROM exploration_events WHERE step = 'supervisor'")
	const pids: number[] = [
		...host.called().map((item: { pid: number }) => item.pid),
		...supervisors.rows.map((row: { detail: string }) => JSON.parse(row.detail).pid),
	]
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0)
			return true
		} catch {
			return false
		}
	}
	const until = Date.now() + 5000
	while (pids.some(alive) && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 50))
	assert.deepEqual(pids.filter(alive), [])
	assert.ok(
		latest.rows.some(
			(row: { exploration_id: string; body: string }) =>
				row.exploration_id === start.explorationId && row.body === defect.body
		)
	)
	assert.ok(readFileSync(join(workspace, '.checkmate/checkmate.db')).length > 0)
})

test('Explore a clean fixture — invented defect or missing observed coverage.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(
		t,
		{ rules: [{ text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }] },
		'pi'
	)
	const env = {
		...process.env,
		...host.env,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		FAKE_CLAUDE_REPLAY: join(root, 'test/e2e/clean-replay.mjs'),
		QA_REPLAY_DIR: directory(t),
		QA_APP_URL: app.baseUrl,
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	app.fix()
	assert.equal((await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()).totalPLN, 240)
	const start = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'clean',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', start.explorationId, '--timeout', '60')).state, 'completed')
	const rows = (await ok('query', 'SELECT build, kind, body FROM journal_entries ORDER BY rowid')).rows
	assert.equal(rows.filter((row: { kind: string }) => row.kind === 'defect').length, 0)
	const criterion = rows.find((row: { kind: string }) => row.kind === 'criterion')
	assert.deepEqual(
		[criterion.build, JSON.parse(criterion.body).rule, JSON.parse(criterion.body).verdict],
		['clean', 'R1', 'ok']
	)
	assert.match(criterion.body, /240/)
})

test('Pre-allow only the Checkmate commands that a chat may run — a shell chain or a run start passed without a person.', async () => {
	const { proposedWhole } = await import('../../plugin/src/sessions.ts')
	const permission = '../../plugin/pi/permission.mjs'
	const { chatCommandAllowed } = (await import(permission)) as {
		chatCommandAllowed: (command: string, clis: string[]) => boolean
	}
	const cli = '/workspace/cli/src/main.ts'
	const allowed = [
		`CHECKMATE_HARNESS=pi node "${cli}" status BS-42`,
		`node "${cli}" target list && node "${cli}" plan list`,
		`CHECKMATE_HARNESS=pi node "${cli}" gap answer BS-42 G1 --kind clarify --value 'drop it' --source ticket.md --rationale 'owner'`,
		`node "${cli}" plan revise BS-42 --actor pi:qa.revise <<'EOF'\n{"tests":{}}\nEOF`,
		`node "${cli}" plan edit BS-42@1 --patch --rationale 'drop it' <<'EOF'\n{"tests":{}}\nEOF\nnode "${cli}" plan show BS-42`,
		// A command of a person passes the hook. Under the claim of the turn it writes only a proposal.
		`node "${cli}" run begin run-1 BS-42@1 --build b1`,
		`node "${cli}" qa execute run-1`,
		`node "${cli}" plan edit BS-42@1 --patch <<'EOF'\n{}\nEOF\nnode "${cli}" run begin run-2 BS-42@1 --build b1`,
		...proposedWhole().map((command) => `node "${cli}" ${command} BS-42`),
	]
	const refused = [
		`node "${cli}" status BS-42; rm -rf .checkmate`,
		`node "${cli}" status $(id)`,
		`node "/other/cli/src/main.ts" status`,
		`node "${cli}" cleanup x-1 --forget`,
		`node "${cli}" plan revise BS-42 <<'EOF'\n{}\nEOF\nrm -rf x`,
	]
	for (const command of allowed) assert.equal(chatCommandAllowed(command, [cli]), true, command)
	for (const command of refused) assert.equal(chatCommandAllowed(command, [cli]), false, command)
})

test('Retry a held database transaction — lost or duplicate edits.', async ({ t }) => {
	const workspace = directory(t)
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_BUSY_TIMEOUT_MS: '100' }
	const init = await command(workspace, env, 'init')
	assert.equal(init.code, 0, init.output)
	const { DatabaseSync } = await import('node:sqlite')
	const db = new DatabaseSync(join(workspace, '.checkmate', 'checkmate.db'))
	const args = [
		'target',
		'open',
		'cart',
		'--entry-point',
		'web:url:Checkout.',
		'--capabilities',
		'http',
		'--operations',
		'read',
	]
	db.exec('BEGIN IMMEDIATE')
	try {
		const blocked = await command(workspace, env, ...args)
		assert.equal(blocked.code, 1, blocked.output)
		assert.match(blocked.output, /lock|busy/i)
	} finally {
		db.exec('ROLLBACK')
		db.close()
	}
	const first = await command(workspace, env, ...args)
	assert.equal(first.code, 0, first.output)
	assert.equal(first.body.recorded, true)
	const again = await command(workspace, env, ...args)
	assert.equal(again.code, 0, again.output)
	assert.equal(again.body.recorded, false)
	const result = await command(
		workspace,
		env,
		'query',
		"SELECT (SELECT count(*) FROM target_requests) AS targets, (SELECT count(*) FROM operations WHERE command = 'target open') AS attempts"
	)
	assert.equal(result.code, 0, result.output)
	assert.deepEqual(result.body.rows, [{ targets: 1, attempts: 2 }])
})

test('Pick an active instance and refuse unsafe defaults — mutation scope or selected URL is wrong.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The checkout is reachable.\n')
	const app = await fixture()
	const staging = await fixture()
	t.after(async () => {
		await app.close()
		await staging.close()
	})
	const host = fakeClaude(
		t,
		{
			rules: [{ text: 'The checkout is reachable.', source: 'ticket.md', area: 'Checkout' }],
			recorder: [{ kind: 'note', text: 'Checked the test instance.' }],
		},
		'pi'
	)
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'pi' }
	const unsafe = await command(
		workspace,
		env,
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--instance',
		'production'
	)
	assert.equal(unsafe.code, 1, unsafe.output)
	assert.match(unsafe.output, /production instance/i)
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok(
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--instance',
		'local',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.'
	)
	await ok('target', 'instance', 'add', 'shop', 'staging', '--entry', `web=${staging.baseUrl}`)
	await ok('target', 'instance', 'retire', 'shop', 'local')
	const args = [
		'test',
		'cart',
		'--target',
		'shop',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--level',
		'smoke',
		'--allow',
		'Read',
	]
	const retired = await command(workspace, env, ...args, '--instance', 'local')
	assert.equal(retired.code, 1, retired.output)
	assert.match(retired.output, /retired/i)
	const started = await ok(...args, '--instance', 'staging')
	assert.equal(started.instanceId, 'staging')
	const finished = await ok('explore', 'wait', started.explorationId, '--timeout', '60')
	assert.deepEqual([finished.state, finished.instanceId], ['completed', 'staging'])
	const study = host.called().find((item: { role: string }) => item.role === 'explorer')
	assert.ok(study.prompt.includes(staging.baseUrl))
	assert.ok(!study.prompt.includes(app.baseUrl))
})

test('Keep incomplete criteria unverified — false green.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(
		t,
		{ rules: [{ text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }] },
		'pi'
	)
	const env = {
		...process.env,
		...host.env,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		FAKE_CLAUDE_REPLAY: join(root, 'test/e2e/incomplete-replay.mjs'),
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const start = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'unobserved',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', start.explorationId, '--timeout', '60')).state, 'completed')
	const records = await ok('query', "SELECT body FROM journal_entries WHERE kind = 'criterion'")
	assert.equal(records.rows.length, 1)
	assert.equal(JSON.parse(records.rows[0].body).verdict, undefined)
	const status = await ok('status', 'cart')
	assert.equal(status.state, 'ready_to_test')
	assert.ok(status.why.includes('Rule R1 has no test.'), status.why.join(' '))
	const revision = await ok('plan', 'show', 'cart')
	assert.ok(
		revision.plan.gaps.some(
			(gap: { requirementIds: string[]; question: string }) =>
				gap.requirementIds.includes('R1') && /R1 was not checked/.test(gap.question)
		),
		'The unobserved rule must stay open as a gap'
	)
})

test('Merge duplicate findings and preserve evidence — defect inflated or unique evidence dropped.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(
		t,
		{
			rules: [{ text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }],
			merger: [
				{ kind: 'issue', title: 'Promotion total is wrong', severity: 'high', reports: ['a1/D1', 'a2/D1'] },
			],
		},
		'pi'
	)
	const env = {
		...process.env,
		...host.env,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		FAKE_CLAUDE_REPLAY: join(root, 'test/e2e/clean-replay.mjs'),
		QA_REPLAY_DIR: directory(t),
		QA_APP_URL: app.baseUrl,
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const start = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'broken',
		'--level',
		'smoke',
		'--explorers',
		'2',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', start.explorationId, '--timeout', '60')).state, 'completed')
	const claims = (await ok('claim', 'list', 'cart')).claims
	assert.equal(claims.length, 1)
	assert.deepEqual(claims[0].reports, ['a1/D1', 'a2/D1'])
	const rows = (
		await ok('query', "SELECT entry_id, body FROM journal_entries WHERE kind = 'defect' ORDER BY entry_id")
	).rows
	assert.equal(rows.length, 2)
	assert.ok(rows.every((row: { body: string }) => /HTTP 200: 220 PLN/.test(row.body)))
	assert.notDeepEqual(JSON.parse(rows[0].body).evidence, JSON.parse(rows[1].body).evidence)
})

test('Show disputed/failed retest without closing a claim — unresolved defect reported fixed.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The promotion quote is 240 PLN.\n')
	let flaky = false
	let calls = 0
	const server = createServer((_req, response) => {
		const totalPLN = flaky && calls++ % 2 === 1 ? 240 : 220
		response.setHeader('content-type', 'application/json')
		response.end(JSON.stringify({ totalPLN }))
	})
	server.listen(0, '127.0.0.1')
	await once(server, 'listening')
	t.after(() => server.close())
	const address = server.address()
	assert(address && typeof address !== 'string')
	const url = `http://127.0.0.1:${address.port}`
	const host = fakeClaude(
		t,
		{ rules: [{ text: 'The promotion quote is 240 PLN.', source: 'ticket.md', area: 'Promotion' }] },
		'pi'
	)
	const env = {
		...process.env,
		...host.env,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		FAKE_CLAUDE_REPLAY: join(root, 'test/e2e/clean-replay.mjs'),
		QA_REPLAY_DIR: directory(t),
		QA_APP_URL: url,
		QA_RETEST: '0',
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const first = await ok(
		'test',
		'cart',
		'--url',
		url,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'broken',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', first.explorationId, '--timeout', '60')).state, 'completed')
	env.QA_RETEST = '1'
	const second = await ok(
		'test',
		'cart',
		'--mode',
		'exploratory',
		'--build',
		'still-broken',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', second.explorationId, '--timeout', '60')).state, 'completed')
	const claims = (await ok('claim', 'list', 'cart')).claims
	assert.equal(claims.length, 1)
	assert.equal(claims[0].open, true)
	assert.equal(claims[0].statuses['still-broken'].status, 'not_fixed')
	assert.match(JSON.stringify(await ok('explore', 'show', second.explorationId)), /220/)
	flaky = true
	const disputed = await ok(
		'test',
		'cart',
		'--mode',
		'exploratory',
		'--build',
		'flaky',
		'--level',
		'smoke',
		'--explorers',
		'2',
		'--allow',
		'Read'
	)
	assert.equal((await ok('explore', 'wait', disputed.explorationId, '--timeout', '60')).state, 'completed')
	const claim = (await ok('claim', 'list', 'cart')).claims[0]
	assert.equal(claim.open, true)
	assert.equal(claim.statuses.flaky.status, 'disputed')
	const verdicts = (
		await ok(
			'query',
			`SELECT body FROM journal_entries WHERE exploration_id = '${disputed.explorationId}' AND kind = 'verdict'`
		)
	).rows
		.map((row: { body: string }) => JSON.parse(row.body).result)
		.sort()
	assert.deepEqual(verdicts, ['fixed', 'not_fixed'])
})

test('Interrupt the supervisor and retry safely — orphan workers or duplicate testing.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The checkout responds.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, { tester: '!sleep' }, 'pi')
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'pi' }
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const first = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	const calls: Array<{ role: string; pid: number }> = []
	const deadline = Date.now() + 10000
	while (!calls.some((call) => call.role === 'tester') && Date.now() < deadline) {
		calls.push(...host.called())
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	const tester = calls.find((call) => call.role === 'tester')
	assert.ok(tester, 'The controlled tester did not start.')
	const events = await ok('query', "SELECT detail FROM exploration_events WHERE step = 'supervisor'")
	const supervisor = JSON.parse(events.rows[0].detail).pid as number
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0)
			return true
		} catch {
			return false
		}
	}
	process.kill(supervisor, 'SIGKILL')
	const stoppedBy = Date.now() + 5000
	while (alive(supervisor) && Date.now() < stoppedBy) await new Promise((resolve) => setTimeout(resolve, 50))
	assert.equal(alive(supervisor), false)
	// The claim of the killed supervisor is live until it expires. The stop cancels the work and ends
	// the tester that the supervisor left.
	assert.equal(alive(tester.pid), true)
	await ok('explore', 'stop', first.explorationId, '--reason', 'Recover interrupted work.')
	assert.equal((await ok('explore', 'status', first.explorationId)).state, 'stopped')

	assert.equal(alive(tester.pid), false)
	host.reply({
		rules: [{ text: 'The checkout responds.', source: 'ticket.md', area: 'Checkout' }],
		recorder: [{ kind: 'note', text: 'The retry completed.' }],
	})
	const retry = await ok('test', 'cart', '--build', 'b1', '--level', 'smoke', '--allow', 'Read')
	assert.notEqual(retry.explorationId, first.explorationId)
	assert.equal((await ok('explore', 'wait', retry.explorationId, '--timeout', '60')).state, 'completed')
	const counts = await ok(
		'query',
		'SELECT (SELECT count(*) FROM target_requests) AS targets, (SELECT count(*) FROM plan_requests) AS plans, (SELECT count(*) FROM explorations) AS attempts'
	)
	assert.deepEqual(counts.rows, [{ targets: 1, plans: 1, attempts: 2 }])
})

test('Answer, revise, and approve the named revision — execution against the wrong revision.', async ({ t }) => {
	const workspace = directory(t)
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240. Does the promotion replace loyalty?\n')
	const env: NodeJS.ProcessEnv = { ...process.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'pi' }
	const ok = async (args: string[], value?: object) => {
		const result = await inputCommand(workspace, env, value ? JSON.stringify(value) : '', ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const target = {
		contractVersion: 'toolkit-2',
		targetId: 'shop',
		revision: 1,
		entryPoints: [{ name: 'web', kind: 'url', purpose: 'Shop HTTP API.' }],
		capabilities: ['http'],
		tools: [],
		authentication: { kind: 'none', references: [] },
		allowedOperations: ['read_catalog'],
		startup: { owner: 'factory', command: null },
		cleanup: 'No test data.',
		readyForLiveExecution: true,
		reset: { owner: 'environment', command: null, policy: { text: 'The test fixture keeps no records.' } },
		approvals: { plan: 'required', result: 'required' },
	}
	await ok([
		'target',
		'open',
		'shop',
		'--entry-point',
		'web:url:Shop HTTP API.',
		'--capabilities',
		'http',
		'--operations',
		'read_catalog',
	])
	await ok(['target', 'save', 'shop'], target)
	await ok([
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md',
		'--mode',
		'plan',
	])
	await ok(['plan', 'save', 'ticket'], {
		requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' }],
		tests: [
			{
				id: 'T1',
				title: 'Quote',
				requirementIds: ['R1'],
				capability: 'http',
				operations: ['read_catalog'],
				dependsOn: [],
				preconditions: [],
				action: 'Read the quote.',
				assertions: [
					{
						id: 'A1',
						check: 'The quote is 240.',
						checkKind: 'deterministic',
						observe: 'the value stated by the check',
						expected: '240',
					},
				],
			},
		],
		gaps: [
			{
				id: 'G1',
				severity: 'blocking',
				status: 'open',
				requirementIds: ['R1'],
				testIds: ['T1'],
				question: 'Does the promotion replace loyalty?',
				consequence: 'The combined quote is unclear.',
				decisionId: null,
			},
		],
	})
	await ok([
		'gap',
		'answer',
		'ticket',
		'G1',
		'--kind',
		'clarify',
		'--value',
		'The promotion replaces loyalty.',
		'--source',
		'oracle',
		'--rationale',
		'Owner decision.',
	])
	await ok(['plan', 'revise', 'ticket'], { tests: {} })
	await ok(['plan', 'approve', 'ticket@2', '--rationale', 'The owner approves.'])
	const counts = await ok([
		'query',
		'SELECT (SELECT count(*) FROM instances) AS instances, (SELECT count(*) FROM runs) AS runs, (SELECT count(*) FROM explorations) AS explorations, (SELECT count(*) FROM plan_builds) AS builds',
	])
	assert.deepEqual(counts.rows, [{ instances: 0, runs: 0, explorations: 0, builds: 0 }])
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, { recorder: [{ kind: 'note', text: 'Explored the supplied build.' }] }, 'pi')
	const runtime = { ...env, ...host.env }
	const run = async (args: string[], input = '') => {
		const result = await inputCommand(workspace, runtime, input, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await run(['target', 'instance', 'add', 'shop', 'local', '--entry', `web=${app.baseUrl}`])
	const oldRevision = await command(
		workspace,
		runtime,
		'run',
		'begin',
		'old-run',
		'ticket@1',
		'--build',
		'broken',
		'--instance',
		'local',
		'--tests',
		'T1'
	)
	assert.equal(oldRevision.code, 1, oldRevision.output)
	const firstBuild = await run([
		'explore',
		'start',
		'ticket',
		'--build',
		'broken',
		'--instance',
		'local',
		'--level',
		'smoke',
		'--allow',
		'Read',
	])
	assert.equal((await run(['explore', 'wait', firstBuild.explorationId, '--timeout', '60'])).state, 'completed')
	await run(['run', 'begin', 'run-1', 'ticket@2', '--build', 'broken', '--instance', 'local', '--tests', 'T1'])
	const broken = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
	assert.equal(broken.totalPLN, 220)
	const failure = await run(
		['run', 'check', 'run-1', 'T1', 'A1', '--observed', '220', '--evidence', '-'],
		'HTTP 200: 220'
	)
	await run(
		['run', 'finding', 'run-1'],
		JSON.stringify({
			id: 'F1',
			type: 'defect',
			severity: 'high',
			assertionIds: ['T1.A1'],
			requirementIds: ['R1'],
			title: 'Wrong quote',
			expected: '240',
			observed: '220',
			reproduction: ['Read the quote.'],
			evidenceIds: failure.evidenceIds,
		})
	)
	await run(['run', 'close', 'run-1', 'T1'])
	await run([
		'run',
		'finish',
		'run-1',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	await run(['export', 'run', 'run-1', '--format', 'json', '--out', 'broken.json'])
	await run(['export', 'run', 'run-1', '--format', 'junit', '--out', 'broken.xml'])
	const exported = JSON.parse(readFileSync(join(workspace, 'broken.json'), 'utf8'))
	assert.deepEqual([exported.result.applicationBuild, exported.result.findings[0].id], ['broken', 'F1'])
	const junit = readFileSync(join(workspace, 'broken.xml'), 'utf8')
	assert.match(junit, /<failure/)
	assert.match(junit, /F1|Wrong quote/)
	await run(['result', 'accept', 'run-1', '--rationale', 'The finding is valid.'])
	const rejected = await command(
		workspace,
		runtime,
		'plan',
		'promote',
		'ticket@2',
		'--run',
		'run-1',
		'--build',
		'broken',
		'--rationale',
		'Save tests.'
	)
	assert.equal(rejected.code, 1, rejected.output)
	app.fix()
	assert.equal((await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()).totalPLN, 240)
	const fixedBuild = await run([
		'explore',
		'start',
		'ticket',
		'--build',
		'fixed',
		'--instance',
		'local',
		'--level',
		'smoke',
		'--allow',
		'Read',
	])
	assert.equal((await run(['explore', 'wait', fixedBuild.explorationId, '--timeout', '60'])).state, 'completed')
	await run([
		'run',
		'begin',
		'run-2',
		'ticket@2',
		'--build',
		'fixed',
		'--instance',
		'local',
		'--tests',
		'T1',
		'--retest-of',
		'run-1',
	])
	await run(['run', 'check', 'run-2', 'T1', 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200: 240')
	await run(['run', 'close', 'run-2', 'T1'])
	await run([
		'run',
		'finish',
		'run-2',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	const promotion = [
		'plan',
		'promote',
		'ticket@2',
		'--run',
		'run-2',
		'--build',
		'fixed',
		'--rationale',
		'Save tests.',
	]
	assert.equal((await command(workspace, runtime, ...promotion)).code, 1)
	await run(['result', 'accept', 'run-2', '--rationale', 'The fixed build passes.'])
	const saved = await run(promotion)
	assert.deepEqual([saved.subject, saved.recorded, saved.tests], ['ticket@3', true, ['T1']])
	assert.equal((await run(promotion)).recorded, false)
	const snapshots = await run(['plan', 'promotions', 'ticket'])
	assert.deepEqual(
		[snapshots.promotions[0].sourceRevision, snapshots.promotions[0].build, snapshots.promotions[0].runId],
		[2, 'fixed', 'run-2']
	)
	await run(
		['plan', 'edit', 'ticket@3', '--patch'],
		JSON.stringify({ tests: { T1: { title: 'Later draft title' } } })
	)
	const before = await run(['query', 'SELECT count(*) AS n FROM explorations'])
	const permanent = await run([
		'run',
		'permanent',
		'permanent-1',
		'ticket',
		'--build',
		'future',
		'--promotion',
		'ticket@3',
	])
	assert.deepEqual([permanent.plan, permanent.build, permanent.tests], ['ticket@3', 'future', ['T1']])
	copyFileSync(join(root, 'test/e2e/delegate-host.mjs'), join(bin, 'claude'))
	chmodSync(join(bin, 'claude'), 0o755)
	const permanentEnv = {
		...runtime,
		PATH: `${bin}${delimiter}${runtime.PATH}`,
		CHECKMATE_HARNESS: 'claude',
		QA_STAGE: 'permanent',
		QA_APP_URL: app.baseUrl,
	}
	const executed = await qa(workspace, permanentEnv, 'execute', 'permanent-1', '--allow', 'Read', '--allow', 'Bash')
	assert.equal(executed.code, 0, executed.output)
	const result = await run(['run', 'show', 'permanent-1'])
	assert.deepEqual(
		[result.build, result.tests[0].title, result.tests[0].outcome, result.request.permanent.reference],
		['future', 'Quote', 'passed', 'ticket@3']
	)
	assert.equal((await run(['query', 'SELECT count(*) AS n FROM explorations'])).rows[0].n, before.rows[0].n)
})

test('Request setup and plan as QA work and verify the record — the reply of a worker stands in for a save.', async ({
	t,
}) => {
	const workspace = directory(t)
	const { chmodSync, copyFileSync, mkdirSync } = await import('node:fs')
	const { delimiter } = await import('node:path')
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	copyFileSync(join(root, 'test/e2e/delegate-host.mjs'), join(bin, 'claude'))
	chmodSync(join(bin, 'claude'), 0o755)
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240.\n')
	const env = {
		...process.env,
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'claude',
		QA_STAGE: 'setup',
		QA_LIE: '0',
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const noTarget = await command(
		workspace,
		env,
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md'
	)
	assert.equal(noTarget.code, 1, noTarget.output)
	assert.match(noTarget.output, /Unknown target profile: shop@1/)
	assert.match(noTarget.output, /checkmate setup --url <url>/)
	await ok(
		'target',
		'open',
		'shop',
		'--entry-point',
		'web:url:Shop HTTP API.',
		'--capabilities',
		'http',
		'--operations',
		'read_catalog'
	)
	const setup = await ok('qa', 'setup', 'shop', '--wait', '60')
	assert.deepEqual([setup.status, setup.type, setup.targetId, setup.revision], ['completed', 'qa.setup', 'shop', 1])
	await ok(
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md',
		'--mode',
		'plan'
	)
	env.QA_STAGE = 'plan'
	env.QA_LIE = '1'
	const liar = await qa(workspace, env, 'plan', 'ticket', '--build', 'b1')
	assert.equal(liar.code, 1, liar.output)
	assert.deepEqual([liar.body.status, liar.body.cause], ['operational_error', 'refused'], liar.output)
	assert.match(liar.output, /No plan save for ticket is recorded under work/)
	assert.equal((await ok('query', 'SELECT count(*) AS n FROM plan_revisions')).rows[0].n, 0)
	const unplanned = await ok('status', 'ticket')
	assert.equal(unplanned.revision, null)
	assert.deepEqual([unplanned.state, unplanned.waitsOn], ['needs_plan', 'qa'])
	assert.match(unplanned.why.join('\n'), /is in plan mode and has no plan yet/)
	assert.ok(
		unplanned.next.some((line: string) => /qa plan ticket --build/.test(line)),
		unplanned.next.join('\n')
	)
	// The check reads the operations of the work, not the actor: a save under another actor counts.
	env.QA_LIE = 'actor'
	const plan = await qa(workspace, env, 'plan', 'ticket', '--build', 'b1')
	assert.equal(plan.body.status, 'completed', plan.output)
	assert.deepEqual(
		[plan.body.planId, plan.body.revision, plan.body.build, plan.body.instance],
		['ticket', 1, 'b1', 'local']
	)
	const records = await ok(
		'query',
		"SELECT o.command, o.actor, o.status, o.work_id, w.type FROM operations o JOIN work w ON w.work_id = o.work_id WHERE o.command IN ('target save', 'plan save') ORDER BY o.rowid"
	)
	assert.deepEqual(
		records.rows.map((row: Record<string, string>) => [row.command, row.actor, row.status, row.type]),
		[
			['target save', 'claude:qa.setup', 'completed', 'qa.setup'],
			['plan save', 'impostor', 'completed', 'qa.plan'],
		]
	)
	assert.equal(records.rows[1].work_id, plan.body.workId)
})

test('Stop only one tester and keep the others running — sibling workers killed.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The checkout responds.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, { tester: '!sleep' }, 'pi')
	const env = { ...process.env, ...host.env, CHECKMATE_ACTOR: 'oracle', CHECKMATE_HARNESS: 'pi' }
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const started = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--level',
		'smoke',
		'--explorers',
		'2',
		'--allow',
		'Read'
	)
	const calls: Array<{ role: string; pid: number; work: string }> = []
	const deadline = Date.now() + 10000
	while (calls.filter((call) => call.role === 'tester').length < 2 && Date.now() < deadline) {
		calls.push(...host.called())
		await new Promise((resolve) => setTimeout(resolve, 50))
	}
	const testers = calls.filter((call) => call.role === 'tester')
	assert.equal(testers.length, 2, 'Both controlled testers must start.')
	const one = testers.find((item) => item.work.endsWith('/a1'))!
	const two = testers.find((item) => item.work.endsWith('/a2'))!
	assert.ok(one && two)
	const alive = (pid: number) => {
		try {
			process.kill(pid, 0)
			return true
		} catch {
			return false
		}
	}
	await ok('explore', 'stop', started.explorationId, '--explorer', 'a1', '--reason', 'Stop only the first tester.')
	assert.equal(alive(one.pid), false)
	assert.equal(alive(two.pid), true)
	const status = await ok('explore', 'status', started.explorationId)
	assert.equal(status.state, 'testing')
	assert.equal(status.explorers.find((item: { explorer: string }) => item.explorer === 'a1').ended, 'stopped')
	await ok('explore', 'stop', started.explorationId, '--explorer', 'a2', '--reason', 'Finish the test.')
	assert.equal(alive(two.pid), false)
	const stopped = await command(workspace, env, 'explore', 'wait', started.explorationId, '--timeout', '60')
	assert.equal(stopped.code, 1, stopped.output)
	assert.equal(stopped.body.state, 'stopped')
})

test('Show a safe provider failure and retained partial usage — secret visible or usage silently zero.', async ({
	t,
}) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The checkout responds.\n')
	const app = await fixture()
	t.after(() => app.close())
	const host = fakeClaude(t, { explorer: '!pi-auth' }, 'pi')
	const clock = join(workspace, 'clock.cjs')
	writeFileSync(
		clock,
		`if (process.argv.includes('work') && process.argv.includes('run')) { const original = global.setTimeout; global.setTimeout = (fn, delay, ...args) => original(fn, delay === 60000 ? 4000 : delay, ...args) }`
	)
	const env = {
		...process.env,
		...host.env,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		NODE_OPTIONS: `--require=${clock}`,
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const failed = await ok(
		'test',
		'cart',
		'--url',
		app.baseUrl,
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--level',
		'smoke',
		'--allow',
		'Read'
	)
	const error = await command(workspace, env, 'explore', 'wait', failed.explorationId, '--timeout', '60')
	assert.equal(error.code, 1, error.output)
	assert.equal(error.body.state, 'failed')
	assert.match(error.output, /API key|authentication|log in/i)
	assert.doesNotMatch(error.output, /fixture-secret/)
	host.reply({
		rules: [{ text: 'The checkout responds.', source: 'ticket.md', area: 'Checkout' }],
		tester: '!partial-sleep',
		recorder: [{ kind: 'note', text: 'Partial session recorded.' }],
	})
	const retry = await ok('test', 'cart', '--build', 'b2', '--level', 'smoke', '--timeout', '60', '--allow', 'Read')
	assert.equal((await ok('explore', 'wait', retry.explorationId, '--timeout', '60')).state, 'completed')
	const events = await ok(
		'query',
		`SELECT detail FROM exploration_events WHERE exploration_id = '${retry.explorationId}' AND step = 'end'`
	)
	const detail = JSON.parse(events.rows[0].detail)
	assert.deepEqual([detail.costUsd, detail.costPartial], [0.125, true])
	assert.ok(detail.observedModels.includes('fixture/partial'))
})

test('Run ready tests and report blocked tests — partial execution misreported complete.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240. The refund rule needs a decision.\n')
	const app = await fixture()
	t.after(() => app.close())
	app.fix()
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	const ok = async (args: string[], value?: object) => {
		const result = await inputCommand(workspace, env, value ? JSON.stringify(value) : '', ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok([
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
	])
	await ok([
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the ticket.',
		'--source',
		'ticket.md',
	])
	const common = { capability: 'http', operations: ['read_catalog'], dependsOn: [], preconditions: [] }
	const compound = await inputCommand(
		workspace,
		env,
		JSON.stringify({
			requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' }],
			tests: [
				{
					...common,
					id: 'T1',
					title: 'Quote',
					requirementIds: ['R1'],
					action: 'Read the quote.',
					assertions: [
						{ id: 'A1', check: 'The quote is 240 and the refund is 30 days.', checkKind: 'deterministic' },
					],
				},
			],
			gaps: [],
		}),
		'plan',
		'save',
		'ticket'
	)
	assert.equal(compound.code, 1, compound.output)
	assert.match(compound.output, /checks more than one value/)
	await ok(['plan', 'save', 'ticket'], {
		requirements: [
			{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' },
			{ id: 'R2', text: 'Refund eligibility is specified.', source: 'ticket.md' },
		],
		tests: [
			{
				...common,
				id: 'T1',
				title: 'Quote',
				requirementIds: ['R1'],
				action: 'Read the quote.',
				assertions: [
					{
						id: 'A1',
						check: 'The quote is 240.',
						checkKind: 'deterministic',
						observe: 'the value stated by the check',
						expected: '240',
					},
				],
			},
			{
				...common,
				id: 'T2',
				title: 'Refund',
				requirementIds: ['R2'],
				action: 'Check the refund.',
				assertions: [],
			},
		],
		gaps: [
			{
				id: 'G1',
				severity: 'blocking',
				status: 'open',
				requirementIds: ['R2'],
				testIds: ['T2'],
				question: 'Which refunds qualify?',
				consequence: 'The result is unknown.',
				decisionId: null,
			},
		],
	})
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run the ready rule.'])
	const started = await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'b1', '--partial', 'ready_only'])
	assert.deepEqual(started.tests, ['T1'])
	assert.deepEqual(started.leftOut, [{ testId: 'T2', reason: 'blocked by G1' }])
	const quote = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
	assert.equal(quote.totalPLN, 240)
	const bareError = await inputCommand(
		workspace,
		env,
		'',
		'run',
		'close',
		'run-1',
		'T1',
		'--outcome',
		'error',
		'--reason',
		'Browser did not open the page'
	)
	assert.equal(bareError.code, 1, bareError.output)
	assert.match(bareError.output, /needs the output of the failed tool/)
	const giveUp = await inputCommand(
		workspace,
		env,
		'',
		'run',
		'finish',
		'run-1',
		'--completion',
		'operational_error',
		'--cleanup',
		'not_applicable',
		'--cleanup-reason',
		'No test ran.'
	)
	assert.equal(giveUp.code, 1, giveUp.output)
	assert.match(giveUp.output, /Selected tests are not closed: T1/)
	const checked = await inputCommand(
		workspace,
		env,
		JSON.stringify(quote),
		'run',
		'check',
		'run-1',
		'T1',
		'A1',
		'--observed',
		String(quote.totalPLN),
		'--evidence',
		'-'
	)
	assert.equal(checked.code, 0, checked.output)
	await ok(['run', 'close', 'run-1', 'T1'])
	await ok([
		'run',
		'finish',
		'run-1',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	const rows = await ok(['query', "SELECT body FROM results WHERE run_id = 'run-1'"])
	const result = JSON.parse(rows.rows[0].body)
	assert.deepEqual(
		result.tests.map((item: { testId: string; outcome: string }) => [item.testId, item.outcome]),
		[
			['T1', 'passed'],
			['T2', 'not_run'],
		]
	)
	assert.equal(result.coverage.status, 'partial')
})

test('Discover the packaged Claude plugin and invoke its entry — broken plugin distribution.', async ({ t }) => {
	const workspace = directory(t)
	const plugin = join(project, 'node_modules/@xoxoai/checkmate/plugin')
	const manifest = JSON.parse(readFileSync(join(plugin, '.claude-plugin/plugin.json'), 'utf8'))
	assert.equal(manifest.name, 'checkmate')
	const entry = join(plugin, 'dist/checkmate.js')
	// The tester inherits the host tools. The clerk only reads a task and writes an answer.
	assert.doesNotMatch(readFileSync(join(plugin, 'agents/tester.md'), 'utf8'), /^tools:/m)
	assert.match(
		readFileSync(join(plugin, 'agents/tester.md'), 'utf8'),
		/^disallowedTools: mcp__plugin_checkmate_actions__\*$/m
	)
	assert.match(readFileSync(join(plugin, 'agents/clerk.md'), 'utf8'), /^tools: Read, Write$/m)
	// The host records a finished tester only with the tool that the test skill names.
	const { toolName } = await import('../../plugin/src/tool-names.ts')
	assert.ok(
		readFileSync(join(plugin, 'skills/test/SKILL.md'), 'utf8').includes(`\`${toolName('tester_step_done')}\``)
	)
	// Every tool that a shipped skill names is a tool of the packaged action server.
	const actions = JSON.parse(readFileSync(join(plugin, 'contracts/actions.schema.json'), 'utf8'))
	const tools = new Set(
		Object.keys(actions.properties).map((name) => toolName(name as Parameters<typeof toolName>[0]))
	)
	assert.deepEqual(readdirSync(join(plugin, 'skills')).sort(), ['execute', 'report', 'setup', 'status', 'test', 'ui'])
	for (const brief of ['qa-plan.md', 'qa-revise.md']) assert.ok(existsSync(join(plugin, 'references', brief)), brief)
	const skills = ['execute', 'setup', 'status', 'test'].map((name) => join(plugin, 'skills', name, 'SKILL.md'))
	for (const file of [...skills, join(plugin, 'pi/skills/checkmate/SKILL.md')])
		for (const [name] of readFileSync(file, 'utf8').matchAll(/checkmate_\w+/g))
			assert.ok(tools.has(name), `${file}: ${name}`)
	assert.match(
		execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' }),
		new RegExp(`^${manifest.version} build [0-9a-f]{12}\n`)
	)
	const packageManifest = JSON.parse(
		readFileSync(join(project, 'node_modules/@xoxoai/checkmate/package.json'), 'utf8')
	)
	assert.match(
		execFileSync(process.execPath, [binary, '--version'], { encoding: 'utf8' }),
		new RegExp(`^${packageManifest.version} build [0-9a-f]{12}\n`)
	)
	assert.equal(manifest.version, packageManifest.version)
	assert.match(
		execFileSync(process.execPath, [entry, '--help'], { encoding: 'utf8' }),
		/checkmate qa execute <runId>/
	)
	const nested = await invoke(entry, workspace, { ...process.env, CHECKMATE_ACTOR: 'claude:qa.execute' }, '', [
		'qa',
		'execute',
		'run-1',
	])
	assert.equal(nested.code, 1)
	assert.match(nested.output, /A worker cannot request QA work/)
	const output = execFileSync(process.execPath, [entry, 'init', '--json'], { cwd: workspace, encoding: 'utf8' })
	assert.equal(JSON.parse(output).status, 'completed')
	assert(existsSync(join(workspace, '.checkmate/checkmate.db')))
	const list = execFileSync(process.execPath, [entry, 'plan', 'list', '--json'], { cwd: workspace, encoding: 'utf8' })
	assert.deepEqual(JSON.parse(list).plans, [])
})

// The person confirms a proposal of a chat turn in the review UI, and waits for the result of its command.
async function confirmProposal(
	base: string,
	workspace: string,
	env: NodeJS.ProcessEnv,
	csrf: string,
	requestId: string,
	proposalId: string
) {
	const response = await fetch(new URL(`/requests/${requestId}/proposals/${proposalId}/confirm`, base), {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', origin: new URL(base).origin },
		body: new URLSearchParams({ actor: 'oracle', csrf }),
		redirect: 'manual',
	})
	assert.equal(response.status, 303, await response.text())
	for (let attempt = 0; attempt < 300; attempt++) {
		const rows = (
			await command(
				workspace,
				env,
				'query',
				`SELECT status, detail FROM request_events WHERE request_id = '${requestId}' AND step = 'proposal-result' AND detail ->> '$.id' = '${proposalId}'`
			)
		).body.rows as Array<{ status: string; detail: string }>
		if (rows.length) return rows[0]
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
	throw Error(`${proposalId} of ${requestId} has no result`)
}

// The latest chat turn when it has the state, else after a wait.
async function latestTurn(workspace: string, env: NodeJS.ProcessEnv, state: string) {
	for (let attempt = 0; attempt < 200; attempt++) {
		const latest = (await turnStates(workspace, env)).at(-1)
		if (latest?.state === state) return latest
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
	throw Error(`The latest chat turn did not reach ${state}`)
}

test('Execute a plan chat through the packaged UI — a begun run must reach its worker.', async ({ t }) => {
	const workspace = directory(t)
	mkdirSync(join(workspace, '.checkmate'))
	writeFileSync(
		join(workspace, '.checkmate/checkmate.db'),
		gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-plan.db.gz')))
	)
	const app = await fixture()
	t.after(() => app.close())
	app.fix()
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	writeFileSync(
		join(bin, 'claude'),
		`#!/usr/bin/env node
const { execFileSync } = require('node:child_process')
const { readFileSync } = require('node:fs')
const args = process.argv.slice(2)
const plugin = args[args.indexOf('--plugin-dir') + 1]
const cli = plugin + '/dist/checkmate.js'
const run = (args, input) => execFileSync(process.execPath, [cli, ...args], {input, encoding:'utf8'})
const input = readFileSync(0, 'utf8')
if (args.includes('stream-json')) {
  require('node:fs').appendFileSync('chat-args.jsonl', JSON.stringify(args) + '\\n')
  const instructions = args[args.indexOf('--append-system-prompt') + 1]
  if (!input.includes('execute the fixture run') || !instructions.includes('When the person asks you to run or retest stored tests')) throw Error('Wrong request or workflow')
  // A proposal acts on records that exist, so qa execute waits for a turn after the run begins.
  let begun = true
  try { run(['run','show','ui-run']) } catch { begun = false }
  if (begun) run(['qa','execute','ui-run','--wait','60'])
  else run(['run','begin','ui-run','ticket@1','--build','fixed','--instance','local','--tests','T1'])
  console.log(JSON.stringify({type:'result',subtype:'success',is_error:false,result:'Run finished.',session_id:'fixture',duration_ms:1}))
} else {
  fetch(process.env.QA_APP_URL + '/quote?promotion=true&loyalty=true').then(r => r.json()).then(quote => {
    if (quote.totalPLN !== 240 || !input.includes('ui-run')) throw Error('Wrong build or run')
    run(['run','check','ui-run','T1','A1','--observed','240','--evidence','-'], JSON.stringify(quote))
    run(['run','close','ui-run','T1'])
    console.log(JSON.stringify({type:'result',subtype:'success',structured_output:{status:'completed',subject:'ui-run',reasons:[]}}))
  }).catch(e => { console.error(e); process.exitCode = 1 })
}
`,
		{ mode: 0o755 }
	)
	const { delimiter } = await import('node:path')
	const env = {
		...process.env,
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'claude',
		QA_APP_URL: app.baseUrl,
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok('target', 'instance', 'add', 'shop', 'local', '--entry', `web=${app.baseUrl}`)
	await ok('plan', 'approve', 'ticket@1', '--rationale', 'Run the rule.')
	const ui = spawn(process.execPath, [binary, 'ui', '--port', '0', '--json'], { cwd: workspace, env })
	t.after(() => ui.kill('SIGTERM'))
	const [data] = (await once(ui.stdout, 'data')) as [Buffer]
	const url = JSON.parse(data.toString()).url as string
	const page = await (await fetch(new URL('/plans/ticket', url))).text()
	const csrf = /name="csrf" value="([^"]+)"/.exec(page)?.[1]
	assert(csrf, 'Plan page did not expose a CSRF token')
	const ask = async () => {
		const response = await fetch(new URL('/plans/ticket/chats', url), {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', origin: new URL(url).origin },
			body: new URLSearchParams({
				actor: 'oracle',
				text: 'Please execute the fixture run.',
				harness: 'claude',
				csrf,
			}),
			redirect: 'manual',
		})
		assert.equal(response.status, 303)
		return latestTurn(workspace, env, 'answered')
	}
	// The assistant proposes the run start. After the person confirms it, the next turn proposes the execution.
	const asked = await ask()
	const begun = await confirmProposal(url, workspace, env, csrf, asked.id, 'P1')
	assert.equal(begun.status, 'completed', begun.detail)
	const again = await ask()
	assert.notEqual(again.id, asked.id)
	const executed = await confirmProposal(url, workspace, env, csrf, again.id, 'P1')
	assert.equal(executed.status, 'completed', executed.detail)
	let result
	for (let attempt = 0; attempt < 100; attempt++) {
		const rows = await ok('query', "SELECT body FROM results WHERE run_id='ui-run'")
		if (rows.rows.length) {
			result = JSON.parse(rows.rows[0].body)
			break
		}
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
	assert(result, 'UI chat did not produce a result')
	assert.equal(result.tests[0].outcome, 'passed')
	assert.equal((await ok('run', 'show', 'ui-run')).build, 'fixed')
	const calls: string[][] = readFileSync(join(workspace, 'chat-args.jsonl'), 'utf8')
		.trim()
		.split('\n')
		.map((line) => JSON.parse(line))
	const chatArgs = calls.find((args) => args.includes('--allowedTools')) ?? []
	const allowed: string[] = chatArgs.flatMap((arg, index) => (chatArgs[index - 1] === '--allowedTools' ? [arg] : []))
	assert(
		allowed.some((rule) => /^Bash\(node ".*checkmate\.js" plan show:\*\)$/.test(rule)),
		'Chat must allow exact read commands'
	)
	assert(
		allowed.some((rule) => /^Bash\(node ".*checkmate\.js" gap answer:\*\)$/.test(rule)),
		'Chat must allow the gap answer write'
	)
	assert(
		allowed.some((rule) => /^Bash\(node '.*checkmate\.js' plan show:\*\)$/.test(rule)),
		'Chat must allow the single-quoted form the model uses'
	)
	assert(
		allowed.some((rule) => /^Bash\(node ".*checkmate\.js" run begin:\*\)$/.test(rule)),
		'Chat must allow a run start, which writes only a proposal'
	)
	assert.deepEqual(
		(await ok('query', "SELECT actor, work_id FROM operations WHERE command='run begin' AND status='completed'"))
			.rows,
		[{ actor: 'oracle', work_id: null }]
	)
	assert.deepEqual(
		(await ok('query', "SELECT actor FROM operations WHERE command='run check' AND status='completed'")).rows,
		[{ actor: 'claude:qa.execute' }]
	)
	assert.equal((await ok('query', 'SELECT count(*) AS n FROM runs')).rows[0].n, 1)
	writeFileSync(
		join(bin, 'pi'),
		`#!/usr/bin/env node
const { appendFileSync } = require('node:fs')
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const message = JSON.parse(line)
  if (message.type === 'prompt') appendFileSync('unexpected-prompt', 'prompted')
  console.log(JSON.stringify({type:'response',id:message.id,command:message.type,success:true,data:{commands:[]}}))
})
`,
		{ mode: 0o755 }
	)
	const refused = await fetch(new URL('/plans/ticket/chats', url), {
		method: 'POST',
		headers: { 'content-type': 'application/x-www-form-urlencoded', origin: new URL(url).origin },
		body: new URLSearchParams({ actor: 'oracle', text: 'Do not run without a gate.', harness: 'pi', csrf }),
		redirect: 'manual',
	})
	assert.equal(refused.status, 303)
	let gate = ''
	for (let attempt = 0; attempt < 100; attempt++) {
		const events = await ok('query', "SELECT detail FROM work_events WHERE step = 'failed' ORDER BY rowid")
		gate = JSON.stringify(events.rows)
		if (gate.includes('Pi did not load the permission gate')) break
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
	assert.match(gate, /Pi did not load the permission gate/)
	assert.equal(existsSync(join(workspace, 'unexpected-prompt')), false)
	assert.equal((await ok('query', 'SELECT count(*) AS n FROM runs')).rows[0].n, 1)
	ui.kill('SIGTERM')
	await once(ui, 'close')

	const piWorkspace = directory(t)
	mkdirSync(join(piWorkspace, '.checkmate'))
	writeFileSync(
		join(piWorkspace, '.checkmate/checkmate.db'),
		gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-plan.db.gz')))
	)
	const installed = join(project, 'node_modules/@xoxoai/checkmate')
	const fullCli = join(installed, 'plugin/dist/checkmate.js')
	assert.match(execFileSync(process.execPath, [fullCli, '--help'], { encoding: 'utf8' }), /checkmate qa execute/)
	const realPi = execFileSync('which', ['pi'], { encoding: 'utf8' }).trim()
	const piHome = directory(t)
	const agent = join(piHome, 'agent')
	mkdirSync(agent)
	const providerRequests: Array<{ body: Record<string, unknown>; ui: boolean; kind: string }> = []
	const providerErrors: string[] = []
	let uiSetupToolCalls = 0
	let uiExecutionStep = 0
	let workerStep = 0
	let uiCliPath = ''
	const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
	const workerScript = `
import { execFileSync } from 'node:child_process'
const cli = ${JSON.stringify(fullCli)}
const response = await fetch(${JSON.stringify(`${app.baseUrl}/quote?promotion=true&loyalty=true`)})
const quote = await response.json()
if (response.status !== 200 || quote.totalPLN !== 240) throw Error('The fixed loopback build did not return 240 PLN.')
const invoke = (args, input = '') => execFileSync(process.execPath, [cli, ...args], { input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'] })
invoke(['run', 'check', 'pi-ui-run', 'T1', 'A1', '--observed', String(quote.totalPLN), '--evidence', '-'], JSON.stringify({ status: response.status, quote }))
invoke(['run', 'close', 'pi-ui-run', 'T1'])
`
	const workerCommand = `node --input-type=module -e ${shell(workerScript)}`
	const provider = createServer(async (req, res) => {
		let data = ''
		for await (const part of req) data += part
		try {
			const body = JSON.parse(data) as Record<string, unknown>
			const messages = Array.isArray(body.messages) ? body.messages : []
			const requestText = JSON.stringify(messages)
			const ui = requestText.includes('This conversation comes from the Checkmate web UI.')
			const worker = !ui && requestText.includes('Run: pi-ui-run.')
			const lastUserText = JSON.stringify(
				messages.filter((message: Record<string, unknown>) => message.role === 'user').at(-1)?.content ?? ''
			)
			providerRequests.push({ body, ui, kind: worker ? 'worker' : ui ? 'ui' : 'other' })
			let delta: Record<string, unknown>
			let finishReason: string
			if (ui && lastUserText.includes('Check setup only. Do not run QA or start a test.')) {
				if (
					!requestText.includes(
						'When the person asks only for setup or a reachability check, stop after setup.'
					)
				)
					throw Error('The UI Pi prompt omitted the setup-only instruction.')
				delta = { content: 'Setup is ready. I did not start QA.' }
				finishReason = 'stop'
			} else if (ui && lastUserText.includes('Please execute the fixture run.')) {
				if (
					!requestText.includes(
						'When the person asks you to run or retest stored tests, propose each step that the run needs.'
					)
				)
					throw Error('The UI Pi prompt omitted the run handoff instruction.')
				const cliPath = /node '([^']+)' <command>/.exec(requestText)?.[1]
				if (!cliPath || !existsSync(cliPath))
					throw Error('The UI Pi prompt did not name its installed CLI path.')
				assert.match(
					execFileSync(process.execPath, [cliPath, '--help'], { encoding: 'utf8' }),
					/checkmate qa execute/
				)
				uiCliPath = cliPath
				if (uiExecutionStep === 0) {
					uiExecutionStep++
					delta = {
						tool_calls: [
							{
								index: 0,
								id: 'ui-begin',
								type: 'function',
								function: {
									name: 'bash',
									arguments: JSON.stringify({
										command: `node ${shell(uiCliPath)} run begin pi-ui-run ticket@1 --build fixed --instance local --tests T1`,
									}),
								},
							},
						],
					}
					finishReason = 'tool_calls'
				} else if (uiExecutionStep === 1) {
					// A proposal acts on records that exist, so the execution waits for the next turn.
					uiExecutionStep++
					delta = { content: 'Confirm the run start, then ask me again.' }
					finishReason = 'stop'
				} else if (uiExecutionStep === 2) {
					uiExecutionStep++
					delta = {
						tool_calls: [
							{
								index: 0,
								id: 'ui-execute',
								type: 'function',
								function: {
									name: 'bash',
									arguments: JSON.stringify({
										command: `node ${shell(uiCliPath)} qa execute pi-ui-run --wait 60`,
									}),
								},
							},
						],
					}
					finishReason = 'tool_calls'
				} else {
					uiExecutionStep++
					delta = { content: 'The fixture run finished. Its recorded evidence is ready for review.' }
					finishReason = 'stop'
				}
			} else if (worker) {
				if (workerStep === 0) {
					workerStep++
					delta = {
						tool_calls: [
							{
								index: 0,
								id: 'worker-run',
								type: 'function',
								function: { name: 'bash', arguments: JSON.stringify({ command: workerCommand }) },
							},
						],
					}
					finishReason = 'tool_calls'
				} else {
					workerStep++
					delta = { content: JSON.stringify({ status: 'completed', subject: 'pi-ui-run', reasons: [] }) }
					finishReason = 'stop'
				}
			} else {
				throw Error(`Unexpected local provider request: ${requestText.slice(-500)}`)
			}
			if (
				ui &&
				lastUserText.includes('Check setup only. Do not run QA or start a test.') &&
				Array.isArray(delta.tool_calls)
			)
				uiSetupToolCalls += delta.tool_calls.length
			res.writeHead(200, { 'content-type': 'text/event-stream' })
			res.write(
				`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
			)
			res.write(
				`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\n`
			)
			res.end('data: [DONE]\n\n')
		} catch (error) {
			providerErrors.push((error as Error).message)
			res.writeHead(500)
			res.end((error as Error).message)
		}
	})
	provider.listen(0, '127.0.0.1')
	await once(provider, 'listening')
	t.after(() => provider.close())
	const providerAddress = provider.address()
	assert(providerAddress && typeof providerAddress !== 'string')
	writeFileSync(
		join(agent, 'models.json'),
		JSON.stringify({
			providers: {
				localfixture: {
					baseUrl: `http://127.0.0.1:${providerAddress.port}/v1`,
					api: 'openai-completions',
					apiKey: 'fixture',
					models: [{ id: 'fixture' }],
				},
			},
		})
	)
	const piEnv = {
		...process.env,
		HOME: piHome,
		PI_CODING_AGENT_DIR: agent,
		PI_OFFLINE: '1',
		PI_TELEMETRY: '0',
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		CHECKMATE_PI_MODEL: 'localfixture/fixture',
		QA_APP_URL: app.baseUrl,
	}
	execFileSync(realPi, ['install', installed, '--local', '--approve'], {
		cwd: piWorkspace,
		env: piEnv,
		timeout: 30000,
	})
	const okPi = async (...args: string[]) => {
		const result = await command(piWorkspace, piEnv, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await okPi('target', 'instance', 'add', 'shop', 'local', '--entry', `web=${app.baseUrl}`)
	await okPi('plan', 'approve', 'ticket@1', '--rationale', 'Run the fixture rule.')
	const piUi = spawn(process.execPath, [binary, 'ui', '--port', '0', '--json'], { cwd: piWorkspace, env: piEnv })
	t.after(() => piUi.kill('SIGTERM'))
	const [piData] = (await once(piUi.stdout, 'data')) as [Buffer]
	const piUrl = JSON.parse(piData.toString()).url as string
	const piPage = await (await fetch(new URL('/plans/ticket', piUrl))).text()
	const piCsrf = /name="csrf" value="([^"]+)"/.exec(piPage)?.[1]
	assert(piCsrf, 'Pi UI plan page did not expose a CSRF token')
	const postChat = async (path: URL, text: string) => {
		const response = await fetch(path, {
			method: 'POST',
			headers: { 'content-type': 'application/x-www-form-urlencoded', origin: new URL(piUrl).origin },
			body: new URLSearchParams({
				actor: 'oracle',
				text,
				harness: 'pi',
				model: 'localfixture/fixture',
				csrf: piCsrf,
			}),
			redirect: 'manual',
		})
		assert.equal(response.status, 303, await response.text())
		return new URL(response.headers.get('location')!, piUrl)
	}
	const setupChat = await postChat(
		new URL('/plans/ticket/chats', piUrl),
		'Check setup only. Do not run QA or start a test.'
	)
	const piQuery = async (sql: string) => okPi('query', sql)
	const waitForRequestState = async (state: string) => {
		for (let attempt = 0; attempt < 100; attempt++) {
			const latest = (await turnStates(piWorkspace, piEnv)).at(-1)
			if (latest?.state === state) return latest.id
			await new Promise((resolve) => setTimeout(resolve, 100))
		}
		const events = await piQuery('SELECT request_id, step, status, detail FROM request_events ORDER BY rowid')
		const runs = await piQuery('SELECT run_id, application_build FROM runs')
		const operations = await piQuery(
			"SELECT command, actor, arguments, status FROM operations WHERE command IN ('run begin', 'run check', 'run finish', 'qa execute', 'request permit') ORDER BY rowid"
		)
		throw Error(
			`Pi UI chat did not reach state ${state}. Provider errors: ${providerErrors.join('; ')}; execution=${JSON.stringify({ uiExecutionStep, workerStep, requests: providerRequests.map((item) => ({ kind: item.kind, tail: JSON.stringify(item.body.messages).slice(-500) })), events: events.rows, runs: runs.rows, operations: operations.rows })}`
		)
	}
	const setupRequestId = await waitForRequestState('answered')
	assert.equal(uiSetupToolCalls, 0)
	assert.equal((await piQuery('SELECT count(*) AS n FROM runs')).rows[0].n, 0)
	assert.equal(workerStep, 0)
	assert.equal(providerRequests.filter((item) => item.kind === 'worker').length, 0)
	assert.equal((await piQuery("SELECT count(*) AS n FROM operations WHERE command='qa execute'")).rows[0].n, 0)
	const chatId = setupChat.searchParams.get('chat')
	assert(chatId, setupChat.href)
	const executionChat = await postChat(
		new URL(`/plans/ticket/chats/${chatId}/turns`, piUrl),
		'Please execute the fixture run.'
	)
	assert.equal(executionChat.searchParams.get('chat'), chatId)
	// Pi runs the run start, and in the next turn the execution, with no permission prompt. Each writes only a
	// proposal.
	const piRequestId = await waitForRequestState('answered')
	assert.notEqual(piRequestId, setupRequestId)
	assert.equal((await piQuery('SELECT count(*) AS n FROM runs')).rows[0].n, 0)
	const piBegun = await confirmProposal(piUrl, piWorkspace, piEnv, piCsrf, piRequestId, 'P1')
	assert.equal(piBegun.status, 'completed', piBegun.detail)
	await postChat(new URL(`/plans/ticket/chats/${chatId}/turns`, piUrl), 'Please execute the fixture run.')
	const piExecuteId = await waitForRequestState('answered')
	assert.notEqual(piExecuteId, piRequestId)
	const piExecuted = await confirmProposal(piUrl, piWorkspace, piEnv, piCsrf, piExecuteId, 'P1')
	assert.equal(piExecuted.status, 'completed', piExecuted.detail)
	let piResult
	for (let attempt = 0; attempt < 200; attempt++) {
		const results = await piQuery("SELECT body FROM results WHERE run_id='pi-ui-run'")
		if (results.rows.length) {
			piResult = JSON.parse(results.rows[0].body)
			break
		}
		await new Promise((resolve) => setTimeout(resolve, 100))
	}
	assert(piResult, `Pi UI did not finish the run. Provider errors: ${providerErrors.join('; ')}`)
	assert.equal(piResult.tests[0].outcome, 'passed')
	assert.equal(piResult.tests[0].assertions[0].result, 'passed')
	assert.equal((await okPi('run', 'show', 'pi-ui-run')).build, 'fixed')
	const proof = await piQuery(
		"SELECT test_id, assertion_id, CAST(blobs.bytes AS TEXT) AS contents FROM evidence JOIN blobs USING (sha256) WHERE run_id='pi-ui-run'"
	)
	assert.equal(proof.rows.length, 1)
	assert.deepEqual([proof.rows[0].test_id, proof.rows[0].assertion_id], ['T1', 'A1'])
	assert.match(proof.rows[0].contents, /240/)
	assert.equal(workerStep, 3)
	assert.equal(uiExecutionStep, 4)
	assert.equal((await piQuery('SELECT count(*) AS n FROM runs')).rows[0].n, 1)
	const runOps = (
		await piQuery(
			"SELECT command, actor FROM operations WHERE json_extract(arguments, '$.runId')='pi-ui-run' AND command IN ('run begin', 'run check', 'run close', 'run finish') ORDER BY rowid"
		)
	).rows
	assert.deepEqual(runOps, [
		{ command: 'run begin', actor: 'oracle' },
		{ command: 'run check', actor: 'pi:qa.execute' },
		{ command: 'run close', actor: 'pi:qa.execute' },
	])
	// The finish of the work finishes the run. The worker does not.
	assert.deepEqual(
		(
			await piQuery(
				"SELECT o.command FROM results r JOIN operations o ON o.id = r.operation_id WHERE r.run_id='pi-ui-run'"
			)
		).rows,
		[{ command: 'work finish' }]
	)
	assert.equal((await piQuery("SELECT count(*) AS n FROM operations WHERE command='request permit'")).rows[0].n, 0)
	assert.equal(
		(
			await piQuery(
				"SELECT o.actor FROM results r JOIN operations o ON o.id = r.operation_id WHERE r.run_id='pi-ui-run'"
			)
		).rows[0].actor,
		'pi:qa.execute'
	)
	assert.match(JSON.stringify(piResult), /240/)
	assert.ok(providerRequests.every((item) => item.body.model === 'fixture'))
	assert.equal(providerRequests.filter((item) => item.ui).length, 5)
	assert.equal(providerRequests.filter((item) => item.kind === 'worker').length, 3)
	assert.deepEqual(providerErrors, [])
	piUi.kill('SIGTERM')
	await once(piUi, 'close')
})

test('Execute a request through Pi RPC — a begun run must reach its worker.', async ({ t }) => {
	const workspace = directory(t)
	mkdirSync(join(workspace, '.checkmate'))
	writeFileSync(
		join(workspace, '.checkmate/checkmate.db'),
		gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-plan.db.gz')))
	)
	const app = await fixture()
	t.after(() => app.close())
	app.fix()
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	const realPi = execFileSync('which', ['pi'], { encoding: 'utf8' }).trim()
	writeFileSync(
		join(bin, 'pi'),
		`#!/usr/bin/env node
const { readFileSync, realpathSync } = require('node:fs')
const { pathToFileURL } = require('node:url')
const input = readFileSync(0, 'utf8')
if (!input.includes('pi-run')) throw Error('Wrong run')
async function main() {
  const { callActionTool } = await import(pathToFileURL(realpathSync(process.env.QA_CLI)))
  const role = process.env.CHECKMATE_TOOL_ROLE
  if (role === 'execute') {
    const call = async (name, fields) => {
      const receipt = await callActionTool('checkmate_' + name, { runId: 'pi-run', ...fields }, process.cwd(), process.env)
      if (receipt.status !== 'completed') throw Error(JSON.stringify(receipt))
      return receipt
    }
    const detail = await call('read_run', { includePlan: true })
    const response = await fetch(detail.instance.entries.web + '/quote?promotion=true&loyalty=true')
    const quote = await response.json()
    if (quote.totalPLN !== 240) throw Error('Wrong build')
    await call('record_check', { testId: 'T1', assertionId: 'A1', observed: String(quote.totalPLN), evidence: [{ text: JSON.stringify(quote) }] })
    await call('close_test', { testId: 'T1' })
  } else if (role !== 'probe') throw Error('Wrong role: ' + role)
  const result = JSON.stringify({status:'completed',subject:'pi-run',reasons:[]})
  console.log(JSON.stringify({type:'agent_end',messages:[{role:'assistant',stopReason:'stop',content:[{type:'text',text:result}]}]}))
}
main().catch(e => { console.error(e.message); process.exitCode = 1 })
`,
		{ mode: 0o755 }
	)
	const { delimiter } = await import('node:path')
	const home = directory(t)
	const agent = join(home, 'agent')
	mkdirSync(agent)
	const env = {
		...process.env,
		HOME: home,
		PI_CODING_AGENT_DIR: agent,
		PI_OFFLINE: '1',
		PI_TELEMETRY: '0',
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'pi',
		QA_APP_URL: app.baseUrl,
		QA_CLI: binary,
	}
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok('target', 'instance', 'add', 'shop', 'local', '--entry', `web=${app.baseUrl}`)
	await ok('plan', 'approve', 'ticket@1', '--rationale', 'Run the rule.')
	let calls = 0
	let sawGuidance = false
	const provider = createServer(async (req, res) => {
		let data = ''
		for await (const part of req) data += part
		const request = JSON.parse(data)
		calls++
		if (calls === 1)
			sawGuidance =
				data.includes('execute the fixture run') &&
				data.includes('You are the operator. You do not test.') &&
				request.tools.some(
					(tool: { function: { name: string } }) => tool.function.name === 'checkmate_request_work'
				) &&
				!request.tools.some(
					(tool: { function: { name: string } }) => tool.function.name === 'checkmate_record_check'
				)
		const action = [
			[
				'checkmate_begin_run',
				{ runId: 'pi-run', reference: 'ticket', build: 'fixed', instance: 'local', tests: ['T1'] },
			],
			['checkmate_request_work', { type: 'qa.execute', subject: 'pi-run' }],
		][calls - 1]
		const delta = action
			? {
					tool_calls: [
						{
							index: 0,
							id: `call_fixture_${calls}`,
							type: 'function',
							function: { name: action[0], arguments: JSON.stringify(action[1]) },
						},
					],
				}
			: { content: 'The run finished.' }
		res.writeHead(200, { 'content-type': 'text/event-stream' })
		res.write(
			`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`
		)
		res.write(
			`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: action ? 'tool_calls' : 'stop' }] })}\n\n`
		)
		res.end('data: [DONE]\n\n')
		void request
	})
	provider.listen(0, '127.0.0.1')
	await once(provider, 'listening')
	t.after(() => provider.close())
	const address = provider.address()
	assert(address && typeof address !== 'string')
	writeFileSync(
		join(agent, 'models.json'),
		JSON.stringify({
			providers: {
				localfixture: {
					baseUrl: `http://127.0.0.1:${address.port}/v1`,
					api: 'openai-completions',
					apiKey: 'fixture',
					models: [{ id: 'fixture' }],
				},
			},
		})
	)
	execFileSync(realPi, ['install', join(project, 'node_modules/@xoxoai/checkmate'), '--local', '--approve'], {
		cwd: workspace,
		env,
		timeout: 30000,
	})
	const child = spawn(
		realPi,
		['--mode', 'rpc', '--no-session', '--provider', 'localfixture', '--model', 'fixture', '--approve'],
		{ cwd: workspace, env, stdio: 'pipe' }
	)
	t.after(() => child.kill('SIGTERM'))
	const lines = createInterface({ input: child.stdout })
	const events: Record<string, unknown>[] = []
	lines.on('line', (line) => {
		try {
			events.push(JSON.parse(line))
		} catch {}
	})
	child.stdin.write(
		JSON.stringify({ id: 'prompt', type: 'prompt', message: '/checkmate please execute the fixture run' }) + '\n'
	)
	const deadline = Date.now() + 30000
	while (!events.some((event) => event.type === 'agent_end') && Date.now() < deadline)
		await new Promise((resolve) => setTimeout(resolve, 50))
	assert(
		events.some((event) => event.type === 'agent_end'),
		'Pi did not finish'
	)
	assert(sawGuidance, 'Pi did not receive the workflow skill')
	assert(calls >= 3, 'Pi did not return the tool result to the provider')
	const results = await ok('query', "SELECT body FROM results WHERE run_id='pi-run'")
	assert.equal(JSON.parse(results.rows[0].body).tests[0].outcome, 'passed')
	assert.equal((await ok('run', 'show', 'pi-run')).build, 'fixed')
	assert.deepEqual(
		(await ok('query', "SELECT actor FROM operations WHERE command='run check' AND status='completed'")).rows,
		[{ actor: 'pi:qa.execute' }]
	)
	assert.equal((await ok('query', 'SELECT count(*) AS n FROM runs')).rows[0].n, 1)
	child.stdin.end()
	await once(child, 'exit')
})

test('Install the Pi package and route a request — wrong skill, workspace, or harness.', async ({ t }) => {
	const workspace = directory(t)
	const home = directory(t)
	const agent = join(home, 'agent')
	mkdirSync(agent)
	let received: (value: unknown) => void = () => {}
	const request = new Promise<unknown>((resolve) => {
		received = resolve
	})
	const provider = createServer(async (req, res) => {
		let data = ''
		for await (const part of req) data += part
		received(JSON.parse(data))
		res.writeHead(200, { 'content-type': 'text/event-stream' })
		res.write(
			`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: { role: 'assistant', content: 'Done.' }, finish_reason: null }] })}\n\n`
		)
		res.write(
			`data: ${JSON.stringify({ id: 'fixture', object: 'chat.completion.chunk', model: 'fixture', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })}\n\n`
		)
		res.end('data: [DONE]\n\n')
	})
	provider.listen(0, '127.0.0.1')
	await once(provider, 'listening')
	t.after(() => provider.close())
	const address = provider.address()
	assert(address && typeof address !== 'string')
	writeFileSync(
		join(agent, 'models.json'),
		JSON.stringify({
			providers: {
				localfixture: {
					baseUrl: `http://127.0.0.1:${address.port}/v1`,
					api: 'openai-completions',
					apiKey: 'fixture',
					models: [{ id: 'fixture' }],
				},
			},
		})
	)
	const env = { ...process.env, HOME: home, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1', PI_TELEMETRY: '0' }
	const installed = join(project, 'node_modules/@xoxoai/checkmate')
	execFileSync('pi', ['install', installed, '--local', '--approve'], { cwd: workspace, env, timeout: 30000 })
	const child = spawn(
		'pi',
		['--mode', 'rpc', '--no-session', '--provider', 'localfixture', '--model', 'fixture', '--approve'],
		{ cwd: workspace, env, stdio: 'pipe' }
	)
	t.after(() => child.kill('SIGTERM'))
	const lines = createInterface({ input: child.stdout })
	const events: Record<string, unknown>[] = []
	lines.on('line', (line) => {
		try {
			events.push(JSON.parse(line))
		} catch {}
	})
	const wait = async (predicate: (event: Record<string, unknown>) => boolean) => {
		const deadline = Date.now() + 15000
		while (Date.now() < deadline) {
			const found = events.find(predicate)
			if (found) return found
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
		throw Error(`Pi did not respond: ${JSON.stringify(events)}`)
	}
	child.stdin.write(JSON.stringify({ id: 'commands', type: 'get_commands' }) + '\n')
	const commands = await wait((event) => event.id === 'commands')
	assert.equal(commands.success, true)
	assert.match(JSON.stringify(commands.data), /skill:checkmate/)
	child.stdin.write(
		JSON.stringify({ id: 'prompt', type: 'prompt', message: '/checkmate inspect the checkout fixture' }) + '\n'
	)
	assert.equal((await wait((event) => event.id === 'prompt')).success, true)
	const input = JSON.stringify(
		await Promise.race([
			request,
			new Promise((_, reject) => setTimeout(() => reject(Error('No local provider request')), 15000).unref()),
		])
	)
	assert.match(input, /inspect the checkout fixture/)
	assert.match(input, /Use native `checkmate_\*` tools/)
	assert.match(input, /"name":"checkmate_open_plan".*?"parameters":\{"type":"object"/)
	assert.match(input, /Checkmate review UI/)
	assert.match(input, /checkmate/i)
	assert.ok(input.includes(workspace), 'Pi must route the request with the disposable workspace')
	child.stdin.end()
	await once(child, 'exit')
})

test('Run a narrow retest with prerequisites and regressions — uncovered tests silently accepted.', async ({ t }) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240.\n')
	const app = await fixture()
	t.after(() => app.close())
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	const ok = async (args: string[], value?: unknown) => {
		const result = await inputCommand(workspace, env, value === undefined ? '' : JSON.stringify(value), ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok([
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
	])
	await ok([
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md',
	])
	const common = {
		requirementIds: ['R1'],
		capability: 'http',
		operations: ['read_catalog'],
		preconditions: [],
		action: 'Read quote.',
	}
	await ok(['plan', 'save', 'ticket'], {
		requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' }],
		tests: [
			{
				...common,
				id: 'T1',
				title: 'Prerequisite',
				dependsOn: [],
				metadata: { type: 'regression' },
				assertions: [
					{
						id: 'A1',
						check: 'Service responds.',
						checkKind: 'deterministic',
						observe: 'the HTTP status of the service',
						expected: '200',
					},
				],
			},
			{
				...common,
				id: 'T2',
				title: 'Quote',
				dependsOn: ['T1'],
				assertions: [
					{
						id: 'A1',
						check: 'The quote is 240.',
						checkKind: 'deterministic',
						observe: 'the value stated by the check',
						expected: '240',
					},
				],
			},
			{
				...common,
				id: 'T3',
				title: 'Unrelated',
				dependsOn: [],
				assertions: [{ id: 'A1', check: 'The quote is positive.', checkKind: 'agent_observation' }],
			},
		],
		gaps: [],
	})
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run the rules.'])
	await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'broken', '--tests', 'T1,T2'])
	const quote = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
	assert.equal(quote.totalPLN, 220)
	await ok(['run', 'check', 'run-1', 'T1', 'A1', '--observed', '200', '--evidence', '-'], quote)
	await ok(['run', 'close', 'run-1', 'T1'])
	const checked = await inputCommand(
		workspace,
		env,
		JSON.stringify(quote),
		'run',
		'check',
		'run-1',
		'T2',
		'A1',
		'--observed',
		'220',
		'--evidence',
		'-'
	)
	assert.equal(checked.code, 0, checked.output)
	await ok(['run', 'finding', 'run-1'], {
		id: 'F1',
		type: 'defect',
		severity: 'high',
		assertionIds: ['T2.A1'],
		requirementIds: ['R1'],
		title: 'Wrong quote',
		expected: '240',
		observed: '220',
		reproduction: ['Read quote.'],
		evidenceIds: checked.body.evidenceIds,
	})
	await ok(['run', 'close', 'run-1', 'T2'])
	await ok([
		'run',
		'finish',
		'run-1',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	const missing = await command(
		workspace,
		env,
		'run',
		'begin',
		'bad',
		'ticket@1',
		'--build',
		'fixed',
		'--retest-of',
		'run-1',
		'--tests',
		'T2'
	)
	assert.equal(missing.body.status, 'needs_decision', missing.output)
	assert.match(missing.output, /regression test/)
	assert.match(missing.output, /Missing prerequisite: T1/)
	app.fix()
	const fixed = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
	assert.equal(fixed.totalPLN, 240)
	const begun = await ok([
		'run',
		'begin',
		'run-2',
		'ticket@1',
		'--build',
		'fixed',
		'--retest-of',
		'run-1',
		'--tests',
		'T1,T2',
	])
	assert.deepEqual(begun.tests, ['T1', 'T2'])
	for (const id of ['T1', 'T2']) {
		// T1 checks the HTTP status of the service, T2 the quote total.
		const observed = id === 'T1' ? '200' : '240'
		await ok(['run', 'check', 'run-2', id, 'A1', '--observed', observed, '--evidence', '-'], fixed)
		await ok(['run', 'close', 'run-2', id])
	}
	await ok([
		'run',
		'finish',
		'run-2',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	const result = await ok(['query', "SELECT body FROM results WHERE run_id = 'run-2'"])
	const recorded = JSON.parse(result.rows[0].body)
	assert.deepEqual(
		recorded.tests.map((item: { testId: string; outcome: string }) => [item.testId, item.outcome]),
		[
			['T1', 'passed'],
			['T2', 'passed'],
			['T3', 'not_run'],
		]
	)
})

test('Refuse an older workspace without changing its database.', async ({ t }) => {
	const workspace = realpathSync(directory(t))
	mkdirSync(join(workspace, '.checkmate'))
	const path = join(workspace, '.checkmate/checkmate.db')
	const original = gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-before-tool-sessions.db.gz')))
	writeFileSync(path, original)
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	for (const args of [
		['run', 'show', 'run-1'],
		['run', 'resume', 'run-1'],
	]) {
		const refused = await command(workspace, env, ...args)
		assert.equal(refused.code, 1, refused.output)
		assert.deepEqual(refused.body.reasons, [
			`Database ${path} was created by an older version of Checkmate. Move the .checkmate folder aside, then run setup to start fresh.`,
		])
		assert.deepEqual(readFileSync(path), original)
	}
})

test('Refuse a workspace of schema version 14, which has no chat turn as work, without changing its database.', async ({
	t,
}) => {
	const workspace = realpathSync(directory(t))
	mkdirSync(join(workspace, '.checkmate'))
	const path = join(workspace, '.checkmate/checkmate.db')
	writeFileSync(path, gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-plan.db.gz'))))
	const db = new DatabaseSync(path)
	const trigger = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'meta_update'").get() as { sql: string }
	db.exec('DROP TRIGGER meta_update')
	db.exec("UPDATE meta SET value = '14' WHERE key = 'schemaVersion'")
	db.exec(trigger.sql)
	db.close()
	const original = readFileSync(path)
	const refused = await command(workspace, { ...process.env, CHECKMATE_ACTOR: 'oracle' }, 'plan', 'list')
	assert.equal(refused.code, 1, refused.output)
	assert.deepEqual(refused.body.reasons, [
		`Database ${path} was created by an older version of Checkmate. Move the .checkmate folder aside, then run setup to start fresh.`,
	])
	assert.deepEqual(readFileSync(path), original)
})

test('Run a two-instance matrix and accept each latest result — one pass masks another instance’s failure.', async ({
	t,
}) => {
	const workspace = directory(t)
	mkdirSync(join(workspace, '.checkmate'))
	writeFileSync(
		join(workspace, '.checkmate/checkmate.db'),
		gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-plan.db.gz')))
	)
	const a = await fixture()
	const b = await fixture()
	t.after(() => a.close())
	t.after(() => b.close())
	b.fix()
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	const ok = async (args: string[], input = '') => {
		const result = await inputCommand(workspace, env, input, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok(['target', 'instance', 'add', 'shop', 'a', '--entry', `web=${a.baseUrl}`])
	await ok(['target', 'instance', 'add', 'shop', 'b', '--entry', `web=${b.baseUrl}`])
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Check both instances.'])
	for (const [instance, app, expected] of [
		['a', a, 220],
		['b', b, 240],
	] as const) {
		const run = `run-${instance}`
		await ok(['run', 'begin', run, 'ticket@1', '--build', 'b1', '--instance', instance, '--tests', 'T1'])
		const observed = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
		assert.equal(observed.totalPLN, expected)
		const checked = await ok(
			['run', 'check', run, 'T1', 'A1', '--observed', String(expected), '--evidence', '-'],
			JSON.stringify(observed)
		)
		if (expected === 220)
			await ok(
				['run', 'finding', run],
				JSON.stringify({
					id: 'F1',
					type: 'defect',
					severity: 'high',
					assertionIds: ['T1.A1'],
					requirementIds: ['R1'],
					title: 'Wrong quote',
					expected: '240',
					observed: '220',
					reproduction: ['Read quote.'],
					evidenceIds: checked.evidenceIds,
				})
			)
		await ok(['run', 'close', run, 'T1'])
		await ok([
			'run',
			'finish',
			run,
			'--completion',
			'completed',
			'--cleanup',
			'completed',
			'--cleanup-reason',
			'No test data.',
		])
		await ok(['result', 'accept', run, '--rationale', 'Reviewed this instance.'])
	}
	const status = await ok(['status', 'ticket'])
	assert.equal(status.state, 'defects_open', JSON.stringify(status))
	assert.match(JSON.stringify(status), /run-a/)
	const records = await ok(['query', 'SELECT run_id, body FROM results ORDER BY run_id'])
	assert.deepEqual(
		records.rows.map((row: { run_id: string; body: string }) => [
			row.run_id,
			JSON.parse(row.body).tests[0].outcome,
		]),
		[
			['run-a', 'failed'],
			['run-b', 'passed'],
		]
	)
})

test('Resume a structured run after a worker deadline — outcomes lost or gate bypassed.', async ({ t }) => {
	const workspace = directory(t)
	const { cpSync } = await import('node:fs')
	const plugin = join(workspace, 'standalone')
	const installed = join(project, 'node_modules/@xoxoai/checkmate/plugin')
	for (const path of [
		'.claude-plugin',
		'dist',
		'contracts',
		'skills',
		'recipes',
		'references',
		'pi',
		'src/ui/assets',
	]) {
		const destination = join(plugin, path)
		mkdirSync(join(destination, '..'), { recursive: true })
		cpSync(join(installed, path), destination, { recursive: true })
	}
	const entry = join(plugin, 'dist/checkmate.js')
	const manifest = JSON.parse(readFileSync(join(plugin, '.claude-plugin/plugin.json'), 'utf8'))
	assert.match(
		execFileSync(process.execPath, [entry, '--version'], { encoding: 'utf8' }),
		new RegExp(`^${manifest.version} build [0-9a-f]{12}\n`)
	)
	assert(existsSync(join(plugin, 'pi/permission.mjs')))
	const ui = spawn(process.execPath, [entry, 'ui', '--port', '0'], { cwd: directory(t), env: process.env })
	try {
		const [data] = (await once(ui.stdout, 'data')) as [Buffer]
		const url = /^completed ui url=(\S+)$/m.exec(data.toString())?.[1]
		assert(url, data.toString())
		assert.equal((await fetch(new URL('/assets/style.css', url))).status, 200)
	} finally {
		ui.kill('SIGTERM')
		await once(ui, 'close')
	}
	mkdirSync(join(workspace, '.checkmate'))
	writeFileSync(
		join(workspace, '.checkmate/checkmate.db'),
		gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-plan.db.gz')))
	)
	const app = await fixture()
	t.after(() => app.close())
	app.fix()
	const bin = join(workspace, 'bin')
	mkdirSync(bin)
	const { chmodSync } = await import('node:fs')
	const { delimiter } = await import('node:path')
	writeFileSync(
		join(bin, 'claude'),
		`#!/usr/bin/env node
const { execFileSync } = require('node:child_process')
const { writeFileSync } = require('node:fs')
const plugin = process.argv[process.argv.indexOf('--plugin-dir') + 1]
writeFileSync('worker.pid', String(process.pid))
fetch(process.env.QA_APP_URL + '/quote?promotion=true&loyalty=true').then(r => r.json()).then(quote => {
  if (quote.totalPLN !== 240) throw Error('Bad build')
  if (!process.env.QA_FINISH) execFileSync(process.execPath, [plugin + '/dist/checkmate.js', 'run', 'check', 'run-1', 'T1', 'A1', '--observed', '240', '--evidence', '-'], { input: JSON.stringify(quote), stdio: ['pipe', 'pipe', 'inherit'] })
  if (process.env.QA_FINISH) {
    execFileSync(process.execPath, [plugin + '/dist/checkmate.js', 'run', 'close', 'run-1', 'T1'])
    console.log(JSON.stringify({type:'result',subtype:'success',structured_output:{status:'completed',subject:'run-1',reasons:[]}}))
    return
  }
  setInterval(() => {}, 1000)
})
`,
		{ mode: 0o755 }
	)
	chmodSync(join(bin, 'claude'), 0o755)
	const env = {
		...process.env,
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'claude',
		QA_APP_URL: app.baseUrl,
	}
	const ok = async (...args: string[]) => {
		const result = await invoke(entry, workspace, env, '', args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok('target', 'instance', 'add', 'shop', 'local', '--entry', `web=${app.baseUrl}`)
	await ok('plan', 'approve', 'ticket@1', '--rationale', 'Run the rule.')
	await ok('run', 'begin', 'run-1', 'ticket@1', '--build', 'fixed', '--instance', 'local', '--tests', 'T1')
	const missing = await invoke(entry, workspace, { ...env, PATH: '' }, '', ['qa', 'execute', 'run-1', '--wait', '60'])
	assert.equal(missing.code, 1, missing.output)
	assert.match(missing.output, /No claude executable on PATH\. Nothing changed\./)
	assert.equal((await ok('query', 'SELECT count(*) AS n FROM runs')).rows[0].n, 1)
	assert.equal((await ok('query', "SELECT count(*) AS n FROM work WHERE type = 'qa.execute'")).rows[0].n, 0)
	const stopped = await invoke(entry, workspace, env, '', [
		'qa',
		'execute',
		'run-1',
		'--timeout',
		'2',
		'--wait',
		'60',
	])
	assert.equal(stopped.code, 1, stopped.output)
	assert.equal(stopped.body.status, 'interrupted')
	assert.match(stopped.output, /Worker deadline exceeded/)
	const records = await ok(
		'query',
		"SELECT test_id, assertion_id, result FROM assertion_results WHERE run_id='run-1'"
	)
	assert.deepEqual(records.rows, [{ test_id: 'T1', assertion_id: 'A1', result: 'passed' }])
	const resumed = await ok('run', 'resume', 'run-1')
	assert.equal(resumed.attempt, 2)
	assert.equal(resumed.tests[0].recorded, 1)
	const completed = await invoke(entry, workspace, { ...env, QA_FINISH: '1' }, '', [
		'qa',
		'execute',
		'run-1',
		'--wait',
		'60',
	])
	assert.equal(completed.code, 0, completed.output)
	assert.equal(completed.body.status, 'completed')
	const results = await ok('query', "SELECT body FROM results WHERE run_id='run-1'")
	const result = JSON.parse(results.rows[0].body)
	assert.equal(result.tests[0].outcome, 'passed')
	const pid = Number(readFileSync(join(workspace, 'worker.pid'), 'utf8'))
	assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('Resume a chat turn and change its model — wrong native session, context, or charge.', async ({ t }) => {
	const workspace = directory(t)
	const host = fakeClaude(t, {
		request: 'The quote was checked.',
		models: [
			{ value: 'sonnet', displayName: 'Sonnet' },
			{ value: 'opus', displayName: 'Opus' },
		],
	})
	const env = { ...process.env, ...host.env, CHECKMATE_HARNESS: 'claude' }
	const server = spawn(process.execPath, [binary, 'ui', '--port', '0', '--json'], { cwd: workspace, env })
	t.after(() => {
		if (server.exitCode === null) server.kill('SIGTERM')
	})
	const [first] = (await once(server.stdout, 'data')) as [Buffer]
	const url = JSON.parse(first.toString().split('\n')[0]).url as string
	assert(url)
	const html = await (await fetch(new URL('/chats', url))).text()
	const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(html)?.[1]
	assert(csrf)
	const send = async (path: string, text: string, model: string) => {
		const response = await fetch(new URL(path, url), {
			method: 'POST',
			redirect: 'manual',
			headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' },
			body: new URLSearchParams({ csrf, text, model, harness: 'claude' }),
		})
		assert.equal(response.status, 303, await response.text())
		return response.headers.get('location')!
	}
	const done = async (count: number) => {
		const until = Date.now() + 10000
		while (Date.now() < until) {
			const answered = (await turnStates(workspace, env)).filter((turn) => turn.state === 'answered')
			if (answered.length >= count) return
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
		throw Error('Chat did not answer')
	}
	const chat = await send('/chats', 'First prompt.', 'sonnet')
	assert.match(chat, /^\/chats\//)
	await done(1)
	await send(`${chat}/turns`, 'Same model.', 'sonnet')
	await done(2)
	await send(`${chat}/turns`, 'Different model.', 'opus')
	await done(3)
	const calls = host.called().filter((item: { role: string }) => item.role === 'request')
	assert.equal(calls.length, 3)
	const flag = (call: { args: string[] }, key: string) => call.args[call.args.indexOf(key) + 1]
	assert.equal(flag(calls[0], '--model'), 'sonnet')
	assert.equal(flag(calls[1], '--resume'), flag(calls[0], '--session-id'))
	assert.equal(flag(calls[2], '--model'), 'opus')
	assert.notEqual(flag(calls[2], '--session-id'), flag(calls[0], '--session-id'))
	assert.match(calls[2].prompt, /First prompt.*The quote was checked.*Same model/s)
	const stored = await command(workspace, env, 'query', 'SELECT conversation, text FROM requests ORDER BY rowid')
	assert.deepEqual(
		stored.body.rows.map((row: { text: string }) => row.text),
		['First prompt.', 'Same model.', 'Different model.']
	)
	assert.equal(new Set(stored.body.rows.map((row: { conversation: string }) => row.conversation)).size, 1)
	// The model of each turn is in the input of its work. The session of each turn is a request event.
	const events = await command(
		workspace,
		env,
		'query',
		"SELECT detail FROM request_events UNION ALL SELECT body FROM work WHERE type = 'assistant.turn'"
	)
	const history = JSON.stringify(events.body.rows)
	assert.match(history, /sonnet/)
	assert.match(history, /opus/)
	assert.ok(history.includes(flag(calls[0], '--session-id')))
	assert.ok(history.includes(flag(calls[2], '--session-id')))
	const costs: unknown[] = []
	for (const turn of await turnStates(workspace, env))
		costs.push((await command(workspace, env, 'work', 'wait', turn.workId, '--timeout', '5')).body.costUsd)
	assert.deepEqual(costs, [0.06, undefined, 0.06])
})

test('Decide a structured assertion by comparing the observed value with the expected value — a child never records passed for a value it did not see.', async ({
	t,
}) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The kettle price is 240 PLN.\n')
	const app = await fixture()
	t.after(() => app.close())
	app.fix()
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	const ok = async (args: string[], value?: object) => {
		const result = await inputCommand(workspace, env, value ? JSON.stringify(value) : '', ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok(['setup', '--url', app.baseUrl, '--target', 'shop'])
	await ok([
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the price.',
		'--source',
		'ticket.md',
	])
	const structured = (id: string, observe: string, expected: string) => ({
		id,
		check: `The kettle price shown is ${expected}.`,
		checkKind: 'deterministic',
		observe,
		expected,
	})
	await ok(['plan', 'save', 'ticket'], {
		requirements: [{ id: 'R1', text: 'The kettle price is 240 PLN.', source: 'ticket.md' }],
		tests: [
			{
				capability: 'http',
				operations: ['read_catalog'],
				dependsOn: [],
				preconditions: [],
				id: 'T1',
				title: 'Price',
				requirementIds: ['R1'],
				action: 'Read the price.',
				assertions: [
					structured('A1', 'the price value labelled Price', '240 PLN'),
					structured('A2', 'the unit price in the quote', '240 PLN'),
				],
			},
		],
		gaps: [],
	})
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run the rule.'])
	await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'b1', '--partial', 'ready_only'])
	const refused = await inputCommand(
		workspace,
		env,
		'Price: 240 PLN',
		'run',
		'check',
		'run-1',
		'T1',
		'A1',
		'--result',
		'passed',
		'--observed',
		'240 PLN',
		'--evidence',
		'-'
	)
	assert.equal(refused.code, 1, refused.output)
	assert.match(refused.output, /takes its result from --observed/)
	const shown = await inputCommand(
		workspace,
		env,
		'Price: 300 PLN',
		'run',
		'check',
		'run-1',
		'T1',
		'A1',
		'--observed',
		'300 PLN',
		'--evidence',
		'-'
	)
	assert.equal(shown.code, 0, shown.output)
	const quoted = await inputCommand(
		workspace,
		env,
		'unitPrice: 240 PLN',
		'run',
		'check',
		'run-1',
		'T1',
		'A2',
		'--observed',
		'240 PLN',
		'--evidence',
		'-'
	)
	assert.equal(quoted.code, 0, quoted.output)
	const results = await ok([
		'query',
		"SELECT assertion_id, result FROM assertion_results WHERE run_id = 'run-1' ORDER BY assertion_id",
	])
	assert.deepEqual(results.rows, [
		{ assertion_id: 'A1', result: 'failed' },
		{ assertion_id: 'A2', result: 'passed' },
	])
})

test('Refuse a run on a legacy check, then migrate it by revise without a decision — the check gets its expected value, no worker decides it.', async ({
	t,
}) => {
	const workspace = directory(t)
	mkdirSync(join(workspace, '.checkmate'))
	writeFileSync(
		join(workspace, '.checkmate/checkmate.db'),
		gunzipSync(readFileSync(join(root, 'test/e2e/fixtures/workspace-unstructured-check.db.gz')))
	)
	const app = await fixture()
	t.after(() => app.close())
	app.fix()
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	const ok = async (...args: string[]) => {
		const result = await command(workspace, env, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok('target', 'instance', 'add', 'shop', 'local', '--entry', `web=${app.baseUrl}`)
	await ok('plan', 'approve', 'ticket@1', '--rationale', 'Run the rule.')
	const refused = await command(
		workspace,
		env,
		'run',
		'begin',
		'run-1',
		'ticket@1',
		'--build',
		'fixed',
		'--instance',
		'local',
		'--tests',
		'T1'
	)
	assert.equal(refused.body.status, 'needs_decision', refused.output)
	assert.match(refused.body.reasons.join(' '), /T1\.A1 is a deterministic check without an expected value/)
	assert.match(refused.body.hint, /checkmate qa revise ticket/)
	const migrated = await inputCommand(
		workspace,
		env,
		JSON.stringify({
			tests: {
				T1: {
					assertions: [
						{
							check: 'The quote is 240.',
							checkKind: 'deterministic',
							observe: 'the value stated by the check',
							expected: '240',
						},
					],
				},
			},
		}),
		'plan',
		'revise',
		'ticket'
	)
	assert.equal(migrated.code, 0, migrated.output)
	assert.equal(migrated.body.reason, 'migrate checks to the current shape')
	await ok('plan', 'approve', 'ticket@2', '--rationale', 'Run the migrated rule.')
	await ok('run', 'begin', 'run-1', 'ticket@2', '--build', 'fixed', '--instance', 'local', '--tests', 'T1')
})

function recipePlan(capability: string, observeFrom: Array<string | undefined>) {
	return {
		requirements: [{ id: 'R1', text: 'The catalog shows the kettle.', source: 'ticket.md' }],
		tests: [
			{
				id: 'T1',
				title: 'Kettle in the catalog',
				requirementIds: ['R1'],
				capability,
				operations: ['read_catalog'],
				dependsOn: [],
				preconditions: [],
				action: 'Open the catalog.',
				assertions: observeFrom.map((value, index) => ({
					id: `A${index + 1}`,
					check: `The catalog shows the kettle (${index + 1}).`,
					checkKind: 'deterministic',
					observe: 'the name of the first product',
					expected: 'Kettle',
					...(value ? { observeFrom: value } : {}),
				})),
			},
		],
		gaps: [],
	}
}

test('Drop and use a project tool recipe from the packed CLI', async ({ t }) => {
	const workspace = realpathSync(directory(t))
	const bin = directory(t)
	const env = {
		...process.env,
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
	}
	const ok = async (args: string[], input = '') => {
		const result = await inputCommand(workspace, env, input, ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	for (const skill of ['skills/setup/SKILL.md', 'pi/skills/checkmate/SKILL.md']) {
		const text = readFileSync(join(project, 'node_modules/@xoxoai/checkmate/plugin', skill), 'utf8')
		assert.match(
			text,
			/write `<tool>\.json` in the project's `\.checkmate\/recipes\/` folder.*Include `name`, .* in `entryPoints`/
		)
		assert.match(text, /Include [^.]+\. Optional `usage` holds tester notes as Markdown lines\./)
		assert.doesNotMatch(text, /Include [^.]+`usage`/)
		assert.match(text, /Tell the person you added a recipe for the tool\. The target sets what testers may do\./)
	}
	const recipe = {
		name: 'sf',
		capability: 'salesforce',
		kind: 'cli',
		purpose: 'Read a Salesforce org.',
		detect: 'path',
		entryPoints: [{ name: 'org', kind: 'value', purpose: 'Salesforce org alias.' }],
		reachable: [
			{
				check: 'command',
				run: ['sf', 'data', 'query', '--target-org', '{org}', '--query', 'SELECT Id FROM Organization LIMIT 1'],
			},
		],
		environment: { SF_TEST_FOLDER: '{workFolder}', SF_TEST_SESSION: '{session}' },
		workspaceFolders: [],
		shellInstruction: 'Use the Salesforce org alias from the target.',
		observeFrom: { soql: 'state' },
		evidence: ['soql_result'],
	}
	const folder = join(workspace, '.checkmate', 'recipes')
	const path = join(folder, 'sf.json')
	const json = JSON.stringify(recipe, null, 2) + '\n'
	mkdirSync(folder, { recursive: true })
	writeFileSync(path, json)
	const { recipes } = await ok(['recipe', 'list'])
	const builtIn = recipes.filter((entry: { source: string }) => entry.source === 'built-in')
	assert.deepEqual(
		builtIn.map(({ recipe }: { recipe: { name: string } }) => recipe.name),
		['maestro-mcp', 'maestro', 'node', 'playwright-cli']
	)
	for (const { recipe: builtInRecipe } of builtIn) {
		assert.ok(Array.isArray(builtInRecipe.usage), builtInRecipe.name)
		assert.ok(
			builtInRecipe.usage.some((line: string) => line.trim()),
			builtInRecipe.name
		)
	}
	assert.deepEqual(recipes.at(-1), { source: 'custom', path, recipe, jsonText: json })
	assert.equal(existsSync(join(workspace, '.checkmate', 'checkmate.db')), false)
	writeFileSync(
		join(bin, 'sf'),
		'#!/bin/sh\nif [ "$1" = "--version" ]; then echo 1.0; exit 0; fi\n[ "$*" = "data query --target-org sandbox --query SELECT Id FROM Organization LIMIT 1" ]\n',
		{ mode: 0o755 }
	)
	const setup = await ok([
		'setup',
		'--target',
		'salesforce',
		'--entry',
		'org=sandbox',
		'--operations',
		'read_catalog',
	])
	assert.deepEqual(setup.capabilities, ['salesforce'])
	assert.equal(setup.instanceReachable, true)
	writeFileSync(join(workspace, 'ticket.md'), 'The catalog shows the kettle.\n')
	await ok([
		'plan',
		'open',
		'catalog',
		'--target',
		'salesforce@1',
		'--objective',
		'Check the catalog.',
		'--source',
		'ticket.md',
	])
	const request = await ok(['plan', 'request', 'catalog'])
	assert.deepEqual(request.observeFrom, [{ value: 'soql', reading: 'state', tool: 'sf' }])
	await ok(['plan', 'save', 'catalog'], JSON.stringify(recipePlan('salesforce', ['soql'])))
	const instruction = 'Read the org alias before running a query.'
	writeFileSync(path, JSON.stringify({ ...recipe, shellInstruction: instruction }))
	await ok(['run', 'begin', 'org-run', 'catalog@1', '--build', 'b1', '--instance', 'local'])
	await ok(['run', 'check', 'org-run', 'T1', 'A1', '--observed', 'Kettle', '--evidence', '-:soql_result'], 'Kettle')
	const evidence = await ok(['query', "SELECT kind FROM evidence WHERE run_id = 'org-run'"])
	assert.deepEqual(evidence.rows, [{ kind: 'soql_result' }])

	const session = await ok([
		'test',
		'sf-session',
		'--target',
		'salesforce',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--session',
	])
	const id = session.explorationId as string
	await ok(['explore', 'next', id])
	await ok(['explore', 'started', id, 'rules'])
	writeFileSync(
		join(workspace, '.checkmate/work', id, 'rules/answer.json'),
		JSON.stringify([{ text: 'The catalog shows the kettle.', source: 'ticket.md#1', area: 'Catalog' }])
	)
	await ok(['explore', 'done', id, 'rules', 'rules', '--agent', 'clerk-1'])
	await ok(['explore', 'next', id])
	const task = readFileSync(join(workspace, '.checkmate/work', id, 'a1/task-study.md'), 'utf8')
	assert.doesNotMatch(task, /read .*usage field/)
	assert.ok(task.includes(instruction), task)
	rmSync(path)
	const after = await ok(['recipe', 'list'])
	assert.equal(
		after.recipes.some((entry: { source: string }) => entry.source === 'custom'),
		false
	)
})

test('Keep the recipe catalog usable when a custom recipe is invalid — one bad file hides the other recipes, or a target, plan, or run uses it.', async ({
	t,
}) => {
	const workspace = realpathSync(directory(t))
	const bin = directory(t)
	const env = {
		...process.env,
		PATH: `${bin}${delimiter}${process.env.PATH}`,
		CHECKMATE_ACTOR: 'oracle',
		CHECKMATE_HARNESS: 'claude',
	}
	const invoke = (args: string[], input?: object) =>
		inputCommand(workspace, env, input ? JSON.stringify(input) : '', ...args)
	const ok = async (args: string[], input?: object) => {
		const result = await invoke(args, input)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	const folder = join(workspace, '.checkmate', 'recipes')
	mkdirSync(folder, { recursive: true })
	const recipe = {
		name: 'good',
		capability: 'inventory',
		kind: 'cli',
		purpose: 'Read stock.',
		detect: 'path',
		entryPoints: [{ name: 'stock', kind: 'value', purpose: 'Inventory file.' }],
		environment: {},
		workspaceFolders: [],
		observeFrom: { stock: 'state' },
		evidence: ['stock_report'],
		usage: ['Read stock from the inventory file.'],
	}
	const put = (name: string, fields: object = {}) =>
		writeFileSync(join(folder, `${name}.json`), JSON.stringify({ ...recipe, name, ...fields }))
	const path = join(folder, 'good.json')
	put('good')
	writeFileSync(join(bin, 'good'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
	await ok(['setup', '--entry', 'stock=inventory.json', '--target', 'shop', '--operations', 'read_catalog'])
	writeFileSync(join(workspace, 'ticket.md'), 'The catalog shows the kettle.\n')
	const openPlan = (id: string) =>
		ok(['plan', 'open', id, '--target', 'shop@1', '--objective', 'Check stock.', '--source', 'ticket.md'])
	await openPlan('stock')
	await openPlan('draft')
	const candidate = recipePlan('inventory', ['stock'])
	await ok(['plan', 'save', 'stock'], candidate)
	const session = await ok([
		'test',
		'stock-session',
		'--target',
		'shop',
		'--source',
		'ticket.md',
		'--build',
		'b1',
		'--session',
	])
	await ok(['explore', 'next', session.explorationId])
	const opened = await ok(['explore', 'open', 'stock', '--build', 'b1'])

	put('good', { kind: 'shell', environment: { STOCK: '{stock}' }, usage: [] })
	writeFileSync(join(folder, 'broken.json'), '{ "name": "broken",')
	put('node', { usage: [] })
	put('wrong-usage', { entryPoints: undefined, usage: 'Read stock.' })
	put('first')
	put('later', { name: 'first' })
	put('conflicts', { observeFrom: { api: 'view' }, entryPoints: [{ name: 'web', kind: 'value', purpose: 'Wrong.' }] })
	const listed = await ok(['recipe', 'list'])
	assert.ok(listed.recipes.some(({ recipe }: { recipe: { name: string } }) => recipe.name === 'node'))
	assert.ok(listed.recipes.some(({ recipe }: { recipe: { name: string } }) => recipe.name === 'first'))
	const problems = (name: string) =>
		listed.invalid.find((item: { name: string }) => item.name === name).problems as string[]
	assert.match(problems('broken').join(' '), /Cannot read JSON/)
	assert.deepEqual(problems('wrong-usage'), ['usage must be a non-empty list of Markdown lines.'])
	assert.match(problems('node').join(' '), /Name node is in use by the built-in recipe/)
	assert.match(problems('later').join(' '), /Name first is in use by the custom recipe/)
	assert.match(problems('conflicts').join(' '), /observeFrom api is view.*entry point web differs/)
	assert.deepEqual(problems('good'), [
		'kind must be cli or mcp.',
		'environment.STOCK cannot use {stock}. Use {session} or {workFolder}, or pass the entry as a tool argument.',
		'usage must be a non-empty list of Markdown lines.',
	])
	const compact = spawnSync(process.execPath, [binary, 'recipe', 'list'], { cwd: workspace, env, encoding: 'utf8' })
	assert.equal(compact.status, 0, compact.stderr)
	const reason = `Tool recipe ${path} is not valid: ${problems('good').join(' ')}`
	assert.ok(compact.stdout.includes(reason), compact.stdout)
	for (const [args, input] of [
		[['setup', '--entry', 'stock=inventory.json', '--target', 'shop']],
		[['plan', 'save', 'draft'], candidate],
		[['run', 'begin', 'stock-run', 'stock@1', '--build', 'b1']],
		[['explore', 'open', 'stock', '--build', 'b1']],
		[['explore', 'finish', opened.subject]],
		[['test', 'stock-other', '--target', 'shop', '--source', 'ticket.md', '--build', 'b1', '--session']],
		[['explore', 'started', session.explorationId, 'rules']],
	] as Array<[string[], object?]>) {
		const result = await invoke(args, input)
		assert.equal(result.code, 1, result.output)
		assert.ok(result.body.reasons.includes(reason), result.output)
		assert.equal(
			result.body.hint,
			`Edit ${path} to fix the listed problems. Edits apply immediately. Retry the refused action. Run setup again only if the target needs different entries or tools. Run checkmate recipe list to check the files.`
		)
	}

	put('good')
	await ok(['plan', 'save', 'draft'], candidate)
	await ok(['run', 'begin', 'stock-run', 'stock@1', '--build', 'b1'])
	rmSync(path)
	const after = await ok(['recipe', 'list'])
	for (const entries of [
		after.recipes.map((entry: { path: string }) => entry.path),
		after.invalid.map((entry: { path: string }) => entry.path),
	])
		assert.ok(!entries.includes(path))
})

test('Run turns of two chats together and stop one — the other chat keeps working, and a second turn waits for its own chat.', async ({
	t,
}) => {
	const workspace = directory(t)
	const host = fakeClaude(t, { request: '!hang', models: [{ value: 'sonnet', displayName: 'Sonnet' }] })
	const env = { ...process.env, ...host.env, CHECKMATE_HARNESS: 'claude' }
	const server = spawn(process.execPath, [binary, 'ui', '--port', '0', '--json'], { cwd: workspace, env })
	t.after(() => {
		if (server.exitCode === null) server.kill('SIGTERM')
	})
	const [first] = (await once(server.stdout, 'data')) as [Buffer]
	const url = JSON.parse(first.toString().split('\n')[0]).url as string
	assert(url)
	const html = await (await fetch(new URL('/chats', url))).text()
	const csrf = /name="csrf" value="([0-9a-f]+)"/.exec(html)?.[1]
	assert(csrf)
	const headers = { 'content-type': 'application/x-www-form-urlencoded', cookie: 'checkmate_actor=oracle' }
	const send = async (path: string, text: string) => {
		const response = await fetch(new URL(path, url), {
			method: 'POST',
			redirect: 'manual',
			headers,
			body: new URLSearchParams({ csrf, text, model: 'sonnet', harness: 'claude' }),
		})
		assert.equal(response.status, 303, await response.text())
		return response.headers.get('location')!
	}
	const turns = () => turnStates(workspace, env)
	const until = async (check: () => Promise<boolean>) => {
		const deadline = Date.now() + 15000
		while (Date.now() < deadline) {
			if (await check()) return
			await new Promise((resolve) => setTimeout(resolve, 50))
		}
		throw Error('Condition did not hold in time')
	}
	const chatA = await send('/chats', 'Chat A first.')
	await send('/chats', 'Chat B first.')
	await until(async () => (await turns()).filter((turn) => turn.state === 'running').length === 2)
	await send(`${chatA}/turns`, 'Chat A second.')
	const beforeStop = await turns()
	const aFirst = beforeStop.find((turn) => turn.text === 'Chat A first.')!
	const aSecond = beforeStop.find((turn) => turn.text === 'Chat A second.')!
	const bFirst = beforeStop.find((turn) => turn.text === 'Chat B first.')!
	assert.equal(aSecond.state, 'waiting')
	const page = await (await fetch(new URL(chatA, url))).text()
	assert.match(page, /Waiting for the turn before it in this chat to finish/)
	const stop = await fetch(new URL(`/requests/${aFirst.id}/stop`, url), {
		method: 'POST',
		redirect: 'manual',
		headers,
		body: new URLSearchParams({ csrf, return: chatA, reason: 'Enough.' }),
	})
	assert.equal(stop.status, 303)
	await until(async () => (await turns()).find((turn) => turn.id === aFirst.id)?.state === 'stopped')
	await until(async () => (await turns()).find((turn) => turn.id === aSecond.id)?.state === 'running')
	const after = await turns()
	assert.equal(after.find((turn) => turn.id === bFirst.id)?.state, 'running')
	// A turn is work with its own runner. It outlives the UI, and a person stops it with work cancel.
	server.kill('SIGTERM')
	await once(server, 'exit')
	assert.equal((await turns()).find((turn) => turn.id === bFirst.id)?.state, 'running')
	for (const turn of [bFirst, aSecond]) {
		const cancelled = await command(workspace, env, 'work', 'cancel', turn.workId, '--reason', 'Done.')
		assert.equal(cancelled.code, 0, cancelled.output)
	}
	const calls = host.called().filter((item: { role: string }) => item.role === 'request')
	const pids = calls.map((call: { pid: number }) => call.pid)
	const gone = (pid: number) => {
		try {
			process.kill(pid, 0)
			return false
		} catch {
			return true
		}
	}
	await until(async () => pids.every(gone))
})

test('Signal only a child that this process holds — a child that has exited gets no signal, because another process can have its ID.', async () => {
	const { signalHeld } =
		(await import('../../plugin/src/processes.ts')) as typeof import('../../plugin/src/processes.ts')
	const sleeper = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' })
	await once(sleeper, 'spawn')
	signalHeld(sleeper, 'SIGTERM')
	const [, signal] = await once(sleeper, 'exit')
	assert.equal(signal, 'SIGTERM')
	const quick = spawn('true', [], { detached: true, stdio: 'ignore' })
	await once(quick, 'exit')
	quick.kill = () => assert.fail('A child that has exited got a signal.')
	signalHeld(quick, 'SIGKILL')
})

test('A chat turn runs its Checkmate record commands without a prompt — a heredoc body is allowed, and a chained command with rm is still asked.', async ({
	t,
}) => {
	const workspace = directory(t)
	execFileSync(process.execPath, [binary, 'init'], { cwd: workspace, encoding: 'utf8' })
	const { openStore, closeStore } = await import('../../plugin/src/store.ts')
	const { askRequest } = await import('../../plugin/src/requests.ts')
	const { requestPermission } = await import('../../plugin/src/permissions.ts')
	const store = openStore(workspace)
	t.after(() => closeStore(store))
	const cli = '/workspace/cli/src/main.ts'
	const id = askRequest(store, 'oracle', { text: 'Add a test.', context: { planId: null, record: null } })
	const asked = (command: string) =>
		requestPermission(store, {
			askerId: id,
			who: id,
			tool: 'Bash',
			input: { command },
			suggestions: [],
			checkmate: cli,
		}).byRule
	const edit = `node '${cli}' plan edit SHOP-1@1 --patch --rationale 'Add the 51 case.' <<'EOF'\n{"tests":{}}\nEOF`
	assert.equal(asked(edit), true)
	assert.equal(asked(`node '${cli}' status SHOP-1; rm -rf .checkmate`), false)
	assert.equal(asked(`node '${cli}' run begin run-1 SHOP-1@1 --build b1`), true)
	assert.equal(asked(`node '${cli}' scope drop SHOP-1 R4 --source conversation --rationale 'Dropped in chat.'`), true)
})

test('A retest verdict follows the assertions its defect was recorded against — a failing sibling assertion on the same test does not make the defect not fixed.', async ({
	t,
}) => {
	const workspace = directory(t)
	writeFileSync(join(workspace, 'ticket.md'), 'The quote is 240 and shows no 999.\n')
	const app = await fixture({ fixedQuoteFee: 999 })
	t.after(() => app.close())
	const env = { ...process.env, CHECKMATE_ACTOR: 'oracle' }
	const ok = async (args: string[], value?: unknown) => {
		const result = await inputCommand(workspace, env, value === undefined ? '' : JSON.stringify(value), ...args)
		assert.equal(result.code, 0, result.output)
		return result.body
	}
	await ok([
		'setup',
		'--url',
		app.baseUrl,
		'--target',
		'shop',
		'--data',
		'environment',
		'--policy',
		'The test fixture keeps no records.',
	])
	await ok([
		'plan',
		'open',
		'ticket',
		'--target',
		'shop@1',
		'--objective',
		'Check the quote.',
		'--source',
		'ticket.md',
	])
	await ok(['plan', 'save', 'ticket'], {
		requirements: [{ id: 'R1', text: 'The quote is 240 and shows no 999.', source: 'ticket.md' }],
		tests: [
			{
				capability: 'http',
				operations: ['read_catalog'],
				dependsOn: [],
				preconditions: [],
				id: 'T1',
				title: 'Quote',
				requirementIds: ['R1'],
				action: 'Read quote.',
				assertions: [
					{
						id: 'A1',
						check: 'The quote is 240.',
						checkKind: 'deterministic',
						observe: 'the value stated by the check',
						expected: '240',
					},
					{
						id: 'A2',
						check: 'The quote shows no 999.',
						checkKind: 'deterministic',
						observe: 'the value stated by the check',
						expected: 'absent:999',
					},
				],
			},
		],
		gaps: [],
	})
	await ok(['plan', 'approve', 'ticket@1', '--rationale', 'Run the rules.'])
	await ok(['run', 'begin', 'run-1', 'ticket@1', '--build', 'broken', '--tests', 'T1'])
	const broken = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
	assert.equal(broken.totalPLN, 220)
	const brokenCheck = await ok(['run', 'check', 'run-1', 'T1', 'A1', '--observed', '220', '--evidence', '-'], broken)
	await ok(['run', 'check', 'run-1', 'T1', 'A2', '--observed', '220', '--evidence', '-'], broken)
	await ok(['run', 'finding', 'run-1'], {
		id: 'F1',
		type: 'defect',
		severity: 'high',
		assertionIds: ['T1.A1'],
		requirementIds: ['R1'],
		title: 'Wrong quote',
		expected: '240',
		observed: '220',
		reproduction: ['Read quote.'],
		evidenceIds: brokenCheck.evidenceIds,
	})
	await ok(['run', 'close', 'run-1', 'T1'])
	await ok([
		'run',
		'finish',
		'run-1',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	app.fix()
	const fixed = await (await fetch(`${app.baseUrl}/quote?promotion=true&loyalty=true`)).json()
	assert.equal(fixed.totalPLN, 240)
	assert.equal(fixed.feePLN, 999)
	await ok(['run', 'begin', 'run-2', 'ticket@1', '--build', 'fixed', '--retest-of', 'run-1', '--tests', 'T1'])
	await ok(['run', 'check', 'run-2', 'T1', 'A1', '--observed', '240', '--evidence', '-'], fixed)
	// A2 fails on the fixed build. F1 is about A1 only, so its retest verdict is fixed.
	const wrongCheck = await ok(['run', 'check', 'run-2', 'T1', 'A2', '--observed', '999', '--evidence', '-'], fixed)
	await ok(['run', 'finding', 'run-2'], {
		id: 'F2',
		type: 'defect',
		severity: 'low',
		assertionIds: ['T1.A2'],
		requirementIds: ['R1'],
		title: 'Quote shows 999',
		expected: 'no 999',
		observed: '999',
		reproduction: ['Read quote.'],
		evidenceIds: wrongCheck.evidenceIds,
	})
	await ok(['run', 'close', 'run-2', 'T1'])
	await ok([
		'run',
		'finish',
		'run-2',
		'--completion',
		'completed',
		'--cleanup',
		'completed',
		'--cleanup-reason',
		'No test data.',
	])
	const shown = await ok(['run', 'show', 'run-2', '--json'])
	assert.deepEqual(
		shown.retest.map((item: { findingId: string; verdict: string }) => [item.findingId, item.verdict]),
		[['F1', 'fixed']]
	)
})
