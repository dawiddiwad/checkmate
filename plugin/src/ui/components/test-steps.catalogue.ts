import type { Html } from '../html.ts'
import { testSteps } from './test-steps.ts'

export const examples: Array<[string, Html | string]> = [
	[
		'body only',
		testSteps({
			testId: 'T1',
			body: 'Open the sign-in page, enter valid credentials, and submit.',
			assertions: [{ id: 'A1', check: 'The account page shows the name.', checkKind: 'agent_observation' }],
		}),
	],
	[
		'steps with environments',
		testSteps({
			testId: 'T2',
			body: '**Given** a cart with one item\n**When** two users check out\n**Then** each sees one order',
			steps: [
				{
					id: 'S1',
					body: 'Sign in as the buyer and pay.',
					target: 'shop@3',
					instance: 'staging',
					accountRole: { label: 'buyer' },
					assertions: [{ id: 'A1', check: 'The order is confirmed.', checkKind: 'agent_observation' }],
				},
				{
					id: 'S2',
					body: 'Open the back office and read the order list.',
					target: 'backoffice',
					accountRole: { label: 'clerk', kind: 'staff' },
					assertions: [
						{
							id: 'A2',
							check: 'The order list has one new order.',
							checkKind: 'deterministic',
							expected: '1',
						},
					],
				},
			],
			assertions: [],
		}),
	],
]
