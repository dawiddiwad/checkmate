import type { Proposal, RequestRecord } from '../../requests.ts'
import type { Attrs, Html } from '../html.ts'
import { attributes, html, time } from '../html.ts'
import { chatMarkdown } from '../markdown.ts'
import { button } from './button.ts'
import { facts } from './facts.ts'
import { statusMark } from './status-mark.ts'

const endedStates = ['answered', 'failed', 'stopped', 'interrupted']
const stateLooks: Record<string, string> = {
	running: ' e84-turn--running',
	waiting: ' e84-turn--waiting',
	failed: ' e84-turn--failed',
}

function changeList(changes: RequestRecord['changes']) {
	return html`<ul>
		${changes.map(
			(change) => html`<li>${change.href ? html`<a href="${change.href}">${change.text}</a>` : change.text}</li>`
		)}
	</ul>`
}

function savedThisTurn(changes: RequestRecord['changes']) {
	if (!changes.length) return html`<p class="e84-turn__saved e84-muted" data-chat-saved>Saved this turn: nothing.</p>`
	return html`<div class="e84-turn__saved" data-chat-saved>
		<b class="e84-turn__saved-title">Saved this turn</b>
		${changeList(changes)}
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
		return html`<p class="e84-field__help" data-proposal-result>
			Dismissed by ${decision.by} ${time(decision.at)}.
		</p>`
	if (!result)
		return html`<p class="e84-field__help" data-proposal-result="running">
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
	return html`<p class="e84-field__help" data-proposal-result="${result.status}">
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
	return html`<div class="e84-turn__saved e84-turn__proposals" data-chat-proposals>
		<b class="e84-turn__saved-title">Proposed, you decide</b>
		<ul>
			${proposals.map(
				(shown) =>
					html`<li data-proposal="${shown.proposal.id}">
						<p class="e84-lower">${shown.description}</p>
						${shown.fields.length ? facts({ rows: shown.fields }) : ''}
						<pre class="e84-code__pre" tabindex="0">${shown.commandLine}</pre>
						${shown.stdin === null ? '' : html`<pre class="e84-code__pre" tabindex="0" data-proposal-stdin>${shown.stdin}</pre>`}
						${
							shown.proposal.decision
								? proposalOutcome(shown)
								: html`<div class="e84-actions">
										${form(shown.proposal, 'confirm', 'Confirm', true)}
										${form(shown.proposal, 'dismiss', 'Dismiss', false)}
									</div>`
						}
					</li>`
			)}
		</ul>
	</div>`
}

function permissionRequest(item: { command: string; href: string }) {
	return html`<section
		class="e84-frame e84-frame--single e84-frame--titled e84-frame--hot e84-turn__ask"
		data-chat-waiting
	>
		<h3 class="e84-frame__title">Permission request</h3>
		<p class="e84-lower">
			<strong class="e84-hot">Waiting for your permission.</strong> The chat asks to run this command.
		</p>
		<pre class="e84-code__pre" tabindex="0">${item.command}</pre>
		<p class="e84-field__help">
			If no one answers in about 10 minutes, Checkmate denies the command and the reply goes on without it.
		</p>
		<div class="e84-actions">${button({ label: 'Answer', href: item.href, emphasis: 'unblocks' })}</div>
	</section>`
}

function failureLines(failure: NonNullable<ChatTurn['failure']>) {
	return html`<div class="e84-turn__body">
			<p>${failure.cause}</p>
			${failure.detail ? html`<p class="e84-turn__detail">${failure.detail}</p>` : ''}
		</div>
		${failure.lines.length ? html`<pre class="e84-code__pre e84-turn__trace" tabindex="0">${failure.lines.join('\n')}</pre>` : ''}`
}

function stopForm(request: RequestRecord, csrf: string, back: string) {
	return html`<form class="e84-actions e84-turn__stop" method="post" action="/requests/${request.id}/stop">
		<input type="hidden" name="csrf" value="${csrf}" />
		<input type="hidden" name="return" value="${back}" />
		${button({ label: 'Stop', keyName: 'S', keySpoken: false, attrs: { type: 'submit', 'data-chat-stop': true } })}
	</form>`
}

function folded(key: string, summary: string, body: Html) {
	return html`<details class="e84-details e84-turn__fold" data-open-key="${key}">
		<summary>${summary}</summary>
		${body}
	</details>`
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
	const ended = endedStates.includes(request.state)
	const working = request.state === 'running' || request.state === 'waiting'
	const harness = request.harness === 'pi' ? 'Pi' : 'Claude Code'
	return html`<article
		class="e84-turns__pair"
		data-chat-turn
		tabindex="-1"
		aria-label="Turn ${number}"
		${attributes(rowAttrs)}
	>
		<article class="e84-turn e84-turn--user">
			<div class="e84-turn__who">
				<b class="e84-turn__speaker">You</b><span>${request.asker}</span>${time(request.askedAt)}
			</div>
			<div class="e84-turn__body"><p data-chat-content>${request.text}</p></div>
		</article>
		<article
			class="e84-turn e84-turn--assistant${stateLooks[request.state] ?? ''}"
			${ended ? html`data-chat-terminal="${request.state}"` : ''}
		>
			<div class="e84-turn__who">
				<b class="e84-turn__speaker">Checkmate</b>
				<span class="e84-turn__model"
					>${harness}${model ? ` · ${model}` : ''}${request.effort ? ` · ${request.effort}` : ''}</span
				>
				<span class="e84-turn__status">${statusMark({ state: request.state })}</span>
				<a href="${details}">Turn ${number}</a>
			</div>
			${request.reply ? html`<div class="e84-turn__body e84-md" data-chat-content>${chatMarkdown(request.reply)}</div>` : ''}
			${proposed(request.id, proposals, csrf, back)}
			${
				failure
					? failureLines(failure)
					: request.reason
						? html`<p class="e84-turn__body e84-muted">${request.reason}</p>`
						: ''
			}
			${request.state === 'waiting' ? html`<p class="e84-turn__body" data-chat-waiting-behind>${waitingBehind}</p>` : ''}
			${request.state === 'running' ? html`<p class="e84-turn__body">Working…</p>` : ''}
			${permissions.map(permissionRequest)} ${ended ? savedThisTurn(request.changes) : ''}
			${
				request.activity.length
					? folded(
							`activity:${request.id}`,
							`Activity (${request.activity.length})`,
							html`<ol class="e84-turn__activity">
								${request.activity.map((entry) => html`<li>${entry.line}</li>`)}
							</ol>`
						)
					: ''
			}
			${
				request.changes.length
					? folded(
							`changes:${request.id}`,
							`Changes (${request.changes.length})`,
							html`<div class="e84-turn__changes">${changeList(request.changes)}</div>`
						)
					: ''
			}
			${working ? stopForm(request, csrf, back) : ''}
		</article>
	</article>`
}
