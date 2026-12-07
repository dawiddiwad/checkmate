import { showToast } from './dock.js'
import { renewToken } from './post.js'

const flashKey = 'checkmate-record-flash'
const deleteDialog = document.querySelector('[data-delete-dialog]')
const undoBox = document.querySelector('[data-undo]')
const before = new Map()
let made = 0
let deleting = null
let undoing = null
let toggleWas = null

export const recordKeys = [
	{ caps: ['Ctrl+Enter'], help: 'Save the edit form. Checkmate shows the warnings of the save before you leave.' },
	{ caps: ['Alt+Enter'], help: 'Add an item after the item where you are: a step, an assertion, a reference.' },
	{
		caps: ['Alt+↑', 'Alt+↓'],
		help: 'Move the item where you are up or down in its list: a rule, a gap, a test, a step, an assertion.',
	},
	{ caps: ['Alt+Delete'], help: 'Remove the item where you are.' },
	{ caps: ['→', '←'], help: 'On a folded step, open or close it. A step opens when the focus enters it.' },
	{ caps: ['Esc'], help: 'Leave the field. In a step, Esc goes to the step line. Esc again leaves the edit page.' },
	{ caps: ['U'], help: 'Undo the archive that the notice at the bottom names.' },
]

function owner(element) {
	return element.parentElement.closest('[data-item], [data-record]')
}

function fieldValue(field) {
	const type = field.dataset.type
	if (type === 'bool') return field.checked
	const text = field.value.trim()
	if (type === 'words') return text.split(/[\s,]+/).filter(Boolean)
	if (type === 'lines')
		return text
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean)
	if (type === 'command') return text ? fieldValue({ dataset: { type: 'lines' }, value: text }) : null
	if (!text) return undefined
	if (type === 'int') return Number(text)
	if (type === 'json') return JSON.parse(text)
	return text
}

function put(value, path, next) {
	const keys = path.split('.')
	const last = keys.pop()
	const trail = []
	let at = value
	for (const key of keys) {
		if (typeof at[key] !== 'object' || at[key] === null || Array.isArray(at[key])) at[key] = {}
		trail.push([at, key])
		at = at[key]
	}
	if (next === undefined) delete at[last]
	else at[last] = next
	for (const [parent, key] of trail.reverse()) if (!Object.keys(parent[key]).length) delete parent[key]
}

export function readRecord(scope) {
	const value = scope.dataset.base ? JSON.parse(scope.dataset.base) : {}
	for (const field of scope.querySelectorAll('[data-path]'))
		if (owner(field) === scope) put(value, field.dataset.path, fieldValue(field))
	for (const list of scope.querySelectorAll('[data-list]')) {
		if (owner(list) !== scope) continue
		const items = [...list.querySelector(':scope > [data-items]').children]
		const values =
			'scalar' in list.dataset
				? items
						.map((item) => fieldValue(item.querySelector('[data-path]')))
						.filter((item) => item !== undefined)
				: items.map(readRecord)
		const by = list.dataset.keyBy
		if (!by) put(value, list.dataset.list, values)
		else
			put(
				value,
				list.dataset.list,
				values.length ? Object.fromEntries(values.map(({ [by]: key, ...rest }) => [key, rest])) : undefined
			)
	}
	return value
}

function same(a, b) {
	return JSON.stringify(a) === JSON.stringify(b)
}

function keyed(old = [], now = [], change) {
	const out = {}
	const prior = new Map(old.map((item) => [item.id, item]))
	for (const item of now) {
		if (!item.id) throw Error('Give each new item an ID.')
		if (item.id in out) throw Error(`The ID ${item.id} is used twice.`)
		const was = prior.get(item.id)
		if (was && same(was, item)) continue
		const fields = change(was, item)
		if (Object.keys(fields).length) out[item.id] = fields
	}
	for (const id of prior.keys()) if (!now.some((item) => item.id === id)) out[id] = null
	return Object.keys(out).length ? out : undefined
}

function order(old = [], now = []) {
	const ids = now.map((item) => item.id)
	return same(
		old.map((item) => item.id),
		ids
	)
		? undefined
		: ids
}

function changed(was = {}, item, keys, clearable = []) {
	const out = {}
	for (const key of keys) {
		if (key in item) {
			if (!same(was[key], item[key])) out[key] = item[key]
		} else if (key in was && clearable.includes(key)) out[key] = null
	}
	return out
}

