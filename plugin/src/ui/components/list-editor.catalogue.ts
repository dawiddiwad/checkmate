import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { field, textArea, textInput } from './field.ts'
import { listEditor, listItem } from './list-editor.ts'

function stepBody(id: string, body: string, target: string) {
	return html`<div class="e84-list-ed__fields">
			${field({ id: `cat-${id}-id`, label: 'ID', control: textInput({ id: `cat-${id}-id`, value: id }) })}
			${field({ id: `cat-${id}-target`, label: 'Target', control: textInput({ id: `cat-${id}-target`, value: target }) })}
		</div>
		${field({ id: `cat-${id}-body`, label: 'Body', control: textArea({ id: `cat-${id}-body`, name: '', rows: 2, value: body }) })}`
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
					summary: html`<span class="e84-list-ed__sum-text">Sign in as the buyer.</span>
						<span class="e84-chip">shop · staging</span> <span class="e84-chip e84-chip--solid">buyer</span>
						<span>1 assertion</span>`,
					body: stepBody('F1', 'Sign in as the buyer.', 'shop'),
				}),
				listItem({
					noun: 'step',
					title: 'S2',
					summary: html`<span class="e84-list-ed__sum-text">Open the back office.</span>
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
