import type { Store } from '../../store.ts'
import type { Claim } from '../../journal.ts'
import { explorationReport } from '../../explorers.ts'
import type { Permission } from '../../permissions.ts'
import { explorationEvents, explorationWork } from '../../explorations.ts'
import type { LeaseBoard } from '../../leases.ts'
import { leaseBoard, leasesSubject } from '../../leases.ts'
import { explorationPermissions, permissionRules } from '../../permissions.ts'
import { defaultBuild } from '../../modes.ts'
import { claimEvidence, entryEvidence, explorationLive, inbox, planExplorations } from '../../views.ts'
import type { InstanceChoice } from '../actions.ts'
import type { Run } from '../activity.ts'
import type { EvidenceFile } from '../evidence.ts'
import type { FormState } from '../forms.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import {
	instanceChoice,
	stopButton,
	stopDialog,
	stopOption,
	stopTesterDialog,
	testAgainOption,
	testButton,
	testDialog,
	testerStopOption,
} from '../actions.ts'
import { failureOf, modemLines, phases, runsOf } from '../activity.ts'
import { formButton } from '../components/button.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { emptyLine } from '../components/empty-state.ts'
import { evidenceLinkRow, evidenceList } from '../components/evidence-viewer.ts'
import { facts } from '../components/facts.ts'
import { frame } from '../components/frame.ts'
import { optionsBox } from '../components/list-row.ts'
import { meter, testerCard, timeline } from '../components/tester-card.ts'
import { downloadMenu } from '../components/menu.ts'
import { notice } from '../components/notice.ts'
import { crumbBar, heading } from '../components/page-heading.ts'
import { markGlyph, markKindOf, settledWord, statusMark, statusWord, wordMark } from '../components/status-mark.ts'
import { textFile } from '../evidence.ts'
import {
	actorField,
	emptyState,
	gapPanel,
	heldNotice,
	hidden,
	keptText,
	messages,
	rationaleField,
	recordPanel,
} from '../forms.ts'
import { ago, asList, costText, duration, html, join, plural, time, words } from '../html.ts'
import {
	askingPill,
	asksFor,
	permissionHistory,
	requestHref,
	rowOptions,
	rulesLines,
	waitsFor,
} from '../permissions.ts'
import { navigator, reviewOf } from '../review.ts'
import { keysFrame, modemFrame } from './activity.ts'

type Live = ReturnType<typeof explorationLive>
type Question = Live['questions'][number]
type Listed = ReturnType<typeof planExplorations>[number]

function claimRow(planId: string, claim: Claim) {
	const key = encodeURIComponent(`c:${claim.id}`)
	return tableRow({
		cells: [
			html`<a href="/plans/${planId}?view=all&amp;item=${key}">${claim.id}</a>`,
			statusMark({ state: claim.state }),
			statusMark({ state: claim.severity }),
			claim.actors.join(', '),
			html`${claim.title}${claim.reason ? html`<p class="e84-field__help">${claim.reason}</p>` : ''}`,
		],
		attrs: {
			id: claim.id,
			'data-key': `claim:${claim.id}`,
			'data-row': true,
			'data-label': claim.id,
			'data-href': `/plans/${planId}?view=all&item=${key}`,
		},
	})
}

export function claimsTable(planId: string, claims: Claim[]) {
	if (!claims.length)
		return html`<p class="e84-empty e84-empty--line">
			No claim. Claims show here when an explorer reports a defect.
		</p>`
	return dataTable({
		columns: ['Claim', 'State', 'Severity', 'Reporters', 'Title'],
		rows: claims.map((claim) => claimRow(planId, claim)),
		scroll: true,
	})
}

function linkRow({
	key,
	href,
	id,
	title,
	end,
	row = false,
}: {
	key: string
	href: string
	id: string
	title: Html
	end: Html
	row?: boolean
}) {
	return html`<li data-key="${key}">
		<a class="e84-links__row" href="${href}" ${row ? html`data-row data-label="${id}" data-href="${href}"` : ''}
			><span class="e84-links__id">${id}</span><span class="e84-links__title">${title}</span
			><span class="e84-links__end">${end}</span></a
		>
	</li>`
}

function claimLinks(planId: string, claims: Claim[]) {
	if (!claims.length)
		return html`<p class="e84-empty e84-empty--line">
			No claim. Claims show here when an explorer reports a defect.
		</p>`
	return html`<ul class="e84-links">
		${claims.map((claim) =>
			linkRow({
				key: `claim:${claim.id}`,
				href: `/plans/${planId}?view=all&item=${encodeURIComponent(`c:${claim.id}`)}`,
				id: claim.id,
				title: html`${claim.title}${claim.reason ? html`<span class="e84-field__help"> ${claim.reason}</span>` : ''}`,
				end: html`${statusMark({ state: claim.severity })} ${statusMark({ state: claim.state })}`,
			})
		)}
	</ul>`
}

export function questionsList(planId: string, questions: Question[]) {
	if (!questions.length)
		return html`<p class="e84-empty e84-empty--line">
			No question. Questions show here when an explorer asks one.
		</p>`
	return html`<ul class="e84-links">
		${questions.map((question) =>
			linkRow({
				key: `question:${question.id}`,
				row: true,
				href: `/plans/${planId}?view=all&item=${encodeURIComponent(`q:${question.id}`)}`,
				id: question.id,
				title: html`${question.question}`,
				end: html`${question.blocking ? html`${question.answer === null ? statusMark({ state: 'blocking' }) : settledWord({ state: 'blocking' })} ` : ''}${statusMark({ state: question.answer === null ? 'open' : 'answered' })}`,
			})
		)}
	</ul>`
}

export function claimEvidenceFiles(store: Store, planId: string, claim: Claim): EvidenceFile[] {
	return claim.evidence.map((item, index) => {
		if ('text' in item) return textFile('What the replicant saw', item.text)
		const href = `/explorations/${claim.explorationId}/claims/${claim.id}/evidence/${index}`
		const file = claimEvidence(store, planId, claim.id, index)
		return { name: file.name, mediaType: file.mediaType, size: file.size, href, bytes: () => file.bytes }
	})
}

