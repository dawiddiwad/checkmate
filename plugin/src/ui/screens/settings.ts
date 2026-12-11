import type { Store } from '../../store.ts'
import type { Profile, Services } from '../../types.ts'
import type { EntryPoint, InstanceRecord } from '../../targets.ts'
import { Refusal } from '../../contracts.ts'
import {
	aiOracleDisclaimer,
	defaultClaimSeconds,
	defaultSessionSeconds,
	guardedTypes,
	requestEffortText,
	requestModelText,
	routedServices,
	routedTypes,
	servicesSetting,
	testerEffortText,
	testerModelText,
	workspaceHarness,
	workspaceUiEnv,
	type RoutedService,
} from '../../settings.ts'
import { testLevels } from '../../levels.ts'
import { listWork, strandedText } from '../../work.ts'
import { liveUi, requireChild } from '../../sessions.ts'
import { selectedHarness } from '../../pi.ts'
import type { Env } from '../../sessions.ts'
import type { ResourceRecord } from '../../leases.ts'
import { instanceSlots, leasesSubject, resourceList } from '../../leases.ts'
import { instanceList, targetHistory, targetList, targetRequest, targetRevision } from '../../targets.ts'
import type { Attrs, Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { button, formButton } from '../components/button.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { emptyLine, emptyNotice } from '../components/empty-state.ts'
import { textArea, textInput } from '../components/field.ts'
import { frame } from '../components/frame.ts'
import { key } from '../components/key.ts'
import { notice } from '../components/notice.ts'
import { instanceCard, instanceCards } from '../components/instance-card.ts'
import { statusMark } from '../components/status-mark.ts'
import { jumpLinks } from '../components/tabs.ts'
import { listPageRow } from '../components/list-row.ts'
import { attributes, html, join, plural, short, time } from '../html.ts'
import { recordAction, recordRow } from '../record-form.ts'
import { archivedRecords } from '../../record-state.ts'

export type InstanceForm = { values: Record<string, string>; error: string | null; field?: string | null }
export type RulesForm = { value: string; error: string }
export type RetireState = { instanceId: string; error: string } | null

const settingsPages = [
	{ path: '/settings/targets', label: 'Targets' },
	{ path: '/settings/recipes', label: 'Recipes' },
	{ path: '/settings/harness', label: 'Coding harness' },
	{ path: '/settings/services', label: 'Services' },
]

function settingsNav(current: string) {
	return html`<nav class="e84-tabs e84-tabs--bios" aria-label="Settings pages" data-page-tabs>
		${settingsPages.map(
			(page) =>
				html`<a class="e84-tab" href="${page.path}" ${page.path === current ? html`aria-current="page"` : ''}
					>${page.label}</a
				>`
		)}
		<span class="e84-hint e84-tabs__key">${key({ name: 'F9' })} next page</span>
	</nav>`
}

export function settingsPage(current: string, title: string, subjects: string[], body: Html, status?: number): Page {
	const parent = settingsPages.find((page) => page.path === current)!
	const detail = title !== parent.label
	return {
		title,
		section: 'settings',
		subjects,
		status,
		frame: `Setup · ${parent.label}`,
		crumbs: [
			['Settings', '/settings/targets'],
			...(detail
				? [[parent.label, current] as [string, string], [title, null] as [string, null]]
				: [[title, null] as [string, null]]),
		],
		back: detail ? current : '/',
		body: html`${settingsNav(current)} ${body}`,
	}
}

type SetupRow = {
	id: string
	label: Html | string
	control: Html
	help?: Html | string
	helpId?: string
	helpHidden?: boolean
	stack?: boolean
	attrs?: Attrs
}

function setupRow({ id, label, control, help, helpId, helpHidden = false, stack = false, attrs }: SetupRow) {
	const helpClass = `e84-setup__help${helpHidden ? ' e84-sr' : ''}`
	return html`<div class="e84-setup__row${stack ? ' e84-setup__row--stack' : ''}" ${attributes(attrs)}>
		<label class="e84-setup__label" for="${id}">${label}</label>
		<div class="e84-setup__value">${control}</div>
		${help === undefined ? '' : html`<span class="${helpClass}" ${attributes({ id: helpId })}>${help}</span>`}
	</div>`
}

function titledFrame(id: string, title: string, body: Html, attrs: Attrs = {}) {
	return frame({
		title: html`<span id="${id}">${title}</span>`,
		body,
		attrs: { class: 'e84-setupframe', 'aria-labelledby': id, ...attrs },
	})
}

function none(text = 'none') {
	return html`<span class="e84-muted">${text}</span>`
}

function words(items: string[]) {
	return items.length
		? join(
				items.map((item) => html`<code>${item}</code>`),
				' '
			)
		: none()
}

function targetRow(target: ReturnType<typeof targetList>[number], open: string | null) {
	const href = `/settings/targets/${target.targetId}`
	const opened = target.targetId === open
	return tableRow({
		attrs: {
			class: opened ? 'e84-tr--selected is-open' : null,
			'data-row': true,
			'data-key': `target:${target.targetId}`,
			'data-href': href,
			'data-label': target.targetId,
		},
		cells: [
			html`<a class="e84-cell-link" href="${href}">${target.targetId}</a>`,
			target.revision === null ? none('no profile yet') : `@${target.revision}`,
			target.capabilities.join(' ') || none('no capability'),
			target.entryPoints.join(', ') || none('no entry point'),
			String(target.activeInstances).padStart(2, '0'),
		],
	})
}

function targetsList(store: Store, open: string | null) {
	const targets = targetList(store)
	if (!targets.length)
		return html`<div data-region="targets">
			${emptyNotice({ what: 'No target yet.', next: html`Record one with <code>checkmate target open</code>.` })}
		</div>`
	return html`<div data-region="targets">
		${dataTable({
			columns: ['Target', 'Revision', 'Capabilities', 'Entry points', 'Active instances'],
			rows: targets.map((target) => targetRow(target, open)),
			scroll: true,
			attrs: { 'aria-label': 'Targets' },
		})}
	</div>`
}

function archivedTargets(store: Store) {
	const targets = archivedRecords(store, 'target')
	if (!targets.length) return ''
	return html`<section class="e84-sec" aria-labelledby="archived-targets" data-region="archived-targets">
		<h2 class="e84-section" id="archived-targets">Archived targets <b>${targets.length}</b></h2>
		<div class="e84-stack e84-stack--tight" data-list>
			${targets.map(({ id }) =>
				recordRow({
					key: `archived-target:${id}`,
					label: id,
					title: id,
					note: 'No new plan or work can use it.',
					actions: [
						recordAction({ action: 'unarchive', kind: 'target', id, after: '/settings/targets', n: 1 }),
						recordAction({ action: 'delete', kind: 'target', id, after: '/settings/targets', n: 2 }),
					],
				})
			)}
		</div>
	</section>`
}

function targetsLayout(store: Store, open: string | null, detail: Html | '') {
	return html`<div class="e84-heading">
			<p class="e84-lede">Each target with its latest revision and its active instances.</p>
			<div class="e84-actions">${button({ label: 'New target', href: '/setup' })}</div>
		</div>
		${targetsList(store, open)} ${detail} ${archivedTargets(store)}`
}

export function targetsPage(store: Store, context: Context, form: Html | '' = '', status?: number): Page {
	const first = form ? null : (targetList(store)[0]?.targetId ?? null)
	const detail = form || (first ? targetDetail(store, context, first, null) : '')
	const body = targetsLayout(store, first, detail)
	return form
		? settingsPage('/settings/targets', 'New target', ['*', 'inbox', 'settings'], body, status)
		: settingsPage('/settings/targets', 'Targets', ['*'], body)
}

function entryPointsTable(entryPoints: EntryPoint[]) {
	return dataTable({
		columns: ['Entry point', 'Kind', 'Purpose'],
		rows: entryPoints.map((entry) =>
			tableRow({
				cells: [
					{ content: entry.name, attrs: { class: 'e84-nowrap' } },
					{ content: entry.kind, attrs: { class: 'e84-nowrap' } },
					{ content: entry.purpose, attrs: { class: 'e84-lower' } },
				],
			})
		),
		scroll: true,
	})
}

function toolsTable(profile: Profile) {
	if (!profile.tools.length) return emptyLine({ text: 'No tools.' })
	return dataTable({
		columns: ['Tool', 'Kind', 'Version', 'At setup', 'Purpose'],
		rows: profile.tools.map((tool) =>
			tableRow({
				cells: [
					{ content: tool.name, attrs: { class: 'e84-nowrap' } },
					{ content: tool.kind, attrs: { class: 'e84-nowrap' } },
					{ content: tool.version ?? '–', attrs: { class: 'e84-nowrap' } },
					tool.reachable
						? statusMark({ state: 'passed', label: 'reachable' })
						: statusMark({ state: 'failed', label: 'unreachable' }),
					{ content: tool.purpose, attrs: { class: 'e84-lower' } },
				],
			})
		),
		scroll: true,
	})
}

function profileFacts(profile: Profile) {
	const approvals = profile.approvals ?? { plan: 'required', result: 'required' }
	return html`<dl class="e84-facts e84-facts--wide">
		<dt>Capabilities</dt>
		<dd>${words(profile.capabilities)}</dd>
		<dt>Operations</dt>
		<dd>${words(profile.allowedOperations)}</dd>
		<dt>Authentication</dt>
		<dd><code>${profile.authentication.kind}</code> · references ${words(profile.authentication.references)}</dd>
		<dt>Approvals</dt>
		<dd>plan <code>${approvals.plan}</code> · result <code>${approvals.result}</code></dd>
		<dt>Startup</dt>
		<dd>
			${profile.startup.owner}${profile.startup.command ? html` · <code>${profile.startup.command.join(' && ')}</code>` : ''}
		</dd>
		<dt>Cleanup</dt>
		<dd class="e84-lower">${profile.cleanup}</dd>
		${
			profile.reset
				? html`<dt>Reset</dt>
						<dd>
							${profile.reset.owner}${profile.reset.command ? html` · <code>${profile.reset.command.join(' && ')}</code>` : ''}
						</dd>`
				: ''
		}
		<dt>Profile readiness</dt>
		<dd>
			${
				profile.readyForLiveExecution
					? statusMark({ state: 'ready' })
					: html`${statusMark({ state: 'blocked', label: 'not ready' })}
							<p class="e84-field__help">
								Check the active instances below. Then run
								<code>checkmate qa setup ${profile.targetId}</code>
								to recheck the prerequisites and save a profile revision.
							</p>`
			}
		</dd>
	</dl>`
}

function historyList(store: Store, targetId: string, shown: number) {
	const revisions = targetHistory(store, targetId).reverse()
	if (!revisions.length) return emptyLine({ text: 'No profile yet.' })
	return html`<ol class="e84-revs">
		${revisions.map(
			(item) =>
				html`<li class="e84-revs__item${item.revision === shown ? ' is-open' : ''}">
					<a class="e84-revs__id" href="/settings/targets/${targetId}?revision=${item.revision}"
						>${targetId}@${item.revision}</a
					>
					<span class="e84-muted">by ${item.actor} · ${time(item.at)}</span>
					<code class="e84-muted" title="${item.sha256}">${short(item.sha256)}</code>
					<span class="e84-note"
						>${item.changed.length ? html`changed ${item.changed.join(', ')}` : 'first revision'}</span
					>
				</li>`
		)}
	</ol>`
}

function actorRow(context: Context, id: string) {
	if (context.actor) return ''
	return setupRow({
		id,
		label: 'Your name',
		control: textInput({ id, name: 'actor', attrs: { required: true, autocomplete: 'name' } }),
	})
}

function retireControl(context: Context, targetId: string, instance: InstanceRecord, retire: RetireState) {
	if (instance.retired) return html`<span class="e84-note">retired by ${instance.retired.actor}</span>`
	const failed = retire?.instanceId === instance.instanceId ? retire.error : null
	return html`<details
		class="e84-instance__retire"
		${failed ? html`open` : ''}
		data-open-key="retire:${instance.instanceId}"
	>
		${formButton({ label: 'Retire', element: 'summary', inline: true, attrs: { 'aria-label': `Retire ${instance.instanceId}` } })}
		<form
			method="post"
			action="/settings/targets/${targetId}/instances/${instance.instanceId}/retire"
			class="e84-card e84-form"
		>
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<input type="hidden" name="confirmed" value="1" />
			<p class="e84-lower">
				Retire <code>${instance.instanceId}</code>? No new run can start on it. Its runs stay as they are.
			</p>
			${failed ? html`<p class="e84-field__error" role="alert">${failed}</p>` : ''}
			<div class="e84-setup">${actorRow(context, `retire-actor-${instance.instanceId}`)}</div>
			<div class="e84-actions">${formButton({ label: 'Confirm retire', emphasis: 'primary' })}</div>
		</form>
	</details>`
}

function instanceAddress(entries: Record<string, string>) {
	const pairs = Object.entries(entries)
	if (!pairs.length) return '—'
	if (pairs.length === 1) return pairs[0][1]
	return pairs.map(([name, value]) => `${name} ${value}`).join(' · ')
}

function slotsText(declared: number | null, effective: number | null) {
	const shown = effective === null ? 'no limit' : plural(effective, 'work at a time', 'works at a time')
	if (declared === effective) return shown
	return `${shown} (declared ${declared ?? 'none'}; the data reset allows one work at a time)`
}

function resourceLine(item: ResourceRecord) {
	return html`<span class="e84-instance__resource">
		<code>${item.kind} ${item.resourceId}</code
		>${item.retired ? html` <span class="e84-muted">retired</span>` : ''}${
			item.facts ? html` · ${item.facts}` : ''
		}${item.references.length ? html` · references ${words(item.references)}` : ''}
	</span>`
}

function instanceNote(instance: InstanceRecord, slots: string, resources: ResourceRecord[]) {
	const references = instance.references.length ? instance.references.join(' ') : 'none'
	return html`${instance.environment ?? 'No environment'} · references ${references} · slots ${slots} · added by
	${instance.addedBy} ${time(instance.addedAt)}
	${resources.length ? html`<span class="e84-instance__resources">Resources: ${resources.map(resourceLine)}</span>` : html`· resources none`}`
}

function instancesList(
	store: Store,
	context: Context,
	targetId: string,
	instances: InstanceRecord[],
	retire: RetireState
) {
	if (!instances.length) return emptyLine({ text: 'No instance yet. Add one to start runs.' })
	const slots = instanceSlots(store, targetId)
	const resources = resourceList(store, targetId)
	return instanceCards(
		instances.map((instance) =>
			instanceCard({
				id: instance.instanceId,
				mark: instance.retired ? statusMark({ state: 'retired' }) : statusMark({ state: 'active' }),
				address: instanceAddress(instance.entries),
				note: instanceNote(
					instance,
					slotsText(
						instance.slots,
						slots.find((item) => item.instanceId === instance.instanceId)?.effectiveSlots ?? null
					),
					resources.filter((item) => item.instanceId === instance.instanceId)
				),
				action: html`<span class="e84-actions"
					>${retireControl(context, targetId, instance, retire)}
					${recordAction({ action: 'archive', kind: 'instance', id: instance.instanceId, targetId, after: `/settings/targets/${targetId}` })}
					${recordAction({ action: 'delete', kind: 'instance', id: instance.instanceId, targetId, after: `/settings/targets/${targetId}` })}</span
				>`,
				retired: Boolean(instance.retired),
			})
		)
	)
}

function archivedInstances(store: Store, targetId: string) {
	const archived = archivedRecords(store, 'instance')
		.map(({ id }) => id.split('/'))
		.filter(([target]) => target === targetId)
		.map(([, instanceId]) => instanceId)
	if (!archived.length) return ''
	return html`<section class="e84-sec" aria-labelledby="archived-instances" data-region="archived-instances">
		<h3 class="e84-section" id="archived-instances">Archived instances <b>${archived.length}</b></h3>
		<div class="e84-stack e84-stack--tight" data-list>
			${archived.map((id) =>
				recordRow({
					key: `archived-instance:${id}`,
					label: id,
					title: id,
					note: 'No new run can use it.',
					actions: [
						recordAction({
							action: 'unarchive',
							kind: 'instance',
							id,
							targetId,
							after: `/settings/targets/${targetId}`,
							n: 1,
						}),
						recordAction({
							action: 'delete',
							kind: 'instance',
							id,
							targetId,
							after: `/settings/targets/${targetId}`,
							n: 2,
						}),
					],
				})
			)}
		</div>
	</section>`
}

function addForm(context: Context, targetId: string, entryPoints: EntryPoint[], form: InstanceForm | null) {
	const value = (name: string) => form?.values[name] ?? ''
	const body = html`<p class="e84-setup__desc">
			An instance is one place where the target runs. Adding one needs no new revision and no approval.
		</p>
		<div data-stale-slot>
			${
				form?.error
					? html`<p class="e84-field__error" role="alert" data-field="${form.field ?? ''}">${form.error}</p>`
					: ''
			}
		</div>
		<form method="post" action="/settings/targets/${targetId}/instances" class="e84-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<div class="e84-setup">
				${setupRow({ id: 'instance-id', label: 'Instance ID', control: textInput({ id: 'instance-id', name: 'instanceId', value: value('instanceId'), attrs: { required: true, pattern: '[A-Za-z0-9][A-Za-z0-9_\\-]{0,95}', placeholder: 'staging', 'aria-describedby': 'instance-id-help' } }), help: 'Letters, digits, _ or -. An instance ID is not used again.', helpId: 'instance-id-help' })}
				${entryPoints.map((entry) =>
					setupRow({
						id: `entry-${entry.name}`,
						label: html`${entry.name} <span class="e84-muted">${entry.kind}</span>`,
						control: textInput({
							id: `entry-${entry.name}`,
							name: `entry.${entry.name}`,
							value: value(`entry.${entry.name}`),
							attrs: { required: true, 'aria-describedby': `entry-${entry.name}-help` },
						}),
						help: entry.purpose,
						helpId: `entry-${entry.name}-help`,
					})
				)}
				${setupRow({ id: 'environment', label: html`Environment <span class="e84-muted">optional</span>`, control: textInput({ id: 'environment', name: 'environment', value: value('environment'), attrs: { placeholder: 'UAT sandbox' } }) })}
				${setupRow({ id: 'references', label: html`References <span class="e84-muted">optional</span>`, control: textArea({ id: 'references', name: 'references', rows: 2, value: value('references'), attrs: { 'aria-describedby': 'references-help' } }), help: 'One per line, for example an authentication alias. No secrets.', helpId: 'references-help' })}
				${actorRow(context, 'instance-actor')}
			</div>
			<div class="e84-actions">${formButton({ label: 'Add instance', emphasis: 'primary' })}</div>
		</form>`
	return titledFrame('add-instance', 'Add instance', body, {
		'data-region': 'instance-form',
		'data-stale-message': `${targetId} changed. Review it before you add the instance.`,
	})
}

function targetDetail(
	store: Store,
	context: Context,
	targetId: string,
	revision: number | null,
	form: InstanceForm | null = null,
	retire: RetireState = null
) {
	const request = targetRequest(store, targetId)
	const latest = targetHistory(store, targetId).at(-1)?.revision ?? null
	const shown = latest === null ? null : targetRevision(store, targetId, revision ?? latest)
	const instances = instanceList(store, targetId)
	const active = instances.filter((instance) => !instance.retired).length
	const instancesText = plural(active, 'active instance')
	const capabilities = shown?.profile.capabilities.join(' ') || 'none'
	const entryNames = request.entryPoints.map((entry) => entry.name).join(', ') || 'none'
	const older = html` · <a href="/settings/targets/${targetId}">latest is ${latest}</a>`
	const meta = shown
		? html`Revision ${shown.revision}${shown.revision === latest ? ' (latest)' : older} · sha256
				<code title="${shown.sha256}">${short(shown.sha256)}</code>`
		: html`No profile yet. Run <code>checkmate qa setup ${targetId}</code>.`
	const profile = shown
		? html`<section class="e84-sec" aria-labelledby="tools">
					<h3 class="e84-section" id="tools">Tools <b>${shown.profile.tools.length}</b></h3>
					${toolsTable(shown.profile)}
				</section>
				<section class="e84-sec" aria-labelledby="profile">
					<h3 class="e84-section" id="profile">Profile</h3>
					${profileFacts(shown.profile)}
				</section>`
		: notice({ kind: 'info', content: html`The setup request is recorded. The profile is not saved yet.` })
	const card = frame({
		title: shown ? `${targetId}@${shown.revision}` : targetId,
		attrs: { class: 'e84-target', 'aria-label': `Target ${targetId}` },
		body: html`<div class="e84-target__head">
				<span>Capabilities: ${capabilities} · Entry points: ${entryNames}</span>
				<span>${statusMark({ state: 'active', label: instancesText })}</span>
			</div>
			<p class="e84-target__meta">${meta}</p>
			<div class="e84-actions">
				${shown ? formButton({ label: 'Edit target', href: `/settings/targets/${targetId}/edit`, inline: true, attrs: { 'data-edit-key': true } }) : ''}
				${recordAction({ action: 'archive', kind: 'target', id: targetId, after: '/settings/targets' })}
				${recordAction({ action: 'delete', kind: 'target', id: targetId, after: '/settings/targets' })}
			</div>
			${jumpLinks({
				links: [
					{ href: '#instances', label: 'Instances' },
					{ href: '#entry-points', label: 'Entry points' },
					...(shown
						? [
								{ href: '#tools', label: 'Tools' },
								{ href: '#profile', label: 'Profile' },
							]
						: []),
					{ href: '#history', label: 'History' },
				],
			})}
			<section class="e84-sec" aria-labelledby="instances" data-region="instances">
				<h3 class="e84-section" id="instances">Instances <b>${instances.length}</b></h3>
				${
					retire &&
					!instances.some((instance) => instance.instanceId === retire.instanceId && !instance.retired)
						? html`<p class="e84-field__error" role="alert">${retire.error}</p>`
						: ''
				}
				${instancesList(store, context, targetId, instances, retire)}
			</section>
			${archivedInstances(store, targetId)}
			<section class="e84-sec" aria-labelledby="entry-points">
				<h3 class="e84-section" id="entry-points">Entry points <b>${request.entryPoints.length}</b></h3>
				${entryPointsTable(request.entryPoints)}
			</section>
			${profile}
			<section class="e84-sec" aria-labelledby="history" data-region="target-history">
				<h3 class="e84-section" id="history">History</h3>
				${historyList(store, targetId, shown?.revision ?? 0)}
			</section>`,
	})
	return html`<div class="e84-stack" data-region="target">
		${card} ${addForm(context, targetId, request.entryPoints, form)}
	</div>`
}

export function targetPage(
	store: Store,
	context: Context,
	targetId: string,
	revision: number | null,
	form: InstanceForm | null = null,
	retire: RetireState = null
): Page {
	return settingsPage(
		'/settings/targets',
		targetId,
		[`target:${targetId}`, leasesSubject],
		targetsLayout(store, targetId, targetDetail(store, context, targetId, revision, form, retire)),
		form?.error || retire ? 422 : undefined
	)
}

export function instanceFromForm(entryPoints: EntryPoint[], form: URLSearchParams) {
	const environment = form.get('environment')?.trim() ?? ''
	const references = (form.get('references') ?? '')
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean)
	return {
		entries: Object.fromEntries(
			entryPoints.map((entry) => [entry.name, (form.get(`entry.${entry.name}`) ?? '').trim()])
		),
		...(environment ? { environment } : {}),
		references,
	}
}