function objectPatch(old, now) {
	const out = {}
	for (const key of new Set([...Object.keys(old), ...Object.keys(now)]))
		if (!same(old[key], now[key])) out[key] = now[key] ?? null
	return Object.keys(out).length ? out : null
}

const assertionKeys = ['check', 'checkKind', 'observe', 'expected', 'request', 'observeFrom']
const clearableAssertionKeys = ['observe', 'expected', 'request', 'observeFrom']
const stepKeys = ['body', 'target', 'instance', 'accountRole']
const testKeys = ['title', 'requirementIds', 'capability', 'operations', 'dependsOn', 'metadata', 'body']

function assertionChange(was, assertion) {
	return changed(was, assertion, assertionKeys, clearableAssertionKeys)
}

function assertionChanges(was = [], now = []) {
	if (was.length && !now.length) return null
	return keyed(was, now, assertionChange)
}

function stepChange(was, step) {
	const out = changed(was, step, stepKeys, ['target', 'instance', 'accountRole'])
	const assertions = assertionChanges(was?.assertions, step.assertions)
	if (assertions !== undefined) out.assertions = assertions
	const assertionsOrder = order(was?.assertions, step.assertions)
	if (assertionsOrder?.length) out.assertionsOrder = assertionsOrder
	return out
}

function testChange(was, test) {
	const out = changed(was, test, testKeys)
	const steps = keyed(was?.steps, test.steps, stepChange)
	if (steps) out.steps = steps
	const stepsOrder = order(was?.steps, test.steps)
	if (stepsOrder?.length) out.stepsOrder = stepsOrder
	const assertions = keyed(was?.assertions, test.assertions, assertionChange)
	if (assertions) out.assertions = assertions
	const assertionsOrder = order(was?.assertions, test.assertions)
	if (assertionsOrder?.length) out.assertionsOrder = assertionsOrder
	return out
}

function planPatch(old, now) {
	const patch = {}
	const request = {}
	for (const key of new Set([...Object.keys(old.request ?? {}), ...Object.keys(now.request ?? {})]))
		if (!same(old.request?.[key], now.request?.[key])) request[key] = now.request?.[key] ?? null
	if (!same(old.references ?? [], now.references ?? [])) request.references = now.references ?? []
	if (Object.keys(request).length) patch.request = request
	if (now.target && now.target !== old.target) patch.target = now.target
	const requirements = keyed(old.requirements, now.requirements, (was, item) =>
		changed(was, item, ['text', 'source', 'area', 'metadata'])
	)
	const gaps = keyed(old.gaps, now.gaps, (was, item) =>
		changed(was, item, ['severity', 'requirementIds', 'testIds', 'question', 'consequence'])
	)
	const tests = keyed(old.tests, now.tests, testChange)
	if (requirements) patch.requirements = requirements
	if (gaps) patch.gaps = gaps
	if (tests) patch.tests = tests
	for (const [list, key] of [
		['requirements', 'requirementsOrder'],
		['tests', 'testsOrder'],
		['gaps', 'gapsOrder'],
	]) {
		const ids = order(old[list], now[list])
		if (ids) patch[key] = ids
	}
	return Object.keys(patch).length ? { patch } : null
}

const builders = {
	plan: planPatch,
	references: (old, now) => (same(old, now) ? null : { patch: { request: { references: now.references } } }),
	target: (old, now) => {
		if (now.reset && !now.reset.owner) delete now.reset
		const profile = objectPatch(old, now)
		return profile && { profile }
	},
	instance: (old, now) => {
		const instance = objectPatch(old, now)
		return instance && { instance }
	},
	resource: (old, now) => {
		const resource = objectPatch(old, now)
		return resource && { resource }
	},
}

function csrfValue() {
	return document.querySelector('input[name="csrf"]')?.value ?? ''
}

async function send(action, input) {
	const data = new URLSearchParams({ csrf: csrfValue(), input: JSON.stringify(input) })
	const actor = [...document.querySelectorAll('[data-actor]')].map((field) => field.value.trim()).find(Boolean)
	if (actor) data.set('actor', actor)
	try {
		let response = await fetch(action, { method: 'POST', body: data })
		if (response.status === 403 && (await renewToken())) {
			data.set('csrf', csrfValue())
			response = await fetch(action, { method: 'POST', body: data })
		}
		const reply = await response.json().catch(() => ({}))
		if (response.ok) return { reply }
		return {
			error: reply.error ?? 'Checkmate refused the change. Nothing is recorded.',
			holds: reply.holds ?? [],
		}
	} catch {
		return { error: 'Checkmate did not answer. Check the record before you try again.', holds: [] }
	}
}