export function claimEvidenceList(store: Store, planId: string, claim: Claim) {
	return evidenceList({
		files: claimEvidenceFiles(store, planId, claim),
		supports: `${claim.id} ${claim.actual}`,
		none: 'The replicant gave no evidence.',
	})
}

function dataLine(reason: string | null, data: string[]) {
	return html`${reason ?? 'No reason is recorded.'}
	${
		data.length
			? html` Its data:
				${join(
					data.map((path) => html`<code>${path}</code>`),
					', '
				)}.`
			: ''
	}`
}

function endedLine(item: Listed) {
	if (item.state === 'stopped')
		return html`<strong>Exploration ${item.explorationId} was stopped.</strong> ${item.reason ?? ''}`
	if (item.state === 'interrupted')
		return html`<strong
			>The run ${item.explorationId} was interrupted: the supervisor stopped before the end.</strong
		>`
	const failure = failureOf(item.reason, item.hint, [])
	return html`<strong>${failure.cause}</strong> ${failure.next}`
}

export function explorationBanners(explorations: Listed[]) {
	const running = explorations.filter((item) => item.running)
	const last = explorations.at(-1)
	return html`${running.map((item) =>
		notice({
			kind: item.paused ? 'warn' : 'info',
			content: html`<span data-key="running:${item.explorationId}"
				>${item.paused ? html`<strong>Exploration ${item.explorationId} is paused: ${item.paused}</strong> It waits on the oracle in the Claude Code session.` : html`Exploration ${item.explorationId} is running.`}
				<a href="/explorations/${item.explorationId}">Open the live view</a>. Its claims and questions show here
				when it is completed.</span
			>`,
		})
	)}
	${
		last && (last.state === 'failed' || last.state === 'stopped' || last.state === 'interrupted')
			? notice({
					kind: 'fail',
					content: html`<span data-key="failed:${last.explorationId}"
						>${endedLine(last)} ${dataLine('', last.data)}
						<a href="/explorations/${last.explorationId}">Open ${last.explorationId}</a></span
					>`,
				})
			: ''
	}`
}

export function explorationsTable(explorations: Listed[]) {
	if (!explorations.length)
		return html`<p class="e84-empty e84-empty--line">
			No exploration yet. Start one with <code>checkmate test</code>.
		</p>`
	return dataTable({
		columns: ['Exploration', 'State', 'Build', 'Instance', 'Level', 'Started', 'Cost'],
		rows: [...explorations].reverse().map((item) =>
			tableRow({
				cells: [
					html`<a href="/explorations/${item.explorationId}">${item.explorationId}</a>`,
					html`${statusMark({ state: item.state })}
					${item.reason !== null ? html`<p class="e84-field__help">${dataLine(item.reason, item.data)}</p>` : ''}
					${
						item.follow === 'failed' || item.follow === 'stopped' || item.follow === 'interrupted'
							? html`<p class="e84-field__help">
									Follow-up ${item.follow}: ${dataLine(item.followReason, item.data)}
								</p>`
							: ''
					}`,
					{ content: item.build, attrs: { class: 'e84-nowrap' } },
					{ content: item.instanceId, attrs: { class: 'e84-nowrap' } },
					html`${item.level ?? html`<span class="e84-muted">none</span>`}${
						item.explorers === null
							? ''
							: html` <span class="e84-muted">· ${plural(item.explorers, 'explorer')}</span>`
					}`,
					{ content: time(item.startedAt), attrs: { class: 'e84-muted' } },
					{
						content: costText(item.costUsd, item.costPartial),
						attrs: { class: 'e84-num', title: 'Reported exploration cost' },
					},
				],
				attrs: {
					'data-key': `exploration:${item.explorationId}`,
					'data-row': true,
					'data-label': item.explorationId,
					'data-href': `/explorations/${item.explorationId}`,
				},
			})
		),
		scroll: true,
	})
}

type LiveExplorer = Live['explorers'][number]
type Found = Live['found'][number]

const none = html`<span class="e84-muted">–</span>`

function explorerState(item: LiveExplorer) {
	return item.state ? statusMark({ state: item.state }) : statusMark({ state: 'pending', label: 'not started' })
}

function inState(item: LiveExplorer) {
	if (item.elapsedMs === null) return ''
	if (item.pausedAt)
		return html`<span
			>paused for
			<span data-since="${item.pausedAt}">${duration(Date.now() - Date.parse(item.pausedAt))}</span></span
		>`
	const live = item.startedAt && (item.state === 'running' || item.state === 'given')
	return live
		? html`<span data-since="${item.startedAt}">${duration(item.elapsedMs)}</span>`
		: html`<span>${duration(item.elapsedMs)}</span>`
}

function explorationHref(explorationId: string, key: string | null) {
	return key && key !== 'summary'
		? `/explorations/${explorationId}?item=${encodeURIComponent(key)}`
		: `/explorations/${explorationId}`
}

function stoppedLine(store: Store, live: Live) {
	const stop = explorationEvents(store, live.explorationId).findLast(
		(item) => item.step === 'stop' && item.explorer === null
	)
	const reason = typeof stop?.detail.reason === 'string' ? stop.detail.reason : ''
	return html`<strong>Stopped by ${String(stop?.detail.actor ?? 'someone')}</strong
		>${reason ? html`: ${reason}` : ''}`
}

function workNote(live: Live) {
	const folder = live.data.find((path) => path.startsWith('.checkmate/work/'))
	return folder ? html` Reports that were not recorded stay in the work folder <code>${folder}</code>.` : html``
}

function failedLine(run: Run, live: Live) {
	if (!run.failure) return html`<strong>${run.outcome}</strong>`
	return html`<strong>${run.failure.cause}</strong> ${run.failure.next}
		${run.failure.detail ? html`<span class="e84-field__help">${run.failure.detail}</span>` : ''}
		${dataLine('', live.data)}`
}

