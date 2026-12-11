import { actDialog, actKey, actionsKey } from './actions.js'
import { bulkOptions } from './bulk.js'
import { confirmDialog, confirmKey } from './confirm-dialog.js'
import { choose, hideExtra, optionsNow, trapDrawerFocus } from './drawer.js'
import { openerOf, trapViewer, viewer, viewerKey } from './evidence-viewer.js'
import { findDialog, findKey, openFind } from './find.js'
import { glyphHtml } from './format.js'
import { fieldError } from './forms.js'
import { pushLayer } from './layers.js'
import { modifierKeys, moveOn } from './move-on.js'
import {
	back,
	current,
	deeper,
	foldOf,
	jumpSection,
	leap,
	listRows,
	mark,
	openItem,
	rowsAt,
	sections,
	step,
	stepItem,
} from './navigation.js'
import { canChoose } from './navigator.js'
import { pageForm, pageFormKey } from './page-form.js'
import { recordKeys } from './records.js'
import { body, chatPage, chatView, review, state } from './page-state.js'
import { extend, toggleSelect } from './picks.js'
import { setSay, showHints, tell } from './status-bar.js'

export const keysDialog = document.querySelector('[data-keys]')

function openKeys() {
	if (keysDialog.open) return keysDialog.close()
	pushLayer('keys')
	keysDialog.showModal()
	keysDialog.querySelector('[data-keys-close]').focus()
}

const arrows = (event) => event.key === 'ArrowUp' || event.key === 'ArrowDown'

const rowKeys = (event) => arrows(event) || event.key === 'j' || event.key === 'k'

const down = (event) => (event.key === 'ArrowDown' || event.key === 'j' ? 1 : -1)

const plain = (event) => !event.shiftKey && !event.ctrlKey && !event.metaKey

const editLink = () => document.querySelector('[data-edit-key]')