function element(tag, text, attrs = {}) {
	const node = document.createElement(tag)
	if (text !== undefined) node.textContent = text
	for (const [name, value] of Object.entries(attrs)) node.setAttribute(name, value)
	return node
}

function noticeBox(kind, attrs) {
	const box = element('div', undefined, { class: `e84-notice e84-notice--${kind}`, ...attrs })
	const text = element('div', undefined, { class: 'e84-notice__text e84-notice__text--stack' })
	box.append(element('span', undefined, { class: 'e84-notice__mark', 'aria-hidden': 'true' }), text)
	return { box, text }
}

function linkList(links) {
	const list = element('ul', undefined, { class: 'e84-notice__list' })
	for (const { label, href } of links) {
		const item = element('li')
		item.append(element('a', label, { href }))
		list.append(item)
	}
	return list
}

function replyNotes(reply) {
	const data = reply.data ?? {}
	const notes = [...(data.warnings ?? []), ...(reply.reasons ?? []).map((reason) => reason.replace(/^warning: /, ''))]
	const links = []
	if (data.invalidated?.approval)
		notes.push(`The approval of ${data.invalidated.approval} does not carry over. The new revision needs approval.`)
	if (data.invalidated?.decisions?.length)
		notes.push(`The edit reopened the decisions ${data.invalidated.decisions.join(', ')}.`)
	if (data.removed?.length) notes.push(`Removed ${data.removed.join(', ')}.`)
	for (const gap of data.closedGaps ?? []) notes.push(`${gap.gapId}: ${gap.reason}`)
	if (data.pinned?.runs?.length) {
		notes.push('A run in progress keeps the record that it started with.')
		for (const runId of data.pinned.runs) links.push({ label: `Run ${runId} in progress`, href: `/runs/${runId}` })
	}
	if (data.pinned?.leases?.length)
		notes.push(`${data.pinned.leases.length} granted lease(s) keep the record that they started with.`)
	return { notes, links }
}

function nextAddress(form, reply) {
	const data = reply.data ?? {}
	if (data.planId && data.revision) return `/plans/${data.planId}@${data.revision}`
	return form.dataset.next
}

function flash(value) {
	try {
		window.sessionStorage.setItem(flashKey, JSON.stringify(value))
	} catch {}
}

function showRefusal(slot, error, holds) {
	const { box, text } = noticeBox('error', { role: 'alert', tabindex: '-1' })
	text.append(element('p', error))
	if (holds.length) {
		text.append(element('p', 'What holds it:'))
		text.append(linkList(holds))
	}
	slot.replaceChildren(box)
	return box
}

async function save(form) {
	const slot = form.querySelector('[data-record-status]')
	let input
	try {
		const change = builders[form.dataset.record](before.get(form), readRecord(form))
		if (!change) {
			showToast('No changes. Nothing is saved.')
			return
		}
		input = { ...JSON.parse(form.dataset.input), ...change }
	} catch (error) {
		return showRefusal(slot, error.message, []).focus()
	}
	form.dataset.sending = '1'
	const { reply, error, holds } = await send(form.getAttribute('action'), input)
	delete form.dataset.sending
	if (error) return showRefusal(slot, error, holds).focus()
	const next = nextAddress(form, reply)
	const { notes, links } = replyNotes(reply)
	if (!notes.length && !links.length) {
		flash({ text: `Saved ${reply.subject}.` })
		return location.assign(next)
	}
	for (const child of form.children) if (child !== slot && child.type !== 'hidden') child.hidden = true
	slot.replaceChildren()
	const { box, text } = noticeBox('warn', { role: 'status' })
	text.append(element('strong', `Saved ${reply.subject}. Read the warnings of the save.`))
	const list = element('ul', undefined, { class: 'e84-notice__list' })
	for (const note of notes) list.append(element('li', note))
	text.append(list)
	if (links.length) text.append(linkList(links))
	const open = element('a', `Open ${reply.subject}`, { class: 'e84-btn e84-btn--primary', href: next })
	text.append(open)
	slot.append(box)
	open.focus()
}

