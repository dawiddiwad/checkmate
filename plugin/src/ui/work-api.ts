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

// A route is one entry of the services setting. Its key is the service (qa) or the work type (qa.execute).
// The key, not the name, names the token, so two entries with one name have two tokens.
type Route = { key: string; consumer: string; name?: string }
type Bound = 'next_work' | 'claim_work' | 'report_work' | 'finish_work' | 'fail_work'

const bound = new Set<ActionName>(['next_work', 'claim_work', 'report_work', 'finish_work', 'fail_work'])
const prefix = '/api/actions/'
const routeKey = /^(qa|factory|oracle)(\.[a-z][a-z-]*)?$/
const guarded = ['oracle.approve', 'oracle.accept']
const maxWaitSeconds = 60
const pollMilliseconds = 500

// The route lookup. This reads the `services` setting in the shape of the services design (2.4):
// a type route wins over its service route, and a guarded oracle type takes only a type route.
// The routes slice owns that setting. Replace workRoute and externalRoutes with its route lookup.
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

function asRoute(key: string, value: unknown): Route | undefined {
	const route = value as Omit<Route, 'key'> | null | undefined
	return route && typeof route === 'object' && typeof route.consumer === 'string' ? { ...route, key } : undefined
}

export function workRoute(store: Store, type: string): Route {
	const setting = servicesSetting(store)
	const types = (setting.types ?? {}) as Record<string, unknown>
	const service = workService(type)
	const typeRoute = asRoute(type, types[type])
	if (guarded.includes(type)) return typeRoute ?? { key: type, consumer: 'human' }
	return (
		typeRoute ??
		asRoute(service, setting[service]) ?? { key: service, consumer: service === 'qa' ? 'builtin' : 'human' }
	)
}

export function externalRoutes(store: Store) {
	const setting = servicesSetting(store)
	const entries = [
		...Object.entries(setting).filter(([key]) => key !== 'types' && key !== 'next'),
		...Object.entries((setting.types ?? {}) as Record<string, unknown>),
	]
	return entries
		.map(([key, value]) => asRoute(key, value))
		.filter(
			(route): route is Route & { name: string } =>
				route?.consumer === 'external' && typeof route.name === 'string' && routeKey.test(route.key)
		)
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
	// Make the token files when the UI starts. A failure here shows on the first call, as HTTP status 500.
	try {
		for (const route of externalRoutes(store)) workspaceRouteToken(workspace, route.key)
	} catch {}

	function routeOf(req: IncomingMessage) {
		const bearer = req.headers.authorization
		if (req.headers.origin !== undefined || typeof bearer !== 'string') return undefined
		return externalRoutes(store).find((route) =>
			sameSecret(bearer, `Bearer ${workspaceRouteToken(workspace, route.key)}`)
		)
	}

	function owns(route: Route, type: string) {
		const owner = workRoute(store, type)
		return owner.consumer === 'external' && owner.key === route.key
	}

	function requireOwned(route: Route, workId: string) {
		const type = (showWork(store, workId).data.work as { type: string }).type
		if (!owns(route, type))
			throw new Refusal(
				'prohibited',
				`Work type ${type} is not routed to ${route.key}.`,
				'Claim only the work that next_work offers to this route.'
			)
		return workId
	}

	function next(route: Route, input: NonNullable<Actions['next_work']>) {
		const found = listWork(store, { open: true, service: input.service }).find(
			(row) =>
				row.state === 'requested' &&
				owns(route, row.type) &&
				(!input.types?.length || input.types.includes(row.type))
		)
		if (!found) return null
		return { ...found, input: (showWork(store, found.workId).data.work as { input: unknown }).input }
	}

	// store.work runs inside the write transaction, after the write lock. The route must own the work at that time,
	// as the claim must be live: a settings change that waits for no lock cannot slip in between.
	function write(route: Route & { name: string }, name: Exclude<Bound, 'next_work'>, input: unknown) {
		settleWork(store)
		const actor = `${workService(route.key)}:${route.name}`
		if (name === 'claim_work') {
			const claim = actionInput(name, input)
			if (claim.consumer !== route.name || (claim.kind ?? 'external') !== 'external')
				throw new Refusal(
					'prohibited',
					`This token claims as the external consumer ${route.name}.`,
					`Give consumer ${route.name} and kind external, or leave out kind.`
				)
			store.work = () => void requireOwned(route, claim.workId)
			try {
				return claimWork(store, actor, { ...claim, kind: 'external' })
			} finally {
				store.work = undefined
			}
		}
		const parsed = actionInput(name, input)
		store.work = () => {
			const workId = tokenWork(store, parsed.token)
			return workId === undefined ? undefined : requireOwned(route, workId)
		}
		try {
			if (name === 'report_work') return reportWork(store, actor, parsed as NonNullable<Actions['report_work']>)
			if (name === 'finish_work')
				return finishWork(store, actor, parsed as NonNullable<Actions['finish_work']>, types)
			return failWork(store, actor, parsed as NonNullable<Actions['fail_work']>)
		} finally {
			store.work = undefined
		}
	}

	async function perform(route: Route & { name: string }, name: Bound, body: unknown, url: URL, res: ServerResponse) {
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

	async function handle(req: IncomingMessage, res: ServerResponse, url: URL) {
		let route
		try {
			route = routeOf(req)
		} catch (error) {
			return refuse(res, 500, `Checkmate could not read the route tokens: ${(error as Error).message}`)
		}
		if (!route)
			return refuse(res, 403, 'Refused: a work call needs the token of an external route and no Origin header.')
		const name = url.pathname.slice(prefix.length) as ActionName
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
	}

	return {
		handles: (pathname) => pathname.startsWith(prefix),
		handle,
		close() {
			closed = true
		},
	}
}
