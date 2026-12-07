import { levelNames } from '../../levels.ts'
import { declaredEntryPoints, recipes } from '../../recipes.ts'
import type { Attrs, Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { testerModels, testerToolHelp } from '../actions.ts'
import { button } from '../components/button.ts'
import { frame } from '../components/frame.ts'
import { textArea, textInput } from '../components/field.ts'
import { key } from '../components/key.ts'
import { choiceRow, setupRow, setupSide } from '../forms.ts'
import { html } from '../html.ts'

export type NewInstance = { id: string; address: string | null; local: boolean }
export type NewTarget = { targetId: string; address: string | null; local: boolean; instances: NewInstance[] }
export type NewChangeDefaults = { build: string; target: string; targets: NewTarget[] }

const modeNotes = {
	exploratory: 'QA explores the target now and sets the rules from what it finds.',
	plan: 'QA waits for the build, then writes the rules and the tests from the context. Checkmate opens the plan and starts no test.',
}

const levelNotes: Record<string, string> = {
	smoke: '1 replicant, no verifier',
	normal: '2 replicants and a verifier',
	deep: '3 replicants and a verifier',
}

function entryField(
	id: string,
	name: string,
	label: string,
	help: string,
	extra: Attrs = {},
	value = '',
	stack = false
) {
	return setupRow({
		id,
		label,
		control: textInput({
			id,
			name,
			value,
			attrs: { maxlength: 400, autocomplete: 'off', 'aria-describedby': `${id}-help`, ...extra },
		}),
		help,
		helpId: `${id}-help`,
		stack,
	})
}

function choice(
	name: string,
	label: string,
	options: Array<[string, string, string]>,
	checked: string,
	after: Html | '' = ''
) {
	return choiceRow(
		html`<fieldset class="e84-radios" role="radiogroup" data-choice="${name}">
				<legend>${label}</legend>
				<div class="e84-radios__list">
					${options.map(
						([value, text, note], index) =>
							html`<label class="e84-radio" title="${note}"
								><input
									type="radio"
									name="${name}"
									value="${value}"
									${value === checked ? html`checked` : ''}
								/><span class="e84-radio__dot" aria-hidden="true"></span
								>${key({ name: index + 1 })}<span class="e84-radio__label">${text}</span></label
							>`
					)}
				</div>
			</fieldset>
			${after}`
	)
}

function instanceChoice(target: NewTarget, shown: boolean) {
	return choiceRow(
		html`<fieldset
			class="e84-radios"
			role="radiogroup"
			data-choice="instance"
			data-instances="${target.targetId}"
			${shown ? '' : html`hidden disabled`}
		>
			<legend>Instance</legend>
			<div class="e84-radios__list">
				${target.instances.map(
					(instance, index) =>
						html`<label class="e84-radio" title="${instance.id}"
							><input
								type="radio"
								name="instance"
								value="${instance.id}"
								${instance.local ? '' : html`data-nonlocal data-address="${instance.address ?? ''}"`}
							/><span class="e84-radio__dot" aria-hidden="true"></span>${key({ name: index + 1 })}<span
								class="e84-radio__label"
								>${instance.id}</span
							></label
						>`
				)}
			</div>
		</fieldset>`
	)
}

function shell(context: Context, action: string, body: Html, submit: string) {
	return html`<form method="post" action="${action}" class="e84-form e84-start" data-act-form data-page-form>
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<div class="e84-start__error" data-act-error aria-live="polite"></div>
		${body}
		<div class="e84-actions e84-start__actions">
			${button({ label: `${submit}`, keyName: 'Enter', emphasis: 'primary' })}
			${button({ label: 'Cancel', href: '/', keyName: 'Esc', attrs: { 'data-page-cancel': true } })}
		</div>
	</form>`
}

function startPage(lede: string, form: Html, help: Html, keys: Array<[string, string]>) {
	return html`<p class="e84-lede">${lede}</p>
		<div class="e84-split e84-start__split">${form} ${setupSide({ help, keys })}</div>`
}

const assumedLabels: Record<string, string> = {
	instance: 'Instance',
	'entry point': 'Entry point',
	'entry points': 'Entry points',
	reachability: 'Reachability',
	capabilities: 'Capabilities',
	operations: 'Operations',
	reset: 'Reset',
	authentication: 'Authentication',
}

export function assumedRows(lines: string[]) {
	return lines.map((line) => {
		const at = line.indexOf('=')
		const name = line.slice(0, at)
		return [assumedLabels[name] ?? name, line.slice(at + 1)]
	})
}

// An application that is not a web application has no address. It has the entries that the recipes of its tools declare.
function otherEntryFields(workspace: string, submitted?: Record<string, string>) {
	const others = [...declaredEntryPoints(recipes(workspace)).values()].filter((entry) => entry.name !== 'web')
	if (!others.length) return ''
	return html`<details
		class="e84-details e84-start__more"
		data-more
		${others.some((entry) => submitted?.[`entry.${entry.name}`]) ? html`open` : ''}
	>
		<summary>Not a web application?</summary>
		<p class="e84-setup__desc">
			Give the entries that the tool of the application needs, and leave the address empty.
		</p>
		<div class="e84-setup">
			${others.map((entry) =>
				entryField(
					`setup-entry-${entry.name}`,
					`entry.${entry.name}`,
					entry.name,
					entry.purpose,
					{ 'data-setup-entry': true },
					submitted?.[`entry.${entry.name}`]
				)
			)}
		</div>
	</details>`
}

const setupKeys: Array<[string, string]> = [
	['↑↓', 'field'],
	['1–2', 'choose'],
	['↵', 'set up the target'],
	['Esc', 'cancel'],
]

const setupHelp = html`<p>Give the address of the application to test. Checkmate makes a target from it.</p>
	<p class="e84-muted">
		Replicants may change data sets what the replicants may do: any action of a test user, or only read.
	</p>`

export function setupForm(
	context: Context,
	workspace: string,
	invalidAddress?: Record<string, string>,
	titled = false
) {
	const body = html`<div class="e84-setup">
			${entryField(
				'setup-url',
				'url',
				'Address of the application',
				'The web address that the replicants open, for example http://localhost:3000.',
				{
					required: true,
					autofocus: true,
					inputmode: 'url',
					'data-setup-url': true,
					'data-missing': 'Give the address of the application,\n\t\t\tfor example http://localhost:3000.',
				},
				invalidAddress?.url
			)}
			${invalidAddress ? html`<p class="e84-field__error" role="alert" data-field="url" data-refusal>Give the address of the application, for example http://localhost:3000.</p>` : ''}
		</div>
		${otherEntryFields(workspace, invalidAddress)}
		${frame({
			title: 'What Checkmate will assume',
			body: html`<p class="e84-setup__desc">
					Checkmate sets up the target from these values. Change the name or the environment here.
				</p>
				<div class="e84-setup">
					${entryField('setup-target', 'target', 'Target name', 'Letters, digits, _ or -.', { 'data-setup-field': true, 'data-touched': invalidAddress?.target ? '1' : null }, invalidAddress?.target)}
					${entryField('setup-environment', 'environment', 'Environment (optional)', 'For example staging. A name that starts with prod is a production instance.', { 'data-setup-field': true }, invalidAddress?.environment)}
				</div>
				<dl class="e84-facts" data-assumed-list></dl>`,
			attrs: {
				'data-assumed': true,
				hidden: !(invalidAddress?.target || invalidAddress?.environment),
			},
		})}
		<div class="e84-setup">
			${choice(
				'operations',
				'Replicants may change data',
				[
					['yes', 'Yes', 'Replicants may do any action that the application offers to a test user.'],
					['no', 'No', 'Replicants only read.'],
				],
				invalidAddress?.operations ?? ''
			)}
			<p class="e84-setup__desc" data-operations-help>Type the address, or the entries, first.</p>
		</div>
		<input type="hidden" name="confirmed" value="" />`
	const form = shell(context, '/setup', body, 'Set up the target')
	if (!titled) return form
	return html`<section class="e84-frame e84-frame--titled e84-start__frame" aria-labelledby="setup-title">
		<h2 class="e84-frame__title" id="setup-title">New target</h2>
		<p class="e84-lede">Give the address of the application to test.</p>
		${form}
	</section>`
}

export function firstRunPage(
	workspace: string,
	context: Context,
	onHome: boolean,
	back = '/',
	invalidAddress?: Record<string, string>
): Page {
	return {
		title: 'New target',
		frame: onHome ? 'Set up the application' : 'New target',
		status: invalidAddress ? 422 : 200,
		section: 'home',
		subjects: ['inbox', 'settings'],
		crumbs: onHome
			? [['Plans', null]]
			: [
					['Plans', '/'],
					['New target', null],
				],
		back: onHome ? null : back,
		body: startPage(
			onHome
				? 'Checkmate has no target yet. Give the address of the application to test.'
				: 'Give the address of the application to test.',
			setupForm(context, workspace, invalidAddress),
			setupHelp,
			setupKeys
		),
	}
}

const changeKeys: Array<[string, string]> = [
	['↑↓', 'field'],
	['1–3', 'level'],
	['↵', 'start the test'],
	['Esc', 'cancel'],
]

const changeHelp = html`<p>Give the ticket of a change. Checkmate makes a plan from it and starts the first test.</p>
	<p class="e84-muted">Level sets how deep the first test goes: smoke is the shortest, deep is the longest.</p>`

function targetRow(defaults: NewChangeDefaults, chosen: NewTarget) {
	if (defaults.targets.length > 1)
		return setupRow({
			id: 'change-target',
			label: 'Target',
			control: html`<select
				id="change-target"
				name="target"
				aria-describedby="change-target-help"
				data-new-target
			>
				${defaults.targets.map(
					(target) =>
						html`<option
							value="${target.targetId}"
							${target.targetId === chosen.targetId ? html`selected` : ''}
							${target.address ? html`data-address="${target.address}"` : ''}
							${target.local ? '' : html`data-nonlocal`}
						>
							${target.targetId}
						</option>`
				)}
			</select>`,
			help: html`The application to test. <a href="/setup" data-new-target-link>New target</a>`,
			helpId: 'change-target-help',
		})
	return html`<div class="e84-setup__row">
		<span class="e84-setup__label">Target</span>
		<p class="e84-setup__value" data-new-target-note>
			<input
				type="hidden"
				name="target"
				value="${chosen.targetId}"
				${chosen.local ? '' : html`data-nonlocal data-address="${chosen.address ?? ''}"`}
			/><strong>${chosen.targetId}</strong>
			<a class="e84-muted" href="/setup" data-new-target-link>New target</a>
		</p>
	</div>`
}

export function newChangePage(context: Context, defaults: NewChangeDefaults, onHome: boolean): Page {
	const chosen = defaults.targets.find((target) => target.targetId === defaults.target) ?? defaults.targets[0]
	const instances = defaults.targets
		.filter((target) => target.instances.length)
		.map((target) => instanceChoice(target, target.targetId === chosen.targetId))
	const body = html`<div class="e84-setup">
			${targetRow(defaults, chosen)} ${instances}
			${entryField(
				'change-file',
				'file',
				'Ticket file',
				'The path of a file inside the workspace, for example docs/ticket.md. Or paste the ticket below.',
				{ 'data-ticket-file': true, autofocus: true },
				'',
				true
			)}
			${setupRow({
				id: 'change-text',
				label: 'Ticket text',
				control: textArea({
					id: 'change-text',
					name: 'text',
					rows: 3,
					attrs: { 'aria-describedby': 'change-text-help', 'data-ticket-text': true },
				}),
				help: html`Paste the ticket when you have no file. Checkmate keeps it in
					<code>.checkmate/sources/</code>.`,
				helpId: 'change-text-help',
				stack: true,
			})}
			${entryField('change-plan', 'plan', 'Name of the plan', 'Letters, digits, _ or -. Checkmate gives a name from the ticket.', { 'data-plan-name': true })}
			${entryField('change-build', 'build', 'Build', 'The name of the build under test. Checkmate gives the short git commit, or the date and time.', { required: true, 'data-missing': 'Write the build name.' }, defaults.build)}
			${choice(
				'mode',
				'Mode',
				[
					['exploratory', 'Explore now', modeNotes.exploratory],
					['plan', 'Plan after the build', modeNotes.plan],
				],
				'exploratory',
				html`<p
					class="e84-setup__help"
					data-mode-help
					data-exploratory="${modeNotes.exploratory}"
					data-plan="${modeNotes.plan}"
				>
					${modeNotes.exploratory}
				</p>`
			)}
			${choice(
				'level',
				'Level',
				levelNames.map((level) => [level, level, levelNotes[level]] as [string, string, string]),
				'normal'
			)}
			<input type="hidden" name="harness" value="${context.harness}" />
			${entryField('change-rules', 'rules', 'Replicants may use without asking', testerToolHelp(context.harness), {}, context.testerRules)}
		</div>
		<div class="e84-start__folds">
			${testerModels(context)}
			<details class="e84-details e84-start__more" data-more>
				<summary>More</summary>
				<div class="e84-setup">
					${entryField('change-since', 'since', 'Since (git ref)', 'Without it, Checkmate uses the default branch of origin.')}
					${entryField('change-until', 'until', 'Until (git ref)', 'Needs Since.')}
					${entryField('change-repo', 'repo', 'Repository folder', 'A folder inside the workspace. Without it, the workspace.')}
				</div>
			</details>
		</div>
		<input type="hidden" name="confirmed" value="" />`
	return {
		title: 'New change',
		frame: 'New change',
		section: 'home',
		subjects: ['inbox', 'settings'],
		crumbs: onHome
			? [['Plans', null]]
			: [
					['Plans', '/'],
					['New change', null],
				],
		back: onHome ? null : '/',
		body: startPage(
			'Give the ticket of a change. Checkmate makes a plan from it and starts the first test.',
			shell(context, '/new', body, 'Start the test'),
			changeHelp,
			changeKeys
		),
	}
}
