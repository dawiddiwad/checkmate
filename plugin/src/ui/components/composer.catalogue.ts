import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { composer } from './composer.ts'

export const examples: Array<[string, Html | string]> = [
	[
		'composer Claude Code',
		composer({
			csrf: 'catalogue',
			action: '#',
			selection: { harness: 'claude', model: 'sonnet', provider: null, effort: null, modelId: 'sonnet' },
		}),
	],
	[
		'composer Pi with provider and context',
		composer({
			csrf: 'catalogue',
			action: '#',
			selection: { harness: 'pi', model: 'gpt-5', provider: 'openai', effort: 'high', modelId: 'openai/gpt-5' },
			back: '#',
			attached: html`Plan <a href="#">checkout@2</a>`,
		}),
	],
]
