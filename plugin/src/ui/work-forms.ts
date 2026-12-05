export type WorkForm = { steps: string[]; fields: Array<{ name: string; label: string; help: string }> }

const noEntryReason = {
	name: 'reason',
	label: 'Reason for no journal entry',
	help: 'Fill this in only when the exploration recorded no entry.',
}

export const workForms: Record<string, WorkForm> = {
	'qa.explore': {
		steps: [
			'Test the build of this work on its instance.',
			'Record each thing you find with checkmate explore log in a shell that has the claim token.',
			'The plan needs rules before you finish. Add them in the rules of the plan page. A plan with no revision has no rule editor: give the reason for no rules, and the next built-in test derives them.',
		],
		fields: [
			noEntryReason,
			{
				name: 'rulesReason',
				label: 'Reason for no rules',
				help: 'Fill this in only when the plan has no rules and you cannot add them.',
			},
		],
	},
	'qa.follow': {
		steps: [
			'Test the oracle answers of this work.',
			'Record each thing you find with checkmate explore log in a shell that has the claim token.',
			'One entry is sufficient for the work. The check does not need one entry for each answer.',
		],
		fields: [noEntryReason],
	},
}

export const replyField = {
	name: 'reply',
	label: 'Reply as JSON',
	help: 'Leave this empty when the check asks for no reply.',
}

export function workFormOf(type: string) {
	return Object.hasOwn(workForms, type) ? workForms[type] : null
}

export function formReply(form: WorkForm, values: Record<string, string>) {
	const filled = form.fields
		.map((field) => [field.name, values[field.name]?.trim() ?? ''] as const)
		.filter(([, value]) => value)
	return filled.length ? Object.fromEntries(filled) : null
}

export function jsonReply(text: string): { reply: unknown } | { error: string } {
	if (!text.trim()) return { reply: null }
	try {
		return { reply: JSON.parse(text) }
	} catch {
		return { error: 'The reply is not valid JSON. Correct it, or leave the field empty.' }
	}
}
