import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ActionName } from '../actions.ts'
import type { Reply, Store } from '../store.ts'
import type { Actions } from '../types.ts'
import type { WorkTypes } from '../work.ts'
import { actionInput, actionRecovery } from '../actions.ts'
import { Refusal, refused } from '../contracts.ts'
import { busyReason, completed, isBusy, one } from '../store.ts'
import { workspaceRouteToken } from '../sessions.ts'
import {
	claimWork,
	failWork,
	finishWork,
	listWork,
	reportWork,
	settleWork,
	showWork,
	tokenWork,
	workService,
	workTypes,
} from '../work.ts'
import { readJson, sameSecret } from './hooks.ts'

// The HTTP binding of the work contract: POST /api/actions/<action> with the bearer token of an external route.

export type WorkApi = {
	handles(pathname: string): boolean
	handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>
	close(): void
}

type Route = { consumer: string; name?: string }
type Bound = 'next_work' | 'claim_work' | 'report_work' | 'finish_work' | 'fail_work'

const bound = new Set<ActionName>(['next_work', 'claim_work', 'report_work', 'finish_work', 'fail_work'])
const path = /^\/api\/actions\/([a-z_]+)$/
const routeName = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const builtinQa: Route = { consumer: 'builtin' }
const person: Route = { consumer: 'human' }
const guarded = ['oracle.approve', 'oracle.accept']
const maxWaitSeconds = 60
const pollMilliseconds = 500

// The route lookup. This reads the `services` setting in the shape of the services design (2.4):
// a type route wins over its service route, and a guarded oracle type takes only a type route.
// The routes slice owns that setting. Replace workRoute and externalRouteNames with its route lookup.
function servicesSetting(store: Store) {
	const value = one<{ value: string }>(
		store,
		"SELECT value FROM workspace_settings WHERE name = 'services' ORDER BY rowid DESC LIMIT 1"
	)?.value
	try {
		const parsed = value === undefined ? {} : JSON.parse(value)
		return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
	} catch {
		return {}
	}
}

function asRoute(value: unknown): Route | undefined {
	const route = value as Route | null | undefined
	return route && typeof route === 'object' && typeof route.consumer === 'string' ? route : undefined
}

export function workRoute(store: Store, type: string): Route {
	const setting = servicesSetting(store)
	const types = (setting.types ?? {}) as Record<string, unknown>
	const service = workService(type)
	if (guarded.includes(type)) return asRoute(types[type]) ?? person
	return asRoute(types[type]) ?? asRoute(setting[service]) ?? (service === 'qa' ? builtinQa : person)
}

export function externalRouteNames(store: Store) {
	const setting = servicesSetting(store)
	const routes = [
		...Object.entries(setting)
			.filter(([key]) => key !== 'types' && key !== 'next')
			.map(([, value]) => value),
		...Object.values((setting.types ?? {}) as Record<string, unknown>),
	].map(asRoute)
	const names = routes
		.filter((route) => route?.consumer === 'external' && typeof route.name === 'string')
		.map((route) => route!.name!)
	return [...new Set(names)].filter((name) => routeName.test(name))
}

function refuse(res: ServerResponse, status: number, text: string) {
	res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
	res.end(text)
}

function reply(res: ServerResponse, body: Reply) {
	const text = JSON.stringify(body)
	res.writeHead(200, {
		'Content-Type': 'application/json; charset=utf-8',
		'Cache-Control': 'no-store',
		'Content-Length': Buffer.byteLength(text),
	})
	res.end(text)
}

function sleep(milliseconds: number) {
	return new Promise((resolve) => setTimeout(resolve, milliseconds))
}

