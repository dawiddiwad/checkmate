import type { Store } from '../plugin/src/store.ts'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { completed, saveBlob, write } from '../plugin/src/store.ts'
import { addEvent, explorationWork, openExploration, workFolder } from '../plugin/src/explorations.ts'
import { explorationRow, logEntries } from '../plugin/src/journal.ts'
import { addEvent as addWorkEvent, insertWork, loadWork, takeWork } from '../plugin/src/work.ts'

type Step = { step: string; explorer?: string; status?: string; detail?: Record<string, unknown> }

export const launch = { level: 'smoke', explorers: 2, model: 'host-model', modelFrom: 'host', verifier: false }

export function event(store: Store, explorationId: string, item: Step) {
	if (item.step === 'start') return startTest(store, explorationId, item.detail ?? launch)
	write(
		store,
		{ actor: 'checkmate', command: `explore ${item.step}`, subject: explorationId, input: item },
		(id, at) => {
			addEvent(
				store,
				explorationId,
				{
					step: item.step,
					explorer: item.explorer ?? null,
					status: item.status ?? 'started',
					detail: item.detail ?? {},
				},
				id,
				at
			)
			return { reply: completed(explorationId), subjects: [`exploration:${explorationId}`] }
		}
	)
}

export function entries(store: Store, explorationId: string, explorer: string, list: unknown[]) {
	logEntries(store, `qa:${explorer}`, { explorationId, entries: list })
}

export function files(
	store: Store,
	explorationId: string,
	explorer: string,
	phase: string,
	texts: Record<string, string>
) {
	const input = { explorer, phase, files: Object.keys(texts) }
	write(store, { actor: 'checkmate', command: 'explore files', subject: explorationId, input }, (id, at) => {
		const saved = Object.entries(texts).map(([name, text]) => ({ name, ...saveBlob(store, Buffer.from(text)) }))
		addEvent(
			store,
			explorationId,
			{ step: 'files', explorer, status: 'completed', detail: { phase, files: saved } },
			id,
			at
		)
		return { reply: completed(explorationId), subjects: [`exploration:${explorationId}`] }
	})
}

export function report(store: Store, explorationId: string, explorer: string, text: string) {
	files(store, explorationId, explorer, 'test', { 'report.md': text })
}

export function keptWork(store: Store, explorationId: string) {
	mkdirSync(join(store.workspace, workFolder(explorationId)), { recursive: true })
}

// The start of an exploration, as explore start writes it: its qa.explore work is requested with the start
// event, and a person holds the claim, so the exploration reads as testing and no runner starts.
function startTest(store: Store, explorationId: string, detail: Record<string, unknown>) {
	const row = explorationRow(store, explorationId)
	const input = { explorationId }
	const started = write(
		store,
		{ actor: 'checkmate', command: 'explore start', subject: row.plan_id, input },
		(id, at, who) => {
			const { workId } = insertWork(store, id, at, who, {
				type: 'qa.explore',
				subject: row.plan_id,
				input: {
					explorationId,
					build: row.build,
					instance: row.instance_id,
					level: launch.level,
					testers: launch.explorers,
				},
				dedupeKey: `qa.explore:${explorationId}`,
				deadlineSeconds: null,
				attempts: 1,
			}).body
			addEvent(store, explorationId, { step: 'start', explorer: null, status: 'started', detail }, id, at, workId)
			return { reply: completed(explorationId, { workId }), subjects: [`exploration:${explorationId}`] }
		}
	)
	takeWork(store, 'checkmate', { workId: started.data.workId as string })
}

// An exploration that a test runs, with a live supervisor.
export function openTest(store: Store, planId: string, explorationId: string, build: string, instance?: string) {
	openExploration(store, 'checkmate', { planId, build, explorationId, ...(instance ? { instance } : {}) })
	startTest(store, explorationId, launch)
	event(store, explorationId, { step: 'supervisor', detail: { pid: process.pid } })
}

export function launched(store: Store, explorationId: string, explorer: string) {
	event(store, explorationId, { step: 'launch', explorer, detail: { session: `session-${explorer}` } })
}

export function ended(store: Store, explorationId: string, explorer: string, list: unknown[]) {
	event(store, explorationId, {
		step: 'end',
		explorer,
		status: 'completed',
		detail: { session: `session-${explorer}` },
	})
	if (list.length) entries(store, explorationId, explorer, list)
	event(store, explorationId, {
		step: 'record',
		explorer,
		status: 'completed',
		detail: { session: `session-${explorer}`, saved: list.length },
	})
}

// The end of an exploration ends its work in the same write, as the finish or the failure of the work does.
export function done(store: Store, explorationId: string, status = 'completed', detail: Record<string, unknown> = {}) {
	const input = { explorationId, status }
	write(store, { actor: 'checkmate', command: 'explore done', subject: explorationId, input }, (id, at) => {
		const workId = explorationWork(store, explorationId)!
		addEvent(store, explorationId, { step: 'done', explorer: null, status, detail }, id, at)
		const { events, state } = loadWork(store, workId, new Date(at))
		const claim = state.claim
		if (claim) {
			const { tokenSha256 } = events.findLast((item) => item.step === 'claimed')!.detail
			const step = status === 'completed' ? 'result' : 'failed'
			const end =
				step === 'result'
					? { claim: claim.attempt, tokenSha256, reply: {}, completed: {} }
					: {
							claim: claim.attempt,
							tokenSha256,
							cause: 'agent_unavailable',
							reasons: ['The test seeds a failed end.'],
						}
			addWorkEvent(store, workId, { step, who: claim.consumer, detail: end }, id, at)
		}
		return { reply: completed(explorationId), subjects: [`exploration:${explorationId}`] }
	})
}

export const coupon = { kind: 'question', id: 'Q1', question: 'Can a coupon apply to a sale item?' }
export const stacks = {
	kind: 'defect',
	id: 'D1',
	title: 'Two coupons stack',
	severity: 'high',
	expected: 'One coupon applies.',
	actual: 'Both coupons apply.',
	suspected: true,
}