function nextId(list, field) {
	const prefix = field.dataset.nextId
	const scope = list.closest('[data-noun="test"]') ?? list
	const used = [...scope.querySelectorAll(`[data-next-id="${CSS.escape(prefix)}"]`)].map((each) =>
		Number(each.value.slice(prefix.length))
	)
	return `${prefix}${Math.max(0, ...used.filter(Number.isFinite)) + 1}`
}

function recount(list) {
	const count = list.querySelector(':scope > .e84-list-ed__label [data-list-count]')
	if (count) count.textContent = list.querySelector(':scope > [data-items]').children.length
}

function firstField(item) {
	return (
		item.querySelector('textarea') ??
		item.querySelector('input:not([type="hidden"]):not([readonly]):not([data-next-id]), select') ??
		item.querySelector('input:not([type="hidden"]):not([readonly])')
	)
}

function plural(count, one) {
	return `${count} ${one}${count === 1 ? '' : 's'}`
}

function itemSummary(item) {
	const step = readRecord(item)
	const nodes = [element('span', (step.body ?? '').split('\n')[0], { class: 'e84-list-ed__sum-text' })]
	const place = [step.target, step.instance].filter(Boolean).join(' · ')
	if (place) nodes.push(element('span', place, { class: 'e84-chip' }))
	if (step.accountRole?.label)
		nodes.push(element('span', step.accountRole.label, { class: 'e84-chip e84-chip--solid' }))
	nodes.push(element('span', plural(step.assertions?.length ?? 0, 'assertion')))
	item.querySelector(':scope > .e84-list-ed__head [data-item-summary]').replaceChildren(...nodes)
	item.querySelector(':scope > .e84-list-ed__head [data-item-title]').textContent =
		step.id || `New ${item.dataset.noun}`
}

function setFold(item, open) {
	item.classList.toggle('is-open', open)
	item.querySelector(':scope > .e84-list-ed__head [data-fold-toggle]').setAttribute('aria-expanded', String(open))
}

function openFolds(target) {
	for (let item = target.closest('[data-fold]'); item; item = item.parentElement.closest('[data-fold]')) {
		setFold(item, true)
		for (const other of item.parentElement.children)
			if (other !== item && other.matches('[data-fold].is-open')) setFold(other, false)
	}
}

function itemFocus(item) {
	return item.matches('[data-fold]')
		? item.querySelector(':scope > .e84-list-ed__head [data-fold-toggle]')
		: firstField(item)
}

function targetOf(field) {
	const own = owner(field).querySelector(':scope [data-path="target"]')
	const target =
		(own && owner(own) === owner(field) && own.value.trim()) || document.querySelector('#edit-target')?.value
	return (target ?? '').split('@')[0]
}

function pickList(field) {
	if ('listByTarget' in field.dataset) {
		const id = `edit-instances-${targetOf(field)}`
		field.setAttribute('list', document.getElementById(id) ? id : 'edit-instances')
	}
	if ('listGather' in field.dataset) {
		const list = document.getElementById(field.getAttribute('list'))
		const known = new Set([...list.options].map((option) => option.value))
		for (const other of field.form.querySelectorAll(`[data-path="${field.dataset.path}"]`))
			if (other !== field && other.value.trim() && !known.has(other.value.trim())) {
				known.add(other.value.trim())
				list.append(element('option', undefined, { value: other.value.trim() }))
			}
	}
}

function foldKey(event) {
	const toggle = event.target.closest?.('[data-fold-toggle]')
	if (toggle && !event.altKey && (event.key === 'ArrowRight' || event.key === 'ArrowLeft')) {
		const item = toggle.closest('[data-fold]')
		setFold(item, event.key === 'ArrowRight')
		if (event.key === 'ArrowRight') firstField(item.querySelector(':scope > [data-item-body]'))?.focus()
		return true
	}
	const body = event.target.closest?.('[data-fold] > [data-item-body]')
	if (body && event.key === 'Escape' && typing(event.target)) {
		body.parentElement.querySelector(':scope > .e84-list-ed__head [data-fold-toggle]').focus()
		return true
	}
	return false
}

