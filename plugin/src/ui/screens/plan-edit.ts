import type { Store } from '../../store.ts'
import { frozenRevision, jsonPatch, planCandidate } from '../../plans.ts'
import { planDetail } from '../../views.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import { formButton } from '../components/button.ts'
import { dataTable } from '../components/data-table.ts'
import { textArea, textInput } from '../components/field.ts'
import { frame, sectionHeading } from '../components/frame.ts'
import { notice } from '../components/notice.ts'
import { setupRow } from '../forms.ts'
import { actorLimit, html, short } from '../html.ts'
import { navigator, reviewOf } from '../review.ts'

type Candidate = ReturnType<typeof planCandidate>
type Requirement = Candidate['requirements'][number]
type Test = Candidate['tests'][number]
type CheckKind = Test['assertions'][number]['checkKind']

export type EditState = {
	mode: 'form' | 'json'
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

function words(values: string) {
	return values
		.split(/[\s,]+/)
		.map((value) => value.trim())
		.filter(Boolean)
}

function lines(values: string) {
	return values
		.split('\n')
		.map((value) => value.trim())
		.filter(Boolean)
}

function checkKind(value: string | null, fallback: CheckKind): CheckKind {
	return value === 'deterministic' || value === 'agent_observation' ? value : fallback
}

export function candidateFromForm(base: Candidate, form: URLSearchParams): Candidate {
	const text = (name: string, fallback: string) => (form.get(name) ?? fallback).trim()
	const covered = new Set(form.getAll('cover'))
	return {
		requirements: base.requirements.map((requirement, i) => ({
			...requirement,
			text: text(`r${i}.text`, requirement.text),
			source: text(`r${i}.source`, requirement.source),
		})),
		tests: base.tests.map((test, i) => ({
			...test,
			title: text(`t${i}.title`, test.title),
			capability: text(`t${i}.capability`, test.capability),
			operations: words(form.get(`t${i}.operations`) ?? test.operations.join(', ')),
			dependsOn: words(form.get(`t${i}.dependsOn`) ?? test.dependsOn.join(', ')),
			preconditions: lines(form.get(`t${i}.preconditions`) ?? test.preconditions.join('\n')),
			action: text(`t${i}.action`, test.action),
			requirementIds: base.requirements
				.filter((requirement) => covered.has(`${test.id} ${requirement.id}`))
				.map((requirement) => requirement.id),
			assertions: test.assertions.map((assertion, j) => ({
				...assertion,
				check: text(`t${i}.a${j}.check`, assertion.check),
				checkKind: checkKind(form.get(`t${i}.a${j}.kind`), assertion.checkKind),
			})),
		})),
		gaps: base.gaps,
	}
}

export function emptyField(base: Candidate, form: URLSearchParams) {
	const fields = [
		...base.requirements.flatMap((requirement, i) => [
			[`r${i}.text`, `${requirement.id} Text`],
			[`r${i}.source`, `${requirement.id} Source`],
		]),
		...base.tests.flatMap((test, i) => [
			[`t${i}.title`, `${test.id} Title`],
			[`t${i}.capability`, `${test.id} Capability`],
			[`t${i}.action`, `${test.id} Action`],
			...test.assertions.map((assertion, j) => [`t${i}.a${j}.check`, `${assertion.id}`]),
		]),
	]
	const found = fields.find(([name]) => form.has(name) && !form.get(name)!.trim())
	return found ? { name: found[0], label: found[1] } : null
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

export function ownChanges(form: URLSearchParams, fresh: Candidate) {
	if (form.get('mode') === 'remove') return `${form.get('test') ?? ''}: removed`
	const json = form.get('json') ?? ''
	try {
		const orig = JSON.parse(form.get('orig') ?? '') as Candidate
		if (form.get('mode') === 'json') return changeLines(orig, JSON.parse(json))
		return changeLines(orig, candidateFromForm(orig, form))
	} catch {
		return form.get('mode') === 'json' ? json : changeLines(fresh, candidateFromForm(fresh, form))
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
	return html`<div
		class="e84-setup__row e84-setup__row--stack"
		data-removal${state.removed.length ? '' : html` hidden`}
	>
		<label class="e84-setup__label" for="removal">Reason for removal</label>
		<p class="e84-setup__help" id="removal-help">
			The edit removes <span data-removal-tests>${state.removed.join(', ')}</span>. Checkmate records who removed
			which tests and why.
		</p>
		<div class="e84-setup__value">
			<textarea class="e84-input" id="removal" name="rationale" rows="2" aria-describedby="removal-help">
${state.rationale}</textarea>
		</div>
	</div>`
}

function inputField(label: string, name: string, value: string, help = '') {
	return setupRow({ id: name, label, control: textInput({ id: name, name, value }), help: help || undefined })
}

function areaField(label: string, name: string, value: string, rows: number, help = '') {
	return setupRow({
		id: name,
		label,
		control: textArea({ id: name, name, rows, value }),
		help: help || undefined,
		stack: true,
	})
}

function requirementFields(requirement: Requirement, i: number) {
	return frame({
		element: 'fieldset',
		title: requirement.id,
		attrs: { class: 'e84-edit__card', id: `edit-${requirement.id}` },
		body: html`<div class="e84-setup">
			${areaField('Text', `r${i}.text`, requirement.text, 2)}
			${inputField('Source', `r${i}.source`, requirement.source, 'Where the requirement comes from.')}
		</div>`,
	})
}

function assertionRow(test: Test, i: number) {
	return (assertion: Test['assertions'][number], j: number) =>
		html`<div class="e84-setup__row">
			<label class="e84-setup__label" for="t${i}.a${j}.check">${assertion.id}</label>
			<div class="e84-setup__value">
				<textarea class="e84-input" id="t${i}.a${j}.check" name="t${i}.a${j}.check" rows="1">
${assertion.check}</textarea>
			</div>
			<div class="e84-setup__value">
				<label class="e84-sr" for="t${i}.a${j}.kind">Check kind of ${assertion.id}</label>
				<select class="e84-input" id="t${i}.a${j}.kind" name="t${i}.a${j}.kind">
					${['deterministic', 'agent_observation'].map(
						(kind) =>
							html`<option value="${kind}" ${kind === assertion.checkKind ? html`selected` : ''}>
								${kind.replace('_', ' ')}
							</option>`
					)}
				</select>
			</div>
		</div>`
}

function testFields(test: Test, i: number) {
	return frame({
		element: 'fieldset',
		title: html`<span>${test.id}</span> ${test.title}`,
		attrs: { class: 'e84-edit__card', id: `edit-${test.id}` },
		body: html`<div class="e84-setup">
			${inputField('Title', `t${i}.title`, test.title)}
			${inputField('Capability', `t${i}.capability`, test.capability)}
			${inputField('Operations', `t${i}.operations`, test.operations.join(', '), 'Separate with commas.')}
			${inputField(
				'Depends on',
				`t${i}.dependsOn`,
				test.dependsOn.join(', '),
				'Test IDs, separated with commas. Use plan:T1 for a test in another plan.'
			)}
			${areaField('Preconditions', `t${i}.preconditions`, test.preconditions.join('\n'), 2, 'One per line.')}
			${areaField('Action', `t${i}.action`, test.action, 2)}
			<p class="e84-setup__desc e84-edit__assertions">Assertions</p>
			${
				test.assertions.length
					? test.assertions.map(assertionRow(test, i))
					: html`<p class="e84-setup__desc">No assertions. Add them in the JSON editor.</p>`
			}
		</div>`,
	})
}

function coverageMatrix(candidate: Candidate) {
	return dataTable({
		columns: ['Requirement', ...candidate.tests.map((test) => test.id)],
		scroll: true,
		attrs: { class: 'e84-edit__matrix' },
		rows: candidate.requirements.map(
			(requirement) =>
				html`<tr>
					<th scope="row">
						<span>${requirement.id}</span>
						<span class="e84-note e84-edit__rule">${requirement.text}</span>
					</th>
					${candidate.tests.map(
						(test) =>
							html`<td>
								<label class="e84-check"
									><input
										type="checkbox"
										name="cover"
										value="${test.id} ${requirement.id}"
										aria-label="${test.id} covers ${requirement.id}"
										${test.requirementIds.includes(requirement.id) ? html`checked` : ''} /><span
										class="e84-check__box"
										aria-hidden="true"
									></span
								></label>
							</td>`
					)}
				</tr>`
		),
	})
}

function hidden(context: Context, sha256: string, mode: string, orig: string) {
	return html`<input type="hidden" name="csrf" value="${context.csrf}" />
		<input type="hidden" name="sha" value="${sha256}" />
		<input type="hidden" name="mode" value="${mode}" />
		<input type="hidden" name="orig" value="${orig}" />`
}

function actorLine(context: Context, state: EditState, path: string, mode: string) {
	if (context.actor)
		return html`<p class="e84-note">
			Saving as <strong>${context.actor}</strong>.
			<a href="/actor?back=${encodeURIComponent(path)}">Change name</a>
		</p>`
	return html`<div class="e84-setup">
		${setupRow({ id: `actor-${mode}`, label: 'Your name', control: textInput({ id: `actor-${mode}`, name: 'actor', value: state.actor, attrs: { required: true, maxlength: actorLimit, autocomplete: 'name' } }), help: 'Checkmate records it with the edit.' })}
	</div>`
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
	const save = frozen ? `Save as ${planId}@${next}` : 'Save changes'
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
				content: html`<strong>Edits change this revision in place.</strong> ${subject} is not approved and no
					run uses it.`,
			})
	const shown = state ?? {
		mode: 'form' as const,
		candidate: planCandidate(detail.plan),
		json: candidateJson(planCandidate(detail.plan)),
		actor: '',
		error: null,
		stale: null,
		unsaved: null,
		orig: JSON.stringify(planCandidate(detail.plan)),
		removed: [],
		rationale: '',
	}
	const messages = html`${shown.stale ? notice({ kind: 'warn', content: shown.stale }) : ''}
	${shown.error ? html`<p class="e84-field__error" role="alert" data-field="${shown.field ?? ''}">${shown.error}</p>` : ''}`
	const buttons = (mode: string) =>
		html`<div class="e84-edit__save">
			<div class="e84-actions">
				${formButton({ label: save, emphasis: 'primary' })}
				${formButton({ label: 'Cancel', href: `/plans/${subject}` })}
			</div>
			${actorLine(context, shown, path, mode)}
		</div>`
	const body = html`<p class="e84-statline">
			<a href="/plans/${subject}">${subject}</a>
			<span class="e84-muted" title="${detail.sha256}">sha256 <code>${short(detail.sha256)}</code></span>
		</p>
		<p class="e84-lede">${detail.plan.objective}</p>
		${shown.unsaved === null ? '' : unsavedPanel(shown.unsaved)}
		<div data-region="edit" data-stale-message="${planId} changed. Review it before you save.">
			<div data-stale-slot>${status} ${messages}</div>
			<form method="post" action="${path}" class="e84-form e84-edit" data-edit-form>
				${hidden(context, detail.sha256, 'form', shown.orig)}
				<section class="e84-sec" aria-labelledby="edit-requirements">
					${sectionHeading({ title: 'Requirements', count: shown.candidate.requirements.length, id: 'edit-requirements' })}
					${shown.candidate.requirements.map(requirementFields)}
				</section>
				<section class="e84-sec" aria-labelledby="edit-tests">
					${sectionHeading({ title: 'Tests', count: shown.candidate.tests.length, id: 'edit-tests' })}
					${shown.candidate.tests.map(testFields)}
				</section>
				<section class="e84-sec" aria-labelledby="edit-coverage">
					${sectionHeading({ title: 'Coverage', id: 'edit-coverage' })}
					<p class="e84-setup__desc">
						Mark the requirements that each test covers. Each test covers one or more.
					</p>
					${coverageMatrix(shown.candidate)}
				</section>
				${buttons('form')}
			</form>
			<details class="e84-details e84-edit__json" ${shown.mode === 'json' ? html`open` : ''}>
				<summary>Edit as JSON</summary>
				<form
					method="post"
					action="${path}"
					class="e84-form e84-edit"
					data-edit-form
					data-test-ids="${detail.plan.tests.map((test) => test.id).join(' ')}"
				>
					${hidden(context, detail.sha256, 'json', shown.orig)}
					<p class="e84-setup__desc">
						Add or remove requirements, tests, assertions, and gaps. The JSON has the fields of a plan
						candidate:
						<code>requirements</code>, <code>tests</code>, and <code>gaps</code>.
					</p>
					<label class="e84-sr" for="json">Plan candidate JSON</label>
					<textarea id="json" name="json" rows="24" class="e84-input e84-edit__code" spellcheck="false">
${shown.json}</textarea>
					${removalField(shown)} ${buttons('json')}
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