function strayLines(live: Live) {
	return live.explorers
		.filter((item) => item.stray.length)
		.map(
			(item) =>
				html`<p class="e84-field__help" data-key="stray-${item.explorer}">
					Workspace entries appeared outside the work folder during replicant ${item.explorer}’s turns:
					<code>${item.stray.join(', ')}</code>. Checkmate did not touch them.
				</p>`
		)
}

type LeaseWait = LeaseBoard['waiting'][number]

function leaseWaitOf(store: Store, explorationId: string) {
	const workId = explorationWork(store, explorationId)
	if (!workId) return null
	return leaseBoard(store).waiting.find((item) => item.workId === workId) ?? null
}

function stateLine(store: Store, live: Live, run: Run, leaseWait: LeaseWait | null) {
	if (live.stuck.length)
		return notice({
			kind: 'fail',
			content: html`<span data-key="stop-stuck"
				><strong
					>Stopped, but ${live.stuck.length === 1 ? 'process' : 'processes'} ${live.stuck.join(', ')}
					${live.stuck.length === 1 ? 'is' : 'are'} still alive.</strong
				>
				End ${live.stuck.length === 1 ? 'it' : 'them'} by hand.</span
			>`,
		})
	if (live.stopping)
		return notice({
			kind: 'info',
			content: html`<span data-key="stopping"
				><strong>Stopping ${live.explorationId}…</strong> The replicants end now. This page shows the result
				when they have ended.</span
			>`,
		})
	if (live.running && live.paused)
		return notice({
			kind: 'warn',
			content: html`<span data-key="paused"
				><strong>Paused: ${live.paused}</strong> It waits for you in the Claude Code session.</span
			>`,
		})
	if (live.running && live.path === 'session')
		return notice({
			kind: 'info',
			content: html`<span data-key="session-owned"
				><strong>Exploration ${live.explorationId} runs in the session that started it.</strong> Checkmate
				starts no process for it. When this page does not change, ask that session to continue the test:
				<code>checkmate explore next ${live.explorationId}</code>. You can also stop the test here.</span
			>`,
		})
	if (live.running && leaseWait)
		return notice({
			kind: 'info',
			content: html`<span data-key="lease-wait"
				><strong>Waits for a lease.</strong> ${leaseWait.waitsFor[0] ?? ''} Testing starts when
				<a href="/work/${leaseWait.workId}">work ${leaseWait.workId}</a> gets it.</span
			>`,
		})
	if (live.running)
		return notice({
			kind: 'info',
			content: html`Exploration ${live.explorationId} is running. Phase: ${run.phase ?? live.phase}. This page
			updates by itself.`,
		})
	if (live.state === 'failed')
		return notice({ kind: 'fail', content: html`<span data-key="run-ended">${failedLine(run, live)}</span>` })
	if (live.state === 'stopped')
		return notice({
			kind: 'fail',
			content: html`<span data-key="run-ended">${stoppedLine(store, live)}.${workNote(live)}</span>`,
		})
	if (live.state === 'interrupted')
		return notice({
			kind: 'fail',
			content: html`<span data-key="run-ended"
				><strong>The run was interrupted: the supervisor stopped before the end.</strong>${workNote(live)}
				${dataLine(
					null,
					live.data.filter((path) => !path.startsWith('.checkmate/work/'))
				)}</span
			>`,
		})
	if (live.follow === 'failed' || live.follow === 'stopped' || live.follow === 'interrupted')
		return notice({
			kind: 'fail',
			content: html`<span data-key="follow-failed"
				><strong
					>The follow-up of ${live.explorationId}
					${live.follow === 'interrupted' ? 'was interrupted' : live.follow}.</strong
				>
				${dataLine(live.followReason, live.data)} The claims and questions of the exploration stay valid.</span
			>`,
		})
	if (live.state === 'open')
		return notice({
			kind: 'info',
			content: html`Exploration ${live.explorationId} is open. It has no test. Its entries come from
				<code>checkmate explore log ${live.explorationId}</code>.`,
		})
	return ''
}

function rawCount(live: Live, explorer: string) {
	return live.unmerged.filter((entry) => entry.explorer === explorer).length
}

function testerState(live: Live, item: LiveExplorer) {
	if (live.running && live.paused && (item.state === 'running' || item.state === 'given'))
		return wordMark({ state: 'paused', label: 'Paused' })
	if (!item.state) return wordMark({ state: 'not_started', label: 'Not started' })
	const look: Record<string, string> = {
		given: 'given',
		running: 'running',
		ended: 'finished',
		completed: 'finished',
		failed: 'failed',
		operational_error: 'failed',
	}
	const label: Record<string, string> = {
		given: 'Given to the session',
		running: 'Running',
		ended: 'Finished',
		completed: 'Finished',
		failed: 'Failed',
		operational_error: 'Failed',
		interrupted: 'Interrupted',
		stopping: 'Stopping…',
		stopped: 'Stopped',
	}
	return wordMark({
		state: look[item.state] ?? 'not_running',
		label: label[item.state] ?? item.state,
	})
}

function testerLine(item: LiveExplorer) {
	if (['failed', 'operational_error'].includes(item.state ?? '') && typeof item.reason === 'string')
		return item.reason
	const busy = item.state === 'running' || item.state === 'given'
	if (item.activity && item.activityAt)
		return html`${item.activity} · <span class="e84-muted">${ago(item.activityAt)}</span>`
	if (item.activity) return item.activity
	if (!busy) return 'No activity line in the record.'
	if (item.turn === 'study') return 'In its study turn. The first activity line comes when the turn ends.'
	return `In its ${item.turn ?? 'test'} turn. No activity line yet.`
}

function stepAsks(open: Permission[]) {
	return open
		.filter((item) => !item.tester)
		.map(
			(item) =>
				html`<p class="e84-field__help" data-key="step-asks-${item.id}">
					<a href="${requestHref(item, null)}">Step ${item.who} asks to ${asksFor(item)}</a>
				</p>`
		)
}

