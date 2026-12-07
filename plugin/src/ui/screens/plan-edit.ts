import type { Store } from '../../store.ts'
import { frozenRevision, jsonPatch, planCandidate, planRequest } from '../../plans.ts'
import { planDetail } from '../../views.ts'
import { instanceList, targetList, targetRevision } from '../../targets.ts'
import { resourceList } from '../../leases.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { formButton } from '../components/button.ts'
import { field, textInput } from '../components/field.ts'
import { listEditor, listItem } from '../components/list-editor.ts'
import { notice } from '../components/notice.ts'
import { frame, sectionHeading } from '../components/frame.ts'
import { actorLimit, html, plural, short } from '../html.ts'
import { dataList, pathField, pathSelect, recordForm } from '../record-form.ts'
import { navigator, reviewOf } from '../review.ts'

type Candidate = ReturnType<typeof planCandidate>
type Requirement = Candidate['requirements'][number]
type Gap = Candidate['gaps'][number]
type Test = Candidate['tests'][number]
type Assertion = Test['assertions'][number]
type Step = NonNullable<Test['steps']>[number]

export type EditState = {
	mode: 'json'
	candidate: Candidate
	json: string
	actor: string
	error: string | null
	field?: string | null
	stale: Html | null
	unsaved: string | null
	orig: string
	removed: string[]
	rationale: string
}

export function candidateJson(candidate: unknown) {
	return JSON.stringify(candidate, null, 2)
}

function pathName(candidate: Candidate, path: string) {
	const [, list, index, ...rest] = path.split('/')
	const items: Array<{ id: string }> =
		list === 'requirements' ? candidate.requirements : list === 'tests' ? candidate.tests : candidate.gaps
	return [items[Number(index)]?.id ?? index, ...rest].join('.')
}

function changeLines(before: Candidate, after: unknown) {
	return jsonPatch(before, after)
		.map((operation) => `${pathName(before, operation.path)}: ${JSON.stringify(operation.value ?? null)}`)
		.join('\n')
}

export function removedTests(base: Candidate, candidate: unknown) {
	const tests = (candidate as { tests?: unknown } | null)?.tests
	if (!Array.isArray(tests)) return []
	const kept = new Set(tests.map((test) => (test as { id?: unknown } | null)?.id))
	return base.tests.map((test) => test.id).filter((id) => !kept.has(id))
}

export function ownChanges(form: URLSearchParams) {
	if (form.get('mode') === 'remove') return `${form.get('test') ?? ''}: removed`
	const json = form.get('json') ?? ''
	try {
		return changeLines(JSON.parse(form.get('orig') ?? '') as Candidate, JSON.parse(json))
	} catch {
		return json
	}
}

function unsavedPanel(unsaved: string) {
	return frame({
		title: 'Your changes (not saved)',
		body: html`<p class="e84-setup__desc">
				The editor below shows the latest version. These are the values that you changed. Apply the changes
				again, then save.
			</p>
			<pre class="e84-code__pre">${unsaved || 'You changed no values.'}</pre>`,
	})
}

function removalField(state: EditState) {
	return html`<div class="e84-field" data-removal${state.removed.length ? '' : html` hidden`}>
		<label class="e84-field__label" for="removal">Reason for removal</label>
		<p class="e84-field__help" id="removal-help">
			The edit removes <span data-removal-tests>${state.removed.join(', ')}</span>. Checkmate records who removed
			which tests and why.
		</p>
		<textarea class="e84-input" id="removal" name="rationale" rows="2" aria-describedby="removal-help">
${state.rationale}</textarea>
	</div>`
}

const checkKinds: Array<[string, string]> = [
	['agent_observation', 'agent observation'],
	['deterministic', 'deterministic'],
]

function idField(id: string, value: string, prefix: string, known: boolean) {
	return pathField({
		id,
		label: 'ID',
		path: 'id',
		value,
		next: prefix,
		readonly: known,
		required: true,
		attrs: { pattern: '[A-Za-z0-9][A-Za-z0-9_\\-]{0,95}' },
	})
}

function assertionItem(at: string, assertion: Assertion | null) {
	const id = `${at}-a`
	return listItem({
		noun: 'assertion',
		title: assertion ? assertion.id : 'New assertion',
		base: assertion ?? undefined,
		body: html`<div class="e84-list-ed__fields">
				${idField(`${id}-id`, assertion?.id ?? '', 'A', Boolean(assertion))}
				${pathSelect({ id: `${id}-kind`, label: 'Check kind', path: 'checkKind', value: assertion?.checkKind ?? 'agent_observation', options: checkKinds })}
				${pathField({ id: `${id}-expected`, label: 'Expected value', path: 'expected', value: assertion?.expected, help: 'For a deterministic check.' })}
			</div>
			${pathField({ id: `${id}-check`, label: 'Check', path: 'check', value: assertion?.check, rows: 2, required: true })}`,
	})
}

