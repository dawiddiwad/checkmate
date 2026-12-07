import type { Attrs, Html } from './html.ts'
import type { Context } from './layout.ts'
import { actorLimit, html } from './html.ts'
import { button, formButton } from './components/button.ts'
import { field, textArea, textInput } from './components/field.ts'

export type ValueType = 'text' | 'words' | 'lines' | 'command' | 'int' | 'json'

export type PathField = {
	id: string
	label: Html | string
	path: string
	value?: string | number | null
	type?: ValueType
	rows?: number
	list?: string
	help?: string
	required?: boolean
	readonly?: boolean
	next?: string
	attrs?: Attrs
}

export function pathField({
	id,
	label,
	path,
	value,
	type,
	rows,
	list,
	help,
	required,
	readonly,
	next,
	attrs,
}: PathField) {
	const shown = value === null || value === undefined ? '' : String(value)
	const hooks: Attrs = {
		'data-path': path,
		'data-type': type && type !== 'text' ? type : undefined,
		'data-next-id': next,
		list,
		required,
		readonly,
		autocomplete: 'off',
		...attrs,
	}
	const control = rows
		? textArea({ id, name: '', rows, value: shown, attrs: hooks })
		: textInput({ id, value: shown, attrs: { ...hooks, inputmode: type === 'int' ? 'numeric' : undefined } })
	return field({ id, label, control, help })
}

export function pathSelect({
	id,
	label,
	path,
	value,
	options,
}: {
	id: string
	label: string
	path: string
	value: string
	options: Array<[string, string]>
}) {
	return field({
		id,
		label,
		control: html`<select class="e84-input" id="${id}" data-path="${path}">
			${options.map(
				([option, text]) =>
					html`<option value="${option}" ${option === value ? html`selected` : ''}>${text}</option>`
			)}
		</select>`,
	})
}

export function pathCheck({ id, label, path, checked }: { id: string; label: string; path: string; checked: boolean }) {
	return html`<div class="e84-field">
		<label class="e84-check" for="${id}"
			><input
				type="checkbox"
				id="${id}"
				data-path="${path}"
				data-type="bool"
				${checked ? html`checked` : ''}
			/><span class="e84-check__box" aria-hidden="true"></span> ${label}</label
		>
	</div>`
}

export function dataList(id: string, values: string[]) {
	return html`<datalist id="${id}">
		${[...new Set(values)].map((value) => html`<option value="${value}"></option>`)}
	</datalist>`
}

function actorField(context: Context, id: string) {
	if (context.actor) return html`<p class="e84-note">Saving as <strong>${context.actor}</strong>.</p>`
	return field({
		id,
		label: 'Your name',
		control: textInput({
			id,
			name: 'actor',
			attrs: { required: true, maxlength: actorLimit, autocomplete: 'name', 'data-actor': true },
		}),
		help: 'Checkmate records it with the edit.',
	})
}

export type RecordForm = {
	context: Context
	kind: 'plan' | 'references' | 'target' | 'instance' | 'resource'
	id: string
	action: string
	input: Record<string, unknown>
	base?: unknown
	next: string
	body: Html
	save: string
	cancel?: string
	label: string
}

export function recordForm({ context, kind, id, action, input, base, next, body, save, cancel, label }: RecordForm) {
	return html`<form
		class="e84-form e84-edit"
		id="${id}"
		action="${action}"
		aria-label="${label}"
		data-edit-form
		data-record="${kind}"
		data-input="${JSON.stringify(input)}"
		data-next="${next}"
		${base === undefined ? '' : html`data-base="${JSON.stringify(base)}"`}
	>
		<input type="hidden" name="csrf" value="${context.csrf}" />
		<div data-record-status></div>
		${body}
		<div class="e84-edit__save">
			<div class="e84-actions">
				${button({ label: save, emphasis: 'primary', keyName: 'Ctrl+Enter', attrs: { type: 'submit' } })}
				${cancel ? formButton({ label: 'Cancel', href: cancel }) : ''}
			</div>
			${actorField(context, `${id}-actor`)}
		</div>
	</form>`
}

export type RecordAction = {
	action: 'archive' | 'unarchive' | 'delete'
	kind: 'plan' | 'target' | 'instance'
	id: string
	targetId?: string
	after: string
	label?: string
	n?: number
}

export function recordAction({ action, kind, id, targetId, after, label, n }: RecordAction) {
	const name = targetId ? `${targetId}/${id}` : id
	const text = label ?? { archive: 'Archive', unarchive: 'Unarchive', delete: 'Delete' }[action]
	return button({
		label: text,
		keyName: n,
		keySpoken: false,
		quiet: action === 'delete',
		attrs: {
			type: 'button',
			title: `${text} ${name}`,
			'aria-label': n ? `${n}: ${text} ${name}` : `${text} ${name}`,
			'data-option': n ? true : undefined,
			'data-record-action': action,
			'data-record-kind': kind,
			'data-record-id': id,
			'data-record-target': targetId,
			'data-record-after': after,
		},
	})
}

export function recordRow({
	key,
	label,
	title,
	note,
	actions,
}: {
	key: string
	label: string
	title: Html | string
	note: Html | string
	actions: Html[]
}) {
	return html`<div class="e84-record-row" data-row data-key="${key}" data-label="${label}">
		<span class="e84-record-row__title">${title}</span>
		<span class="e84-muted e84-record-row__note">${note}</span>
		<span class="e84-actions">${actions}</span>
	</div>`
}
