import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { button } from './button.ts'
import { field, textInput } from './field.ts'
import { deleteDialog } from './delete-dialog.ts'

export const examples: Array<[string, Html | string]> = [
	['deleteDialog (closed until a delete is asked)', deleteDialog()],
	[
		'delete dialog with the records it removes',
		html`<div class="e84-dialog e84-dialog--danger" role="group" aria-label="Delete checkout">
			<h2 class="e84-frame__title">Delete checkout?</h2>
			<p class="e84-dialog__text">
				Checkmate removes these records and their files for good. This cannot be undone. To keep them, archive
				instead.
			</p>
			<div class="e84-delete">
				<p class="e84-delete__summary">3 revisions, 2 runs, 1 exploration, 4 folders</p>
				<div data-delete-section="runs">
					<strong>Runs</strong>
					<ul>
						<li>run-41</li>
						<li>run-42</li>
					</ul>
				</div>
			</div>
			${field({ id: 'cat-delete-confirm', label: 'Type checkout to delete it', control: textInput({ id: 'cat-delete-confirm' }) })}
			<div class="e84-dialog__actions">
				${button({ label: 'Cancel', keyName: 'Esc' })}
				${button({ label: 'Delete', keyName: 'Enter', emphasis: 'primary', attrs: { disabled: true } })}
			</div>
		</div>`,
	],
	[
		'undo notice after an archive',
		html`<div class="e84-undo" role="status">
			<span class="e84-undo__text">Archived checkout.</span>
			${button({ label: 'Undo', keyName: 'U', quiet: true, attrs: { type: 'button' } })}
		</div>`,
	],
]