function assertionList(at: string, assertions: Assertion[], label: string) {
	return listEditor({
		name: 'assertions',
		label,
		add: 'Add assertion',
		items: assertions.map((assertion, i) => assertionItem(`${at}-a${i}`, assertion)),
		template: assertionItem(`${at}-a__i__`, null),
	})
}

function stepSummary(step: Step | null) {
	const place = [step?.target, step?.instance].filter(Boolean).join(' · ')
	const role = step?.accountRole?.label
	return html`<span class="e84-list-ed__sum-text">${step?.body.split('\n')[0] ?? ''}</span>
		${place ? html`<span class="e84-chip">${place}</span>` : ''}
		${role ? html`<span class="e84-chip e84-chip--solid">${role}</span>` : ''}
		<span>${plural(step?.assertions?.length ?? 0, 'assertion')}</span>`
}

function stepItem(at: string, step: Step | null) {
	const role = step?.accountRole
	return listItem({
		noun: 'step',
		title: step ? step.id : 'New step',
		summary: stepSummary(step),
		base: step ?? undefined,
		body: html`<div class="e84-list-ed__fields">
				${idField(`${at}-id`, step?.id ?? '', 'S', Boolean(step))}
				${pathField({ id: `${at}-target`, label: 'Target', path: 'target', value: step?.target, list: 'edit-targets', help: 'Empty uses the target of the run.' })}
				${pathField({ id: `${at}-instance`, label: 'Instance', path: 'instance', value: step?.instance, list: 'edit-instances', help: 'Empty uses the instance of the run.', attrs: { 'data-list-by-target': '' } })}
				${pathField({ id: `${at}-role`, label: 'Account role', path: 'accountRole.label', value: role?.label, list: 'edit-roles', help: 'A test user, for example buyer.', attrs: { 'data-list-gather': '' } })}
				${pathField({ id: `${at}-kind`, label: 'Role resource kind', path: 'accountRole.kind', value: role?.kind, list: 'edit-kinds', help: 'Empty is account.' })}
			</div>
			${pathField({ id: `${at}-body`, label: 'Step', path: 'body', value: step?.body, rows: 2, required: true })}
			${assertionList(at, step?.assertions ?? [], 'Assertions of the step')}`,
	})
}

function testItem(at: string, test: Test | null) {
	return listItem({
		noun: 'test',
		title: test ? `${test.id} ${test.title}` : 'New test',
		base: test ?? undefined,
		body: html`<div class="e84-list-ed__fields">
				${idField(`${at}-id`, test?.id ?? '', 'T', Boolean(test))}
				${pathField({ id: `${at}-title`, label: 'Title', path: 'title', value: test?.title, required: true })}
				${pathField({ id: `${at}-capability`, label: 'Capability', path: 'capability', value: test?.capability, required: true })}
				${pathField({ id: `${at}-operations`, label: 'Operations', path: 'operations', type: 'words', value: test?.operations.join(', '), help: 'Separate with commas.' })}
				${pathField({ id: `${at}-rules`, label: 'Rules', path: 'requirementIds', type: 'words', value: test?.requirementIds.join(', '), help: 'The rule IDs that the test covers.' })}
				${pathField({ id: `${at}-depends`, label: 'Depends on', path: 'dependsOn', type: 'words', value: test?.dependsOn.join(', '), help: 'Test IDs. Use plan:T1 for another plan.' })}
			</div>
			${pathField({ id: `${at}-body`, label: 'Body', path: 'body', value: test?.body, rows: 4, required: true, help: 'Plain text, Given/When/Then, or a Markdown table. The plan shows it as Markdown.' })}
			${listEditor({
				name: 'steps',
				label: 'Steps',
				add: 'Add step',
				help: 'In order. A step can use another target, instance, or test user.',
				items: (test?.steps ?? []).map((step, i) => stepItem(`${at}-s${i}`, step)),
				template: stepItem(`${at}-s__i__`, null),
			})}
			${assertionList(at, test?.assertions ?? [], 'Assertions of the test')}`,
	})
}