function historyFrom(explorationId: string, params: URLSearchParams) {
	const page = params.get('requests')
	return page
		? `/explorations/${explorationId}?requests=${encodeURIComponent(page)}`
		: `/explorations/${explorationId}`
}

function stoppableTester(live: Live, item: LiveExplorer) {
	return live.running && live.state !== 'following' && live.path !== 'session' && item.state === 'running'
}

const testerTurns = ['study', 'test']

function turnsDone(item: LiveExplorer) {
	if (['ended', 'completed'].includes(item.state ?? '')) return testerTurns.length
	return Math.max(0, testerTurns.indexOf(item.turn ?? ''))
}

function testerStats(live: Live, item: LiveExplorer) {
	const raw = rawCount(live, item.explorer)
	const turns = testerTurns.includes(item.turn ?? '')
		? [
				html`turns ${meter({ done: turnsDone(item), total: testerTurns.length })} ${turnsDone(item)} of
				${testerTurns.length}`,
			]
		: []
	return [...turns, `cost ${costText(item.costUsd, item.costPartial)}${raw ? ` · ${raw} not merged` : ''}`]
}

function testerPhase(item: LiveExplorer) {
	const spent = inState(item)
	if (!item.turn) return spent || '—'
	return spent ? html`${item.turn} · ${spent}` : item.turn
}

const stepStates: Record<string, string> = {
	running: 'e84-phase--now',
	completed: 'e84-phase--done',
	pending: 'e84-phase--todo',
}

function phaseRow(live: Live, row: Live['phases'][number], index: number) {
	return {
		id: `phase-${index}`,
		key: `phase:${row.phase}`,
		href: explorationHref(live.explorationId, `phase:${row.phase}`),
		label: row.phase,
		mark: markGlyph(markKindOf(row.state)),
		text: row.reason ?? phaseNote(row.state),
		meta: words(row.state),
		current: row.state === 'running',
		dim: markKindOf(row.state) === 'none',
	}
}

function sessionRow(item: Listed) {
	return tableRow({
		attrs: {
			class: item.state === 'completed' ? 'e84-tr--dim' : null,
			'data-row': true,
			'data-key': `exploration:${item.explorationId}`,
			'data-href': `/explorations/${item.explorationId}`,
			'data-label': item.explorationId,
		},
		cells: [
			{
				content: html`<a href="/explorations/${item.explorationId}">${item.explorationId}</a>`,
				attrs: { class: 'e84-nowrap' },
			},
			statusMark({ state: item.running && item.paused ? 'paused' : item.state }),
			html`Build <code>${item.build}</code> on
				<code>${item.instanceId}</code>${item.reason ? `: ${item.reason}` : ''}`,
			{ content: time(item.startedAt), attrs: { class: 'e84-muted e84-nowrap' } },
		],
	})
}

function explorationList(context: Context, live: Live, others: Listed[], asking: Map<string, Permission>) {
	const here = `/explorations/${live.explorationId}`
	const explorers = live.explorers.map((item, index) => {
		const asked = asking.get(item.explorer)
		const from = `${here}?at=${encodeURIComponent(`explorer:${item.explorer}`)}`
		return testerCard({
			id: `tester-${index}`,
			key: `explorer:${item.explorer}`,
			href: asked ? requestHref(asked, from) : explorationHref(live.explorationId, `explorer:${item.explorer}`),
			label: item.explorer,
			mark: asked ? askingPill() : testerState(live, item),
			phase: testerPhase(item),
			line: asked ? html`Asks to ${asksFor(asked)} · ${waitsFor(asked)}` : testerLine(item),
			stats: testerStats(live, item),
			options: asked
				? rowOptions(context, asked, from)
				: stoppableTester(live, item)
					? optionsBox([testerStopOption(live.explorationId, item.explorer, 1)])
					: '',
			done: ['ended', 'completed'].includes(item.state ?? ''),
			waitsOnYou: Boolean(asked),
			attrs: { 'data-ask': asked ? `${asked.askerId}/${asked.id}` : null },
		})
	})
	const steps = timeline({
		label: 'After the replicants',
		events: live.phases.map((row, index) => phaseRow(live, row, index)),
	})
	const sessions = dataTable({
		columns: ['Session', 'State', 'Build and instance', 'Started'],
		rows: others.map(sessionRow),
		scroll: true,
	})
	return html`<section class="e84-sec" aria-labelledby="testers-h">
			<h2 class="e84-section" id="testers-h">
				${live.running ? 'Replicants now' : 'Replicants'}<b>${explorers.length}</b>
			</h2>
			<div class="e84-list e84-tcards" role="listbox" aria-label="Replicants of ${live.explorationId}" data-list>
				${explorers.length ? explorers : emptyLine({ text: 'No replicant has started yet.' })}
			</div>
		</section>
		<section class="e84-sec" aria-labelledby="after-h">
			<h2 class="e84-section" id="after-h">After the replicants<b>${live.phases.length}</b></h2>
			${steps}
		</section>
		${
			others.length
				? html`<section class="e84-sec" aria-labelledby="others-h">
						<h2 class="e84-section" id="others-h">
							Other sessions of ${live.planId}<b>${others.length}</b>
						</h2>
						${sessions}
					</section>`
				: ''
		}`
}

const phaseNotes: Record<string, string> = {
	pending: 'Starts after the explorers.',
	running: 'Runs now.',
	completed: 'Done.',
	skipped: 'Skipped.',
	not_in_level: 'The level of this exploration has no verify step.',
	not_run: 'Did not run.',
}

function phaseNote(state: string) {
	return phaseNotes[state] ?? 'No reason is recorded.'
}

function foundFiles(store: Store, live: Live, entry: Found): EvidenceFile[] {
	return entry.evidence.map((file) => {
		if (file.text !== null) return textFile(file.name, file.text)
		const href = `/explorations/${live.explorationId}/entries/${entry.id}/evidence/${file.index}`
		const bytes = () => entryEvidence(store, live.explorationId, entry.id, file.index).bytes
		return { name: file.name, mediaType: file.mediaType, size: file.size, href, bytes }
	})
}

