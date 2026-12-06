import type { Store } from '../../store.ts'
import type { Permission } from '../../permissions.ts'
import { explorationPermissions, openPermissions, permissionOf, permissionRules } from '../../permissions.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import type { PermissionRefusal } from '../permissions.ts'
import { blockingBanner } from '../components/banner.ts'
import { button, formButton } from '../components/button.ts'
import { drawerHead } from '../components/drawer.ts'
import { facts } from '../components/facts.ts'
import { crumbBar, heading } from '../components/page-heading.ts'
import { heldNotice } from '../forms.ts'
import { statusMark } from '../components/status-mark.ts'
import { ago, html, time } from '../html.ts'
import {
	askBadge,
	askHeading,
	askTitle,
	asked,
	askerName,
	askerPath,
	breakAtSlashes,
	choicesOf,
	decisionPill,
	hidden,
	nextOpen,
	optionOf,
	recordPath,
	requestHref,
	requestName,
	rulesLines,
	stateOf,
	stateText,
	waitsFor,
} from '../permissions.ts'

const decidedShown = 20

function requestRow(item: Permission, current: Permission, from: string | null) {
	const here = requestName(item) === requestName(current)
	const open = !item.decision
	return html`<a
		class="e84-row${open ? ' e84-row--blocking' : ' e84-row--dim'}${here ? ' is-open' : ''}"
		href="${requestHref(item, from, !open)}"
		${here ? html`aria-current="page"` : ''}
		><span class="e84-row__check"></span><span class="e84-row__mark">${open ? askBadge() : decisionPill(item)}</span
		><span class="e84-row__id">${requestName(item)}</span
		><span class="e84-row__title" title="${askTitle(item)}">${askTitle(item)}</span
		><span class="e84-row__meta">${open ? waitsFor(item) : (item.decision?.text ?? '')}</span></a
	>`
}

function requestGroup(title: string, items: Permission[], current: Permission, from: string | null) {
	if (!items.length) return ''
	return html`<h2 class="e84-group">${title}<b>${items.length}</b></h2>
		${items.map((item) => requestRow(item, current, from))}`
}

function requestList(store: Store, item: Permission, from: string | null) {
	const open = openPermissions(store)
	const decided = explorationPermissions(store, item.askerId)
		.filter((each) => each.decision)
		.reverse()
		.slice(0, decidedShown)
	const shown = [...open, ...decided]
	const at = shown.findIndex((each) => requestName(each) === requestName(item)) + 1
	return html`<div class="e84-perms" data-region="permission-list">
		${
			open.length
				? blockingBanner({
						count: open.length,
						title:
							open.length === 1 ? 'Permission request waits on you' : 'Permission requests wait on you',
						text: '',
						action: 'Answer',
						href: requestHref(open[0], from),
					})
				: ''
		}
		<p class="e84-lede">A tester asks before it uses a tool you did not allow.</p>
		<nav class="e84-list" aria-label="Permission requests">
			<div class="e84-frame__head" aria-hidden="true">
				<span></span><span>St</span><span>Id</span><span>Request</span
				><span class="e84-perms__state">State</span>
			</div>
			${requestGroup('Asking now', open, item, from)} ${requestGroup('Decided', decided, item, from)}
		</nav>
		<div class="e84-frame__foot">
			${at ? `${at}/${shown.length} · ` : ''}${askerPath(store, item).label} ${item.askerId}
		</div>
	</div>`
}

function optionsSection(context: Context, item: Permission, from: string | null, refusal: PermissionRefusal | null) {
	const choices = item.decision ? [] : choicesOf(item)
	if (!choices.length) return ''
	const name = requestName(item)
	return html`<section class="e84-options__section" aria-labelledby="options-title" data-key="options:${name}">
		<h2 class="e84-perm__label" id="options-title">Options</h2>
		<ol class="e84-options e84-perm__opts">
			${choices.map(
				(choice, index) =>
					html`<li class="e84-perm__opt">
						${optionOf(context, item, from, choice, index + 1)}<span class="e84-perm__why"
							>${choice.text}</span
						>
					</li>`
			)}
		</ol>
		<div class="e84-row__extra" data-extra="deny" ${refusal?.field ? '' : html`hidden`}>
			<form method="post" action="${recordPath(item)}" class="e84-form" id="deny" data-field-form>
				${hidden('csrf', context.csrf)}${from ? hidden('from', from) : ''}${hidden('decision', 'deny')}
				<label for="deny-text">Why do you deny it? The tester gets this text.</label>
				<textarea
					id="deny-text"
					name="reason"
					rows="3"
					required
					data-missing="Write the reason first. The tester gets it."
				>
${refusal?.reason ?? ''}</textarea>
				${refusal?.field ? html`<p class="e84-field__error" role="alert" data-field="reason">${refusal.error}</p>` : ''}
				<div class="e84-actions">
					${button({ label: 'Deny', emphasis: 'primary' })}
					<span class="e84-note">Enter sends. Shift+Enter starts a new line. Esc keeps the draft.</span>
				</div>
			</form>
		</div>
	</section>`
}