function ruleItem(at: string, rule: Requirement | null) {
	return listItem({
		noun: 'rule',
		title: rule ? rule.id : 'New rule',
		base: rule ?? undefined,
		body: html`<div class="e84-list-ed__fields">
				${idField(`${at}-id`, rule?.id ?? '', 'R', Boolean(rule))}
				${pathField({ id: `${at}-source`, label: 'Source', path: 'source', value: rule?.source, required: true })}
			</div>
			${pathField({ id: `${at}-text`, label: 'Rule', path: 'text', value: rule?.text, rows: 2, required: true })}`,
	})
}

function gapItem(at: string, gap: Gap | null) {
	return listItem({
		noun: 'gap',
		title: gap ? gap.id : 'New gap',
		base: gap ?? undefined,
		body: html`<div class="e84-list-ed__fields">
				${idField(`${at}-id`, gap?.id ?? '', 'G', Boolean(gap))}
				${pathSelect({
					id: `${at}-severity`,
					label: 'Severity',
					path: 'severity',
					value: gap?.severity ?? 'blocking',
					options: [
						['blocking', 'blocking'],
						['non_blocking', 'non blocking'],
					],
				})}
				${pathField({ id: `${at}-rules`, label: 'Rules', path: 'requirementIds', type: 'words', value: gap?.requirementIds.join(', ') })}
				${pathField({ id: `${at}-tests`, label: 'Tests', path: 'testIds', type: 'words', value: gap?.testIds.join(', ') })}
			</div>
			${pathField({ id: `${at}-question`, label: 'Question', path: 'question', value: gap?.question, rows: 2, required: true })}
			${pathField({ id: `${at}-consequence`, label: 'Consequence', path: 'consequence', value: gap?.consequence, rows: 2, required: true })}`,
	})
}

function referenceItem(at: string, value: string) {
	return listItem({
		noun: 'reference',
		title: 'Reference',
		body: pathField({
			id: `${at}-text`,
			label: 'Reference',
			path: 'value',
			value,
			help: 'A ticket key, a link, or text with links. Checkmate never opens the link.',
		}),
	})
}

export function referencesEditor(at: string, references: string[]) {
	return listEditor({
		name: 'references',
		label: 'References',
		add: 'Add reference',
		scalar: true,
		items: references.map((reference, i) => referenceItem(`${at}-r${i}`, reference)),
		template: referenceItem(`${at}-r__i__`, ''),
	})
}

function pickers(store: Store, candidate: Candidate, planTarget: string) {
	const targets = targetList(store)
	const instancesOf = (targetId: string) =>
		instanceList(store, targetId)
			.filter((item) => !item.retired)
			.map((item) => item.instanceId)
	const kinds = targets.flatMap((target) => [
		...resourceList(store, target.targetId).map((item) => item.kind),
		...(target.revision === null
			? []
			: Object.keys(targetRevision(store, target.targetId, target.revision).profile.leases ?? {})),
	])
	const roles = candidate.tests.flatMap((test) => (test.steps ?? []).flatMap((step) => step.accountRole?.label ?? []))
	return html`${dataList(
		'edit-targets',
		targets.flatMap((target) => [
			target.targetId,
			...(target.revision === null ? [] : [`${target.targetId}@${target.revision}`]),
		])
	)}
	${dataList('edit-instances', instancesOf(planTarget.split('@')[0]))}
	${targets.map((target) => dataList(`edit-instances-${target.targetId}`, instancesOf(target.targetId)))}
	${dataList('edit-kinds', ['account', ...kinds])} ${dataList('edit-roles', roles)}`
}

function planFields(store: Store, planId: string, target: string) {
	const { request } = planRequest(store, planId)
	const sources = request.context?.sources ?? []
	return html`<div class="e84-list-ed__fields">
			${pathField({ id: 'edit-title', label: 'Title', path: 'request.title', value: request.title })}
			${pathField({ id: 'edit-subject', label: 'Subject', path: 'request.subject', value: request.subject, help: 'What the plan tests, for example a ticket.' })}
			${pathSelect({
				id: 'edit-mode',
				label: 'Mode',
				path: 'request.mode',
				value: request.mode ?? 'exploratory',
				options: [
					['exploratory', 'exploratory'],
					['plan', 'plan'],
				],
			})}
			${pathField({ id: 'edit-build', label: 'Build', path: 'request.build', value: request.build })}
			${pathField({ id: 'edit-target', label: 'Target', path: 'target', value: target, list: 'edit-targets', required: true, help: 'The default target of the runs.' })}
		</div>
		${pathField({ id: 'edit-objective', label: 'Objective', path: 'request.objective', value: request.objective, rows: 2, required: true })}
		${pathField({ id: 'edit-sources', label: 'Sources', path: 'request.context.sources', type: 'lines', value: sources.join('\n'), rows: 2, help: 'Workspace files, one per line.' })}
		${pathField({ id: 'edit-instructions', label: 'Instructions', path: 'request.context.instructions', value: request.context?.instructions, rows: 2 })}
		${referencesEditor('edit', request.references ?? [])}`
}