function harnessProgram(env: Env) {
	try {
		const program = requireChild(env, selectedHarness(env))
		return html`<code>${program}</code>`
	} catch (error) {
		if (!(error instanceof Refusal)) throw error
		return html`<span class="e84-field__error" role="status">${error.message} ${error.hint ?? ''}</span>`
	}
}

function current(text: Html | string, id?: string) {
	return html`<span class="e84-note" ${attributes({ id })}>${text}</span>`
}

function itemHelp(title: string, text: string, top: Html | '' = '') {
	return html`<div class="e84-split__side e84-stack e84-stack--tight">
		${top}
		<aside class="e84-setuphelp" aria-label="Item help" data-item-help>
			<h2 class="e84-frame__title">Item help</h2>
			<p><strong class="e84-setuphelp__title" data-item-help-title>${title}</strong></p>
			<p data-item-help-text>${text}</p>
		</aside>
		<div class="e84-setupkeys">
			<span class="e84-hint">${key({ name: 'Tab' })} select item</span>
			<span class="e84-hint">${key({ name: '↑' })}${key({ name: '↓' })} change</span>
			<span class="e84-hint">${key({ name: '↵' })} save</span>
			<span class="e84-hint">${key({ name: '←' })} back</span>
		</div>
	</div>`
}

function effortRow(id: string, label: string, modelId: string, name: string, saved: string) {
	return setupRow({
		id,
		label,
		control: html`<select
			class="e84-input"
			id="${id}"
			name="${name}"
			data-effort-for="${modelId}"
			data-saved-effort="${saved}"
			disabled
		></select>`,
		attrs: { hidden: true, 'data-effort-field': true },
	})
}