function detailsSection(store: Store, item: Permission) {
	const asker = askerPath(store, item)
	return html`<section aria-labelledby="details-title">
		<h2 class="e84-perm__label" id="details-title">Details</h2>
		${facts({
			rows: [
				['Tool', item.tool],
				[
					'Folder',
					item.cwd
						? html`<code>${breakAtSlashes(item.cwd)}</code>`
						: html`<span class="e84-muted">not recorded</span>`,
				],
				['Asked by', askerName(item)],
				['Since', time(item.at)],
				[asker.label, html`<a href="${asker.href}">${item.askerId}</a>`],
				['Plan', item.planId ? html`<a href="/plans/${item.planId}">${item.planId}</a>` : false],
			],
		})}
	</section>`
}

function rulesSection(store: Store, item: Permission) {
	const rules = permissionRules(store, item.askerId)
	if (!rules.length) return ''
	return html`<section aria-labelledby="rules-title">
		<h2 class="e84-perm__label" id="rules-title">Rules of this ${item.fromRequest ? 'chat' : 'test'}</h2>
		${rulesLines(rules, item.fromRequest ? 'chat' : 'test')}
	</section>`
}

function decidedTag(item: Permission) {
	const closed = item.decision!.kind === 'closed'
	return statusMark({ state: closed ? 'stopped' : 'completed', label: closed ? 'Closed' : 'Answered' })
}

function card(
	store: Store,
	context: Context,
	item: Permission,
	view: { from: string | null; history: boolean },
	refusal: PermissionRefusal | null
) {
	const { from } = view
	const asker = askerPath(store, item)
	const back = from ?? asker.fallback
	const moves = item.decision && !view.history
	const next = nextOpen(store, item)
	const after = next ? requestHref(next, from) : back
	const name = requestName(item)
	const title = askHeading(item)
	const work = item.decision ? null : openPermissions(store).find((open) => requestName(open) === name)?.work
	const tags: Html = item.decision
		? html`${decidedTag(item)} <span class="e84-row__id">${name}</span>
				<span class="e84-row__id">${ago(item.at)}</span>`
		: html`${askBadge()} <span class="e84-row__id">${name}</span>
				<span class="e84-perm__wait">${waitsFor(item)}</span>`
	return html`<section
		class="e84-frame e84-perm${item.decision ? '' : ' e84-frame--hot'}"
		aria-label="Permission request"
		data-region="permission-record"
		data-drawer
		data-back="${back}"
		data-key="record:${name}"
		data-decided-message="${item.decision ? stateText(item) : ''}"
		${moves ? html`data-moves-on data-next="${after}"` : ''}
	>
		<h2 class="e84-frame__title">Permission request</h2>
		${crumbBar({
			crumbs: [
				...(item.planId ? [[item.planId, `/plans/${item.planId}`] as [string, string]] : []),
				[item.askerId, asker.href],
				[item.id, null],
			],
		})}
		<div data-stale-slot>
			${refusal && !refusal.field ? html`<p class="e84-field__error" role="alert">${refusal.error}</p>` : ''}
		</div>
		${drawerHead({ label: name, tags, title, titleText: title })}
		${
			item.decision
				? html`<p class="e84-notice e84-notice--info" role="status" data-key="state">
						<span class="e84-notice__mark" aria-hidden="true"></span
						><span class="e84-notice__text"
							>${stateOf(item)}
							${
								moves
									? html`This view moves on in 2 seconds. Press any key to move on now.`
									: html`This request has no options now.`
							}</span
						>
					</p>`
				: ''
		}
		<section class="e84-perm__asked" aria-labelledby="asked-title">
			<h2 class="e84-sr" id="asked-title">What it asks</h2>
			${asked(item)}
		</section>
		${item.decision ? '' : heldNotice(work ? { state: 'requested', claim: work.claim, failure: null } : null)}
		${optionsSection(context, item, from, refusal)} ${detailsSection(store, item)} ${rulesSection(store, item)}
	</section>`
}

export function permissionPage(
	store: Store,
	context: Context,
	askerId: string,
	requestId: string,
	view: { from: string | null; history: boolean },
	refusal: PermissionRefusal | null
): Page | null {
	const item = permissionOf(store, askerId, requestId)
	if (!item) return null
	const asker = askerPath(store, item)
	const open = openPermissions(store).length
	return {
		title: `${requestName(item)} · Permission request`,
		frame: html`Permission requests <span class="${open ? 'e84-hot' : ''}">${String(open).padStart(2, '0')}</span>`,
		section: 'home',
		subjects: [
			item.fromRequest ? `request:${askerId}` : `exploration:${askerId}`,
			...(item.planId ? [`plan:${item.planId}`] : []),
		],
		crumbs: [
			['Plans', '/'],
			...(item.planId ? [[item.planId, `/plans/${item.planId}`] as [string, string]] : []),
			[askerId, asker.href] as [string, string],
			[item.id, null],
		],
		back: view.from ?? asker.fallback,
		status: refusal ? 422 : 200,
		side: html`<div class="e84-col e84-col--drawer e84-col--end">
			${card(store, context, item, view, refusal)}
		</div>`,
		body: requestList(store, item, view.from),
	}
}

export function emptyRecord(explorationId: string, requestId: string): Page {
	return {
		title: 'No such request',
		section: null,
		subjects: ['inbox'],
		status: 404,
		back: '/activity',
		body: html`${heading({ title: 'No such request', sub: `Run ${explorationId} has no permission request ${requestId}.` })}
			<p class="e84-actions">${formButton({ label: 'Activity', href: '/activity', emphasis: 'primary' })}</p>`,
	}
}
