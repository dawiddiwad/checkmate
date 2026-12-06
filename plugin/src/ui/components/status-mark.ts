import type { Attrs, Html } from '../html.ts'
import { attributes, html, words } from '../html.ts'

export type MarkKind =
	'run' | 'pass' | 'fail' | 'crit' | 'you' | 'triage' | 'approve' | 'question' | 'wait' | 'stop' | 'none'

const statusKinds: Record<string, MarkKind> = {
	running: 'run',
	starting: 'run',
	testing: 'run',
	recording: 'run',
	verifying: 'run',
	following: 'run',
	exploring: 'run',
	run_in_progress: 'run',
	started: 'run',
	passed: 'pass',
	ready: 'pass',
	planned: 'pass',
	tested: 'pass',
	complete: 'pass',
	completed: 'pass',
	approved: 'pass',
	ended: 'pass',
	active: 'pass',
	finalized: 'pass',
	resolved: 'pass',
	answered: 'pass',
	accepted: 'pass',
	accept_assumption: 'pass',
	clarify: 'pass',
	failed: 'fail',
	rejected: 'fail',
	defect: 'fail',
	high: 'fail',
	rejected_operation: 'fail',
	invalid_request: 'fail',
	plan_rejected: 'fail',
	defects_open: 'fail',
	confirmed: 'fail',
	observed: 'fail',
	operational_error: 'fail',
	error: 'fail',
	critical: 'crit',
	blocking: 'you',
	needs_decision: 'you',
	needs_answers: 'you',
	needs_approval: 'you',
	awaits_acceptance: 'you',
	ready_to_promote: 'you',
	paused: 'you',
	needs_triage: 'triage',
	potential_issue: 'triage',
	suspected: 'triage',
	unresolved: 'triage',
	inconclusive: 'triage',
	open: 'question',
	non_blocking: 'question',
	waiting: 'wait',
	requested: 'wait',
	given: 'wait',
	pending: 'wait',
	needs_revision: 'wait',
	needs_build: 'wait',
	needs_plan: 'wait',
	ready_to_test: 'question',
	ready_to_run: 'question',
	needs_retest: 'question',
	stopped: 'stop',
	interrupted: 'stop',
	not_run: 'none',
	partial: 'none',
	medium: 'none',
	queued: 'none',
	blocked: 'none',
	deferred: 'none',
	uncovered: 'none',
	not_executed: 'none',
	not_required: 'none',
	retired: 'none',
	not_needed: 'none',
	low: 'none',
	skipped: 'none',
	not_in_level: 'none',
	nothing_to_run: 'none',
	not_applicable: 'none',
	not_checked: 'none',
	defer: 'none',
}

const labels: Record<string, string> = {
	given: 'Given to the session',
}

function sentence(state: string) {
	const text = words(state)
	return text.charAt(0).toUpperCase() + text.slice(1)
}

export function markKindOf(state: string | null): MarkKind {
	return (state && statusKinds[state]) || 'none'
}

const markNames: Record<MarkKind, string> = {
	run: 'testing',
	pass: 'accepted',
	fail: 'failed',
	crit: 'critical',
	you: 'blocks',
	triage: 'triage',
	approve: 'approve',
	question: 'question',
	wait: 'waiting',
	stop: 'stopped',
	none: 'notrun',
}

export function markGlyph(kind: MarkKind) {
	return html`<span class="e84-mark e84-mark--${markNames[kind]}" aria-hidden="true"></span>`
}

function status(kind: MarkKind, label: Html | string | number, attrs: Attrs) {
	return html`<span class="e84-status" data-kind="${kind}" ${attributes(attrs)}
		>${markGlyph(kind)}<span class="e84-mark__word">${label}</span></span
	>`
}

export function statusMark({ state, label = labels[state] ?? sentence(state) }: { state: string; label?: string }) {
	return status(markKindOf(state), label, { 'data-status': state })
}

// The state of something that no longer waits, as a plain word: a resolved gap keeps its severity.
export function settledWord({ state }: { state: string }) {
	return html`<span class="e84-word" data-status="${state}">${sentence(state)}</span>`
}

export function statusWord({ state, label }: { state: string; label: Html | string }) {
	return status(markKindOf(state), label, { title: words(state) })
}

const countOrder = ['passed', 'failed', 'inconclusive', 'error', 'blocked', 'not_run'] as const

export function statusCounts({ counts }: { counts: Record<string, number> }) {
	const shown = countOrder.filter((key) => counts[key])
	if (!shown.length) return html`<span class="e84-muted">no outcomes yet</span>`
	return html`<span class="e84-counts"
		>${shown.map((key) =>
			status(markKindOf(key), html`${counts[key]}<span class="e84-sr"> ${words(key)}</span>`, {
				title: `${counts[key]} ${words(key)}`,
			})
		)}</span
	>`
}

const wordKinds: Record<string, MarkKind> = {
	testing: 'run',
	running: 'run',
	given: 'run',
	fixing: 'run',
	custom: 'run',
	blocks: 'you',
	asks: 'you',
	paused: 'you',
	uncertain: 'you',
	approval: 'approve',
	finding: 'triage',
	passed: 'pass',
	answered: 'pass',
	finished: 'pass',
	fixed: 'pass',
	allowed: 'pass',
	failed: 'fail',
	invalid: 'fail',
	high: 'fail',
	denied: 'fail',
	critical: 'crit',
	question: 'question',
	waiting: 'wait',
	taken: 'wait',
	gap: 'question',
	not_started: 'none',
	not_tested: 'none',
	low: 'none',
	medium: 'none',
	deferred: 'stop',
	rejected: 'stop',
	closed: 'stop',
	not_running: 'stop',
}

const plainWords = ['cost', 'elapsed', 'phase', 'rule', 'stored', 'build_state', 'built-in']

export type WordMark = {
	state: string
	label: Html | string
	title?: string
	attrs?: Attrs
}

export function wordMark({ state, label, title, attrs }: WordMark) {
	if (plainWords.includes(state))
		return html`<span class="e84-word" ${attributes({ title, ...attrs })}>${label}</span>`
	return status(wordKinds[state] ?? 'question', label, { title, ...attrs })
}

export const statusStates = Object.keys(statusKinds)
export const wordStates = [...Object.keys(wordKinds), ...plainWords]