export function createWorkApi(store: Store, workspace: string, types: WorkTypes = workTypes): WorkApi {
	let closed = false
	for (const name of externalRouteNames(store)) workspaceRouteToken(workspace, name)

	function routeOf(req: IncomingMessage) {
		const bearer = req.headers.authorization
		if (req.headers.origin !== undefined || typeof bearer !== 'string') return undefined
		return externalRouteNames(store).find((name) =>
			sameSecret(bearer, `Bearer ${workspaceRouteToken(workspace, name)}`)
		)
	}

	function owns(route: string, type: string) {
		const owner = workRoute(store, type)
		return owner.consumer === 'external' && owner.name === route
	}

	function requireOwned(route: string, type: string) {
		if (!owns(route, type))
			throw new Refusal(
				'prohibited',
				`Work type ${type} is not routed to ${route}.`,
				'Claim only the work that next_work offers to this route.'
			)
	}

	function next(route: string, input: NonNullable<Actions['next_work']>) {
		const found = listWork(store, { open: true, service: input.service }).find(
			(row) =>
				row.state === 'requested' &&
				owns(route, row.type) &&
				(!input.types?.length || input.types.includes(row.type))
		)
		if (!found) return null
		return { ...found, input: (showWork(store, found.workId).data.work as { input: unknown }).input }
	}

	// The work of a claim token, so that the route and the actor are known before the write.
	// An unknown token goes on to the action, which refuses it.
	function tokenType(token: string) {
		const workId = tokenWork(store, token)
		return workId === undefined ? undefined : (showWork(store, workId).data.work as { type: string }).type
	}

	function write(route: string, name: Exclude<Bound, 'next_work'>, input: unknown) {
		settleWork(store)
		if (name === 'claim_work') {
			const claim = actionInput(name, input)
			const type = (showWork(store, claim.workId).data.work as { type: string }).type
			requireOwned(route, type)
			if (claim.consumer !== route || (claim.kind ?? 'external') !== 'external')
				throw new Refusal(
					'prohibited',
					`This token claims as the external consumer ${route}.`,
					`Give consumer ${route} and kind external, or leave out kind.`
				)
			return claimWork(store, `${workService(type)}:${route}`, { ...claim, kind: 'external' })
		}
		const parsed = actionInput(name, input)
		const type = tokenType(parsed.token)
		if (type !== undefined) requireOwned(route, type)
		const actor = `${type === undefined ? 'route' : workService(type)}:${route}`
		store.work = () => tokenWork(store, parsed.token)
		try {
			if (name === 'report_work') return reportWork(store, actor, parsed as NonNullable<Actions['report_work']>)
			if (name === 'finish_work')
				return finishWork(store, actor, parsed as NonNullable<Actions['finish_work']>, types)
			return failWork(store, actor, parsed as NonNullable<Actions['fail_work']>)
		} finally {
			store.work = undefined
		}
	}

	async function perform(route: string, name: Bound, body: unknown, url: URL, res: ServerResponse) {
		if (name !== 'next_work') return write(route, name, body)
		const input = actionInput(name, body)
		const wait = Number(url.searchParams.get('wait') ?? 0)
		if (!Number.isInteger(wait) || wait < 0 || wait > maxWaitSeconds)
			throw new Refusal('malformed', `wait must be a whole number from 0 to ${maxWaitSeconds}.`)
		const until = Date.now() + wait * 1000
		for (;;) {
			const work = next(route, input)
			if (work || Date.now() >= until) return completed('work', { work })
			await sleep(pollMilliseconds)
			if (closed || res.destroyed) return completed('work', { work: null })
		}
	}

	return {
		handles: (pathname) => path.test(pathname),
		async handle(req, res, url) {
			const route = routeOf(req)
			if (!route)
				return refuse(
					res,
					403,
					'Refused: a work call needs the token of an external route and no Origin header.'
				)
			const name = path.exec(url.pathname)![1] as ActionName
			if (!bound.has(name)) return refuse(res, 404, `Checkmate has no work action ${name} over HTTP.`)
			const body = await readJson(req)
			let answer: Reply
			try {
				answer = await perform(route, name as Bound, body, url, res)
			} catch (error) {
				answer = isBusy(error)
					? { status: 'operational_error', subject: name, reasons: [busyReason], data: {} }
					: refused('rejected', name, error)
			}
			if (!res.destroyed) reply(res, actionRecovery(name, answer))
		},
		close() {
			closed = true
		},
	}
}