export function harnessPage(
	store: Store,
	context: Context,
	env: Env,
	form: RulesForm | null = null,
	model: RulesForm | null = null,
	testerModel: RulesForm | null = null,
	section = ''
): Page {
	const effectiveEnv = workspaceUiEnv(store, env)
	const harness = selectedHarness(effectiveEnv)
	const pi = harness === 'pi'
	const host = pi ? 'Pi' : 'Claude Code'
	const testerValue = testerModel?.value ?? testerModelText(store, harness)
	const requestValue = model?.value ?? requestModelText(store, harness)
	const levelModels = [...new Set(Object.values(testLevels).map((level) => level.model))]
	const testerDefault = !pi && levelModels.length === 1 ? levelModels[0] : ''
	const focused = form ? 'rules' : model || testerModel ? 'models' : section
	const program = titledFrame(
		'harness-program-h',
		'Program for this workspace',
		html`<form method="post" action="/settings/harness/select" class="e84-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<div class="e84-setup">
				${setupRow({
					id: 'coding-harness',
					label: 'Program',
					control: html`<div class="e84-select">
						<select
							class="e84-input"
							id="coding-harness"
							name="harness"
							aria-describedby="coding-harness-help"
						>
							<option value="claude" ${harness === 'claude' ? html`selected` : ''}>Claude Code</option>
							<option value="pi" ${harness === 'pi' ? html`selected` : ''}>Pi</option>
						</select>
					</div>`,
				})}
			</div>
			<p class="e84-setup__desc" id="coding-harness-help">Applies to new tests and chats in this workspace.</p>
			<div class="e84-actions">
				${formButton({ label: 'Save the program', emphasis: 'primary', attrs: { autofocus: focused === 'program' } })}
				${current(html`Current executable · ${harnessProgram(effectiveEnv)}`, 'harness-program')}
			</div>
		</form>`
	)
	const rules = titledFrame(
		'claude-rules',
		'Tool rules of replicants',
		html`<p class="e84-setup__desc" data-key="permission-bash">
				${pi ? 'With Bash, replicants can run commands. Without it, they cannot use Bash.' : 'With Bash, replicants run commands without asking. Without it, each command asks you here. A replicant waits up to 10 minutes for an answer.'}
			</p>
			<p class="e84-setup__desc" data-region="permission-hook">
				${
					liveUi(context.workspace)
						? 'Replicants that start now can ask you in this UI when a tool needs a permission.'
						: 'Replicants that start now cannot ask you. The UI of this folder does not run. A tool that needs a permission is denied.'
				}
			</p>
			<form method="post" action="/settings/harness/rules" class="e84-form">
				<input type="hidden" name="csrf" value="${context.csrf}" />
				<input type="hidden" name="harness" value="${harness}" />
				<div class="e84-setup">
					${setupRow({
						id: 'tester-rules',
						label: 'Default tools for new tests',
						control: html`<input
							class="e84-input"
							id="tester-rules"
							name="rules"
							maxlength="400"
							autocomplete="off"
							value="${form?.value ?? context.testerRules}"
							aria-describedby="tester-rules-help"
							${form ? html`autofocus` : ''}
						/>`,
					})}
				</div>
				${form ? html`<p class="e84-field__error e84-setup__desc" role="alert" data-field="rules">${form.error}</p>` : ''}
				<p class="e84-setup__desc" id="tester-rules-help">
					${pi ? 'Enter tool names separated by spaces, for example read bash.' : 'Enter tool rules separated by spaces, for example Read Bash.'}
				</p>
				<div class="e84-actions">
					${formButton({ label: 'Save the rules', emphasis: 'primary', attrs: { autofocus: focused === 'rules' && !form } })}
					${current(html`Current rules · <code>${context.testerRules || 'none'}</code>`)}
				</div>
			</form>`
	)
	const models = titledFrame(
		'model-settings',
		'Dolls',
		html`<p class="e84-setup__desc">
				Choose a doll (the model that does the work) for each kind of work. Choose a default or a doll from the
				list. If the coding harness cannot use a saved doll, a delegated worker uses the harness default.
			</p>
			<p class="e84-setup__desc" role="status" data-model-status>Loading dolls from ${host}…</p>
			<div class="e84-setup">
				${setupRow({
					id: 'model-filter',
					label: 'Filter dolls',
					control: textInput({
						id: 'model-filter',
						attrs: { type: 'search', autocomplete: 'off', placeholder: 'Search available dolls' },
					}),
				})}
			</div>
			<form method="post" action="/settings/harness/models" class="e84-form">
				<input type="hidden" name="csrf" value="${context.csrf}" />
				<input type="hidden" name="harness" value="${harness}" />
				<div class="e84-setup">
					${setupRow({
						id: 'tester-model',
						label: 'Doll for replicants',
						control: html`<div class="e84-select">
							<select
								class="e84-input"
								id="tester-model"
								name="testerModel"
								aria-describedby="tester-model-help"
								data-model-select
							>
								<option value="">${pi ? 'Pi default' : 'Test level default'}</option>
								${testerValue ? html`<option value="${testerValue}" selected>${testerValue}</option>` : ''}
							</select>
						</div>`,
						help: html`${pi ? 'The Pi default is the doll configured in Pi.' : 'The test level selects its default doll.'}
						Delegated execute workers also use this doll${pi ? '' : ', or the Claude Code default'}.`,
						helpId: 'tester-model-help',
						helpHidden: true,
					})}
					${setupRow({
						id: 'request-model',
						label: 'Doll for chats',
						control: html`<div class="e84-select">
							<select
								class="e84-input"
								id="request-model"
								name="requestModel"
								aria-describedby="request-model-help"
								data-model-select
							>
								<option value="">${pi ? 'Pi default' : 'Claude Code default'}</option>
								${requestValue ? html`<option value="${requestValue}" selected>${requestValue}</option>` : ''}
							</select>
						</div>`,
						help: html`The default is the doll configured in ${host}. Delegated setup, plan, and revise
						workers and the built-in AI Oracle also use this doll.`,
						helpId: 'request-model-help',
						helpHidden: true,
					})}
					${effortRow('tester-effort', 'Reasoning effort for replicants', 'tester-model', 'testerEffort', testerEffortText(store, harness))}
					${effortRow('request-effort', 'Reasoning effort for chats', 'request-model', 'requestEffort', requestEffortText(store, harness))}
				</div>
				<p class="e84-setup__desc" data-model-unavailable="tester-model" hidden></p>
				${testerModel?.error ? html`<p class="e84-field__error e84-setup__desc" role="alert" data-field="model">${testerModel.error}</p>` : ''}
				<p class="e84-setup__desc" data-model-unavailable="request-model" hidden></p>
				${model?.error ? html`<p class="e84-field__error e84-setup__desc" role="alert" data-field="model">${model.error}</p>` : ''}
				<div class="e84-actions">
					${formButton({ label: 'Refresh dolls', attrs: { type: 'button', 'data-model-refresh': true } })}
					${formButton({ label: 'Save dolls', emphasis: 'primary', attrs: { autofocus: focused === 'models' && !model?.error && !testerModel?.error } })}
					${current(`Replicants: ${testerValue || (pi ? 'Pi default' : 'test level default')} · Chats: ${requestValue || (pi ? 'Pi default' : 'Claude Code default')}`)}
				</div>
			</form>`,
		{ 'data-model-catalog': harness, 'data-tester-default': testerDefault }
	)
	const chats = titledFrame(
		'chat-settings',
		'Chats',
		html`<p class="e84-setup__desc">
				New chats use ${host} and your chat doll by default. Change the harness, doll, or effort for the next
				message in the chat.
			</p>
			<div class="e84-actions">
				${formButton({ label: 'Open Chats', href: '/chats', attrs: { autofocus: focused === 'chats' } })}
			</div>`
	)
	const body = html`<div class="e84-split">
		<div class="e84-stack">${program} ${rules} ${models} ${chats}</div>
		${itemHelp('Coding harness', 'Choose the program, the tool rules, and the dolls that run tests and chats in this workspace. Each group has its own Save.')}
	</div>`
	return settingsPage('/settings/harness', 'Coding harness', ['*'], body)
}

