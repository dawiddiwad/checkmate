import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type NoticeKind = 'warn' | 'info' | 'fail'

const look: Record<NoticeKind, string> = {
	info: 'e84-notice e84-notice--info',
	warn: 'e84-notice e84-notice--warn',
	fail: 'e84-notice e84-notice--error',
}

export function notice({ kind, content }: { kind: NoticeKind; content: Html | string }) {
	return html`<div class="${look[kind]}" role="${kind === 'info' ? 'status' : 'alert'}">
		<span class="e84-notice__mark" aria-hidden="true"></span><span class="e84-notice__text">${content}</span>
	</div>`
}
