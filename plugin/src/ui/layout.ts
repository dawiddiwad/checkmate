import type { Harness } from '../pi.ts'
import type { Html } from './html.ts'
import { confirmDialog } from './components/confirm-dialog.ts'
import { deleteDialog, undoNotice } from './components/delete-dialog.ts'
import { evidenceOverlay } from './components/evidence-viewer.ts'
import { findPalette } from './components/find-palette.ts'
import { keysHelp } from './components/keys-help.ts'
import { statusBar } from './components/status-bar.ts'
import { html } from './html.ts'

export type Theme = 'crt' | 'contrast'
export type Effects = 'auto' | 'on' | 'off'
export type Section = 'home' | 'activity' | 'runs' | 'log' | 'settings' | 'chats' | null

export type Context = {
	harness: Harness
	path: string
	csrf: string
	actor: string | null
	theme: Theme
	effects: Effects
	toast: string | null
	queueCount: number
	permissions: number
	requests: {
		running: string | null
		runningChat?: string | null
		unread: number
		firstUnread: string | null
		firstUnreadChat?: string | null
	}
	running: number
	cursor: number
	workspace: string
	testerRules: string
}

export type Page = {
	title: string
	section: Section
	subjects: string[]
	body: Html
	status?: number
	crumbs?: Array<[string, string | null]>
	frame?: Html | string
	nav?: Html
	head?: Html
	side?: Html
	back?: string | null
	address?: string
	viewer?: boolean
	drawer?: boolean
}

export function parentOf(page: Page) {
	if (page.back !== undefined) return page.back
	const links = page.crumbs?.filter(([, href]) => href) ?? []
	return links.at(-1)?.[1] ?? null
}

function cut(text: string) {
	return text.length > 120 ? `${text.slice(0, 119)}…` : text
}

function frameTitle(page: Page) {
	if (page.frame !== undefined) return page.frame
	const labels = page.crumbs?.map(([label]) => label) ?? []
	return labels.length ? labels.join('\\') : page.title
}

export function layout(context: Context, page: Page) {
	const effects = context.effects === 'auto' ? '' : html` data-effects="${context.effects}"`
	const back = parentOf(page)
	return html`<!doctype html>
		<html lang="en" data-theme="${context.theme}" ${effects}>
			<head>
				<meta charset="utf-8" />
				<meta name="viewport" content="width=device-width, initial-scale=1" />
				<meta name="color-scheme" content="dark" />
				<title>${page.title} · Checkmate</title>
				<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" />
				<link rel="stylesheet" href="/assets/style.css" />
				<script src="/assets/client.js" defer></script>
			</head>
			<body
				class="e84-app e84-bezel"
				data-subjects="${page.subjects.join(',')}"
				data-cursor="${context.cursor}"
				${back ? html`data-back="${back}"` : ''}
				${page.address ? html`data-address="${page.address}"` : ''}
			>
				<a class="e84-skip" href="#main">Skip to content</a>
				<div class="e84-glass e84-crt">
					${page.head ?? ''}
					<div class="e84-main${page.head ? ' e84-main--hero' : ''}${page.drawer ? ' has-drawer' : ''}">
						${page.nav ?? ''}
						<main id="main" class="e84-frame e84-frame--fill" tabindex="-1">
							<h1 class="e84-frame__title" data-frame-title>${frameTitle(page)}</h1>
							<div class="e84-frame__scroll" data-scroll>${page.body}</div>
						</main>
						${page.side ?? ''}
					</div>
					<div class="e84-saystrip" role="status" data-say-strip hidden></div>
					${context.toast ? html`<div class="e84-notice e84-notice--toast" role="status" data-toast title="${context.toast}">${cut(context.toast)}</div>` : ''}
					${statusBar({ context, page })}
				</div>
				<div class="e84-sr" aria-live="polite" data-announcer></div>
				${undoNotice()} ${keysHelp()} ${findPalette({ harness: context.harness })} ${confirmDialog()}
				${deleteDialog()} ${page.viewer ? evidenceOverlay : ''}
			</body>
		</html>`
}