function foundLink(live: Live, entry: Found) {
	if (entry.claimId)
		return html`<a href="/plans/${live.planId}?view=all&amp;item=${encodeURIComponent(`c:${entry.claimId}`)}"
			>${entry.claimId}</a
		>`
	if (entry.questionId)
		return html`<a href="/plans/${live.planId}?view=all&amp;item=${encodeURIComponent(`q:${entry.questionId}`)}"
			>${entry.questionId}</a
		>`
	return ''
}

function foundRow(store: Store, live: Live, entry: Found) {
	const link = foundLink(live, entry)
	const marker = entry.merged
		? html`${statusMark({ state: 'completed', label: 'merged' })}${link ? html` into ${link}` : ''}`
		: statusMark({ state: 'pending', label: `${entry.kind}, not merged` })
	return html`<li
		class="e84-found__item${entry.merged ? '' : ' e84-found__item--raw'}"
		data-key="${entry.merged ? 'found' : 'raw'}:${entry.id}"
	>
		<div class="e84-found__head">
			<span class="e84-found__id">${entry.id}</span>
			${entry.severity ? statusMark({ state: entry.severity }) : entry.blocking ? statusMark({ state: 'blocking' }) : ''}
			· ${marker}
		</div>
		<p class="e84-found__text">${entry.text}</p>
		${evidenceList({ files: foundFiles(store, live, entry), supports: `${entry.id} ${entry.text}` })}
	</li>`
}

function subHeading(id: string, title: Html | string, count?: number) {
	return html`<h3 class="e84-section e84-section--sub" id="${id}">
		${title}${count === undefined ? '' : html`<b>${count}</b>`}
	</h3>`
}

function rawSection(store: Store, live: Live, entries: Found[]) {
	if (!entries.length) return ''
	return html`<section class="e84-sec" aria-labelledby="unmerged-title" data-key="unmerged">
		${subHeading('unmerged-title', 'Not merged yet', entries.length)}
		<p class="e84-note">
			These are the raw questions and defects of single explorers. They can change before the exploration is
			completed. Needs you and the plan page do not show them.
		</p>
		<ul class="e84-found">
			${entries.map((entry) => foundRow(store, live, entry))}
		</ul>
	</section>`
}

function fileOpeners(live: Live, item: LiveExplorer) {
	return item.files.map((file) => {
		const page = `/explorations/${live.explorationId}/explorers/${item.explorer}/${file.phase}/${file.name}`
		return {
			label: `${file.name}${file.phase === 'test' ? '' : ` (${file.phase})`}`,
			opener: { name: `${item.explorer} · ${file.name}`, kind: 'text' as const, page, src: `${page}?download=1` },
		}
	})
}

function savedFiles(store: Store, live: Live, item: LiveExplorer) {
	if (!item.files.length)
		return html`<p class="e84-empty e84-empty--line">
			${live.running ? 'The files show when the explorer ends.' : 'The record keeps no file of this explorer.'}
		</p>`
	const texts = explorationReport(store, live.explorationId).files
	return evidenceList({
		supports: `Explorer ${item.explorer}`,
		files: item.files.map((file) => {
			const page = `/explorations/${live.explorationId}/explorers/${item.explorer}/${file.phase}/${file.name}`
			const saved = texts.find(
				(entry) => entry.explorer === item.explorer && entry.phase === file.phase && entry.name === file.name
			)
			return {
				name: `${file.name}${file.phase === 'test' ? '' : ` (${file.phase})`}`,
				mediaType: 'text/markdown',
				size: saved?.size ?? 0,
				href: `${page}?download=1`,
				bytes: () => new TextEncoder().encode(saved?.text ?? ''),
			}
		}),
	})
}

function summaryDetail(store: Store, live: Live, options: Html | '') {
	const merged = live.state === 'completed' || live.claims.length + live.questions.length > 0
	const files = live.explorers.flatMap((item) =>
		fileOpeners(live, item).map((file) =>
			evidenceLinkRow({ opener: file.opener, label: `${item.explorer}: ${file.label}` })
		)
	)
	return html`${options} ${rawSection(store, live, live.unmerged)}
		<section class="e84-sec" aria-labelledby="claims-title">
			${subHeading('claims-title', 'Claims', live.claims.length)}
			${merged ? claimLinks(live.planId, live.claims) : html`<p class="e84-empty e84-empty--line">The claims show when the exploration is completed.</p>`}
		</section>
		<section class="e84-sec" aria-labelledby="questions-title">
			${subHeading('questions-title', 'Questions', live.questions.length)}
			${
				merged
					? questionsList(live.planId, live.questions)
					: html`<p class="e84-empty e84-empty--line">
							The merged questions show when the exploration is completed.
						</p>`
			}
		</section>
		${
			files.length
				? html`<section class="e84-sec" aria-labelledby="files-title">
						${subHeading('files-title', 'Saved files')}
						<ul class="e84-files">
							${files}
						</ul>
					</section>`
				: ''
		}
		<div class="e84-actions">
			${downloadMenu({ label: 'Download report', base: `/explorations/${live.explorationId}/export`, note: 'The record of this exploration.', formats: ['md', 'json'] })}
		</div>`
}

function optionList(items: Array<{ option: Html; help: string }>) {
	return html`<ul class="e84-options e84-optlist">
		${items.map(
			(item) =>
				html`<li class="e84-optlist__item">
					${item.option}<span class="e84-optlist__why">${item.help}</span>
				</li>`
		)}
	</ul>`
}

function explorerFacts(live: Live, item: LiveExplorer) {
	return facts({
		rows: [
			['Doll', item.model ? html`<code>${item.model}</code>` : false],
			['Reported cost', costText(item.costUsd, item.costPartial)],
			[live.path === 'session' ? 'Step' : 'Turn', item.turn ?? none],
			[live.path === 'session' ? 'Since' : 'Started', item.startedAt ? time(item.startedAt) : none],
			['Last activity', item.activity ?? none],
			[
				'Record',
				item.recorded
					? html`${statusMark({ state: item.recorded })} ${plural(item.saved, 'entry', 'entries')}`
					: none,
			],
		],
	})
}

