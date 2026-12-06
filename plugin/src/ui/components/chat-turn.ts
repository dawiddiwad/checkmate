import type { Proposal, RequestRecord } from '../../requests.ts'
import type { Attrs } from '../html.ts'
import { attributes, html, time } from '../html.ts'
import { chatMarkdown } from '../markdown.ts'
import { button, formButton } from './button.ts'
import { facts } from './facts.ts'
import { statusMark } from './status-mark.ts'

// The record decides what this turn saved. The reply text does not.
function savedThisTurn(changes: RequestRecord['changes']) {
	if (!changes.length) return html`<p class="sc-help" data-chat-saved>Saved this turn: nothing.</p>`
	return html`<div class="sc-turn-saved" data-chat-saved>
		<b>Saved this turn</b>
		<ul>
			${changes.map(
				(change) =>
					html`<li>${change.href ? html`<a href="${change.href}">${change.text}</a>` : change.text}</li>`
			)}
		</ul>
	</div>`
}

// The texts of a proposal as the screen shows them.
export type ShownProposal = {
	proposal: Proposal
	description: string
	fields: Array<[string, string]>
	commandLine: string
	stdin: string | null
	href: string | null
}

function proposalOutcome({ proposal, href }: ShownProposal) {
	const { decision, result } = proposal
	if (!decision) return ''
	if (decision.decision === 'dismissed')
		return html`<p class="sc-help" data-proposal-result>Dismissed by ${decision.by} ${time(decision.at)}.</p>`
	if (!result)
		return html`<p class="sc-help" data-proposal-result="running">
			Confirmed by ${decision.by} ${time(decision.at)}. Checkmate runs it now.
		</p>`
	const reasons = result.reasons.join(' ') || result.status
	const outcome =
		result.status === 'completed'
			? 'The command completed'
			: result.status === 'needs_decision'
				? 'The command waits for a decision'
				: result.status === 'unknown'
					? `The command ran, and its end is not known: ${reasons}`
					: `The command failed: ${reasons}`
	return html`<p class="sc-help" data-proposal-result="${result.status}">
		Confirmed by ${decision.by} ${time(decision.at)}.
		${outcome}.${href ? html` <a href="${href}">Open the record</a>` : ''}
	</p>`
}

// What is reserved for a person, the assistant only proposes. The person confirms or dismisses each one here.
function proposed(requestId: string, proposals: ShownProposal[], csrf: string, back: string) {
	if (!proposals.length) return ''
	const form = (proposal: Proposal, action: 'confirm' | 'dismiss', label: string, primary: boolean) =>
		html`<form method="post" action="/requests/${requestId}/proposals/${proposal.id}/${action}">
			<input type="hidden" name="csrf" value="${csrf}" /><input type="hidden" name="return" value="${back}" />
			${button({ label, emphasis: primary ? 'primary' : undefined, attrs: { type: 'submit' } })}
		</form>`
	return html`<div class="sc-turn-saved sc-turn-proposals" data-chat-proposals>
		<b>Proposed, you decide</b>
		<ul>
			${proposals.map(
				(shown) =>
					html`<li data-proposal="${shown.proposal.id}">
						<div>
							<p>${shown.description}</p>
							${shown.fields.length ? facts({ rows: shown.fields }) : ''}
							<pre class="sc-code">${shown.commandLine}</pre>
							${shown.stdin === null ? '' : html`<pre class="sc-code" data-proposal-stdin>${shown.stdin}</pre>`}
							${
								shown.proposal.decision
									? proposalOutcome(shown)
									: html`<div class="sc-row-btns">
											${form(shown.proposal, 'confirm', 'Confirm', true)}
											${form(shown.proposal, 'dismiss', 'Dismiss', false)}
										</div>`
							}
						</div>
					</li>`
			)}
		</ul>
	</div>`
}