function section(id: string, title: string, count: number | null, body: Html) {
	return html`<section class="e84-sec" aria-labelledby="${id}">
		${sectionHeading({ title, count: count ?? undefined, id })} ${body}
	</section>`
}

function editForm(store: Store, context: Context, planId: string, revision: number, candidate: Candidate) {
	const detail = planDetail(store, planId, revision)
	const subject = `${planId}@${revision}`
	const target = `${detail.plan.target.targetId}@${detail.plan.target.revision}`
	const body = html`${pickers(store, candidate, target)}
	${section('edit-plan', 'Plan', null, planFields(store, planId, target))}
	${section(
		'edit-requirements',
		'Rules',
		candidate.requirements.length,
		listEditor({
			name: 'requirements',
			label: 'Rules',
			add: 'Add rule',
			items: candidate.requirements.map((rule, i) => ruleItem(`edit-r${i}`, rule)),
			template: ruleItem('edit-r__i__', null),
		})
	)}
	${section(
		'edit-gaps',
		'Gaps',
		candidate.gaps.length,
		listEditor({
			name: 'gaps',
			label: 'Gaps',
			add: 'Add gap',
			help: 'A changed gap reopens its decision.',
			items: candidate.gaps.map((gap, i) => gapItem(`edit-g${i}`, gap)),
			template: gapItem('edit-g__i__', null),
		})
	)}
	${section(
		'edit-tests',
		'Tests',
		candidate.tests.length,
		listEditor({
			name: 'tests',
			label: 'Tests',
			add: 'Add test',
			items: candidate.tests.map((test, i) => testItem(`edit-t${i}`, test)),
			template: testItem('edit-t__i__', null),
		})
	)}`
	return recordForm({
		context,
		kind: 'plan',
		id: 'plan-edit',
		label: `Edit ${subject}`,
		action: '/records/plan/edit',
		input: { reference: subject, expectSha256: detail.sha256 },
		next: `/plans/${subject}`,
		body,
		save: frozenRevision(store, planId, revision) ? `Save as ${planId}@${revision + 1}` : 'Save changes',
		cancel: `/plans/${subject}`,
	})
}

function jsonHidden(context: Context, sha256: string, orig: string) {
	return html`<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="sha" value="${sha256}" />
		<input type="hidden" name="mode" value="json" />
		<input type="hidden" name="orig" value="${orig}" />`
}

function jsonActor(context: Context, state: EditState) {
	if (context.actor) return html`<p class="e84-note">Saving as <strong>${context.actor}</strong>.</p>`
	return field({
		id: 'actor-json',
		label: 'Your name',
		control: textInput({
			id: 'actor-json',
			name: 'actor',
			value: state.actor,
			attrs: { required: true, maxlength: actorLimit, autocomplete: 'name' },
		}),
		help: 'Checkmate records it with the edit.',
	})
}

