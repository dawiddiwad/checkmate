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
