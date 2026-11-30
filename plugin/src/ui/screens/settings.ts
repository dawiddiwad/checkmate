import type { Store } from '../../store.ts'
import type { Profile } from '../../types.ts'
import type { EntryPoint, InstanceRecord } from '../../targets.ts'
import { Refusal } from '../../contracts.ts'
import {
	requestEffortText,
	requestModelText,
	testerEffortText,
	testerModelText,
	workspaceUiEnv,
} from '../../settings.ts'
import { testLevels } from '../../levels.ts'
import { liveUi, requireChild } from '../../sessions.ts'
import { selectedHarness } from '../../pi.ts'
import type { Env } from '../../sessions.ts'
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
import { attributes, html, join, plural, short, time } from '../html.ts'

export type InstanceForm = { values: Record<string, string>; error: string | null; field?: string | null }
export type RulesForm = { value: string; error: string }
export type RetireState = { instanceId: string; error: string } | null

const settingsPages = [
	{ path: '/settings/targets', label: 'Targets' },
	{ path: '/settings/recipes', label: 'Recipes' },
	{ path: '/settings/harness', label: 'Coding harness' },
]

function settingsNav(current: string) {
	return html`<nav class="e84-tabs e84-tabs--bios" aria-label="Settings pages">
		${settingsPages.map(
			(page) =>
				html`<a class="e84-tab" href="${page.path}" ${page.path === current ? html`aria-current="page"` : ''}
					>${page.label}</a
				>`
		)}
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

function targetsLayout(store: Store, open: string | null, detail: Html | '') {
	return html`<div class="e84-heading">
			<p class="e84-lede">Each target with its latest revision and its active instances.</p>
			<div class="e84-actions">${button({ label: 'New target', href: '/setup' })}</div>
		</div>
		${targetsList(store, open)} ${detail}`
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
								<code>checkmate delegate setup ${profile.targetId}</code>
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

function instanceNote(instance: InstanceRecord) {
	const references = instance.references.length ? instance.references.join(' ') : 'none'
	return html`${instance.environment ?? 'No environment'} · references ${references} · added by ${instance.addedBy}
	${time(instance.addedAt)}`
}

function instancesList(context: Context, targetId: string, instances: InstanceRecord[], retire: RetireState) {
	if (!instances.length) return emptyLine({ text: 'No instance yet. Add one to start runs.' })
	return instanceCards(
		instances.map((instance) =>
			instanceCard({
				id: instance.instanceId,
				mark: instance.retired ? statusMark({ state: 'retired' }) : statusMark({ state: 'active' }),
				address: instanceAddress(instance.entries),
				note: instanceNote(instance),
				action: retireControl(context, targetId, instance, retire),
				retired: Boolean(instance.retired),
			})
		)
	)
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
		: html`No profile yet. Run <code>checkmate delegate setup ${targetId}</code>.`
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
				${instancesList(context, targetId, instances, retire)}
			</section>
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
		[`target:${targetId}`],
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

function itemHelp() {
	return html`<div class="e84-split__side e84-stack e84-stack--tight">
		<aside class="e84-setuphelp" aria-label="Item help" data-item-help>
			<h2 class="e84-frame__title">Item help</h2>
			<p><strong class="e84-setuphelp__title" data-item-help-title>Coding harness</strong></p>
			<p data-item-help-text>
				Choose the program, the tool rules, and the models that run tests and chats in this workspace. Each
				group has its own Save.
			</p>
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
		'Tool rules of testers',
		html`<p class="e84-setup__desc" data-key="permission-bash">
				${pi ? 'With Bash, testers can run commands. Without it, they cannot use Bash.' : 'With Bash, testers run commands without asking. Without it, each command asks you here. A tester waits up to 10 minutes for an answer.'}
			</p>
			<p class="e84-setup__desc" data-region="permission-hook">
				${
					liveUi(context.workspace)
						? 'Testers that start now can ask you in this UI when a tool needs a permission.'
						: 'Testers that start now cannot ask you. The UI of this folder does not run. A tool that needs a permission is denied.'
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
		'Models',
		html`<p class="e84-setup__desc">
				Choose a model for each kind of work. Choose a default or a model from the list. If the coding harness
				cannot use a saved model, a delegated worker uses the harness default.
			</p>
			<p class="e84-setup__desc" role="status" data-model-status>Loading models from ${host}…</p>
			<div class="e84-setup">
				${setupRow({
					id: 'model-filter',
					label: 'Filter models',
					control: textInput({
						id: 'model-filter',
						attrs: { type: 'search', autocomplete: 'off', placeholder: 'Search available models' },
					}),
				})}
			</div>
			<form method="post" action="/settings/harness/models" class="e84-form">
				<input type="hidden" name="csrf" value="${context.csrf}" />
				<input type="hidden" name="harness" value="${harness}" />
				<div class="e84-setup">
					${setupRow({
						id: 'tester-model',
						label: 'Model for testers',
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
						help: html`${pi ? 'The Pi default is the model configured in Pi.' : 'The test level selects its default model.'}
						Delegated execute workers also use this model${pi ? '' : ', or the Claude Code default'}.`,
						helpId: 'tester-model-help',
						helpHidden: true,
					})}
					${setupRow({
						id: 'request-model',
						label: 'Model for chats',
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
						help: html`The default is the model configured in ${host}. Delegated setup, plan, and revise
						workers also use this model.`,
						helpId: 'request-model-help',
						helpHidden: true,
					})}
					${effortRow('tester-effort', 'Reasoning effort for testers', 'tester-model', 'testerEffort', testerEffortText(store, harness))}
					${effortRow('request-effort', 'Reasoning effort for chats', 'request-model', 'requestEffort', requestEffortText(store, harness))}
				</div>
				<p class="e84-setup__desc" data-model-unavailable="tester-model" hidden></p>
				${testerModel?.error ? html`<p class="e84-field__error e84-setup__desc" role="alert" data-field="model">${testerModel.error}</p>` : ''}
				<p class="e84-setup__desc" data-model-unavailable="request-model" hidden></p>
				${model?.error ? html`<p class="e84-field__error e84-setup__desc" role="alert" data-field="model">${model.error}</p>` : ''}
				<div class="e84-actions">
					${formButton({ label: 'Refresh models', attrs: { type: 'button', 'data-model-refresh': true } })}
					${formButton({ label: 'Save models', emphasis: 'primary', attrs: { autofocus: focused === 'models' && !model?.error && !testerModel?.error } })}
					${current(`Testers: ${testerValue || (pi ? 'Pi default' : 'test level default')} · Chats: ${requestValue || (pi ? 'Pi default' : 'Claude Code default')}`)}
				</div>
			</form>`,
		{ 'data-model-catalog': harness, 'data-tester-default': testerDefault }
	)
	const chats = titledFrame(
		'chat-settings',
		'Chats',
		html`<p class="e84-setup__desc">
				New chats use ${host} and your chat model by default. Change the harness, model, or effort for the next
				message in the chat.
			</p>
			<div class="e84-actions">
				${formButton({ label: 'Open Chats', href: '/chats', attrs: { autofocus: focused === 'chats' } })}
			</div>`
	)
	const body = html`<div class="e84-split">
		<div class="e84-stack">${program} ${rules} ${models} ${chats}</div>
		${itemHelp()}
	</div>`
	return settingsPage('/settings/harness', 'Coding harness', ['*'], body)
}
