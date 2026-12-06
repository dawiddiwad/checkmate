import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { frame, sectionHeading } from './frame.ts'

const body = html`<p class="e84-note">The first test starts when you save the change.</p>`

export const examples: Array<[string, Html | string]> = [
	['frame with a title', frame({ title: 'Totals', body })],
	['frame without a title', frame({ body })],
	['frame that waits on you', frame({ title: 'Decision', waitsOnYou: true, body })],
	['frame for a failure', frame({ title: 'Failure', danger: true, body })],
	['sectionHeading', sectionHeading({ title: 'Rules', count: 4 })],
]