function addItem(list, after = null) {
	const fragment = list.querySelector(':scope > template').content.cloneNode(true)
	made += 1
	for (const node of fragment.querySelectorAll('[id], [for], [aria-describedby]'))
		for (const name of ['id', 'for', 'aria-describedby']) {
			const value = node.getAttribute(name)
			if (value?.includes('__i__')) node.setAttribute(name, value.replaceAll('__i__', `n${made}`))
		}
	const item = fragment.querySelector('[data-item]')
	for (const field of fragment.querySelectorAll('[data-next-id]')) field.value = nextId(list, field)
	if (after) after.after(fragment)
	else list.querySelector(':scope > [data-items]').append(fragment)
	recount(list)
	if (item.matches('[data-fold]')) setFold(item, true)
	firstField(item)?.focus()
	item.closest('form')?.dispatchEvent(new window.Event('input', { bubbles: true }))
}

function removeItem(item) {
	const list = item.closest('[data-list]')
	const next = item.nextElementSibling ?? item.previousElementSibling
	item.remove()
	recount(list)
	;(next ? itemFocus(next) : list.querySelector(':scope > .e84-actions [data-list-add]'))?.focus()
	list.closest('form')?.dispatchEvent(new window.Event('input', { bubbles: true }))
}

function moveItem(item, step) {
	const other = step < 0 ? item.previousElementSibling : item.nextElementSibling
	if (!other) return
	const focused = document.activeElement
	if (step < 0) other.before(item)
	else other.after(item)
	focused?.focus()
	item.closest('form')?.dispatchEvent(new window.Event('input', { bubbles: true }))
}

function recordKey(event) {
	const item = event.target.closest?.('[data-record] [data-item]')
	if (!event.altKey || !item) return false
	if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
		if (item.querySelector(':scope > .e84-list-ed__head [data-item-move]'))
			moveItem(item, event.key === 'ArrowUp' ? -1 : 1)
	} else if (event.key === 'Enter') addItem(item.closest('[data-list]'), item)
	else if (event.key === 'Delete' || event.key === 'Backspace') removeItem(item)
	else return false
	return true
}

const rowNouns = {
	plan_revisions: ['revision', 'revisions'],
	plan_request_edits: ['request edit', 'request edits'],
	approvals: ['approval', 'approvals'],
	decisions: ['decision', 'decisions'],
	plan_builds: ['build', 'builds'],
	plan_rules: ['rule setting', 'rule settings'],
	plan_modes: ['mode setting', 'mode settings'],
	plan_promotions: ['promotion', 'promotions'],
	run_attempts: ['run attempt', 'run attempts'],
	results: ['test result', 'test results'],
	outcomes: ['test outcome', 'test outcomes'],
	assertion_results: ['assertion result', 'assertion results'],
	assertion_corrections: ['assertion correction', 'assertion corrections'],
	findings: ['finding', 'findings'],
	evidence: ['evidence item', 'evidence items'],
	run_gaps: ['run question', 'run questions'],
	journal_entries: ['journal entry', 'journal entries'],
	work_events: ['event', 'events'],
	work_links: ['work link', 'work links'],
	work_event_costs: ['cost record', 'cost records'],
	lease_events: ['lease event', 'lease events'],
	target_requests: ['target request', 'target requests'],
	target_request_corrections: ['target correction', 'target corrections'],
	profiles: ['profile revision', 'profile revisions'],
	instance_edits: ['instance edit', 'instance edits'],
	instance_builds: ['instance build', 'instance builds'],
	instance_retirements: ['instance retirement', 'instance retirements'],
	resources: ['resource revision', 'resource revisions'],
	resource_edits: ['resource edit', 'resource edits'],
	resource_retirements: ['resource retirement', 'resource retirements'],
	record_archives: ['archive entry', 'archive entries'],
	requests: ['request', 'requests'],
	blobs: ['stored file', 'stored files'],
}
const listedRows = new Set(['plan_requests', 'runs', 'explorations', 'instances', 'work', 'leases', 'operations'])
const shownItems = 5

function counted(count, [one, many]) {
	return `${count} ${count === 1 ? one : many}`
}

function workSummary(items) {
	const types = new Map()
	for (const { type } of items) types.set(type, (types.get(type) ?? 0) + 1)
	const split = [...types].map(([type, count]) => `${count} ${type}`).join(', ')
	return `${counted(items.length, ['work item', 'work items'])} (${split})`
}