type Consumer = Services['qa']['consumer']
type TypeRoute = Services['types'][string]
const consumers: Consumer[] = ['builtin', 'external', 'human']
const consumerLabels: Record<Consumer, string> = {
	builtin: 'Built-in agent',
	external: 'External system',
	human: 'Person',
}
const harnessLabels = { claude: 'Claude Code', pi: 'Pi' }
const serviceTitles: Record<RoutedService, string> = { qa: 'QA', factory: 'Factory', oracle: 'Oracle' }
const serviceHelp: Record<RoutedService, string> = {
	qa: 'QA tests. It sets up targets, writes plans, explores, and executes runs.',
	factory:
		'Factory builds and fixes the product under test, and prepares and cleans test data. It has no built-in agent in this version.',
	oracle: 'The oracle decides. It answers questions, approves plans, accepts results, triages claims, and permits tools.',
}
const nextLinks = [
	['reviseAfterAnswer', 'Revise after an answer', 'A recorded oracle answer requests qa.revise for the plan.'],
	['fixAfterAcceptedClaim', 'Fix after an accepted claim', 'An accepted claim requests factory.fix.'],
	[
		'retestAfterBuild',
		'Retest after a build',
		'A factory.build or factory.fix result requests the retest of the open defects on the new build.',
	],
	['planAfterBuild', 'Plan after a build', 'A factory.build result requests qa.plan for a plan in plan mode.'],
] as const
const servicesSections = [...routedServices, 'types', 'next'] as const

