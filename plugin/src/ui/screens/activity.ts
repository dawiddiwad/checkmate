import type { Store } from '../../store.ts'
import type { RequestRecord } from '../../requests.ts'
import { allRequests, isEnded } from '../../requests.ts'
import { explorationEvents } from '../../explorations.ts'
import { explorationPermissions } from '../../permissions.ts'
import { explorationLive } from '../../views.ts'
import type { WorkDetail } from '../../work.ts'
import { openWorkDetails } from '../../work.ts'
import type { LeaseBoard } from '../../leases.ts'
import { claimLease, leaseBoard } from '../../leases.ts'
import type { ModemLine, Run } from '../activity.ts'
import type { Html } from '../html.ts'
import type { Context, Page } from '../layout.ts'
import type { ListSpec } from '../lists.ts'
import { instanceChoice, stopDialog, stopOption, testAgainOption, testDialog } from '../actions.ts'
import { allRuns, modemLines } from '../activity.ts'
import { blockingBanner } from '../components/banner.ts'
import type { TableCell } from '../components/data-table.ts'
import { dataTable, tableRow } from '../components/data-table.ts'
import { emptyNotice } from '../components/empty-state.ts'
import { frame } from '../components/frame.ts'
import { key } from '../components/key.ts'
import { listRow, optionsBox } from '../components/list-row.ts'
import { markGlyph, markKindOf, statusMark } from '../components/status-mark.ts'
import { ago, asList, duration, html, money, plural, shortId, time } from '../html.ts'
import { listHref, listState, pageTrail, pager } from '../lists.ts'
import {
	causeText,
	claimWords,
	holdWithLink,
	resourceWords,
	routeText,
	unitWords,
	waitsForPerson,
	workMark,
} from './work.ts'

const spec: ListSpec = {
	path: '/activity',
	region: 'activity',
	noun: 'run',
	search: '',
	columns: [{ label: 'Started', sort: 'started', first: 'desc' }],
	sort: 'started',
	direction: 'desc',
	filters: [],
	none: ['No run or chat message yet.', 'Start a test with Test build… in a plan, or press / and ask Checkmate.'],
}

const toneClass: Record<ModemLine['tone'], string> = {
	plain: 'e84-line',
	fail: 'e84-line e84-line--fail',
	'needs-you': 'e84-line e84-line--needs-you',
	paused: 'e84-line e84-line--paused',
}

const toneMark: Record<ModemLine['tone'], Html | ''> = {
	plain: '',
	fail: markGlyph('fail'),
	'needs-you': markGlyph('you'),
	paused: markGlyph('stop'),
}

function clockTime(iso: string) {
	return new Date(iso).toTimeString().slice(0, 8)
}

function modemLine(line: ModemLine, last: boolean) {
	return html`<div class="${toneClass[line.tone]}">
		<time class="e84-line__time" datetime="${line.at}">${clockTime(line.at)}</time
		><span class="e84-line__who">${line.who}</span
		><span class="e84-line__text"
			>${toneMark[line.tone]}${toneMark[line.tone] ? ' ' : ''}${line.text}${
				last ? html`<span class="e84-cursor e84-blink" aria-hidden="true"></span>` : ''
			}</span
		>
	</div>`
}

export function modemFrame({
	explorationId,
	lines,
	region,
}: {
	explorationId: string
	lines: ModemLine[]
	region: string
}) {
	const body = lines.length
		? lines.map((line, index) => modemLine(line, index === lines.length - 1))
		: html`<p class="e84-note">No line yet.</p>`
	return frame({
		title: `Modem · ${explorationId}`,
		body: html`<div class="e84-console" role="log" aria-label="Modem log of ${explorationId}">${body}</div>`,
		attrs: { 'data-region': region },
	})
}

export function keysFrame(hints: Array<[string, string]>) {
	return frame({
		title: 'Keys',
		body: html`<div class="e84-hints">
			${hints.map(([name, text]) => html`<span class="e84-hint">${key({ name })} ${text}</span>`)}
		</div>`,
	})
}

type Live = ReturnType<typeof explorationLive>

