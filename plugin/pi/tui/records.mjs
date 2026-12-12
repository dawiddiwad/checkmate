import { builders, fieldValue, put, replyNotes } from '../../dist/record-patch.js'
import { closest, find, findAll, textOf } from './html.mjs'

const has = (name) => (node) => node.attrs[name] !== undefined
const isOwner = (node) => has('data-item')(node) || has('data-record')(node)
const elements = (node) => node.children.filter((each) => each.tag)
const itemsOf = (list) => elements(list).find(has('data-items'))

function owner(node) {
	return closest(node.parent, isOwner)
}

function valueOf(field, read) {
	if (field.tag === 'select') {
		const option = elements(field).filter((each) => each.tag === 'option')[read.selected(field)]
		return { value: option ? (option.attrs.value ?? textOf(option).trim()) : '' }
	}
	return { value: read.value(field), checked: read.checked(field) }
}

export function readRecord(scope, read) {
	const value = scope.attrs['data-base'] ? JSON.parse(scope.attrs['data-base']) : {}
	const field = (node) => fieldValue(node.attrs['data-type'], valueOf(node, read))
	for (const node of findAll(scope, has('data-path')))
		if (owner(node) === scope) put(value, node.attrs['data-path'], field(node))
	for (const list of findAll(scope, has('data-list'))) {
		if (owner(list) !== scope) continue
		const items = elements(itemsOf(list))
		const values =
			list.attrs['data-scalar'] !== undefined
				? items.map((item) => field(find(item, has('data-path')))).filter((item) => item !== undefined)
				: items.map((item) => readRecord(item, read))
		const by = list.attrs['data-key-by']
		if (!by) put(value, list.attrs['data-list'], values)
		else
			put(
				value,
				list.attrs['data-list'],
				values.length ? Object.fromEntries(values.map(({ [by]: key, ...rest }) => [key, rest])) : undefined
			)
	}
	return value
}

export function recordChange(form, before, read) {
	const change = builders[form.attrs['data-record']](before, readRecord(form, read))
	return change && { ...JSON.parse(form.attrs['data-input']), ...change }
}

export function savedNotes(reply) {
	const { notes, links } = replyNotes(reply)
	return [...notes, ...links.map((link) => `${link.label}.`)]
}

function copyOf(node, parent, mark) {
	if (!node.tag) return { text: node.text, parent }
	const attrs = { ...node.attrs }
	for (const name of ['id', 'for', 'aria-describedby'])
		if (attrs[name]?.includes('__i__')) attrs[name] = attrs[name].replaceAll('__i__', mark)
	const copy = { tag: node.tag, attrs, children: [], parent }
	copy.children = node.children.map((child) => copyOf(child, copy, node.tag === 'template' ? '__i__' : mark))
	return copy
}

function nextId(list, prefix, read) {
	const scope = closest(list, (node) => node.attrs['data-noun'] === 'test') ?? list
	const used = findAll(scope, (node) => node.attrs['data-next-id'] === prefix)
		.map((node) => Number(read.value(node).slice(prefix.length)))
		.filter(Number.isFinite)
	return `${prefix}${Math.max(0, ...used) + 1}`
}

function recount(list) {
	const label = elements(list).find((node) => find(node, has('data-list-count')))
	const count = label && find(label, has('data-list-count'))
	if (count) count.children = [{ text: String(elements(itemsOf(list)).length), parent: count }]
}

export function addItem(list, after, mark, read) {
	const items = itemsOf(list)
	const template = elements(list).find((node) => node.tag === 'template')
	const item = copyOf(elements(template).find(has('data-item')), items, mark)
	for (const node of findAll(item, has('data-next-id')))
		node.attrs.value = nextId(list, node.attrs['data-next-id'], read)
	items.children.splice(after ? items.children.indexOf(after) + 1 : items.children.length, 0, item)
	recount(list)
	return item
}

export function removeItem(item) {
	const siblings = elements(item.parent)
	const at = siblings.indexOf(item)
	item.parent.children = item.parent.children.filter((each) => each !== item)
	recount(closest(item, has('data-list')))
	return siblings[at + 1] ?? siblings[at - 1] ?? null
}

export function moveItem(item, step) {
	const siblings = elements(item.parent)
	const other = siblings[siblings.indexOf(item) + step]
	if (!other) return false
	const all = item.parent.children
	const from = all.indexOf(item)
	const to = all.indexOf(other)
	all[from] = other
	all[to] = item
	return true
}

const listed = new Set(['plan_requests', 'runs', 'explorations', 'instances', 'work', 'leases', 'operations'])
const shownItems = 5

function counted(count, noun) {
	return `${count} ${noun}${count === 1 ? '' : 's'}`
}

function named(label, names = []) {
	if (!names.length) return ''
	const more = names.length > shownItems ? `, and ${names.length - shownItems} more` : ''
	return `${label}: ${names.slice(0, shownItems).join(', ')}${more}.`
}

export function deleteSummary(data) {
	const parts = []
	const add = (values, noun) => {
		if (values?.length) parts.push(counted(values.length, noun))
	}
	add(data.plans, 'plan')
	add(data.runs, 'run')
	add(data.explorations, 'exploration')
	add(data.instances, 'instance')
	for (const [table, count] of Object.entries(data.rows ?? {}))
		if (!listed.has(table)) parts.push(`${count} ${table.replaceAll('_', ' ')}`)
	add(data.workItems, 'work item')
	add(data.leases, 'lease')
	add(data.files, 'folder')
	return [
		parts.length ? `The delete removes ${parts.join(', ')}.` : '',
		named('Plans', data.plans),
		named('Runs', data.runs),
		named('Explorations', data.explorations),
	]
		.filter(Boolean)
		.join('\n')
}