function explorerDetail(store: Store, live: Live, item: LiveExplorer) {
	const found = live.found.filter((entry) => entry.explorer === item.explorer)
	const merged = found.filter((entry) => entry.merged)
	return html`<h2 class="e84-section">Explorer ${item.explorer}</h2>
		<p class="e84-statline">${explorerState(item)} ${inState(item)}</p>
		${
			['failed', 'operational_error'].includes(item.state ?? '') && item.reason
				? html`<div class="e84-notice e84-notice--error" role="alert">
						<span class="e84-notice__mark" aria-hidden="true"></span
						><span class="e84-notice__text"
							><strong>Replicant failed.</strong>
							${Array.isArray(item.reason) ? item.reason.join(' ') : item.reason}
							${item.hint ? html`<p>${item.hint}</p>` : ''}</span
						>
					</div>`
				: ''
		}
		${explorerFacts(live, item)}
		${
			stoppableTester(live, item)
				? html`<section class="e84-sec" aria-labelledby="options-title" data-key="options:${item.explorer}">
						${subHeading('options-title', 'Options')}
						${optionList([
							{
								option: testerStopOption(live.explorationId, item.explorer, 1),
								help: 'Ends this replicant. The other replicants go on.',
							},
						])}
					</section>`
				: ''
		}
		${rawSection(
			store,
			live,
			found.filter((entry) => !entry.merged)
		)}
		<section class="e84-sec" aria-labelledby="found-title">
			${subHeading('found-title', 'Merged', merged.length)}
			${
				merged.length
					? html`<ul class="e84-found">
							${merged.map((entry) => foundRow(store, live, entry))}
						</ul>`
					: html`<p class="e84-empty e84-empty--line">No entry of ${item.explorer} is merged yet.</p>`
			}
		</section>
		<section class="e84-sec" aria-labelledby="saved-title">
			${subHeading('saved-title', 'Saved files')} ${savedFiles(store, live, item)}
		</section>`
}

function phaseDetail(live: Live, row: Live['phases'][number]) {
	const failed = row.state === 'failed' || row.state === 'stopped'
	return html`<h2 class="e84-section">Phase ${row.phase}</h2>
		<p class="e84-statline">${statusMark({ state: row.state })}</p>
		<p class="e84-prose">${row.reason ?? phaseNote(row.state)}</p>
		${failed ? html`<p class="e84-field__help">${dataLine(null, live.data)}</p>` : ''}`
}

function timeLine(live: Live, run: Run) {
	const started = html`started ${ago(run.startedAt)}`
	if (live.running || !run.endedAt) return started
	const took = duration(Date.parse(run.endedAt) - Date.parse(run.startedAt))
	return html`${started}, ended ${ago(run.endedAt)}, took ${took}`
}

function phaseStep(phase: string, state: string, label: Html | string) {
	return html`<li class="e84-phase ${stepStates[state] ?? 'e84-phase--todo'}" data-phase="${phase}">
		${statusWord({ state, label })}
	</li>`
}

function phaseStrip(live: Live, run: Run) {
	const state = live.stopping
		? statusMark({ state: 'stopping', label: 'Stopping…' })
		: statusMark({ state: live.running && live.paused ? 'paused' : live.state })
	const steps =
		live.running && run.phase
			? phases.map((phase) =>
					phase === run.phase
						? html`<li class="e84-phase e84-phase--now" aria-current="step" data-phase="${phase}">
								${statusMark({ state: 'running', label: phase })}
							</li>`
						: phaseStep(phase, 'not_started', phase)
				)
			: live.phases.map((row) => phaseStep(row.phase, row.state, row.phase))
	return html`<div data-region="exploration-state">
		<ol class="e84-phases" aria-label="Phases of ${live.explorationId}">
			<li class="e84-phase e84-phase--now">${state}</li>
			${steps}
		</ol>
	</div>`
}

function runChoices(live: Live, others: Listed[]) {
	const busy = others.some((item) => item.running) || live.running
	return {
		stoppable: live.running,
		again: !busy && !live.stopping && ['failed', 'stopped', 'interrupted'].includes(live.state),
	}
}

function runOptions(live: Live, run: Run, others: Listed[]) {
	const { stoppable, again } = runChoices(live, others)
	const items: Array<{ option: Html; help: string }> = [
		...(stoppable
			? [{ option: stopOption(live.explorationId, 1), help: 'Ends all replicants of this test.' }]
			: []),
		...(again
			? [
					{
						option: testAgainOption({ ...run, planId: live.planId }, stoppable ? 2 : 1),
						help: 'Opens the start dialog with the same build, level, and range.',
					},
				]
			: []),
	]
	if (!items.length) return ''
	return html`<section class="e84-sec" aria-labelledby="run-options-title" data-key="options:run">
		${subHeading('run-options-title', 'Options')} ${optionList(items)}
	</section>`
}

function runActions(
	context: Context,
	live: Live,
	run: Run,
	others: Listed[],
	workspaceBuild: string,
	choice: InstanceChoice | null
) {
	const { stoppable, again } = runChoices(live, others)
	const testers = live.explorers.filter((item) => stoppableTester(live, item))
	const subject = {
		explorationId: live.explorationId,
		planId: live.planId,
		build: live.build,
		session: live.path === 'session',
	}
	const values = {
		build: run.build,
		level: run.level ?? 'normal',
		since: run.since,
		until: run.until,
		repo: run.repo,
		instance: live.instanceId,
	}
	return {
		buttons: html`<div data-region="exploration-actions">
			<div class="e84-actions" data-actions>
				${stoppable ? stopButton(live.explorationId) : ''}
				${again ? testButton(live.planId, 'Test build… again', values) : ''}
			</div>
		</div>`,
		dialogs: html`<div data-region="exploration-dialogs">
			${stoppable ? stopDialog(context, subject) : ''}
			${testers.map((item) => stopTesterDialog(context, subject, item.explorer))}
			${again ? testDialog(context, live.planId, values, workspaceBuild, asList(choice)) : ''}
		</div>`,
	}
}