function testerTone(explorer: Live['explorers'][number], asking: Set<string>) {
	if (asking.has(explorer.explorer)) return 'e84-tester e84-tester--needs-you'
	if (explorer.pausedAt) return 'e84-tester e84-tester--paused'
	return 'e84-tester'
}

function testerText(live: Live, explorer: Live['explorers'][number], asking: Set<string>) {
	if (asking.has(explorer.explorer)) return 'Asks for permission — waiting on you'
	if (explorer.pausedAt) return `Paused — ${live.paused ?? 'waiting on you'}`
	return explorer.activity ?? (explorer.turn ? `${explorer.turn} turn` : 'Not started')
}

function testersFrame(store: Store, explorationId: string) {
	const live = explorationLive(store, explorationId)
	const asking = new Set(
		explorationPermissions(store, explorationId).flatMap((item) =>
			!item.decision && item.tester ? [item.who] : []
		)
	)
	const lines = live.explorers.map(
		(explorer) =>
			html`<div class="${testerTone(explorer, asking)}">
				<span class="e84-tester__who">${explorer.explorer}</span>${markGlyph(markKindOf(explorer.state))}<span
					class="e84-tester__text"
					>${testerText(live, explorer, asking)}</span
				>
			</div>`
	)
	return frame({
		title: 'Replicants',
		body: lines.length ? html`${lines}` : html`<p class="e84-note">No replicant has started yet.</p>`,
		attrs: { 'data-region': 'activity-testers' },
	})
}

function options(run: Run) {
	const list: Html[] = []
	if (run.stoppable) list.push(stopOption(run.explorationId))
	if (['failed', 'stopped', 'interrupted'].includes(run.state) && !run.running) list.push(testAgainOption(run))
	return list
}

function join(items: Array<Html | string | null>, separator: string): Html {
	const shown = items.filter((item): item is Html | string => item !== null)
	return html`${shown.map((item, index) => (index ? html`${separator}${item}` : item))}`
}

function runMeta(run: Run, now: number) {
	const end = run.endedAt ? Date.parse(run.endedAt) : now
	const spent = Math.max(0, end - Date.parse(run.startedAt))
	return join(
		[
			run.actor,
			time(run.startedAt),
			run.running ? html`<span data-since="${run.startedAt}">${duration(spent)}</span>` : duration(spent),
			run.costUsd === null ? null : money(run.costUsd),
		],
		' · '
	)
}

function runMetaText(run: Run, now: number) {
	const end = run.endedAt ? Date.parse(run.endedAt) : now
	return [
		run.actor,
		run.startedAt,
		duration(Math.max(0, end - Date.parse(run.startedAt))),
		run.costUsd === null ? null : money(run.costUsd),
	]
		.filter(Boolean)
		.join(' · ')
}

function runRow(run: Run, n: number, now: number) {
	const title = `${run.planId} · ${run.follow ? 'Follow-up' : 'Test'} ${run.build}${run.level && !run.follow ? ` · ${run.level}` : ''}${run.outcome ? ` · ${run.outcome}` : ''}`
	return listRow({
		id: `run-${n}`,
		key: run.key,
		href: `/explorations/${run.explorationId}`,
		label: run.follow ? `${run.explorationId} follow-up` : run.explorationId,
		settled: run.state === 'completed',
		tag: statusMark({ state: run.state }),
		shownId: run.explorationId,
		idTitle: run.explorationId,
		title,
		titleText: title,
		meta: runMeta(run, now),
		metaText: runMetaText(run, now),
		options: optionsBox(options(run)),
	})
}

