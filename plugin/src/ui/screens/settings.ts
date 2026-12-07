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
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { button, formButton } from '../components/button.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { field, textArea, textInput } from '../components/field.ts'
import { listPageRow } from '../components/list-row.ts'
import { notice } from '../components/notice.ts'
import { heading } from '../components/page-heading.ts'
import { instanceCard, instanceCards } from '../components/instance-card.ts'
import { statusMark } from '../components/status-mark.ts'
import { jumpLinks, pageTabs } from '../components/tabs.ts'
import { html, join, plural, short, time } from '../html.ts'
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
	return pageTabs({
		label: 'Settings pages',
		tabs: settingsPages.map((page) => ({ href: page.path, label: page.label })),
		current,
	})
}

export function settingsPage(current: string, title: string, subjects: string[], body: Html, status?: number): Page {
	const parent = settingsPages.find((page) => page.path === current)!
	const detail = title !== parent.label
	return {
		title,
		section: 'settings',
		subjects,
		status,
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

function none(text = 'none') {
	return html`<span class="sc-muted">${text}</span>`
}

function words(items: string[]) {
	return items.length
		? join(
				items.map((item) => html`<code>${item}</code>`),
				' '
			)
		: none()
}

function targetsList(store: Store, open: string | null) {
	const targets = targetList(store)
	if (!targets.length)
		return html`<div data-region="targets">
			${emptyNotice({ what: 'No target yet.', next: html`Record one with <code>checkmate target open</code>.` })}
		</div>`
	return html`<ul class="sc-recipes is-list" aria-label="Targets" data-region="targets" data-list>
		${targets.map((target) =>
			listPageRow({
				key: `target:${target.targetId}`,
				href: `/settings/targets/${target.targetId}`,
				top: target.targetId,
				tags: html`<span class="sc-muted"
					>${target.revision === null ? 'no profile yet' : `@${target.revision}`}</span
				>`,
				lines: [
					html`<code>${target.capabilities.join(' ') || 'no capability'}</code> ·
						${target.entryPoints.join(', ') || 'no entry point'}`,
					plural(target.activeInstances, 'active instance'),
				],
				open: target.targetId === open,
			})
		)}
	</ul>`
}

function archivedTargets(store: Store) {
	const targets = archivedRecords(store, 'target')
	if (!targets.length) return ''
	return html`<section class="sc-stack is-tight" aria-labelledby="archived-targets" data-region="archived-targets">
		<h2 id="archived-targets">Archived targets <span class="sc-count-n">${targets.length}</span></h2>
		<div class="sc-stack is-tight" data-list>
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
	return html`${heading({
			title: 'Targets',
			sub: 'Each target with its latest revision and its active instances.',
			actions: button({ label: 'New target', href: '/setup' }),
		})}
		<div class="sc-split is-list-first">${targetsList(store, open)} ${detail}</div>
		${archivedTargets(store)}`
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
					{ content: entry.name, attrs: { class: 'is-mono' } },
					{ content: entry.kind, attrs: { class: 'is-mono' } },
					entry.purpose,
				],
			})
		),
		scroll: true,
	})
}

function toolsTable(profile: Profile) {
	if (!profile.tools.length) return html`<p class="sc-empty is-line">No tools.</p>`
	return dataTable({
		columns: ['Tool', 'Kind', 'Version', 'At setup', 'Purpose'],
		rows: profile.tools.map((tool) =>
			tableRow({
				cells: [
					{ content: tool.name, attrs: { class: 'is-mono' } },
					{ content: tool.kind, attrs: { class: 'is-mono' } },
					{ content: tool.version ?? '–', attrs: { class: 'is-mono' } },
					tool.reachable
						? statusMark({ state: 'passed', label: 'reachable' })
						: statusMark({ state: 'failed', label: 'unreachable' }),
					tool.purpose,
				],
			})
		),
		scroll: true,
	})
}

function profileFacts(profile: Profile) {
	const approvals = profile.approvals ?? { plan: 'required', result: 'required' }
	return html`<dl class="sc-facts">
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
		<dd>${profile.cleanup}</dd>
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
							<p class="sc-help">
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
	if (!revisions.length) return html`<p class="sc-empty is-line">No profile yet.</p>`
	return html`<ol class="history">
		${revisions.map(
			(item) =>
				html`<li class="${item.revision === shown ? 'current' : ''}">
					<div class="record-h">
						<a class="sc-mono rev" href="/settings/targets/${targetId}?revision=${item.revision}"
							>${targetId}@${item.revision}</a
						>
						<span class="sc-muted">by ${item.actor} · ${time(item.at)}</span>
						<code class="sc-muted sc-note" title="${item.sha256}">${short(item.sha256)}</code>
						<span class="sc-muted sc-note"
							>${item.changed.length ? html`changed ${item.changed.join(', ')}` : 'first revision'}</span
						>
					</div>
				</li>`
		)}
	</ol>`
}

function actorInput(context: Context, id: string) {
	if (context.actor) return ''
	return html`${field({ id: id, label: 'Your name', control: textInput({ id: id, name: 'actor', attrs: { required: true, autocomplete: 'name' } }) })}`
}

function retireControl(context: Context, targetId: string, instance: InstanceRecord, retire: RetireState) {
	if (instance.retired) return html`<span class="sc-muted sc-note">retired by ${instance.retired.actor}</span>`
	const failed = retire?.instanceId === instance.instanceId ? retire.error : null
	return html`<details class="retire" ${failed ? html`open` : ''} data-open-key="retire:${instance.instanceId}">
		${formButton({ label: 'Retire', element: 'summary', inline: true, attrs: { 'aria-label': `Retire ${instance.instanceId}` } })}
		<form
			method="post"
			action="/settings/targets/${targetId}/instances/${instance.instanceId}/retire"
			class="confirm-box"
		>
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<input type="hidden" name="confirmed" value="1" />
			<p>Retire <code>${instance.instanceId}</code>? No new run can start on it. Its runs stay as they are.</p>
			${failed ? html`<p class="sc-error" role="alert">${failed}</p>` : ''}
			${actorInput(context, `retire-actor-${instance.instanceId}`)}
			<div class="sc-row-btns">${formButton({ label: 'Confirm retire', emphasis: 'primary' })}</div>
		</form>
	</details>`
}

function slotsText(declared: number | null, effective: number | null) {
	const shown = effective === null ? 'no limit' : plural(effective, 'work at a time', 'works at a time')
	if (declared === effective) return shown
	return `${shown} (declared ${declared ?? 'none'}; the data reset allows one work at a time)`
}

function resourceLine(item: ResourceRecord) {
	return html`<div>
		<code>${item.kind} ${item.resourceId}</code
		>${item.retired ? html` <span class="sc-muted">retired</span>` : ''}${
			item.facts ? html` · ${item.facts}` : ''
		}${item.references.length ? html` · references ${words(item.references)}` : ''}
	</div>`
}

function resourcesText(items: ResourceRecord[]) {
	return items.length ? html`${items.map(resourceLine)}` : none()
}

function instancesList(
	store: Store,
	context: Context,
	targetId: string,
	instances: InstanceRecord[],
	retire: RetireState
) {
	if (!instances.length) return html`<p class="sc-empty is-line">No instance yet. Add one to start runs.</p>`
	const slots = instanceSlots(store, targetId)
	const resources = resourceList(store, targetId)
	return instanceCards(
		instances.map((instance) =>
			instanceCard({
				id: instance.instanceId,
				mark: instance.retired ? statusMark({ state: 'retired' }) : statusMark({ state: 'active' }),
				added: html`Added by ${instance.addedBy} · ${time(instance.addedAt)}`,
				action: html`<span class="sc-row-btns"
					>${retireControl(context, targetId, instance, retire)}
					${recordAction({ action: 'archive', kind: 'instance', id: instance.instanceId, targetId, after: `/settings/targets/${targetId}` })}
					${recordAction({ action: 'delete', kind: 'instance', id: instance.instanceId, targetId, after: `/settings/targets/${targetId}` })}</span
				>`,
				entries: Object.entries(instance.entries),
				rows: [
					['Environment', instance.environment ?? none()],
					['References', words(instance.references)],
					[
						'Slots',
						slotsText(
							instance.slots,
							slots.find((item) => item.instanceId === instance.instanceId)?.effectiveSlots ?? null
						),
					],
					['Resources', resourcesText(resources.filter((item) => item.instanceId === instance.instanceId))],
				],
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
	return html`<section
		aria-labelledby="archived-instances"
		data-region="archived-instances"
		class="sc-stack is-tight"
	>
		<h2 id="archived-instances">Archived instances <span class="sc-count-n">${archived.length}</span></h2>
		<div class="sc-stack is-tight" data-list>
			${archived.map((id) =>
				recordRow({
					key: `archived-instance:${id}`,
					label: id,
					title: html`<span class="sc-mono">${id}</span>`,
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
	return html`<section
		class="sc-card decision"
		aria-labelledby="add-instance"
		data-region="instance-form"
		data-stale-message="${targetId} changed. Review it before you add the instance."
	>
		<h2 class="sc-card-h" id="add-instance">Add instance</h2>
		<p class="sc-help">
			An instance is one place where the target runs. Adding one needs no new revision and no approval.
		</p>
		<div data-stale-slot>
			${
				form?.error
					? html`<p class="sc-error" role="alert" data-field="${form.field ?? ''}">${form.error}</p>`
					: ''
			}
		</div>
		<form method="post" action="/settings/targets/${targetId}/instances" class="sc-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			${field({ id: 'instance-id', label: 'Instance ID', control: textInput({ id: 'instance-id', name: 'instanceId', value: value('instanceId'), attrs: { required: true, pattern: '[A-Za-z0-9][A-Za-z0-9_\\-]{0,95}', placeholder: 'staging' } }), help: 'Letters, digits, _ or -. An instance ID is not used again.' })}
			${entryPoints.map((entry) =>
				field({
					id: `entry-${entry.name}`,
					label: html`${entry.name} <span class="sc-req">${entry.kind}</span>`,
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
			${field({ id: 'environment', label: html`Environment <span class="sc-req">optional</span>`, control: textInput({ id: 'environment', name: 'environment', value: value('environment'), attrs: { placeholder: 'UAT sandbox' } }) })}
			${field({ id: 'references', label: html`References <span class="sc-req">optional</span>`, control: textArea({ id: 'references', name: 'references', rows: 2, value: value('references'), attrs: { 'aria-describedby': 'references-help' } }), help: 'One per line, for example an authentication alias. No secrets.', helpId: 'references-help' })}
			${actorInput(context, 'instance-actor')}
			<div class="sc-row-btns">${formButton({ label: 'Add instance', emphasis: 'primary' })}</div>
		</form>
	</section>`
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
	const older = html` · <a href="/settings/targets/${targetId}">latest is ${latest}</a>`
	const revisionText = shown ? `Revision ${shown.revision}` : ''
	const sub = shown
		? html`${revisionText}${shown.revision === latest ? ' (latest)' : older} · ${instancesText}`
		: html`No profile yet. Run <code>checkmate qa setup ${targetId}</code>. ${instancesText}.`
	const shape = shown
		? html`<section aria-labelledby="tools">
					<h2 id="tools">Tools <span class="sc-count-n">${shown.profile.tools.length}</span></h2>
					${toolsTable(shown.profile)}
				</section>
				<section aria-labelledby="profile">
					<h2 id="profile">Profile</h2>
					${profileFacts(shown.profile)}
				</section>`
		: notice({ kind: 'info', content: html`The setup request is recorded. The profile is not saved yet.` })
	return html`<div class="sc-stack" data-region="target">
		<header class="sc-h is-sub">
			<div class="sc-h-text">
				<h2 class="sc-h-title">${targetId}</h2>
				<p>${sub}</p>
			</div>
			<div class="sc-h-act">
				${shown ? html`<span class="sc-note" title="${shown.sha256}">sha256 <code>${short(shown.sha256)}</code></span>` : ''}
				${shown ? formButton({ label: 'Edit target', href: `/settings/targets/${targetId}/edit`, inline: true, attrs: { 'data-edit-key': true } }) : ''}
				${recordAction({ action: 'archive', kind: 'target', id: targetId, after: '/settings/targets' })}
				${recordAction({ action: 'delete', kind: 'target', id: targetId, after: '/settings/targets' })}
			</div>
		</header>
		${jumpLinks({
			links: [
				{ href: '#entry-points', label: 'Entry points' },
				{ href: '#instances', label: 'Instances' },
				...(shown
					? [
							{ href: '#tools', label: 'Tools' },
							{ href: '#profile', label: 'Profile' },
						]
					: []),
				{ href: '#history', label: 'History' },
			],
		})}
		<section aria-labelledby="entry-points">
			<h2 id="entry-points">Entry points <span class="sc-count-n">${request.entryPoints.length}</span></h2>
			${entryPointsTable(request.entryPoints)}
		</section>
		<section aria-labelledby="instances" data-region="instances">
			<h2 id="instances">Instances <span class="sc-count-n">${instances.length}</span></h2>
			${
				retire && !instances.some((instance) => instance.instanceId === retire.instanceId && !instance.retired)
					? html`<p class="sc-error" role="alert">${retire.error}</p>`
					: ''
			}
			${instancesList(store, context, targetId, instances, retire)}
		</section>
		${archivedInstances(store, targetId)} ${shape}
		<section aria-labelledby="history" data-region="target-history">
			<h2 id="history">History</h2>
			${historyList(store, targetId, shown?.revision ?? 0)}
		</section>
		${addForm(context, targetId, request.entryPoints, form)}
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
		return html`<span class="sc-error" role="status">${error.message} ${error.hint ?? ''}</span>`
	}
}

const harnessSections = ['program', 'rules', 'models', 'chats'] as const
type HarnessSection = (typeof harnessSections)[number]
const harnessTitles: Record<HarnessSection, string> = {
	program: 'Program',
	rules: 'Tool rules of testers',
	models: 'Models',
	chats: 'Chats',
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
	const testerValue = testerModel?.value ?? testerModelText(store, harness)
	const requestValue = model?.value ?? requestModelText(store, harness)
	const levelModels = [...new Set(Object.values(testLevels).map((level) => level.model))]
	const testerDefault = !pi && levelModels.length === 1 ? levelModels[0] : ''
	const sections: Record<HarnessSection, Html> = {
		program: html`<section class="sc-card" aria-labelledby="harness-program-h">
			<h2 class="sc-card-h" id="harness-program-h">Program for this workspace</h2>
			<form method="post" action="/settings/harness/select" class="sc-form">
				<input type="hidden" name="csrf" value="${context.csrf}" />
				${field({
					id: 'coding-harness',
					label: 'Program',
					control: html`<select id="coding-harness" name="harness">
						<option value="claude" ${harness === 'claude' ? html`selected` : ''}>Claude Code</option>
						<option value="pi" ${harness === 'pi' ? html`selected` : ''}>Pi</option>
					</select>`,
					help: 'Applies to new tests and chats in this workspace.',
				})}
				<div class="sc-row-btns">${formButton({ label: 'Save the program' })}</div>
			</form>
			<p class="sc-note" id="harness-program">Current executable · ${harnessProgram(effectiveEnv)}</p>
		</section>`,
		rules: html`<section class="sc-card" aria-labelledby="claude-rules">
			<h2 class="sc-card-h" id="claude-rules">Tool rules of testers</h2>
			<p class="sc-help" data-key="permission-bash">
				${pi ? 'With Bash, testers can run commands. Without it, they cannot use Bash.' : 'With Bash, testers run commands without asking. Without it, each command asks you here. A tester waits up to 10 minutes for an answer.'}
			</p>
			<p class="sc-help" data-region="permission-hook">
				${
					liveUi(context.workspace)
						? 'Testers that start now can ask you in this UI when a tool needs a permission.'
						: 'Testers that start now cannot ask you. The UI of this folder does not run. A tool that needs a permission is denied.'
				}
			</p>
			<form method="post" action="/settings/harness/rules" class="sc-form">
				<input type="hidden" name="csrf" value="${context.csrf}" />
				<input type="hidden" name="harness" value="${harness}" />
				<div class="sc-field">
					<label class="sc-label" for="tester-rules">Default tools for new tests</label>
					<input
						id="tester-rules"
						name="rules"
						maxlength="400"
						autocomplete="off"
						value="${form?.value ?? context.testerRules}"
						aria-describedby="tester-rules-help"
						${form ? html`autofocus` : ''}
					/>
					<p class="sc-help" id="tester-rules-help">
						${pi ? 'Enter tool names separated by spaces, for example read bash.' : 'Enter tool rules separated by spaces, for example Read Bash.'}
					</p>
					${form ? html`<p class="sc-error" role="alert" data-field="rules">${form.error}</p>` : ''}
				</div>
				<div class="sc-row-btns">${formButton({ label: 'Save the rules' })}</div>
			</form>
		</section>`,
		models: html`<section
			class="sc-card"
			aria-labelledby="model-settings"
			data-model-catalog="${harness}"
			data-tester-default="${testerDefault}"
		>
			<h2 class="sc-card-h" id="model-settings">
				Models ${formButton({ label: 'Refresh models', attrs: { type: 'button', 'data-model-refresh': true } })}
			</h2>
			<p class="sc-help">
				Choose a model for each kind of work. Choose a default or a model from the list. If the coding harness
				cannot use a saved model, a delegated worker uses the harness default. The reply says so.
			</p>
			<p class="sc-help" role="status" data-model-status>Loading models from ${pi ? 'Pi' : 'Claude Code'}…</p>
			${field({
				id: 'model-filter',
				label: 'Filter models',
				control: textInput({
					id: 'model-filter',
					attrs: { type: 'search', autocomplete: 'off', placeholder: 'Search available models' },
				}),
			})}
			<form method="post" action="/settings/harness/models" class="sc-form">
				<input type="hidden" name="csrf" value="${context.csrf}" />
				<input type="hidden" name="harness" value="${harness}" />
				<div class="sc-pair is-model">
					<div class="sc-field">
						<label class="sc-label" for="tester-model">Model for testers</label>
						<select
							id="tester-model"
							name="testerModel"
							aria-describedby="tester-model-help"
							data-model-select
						>
							<option value="">${pi ? 'Pi default' : 'Test level default'}</option>
							${testerValue ? html`<option value="${testerValue}" selected>${testerValue}</option>` : ''}
						</select>
						<p class="sc-help" id="tester-model-help">
							${pi ? 'The Pi default is the model configured in Pi.' : 'The test level selects its default model.'}
							Delegated execute workers also use this model${pi ? '' : ', or the Claude Code default'}.
						</p>
						<p class="sc-help" data-model-unavailable="tester-model" hidden></p>
						${testerModel?.error ? html`<p class="sc-error" role="alert" data-field="model">${testerModel.error}</p>` : ''}
					</div>
					<div class="sc-field" hidden>
						<label class="sc-label" for="tester-effort">Reasoning effort for testers</label>
						<select
							id="tester-effort"
							name="testerEffort"
							data-effort-for="tester-model"
							data-saved-effort="${testerEffortText(store, harness)}"
							disabled
						></select>
					</div>
				</div>

				<div class="sc-pair is-model">
					<div class="sc-field">
						<label class="sc-label" for="request-model">Model for chats</label>
						<select
							id="request-model"
							name="requestModel"
							aria-describedby="request-model-help"
							data-model-select
						>
							<option value="">${pi ? 'Pi default' : 'Claude Code default'}</option>
							${requestValue ? html`<option value="${requestValue}" selected>${requestValue}</option>` : ''}
						</select>
						<p class="sc-help" id="request-model-help">
							The default is the model configured in ${pi ? 'Pi' : 'Claude Code'}. Delegated setup, plan,
							and revise workers and the built-in AI Oracle also use this model.
						</p>
						<p class="sc-help" data-model-unavailable="request-model" hidden></p>
						${model?.error ? html`<p class="sc-error" role="alert" data-field="model">${model.error}</p>` : ''}
					</div>
					<div class="sc-field" hidden>
						<label class="sc-label" for="request-effort">Reasoning effort for chats</label>
						<select
							id="request-effort"
							name="requestEffort"
							data-effort-for="request-model"
							data-saved-effort="${requestEffortText(store, harness)}"
							disabled
						></select>
					</div>
				</div>
				<div class="sc-row-btns">${formButton({ label: 'Save models', emphasis: 'primary' })}</div>
			</form>
		</section>`,
		chats: html`<section class="sc-card" aria-labelledby="chat-settings">
			<h2 class="sc-card-h" id="chat-settings">Chats</h2>

			<p class="sc-help">
				New chats use ${pi ? 'Pi' : 'Claude Code'} and your chat model by default. Change the harness, model, or
				effort for the next message in the chat.
			</p>
			<div class="sc-row-btns">${formButton({ label: 'Open Chats', href: '/chats' })}</div>
		</section>`,
	}
	const shown: HarnessSection = form
		? 'rules'
		: model || testerModel
			? 'models'
			: (harnessSections.find((item) => item === section) ?? 'program')
	const summary: Record<HarnessSection, Html | string> = {
		program: pi ? 'Pi' : 'Claude Code',
		rules: html`<code>${context.testerRules || 'none'}</code>`,
		models: `Testers: ${testerValue || (pi ? 'Pi default' : 'test level default')} · Chats: ${requestValue || (pi ? 'Pi default' : 'Claude Code default')}`,
		chats: 'The harness and model of new chats.',
	}
	const body = html`${heading({ title: 'Coding harness', sub: null })}
		<div class="sc-split is-list-first">
			<ul class="sc-recipes is-list" aria-label="Coding harness settings" data-region="harness-sections">
				${harnessSections.map((item) =>
					listPageRow({
						key: `section:${item}`,
						href: `/settings/harness?section=${item}`,
						top: harnessTitles[item],
						tags: '',
						lines: [summary[item]],
						open: item === shown,
					})
				)}
			</ul>
			<div class="sc-stack" data-region="harness-section">${sections[shown]}</div>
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
type ServicesSection = (typeof servicesSections)[number]
const servicesTitles: Record<ServicesSection, string> = { ...serviceTitles, types: 'Work types', next: 'Next work' }

export type ServicesForm = { section: string; services: Services; error: string }

// Factory has no built-in agent in this version, so its routes do not offer one.
function offeredConsumers(where: string) {
	return where.startsWith('factory') ? consumers.filter((consumer) => consumer !== 'builtin') : consumers
}

function consumerSelect(
	id: string,
	name: string,
	value: string | undefined,
	where: string,
	blank?: string,
	label?: string
) {
	return html`<select id="${id}" name="${name}" ${label ? html`aria-label="${label}"` : ''}>
		${blank === undefined ? '' : html`<option value="" ${value === undefined ? html`selected` : ''}>${blank}</option>`}
		${offeredConsumers(where).map(
			(consumer) =>
				html`<option value="${consumer}" ${value === consumer ? html`selected` : ''}>
					${consumerLabels[consumer]}
				</option>`
		)}
	</select>`
}

function harnessSelect(id: string, name: string, value: string | undefined, workspace: string, label?: string) {
	return html`<select id="${id}" name="${name}" ${label ? html`aria-label="${label}"` : ''}>
		<option value="" ${value === undefined ? html`selected` : ''}>Workspace harness (${workspace})</option>
		${(['claude', 'pi'] as const).map(
			(harness) =>
				html`<option value="${harness}" ${value === harness ? html`selected` : ''}>
					${harnessLabels[harness]}
				</option>`
		)}
	</select>`
}

function nameInput(id: string, name: string, value: string | undefined, label?: string) {
	return textInput({
		id,
		name,
		value: value ?? '',
		attrs: {
			autocomplete: 'off',
			pattern: '[a-z0-9][a-z0-9\\-]{0,63}',
			placeholder: 'ci-runner',
			...(label ? { 'aria-label': label } : {}),
		},
	})
}

function check(name: string, label: string, checked: boolean, title = '') {
	return html`<label class="sc-radio" title="${title}"
		><input type="checkbox" name="${name}" value="on" ${checked ? html`checked` : ''} /><span>${label}</span></label
	>`
}

function disclaimer(name: string, checked: boolean) {
	return html`${notice({ kind: 'warn', content: aiOracleDisclaimer })}
		<fieldset class="sc-radios">
			<legend class="sc-label">Built-in AI oracle</legend>
			${check(name, 'I confirm the disclaimer for a built-in oracle', checked)}
		</fieldset>`
}

function typeConsent(type: string, route: TypeRoute | undefined) {
	if (!type.startsWith('oracle.')) return ''
	return html`<label class="sc-radio"
		><input
			type="checkbox"
			name="${type}.confirmed"
			value="on"
			aria-label="${type}: I confirm the disclaimer for a built-in oracle"
			${route?.confirmed === 'ai-oracle' ? html`checked` : ''}
		/><span>Confirm</span></label
	>`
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
	return form?.section === section ? html`<p class="sc-error" role="alert">${form.error}</p>` : ''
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
	return html`<section class="sc-card" aria-labelledby="${id}-h">
		<h2 class="sc-card-h" id="${id}-h">${serviceTitles[service]}</h2>
		<p class="sc-help">${serviceHelp[service]} A person can take any work, whatever its route says.</p>
		<form method="post" action="/settings/services" class="sc-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<input type="hidden" name="section" value="${service}" />
			${field({ id: `${id}-consumer`, label: 'Consumer', control: consumerSelect(`${id}-consumer`, 'consumer', route.consumer, service), help: 'Who claims the work of this service. A work type route in Work types wins over this route.' })}
			${service === 'factory' ? '' : field({ id: `${id}-harness`, label: html`Harness <span class="sc-req">built-in agent</span>`, control: harnessSelect(`${id}-harness`, 'harness', route.harness, workspace), help: 'The host keeps the models, the credentials, and the permissions.' })}
			${field({ id: `${id}-name`, label: html`Name <span class="sc-req">external system</span>`, control: nameInput(`${id}-name`, 'name', route.name), help: html`Checkmate records the consumer as <code>${service}:&lt;name&gt;</code>.` })}
			${service === 'qa' ? field({ id: `${id}-session`, label: 'Session period in seconds', control: textInput({ id: `${id}-session`, name: 'sessionSeconds', value: route.sessionSeconds === undefined ? '' : String(route.sessionSeconds), attrs: { type: 'number', min: 60, max: 86400, placeholder: String(defaultSessionSeconds) } }), help: 'A test in a Claude Code session expires when the session calls no step in this time. A session that a person attends for long can set 3600.' }) : ''}
			${field({ id: `${id}-claim`, label: 'Claim time in seconds', control: textInput({ id: `${id}-claim`, name: 'claimSeconds', value: route.claimSeconds === undefined ? '' : String(route.claimSeconds), attrs: { type: 'number', min: 1, max: 86400, placeholder: String(defaultClaimSeconds) } }), help: 'A claim expires when no report comes in this time.' })}
			${
				service === 'oracle'
					? html`<p class="sc-help">
								Approval and acceptance stay with a person until you give each of them a route in Work
								types.
							</p>
							${disclaimer('confirmed', route.confirmed === 'ai-oracle')}`
					: ''
			}
			${formError(form, service)}
			<div class="sc-row-btns">
				${formButton({ label: `Save the ${serviceTitles[service]} route`, emphasis: 'primary' })}
			</div>
		</form>
	</section>`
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
				html`<code>${type}</code>${guarded ? html` <span class="sc-req">guarded</span>` : ''}`,
				consumerSelect(
					`${id}-consumer`,
					`${type}.consumer`,
					route?.consumer,
					type,
					guarded ? 'Person (guarded)' : 'Service route',
					`${type} consumer`
				),
				type.startsWith('factory.')
					? ''
					: harnessSelect(`${id}-harness`, `${type}.harness`, route?.harness, workspace, `${type} harness`),
				nameInput(`${id}-name`, `${type}.name`, route?.name, `${type} external name`),
				typeConsent(type, route),
			],
		})
	})
	return html`<section class="sc-card" aria-labelledby="service-types-h">
		<h2 class="sc-card-h" id="service-types-h">Work types</h2>
		<p class="sc-help">
			A work type route wins over the route of its service. Guarded types do not take the route of the oracle.
			They stay with a person until you set a route here.
		</p>
		<form method="post" action="/settings/services" class="sc-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<input type="hidden" name="section" value="types" />
			${notice({ kind: 'warn', content: aiOracleDisclaimer })}
			<p class="sc-help">
				A built-in route of an oracle type needs its own confirmation in the AI oracle column.
			</p>
			${dataTable({ columns: ['Work type', 'Consumer', 'Harness', 'Name', 'AI oracle'], rows, scroll: true })}
			${formError(form, 'types')}
			<div class="sc-row-btns">${formButton({ label: 'Save the work type routes', emphasis: 'primary' })}</div>
		</form>
	</section>`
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
	return html`<section class="sc-card" aria-labelledby="service-next-h">
		<h2 class="sc-card-h" id="service-next-h">Next work</h2>
		<p class="sc-help">
			By default Checkmate requests no work by itself. A person, a skill, or a pipeline requests each work. A link
			that is on requests its next work in the write of its trigger, through the route of that work. A link that
			cannot request records why on the plan page.
		</p>
		${notice({
			kind: on.length ? 'warn' : 'info',
			content: on.length
				? html`<p>
						<strong>On: ${on.join(', ')}.</strong> A link starts paid agent work with nobody asking, when
						the route of its work is the built-in agent.
					</p>`
				: html`<p>All links are off. Nothing requests work automatically.</p>`,
		})}
		<form method="post" action="/settings/services" class="sc-form">
			<input type="hidden" name="csrf" value="${context.csrf}" />
			<input type="hidden" name="section" value="next" />
			<fieldset class="sc-radios">
				<legend class="sc-label">Links</legend>
				${nextLinks.map(([name, label, help]) => check(name, label, next[name], help))}
				${check('exploreAgain', 'Explore again', next.exploreAgain.on, 'A qa.explore result with rules that are not clean requests the next qa.explore.')}
			</fieldset>
			${field({ id: 'next-max-explorations', label: 'Explorations for each build', control: textInput({ id: 'next-max-explorations', name: 'maxExplorations', value: String(next.exploreAgain.maxExplorations), attrs: { type: 'number', min: 1, max: 20, required: true } }), help: 'Explore again stops at this number of explorations for one build.' })}
			${formError(form, 'next')}
			<div class="sc-row-btns">${formButton({ label: 'Save the links', emphasis: 'primary' })}</div>
		</form>
	</section>`
}

function nextText(next: Services['next']) {
	const on = [...nextLinks.map(([name]) => next[name]), next.exploreAgain.on].filter(Boolean).length
	return on ? plural(on, 'link') + ' on' : 'All links off'
}

function servicesNotices(store: Store, warnings: string[]) {
	const stranded = listWork(store, { open: true }).filter((row) => row.runner === 'stranded')
	return html`<div data-region="services-notices">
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
	const body = html`${heading({ title: 'Services', sub: 'Who takes the work of each service, and which next work Checkmate requests.' })}
		${servicesNotices(store, warnings)}
		<div class="sc-split is-list-first">
			<ul class="sc-recipes is-list" aria-label="Services settings" data-region="services-sections">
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
			</ul>
			<div class="sc-stack" data-region="services-section">${sections[shown]()}</div>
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
