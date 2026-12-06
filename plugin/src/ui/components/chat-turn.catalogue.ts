import type { Html } from '../html.ts'
import type { RequestRecord } from '../../requests.ts'
import type { ChatTurn } from './chat-turn.ts'
import { chatTurn } from './chat-turn.ts'

const at = new Date(Date.now() - 5 * 60_000).toISOString()

const request: RequestRecord = {
	id: 'R1',
	workId: '01JCATALOGUE00000000000000',
	text: 'Which tests failed on checkout?',
	context: { planId: 'checkout', record: null },
	asker: 'qa-lead',
	conversation: 'chat-1',
	harness: 'claude',
	model: 'sonnet',
	provider: null,
	effort: null,
	modelId: 'sonnet',
	askedAt: at,
	state: 'answered',
	sessionId: null,
	activity: [{ at, line: 'Read the run report' }],
	reply: '## Result\n\n**Two** tests failed: `T1` and `T2`.\n\n- T1 stops at the payment step.\n- T2 shows the wrong total.\n\n| Test | Outcome |\n| :--- | ---: |\n| T1 | failed |\n| T2 | failed |',
	observedModels: [],
	costUsd: 0.02,
	costPartial: false,
	startedAt: at,
	endedAt: at,
	reason: null,
	hint: null,
	denials: [],
	changes: [{ text: 'Answered Q1', command: 'plan answer', subject: 'plan:checkout', at, href: '#' }],
	proposals: [],
	read: true,
}

const turn: ChatTurn = {
	request,
	number: 1,
	details: '#',
	back: '#',
	csrf: 'catalogue',
	model: 'sonnet',
	failure: null,
	waitingBehind: '',
	permissions: [],
	proposals: [],
	rowAttrs: { 'data-key': 'request:R1', 'data-label': 'Turn 1' },
}

const proposal = {
	id: 'P1',
	command: 'plan approve',
	argv: ['plan', 'approve', 'checkout@2', '--rationale', 'The tests cover the ticket.'],
	stdin: null,
	description: 'plan approve checkout@2',
	fields: [],
	stamps: [],
	at,
	decision: null,
	ran: null,
	result: null,
}

export const examples: Array<[string, Html | string]> = [
	['chatTurn answered', chatTurn(turn)],
	[
		'chatTurn with an open and a decided proposal',
		chatTurn({
			...turn,
			proposals: [
				{
					proposal,
					description: proposal.description,
					fields: [],
					commandLine: "checkmate plan approve checkout@2 --rationale 'The tests cover the ticket.'",
					stdin: null,
					href: null,
				},
				{
					proposal: {
						...proposal,
						id: 'P2',
						command: 'scope drop',
						argv: ['scope', 'drop', 'checkout', 'R2'],
						description: 'scope drop checkout',
						decision: { decision: 'confirmed', by: 'qa-lead', at },
						result: { code: 0, status: 'completed', reasons: [], subject: 'checkout', workId: null, at },
					},
					description: 'scope drop checkout',
					fields: [],
					commandLine: 'checkmate scope drop checkout R2',
					stdin: null,
					href: '/plans/checkout',
				},
			],
		}),
	],
	[
		'chatTurn running with a permission request',
		chatTurn({
			...turn,
			number: 2,
			request: { ...request, id: 'R2', state: 'running', reply: null, changes: [], endedAt: null },
			permissions: [
				{
					command:
						'cd "/Users/qa-lead/dev/test automation/shop" && node \'/Users/qa-lead/dev/test automation/shop/.pi/git/github.com/dawiddiwad/checkmate/plugin/dist/checkmate.js\' status checkout',
					href: '#',
				},
			],
		}),
	],
	[
		'chatTurn waiting',
		chatTurn({
			...turn,
			number: 3,
			request: { ...request, id: 'R3', state: 'waiting', reply: null, activity: [], changes: [] },
			waitingBehind: 'It starts after turn 2.',
		}),
	],
	[
		'chatTurn failed',
		chatTurn({
			...turn,
			number: 4,
			request: { ...request, id: 'R4', state: 'failed', reply: null, changes: [], reason: 'The host stopped.' },
			failure: { cause: 'The host stopped.', lines: ['line one', 'line two'], detail: 'Check the host login.' },
		}),
	],
	[
		'chatTurn stopped',
		chatTurn({
			...turn,
			number: 5,
			request: {
				...request,
				id: 'R5',
				state: 'stopped',
				reply: null,
				changes: [],
				reason: 'Stopped by qa-lead.',
			},
		}),
	],
]
