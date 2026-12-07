import type { Plan } from '../../types.ts'
import type { Html } from '../html.ts'
import { html, words } from '../html.ts'
import { chatMarkdown } from '../markdown.ts'

type Test = Plan['tests'][number]
export type Step = NonNullable<Test['steps']>[number]
export type Assertion = Test['assertions'][number]
export type StepPlace = { targetId: string; targetRevision: number; instanceId: string; build: string }
export type TestSteps = {
	testId: string
	body: string
	steps?: Step[]
	assertions: Assertion[]
	places?: Record<string, StepPlace>
	assertion?: (assertion: Assertion, stepId: string | null) => Html | ''
}

function planAssertion(testId: string) {
	return (assertion: Assertion, stepId: string | null) =>
		html`<li class="e84-plan-check" id="${testId}.${assertion.id}">
			<span class="e84-plan-check__id">${stepId ? `${stepId}.` : ''}${assertion.id}</span>
			<span class="e84-plan-check__text">${assertion.check}</span>
			<span class="e84-chip">${words(assertion.checkKind)}</span>
		</li>`
}

function stepChips(step: Step, place: StepPlace | undefined) {
	const chips = [
		place
			? html`<span class="e84-chip" title="target">${place.targetId}@${place.targetRevision}</span>`
			: step.target
				? html`<span class="e84-chip" title="target">${step.target}</span>`
				: '',
		place
			? html`<span class="e84-chip" title="instance">${place.instanceId} · ${place.build}</span>`
			: step.instance
				? html`<span class="e84-chip" title="instance">${step.instance}</span>`
				: '',
		step.accountRole
			? html`<span class="e84-chip e84-chip--solid" title="account role"
					>${step.accountRole.label}${step.accountRole.kind ? ` · ${step.accountRole.kind}` : ''}</span
				>`
			: '',
	].filter(Boolean)
	return chips.length ? html`<span class="e84-chips">${chips}</span>` : ''
}

function checklist(label: string, assertions: Assertion[], stepId: string | null, row: TestSteps['assertion']) {
	if (!assertions.length) return ''
	return html`<ul class="e84-steps__checks" aria-label="${label}">
		${assertions.map((assertion) => row!(assertion, stepId))}
	</ul>`
}

export function testSteps({ testId, body, steps = [], assertions, places = {}, assertion }: TestSteps) {
	const row = assertion ?? planAssertion(testId)
	return html`<div class="e84-steps" data-test-steps="${testId}">
		<div class="e84-steps__body e84-md">${chatMarkdown(body)}</div>
		${
			steps.length
				? html`<ol class="e84-steps__list" aria-label="Steps of ${testId}">
						${steps.map(
							(step) =>
								html`<li class="e84-steps__item" id="${testId}.${step.id}" data-step="${step.id}">
									<div class="e84-steps__head">
										<span class="e84-steps__id">${step.id}</span>${stepChips(step, places[step.id])}
									</div>
									<div class="e84-md">${chatMarkdown(step.body)}</div>
									${checklist(`Assertions of ${testId} ${step.id}`, step.assertions ?? [], step.id, row)}
								</li>`
						)}
					</ol>`
				: ''
		}
		${checklist(`Assertions of ${testId}`, assertions, null, row)}
	</div>`
}