export function linkLabel(link: string) {
	if (link === 'exploreAgain') return 'Explore again'
	return nextLinks.find(([name]) => name === link)?.[1] ?? link
}
type ServicesSection = (typeof servicesSections)[number]
const servicesTitles: Record<ServicesSection, string> = { ...serviceTitles, types: 'Work types', next: 'Next work' }

export type ServicesForm = { section: string; services: Services; error: string }

function offeredConsumers(where: string) {
	return where.startsWith('factory') ? consumers.filter((consumer) => consumer !== 'builtin') : consumers
}

function consumerSelect(
	id: string,
	name: string,
	value: string | undefined,
	where: string,
	attrs: Attrs,
	blank?: string
) {
	return html`<select class="e84-input" id="${id}" name="${name}" ${attributes(attrs)}>
		${blank === undefined ? '' : html`<option value="" ${value === undefined ? html`selected` : ''}>${blank}</option>`}
		${offeredConsumers(where).map(
			(consumer) =>
				html`<option value="${consumer}" ${value === consumer ? html`selected` : ''}>
					${consumerLabels[consumer]}
				</option>`
		)}
	</select>`
}

function harnessSelect(id: string, name: string, value: string | undefined, workspace: string, attrs: Attrs) {
	return html`<select class="e84-input" id="${id}" name="${name}" ${attributes(attrs)}>
		<option value="" ${value === undefined ? html`selected` : ''}>Workspace harness (${workspace})</option>
		${(['claude', 'pi'] as const).map(
			(harness) =>
				html`<option value="${harness}" ${value === harness ? html`selected` : ''}>
					${harnessLabels[harness]}
				</option>`
		)}
	</select>`
}

