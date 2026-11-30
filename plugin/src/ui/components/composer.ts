import type { RequestSelection } from '../../requests.ts'
import type { Html } from '../html.ts'
import { html } from '../html.ts'
import { button } from './button.ts'

export type Composer = {
	csrf: string
	action: string
	selection: RequestSelection
	screen?: string
	back?: string
	attached?: Html | ''
}

export function composer({ csrf, action, selection, screen = '', back = '', attached = '' }: Composer) {
	const model = selection.provider && selection.model ? `${selection.provider}/${selection.model}` : selection.model
	return html`<form method="post" action="${action}" class="e84-composer" data-chat-composer>
		<p class="e84-frame__title" aria-hidden="true">Message</p>
		<input type="hidden" name="csrf" value="${csrf}" />
		${screen ? html`<input type="hidden" name="screen" value="${screen}" />` : ''}
		${back ? html`<input type="hidden" name="return" value="${back}" />` : ''}
		${attached ? html`<p class="e84-attach"><span class="e84-attach__item">${attached}</span></p>` : ''}
		<div class="e84-field">
			<label class="e84-field__label" for="chat-text">Message</label>
			<textarea
				class="e84-input"
				id="chat-text"
				name="text"
				required
				maxlength="4000"
				rows="2"
				placeholder="Ask Checkmate…"
			></textarea>
		</div>
		<div class="e84-composer__controls">
			<label class="e84-field"
				><span class="e84-field__label">Harness</span>
				<select class="e84-input" name="harness" data-chat-harness>
					<option value="claude" ${selection.harness === 'claude' ? 'selected' : ''}>Claude Code</option>
					<option value="pi" ${selection.harness === 'pi' ? 'selected' : ''}>Pi</option>
				</select></label
			>
			<label class="e84-field e84-composer__search"
				><span class="e84-field__label">Search models</span>
				<input
					class="e84-input"
					type="search"
					data-chat-model-search
					autocomplete="off"
					placeholder="Provider or name"
			/></label>
			<label class="e84-field e84-composer__model"
				><span class="e84-field__label">Model</span>
				<select class="e84-input" name="model" data-chat-model>
					${model ? html`<option value="${model}" selected>${model}</option>` : ''}
					<option value="">Host default</option>
				</select></label
			>
			<label class="e84-field" hidden
				><span class="e84-field__label">Effort</span>
				<select class="e84-input" name="effort" data-chat-effort data-selected="${selection.effort ?? ''}">
					<option value="">Host default</option>
				</select></label
			>
			<div class="e84-composer__send">
				${button({
					label: 'Send',
					keyName: 'Ctrl+↵',
					keySpoken: false,
					emphasis: 'primary',
					attrs: { type: 'submit' },
				})}
			</div>
		</div>
		<p class="e84-field__help" data-chat-model-status aria-live="polite"></p>
		<p class="e84-field__error" data-chat-error role="alert" hidden></p>
	</form>`
}
