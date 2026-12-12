import { closest, find, findAll, hasClass, textOf } from './html.mjs'

const has = (name) => (node) => node.attrs[name] !== undefined
const tagged = (tag) => (node) => node.tag === tag
const textFields = new Set(['text', 'search', 'url', 'number', 'email', 'password', 'tel', 'date'])

export function isTextField(node) {
	return node.tag === 'textarea' || (node.tag === 'input' && textFields.has(node.attrs.type ?? 'text'))
}

export function isRow(node) {
	return has('data-row')(node)
}

export function rowOf(node) {
	return closest(node, isRow)
}

export function formOf(node) {
	return closest(node, tagged('form'))
}

export function isControl(node) {
	if (!node.tag || node.attrs.disabled !== undefined || has('data-fold-toggle')(node)) return false
	return (
		(node.tag === 'a' && node.attrs.href !== undefined) ||
		node.tag === 'button' ||
		node.tag === 'textarea' ||
		node.tag === 'select' ||
		node.tag === 'summary' ||
		(node.tag === 'input' && node.attrs.type !== 'hidden' && !has('data-pick-box')(node))
	)
}

export function focusable(node) {
	if (!node.tag || node.attrs.disabled !== undefined || has('data-fold-toggle')(node)) return false
	if (isRow(node)) return true
	if (!isControl(node)) return false
	if (closest(node, (each) => hasClass(each, 'e84-fbar'))) return false
	return !rowOf(node.parent) || Boolean(closest(node, has('data-extra')))
}

export function isRowControl(node) {
	const row = isControl(node) ? rowOf(node.parent) : null
	if (!row || has('data-option')(node)) return false
	if (node.tag === 'a' && (node.attrs.href === row.attrs['data-href'] || node.attrs.href === row.attrs.href))
		return false
	return !(has('data-view')(node) && has('data-evidence')(row))
}

const keys = new WeakMap()

export function keyOf(node) {
	if (keys.has(node)) return keys.get(node)
	const form = formOf(node)
	const label = textOf(node).replace(/\s+/g, ' ').trim().slice(0, 60)
	let key
	if (node.attrs['data-key']) key = `key:${node.attrs['data-key']}`
	else if (node.tag === 'a') key = `link:${node.attrs.href}|${label}`
	else if (node.tag === 'summary' || node.tag === 'details')
		key = `fold:${
			label ||
			textOf(node.children[0] ?? node)
				.trim()
				.slice(0, 60)
		}`
	else if (node.tag === 'button')
		key = `button:${form?.attrs.action ?? ''}|${node.attrs.name ?? ''}=${node.attrs.value ?? ''}|${label}`
	else if (node.tag === 'input' && (node.attrs.type === 'radio' || node.attrs.type === 'checkbox'))
		key = `field:${form?.attrs.action ?? ''}|${node.attrs.name || node.attrs.id || ''}=${node.attrs.value ?? ''}`
	else key = `field:${form?.attrs.action ?? ''}|${node.attrs.name || node.attrs.id || ''}`
	keys.set(node, key)
	return key
}

export function regionsOf(root) {
	const body = find(root, tagged('body')) ?? root
	const main = find(body, tagged('main'))
	const drawer = find(body, has('data-viewer-pane')) ?? find(body, has('data-drawer'))
	const shell = find(body, (node) => hasClass(node, 'e84-main'))
	const beside = shell
		? shell.children.find(
				(child) => child.tag && child !== main && child.tag !== 'nav' && !hasClass(child, 'e84-rail')
			)
		: null
	return {
		html: find(root, tagged('html')),
		body,
		head: find(body, (node) => hasClass(node, 'e84-head')),
		nav: find(body, has('data-navigator')),
		main,
		scroll: main ? (find(main, has('data-scroll')) ?? main) : body,
		side: drawer ?? beside ?? null,
		drawer,
		prompt: find(body, (node) => hasClass(node, 'e84-prompt')),
		fbar: find(body, (node) => hasClass(node, 'e84-fbar')),
		toast: find(body, has('data-toast')),
	}
}

export function titleOf(node) {
	const title = node?.children.find((child) => child.tag && hasClass(child, 'e84-frame__title'))
	return title ?? null
}

export function initialValue(node) {
	return node.tag === 'textarea' ? textOf(node).replace(/^\n/, '') : (node.attrs.value ?? '')
}

export function initialChoice(select) {
	const options = select.children.filter(tagged('option'))
	return Math.max(0, options.findIndex(has('selected')))
}

export function formFields(form, submitter, read) {
	const fields = []
	const missing = []
	for (const node of findAll(form, (each) => ['input', 'textarea', 'select'].includes(each.tag))) {
		const name = node.attrs.name
		if (!name || node.attrs.disabled !== undefined) continue
		if (closest(node, (each) => each.tag === 'fieldset' && !read.enabled(each))) continue
		const type = node.attrs.type ?? 'text'
		if (node.tag === 'select') {
			const option = node.children.filter(tagged('option'))[read.selected(node)]
			if (option) fields.push([name, option.attrs.value ?? textOf(option).trim()])
		} else if (type === 'checkbox' || type === 'radio') {
			if (read.checked(node)) fields.push([name, node.attrs.value ?? 'on'])
		} else if (type !== 'submit' && type !== 'button' && type !== 'file') {
			const value = read.value(node)
			if (node.attrs.required !== undefined && !value.trim() && read.visible(node)) missing.push(node)
			fields.push([name, value])
		}
	}
	if (submitter?.attrs.name) fields.push([submitter.attrs.name, submitter.attrs.value ?? ''])
	return { fields, missing }
}

export function alertText(root) {
	const alert = find(root, (node) => node.attrs.role === 'alert')
	return alert ? textOf(alert).replace(/\s+/g, ' ').trim() : ''
}
