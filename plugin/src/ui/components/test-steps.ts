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
		html`<li class="asr" id="${testId}.${assertion.id}">
			<span class="aid">${stepId ? `${stepId}.` : ''}${assertion.id}</span>
			<span class="check">${assertion.check}</span>
			<span class="sc-chip">${words(assertion.checkKind)}</span>
		</li>`
}

function stepChips(step: Step, place: StepPlace | undefined) {
	const chips = [
		place
			? html`<span class="sc-chip" title="target">${place.targetId}@${place.targetRevision}</span>`
			: step.target
				? html`<span class="sc-chip" title="target">${step.target}</span>`
				: '',
		place
			? html`<span class="sc-chip" title="instance">${place.instanceId} · ${place.build}</span>`
			: step.instance
				? html`<span class="sc-chip" title="instance">${step.instance}</span>`
				: '',
		step.accountRole
			? html`<span class="sc-chip is-solid" title="account role"
					>${step.accountRole.label}${step.accountRole.kind ? ` · ${step.accountRole.kind}` : ''}</span
				>`
			: '',
	].filter(Boolean)
	return chips.length ? html`<span class="sc-chips">${chips}</span>` : ''
}

function checklist(label: string, assertions: Assertion[], stepId: string | null, row: TestSteps['assertion']) {
	if (!assertions.length) return ''
	return html`<ul class="checklist" aria-label="${label}">
		${assertions.map((assertion) => row!(assertion, stepId))}
	</ul>`
}

export function testSteps({ testId, body, steps = [], assertions, places = {}, assertion }: TestSteps) {
	const row = assertion ?? planAssertion(testId)
	return html`<div class="sc-test-steps" data-test-steps="${testId}">
		<div class="sc-test-body sc-markdown">${chatMarkdown(body)}</div>
		${
			steps.length
				? html`<ol class="sc-steps" aria-label="Steps of ${testId}">
						${steps.map(
							(step) =>
								html`<li class="sc-step" id="${testId}.${step.id}" data-step="${step.id}">
									<div class="sc-step-h">
										<span class="sc-mono">${step.id}</span>${stepChips(step, places[step.id])}
									</div>
									<div class="sc-markdown">${chatMarkdown(step.body)}</div>
									${checklist(`Assertions of ${testId} ${step.id}`, step.assertions ?? [], step.id, row)}
								</li>`
						)}
					</ol>`
				: ''
		}
		${checklist(`Assertions of ${testId}`, assertions, null, row)}
	</div>`
}