export type ChatTurn = {
	request: RequestRecord
	number: number
	details: string
	back: string
	csrf: string
	model: string
	failure: { cause: string; lines: string[]; detail: string | null } | null
	waitingBehind: string
	permissions: Array<{ command: string; href: string }>
	proposals: ShownProposal[]
	rowAttrs: Attrs
}

export function chatTurn({
	request,
	number,
	details,
	back,
	csrf,
	model,
	failure,
	waitingBehind,
	permissions,
	proposals,
	rowAttrs,
}: ChatTurn) {
	return html`<article
		class="sc-turn-pair"
		data-chat-turn
		tabindex="-1"
		aria-label="Turn ${number}"
		${attributes(rowAttrs)}
	>
		<div class="sc-turn is-ask">
			<div class="sc-turn-h">You ${time(request.askedAt)}</div>
			<div class="sc-turn-b"><p data-chat-content>${request.text}</p></div>
		</div>
		<div
			class="sc-turn"
			${['answered', 'failed', 'stopped', 'interrupted'].includes(request.state) ? html`data-chat-terminal="${request.state}"` : ''}
		>
			<div class="sc-turn-h">
				Checkmate
				<span
					>${request.harness === 'pi' ? 'Pi' : 'Claude Code'}${model ? ` · ${model}` : ''}${request.effort ? ` · ${request.effort}` : ''}</span
				>
				<span class="sc-turn-status"
					>${request.state === 'answered' ? '' : statusMark({ state: request.state })}
					<a href="${details}">Turn ${number}</a></span
				>
			</div>
			${request.reply ? html`<div class="sc-turn-b sc-markdown" data-chat-content>${chatMarkdown(request.reply)}</div>` : ''}
			${proposed(request.id, proposals, csrf, back)}
			${['answered', 'failed', 'stopped', 'interrupted'].includes(request.state) ? savedThisTurn(request.changes) : ''}
			${request.state === 'waiting' ? html`<p class="sc-help" data-chat-waiting-behind>${waitingBehind}</p>` : ''}
			${request.state === 'running' ? html`<p class="sc-help">Working…</p>` : ''}
			${permissions.map(
				(item) =>
					html`<div class="sc-notice is-warn sc-turn-ask" data-chat-waiting>
						<div>
							<p><strong>Waiting for your permission.</strong> The chat asks to run this command.</p>
							<pre class="sc-code">${item.command}</pre>
							<p class="sc-help">
								If no one answers in about 10 minutes, Checkmate denies the command and the reply goes
								on without it.
							</p>
						</div>
						${button({ label: 'Answer', href: item.href, emphasis: 'unblocks' })}
					</div>`
			)}
			${
				request.activity.length
					? html`<details data-open-key="activity:${request.id}">
							<summary>Activity (${request.activity.length})</summary>
							<ol class="sc-activity">
								${request.activity.map((entry) => html`<li>${entry.line}</li>`)}
							</ol>
						</details>`
					: ''
			}
			${
				failure
					? html`<p class="sc-notice is-error">${failure.cause}</p>
							${failure.detail ? html`<p class="sc-help">${failure.detail}</p>` : ''}${failure.lines.length ? html`<pre class="sc-code">${failure.lines.join('\n')}</pre>` : ''}`
					: request.reason
						? html`<p class="sc-notice">${request.reason}</p>`
						: ''
			}
			${
				request.changes.length
					? html`<details data-open-key="changes:${request.id}">
							<summary>Changes (${request.changes.length})</summary>
							<ul>
								${request.changes.map((change) => html`<li>${change.href ? html`<a href="${change.href}">${change.text}</a>` : change.text}</li>`)}
							</ul>
						</details>`
					: ''
			}
			${request.state === 'running' || request.state === 'waiting' ? html`<form method="post" action="/requests/${request.id}/stop"><input type="hidden" name="csrf" value="${csrf}" /><input type="hidden" name="return" value="${back}" />${formButton({ label: 'Stop', attrs: { type: 'submit' } })}</form>` : ''}
		</div>
	</article>`
}
