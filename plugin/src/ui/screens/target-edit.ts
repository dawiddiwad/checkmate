import type { Store } from '../../store.ts'
import type { Profile } from '../../types.ts'
import type { InstanceRecord } from '../../targets.ts'
import type { ResourceRecord } from '../../leases.ts'
import { resourceList } from '../../leases.ts'
import { instanceList, targetRevision } from '../../targets.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { listEditor, listItem } from '../components/list-editor.ts'
import { notice } from '../components/notice.ts'
import { jumpLinks } from '../components/tabs.ts'
import { html, short } from '../html.ts'
import { pathCheck, pathField, pathSelect, recordForm } from '../record-form.ts'
import { referencesEditor } from './plan-edit.ts'
import { settingsPage } from './settings.ts'

type EntryPoint = Profile['entryPoints'][number]
type Tool = Profile['tools'][number]
type LeaseRule = NonNullable<Profile['leases']>[string] & { kind: string }

function options(values: string[]): Array<[string, string]> {
	return values.map((value) => [value, value.replace('_', ' ')])
}

function entryItem(at: string, entry: EntryPoint | null) {
	return listItem({
		noun: 'entry point',
		title: entry ? entry.name : 'New entry point',
		base: entry ?? undefined,
		body: html`<div class="e84-list-ed__fields">
			${pathField({ id: `${at}-name`, label: 'Name', path: 'name', value: entry?.name, required: true })}
			${pathSelect({ id: `${at}-kind`, label: 'Kind', path: 'kind', value: entry?.kind ?? 'url', options: options(['url', 'command', 'value']) })}
			${pathField({ id: `${at}-purpose`, label: 'Purpose', path: 'purpose', value: entry?.purpose, required: true })}
		</div>`,
	})
}

function toolItem(at: string, tool: Tool | null) {
	return listItem({
		noun: 'tool',
		title: tool ? tool.name : 'New tool',
		base: tool ?? { reachable: false },
		body: html`<div class="e84-list-ed__fields">
				${pathField({ id: `${at}-name`, label: 'Name', path: 'name', value: tool?.name, required: true })}
				${pathSelect({ id: `${at}-kind`, label: 'Kind', path: 'kind', value: tool?.kind ?? 'cli', options: options(['cli', 'mcp', 'skill']) })}
				${pathField({ id: `${at}-version`, label: 'Version', path: 'version', value: tool?.version })}
				${pathField({ id: `${at}-executable`, label: 'Executable', path: 'executable', value: tool?.executable })}
			</div>
			${pathField({ id: `${at}-purpose`, label: 'Purpose', path: 'purpose', value: tool?.purpose, required: true })}
			${pathCheck({ id: `${at}-reachable`, label: 'Reachable at setup', path: 'reachable', checked: tool?.reachable ?? false })}`,
	})
}

function leaseItem(at: string, rule: LeaseRule | null) {
	return listItem({
		noun: 'lease rule',
		title: rule ? rule.kind : 'New lease rule',
		body: html`<div class="e84-list-ed__fields">
			${pathField({ id: `${at}-kind`, label: 'Resource kind', path: 'kind', value: rule?.kind, required: true, help: 'For example account.' })}
			${pathSelect({
				id: `${at}-per`,
				label: 'One for each',
				path: 'per',
				value: rule?.per ?? 'work',
				options: [
					['work', 'work'],
					['tester', 'replicant'],
				],
			})}
			${pathField({ id: `${at}-max`, label: 'Longest hold (seconds)', path: 'maxSeconds', type: 'int', value: rule?.maxSeconds })}
			${pathCheck({ id: `${at}-required`, label: 'Required', path: 'required', checked: rule?.required ?? true })}
		</div>`,
	})
}

