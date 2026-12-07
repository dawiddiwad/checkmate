import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { listEditor, listItem } from './list-editor.ts'

function stepBody(id: string, body: string, target: string) {
	return html`<div class="sc-list-ed-fields">
			<div class="sc-field">
				<label class="sc-label" for="cat-${id}-id">ID</label>
				<input class="sc-input" id="cat-${id}-id" value="${id}" />
			</div>
			<div class="sc-field">
				<label class="sc-label" for="cat-${id}-target">Target</label>
				<input class="sc-input" id="cat-${id}-target" value="${target}" />
			</div>
		</div>
		<div class="sc-field">
			<label class="sc-label" for="cat-${id}-body">Body</label>
			<textarea class="sc-textarea" id="cat-${id}-body" rows="2">${body}</textarea>
		</div>`
}

export const examples: Array<[string, Html | string]> = [
	[
		'step list',
		listEditor({
			name: 'steps',
			label: 'Steps',
			add: 'Add step',
			items: [
				listItem({ noun: 'step', title: 'S1', body: stepBody('S1', 'Sign in as the buyer.', 'shop') }),
				listItem({ noun: 'step', title: 'S2', body: stepBody('S2', 'Open the back office.', 'backoffice') }),
			],
			template: listItem({ noun: 'step', title: 'New step', body: stepBody('S3', '', '') }),
		}),
	],
	[
		'folded steps',
		listEditor({
			name: 'steps',
			label: 'Steps',
			add: 'Add step',
			items: [
				listItem({
					noun: 'step',
					title: 'S1',
					summary: html`<span class="sc-list-ed-sum-text">Sign in as the buyer.</span>
						<span class="sc-chip">shop · staging</span> <span class="sc-chip is-solid">buyer</span>
						<span>1 assertion</span>`,
					body: stepBody('F1', 'Sign in as the buyer.', 'shop'),
				}),
				listItem({
					noun: 'step',
					title: 'S2',
					summary: html`<span class="sc-list-ed-sum-text">Open the back office.</span>
						<span>0 assertions</span>`,
					body: stepBody('F2', 'Open the back office.', 'backoffice'),
				}),
			],
			template: listItem({ noun: 'step', title: 'New step', summary: '', body: stepBody('F3', '', '') }),
		}),
	],
	[
		'empty list',
		listEditor({ name: 'references', label: 'References', add: 'Add reference', items: [], template: html`` }),
	],
]