function nameInput(id: string, name: string, value: string | undefined, attrs: Attrs) {
	return textInput({
		id,
		name,
		value: value ?? '',
		attrs: { autocomplete: 'off', pattern: '[a-z0-9][a-z0-9\\-]{0,63}', placeholder: 'ci-runner', ...attrs },
	})
}

function checkBox(id: string, name: string, checked: boolean, text: string, attrs: Attrs) {
	return html`<label class="e84-check"
		><input
			type="checkbox"
			id="${id}"
			name="${name}"
			value="on"
			${checked ? html`checked` : ''}
			${attributes(attrs)}
		/><span class="e84-check__box" aria-hidden="true"></span><span>${text}</span></label
	>`
}

function toggle(id: string, name: string, checked: boolean) {
	return html`<label class="e84-toggle"
		><input
			type="checkbox"
			id="${id}"
			name="${name}"
			value="on"
			aria-describedby="${id}-help"
			${checked ? html`checked` : ''} /><span class="e84-toggle__box" aria-hidden="true"></span
	></label>`
}

function servicesRow(id: string, label: Html | string, control: Html, help: Html | string) {
	return setupRow({ id, label, control, help, helpId: `${id}-help` })
}

function selectBox(control: Html) {
	return html`<div class="e84-select">${control}</div>`
}

function disclaimerNotice() {
	return notice({ kind: 'warn', content: html`<span class="e84-lower">${aiOracleDisclaimer}</span>` })
}

function typeConsent(type: string, route: TypeRoute | undefined) {
	if (!type.startsWith('oracle.')) return ''
	return checkBox(
		`type-${type.replace('.', '-')}-confirmed`,
		`${type}.confirmed`,
		route?.confirmed === 'ai-oracle',
		'Confirm',
		{
			'aria-label': `${type}: I confirm the disclaimer for a built-in oracle`,
		}
	)
}

