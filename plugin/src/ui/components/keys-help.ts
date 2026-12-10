import { html } from '../html.ts'
import { button } from './button.ts'

export function keysHelp() {
	return html`<dialog class="e84-dialog e84-dialog--keys" data-keys aria-labelledby="keys-title">
		<h2 class="e84-frame__title" id="keys-title">Keys</h2>
		<div class="e84-dialog__scroll" data-keys-table></div>
		<div class="e84-dialog__actions">
			${button({ label: 'Close', keyName: 'Esc', attrs: { type: 'button', 'data-keys-close': true } })}
		</div>
	</dialog>`
}