function chatRow(turn: RequestRecord, n: number, now: number) {
	const start = Date.parse(turn.startedAt ?? turn.askedAt)
	const end = turn.endedAt ? Date.parse(turn.endedAt) : now
	const spent = isEnded(turn) ? duration(Math.max(0, end - start)) : null
	const meta = [
		turn.asker,
		time(turn.askedAt),
		turn.state === 'running'
			? html`<span data-since="${turn.startedAt}">${duration(Math.max(0, now - start))}</span>`
			: spent,
		turn.costUsd === null ? null : money(turn.costUsd),
	]
	const metaText = [turn.asker, turn.askedAt, spent, turn.costUsd === null ? null : money(turn.costUsd)]
		.filter(Boolean)
		.join(' · ')
	const title = `Chat message · ${turn.text.trim().split('\n')[0]}`
	return listRow({
		id: `chat-row-${n}`,
		key: `request:${turn.id}`,
		href: `/chats/${turn.conversation}`,
		label: turn.id,
		settled: turn.state === 'answered',
		tag: statusMark({ state: turn.state, label: turn.state === 'answered' ? 'Completed' : undefined }),
		shownId: turn.id,
		idTitle: turn.id,
		title,
		titleText: title,
		meta: join(meta, ' · '),
		metaText,
	})
}

const shownWork = 100

function leaseWords(lease: 'granted' | 'waiting' | null) {
	return lease ? [`lease ${lease}`] : []
}

function workRow(detail: WorkDetail, lease: 'granted' | 'waiting' | null, n: number, now: number) {
	const { work, claim } = detail
	const href = `/work/${work.workId}`
	const title = `${work.type} · ${work.subject}`
	const holder = claim ? claim.consumer : routeText(detail.route)
	const claimed = claim ? claimWords(detail, now) : []
	const expiry = claimed.filter((words) => words.startsWith('expires'))
	const rest = [...leaseWords(lease), ...expiry.reverse(), ...claimed.filter((words) => !expiry.includes(words))]
	const metaText = [holder, `requested ${work.requestedAt}`, ...rest].join(' · ')
	return tableRow({
		attrs: {
			id: `work-row-${n}`,
			class: waitsForPerson(detail) ? 'e84-tr--hot' : undefined,
			'data-row': true,
			'data-key': `work:${work.workId}`,
			'data-href': href,
			'data-label': work.workId,
		},
		cells: [
			{ content: workMark(detail), attrs: { class: 'e84-nowrap' } },
			{
				content: html`<a href="${href}" title="${work.workId}">${shortId(work.workId)}</a>`,
				attrs: { class: 'e84-nowrap' },
			},
			{ content: html`<span class="e84-activity__what">${title}</span>`, attrs: { title } },
			{
				content: html`<span class="e84-activity__who">${holder} · requested ${ago(work.requestedAt, now)}</span
					>${rest.length ? html`<span class="e84-activity__rest">${rest.map((words) => html`<span>${words}</span>`)}</span>` : ''}`,
				attrs: { title: metaText },
			},
		],
	})
}

function openWorkGroup(store: Store, open: WorkDetail[], oracle: number, now: number) {
	if (!open.length && !oracle) return ''
	const hidden = open.length - shownWork
	return html`<section class="e84-activity__group" aria-labelledby="work-h">
		<h2 class="e84-group" id="work-h">Open work<b>${open.length}</b></h2>
		${
			open.length
				? dataTable({
						columns: ['State', 'Work', 'What', 'Who and when'],
						rows: open
							.slice(0, shownWork)
							.map((detail, n) =>
								workRow(
									detail,
									detail.claim ? claimLease(store, detail.work.workId, detail.claim.attempt) : null,
									n,
									now
								)
							),
						scroll: true,
						attrs: { 'aria-label': 'Open work' },
					})
				: ''
		}
		${hidden > 0 ? html`<p class="e84-note">${plural(hidden, 'more open work', 'more open works')} not shown. Run checkmate work list --open to see all.</p>` : ''}
		${oracle ? html`<p class="e84-note">${plural(oracle, 'decision waits', 'decisions wait')} in <a href="/">Needs you</a>.</p>` : ''}
	</section>`
}

function leaseRow(id: string, key: string, workId: string, cells: TableCell[]) {
	const href = `/work/${workId}`
	return tableRow({
		attrs: { id, 'data-row': true, 'data-key': key, 'data-href': href, 'data-label': workId },
		cells: [
			{
				content: html`<a href="${href}" title="${workId}">${shortId(workId)}</a>`,
				attrs: { class: 'e84-nowrap' },
			},
			...cells,
		],
	})
}