export const keyTable = [
	{
		cap: '↑↓',
		caps: ['↑', '↓', 'J', 'K'],
		help: 'Move the highlight through the rows where you are: the plans, the navigator, the records, the sections of a page, the files. The highlight crosses the section headings. J moves down and K moves up.',
		test: (event) => rowKeys(event) && !event.shiftKey && rowsAt().length > 0,
		run: (event) => step(down(event)),
		hint: () =>
			rowsAt().length > (state.level === 'detail' || state.level === 'viewer' ? 1 : 0)
				? {
						nav: 'views',
						list:
							chatView === 'thread' && state.chatLane === 'thread'
								? 'turns'
								: chatPage
									? 'chats'
									: review
										? 'records'
										: 'rows',
						detail: 'sub-records',
						viewer: 'files',
					}[state.level]
				: null,
	},
	{
		caps: ['Home', 'End', 'PgUp', 'PgDn'],
		help: 'Go to the first or the last row where you are. Page Up and Page Down move ten rows.',
		test: (event) =>
			['Home', 'End', 'PageUp', 'PageDown'].includes(event.key) && plain(event) && rowsAt().length > 0,
		run: (event) => leap(event.key),
		hint: () => null,
	},
	{
		cap: '→',
		caps: ['→', 'Enter'],
		help: 'Go one step deeper: open the plan, enter the list, open the record. On a file of evidence, the first press shows its preview and the next press opens its full view. An area of rules or a section of a page expands. Enter on an open section collapses it.',
		test: (event) => event.key === 'ArrowRight' || event.key === 'Enter',
		run: deeper,
		hint: () => {
			const row = current()
			if (!row) return null
			if (state.level === 'nav') return row.getAttribute('aria-expanded') === 'false' ? 'expand' : 'enter list'
			if (state.level === 'detail')
				return row.dataset.href ? ('preview' in row.dataset ? 'preview' : 'view') : null
			if (state.level === 'viewer') return openerOf(row) ? 'full view' : null
			if (row.classList.contains('is-many') || row.querySelector(':scope > .e84-row__options--asks'))
				return 'options'
			if (row.matches('[data-evidence]')) return openerOf(row) ? 'full view' : null
			if (row.dataset.href) return 'open'
			return foldOf(row) && !foldOf(row).open ? 'expand' : null
		},
	},
	{
		cap: '←',
		caps: ['←', 'Esc'],
		help: 'Go one step back: from the full view of evidence to its preview, from the preview to the files of the record, close the record, return to the navigator, return to the plans. An area or a section collapses. Esc first clears a selection.',
		test: (event) => event.key === 'ArrowLeft' || event.key === 'Escape',
		run: back,
		hint: () =>
			state.level === 'list' && current() && foldOf(current())?.open
				? 'collapse'
				: (state.level === 'list' && review) ||
					  state.level === 'detail' ||
					  state.level === 'viewer' ||
					  body.dataset.back
					? 'back'
					: null,
	},
	{
		cap: '[ ]',
		caps: ['[', ']'],
		help: 'Go to the first row of the previous or next section: a group of the list, a part of the navigator, or a part of the plan page.',
		test: (event) => (event.key === '[' || event.key === ']') && plain(event) && rowsAt().length > 0,
		run: (event) => jumpSection(event.key === ']' ? 1 : -1),
		hint: () =>
			(state.level === 'list' || state.level === 'nav') && sections().starts.length > 1 ? 'sections' : null,
	},
	{
		cap: 'N P',
		caps: ['N', 'P'],
		help: 'On an open item, open the next or previous item of its list. The list and its order stay the same.',
		test: (event) => (event.key === 'n' || event.key === 'p') && plain(event),
		run: (event) => stepItem(event.key === 'n' ? 1 : -1),
		hint: () => (openItem() ? 'next item' : null),
	},
	{
		caps: ['1', '2', '3', '…', '9'],
		help: 'Choose an option of the highlighted record. The options are numbered from left to right as shown. An option that records a decision asks first, and Enter records it. When the record has no options and the page waits for a decision, the numbers choose the decision. When records are selected, the numbers act on the selection, and an action on more than one record asks first. On a rule or an area in the navigator, choose a build column; the same number again shows all builds.',
		test: (event) => /^[1-9]$/.test(event.key),
		run: (event) => choose(Number(event.key)),
		hint: () => {
			const selection = bulkOptions().length
			if (selection && (state.level === 'list' || state.level === 'nav'))
				return [selection === 1 ? '1' : `1–${selection}`, 'selection']
			if (state.level === 'nav' && canChoose(current('nav')?.dataset.target)) {
				const count = current('nav').querySelectorAll('[data-mark]').length
				return count ? [count === 1 ? '1' : `1–${count}`, 'builds'] : null
			}
			const count = optionsNow().length
			return count ? [count === 1 ? '1' : `1–${count}`, 'options'] : null
		},
	},
	{
		cap: 'Space',
		caps: ['Space'],
		help: 'Select or unselect the highlighted record, to act on several records at once.',
		test: (event) =>
			event.key === ' ' && !event.shiftKey && Boolean(review) && state.level === 'list' && listRows().length > 0,
		run: toggleSelect,
		hint: () => (state.level === 'list' && current()?.dataset.pick ? 'select' : null),
	},
	{
		caps: ['Shift+↑', 'Shift+↓'],
		help: 'Select the records on the way, from the highlighted record.',
		test: (event) => arrows(event) && event.shiftKey && Boolean(review) && state.level === 'list',
		run: (event) => extend(down(event)),
		hint: () => null,
	},
	{
		cap: 'E',
		caps: ['E'],
		help: 'Edit the record of the page: the plan, the request of a plan with no revision yet, or the target. The page shows the Edit button.',
		test: (event) => event.key === 'e' && plain(event),
		run: () => (editLink() ? location.assign(editLink().href) : tell('Nothing to edit here.')),
		hint: () => null,
	},
	{
		cap: '/',
		caps: ['/', 'Ctrl+K'],
		help: 'Find a plan, a defect, or a question, or ask Checkmate. In the find bar, Up and Down move in the results, Enter opens one, Left and Right move the caret, and Esc closes it.',
		test: (event) => event.key === '/' || ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k'),
		run: () => openFind(),
		hint: () => 'find',
	},
	{
		cap: '?',
		caps: ['?'],
		help: 'Show or close this list of keys.',
		test: (event) => event.key === '?',
		run: openKeys,
		hint: () => 'keys',
	},
]