function spentTime(live: Live, run: Run) {
	if (live.running)
		return html`<span data-since="${run.startedAt}">${duration(Date.now() - Date.parse(run.startedAt))}</span>`
	return run.endedAt ? duration(Date.parse(run.endedAt) - Date.parse(run.startedAt)) : '—'
}

const testerKeys: Array<[string, string]> = [
	['↑↓', 'replicants'],
	['↵', 'open'],
	['1', 'stop replicant'],
	['/', 'find'],
	['?', 'keys'],
]

function explorationSide(store: Store, live: Live, run: Run) {
	return html`<aside class="e84-col e84-col--side e84-col--end" aria-label="Modem of ${live.explorationId}">
		${modemFrame({
			explorationId: live.explorationId,
			lines: modemLines(explorationEvents(store, live.explorationId)),
			region: 'exploration-modem',
		})}
		${frame({
			title: `Exploration ${live.explorationId}`,
			body: facts({
				rows: [
					['Phase', run.phase ?? live.phase ?? words(live.state)],
					['Level', live.level ?? 'none'],
					['Time', spentTime(live, run)],
					['Cost', costText(live.costUsd, live.costPartial)],
					['Replicants', String(live.explorers.length)],
				],
			}),
			attrs: { 'data-region': 'exploration-facts' },
		})}
		${keysFrame(testerKeys)}
	</aside>`
}

export function explorationPage(
	store: Store,
	context: Context,
	explorationId: string,
	params = new URLSearchParams()
): Page {
	const live = explorationLive(store, explorationId)
	const runs = runsOf(store, explorationId, new Map())
	const run = runs.find((item) => item.running) ?? runs[0]
	const asked = params.get('item') ?? 'summary'
	const explorer = live.explorers.find((item) => `explorer:${item.explorer}` === asked)
	const phase = live.phases.find((row) => `phase:${row.phase}` === asked)
	const label = explorer ? explorer.explorer : phase ? phase.phase : null
	const review = reviewOf(store, live.planId)
	const title = live.running ? 'Replicants now' : 'Replicants'
	const others = review.explorations.filter((item) => item.explorationId !== explorationId).reverse()
	const permissions = explorationPermissions(store, explorationId)
	const open = permissions.filter((item) => !item.decision)
	const asking = new Map(open.flatMap((item) => (item.tester ? [[item.tester, item] as const] : [])))
	const actions = runActions(
		context,
		live,
		run,
		review.explorations.filter((item) => item.explorationId !== explorationId),
		defaultBuild(store.workspace),
		instanceChoice(store, live.planId)
	)
	const detail = explorer
		? explorerDetail(store, live, explorer)
		: phase
			? phaseDetail(live, phase)
			: summaryDetail(store, live, runOptions(live, run, others))
	return {
		title: label ? `${explorationId} · ${label}` : `${title} · ${explorationId}`,
		frame: `${live.planId}\\${title}${label ? `\\${label}` : ''}`,
		section: 'home',
		subjects: [`exploration:${explorationId}`, `plan:${live.planId}`, leasesSubject],
		crumbs: [
			['Plans', '/'],
			[live.planId, `/plans/${live.planId}`],
			[explorationId, label ? `/explorations/${explorationId}` : null],
			...(label ? [[label, null] as [string, null]] : []),
		],
		back: label ? `/explorations/${explorationId}` : `/plans/${live.planId}?nav=testers`,
		nav: navigator(review, 'testers', explorationId),
		side: explorationSide(store, live, run),
		body: html`<header class="e84-xhead" data-region="exploration-head">
				${crumbBar({
					crumbs: [
						[live.planId, `/plans/${live.planId}`],
						[review.target, null],
					],
				})}
				<p class="e84-lede">
					Session ${explorationId} on build ${live.build} · ${live.instanceId} · ${live.level ?? 'no level'} ·
					${timeLine(live, run)}${live.costUsd === null ? '' : ` · total cost ${costText(live.costUsd, live.costPartial)}`}.
					${live.goal}
				</p>
			</header>
			${actions.buttons} ${phaseStrip(live, run)}
			<div data-region="exploration-banner">
				${stateLine(store, live, run, leaseWaitOf(store, explorationId))}${strayLines(live)}${stepAsks(open)}${rulesLines(permissionRules(store, explorationId))}
				${live.warnings.map((warning) => notice({ kind: 'warn', content: warning }))}
			</div>
			${actions.dialogs}
			<div class="e84-stack" data-region="exploration-list">
				${explorationList(context, live, others, asking)}
			</div>
			<div data-region="permission-history">
				${permissionHistory(store, explorationId, params, historyFrom(explorationId, params))}
			</div>
			<section
				class="e84-sec"
				aria-label="${label ?? 'Overview'}"
				data-region="exploration-detail"
				data-key="detail:${label ? asked : 'summary'}"
			>
				<h2 class="e84-section">
					${label ? (explorer ? `Replicant ${label}` : `Phase ${label}`) : 'Overview'}
				</h2>
				${detail}
			</section>`,
	}
}

export function explorerFile(store: Store, explorationId: string, explorer: string, phase: string, name: string) {
	const file = explorationReport(store, explorationId).files.find(
		(item) => item.explorer === explorer && item.phase === phase && item.name === name
	)
	if (!file) throw new Error(`Unknown file ${name} of ${explorer} in ${explorationId}`)
	return file
}