function profileForm(context: Context, targetId: string, revision: number, sha256: string, profile: Profile) {
	const approvals = profile.approvals ?? { plan: 'required', result: 'required' }
	const leases = Object.entries(profile.leases ?? {}).map(([kind, rule]) => ({ kind, ...rule }))
	const body = html`<section class="e84-sec" aria-labelledby="edit-profile">
			<h2 class="e84-section" id="edit-profile">Profile</h2>
			<div class="e84-list-ed__fields">
				${pathField({ id: 'profile-capabilities', label: 'Capabilities', path: 'capabilities', type: 'words', value: profile.capabilities.join(', '), required: true })}
				${pathField({ id: 'profile-operations', label: 'Allowed operations', path: 'allowedOperations', type: 'words', value: profile.allowedOperations.join(', '), required: true })}
				${pathSelect({ id: 'profile-auth', label: 'Authentication', path: 'authentication.kind', value: profile.authentication.kind, options: options(['none', 'environment', 'browser_session']) })}
				${pathField({ id: 'profile-auth-refs', label: 'Authentication references', path: 'authentication.references', type: 'words', value: profile.authentication.references.join(', '), help: 'Names of host secrets. No secrets.' })}
				${pathSelect({ id: 'profile-plan-approval', label: 'Plan approval', path: 'approvals.plan', value: approvals.plan, options: options(['required', 'none']) })}
				${pathSelect({ id: 'profile-result-approval', label: 'Result approval', path: 'approvals.result', value: approvals.result, options: options(['required', 'none']) })}
				${pathSelect({ id: 'profile-startup', label: 'Startup owner', path: 'startup.owner', value: profile.startup.owner, options: options(['factory', 'checkmate']) })}
				${pathField({ id: 'profile-level', label: 'Exploration level', path: 'explore.level', value: profile.explore?.level, list: 'edit-levels' })}
				${pathField({ id: 'profile-explorers', label: 'Explorers', path: 'explore.explorers', type: 'int', value: profile.explore?.explorers })}
			</div>
			<datalist id="edit-levels">
				<option value="smoke"></option>
				<option value="normal"></option>
				<option value="deep"></option>
			</datalist>
			${pathField({ id: 'profile-startup-command', label: 'Startup commands', path: 'startup.command', type: 'command', value: (profile.startup.command ?? []).join('\n'), rows: 2, help: 'One per line. Empty means the factory starts the application.' })}
			${pathCheck({ id: 'profile-wait', label: 'Wait for the build before testing', path: 'startup.waitForBuild', checked: profile.startup.waitForBuild ?? false })}
			${pathField({ id: 'profile-cleanup', label: 'Cleanup', path: 'cleanup', value: profile.cleanup, rows: 2, required: true })}
			${pathCheck({ id: 'profile-ready', label: 'Ready for live execution', path: 'readyForLiveExecution', checked: profile.readyForLiveExecution })}
		</section>
		<section class="e84-sec" aria-labelledby="edit-entry-points">
			<h2 class="e84-section" id="edit-entry-points">Entry points</h2>
			${listEditor({ name: 'entryPoints', label: 'Entry points', add: 'Add entry point', items: profile.entryPoints.map((entry, i) => entryItem(`entry-${i}`, entry)), template: entryItem('entry-__i__', null) })}
		</section>
		<section class="e84-sec" aria-labelledby="edit-tools">
			<h2 class="e84-section" id="edit-tools">Tools</h2>
			${listEditor({ name: 'tools', label: 'Tools', add: 'Add tool', items: profile.tools.map((tool, i) => toolItem(`tool-${i}`, tool)), template: toolItem('tool-__i__', null) })}
		</section>
		<section class="e84-sec" aria-labelledby="edit-leases">
			<h2 class="e84-section" id="edit-leases">Lease rules</h2>
			${listEditor({ name: 'leases', label: 'Lease rules', add: 'Add lease rule', keyBy: 'kind', help: 'The resources that each work or replicant holds while it tests.', items: leases.map((rule, i) => leaseItem(`lease-${i}`, rule)), template: leaseItem('lease-__i__', null) })}
		</section>
		<section class="e84-sec" aria-labelledby="edit-reset">
			<h2 class="e84-section" id="edit-reset">Reset</h2>
			<div class="e84-list-ed__fields">
				${pathSelect({ id: 'reset-owner', label: 'Reset owner', path: 'reset.owner', value: profile.reset?.owner ?? '', options: [['', 'no reset'], ...options(['checkmate', 'environment', 'isolation', 'factory'])] })}
				${pathField({ id: 'reset-timeout', label: 'Timeout (seconds)', path: 'reset.timeoutSeconds', type: 'int', value: profile.reset?.timeoutSeconds })}
			</div>
			${pathField({ id: 'reset-command', label: 'Reset commands', path: 'reset.command', type: 'command', value: (profile.reset?.command ?? []).join('\n'), rows: 2, help: 'One per line. They run before a work.' })}
			${pathField({ id: 'reset-cleanup', label: 'Cleanup commands', path: 'reset.cleanup', type: 'command', value: (profile.reset?.cleanup ?? []).join('\n'), rows: 2 })}
			${pathCheck({ id: 'reset-per-test', label: 'Reset before each test', path: 'reset.perTest', checked: profile.reset?.perTest ?? false })}
		</section>`
	return recordForm({
		context,
		kind: 'target',
		id: 'target-edit',
		label: `Edit the profile of ${targetId}`,
		action: '/records/target/edit',
		input: { targetId, expectSha256: sha256 },
		base: profile,
		next: `/settings/targets/${targetId}`,
		body,
		save: `Save as ${targetId}@${revision + 1}`,
		cancel: `/settings/targets/${targetId}`,
	})
}