function routeText(route: TypeRoute) {
	const detail =
		route.consumer === 'builtin'
			? route.harness
				? harnessLabels[route.harness]
				: 'workspace harness'
			: route.consumer === 'external'
				? route.name
				: undefined
	return detail ? `${consumerLabels[route.consumer]} · ${detail}` : consumerLabels[route.consumer]
}

function formError(form: ServicesForm | null, section: ServicesSection) {
	return form?.section === section
		? html`<p class="e84-field__error e84-setup__desc" role="alert">${form.error}</p>`
		: ''
}

function sectionForm(context: Context, section: ServicesSection, body: Html) {
	return html`<form method="post" action="/settings/services" class="e84-form">
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="section" value="${section}" />
		${body}
	</form>`
}

function secondsInput(id: string, name: string, value: number | undefined, min: number, fallback: number) {
	return textInput({
		id,
		name,
		value: value === undefined ? '' : String(value),
		attrs: { type: 'number', min, max: 86400, placeholder: String(fallback), 'aria-describedby': `${id}-help` },
	})
}

function serviceSection(
	context: Context,
	service: RoutedService,
	services: Services,
	workspace: string,
	form: ServicesForm | null
) {
	const route = services[service]
	const id = `service-${service}`
	const described = (name: string) => ({ 'aria-describedby': `${id}-${name}-help` })
	const rows = html`<div class="e84-setup">
		${servicesRow(`${id}-consumer`, 'Consumer', selectBox(consumerSelect(`${id}-consumer`, 'consumer', route.consumer, service, described('consumer'))), 'Who claims the work of this service. A work type route in Work types wins over this route.')}
		${service === 'factory' ? '' : servicesRow(`${id}-harness`, html`Harness <span class="e84-muted">(built-in agent)</span>`, selectBox(harnessSelect(`${id}-harness`, 'harness', route.harness, workspace, described('harness'))), 'The host keeps the dolls (models), the credentials, and the permissions.')}
		${servicesRow(`${id}-name`, html`Name <span class="e84-muted">(external system)</span>`, nameInput(`${id}-name`, 'name', route.name, described('name')), html`Checkmate records the consumer as <code>${service}:&lt;name&gt;</code>.`)}
		${service === 'qa' ? servicesRow(`${id}-session`, 'Session period in seconds', secondsInput(`${id}-session`, 'sessionSeconds', route.sessionSeconds, 60, defaultSessionSeconds), 'A test in a Claude Code session expires when the session calls no step in this time. A session that a person attends for long can set 3600.') : ''}
		${servicesRow(`${id}-claim`, 'Claim time in seconds', secondsInput(`${id}-claim`, 'claimSeconds', route.claimSeconds, 1, defaultClaimSeconds), 'A claim expires when no report comes in this time.')}
		${service === 'oracle' ? servicesRow(`${id}-confirmed`, 'Built-in AI oracle', checkBox(`${id}-confirmed`, 'confirmed', route.confirmed === 'ai-oracle', 'I confirm the disclaimer for a built-in oracle', described('confirmed')), 'A built-in oracle needs this confirmation.') : ''}
	</div>`
	const oracle =
		service === 'oracle'
			? html`<p class="e84-setup__desc e84-lower">
						Approval and acceptance stay with a person until you give each of them a route in Work types.
					</p>
					${disclaimerNotice()}`
			: ''
	return titledFrame(
		`${id}-h`,
		serviceTitles[service],
		html`<p class="e84-setup__desc e84-lower">
				${serviceHelp[service]} A person can take any work, whatever its route says.
			</p>
			${sectionForm(
				context,
				service,
				html`${oracle} ${rows} ${formError(form, service)}
					<div class="e84-actions">
						${formButton({ label: `Save the ${serviceTitles[service]} route`, emphasis: 'primary' })}
					</div>`
			)}`
	)
}

function typeList(services: Services) {
	const designed: string[] = Object.values(routedTypes).flat()
	return [...designed, ...Object.keys(services.types).filter((type) => !designed.includes(type))]
}

function typesSection(context: Context, services: Services, workspace: string, form: ServicesForm | null) {
	const rows = typeList(services).map((type) => {
		const route = services.types[type] as TypeRoute | undefined
		const guarded = guardedTypes.includes(type)
		const id = `type-${type.replace('.', '-')}`
		return tableRow({
			attrs: { 'data-type': type },
			cells: [
				html`<code>${type}</code>${guarded ? html` <span class="e84-muted">guarded</span>` : ''}`,
				consumerSelect(
					`${id}-consumer`,
					`${type}.consumer`,
					route?.consumer,
					type,
					{ 'aria-label': `${type} consumer` },
					guarded ? 'Person (guarded)' : 'Service route'
				),
				type.startsWith('factory.')
					? ''
					: harnessSelect(`${id}-harness`, `${type}.harness`, route?.harness, workspace, {
							'aria-label': `${type} harness`,
						}),
				nameInput(`${id}-name`, `${type}.name`, route?.name, { 'aria-label': `${type} external name` }),
				typeConsent(type, route),
			],
		})
	})
	return titledFrame(
		'service-types-h',
		'Work types',
		html`<p class="e84-setup__desc e84-lower">
				A work type route wins over the route of its service. Guarded types do not take the route of the oracle.
				They stay with a person until you set a route here.
			</p>
			${sectionForm(
				context,
				'types',
				html`${disclaimerNotice()}
					<p class="e84-setup__desc e84-lower">
						A built-in route of an oracle type needs its own confirmation in the AI oracle column.
					</p>
					${dataTable({ columns: ['Work type', 'Consumer', 'Harness', 'Name', 'AI oracle'], rows, scroll: true, attrs: { class: 'e84-routes', 'aria-label': 'Work type routes' } })}
					${formError(form, 'types')}
					<div class="e84-actions">
						${formButton({ label: 'Save the work type routes', emphasis: 'primary' })}
					</div>`
			)}`
	)
}

function onLinks(next: Services['next']) {
	return [
		...nextLinks.filter(([name]) => next[name]).map(([, label]) => label),
		...(next.exploreAgain.on ? [`Explore again (up to ${next.exploreAgain.maxExplorations} for each build)`] : []),
	]
}