function deleteSummary(data) {
	const parts = []
	const add = (values, noun) => {
		if (values?.length) parts.push(counted(values.length, noun))
	}
	add(data.plans, ['plan', 'plans'])
	add(data.runs, ['run', 'runs'])
	add(data.explorations, ['exploration', 'explorations'])
	add(data.instances, ['instance', 'instances'])
	for (const [table, noun] of Object.entries(rowNouns))
		if (data.rows?.[table]) parts.push(counted(data.rows[table], noun))
	for (const [table, count] of Object.entries(data.rows ?? {}))
		if (!rowNouns[table] && !listedRows.has(table)) parts.push(`${count} ${table.replaceAll('_', ' ')}`)
	if (data.workItems?.length) parts.push(workSummary(data.workItems))
	add(data.leases, ['lease', 'leases'])
	add(data.files, ['folder', 'folders'])
	return parts.join(', ')
}

function shortened(lines) {
	const shown = lines.slice(0, shownItems)
	if (lines.length > shown.length) shown.push(`and ${lines.length - shown.length} more`)
	return shown
}

function deleteText(data) {
	const parts = [element('p', deleteSummary(data), { class: 'e84-delete__summary', 'data-delete-summary': '' })]
	const section = (label, lines) => {
		if (!lines?.length) return
		const block = element('div', undefined, { 'data-delete-section': label.toLowerCase() })
		block.append(element('strong', label))
		const list = element('ul')
		for (const line of shortened(lines)) list.append(element('li', line))
		block.append(list)
		parts.push(block)
	}
	section('Plans', data.plans)
	section('Runs', data.runs)
	section('Explorations', data.explorations)
	section(
		'Work',
		(data.workItems ?? []).map(({ id, type, subject }) => `…${id.slice(-6)} ${type} ${subject}`)
	)
	return parts
}

function deletePart(name) {
	return deleteDialog.querySelector(`[data-delete-${name}]`)
}

function syncDelete() {
	deletePart('yes').disabled = !deleting?.ready || deletePart('input').value !== deleting.key.id
}

async function openDelete(key, name, after) {
	deleting = { key, name, after, ready: false }
	deletePart('title').textContent = `Delete ${name}?`
	deletePart('text').textContent =
		'Checkmate removes these records and their files for good. This cannot be undone. To keep them, archive instead.'
	deletePart('list').replaceChildren(element('p', 'Reading what the delete removes…'))
	deletePart('error').replaceChildren()
	deletePart('label').textContent = `Type ${key.id} to delete it`
	deletePart('input').value = ''
	deletePart('field').hidden = false
	syncDelete()
	deleteDialog.showModal()
	deletePart('input').focus()
	const { reply, error, holds } = await send('/records/delete', key)
	if (deleting?.key !== key) return
	if (error) return deleteRefused(error, holds)
	deletePart('list').replaceChildren(...deleteText(reply.data ?? {}))
	deleting.ready = true
	syncDelete()
}

function deleteRefused(error, holds) {
	const alert = showRefusal(deletePart('error'), error, holds)
	;(alert.querySelector('a') ?? deletePart('no')).focus()
}

async function confirmDelete() {
	if (!deleting?.ready || deletePart('input').value !== deleting.key.id) return deletePart('input').focus()
	const { key, name, after } = deleting
	deleting.ready = false
	syncDelete()
	const { error, holds } = await send('/records/delete', { ...key, confirm: key.id })
	if (error) {
		deletePart('title').textContent = `Checkmate cannot delete ${name}`
		deletePart('field').hidden = true
		return deleteRefused(error, holds)
	}
	flash({ text: `Deleted ${name}.` })
	location.assign(after)
}

function closeDelete() {
	deleting = null
	deleteDialog.close()
}

function deleteKey(event) {
	if (event.key === 'Escape') closeDelete()
	else if (event.key === 'Enter' && event.target.closest('a')) return event.stopPropagation()
	else if (event.key === 'Enter') {
		if (event.target.closest('[data-delete-no]')) closeDelete()
		else confirmDelete()
	} else return event.stopPropagation()
	event.preventDefault()
	event.stopPropagation()
}

function recordAddress(key) {
	if (key.kind === 'plan') return `/plans/${key.id}`
	if (key.kind === 'target') return `/settings/targets/${key.id}`
	return `/settings/targets/${key.targetId}`
}

