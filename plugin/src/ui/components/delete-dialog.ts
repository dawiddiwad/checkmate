import { html } from '../html.ts'
import { button } from './button.ts'

export function deleteDialog() {
	return html`<dialog class="sc-confirm is-delete" data-delete-dialog aria-labelledby="delete-title">
		<h2 id="delete-title" data-delete-title></h2>
		<form method="dialog" class="sc-form" data-delete-form>
			<p data-delete-text></p>
			<div class="sc-delete-list" data-delete-list></div>
			<div data-delete-error></div>
			<div class="sc-field" data-delete-field>
				<label class="sc-label" for="delete-confirm" data-delete-label></label>
				<input class="sc-input" id="delete-confirm" autocomplete="off" spellcheck="false" data-delete-input />
			</div>
			<div class="sc-confirm-foot">
				${button({ label: 'Cancel', keyName: 'Esc', attrs: { value: 'no', 'data-delete-no': true } })}
				${button({ label: 'Delete', keyName: 'Enter', emphasis: 'primary', attrs: { value: 'yes', disabled: true, 'data-delete-yes': true } })}
			</div>
		</form>
	</dialog>`
}

export function undoNotice() {
	return html`<div class="sc-undo" role="status" data-undo hidden>
		<span data-undo-text></span>
		${button({ label: 'Undo', keyName: 'U', quiet: true, attrs: { type: 'button', 'data-undo-button': true } })}
	</div>`
}
