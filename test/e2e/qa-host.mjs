#!/usr/bin/env node
// A Claude Code stand-in for the workers of qa.setup, qa.plan, qa.revise and qa.execute. QA_MODE picks what it does:
// save (default), lie (says completed and saves nothing), explore (opens an exploration and logs a defect
// before it saves), and sleep (writes its process ID to QA_PID and waits).
import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { setInterval } from 'node:timers'

const args = process.argv.slice(2)
const plugin = args[args.indexOf('--plugin-dir') + 1]
const prompt = readFileSync(0, 'utf8')
const role = process.env.CHECKMATE_TOOL_ROLE
const subject = process.env.CHECKMATE_TOOL_SUBJECT
const mode = process.env.QA_MODE ?? 'save'
const cli = (words, input = '') =>
	JSON.parse(
		execFileSync(process.execPath, [plugin + '/dist/checkmate.js', ...words, '--json'], {
			input,
			encoding: 'utf8',
			stdio: ['pipe', 'pipe', 'ignore'],
		})
	)
const answer = (status) => {
	console.log(
		JSON.stringify({
			type: 'result',
			subtype: 'success',
			structured_output: { status, subject, reasons: [] },
		})
	)
	process.exit(0)
}
if (process.env.QA_LOG)
	appendFileSync(process.env.QA_LOG, JSON.stringify({ role, work: process.env.CHECKMATE_WORK, prompt }) + '\n')
if (mode === 'sleep') {
	writeFileSync(process.env.QA_PID, String(process.pid))
	setInterval(() => {}, 1000)
} else if (mode === 'lie' || role === 'probe') answer('completed')
else if (role === 'setup') {
	// The profile is already right: the save repeats the stored revision.
	cli(['target', 'save', subject], JSON.stringify(cli(['target', 'show', subject]).profile))
	answer('completed')
} else if (role === 'revise') {
	cli(['plan', 'revise', subject], JSON.stringify({ tests: { T1: { title: 'Quote with loyalty' } } }))
	answer('completed')
} else if (role === 'execute') {
	const testId = process.env.CHECKMATE_TOOL_TEST
	if (mode === 'tool-error' && testId === 'T1') {
		cli(['run', 'check', subject, testId, 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200: 240')
		cli(['run', 'check', subject, testId, 'A4', '--observed', '220', '--evidence', '-'], 'HTTP 200: 220')
		cli(['run', 'close', subject, testId, '--step', 'read'])
		const tool = spawnSync(
			process.execPath,
			['-e', 'console.error("Control is no longer available"); process.exit(1)'],
			{ encoding: 'utf8' }
		)
		cli(
			[
				'run',
				'close',
				subject,
				testId,
				'--step',
				'open',
				'--outcome',
				'error',
				'--reason',
				tool.stderr.trim(),
				'--evidence',
				'-',
			],
			tool.stderr
		)
		console.error(tool.stderr.trim())
		process.exit(tool.status)
	}
	if (mode === 'browser-retry') {
		const session = '-s=' + process.env.PLAYWRIGHT_CLI_SESSION
		execFileSync('playwright-cli', [session, 'open', 'about:blank'])
		execFileSync('playwright-cli', [session, 'snapshot'])
	}
	if (mode === 'step-environment') {
		const config = JSON.parse(args[args.indexOf('--mcp-config') + 1])
		appendFileSync(
			process.env.QA_ENV_LOG,
			JSON.stringify({
				config,
				session: process.env.CHECKMATE_STEP_1_REVIEW_SESSION,
			}) + '\n'
		)
		cli(['run', 'close', subject, testId, '--step', 'review'])
	}
	cli(['run', 'check', subject, testId, 'A1', '--observed', '240', '--evidence', '-'], 'HTTP 200: 240')
	cli(['run', 'close', subject, testId])
	answer('completed')
} else if (role === 'plan') {
	if (mode === 'explore') {
		const command = /`checkmate (explore open [^`]+)`/.exec(prompt)[1].split(' ')
		const opened = cli(command)
		const defect = {
			kind: 'defect',
			id: 'D1',
			title: 'The quote is 220',
			severity: 'high',
			expected: 'The quote is 240.',
			actual: 'The quote is 220.',
			suspected: true,
		}
		cli(['explore', 'log', opened.explorationId], JSON.stringify([defect]))
	}
	cli(
		['plan', 'save', subject],
		JSON.stringify({
			requirements: [{ id: 'R1', text: 'The quote is 240.', source: 'ticket.md' }],
			tests: [
				{
					id: 'T1',
					title: 'Quote',
					requirementIds: ['R1'],
					capability: 'http',
					operations: ['read_catalog'],
					dependsOn: [],

					body: 'Read the quote.',
					assertions: [
						{
							id: 'A1',
							check: 'The quote is 240.',
							checkKind: 'deterministic',
							observe: 'the quote',
							expected: '240',
						},
					],
				},
			],
			gaps: [],
		})
	)
	answer('completed')
} else throw Error(`Unknown role: ${role}`)
