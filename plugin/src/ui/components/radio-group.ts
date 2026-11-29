import type { Attrs } from '../html.ts'
import { attributes, html } from '../html.ts'
import { key } from './key.ts'

export type RadioChoice = { value: string; title: string; checked: boolean; truncate?: boolean }

export type RadioGroup = { label: string; name: string; choices: RadioChoice[]; attrs?: Attrs }

export function radioGroup({ label, name, choices, attrs }: RadioGroup) {
	return html`<fieldset class="e84-radios" role="radiogroup" aria-label="${label}" ${attributes(attrs)}>
		<legend>${label}</legend>
		${choices.map(
			(choice, index) =>
				html`<label class="e84-radio" title="${choice.title}"
					><input
						type="radio"
						name="${name}"
						value="${choice.value}"
						data-stop
						data-key-n="${index + 1}"
						${choice.checked ? html`checked` : ''}
					/><span class="e84-radio__dot" aria-hidden="true"></span>${key({ name: index + 1 })}${
						choice.truncate
							? html`<span class="e84-radio__label e84-ell">${choice.value}</span>`
							: html`<span class="e84-radio__label">${choice.value}</span>`
					}</label
				>`
		)}
	</fieldset>`
}