function resourceForm(context: Context, resource: ResourceRecord) {
	const id = `resource-${resource.instanceId}-${resource.kind}-${resource.resourceId}`
	return recordForm({
		context,
		kind: 'resource',
		id,
		label: `Edit ${resource.kind} ${resource.resourceId}`,
		action: '/records/resource/edit',
		input: {
			targetId: resource.targetId,
			instanceId: resource.instanceId,
			kind: resource.kind,
			resourceId: resource.resourceId,
		},
		next: `/settings/targets/${resource.targetId}#instance-${resource.instanceId}`,
		body: html`<h4 class="e84-list-ed__title">
				${resource.kind} ${resource.resourceId}${resource.retired ? ' · retired' : ''}
			</h4>
			<div class="e84-list-ed__fields">
				${pathField({ id: `${id}-kind`, label: 'Kind', path: 'kind', value: resource.kind, required: true, help: 'A new kind or ID renames the resource.' })}
				${pathField({ id: `${id}-id`, label: 'Resource ID', path: 'resourceId', value: resource.resourceId, required: true })}
			</div>
			${pathField({ id: `${id}-facts`, label: 'Facts', path: 'facts', value: resource.facts, rows: 2, help: 'What a replicant needs to know. No secrets.' })}
			${referencesEditor(id, resource.references)}`,
		save: `Save ${resource.resourceId}`,
	})
}

function instanceForm(context: Context, profile: Profile, instance: InstanceRecord, resources: ResourceRecord[]) {
	const id = `instance-${instance.instanceId}`
	const base = {
		entries: instance.entries,
		...(instance.environment ? { environment: instance.environment } : {}),
		...(instance.build ? { build: instance.build } : {}),
		references: instance.references,
		...(instance.slots ? { slots: instance.slots } : {}),
	}
	const entryNames = [
		...new Set([...profile.entryPoints.map((entry) => entry.name), ...Object.keys(instance.entries)]),
	]
	const form = recordForm({
		context,
		kind: 'instance',
		id: `${id}-edit`,
		label: `Edit instance ${instance.instanceId}`,
		action: '/records/instance/edit',
		input: { targetId: profile.targetId, instanceId: instance.instanceId },
		base,
		next: `/settings/targets/${profile.targetId}#instance-${instance.instanceId}`,
		body: html`<div class="e84-list-ed__fields">
				${entryNames.map((name) =>
					pathField({
						id: `${id}-entry-${name}`,
						label: html`Entry ${name}`,
						path: `entries.${name}`,
						value: instance.entries[name],
					})
				)}
				${pathField({ id: `${id}-environment`, label: 'Environment', path: 'environment', value: instance.environment })}
				${pathField({ id: `${id}-build`, label: 'Build', path: 'build', value: instance.build })}
				${pathField({ id: `${id}-slots`, label: 'Slots', path: 'slots', type: 'int', value: instance.slots, help: 'Works at a time. Empty is no limit.' })}
			</div>
			${referencesEditor(id, instance.references)}`,
		save: `Save ${instance.instanceId}`,
	})
	return html`<section class="e84-frame e84-frame--single e84-frame--titled" id="${id}" aria-labelledby="${id}-h">
		<h3 class="e84-frame__title" id="${id}-h">Instance ${instance.instanceId}</h3>
		${form}
		${
			resources.length
				? html`<h4 class="e84-section">Resources <b>${resources.length}</b></h4>
						${resources.map((resource) => resourceForm(context, resource))}`
				: ''
		}
	</section>`
}

export function targetEditPage(store: Store, context: Context, targetId: string): Page {
	const latest = targetRevision(store, targetId)
	const instances = instanceList(store, targetId).filter((instance) => !instance.retired)
	const resources = resourceList(store, targetId).filter((item) => !item.retired)
	const body: Html = html`<p class="e84-statline">
			<a href="/settings/targets/${targetId}">${targetId}@${latest.revision}</a>
			<span class="e84-muted" title="${latest.sha256}">sha256 <code>${short(latest.sha256)}</code></span>
		</p>
		<p class="e84-lede">
			Each part saves on its own. A profile save creates a new revision. Runs in progress keep the revision that
			they started with.
		</p>
		${jumpLinks({
			links: [
				{ href: '#edit-profile', label: 'Profile' },
				{ href: '#edit-entry-points', label: 'Entry points' },
				{ href: '#edit-tools', label: 'Tools' },
				{ href: '#edit-leases', label: 'Lease rules' },
				{ href: '#edit-reset', label: 'Reset' },
				{ href: '#edit-instances', label: 'Instances', count: instances.length },
			],
		})}
		<div class="e84-stack" data-region="target-edit">
			${profileForm(context, targetId, latest.revision, latest.sha256, latest.profile)}
			<section class="e84-sec e84-stack" aria-labelledby="edit-instances">
				<h2 class="e84-section" id="edit-instances">Instances <b>${instances.length}</b></h2>
				${
					instances.length
						? instances.map((instance) =>
								instanceForm(
									context,
									latest.profile,
									instance,
									resources.filter((item) => item.instanceId === instance.instanceId)
								)
							)
						: notice({ kind: 'info', content: 'No active instance. Add one on the target page.' })
				}
			</section>
		</div>`
	const page = settingsPage('/settings/targets', `Edit ${targetId}`, [`target:${targetId}`], body)
	return { ...page, back: `/settings/targets/${targetId}` }
}