export function editPage(
	store: Store,
	context: Context,
	planId: string,
	revision: number,
	state: EditState | null = null
): Page {
	const detail = planDetail(store, planId, revision)
	const subject = `${planId}@${revision}`
	const path = `/plans/${subject}/edit`
	const title = `Edit ${subject}`
	if (detail.revision !== detail.latestRevision)
		return {
			title,
			section: 'home',
			subjects: [`plan:${planId}`],
			frame: `${subject}\\Edit`,
			body: html`<p class="e84-lede">${detail.plan.objective}</p>
				${notice({
					kind: 'info',
					content: html`Only the latest revision can change.
						<a href="/plans/${planId}@${detail.latestRevision}/edit"
							>Edit ${planId}@${detail.latestRevision}</a
						>`,
				})}`,
		}
	const frozen = frozenRevision(store, planId, revision)
	const needsApproval = detail.approval.policy !== 'none'
	const next = revision + 1
	const why =
		frozen === 'run'
			? `A run uses ${subject}.`
			: frozen === 'promotion'
				? `${subject} was promoted.`
				: `${subject} is approved.`
	const status = frozen
		? notice({
				kind: 'warn',
				content: html`<strong
						>${why} Saving creates revision ${next}${needsApproval ? ', which needs approval' : ''}.</strong
					>
					${subject} stays as it is.`,
			})
		: notice({
				kind: 'info',
				content: html`<strong>Saving creates revision ${next}.</strong> ${subject} stays in the history.`,
			})
	const candidate = planCandidate(detail.plan)
	const shown = state ?? {
		mode: 'json' as const,
		candidate,
		json: candidateJson(candidate),
		actor: '',
		error: null,
		stale: null,
		unsaved: null,
		orig: JSON.stringify(candidate),
		removed: [],
		rationale: '',
	}
	const messages = html`${shown.stale ? notice({ kind: 'warn', content: shown.stale }) : ''}
	${shown.error ? html`<p class="e84-field__error" role="alert" data-field="${shown.field ?? ''}">${shown.error}</p>` : ''}`
	const body = html`<p class="e84-statline">
			<a href="/plans/${subject}">${subject}</a>
			<span class="e84-muted" title="${detail.sha256}">sha256 <code>${short(detail.sha256)}</code></span>
		</p>
		<p class="e84-lede">${detail.plan.objective}</p>
		${shown.unsaved === null ? '' : unsavedPanel(shown.unsaved)}
		<div data-region="edit" data-stale-message="${planId} changed. Review it before you save.">
			<div data-stale-slot>${status} ${messages}</div>
			${editForm(store, context, planId, revision, candidate)}
			<details class="e84-details e84-edit__json" ${state ? html`open` : ''}>
				<summary>Edit as JSON</summary>
				<form
					method="post"
					action="${path}"
					class="e84-form e84-edit"
					data-edit-form
					data-test-ids="${detail.plan.tests.map((test) => test.id).join(' ')}"
				>
					${jsonHidden(context, detail.sha256, shown.orig)}
					<p class="e84-setup__desc">
						Replace the whole candidate: <code>requirements</code>, <code>tests</code>, and
						<code>gaps</code>.
					</p>
					<label class="e84-sr" for="json">Plan candidate JSON</label>
					<textarea id="json" name="json" rows="24" class="e84-input e84-edit__code" spellcheck="false">
${shown.json}</textarea>
					${removalField(shown)}
					<div class="e84-actions">
						${formButton({ label: frozen ? `Save as ${planId}@${next}` : 'Save changes', emphasis: 'primary' })}
						${formButton({ label: 'Cancel', href: `/plans/${subject}` })}
					</div>
					${jsonActor(context, shown)}
				</form>
			</details>
		</div>`
	return {
		title,
		frame: `${subject}\\Edit`,
		section: 'home',
		subjects: [`plan:${planId}`],
		body,
		crumbs: [
			['Plans', '/'],
			[planId, `/plans/${planId}`],
			[subject, `/plans/${subject}`],
			['Edit', null],
		],
		back: `/plans/${subject}`,
		address: `/plans/${subject}/edit`,
		nav: navigator(reviewOf(store, planId), 'plan'),
	}
}

export function requestEditPage(store: Store, context: Context, planId: string): Page {
	const { request, target } = planRequest(store, planId)
	const title = `Edit ${planId}`
	const reference = `${target.profile.targetId}@${target.revision}`
	const back = `/plans/${planId}/request`
	const body = html`<p class="e84-statline">
			<a href="${back}">${planId}</a>
			<span class="e84-muted">No revision yet. A save changes the request.</span>
		</p>
		<p class="e84-lede">${request.objective}</p>
		${dataList(
			'edit-targets',
			targetList(store).flatMap((item) => [
				item.targetId,
				...(item.revision === null ? [] : [`${item.targetId}@${item.revision}`]),
			])
		)}
		${recordForm({
			context,
			kind: 'plan',
			id: 'plan-edit',
			label: title,
			action: '/records/plan/edit',
			input: { reference: planId },
			next: back,
			body: section('edit-plan', 'Request', null, planFields(store, planId, reference)),
			save: 'Save request',
			cancel: back,
		})}`
	return {
		title,
		frame: `${planId}\\Edit request`,
		section: 'home',
		subjects: [`plan:${planId}`],
		body,
		crumbs: [
			['Plans', '/'],
			[planId, back],
			['Edit', null],
		],
		back,
		address: `${back}/edit`,
		nav: navigator(reviewOf(store, planId), 'plan'),
	}
}