const viewerTable = [
	{ caps: ['↑', '↓', 'J', 'K', 'N', 'P'], help: 'Show the previous or next evidence of the page.' },
	{ caps: ['←', 'Esc'], help: 'Close the full view. The highlight returns to the preview of the same file.' },
	{ caps: ['PgUp', 'PgDn', 'Home', 'End'], help: 'Scroll the file.' },
	{ caps: ['W'], help: 'Wrap the lines of a text file, or stop the wrap.' },
	{ caps: ['+', '-', '0'], help: 'Zoom in, zoom out, or fit an image to the window.' },
	{ caps: ['Space'], help: 'Play or pause a video.' },
]

export function viewerHints() {
	const tool = { image: ['+ -', 'zoom'], text: ['W', 'wrap'], html: ['W', 'wrap'] }[viewer.dataset.kind]
	return [['↑↓', 'files'], ['←', 'preview'], ...(tool ? [tool] : []), ['?', 'keys']]
}

const fieldTable = [
	{ caps: ['Enter'], help: 'Send a one-line answer, a reason, or a name.' },
	{ caps: ['Shift+Enter'], help: 'Start a new line.' },
	{ caps: ['Ctrl+Enter'], help: 'Send a larger form. In a rationale, go to the numbered decisions.' },
	{ caps: ['Esc'], help: 'Leave the field. The text stays in the field.' },
	{ caps: ['←', '→'], help: 'Move the caret. The arrows do not move the highlight while you type.' },
]

function keyCaps(caps) {
	return caps.map((cap) => `<kbd class="e84-key">${glyphHtml(cap)}</kbd>`).join('')
}

function keysTable() {
	const row = (entry) =>
		`<tr><th scope="row"><span class="e84-keyset">${keyCaps(entry.caps)}</span></th><td>${entry.help}</td></tr>`
	return `<table class="e84-table e84-keys">${keyTable.map(row).join('')}<tr><th scope="row" colspan="2" class="e84-keys__sub">In the full view of evidence</th></tr>${viewerTable.map(row).join('')}<tr><th scope="row" colspan="2" class="e84-keys__sub">In a text field</th></tr>${fieldTable.map(row).join('')}<tr><th scope="row" colspan="2" class="e84-keys__sub">In an edit form and after an archive</th></tr>${recordKeys.map(row).join('')}</table><p class="e84-note">F1 to F10 press the keys of the bar at the bottom. Tab and Shift+Tab move between the regions: the navigator, the list, the record, and the status bar. The navigator and the list each keep one stop at the highlighted row, so Tab returns to the same row. Inside a region the arrows move. Each action also works with the mouse.</p>`
}

export function typingIn(target) {
	return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
}

function sendKey(event) {
	const owner = event.target.closest?.('form')
	if (!owner) return false
	event.preventDefault()
	if (!owner.reportValidity()) return true
	if (owner.matches('[data-verdict-form]') && !owner.dataset.confirming) {
		owner.querySelector('[data-choose] button')?.focus()
		return true
	}
	const asks = owner.querySelector('button[data-ask-title]')
	if (asks) {
		asks.click()
		return true
	}
	owner.requestSubmit(owner.dataset.confirming ? owner.querySelector('[data-confirm-submit]') : undefined)
	return true
}

function fieldKey(event) {
	const target = event.target
	const form = target.closest('[data-field-form]')
	if (event.key === 'Escape') {
		event.preventDefault()
		const row = target.closest('[data-row]')
		if (row) {
			hideExtra(row)
			mark(row, 'list')
		} else if (target.closest('[data-chat-composer]') && current('list')) mark(current('list'), 'list')
		else target.blur()
		return showHints()
	}
	if (form && event.key === 'Enter' && !event.shiftKey && target.tagName === 'TEXTAREA') {
		event.preventDefault()
		if (!target.value.trim()) return fieldError(target, 'Write the text first, then press Enter.')
		form.requestSubmit()
	}
}