export function explorerFilePage(
	store: Store,
	explorationId: string,
	explorer: string,
	phase: string,
	name: string
): Page {
	const file = explorerFile(store, explorationId, explorer, phase, name)
	return {
		title: `${explorationId} · ${explorer} · ${name}`,
		section: 'home',
		crumbs: [
			['Plans', '/plans'],
			[explorationId, `/explorations/${explorationId}`],
			[`${explorer} · ${name}`, null],
		],
		subjects: [`exploration:${explorationId}`],
		body: html`${heading({ title: html`${explorationId} · ${explorer} · ${name}`, sub: `Saved in the record after the ${phase} turn.` })}
			<p>
				<a href="/explorations/${explorationId}">Exploration ${explorationId}</a> · ${plural(file.size, 'byte')}
			</p>
			<section class="e84-code" aria-label="${name}">
				<div class="e84-code__bar"><span>${name}</span></div>
				<pre class="e84-code__pre e84-code__pre--wrap" tabindex="0">${file.text}</pre>
			</section>`,
	}
}

export function questionPage(
	store: Store,
	context: Context,
	explorationId: string,
	questionId: string,
	state: FormState | null = null
): Page {
	const report = explorationReport(store, explorationId)
	const question = report.questions.find((item) => item.id === questionId)
	if (!question) throw new Error(`Unknown question ${questionId} in ${explorationId}`)
	const work =
		question.answer === null
			? inbox(store).gaps.find((item) => item.planId === report.planId && item.gapId === question.id)?.work
			: null
	const panel =
		question.answer === null || state
			? gapPanel(
					context,
					{
						action: `/explorations/${explorationId}/questions/${question.id}`,
						cancel: `/explorations/${explorationId}`,
						sha256: '',
						title: html`${report.planId} · ${question.id}`,
						question: question.question,
						staleMessage: `${explorationId} changed. Review it before you answer.`,
					},
					state ?? emptyState()
				)
			: recordPanel(
					'Answer',
					html`<blockquote class="e84-prose">${question.answer}</blockquote>
						<p class="e84-field__help">By ${question.answerActor}</p>`
				)
	return {
		title: `${report.planId} · ${question.id}`,
		section: 'home',
		crumbs: [
			['Needs you', '/'],
			[report.planId, `/plans/${report.planId}`],
			[explorationId, `/explorations/${explorationId}`],
			[question.id, null],
		],
		subjects: [`exploration:${explorationId}`, 'inbox'],
		body: html`${heading({ title: html`${report.planId} · ${question.id}`, sub: question.question })}
			<p>
				<a href="/plans/${report.planId}">Plan ${report.planId}</a> ·
				<a href="/explorations/${explorationId}">Exploration ${explorationId}</a>${
					question.members.length > 1 ? html` · asked as ${question.members.join(', ')}` : ''
				}
			</p>
			${heldNotice(work ?? null)}${panel}`,
	}
}

function decisionPanel(context: Context, explorationId: string, claim: Claim, shown: FormState) {
	if (claim.decision)
		return recordPanel(
			'Decision',
			html`<div>${messages(shown)}</div>
				<p class="e84-decide__subject">${statusMark({ state: claim.state })} ${claim.id}</p>
				<p class="e84-field__help">By ${claim.decision.actor}. Rationale: ${claim.decision.rationale}</p>
				${keptText(shown)}`
		)
	return html`<section class="e84-card e84-decide" id="decide" aria-labelledby="decide-title" data-region="decision">
		<h2 class="e84-card__title" id="decide-title">Decision</h2>
		<p class="e84-decide__subject">Is ${claim.id} a defect?</p>
		<div>${messages(shown)}</div>
		<form method="post" action="/explorations/${explorationId}/claims/${claim.id}" class="e84-form">
			${hidden(context, '')} ${actorField(context, shown)} ${rationaleField(shown, 'Why do you decide this?')}
			<div class="e84-actions">
				${formButton({ label: 'Accept as a defect', emphasis: 'primary', attrs: { name: 'verdict', value: 'approved' } })}
				${formButton({ label: 'Reject', attrs: { name: 'verdict', value: 'rejected' } })}
			</div>
		</form>
	</section>`
}

export function claimPage(
	store: Store,
	context: Context,
	explorationId: string,
	claimId: string,
	state: FormState | null = null
): Page {
	const report = explorationReport(store, explorationId)
	const claim = report.claims.find((item) => item.id === claimId)
	if (!claim) throw new Error(`Unknown claim ${claimId} in ${explorationId}`)
	const shown = state ?? emptyState()
	const steps = [claim.steps ?? []].flat()
	return {
		title: `${report.planId} · ${claim.id}`,
		section: 'home',
		crumbs: [
			['Claims', '/claims'],
			[report.planId, `/plans/${report.planId}`],
			[explorationId, `/explorations/${explorationId}`],
			[claim.id, null],
		],
		subjects: [`exploration:${explorationId}`, 'inbox'],
		body: html`${heading({ title: html`${report.planId} · ${claim.id}`, sub: claim.title, meta: html`${statusMark({ state: claim.state })} ${statusMark({ state: claim.severity })}` })}
			<div class="e84-split">
				<section class="e84-card" aria-labelledby="claim-title">
					<h2 class="e84-card__title" id="claim-title">Claim</h2>
					<p>
						<a href="/plans/${report.planId}">Plan ${report.planId}</a> ·
						<a href="/explorations/${explorationId}">Exploration ${explorationId}</a> · build ${claim.build}
					</p>
					<div class="e84-compare">
						<div class="e84-compare__side">
							<span class="e84-compare__label">Expected</span>
							<p class="e84-compare__text">${claim.expected}</p>
						</div>
						<div class="e84-compare__side">
							<span class="e84-compare__label">Actual</span>
							<p class="e84-compare__text">${claim.actual}</p>
						</div>
					</div>
					${
						steps.length
							? html`<span class="e84-muted">Steps</span>
									<ol class="e84-steps">
										${steps.map((step) => html`<li>${step}</li>`)}
									</ol>`
							: ''
					}
					<p class="e84-field__label">Evidence</p>
					${claimEvidenceList(store, report.planId, claim)}
					<p class="e84-field__help">Reported by ${claim.actors.join(', ')}. ${claim.reason ?? ''}</p>
				</section>
				${decisionPanel(context, explorationId, claim, shown)}
			</div>`,
	}
}