function lower(content: Html | string) {
	return { content, attrs: { class: 'e84-lower' } }
}

function muted(content: Html | string) {
	return { content, attrs: { class: 'e84-muted' } }
}

function leaseTable(label: string, columns: string[], rows: Html[]) {
	if (!rows.length) return ''
	return html`<h3 class="e84-subgroup">${label}<b>${rows.length}</b></h3>
		${dataTable({ columns, rows, scroll: true, attrs: { 'aria-label': `${label} leases` } })}`
}

function leasesGroup(board: LeaseBoard, now: number) {
	const { held, waiting, refused } = board
	const total = held.length + waiting.length + refused.length
	if (!total) return ''
	const heldRows = held.map((item, n) =>
		leaseRow(`lease-held-${n}`, `lease:${item.leaseId}`, item.workId, [
			html`${item.type} · ${item.subject}${item.session ? html`<br />host session ${item.session}` : ''}`,
			lower(
				html`${resourceWords(item)} of
				${item.targetId}/${item.instanceId}${
					item.holds === 'held' && !item.prepareWork
						? ''
						: html`<br />${holdWithLink(item.text, item.prepareWork)}`
				}`
			),
			muted(html`${item.consumer ?? 'unknown'} · ${item.grantedAt ? ago(item.grantedAt, now) : 'not granted'}`),
		])
	)
	const waitingRows = waiting.map((item, n) =>
		leaseRow(`lease-waiting-${n}`, `lease-wait:${item.workId}:${item.claim}`, item.workId, [
			html`${item.type} · ${item.subject}`,
			lower(html`${unitWords(item.units)} of ${item.targetId}/${item.instanceId}`),
			lower(
				html`${item.position === 1 ? 'next' : `position ${item.position}`}${
					item.waitsFor[0] ? html` · ${item.waitsFor[0]}` : ''
				}`
			),
			muted(html`${item.consumer ?? 'unknown'} · ${item.since ? ago(item.since, now) : ''}`),
		])
	)
	const refusedRows = refused.map((item, n) =>
		leaseRow(`lease-refused-${n}`, `lease:${item.leaseId}`, item.workId, [
			html`${item.type} · ${item.subject}`,
			lower(
				html`<span class="e84-fail">${item.cause ? `${causeText(item.cause)}: ` : ''}</span
					>${item.reasons.join(' ')}`
			),
			muted(item.endedAt ? ago(item.endedAt, now) : ''),
		])
	)
	return html`<section class="e84-activity__group" aria-labelledby="leases-h">
		<h2 class="e84-group" id="leases-h">Leases<b>${total}</b></h2>
		${leaseTable('Held', ['Work', 'What', 'Resource', 'Who and since'], heldRows)}
		${leaseTable('Waiting', ['Work', 'What', 'Asks for', 'Why it waits', 'Who and since'], waitingRows)}
		${leaseTable('Refused', ['Work', 'What', 'Reasons', 'When'], refusedRows)}
	</section>`
}

type Entry = { at: string; running: boolean; render: (n: number, now: number) => Html; run: Run | null }

function group({ id, title, rows }: { id: string; title: string; rows: Html[] }) {
	return html`<section class="e84-activity__group" aria-labelledby="${id}">
		<h2 class="e84-group" id="${id}">${title}<b>${rows.length}</b></h2>
		<div class="e84-list e84-list--words" role="list" aria-label="${title}" data-list>${rows}</div>
	</section>`
}

function modemSource(runs: Run[]) {
	return runs.find((run) => run.running && !run.follow) ?? runs.find((run) => !run.follow) ?? null
}

const activityKeys: Array<[string, string]> = [
	['↑↓', 'rows'],
	['→', 'open'],
	['←', 'back'],
	['1', 'stop…'],
	['/', 'find'],
	['?', 'keys'],
]

