import { closest, find } from './html.mjs'

const has = (name) => (node) => node.attrs[name] !== undefined
const modelMarks = ['data-chat-model', 'data-model-select', 'data-tester-model-select']
const effortMarks = ['data-chat-effort', 'data-effort-for', 'data-tester-effort-select']

export const isModelList = (select) => modelMarks.some((name) => has(name)(select))
export const isEffortList = (select) => effortMarks.some((name) => has(name)(select))

function scopeOf(select) {
	return (
		closest(select, has('data-chat-composer')) ??
		closest(select, has('data-tester-model-row')) ??
		closest(select, has('data-model-catalog'))
	)
}

export function effortOf(model) {
	const scope = scopeOf(model)
	if (!scope) return null
	if (has('data-model-select')(model)) return find(scope, (node) => node.attrs['data-effort-for'] === model.attrs.id)
	return find(scope, (node) => node.tag === 'select' && isEffortList(node))
}

export function modelOf(effort) {
	const scope = scopeOf(effort)
	if (!scope) return null
	if (has('data-effort-for')(effort)) return find(scope, (node) => node.attrs.id === effort.attrs['data-effort-for'])
	return find(scope, (node) => node.tag === 'select' && isModelList(node))
}

export function filterOf(select) {
	const chat = closest(select, has('data-chat-composer'))
	if (chat) return find(chat, has('data-chat-model-search'))
	const testers = closest(select, has('data-tester-models'))
	if (testers) return find(testers, has('data-tester-model-filter'))
	const panel = closest(select, has('data-model-catalog'))
	return panel && find(panel, (node) => node.attrs.id === 'model-filter')
}

export function catalogAddress(select, harness) {
	const address = (name, scope) => `/settings/harness/models?harness=${encodeURIComponent(name)}${scope}`
	if (closest(select, has('data-chat-composer'))) return address(harness, '&scope=chat')
	const testers = closest(select, has('data-tester-models'))
	if (testers) return address(testers.attrs['data-harness'], '')
	const panel = closest(select, has('data-model-catalog'))
	return panel ? address(panel.attrs['data-model-catalog'], '') : null
}

export function modelChoices(catalog, { selected, query, defaultLabel, primaryOnly }) {
	const all = catalog.models ?? []
	const primary = primaryOnly && !query && catalog.primary
	const models = primary ? all.filter((model) => model.value.startsWith(`${primary}/`)) : all
	const matches = (model) => !query || `${model.value} ${model.label}`.toLowerCase().includes(query)
	const choices = models
		.filter((model) => model.value === selected || matches(model))
		.map((model) => ({ label: model.label, value: model.value }))
	if (selected && !choices.some((choice) => choice.value === selected))
		choices.unshift({ label: `${selected} (not in list)`, value: selected })
	return [...choices, { label: defaultLabel, value: '' }]
}

export function effortLevels(catalog, value) {
	const model = value ? catalog.models?.find((each) => each.value === value) : catalog.defaultModel
	return model?.effortLevels ?? []
}
