import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { formButton } from './button.ts'
import { instanceCard, instanceCards } from './instance-card.ts'
import { statusMark } from './status-mark.ts'

export const examples: Array<[string, Html | string]> = [
	[
		'instanceCards',
		instanceCards([
			instanceCard({
				id: 'local',
				mark: statusMark({ state: 'active' }),
				address: 'http://127.0.0.1:4173',
				note: 'Local fixture · references none · added by qa-lead 3 d',
				action: formButton({ label: 'Retire', inline: true }),
			}),
			instanceCard({
				id: 'staging',
				mark: statusMark({ state: 'active' }),
				address: 'web https://staging.example.com · org shop-next-staging',
				note: html`Salesforce sandbox staging · references <code>STAGING_LOGIN</code> · added by qa-lead 3 d`,
				action: formButton({ label: 'Retire', inline: true }),
			}),
			instanceCard({
				id: 'preview',
				mark: statusMark({ state: 'retired' }),
				address: 'http://127.0.0.1:4100',
				note: 'Old preview build · references none · added by checkmate-agent 9 d',
				action: html`<span class="e84-note">retired by qa-lead</span>`,
				retired: true,
			}),
		]),
	],
]
