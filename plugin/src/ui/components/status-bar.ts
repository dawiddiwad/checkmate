import type { Context, Page, Section } from '../layout.ts'
import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { markGlyph } from './status-mark.ts'

export type StatusBar = { context: Context; page: Page }

function switchForm(context: Context, name: 'theme' | 'effects', value: string, label: string, title: string) {
	return html`<form method="post" action="/theme" class="e84-prompt__form" data-theme-form>
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="back" value="${context.path}" />
		<button class="e84-btn e84-btn--quiet" name="${name}" value="${value}" title="${title}" aria-label="${title}">
			${label}
		</button>
	</form>`
}

function themeForms(context: Context) {
	const contrast = context.theme === 'contrast'
	const off = context.effects === 'off'
	return html`${switchForm(
		context,
		'theme',
		contrast ? 'crt' : 'contrast',
		contrast ? 'Theme:Contrast' : 'Theme:CRT',
		'Switch the CRT theme and the contrast theme'
	)}${switchForm(context, 'effects', off ? 'on' : 'off', off ? 'FX:Off' : 'FX:On', 'Switch the screen effects on and off')}`
}

function promptStatus(context: Context) {
	const back = encodeURIComponent(context.path)
	const waiting = context.queueCount
	const actor = context.actor
		? html`<a class="e84-prompt__actor" href="/actor?back=${back}" title="${context.actor}. Change your name"
				>${context.actor}</a
			>`
		: html`<a class="e84-prompt__actor e84-hot" href="/actor?back=${back}">Set your name</a>`
	return html`<div class="e84-prompt__status">
		<a
			class="e84-prompt__link"
			href="${context.requests.runningChat ? `/chats/${context.requests.runningChat}` : '/chats'}"
			title="The chat that is active now"
			data-region="request-link"
			${context.requests.running ? '' : html`hidden`}
			>${context.requests.running ? html`${markGlyph('run')}<span>Chat<span class="e84-prompt__long"> · working</span></span>` : ''}</a
		>
		<a
			class="e84-prompt__link e84-hot"
			href="/permissions"
			title="Permission requests of replicants that wait for you"
			data-region="permissions-link"
			${context.permissions ? '' : html`hidden`}
			>${markGlyph('you')}${context.permissions} ${context.permissions === 1 ? 'permission' : 'permissions'}</a
		>
		<a
			class="e84-prompt__link e84-hot"
			href="${
				context.requests.unread === 1 && context.requests.firstUnreadChat
					? `/chats/${context.requests.firstUnreadChat}`
					: '/chats'
			}"
			title="Unread updates in your chats"
			aria-label="${context.requests.unread} unread chat updates"
			data-region="replies-link"
			${context.requests.unread ? '' : html`hidden`}
			>${context.requests.unread ? html`<span>${context.requests.unread}<span class="e84-prompt__long"> unread</span></span>` : ''}</a
		>
		<a
			class="e84-prompt__link e84-hot"
			href="/"
			title="Items that wait for you in all plans"
			data-region="nav-count"
			${waiting ? '' : html`hidden`}
			>${markGlyph('you')}<span
				>${waiting}<span class="e84-prompt__long"> ${waiting === 1 ? 'needs' : 'need'} you</span
				><span class="e84-prompt__all"> · all plans</span></span
			></a
		>
		<span class="e84-prompt__live" data-live hidden>Connecting</span>
		${actor} ${themeForms(context)}
	</div>`
}

function fkey(n: number, label: Html | string, href: string, current: boolean, attrs: Html | '' = '') {
	return html`<a
		class="e84-fkey${current ? ' e84-fkey--current' : ''}"
		href="${href}"
		data-fkey="${n}"
		${current ? html`aria-current="page"` : ''}
		${attrs}
		><span class="e84-fkey__n">${n}</span><span class="e84-fkey__l">${label}</span></a
	>`
}

function fbutton(n: number, label: string, attrs: Html) {
	return html`<button type="button" class="e84-fkey" data-fkey="${n}" ${attrs}>
		<span class="e84-fkey__n">${n}</span><span class="e84-fkey__l">${label}</span>
	</button>`
}

export function statusBar({ context, page }: StatusBar) {
	const path = page.crumbs?.length ? page.crumbs : [[page.title, null] as [string, null]]
	const at = (section: Section) => page.section === section
	const leave = page.back ?? '/'
	return html`<footer class="e84-bar" aria-label="Status bar">
		<div class="e84-prompt">
			<nav class="e84-prompt__path" aria-label="Where you are" data-where>
				<a class="e84-prompt__root" href="/" aria-label="Checkmate, home">C:\\Checkmate</a>
				<ol>
					${path.map(([label, href]) =>
						href
							? html`<li><a href="${href}">${label}</a></li>`
							: html`<li aria-current="page">${label}</li>`
					)}
				</ol>
				<span class="e84-prompt__end" aria-hidden="true">&gt;</span
				><span class="e84-cursor e84-blink" aria-hidden="true"></span>
			</nav>
			<span class="e84-prompt__say" aria-live="polite" data-say></span>
			<span class="e84-hints e84-prompt__hints" data-hints></span>
			${promptStatus(context)}
		</div>
		<nav class="e84-fbar" aria-label="Function keys">
			${fbutton(1, 'Help', html`data-keys-open`)} ${fkey(2, 'Plans', '/', at('home'))}
			${fkey(3, 'Runs', '/runs', at('runs'))} ${fkey(4, 'Chats', '/chats', at('chats'))}
			${fkey(
				5,
				html`Modem${context.running ? html` <b>${context.running}</b><span class="e84-sr"> running</span>` : ''}`,
				'/activity',
				at('activity'),
				html`data-region="activity-link"`
			)}
			${fkey(6, 'Log', '/log', at('log'))} ${fbutton(7, 'Find', html`data-find-open`)}
			<a
				class="e84-fkey e84-fkey--hot"
				href="${context.permissions ? '/permissions' : '/'}"
				data-fkey="8"
				title="Open what waits for you"
				><span class="e84-fkey__n">8</span><span class="e84-fkey__l">Answer</span></a
			>
			${fkey(9, 'Setup', '/settings', at('settings'))}
			<a class="e84-fkey" href="${leave}" data-fkey="10" title="Leave this view"
				><span class="e84-fkey__n">10</span><span class="e84-fkey__l">Quit</span></a
			>
		</nav>
	</footer>`
}
