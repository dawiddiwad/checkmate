import type { Harness } from '../../pi.ts'
import { glyph, html } from '../html.ts'
import { key } from './key.ts'

export function findPalette({ harness }: { harness: Harness }) {
	return html`<dialog class="e84-find" data-find data-harness="${harness}" aria-label="Find or ask">
		<p class="e84-frame__title" aria-hidden="true">Find</p>
		<div class="e84-find__input">
			<span aria-hidden="true">&gt;</span>
			<input
				class="e84-input"
				type="search"
				data-find-input
				aria-label="Find a plan, a defect, or a question. Or ask Checkmate."
				autocomplete="off"
			/>
		</div>
		<ul class="e84-find__list" role="listbox" aria-label="Results" data-find-results></ul>
		<p class="e84-find__none" data-find-none hidden>Nothing matches.</p>
		<p class="e84-find__none" data-find-more hidden></p>
		<p class="e84-find__none" data-find-asking role="status" hidden></p>
		<p class="e84-find__none" data-find-error role="alert" hidden></p>
		<div class="e84-find__foot e84-hints">
			<span class="e84-hint">${key({ name: glyph('↑') })}${key({ name: glyph('↓') })}Choose</span
			><span class="e84-hint">${key({ name: 'Enter' })}<span data-find-enter>Go</span></span
			><span class="e84-hint">${key({ name: 'Esc' })}Close</span>
		</div>
		<p class="e84-find__note" data-find-note>
			Ask Checkmate starts ${harness === 'pi' ? 'Pi' : 'Claude Code'} on this computer. It can read this workspace
			and change records.
		</p>
	</dialog>`
}
