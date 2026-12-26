function revision(reply) {
	return Number(reply.match(/^### Snapshot r(\d+)$/m)?.[1])
}

function unique(text, pattern) {
	const matches = [...text.matchAll(pattern)]
	if (matches.length === 1) return matches[0]
}

function ref(text, name) {
	const role = name === 'Coupon' ? 'textbox' : 'button'
	return unique(text, new RegExp('^ *- ' + role + ' "' + name + '" .*?\\[ref=(e[0-9]+)\\]', 'gm'))?.[1]
}

function read(text, name) {
	if (name === 'Publish') return /\bDraft\b/.test(text) ? 'present' : 'absent'
	if (name === 'Coupon') return unique(text, /^ *- textbox "Coupon" .*?\[ref=e\d+\]: (.*)$/gm)?.[1]
	const total = unique(text, /^ *- heading "Total (\d+)" /gm)
	if (total) return Number(total[1])
}

function delta(reply, previous, url, name, next) {
	if (name === 'Publish' || name === 'Refresh') return
	if (!reply.includes('\n- Page URL: ' + url + '\n') || /^### (Error|Modal state|Open tabs)/m.test(reply)) return
	const match = reply.match(/^### Snapshot changes since r(\d+)\n```diff\n([\s\S]+?)\n```$/m)
	if (!match || Number(match[1]) !== previous || !(revision(reply) > previous)) return
	const added = match[2]
		.split('\n')
		.filter((line) => line.startsWith('+ '))
		.map((line) => line.slice(2))
		.join('\n')
	if (read(added, name) === undefined || (next && !ref(added, next))) return
	return added
}

export { revision, ref, read, delta }
