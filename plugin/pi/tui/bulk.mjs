const plural = (count, noun) => `${count} ${noun}${count === 1 ? '' : 's'}`
const claimOf = (pick) => pick.split(':').slice(2).join(':')

function picked(picks, ...kinds) {
	return [...picks].filter((pick) => kinds.some((kind) => pick.startsWith(`${kind}:`)))
}

export function bulkActions(picks) {
	const findings = picked(picks, 'claim').length
	const questions = picked(picks, 'question', 'gap').length
	const defects = picked(picks, 'defect').length
	const requests = picked(picks, 'permission').length
	return [
		findings && { action: 'accept', label: `Accept ${plural(findings, 'finding')} as defects` },
		questions && { action: 'right', label: `${plural(questions, 'question')} right as built` },
		questions && { action: 'defer', label: `Defer ${plural(questions, 'question')}` },
		defects && { action: 'fix', label: `Request a fix of ${plural(defects, 'defect')}` },
		defects && { action: 'copy', label: `Copy ${plural(defects, 'defect')} for the developer` },
		requests && { action: 'allow', label: `Allow once (${requests})` },
		requests && { action: 'deny', label: `Deny… (${requests})` },
		{ action: 'clear', label: 'Clear the selection' },
	].filter(Boolean)
}

export function defectsAddress(plan, claims) {
	const query = claims.map((claim) => `claim=${encodeURIComponent(claim)}`).join('&')
	return `/plans/${encodeURIComponent(plan)}/defects.txt?${query}`
}

export function bulkCopy(picks, plan) {
	const claims = picked(picks, 'defect').map(claimOf)
	return { address: defectsAddress(plan, claims), count: plural(claims.length, 'defect') }
}

export function bulkRequest(action, picks, plan) {
	const findings = picked(picks, 'claim')
	const questions = picked(picks, 'question', 'gap')
	const defects = picked(picks, 'defect')
	const requests = picked(picks, 'permission')
	const count = plural(requests.length, 'request')
	const picksOf = (keys) => keys.map((key) => ['pick', key])
	const bulk = (keys, fields) => ({ path: '/bulk', fields: [['confirmed', '1'], ...fields, ...picksOf(keys)] })
	return {
		accept: {
			ask: { title: 'Accept as defects', text: `Accept ${plural(findings.length, 'finding')} as defects?` },
			...bulk(findings, [
				['what', 'claims'],
				['verdict', 'approved'],
			]),
		},
		right: {
			ask: {
				title: 'Right as built',
				text: `Record ${plural(questions.length, 'question')} as right as built?`,
			},
			...bulk(questions, [
				['what', 'questions'],
				['kind', 'accept_assumption'],
				['value', 'Right as built.'],
			]),
		},
		defer: {
			ask: { title: 'Defer', text: `Defer ${plural(questions.length, 'question')}?` },
			...bulk(questions, [
				['what', 'questions'],
				['kind', 'defer'],
			]),
		},
		fix: {
			ask: { title: 'Request fix', text: `Request a Factory fix of ${plural(defects.length, 'defect')}?` },
			path: `/plans/${plan}/handoff`,
			fields: defects.map((key) => ['claim', claimOf(key)]),
		},
		allow: {
			ask: {
				title: 'Allow once',
				text: `Allow ${count} once? Each replicant gets yes for its own call. Checkmate stores no rule.`,
				yes: `Allow once (${requests.length})`,
			},
			path: '/permissions/bulk',
			fields: [['decision', 'allow'], ...picksOf(requests)],
			reason: true,
		},
		deny: {
			ask: {
				title: 'Deny',
				text: `Deny ${count}? Each replicant gets your reason.`,
				field: 'Reason for the replicants',
				yes: `Deny (${requests.length})`,
			},
			path: '/permissions/bulk',
			fields: [['decision', 'deny'], ...picksOf(requests)],
			reason: true,
		},
	}[action]
}