function activitySide(store: Store, runs: Run[], waiting: number) {
	const source = modemSource(runs)
	return html`<aside class="e84-col e84-col--side e84-col--end" aria-label="Modem">
		${
			waiting
				? blockingBanner({
						count: waiting,
						title: 'Wait on you',
						text: '',
						action: '8 Answer',
						href: '/',
						form: 'dialog',
					})
				: ''
		}
		${
			source
				? html`${modemFrame({
						explorationId: source.explorationId,
						lines: modemLines(explorationEvents(store, source.explorationId)),
						region: 'activity-modem',
					})}
					${testersFrame(store, source.explorationId)}`
				: ''
		}
		${keysFrame(activityKeys)}
	</aside>`
}

export function activityPage(
	store: Store,
	context: Context,
	params: URLSearchParams,
	defaults: Record<string, string>
): Page {
	const state = listState(params, spec)
	const runs = allRuns(store)
	const entries: Entry[] = [
		...runs.map((run): Entry => ({
			at: run.startedAt,
			running: run.running,
			render: (n, now) => runRow(run, n, now),
			run,
		})),
		...allRequests(store).map((turn): Entry => ({
			at: turn.askedAt,
			running: turn.state === 'running' || turn.state === 'waiting',
			render: (n, now) => chatRow(turn, n, now),
			run: null,
		})),
	].sort((a, b) => Number(b.running) - Number(a.running) || b.at.localeCompare(a.at))
	const lastPage = Math.max(1, Math.ceil(entries.length / state.size))
	const shown = { ...state, page: Math.min(state.page, lastPage) }
	const page = { rows: entries.slice((shown.page - 1) * shown.size, shown.page * shown.size) }
	const now = Date.now()
	const { open, decisions: oracle } = openWorkDetails(store, new Date(now))
	const waiting = context.queueCount
	const running = page.rows.filter((entry) => entry.running)
	const earlier = page.rows.filter((entry) => !entry.running)
	let n = 0
	const total = entries.length
	const first = total ? (shown.page - 1) * shown.size + 1 : 0
	const last = Math.min(total, shown.page * shown.size)
	const planIds = [...new Set(page.rows.flatMap((entry) => (entry.run ? [entry.run.planId] : [])))]
	const choices = planIds.flatMap((planId) => asList(instanceChoice(store, planId)))
	const dialogs = html`${testDialog(context, null, { build: '', level: 'normal', since: '', until: '', repo: '' }, defaults.build, choices)}
	${page.rows.flatMap((entry) => (entry.run?.stoppable ? [stopDialog(context, entry.run)] : []))}`
	const trail = pageTrail(spec, shown, total, 'Activity')
	return {
		title: 'Activity',
		frame: lastPage > 1 ? `Modem — activity · page ${shown.page} of ${lastPage}` : 'Modem — activity',
		section: 'activity',
		subjects: ['*'],
		address: listHref(spec, shown),
		...trail,
		side: activitySide(store, runs, waiting),
		body: html`<p class="e84-lede">
				Open work, tests, follow-ups, and chat messages. Open an entry to see its work, run, or chat.
			</p>
			<div class="e84-activity" data-region="activity" data-list-region>
				${openWorkGroup(store, open, oracle, now)} ${leasesGroup(leaseBoard(store), now)}
				<p class="e84-count" data-list-count role="status">
					${total ? `Showing ${first}–${last} of ${plural(total, 'entry', 'entries')}.` : ''}
				</p>
				${running.length ? group({ id: 'running-h', title: 'Running now', rows: running.map((entry) => entry.render(n++, now)) }) : ''}
				${earlier.length ? group({ id: 'earlier-h', title: 'Earlier', rows: earlier.map((entry) => entry.render(n++, now)) }) : ''}
				${total ? pager(spec, shown, total) : emptyNotice({ what: spec.none[0], next: spec.none[1] })}
			</div>
			<div class="e84-frame__foot" data-activity-counts>
				<span class="${open.some(waitsForPerson) ? 'e84-hot' : ''}">${open.length} open work</span> ·
				<span>${running.length} running</span> ·
				<span class="${waiting ? 'e84-hot' : ''}">${waiting} wait on you</span>
			</div>
			<div data-region="activity-dialogs">${dialogs}</div>`,
	}
}
