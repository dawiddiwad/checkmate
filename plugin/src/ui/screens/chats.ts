import type { Store } from '../../store.ts'
import type { Chat, Proposal, RequestRecord, RequestSelection } from '../../requests.ts'
import { shellWord } from '../../contracts.ts'
import type { Env } from '../../sessions.ts'
import { chatOf, isUnread, listedChats } from '../../requests.ts'
import { explorationPermissions } from '../../permissions.ts'
import type { Attrs, Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { button } from '../components/button.ts'
import { chatTurn } from '../components/chat-turn.ts'
import { composer } from '../components/composer.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { key } from '../components/key.ts'
import { crumbBar } from '../components/page-heading.ts'
import { statusMark } from '../components/status-mark.ts'
import { ago, attributes, costText, glyph, html } from '../html.ts'
import { requestHref } from '../permissions.ts'
import { chatPreferences, waitingBehind } from '../../assistant.ts'
import { failureText, requestModelLabel } from '../requests.ts'

function title(text: string) {
	const line = text.split('\n')[0]
	return line.length > 80 ? `${line.slice(0, 79).trimEnd()}…` : line
}

function chatRowAttrs(key: string, href: string, label: string): Attrs {
	return { 'data-row': true, 'data-key': key, 'data-href': href, 'data-label': label }
}

function chatRow(key: string, href: string, label: string) {
	return attributes(chatRowAttrs(key, href, label))
}

function origin(request: RequestRecord) {
	const context = request.context
	const revision = context.planRevision ? `@${context.planRevision}` : ''
	const record = context.record
	const links = {
		plans: ['Plans', '/'],
		runs: ['Runs', '/runs'],
		activity: ['Activity', '/activity'],
		chats: ['Chats', '/chats'],
	}
	const page = context.page && links[context.page]
	const start =
		record?.kind === 'run' || record?.kind === 'exploration'
			? html`<a href="/${record.kind === 'run' ? 'runs' : 'explorations'}/${encodeURIComponent(record.id)}"
					>${record.kind} ${record.id}</a
				>`
			: context.planId
				? html`<a href="/plans/${encodeURIComponent(context.planId)}${revision}"
						>plan ${context.planId}${revision}</a
					>`
				: page
					? html`<a href="${page[1]}">${page[0]}</a>`
					: ''
	return start ? html`Started from ${start}` : ''
}

function commandOf(input: unknown, tool: string) {
	const command = typeof input === 'object' && input !== null ? (input as { command?: unknown }).command : undefined
	return typeof command === 'string' ? command : tool
}

// The record that a confirmed proposal names: its work, else the plan, run, or exploration of its reply.
function proposalHref(proposal: Proposal) {
	const result = proposal.result
	if (!result || result.status !== 'completed') return null
	if (result.workId) return `/work/${encodeURIComponent(result.workId)}`
	const subject = result.subject
	if (!subject) return null
	if (/^(run|result) /.test(proposal.command)) return `/runs/${encodeURIComponent(subject)}`
	if (/^(plan|gap|scope|claim) /.test(proposal.command)) return `/plans/${encodeURIComponent(subject.split('@')[0])}`
	if (/^explore |^harvest$/.test(proposal.command)) return `/explorations/${encodeURIComponent(subject)}`
	return null
}

// The page shows the stored text of a proposal. The proposal step refuses a control character and a character
// that changes the direction of text, so the text is what the command runs.
function shownProposals(request: RequestRecord) {
	return request.proposals.map((proposal) => ({
		proposal,
		description: proposal.description,
		fields: proposal.fields.map((field): [string, string] => [field.label, field.value]),
		commandLine: `checkmate ${proposal.argv.map(shellWord).join(' ')}${proposal.stdin === null ? '' : ' < the input below'}`,
		stdin: proposal.stdin,
		href: proposalHref(proposal),
	}))
}

function turn(store: Store, request: RequestRecord, context: Context, number: number, back: string) {
	const details = `/chats/${request.conversation}/messages/${request.id}`
	return chatTurn({
		request,
		number,
		details,
		back,
		csrf: context.csrf,
		model: requestModelLabel(request),
		failure: request.state === 'failed' ? failureText(request) : null,
		waitingBehind: request.state === 'waiting' ? waitingBehind(store, request) : '',
		permissions: explorationPermissions(store, request.id)
			.filter((item) => !item.decision)
			.map((item) => ({ command: commandOf(item.input, item.tool), href: requestHref(item, back) })),
		proposals: shownProposals(request),
		rowAttrs: chatRowAttrs(`request:${request.id}`, details, `Turn ${number}`),
	})
}

function chatItem(chat: Chat, href: (chat: Chat) => string, selected?: string) {
	const last = chat.turns.at(-1)!
	const unread = chat.turns.filter(isUnread).length
	const first = title(chat.turns[0].text)
	const link = href(chat)
	const open = chat.id === selected
	return html`<a
		class="e84-chatitem${open ? ' e84-chatitem--selected' : ''}"
		id="chat-${chat.id}"
		href="${link}"
		${chatRow(`chat:${chat.id}`, link, first)}
		${open ? html`aria-current="page"` : ''}
		><span class="e84-chatitem__title">${first}</span
		><span class="e84-chatitem__meta"
			>${unread ? html`<span class="e84-chatitem__unread">${unread} unread</span> · ` : ''}${statusMark({ state: last.state })}
			· ${ago(last.askedAt)} · ${chat.turns.length} ${chat.turns.length === 1 ? 'message' : 'messages'} ·
			<span title="Chat cost">${costText(chat.costUsd, chat.costPartial)}</span></span
		></a
	>`
}

function chatList(chats: Chat[], href: (chat: Chat) => string, empty: Html, selected?: string) {
	return html`<div class="e84-chatlist">
		${chats.length ? chats.map((chat) => chatItem(chat, href, selected)) : empty}
	</div>`
}

function globalChatHref({ id, context }: Chat) {
	return context.planChat && context.planId
		? `/plans/${context.planId}${context.planRevision ? `@${context.planRevision}` : ''}?chat=${id}`
		: `/chats/${id}`
}

function hint(name: string, label: string) {
	return html`<span class="e84-hint">${key({ name, spoken: false })} ${label}</span>`
}

const chatKeys = html`<section class="e84-frame e84-frame--single e84-frame--titled" aria-label="Keys">
	<h2 class="e84-frame__title">Keys</h2>
	<div class="e84-hints">
		${hint('↑↓', 'chats')} ${hint('→', 'open')} ${hint('←', 'back')} ${hint('N', 'new chat')} ${hint('S', 'stop')}
		${hint('/', 'find')} ${hint('?', 'keys')}
	</div>
</section>`

function workspace(view: 'thread' | 'new' | 'list', newHref: string, count: number, list: Html, conversation?: Html) {
	return html`<div class="e84-chat" data-chat-view="${view}">
		<aside class="e84-chat__side" aria-label="Conversations" data-chat-lane="list">
			<section class="e84-frame e84-frame--single e84-frame--titled e84-chat__list" data-region="chat-list">
				<h2 class="e84-frame__title">Chats ${count}</h2>
				<div class="e84-actions">
					${button({
						label: 'New chat',
						href: newHref,
						keyName: 'N',
						keySpoken: false,
						emphasis: 'primary',
						attrs: { ...chatRowAttrs('chat:new', newHref, 'New chat'), 'data-chat-new': true },
					})}
				</div>
				${list}
			</section>
			${chatKeys}
		</aside>
		${conversation || html`<div class="e84-chat__empty">${emptyNotice({ what: 'Choose a conversation.', next: 'Start a new chat to ask Checkmate.' })}</div>`}
	</div>`
}

export function chatsPage(store: Store, context: Context, params: URLSearchParams, env: Env): Page {
	const chats = listedChats(store)
	const fresh = params.has('new')
	return {
		title: 'Chats',
		frame: 'Chats',
		section: 'chats',
		subjects: ['requests'],
		back: fresh ? '/chats' : '/',
		body: workspace(
			fresh ? 'new' : 'list',
			'/chats?new=1',
			chats.length,
			chatList(chats, globalChatHref, html`<p class="e84-field__help">No chats yet.</p>`),
			fresh
				? newThread(context, '/chats', chatPreferences(store, env), {
						list: '/chats',
						screen: params.get('screen') ?? '',
					})
				: undefined
		),
	}
}

function chatSelection(store: Store, env: Env, chat: Chat) {
	const last = chat.turns.at(-1)!
	return chatPreferences(store, env, {
		harness: last.harness,
		model: last.provider && last.model ? `${last.provider}/${last.model}` : (last.model ?? undefined),
		effort: last.effort ?? undefined,
	})
}

function history(store: Store, context: Context, chat: Chat, back: string) {
	return html`<div
		class="e84-turns"
		data-region="chat-history"
		data-chat-history
		data-chat-lane="thread"
		role="region"
		aria-label="Conversation"
		tabindex="0"
	>
		${chat.turns.map((item, index) => turn(store, item, context, index + 1, back))}
	</div>`
}

function thread(
	store: Store,
	context: Context,
	env: Env,
	chat: Chat,
	options: { list: string; back: string; action: string; attached: Html | '' }
) {
	const last = chat.turns.at(-1)!
	return html`<section class="e84-thread" aria-label="Current conversation">
		<header class="e84-thread__head">
			<a class="e84-thread__back" href="${options.list}">${glyph('←')} All chats</a>
			<h2 class="e84-thread__title">${title(chat.turns[0].text)}</h2>
			<p class="e84-thread__cost" data-region="chat-cost">
				${statusMark({ state: last.state })}
				<span>Chat cost ${costText(chat.costUsd, chat.costPartial)}</span>
			</p>
		</header>
		${history(store, context, chat, options.back)}
		${composer({
			csrf: context.csrf,
			action: options.action,
			selection: chatSelection(store, env, chat),
			back: options.back,
			attached: options.attached,
		})}
	</section>`
}

function newThread(
	context: Context,
	action: string,
	selection: RequestSelection,
	options: { list: string; screen?: string; back?: string; attached?: Html | '' }
) {
	return html`<section class="e84-thread" aria-label="New chat">
		<header class="e84-thread__head">
			<a class="e84-thread__back" href="${options.list}">${glyph('←')} All chats</a>
			<h2 class="e84-thread__title">New chat</h2>
		</header>
		${composer({ csrf: context.csrf, action, selection, screen: options.screen, back: options.back, attached: options.attached })}
	</section>`
}

export function planChat(
	store: Store,
	context: Context,
	env: Env,
	options: { path: string; chats: Chat[]; chat: Chat | null; fresh: boolean; params: URLSearchParams }
) {
	const { path, chats, chat, fresh } = options
	const address = (key = '', value = '') => {
		const params = new URLSearchParams(options.params)
		params.delete('chat')
		params.delete('newChat')
		if (/^(chat|request):/.test(params.get('at') ?? '')) params.delete('at')
		if (key) params.set(key, value)
		if (value === 'list' && chat) params.set('at', `chat:${chat.id}`)
		const query = params.toString()
		return query ? `${path}?${query}` : path
	}
	const list = address('chat', 'list')
	const newChat = address('newChat', '1')
	const plan = decodeURIComponent(path.slice('/plans/'.length))
	const attached = html`Plan <a href="${path}">${plan}</a>`
	return {
		back: chat || fresh ? list : address(),
		frame: `${plan.split('@')[0]}\\Plan chats`,
		body: html`<section
			class="e84-chat-plan"
			aria-label="Plan chats"
			data-plan-chat="${path.slice('/plans/'.length).split('@')[0]}"
		>
			${crumbBar({
				crumbs: [
					['Plan', address()],
					[plan, null],
				],
			})}
			${workspace(
				chat ? 'thread' : fresh ? 'new' : 'list',
				newChat,
				chats.length,
				chatList(
					chats,
					(item) => address('chat', item.id),
					html`<p class="e84-field__help">No chats yet.</p>`,
					chat?.id
				),
				chat
					? thread(store, context, env, chat, {
							list,
							back: address('chat', chat.id),
							action: `${path}/chats/${encodeURIComponent(chat.id)}/turns`,
							attached,
						})
					: fresh
						? newThread(context, `${path}/chats`, chatPreferences(store, env), {
								list,
								back: newChat,
								attached,
							})
						: undefined
			)}
		</section>`,
	}
}

export function chatPage(store: Store, context: Context, id: string, env: Env): Page | null {
	const chat = chatOf(store, id)
	if (!chat) return null
	const list = `/chats?at=${encodeURIComponent(`chat:${id}`)}`
	const chats = listedChats(store)
	return {
		title: 'Chat',
		section: 'chats',
		back: list,
		subjects: ['requests', ...chat.turns.map((item) => `request:${item.id}`)],
		crumbs: [
			['Chats', '/chats'],
			['Chat', null],
		],
		frame: 'Chats',
		body: workspace(
			'thread',
			'/chats?new=1',
			chats.length,
			chatList(chats, globalChatHref, html``, id),
			thread(store, context, env, chat, {
				list,
				back: `/chats/${id}`,
				action: `/chats/${id}/turns`,
				attached: origin(chat.turns[0]),
			})
		),
	}
}
