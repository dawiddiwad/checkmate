import { html } from '../html.ts'
import { button } from './button.ts'

export function confirmDialog() {
	return html`<dialog class="e84-dialog" data-confirm aria-labelledby="confirm-title">
		<h2 class="e84-frame__title" id="confirm-title" data-confirm-title></h2>
		<form method="dialog" class="e84-form" data-confirm-form>
			<p class="e84-dialog__text" data-confirm-text></p>
			<div class="e84-field" data-confirm-field hidden>
				<label class="e84-field__label" for="confirm-input" data-confirm-label></label>
				<input class="e84-input" id="confirm-input" autocomplete="off" />
			</div>
			<div class="e84-dialog__actions">
				${button({ label: 'Cancel', keyName: 'Esc', attrs: { value: 'no', 'data-confirm-no': true } })}
				${button({ label: 'Confirm', keyName: 'Enter', emphasis: 'primary', attrs: { value: 'yes', 'data-confirm-yes': true } })}
			</div>
		</form>
	</dialog>`
}