function nextSection(context: Context, services: Services, form: ServicesForm | null) {
	const { next } = services
	const on = onLinks(next)
	const linkRow = (name: string, label: string, on: boolean, help: string) =>
		servicesRow(`next-${name}`, label, toggle(`next-${name}`, name, on), help)
	return titledFrame(
		'service-next-h',
		'Next work',
		html`<p class="e84-setup__desc e84-lower">
				By default Checkmate requests no work by itself. A person, a skill, or a pipeline requests each work. A
				link that is on requests its next work in the write of its trigger, through the route of that work. A
				link that cannot request records why on the plan page.
			</p>
			${notice({
				kind: on.length ? 'warn' : 'info',
				content: on.length
					? html`<p class="e84-lower">
							<strong>On: ${on.join(', ')}.</strong> A link starts paid agent work with nobody asking,
							when the route of its work is the built-in agent.
						</p>`
					: html`<p class="e84-lower">All links are off. Nothing requests work automatically.</p>`,
			})}
			${sectionForm(
				context,
				'next',
				html`<div class="e84-setup" role="group" aria-label="Links">
						${nextLinks.map(([name, label, help]) => linkRow(name, label, next[name], help))}
						${linkRow('exploreAgain', 'Explore again', next.exploreAgain.on, 'A qa.explore result with rules that are not clean requests the next qa.explore.')}
						${servicesRow('next-max-explorations', 'Explorations for each build', textInput({ id: 'next-max-explorations', name: 'maxExplorations', value: String(next.exploreAgain.maxExplorations), attrs: { type: 'number', min: 1, max: 20, required: true, 'aria-describedby': 'next-max-explorations-help' } }), 'Explore again stops at this number of explorations for one build.')}
					</div>
					${formError(form, 'next')}
					<div class="e84-actions">${formButton({ label: 'Save the links', emphasis: 'primary' })}</div>`
			)}`
	)
}

function nextText(next: Services['next']) {
	const on = [...nextLinks.map(([name]) => next[name]), next.exploreAgain.on].filter(Boolean).length
	return on ? plural(on, 'link') + ' on' : 'All links off'
}

function servicesNotices(store: Store, warnings: string[]) {
	const stranded = listWork(store, { open: true }).filter((row) => row.runner === 'stranded')
	return html`<div class="e84-stack e84-stack--tight" data-region="services-notices">
		${warnings.length ? notice({ kind: 'fail', content: html`${warnings.map((text) => html`<p>${text}</p>`)}` }) : ''}
		${stranded.map((row) => notice({ kind: 'warn', content: html`${strandedText(row.workId)}` }))}
	</div>`
}

export function servicesPage(
	store: Store,
	context: Context,
	form: ServicesForm | null = null,
	section = '',
	warnings: string[] = []
): Page {
	const services = form?.services ?? servicesSetting(store)
	const workspace = harnessLabels[workspaceHarness(store)]
	const shown: ServicesSection =
		servicesSections.find((item) => item === form?.section) ??
		servicesSections.find((item) => item === section) ??
		'qa'
	const typeRoutes = Object.keys(services.types).length
	const summary: Record<ServicesSection, string> = {
		qa: routeText(services.qa),
		factory: routeText(services.factory),
		oracle: routeText(services.oracle),
		types: typeRoutes ? plural(typeRoutes, 'type route') : 'Each type takes the route of its service',
		next: nextText(services.next),
	}
	const sections: Record<ServicesSection, () => Html> = {
		qa: () => serviceSection(context, 'qa', services, workspace, form),
		factory: () => serviceSection(context, 'factory', services, workspace, form),
		oracle: () => serviceSection(context, 'oracle', services, workspace, form),
		types: () => typesSection(context, services, workspace, form),
		next: () => nextSection(context, services, form),
	}
	const list = frame({
		title: 'Services',
		body: html`<ul class="e84-recipes" aria-label="Services settings" data-region="services-sections">
			${servicesSections.map((item) =>
				listPageRow({
					key: `section:${item}`,
					href: `/settings/services?section=${item}`,
					top: servicesTitles[item],
					tags: '',
					lines: [summary[item]],
					open: item === shown,
				})
			)}
		</ul>`,
	})
	const body = html`<p class="e84-lede">
			Who takes the work of each service, and which next work Checkmate requests.
		</p>
		${servicesNotices(store, warnings)}
		<div class="e84-split">
			<div class="e84-stack e84-services" data-region="services-section">${sections[shown]()}</div>
			${itemHelp('Services', 'Choose who takes the work of each service and which next work Checkmate requests. Each group has its own Save.', list)}
		</div>`
	return settingsPage('/settings/services', 'Services', ['*'], body, form ? 422 : undefined)
}

function routeFromForm(form: URLSearchParams, prefix: string, oracle: boolean, claim: boolean) {
	const consumer = form.get(`${prefix}consumer`) ?? ''
	const harness = form.get(`${prefix}harness`) ?? ''
	const name = (form.get(`${prefix}name`) ?? '').trim()
	const seconds = (form.get(`${prefix}claimSeconds`) ?? '').trim()
	const session = (form.get(`${prefix}sessionSeconds`) ?? '').trim()
	return {
		consumer,
		...(consumer === 'builtin' && harness ? { harness } : {}),
		...(consumer === 'external' && name ? { name } : {}),
		...(oracle && consumer === 'builtin' && form.get(`${prefix}confirmed`) === 'on'
			? { confirmed: 'ai-oracle' }
			: {}),
		...(claim && seconds ? { claimSeconds: Number(seconds) } : {}),
		...(claim && session ? { sessionSeconds: Number(session) } : {}),
	}
}

export function servicesFromForm(current: Services, form: URLSearchParams): ServicesForm['services'] {
	const section = form.get('section') ?? ''
	if (routedServices.includes(section as RoutedService))
		return { ...current, [section]: routeFromForm(form, '', section === 'oracle', true) } as Services
	if (section === 'types') {
		const types = typeList(current)
			.filter((type) => form.get(`${type}.consumer`))
			.map((type) => [type, routeFromForm(form, `${type}.`, type.startsWith('oracle.'), false)])
		return { ...current, types: Object.fromEntries(types) } as Services
	}
	if (section === 'next')
		return {
			...current,
			next: {
				...Object.fromEntries(nextLinks.map(([name]) => [name, form.get(name) === 'on'])),
				exploreAgain: {
					on: form.get('exploreAgain') === 'on',
					maxExplorations: Number(form.get('maxExplorations') ?? ''),
				},
			},
		} as Services
	return current
}