function functionKey(event) {
	const match = /^F(\d{1,2})$/.exec(event.key)
	if (!match || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return false
	const key = document.querySelector(`[data-fkey="${match[1]}"]`)
	if (!key) return false
	event.preventDefault()
	const tabs = key.matches('[aria-current="page"]') ? [...document.querySelectorAll('[data-page-tabs] a')] : []
	const next = tabs[(tabs.findIndex((tab) => tab.matches('[aria-current="page"]')) + 1) % tabs.length]
	;(next ?? key).click()
	return true
}

export function attachKeyboard() {
	document.querySelector('[data-keys-table]').innerHTML = keysTable()
	document.addEventListener('keydown', (event) => functionKey(event), true)
	document.addEventListener('keydown', (event) => {
		if (!keysDialog.open && trapViewer(event)) return
		if (viewer && !viewer.hidden && !keysDialog.open) {
			if (event.key !== '?') return viewerKey(event)
			event.preventDefault()
			return openKeys()
		}
		if (confirmDialog.open) return confirmKey(event)
		if (!actDialog() && !findDialog.open && !keysDialog.open && trapDrawerFocus(event)) return
		if (!modifierKeys.includes(event.key) && moveOn()) return event.preventDefault()
		if (actDialog()) return actKey(event, actDialog())
		if (findDialog.open) return findKey(event)
		if (pageForm && !keysDialog.open && pageFormKey(event)) return
		if (keysDialog.open) {
			if (event.key === '?' || event.key === 'ArrowLeft') {
				event.preventDefault()
				keysDialog.close()
			}
			return
		}
		if (event.defaultPrevented || event.altKey) return
		const target = event.target.closest?.('dialog:not([open])') ? body : event.target
		if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && sendKey(event)) return
		if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
			event.preventDefault()
			return openFind()
		}
		if (typingIn(target)) return fieldKey(event)
		if (event.ctrlKey || event.metaKey) return
		if (target.closest?.('[data-actions]') && actionsKey(event)) return
		const fold = target.matches?.('details:not([data-menu]) > summary') ? target.parentElement : null
		if (fold && (event.key === 'ArrowRight' || (event.key === 'ArrowLeft' && fold.open))) {
			fold.open = event.key === 'ArrowRight'
			return event.preventDefault()
		}
		const menu = document.querySelector('details[data-menu][open]') ?? target.closest?.('details[open]:not(.fold)')
		if (menu && (event.key === 'Escape' || (event.key === 'ArrowLeft' && !menu.matches('[data-menu]')))) {
			menu.open = false
			menu.querySelector('summary').focus()
			return event.preventDefault()
		}
		const inRecords =
			target.closest?.('[data-row], [data-nav], [data-sub], [data-vfile]') ||
			target === body ||
			target.id === 'main'
		const chatTurn = target.closest?.('[data-chat-turn]')
		const chatControl = target.closest?.('a, button, summary, [role="region"]')
		if (chatTurn?.contains(chatControl) && (event.key === 'Enter' || event.key === ' ' || /^Arrow/.test(event.key)))
			return
		if (!inRecords && (event.key === 'Enter' || event.key === ' ')) return
		const leavesFold = fold && event.key === 'ArrowLeft'
		if (!inRecords && !leavesFold && /^Arrow/.test(event.key) && target.closest?.('form, details, .e84-menu__list'))
			return
		const entry = keyTable.find((each) => each.test(event))
		if (!entry) return
		event.preventDefault()
		setSay('')
		if (!/^[1-9]$/.test(event.key)) state.gone = null
		entry.run(event)
	})
	document.addEventListener('click', (event) => {
		if (event.target.closest('[data-keys-open]')) openKeys()
		if (event.target.closest('[data-keys-close]')) keysDialog.close()
	})
}