async function archive(key, name, archived, after, origin) {
	const { error, holds } = await send('/records/archive', { ...key, archived })
	if (error) {
		const slot = origin.closest('[data-record-host]')?.querySelector('[data-record-status]')
		if (slot) return showRefusal(slot, error, holds).focus()
		deleting = null
		deleteDialog.showModal()
		deletePart('title').textContent = `Checkmate cannot ${archived ? 'archive' : 'restore'} ${name}`
		deletePart('text').textContent = ''
		deletePart('list').replaceChildren()
		deletePart('field').hidden = true
		syncDelete()
		return deleteRefused(error, holds)
	}
	flash(archived ? { text: `Archived ${name}.`, undo: key, name } : { text: `Restored ${name}.` })
	location.assign(archived ? after : recordAddress(key))
}

async function undo() {
	if (!undoing) return
	const { key, name } = undoing
	undoing = null
	undoBox.hidden = true
	await archive(key, name, false, recordAddress(key), undoBox)
}

function act(button) {
	const { recordAction: action, recordKind: kind, recordId: id, recordTarget: targetId } = button.dataset
	const key = { kind, id, ...(targetId ? { targetId } : {}) }
	const name = targetId ? `${targetId}/${id}` : id
	if (action === 'delete') return openDelete(key, name, button.dataset.recordAfter)
	return archive(key, name, action === 'archive', button.dataset.recordAfter, button)
}

function showFlash() {
	let kept = null
	try {
		kept = JSON.parse(window.sessionStorage.getItem(flashKey) ?? 'null')
		window.sessionStorage.removeItem(flashKey)
	} catch {}
	if (!kept) return
	if (!kept.undo) return showToast(kept.text)
	undoing = { key: kept.undo, name: kept.name }
	undoBox.querySelector('[data-undo-text]').textContent = kept.text
	undoBox.hidden = false
}

function typing(target) {
	return target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
}

export function attachRecords() {
	for (const form of document.querySelectorAll('form[data-record]')) before.set(form, readRecord(form))
	showFlash()
	document.addEventListener(
		'keydown',
		(event) => {
			if (deleteDialog?.open) return deleteKey(event)
			if (recordKey(event) || foldKey(event)) {
				event.preventDefault()
				event.stopPropagation()
				return
			}
			if (
				undoing &&
				event.key.toLowerCase() === 'u' &&
				!event.ctrlKey &&
				!event.metaKey &&
				!event.altKey &&
				!typing(event.target)
			) {
				event.preventDefault()
				event.stopPropagation()
				undo()
			}
		},
		true
	)
	document.addEventListener(
		'submit',
		(event) => {
			const form = event.target
			if (form.matches('[data-delete-form]')) {
				event.preventDefault()
				if (event.submitter?.value === 'yes') confirmDelete()
				else closeDelete()
				return
			}
			if (!form.matches('form[data-record]')) return
			event.preventDefault()
			if (!form.dataset.sending) save(form)
		},
		true
	)
	document.addEventListener('click', (event) => {
		const toggle = event.target.closest('[data-fold-toggle]')
		if (toggle) {
			const was = toggleWas ?? toggle.getAttribute('aria-expanded') === 'true'
			toggleWas = null
			return setFold(toggle.closest('[data-fold]'), !was)
		}
		const add = event.target.closest('[data-list-add]')
		if (add) return addItem(add.closest('[data-list]'))
		const remove = event.target.closest('[data-item-remove]')
		if (remove) return removeItem(remove.closest('[data-item]'))
		const move = event.target.closest('[data-item-move]')
		if (move) return moveItem(move.closest('[data-item]'), Number(move.dataset.itemMove))
		const action = event.target.closest('[data-record-action]')
		if (action) return act(action)
		if (event.target.closest('[data-undo-button]')) undo()
	})
	document.addEventListener(
		'pointerdown',
		(event) => {
			const toggle = event.target.closest?.('[data-fold-toggle]')
			toggleWas = toggle ? toggle.getAttribute('aria-expanded') === 'true' : null
		},
		true
	)
	document.addEventListener('focusin', (event) => {
		if (!event.target.closest?.('form[data-record]')) return
		openFolds(event.target)
		if (event.target.matches('[data-list-by-target], [data-list-gather]')) pickList(event.target)
	})
	document.addEventListener('input', (event) => {
		const item = event.target.closest?.('form[data-record] [data-fold]')
		for (let at = item; at; at = at.parentElement.closest('[data-fold]')) itemSummary(at)
	})
	document.addEventListener(
		'invalid',
		(event) => {
			if (event.target.closest?.('[data-fold]')) openFolds(event.target)
		},
		true
	)
	deletePart('input')?.addEventListener('input', syncDelete)
	deleteDialog?.addEventListener('close', () => (deleting = null))
}
