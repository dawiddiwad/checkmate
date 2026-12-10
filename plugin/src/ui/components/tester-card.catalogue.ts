import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { markGlyph, statusMark, wordMark } from './status-mark.ts'
import { meter, testerCard, timeline } from './tester-card.ts'

export const examples: Array<[string, Html | string]> = [
	[
		'testerCard running',
		testerCard({
			id: 'tester-a1',
			key: 'explorer:a1',
			href: '#',
			label: 'a1',
			mark: statusMark({ state: 'running' }),
			phase: 'test · 14 min 9 s',
			line: 'In its test turn. No activity line yet.',
			stats: [html`turns ${meter({ done: 1, total: 2 })} 1 of 2`, 'cost $0.04'],
		}),
	],
	[
		'testerCard done',
		testerCard({
			id: 'tester-a2',
			key: 'explorer:a2',
			href: '#',
			label: 'a2',
			mark: statusMark({ state: 'passed', label: 'Finished' }),
			phase: 'study · 3 min',
			line: 'Studied the checkout and the coupon rules.',
			stats: [html`turns ${meter({ done: 2, total: 2 })} 2 of 2`, 'cost —'],
			done: true,
		}),
	],
	[
		'testerCard waits on you',
		testerCard({
			id: 'tester-a3',
			key: 'explorer:a3',
			href: '#',
			label: 'a3',
			mark: wordMark({ state: 'asks', label: 'Asks' }),
			phase: 'test · 25 min 17 s',
			line: 'Asks to run: node scripts/seed-cart.js · waits 2 min',
			stats: ['cost —'],
			waitsOnYou: true,
		}),
	],
	[
		'timeline',
		timeline({
			label: 'After the replicants',
			events: [
				{
					id: 'p-1',
					key: 'phase:record',
					href: '#',
					label: 'record',
					mark: markGlyph('run'),
					text: 'Runs now.',
					meta: 'running',
					current: true,
				},
				{
					id: 'p-2',
					key: 'phase:verify',
					href: '#',
					label: 'verify',
					mark: markGlyph('none'),
					text: 'Did not run.',
					meta: 'not run',
					dim: true,
				},
			],
		}),
	],
]
