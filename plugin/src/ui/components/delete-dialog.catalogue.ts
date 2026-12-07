import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { button } from './button.ts'
import { deleteDialog } from './delete-dialog.ts'

export const examples: Array<[string, Html | string]> = [
	['deleteDialog (closed until a delete is asked)', deleteDialog()],
	[
		'undo notice after an archive',
		html`<div class="sc-undo" role="status">
			<span>Archived checkout.</span>
			${button({ label: 'Undo', keyName: 'U', quiet: true, attrs: { type: 'button' } })}
		</div>`,
	],
]
