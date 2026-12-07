import { html } from '../html.ts'
import { button } from './button.ts'

export function deleteDialog() {
	return html`<dialog class="e84-dialog e84-dialog--danger" data-delete-dialog aria-labelledby="delete-title">
		<h2 class="e84-frame__title" id="delete-title" data-delete-title></h2>
		<form method="dialog" class="e84-form" data-delete-form>
			<p class="e84-dialog__text" data-delete-text></p>
			<div class="e84-delete" data-delete-list></div>
			<div data-delete-error></div>
			<div class="e84-field" data-delete-field>
				<label class="e84-field__label" for="delete-confirm" data-delete-label></label>
				<input class="e84-input" id="delete-confirm" autocomplete="off" spellcheck="false" data-delete-input />
			</div>
			<div class="e84-dialog__actions">
				${button({ label: 'Cancel', keyName: 'Esc', attrs: { value: 'no', 'data-delete-no': true } })}
				${button({ label: 'Delete', keyName: 'Enter', emphasis: 'primary', attrs: { value: 'yes', disabled: true, 'data-delete-yes': true } })}
			</div>
		</form>
	</dialog>`
}

export function undoNotice() {
	return html`<div class="e84-undo" role="status" data-undo hidden>
		<span class="e84-undo__text" data-undo-text></span>
		${button({ label: 'Undo', keyName: 'U', quiet: true, attrs: { type: 'button', 'data-undo-button': true } })}
	</div>`
}
