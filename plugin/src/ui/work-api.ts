import type { IncomingMessage, ServerResponse } from 'node:http'
import type { ActionName } from '../actions.ts'
import type { Reply, Store } from '../store.ts'
import type { Actions } from '../types.ts'
import type { WorkTypes } from '../work.ts'
import { actionInput, actionRecovery } from '../actions.ts'
import { Refusal, refused } from '../contracts.ts'
import { busyReason, completed, isBusy } from '../store.ts'
import { externalRoutes, isRouted, provisionRouteTokens, routeOf } from '../settings.ts'
import { workspaceRouteToken } from '../sessions.ts'
import {
	claimWork,
	failWork,
	finishWork,
	nextWork,
	reportWork,
	settleWork,
	showWork,
	tokenWork,
	workService,
	workTypes,
} from '../work.ts'
import { leaseStep, recoverInChild, releaseResources } from '../leases.ts'
import { readJson, sameSecret } from './hooks.ts'

// The HTTP binding of the work contract: POST /api/actions/<action> with the bearer token of an external route.

export type WorkApi = {
	handles(pathname: string): boolean
	handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<void>
	close(): void
}

// An external route is one entry of the services setting. Its key is the service (qa) or the work type (qa.execute).
// The key, not the name, names the token, so two entries with one name have two tokens.
type Route = { key: string; name: string }
type Bound =
	'next_work' | 'claim_work' | 'report_work' | 'finish_work' | 'fail_work' | 'lease_resource' | 'release_resource'

const bound = new Set<ActionName>([
	'next_work',
	'claim_work',
	'report_work',
	'finish_work',
	'fail_work',
	'lease_resource',
	'release_resource',
])
const prefix = '/api/actions/'
const maxWaitSeconds = 60
const pollMilliseconds = 500

function refuse(res: ServerResponse, status: number, text: string) {
	res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' })
	res.end(text)
}

function reply(res: ServerResponse, body: Reply, topLevel: boolean) {
	const { data, ...envelope } = body
	const text = JSON.stringify(topLevel ? { ...envelope, ...data } : body)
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
	const closing = new AbortController()
	let recovering: Promise<void> | undefined

	// The recovery ends lost processes and runs owed cleanup commands. It runs in a child, one at a time,
	// and no request waits for it: the server answers each caller while a command runs.
	function recoverSoon() {
		if (closed) return
		recovering ??= recoverInChild(workspace, closing.signal).finally(() => {
			recovering = undefined
		})
	}
	// Make the token files when the UI starts. A route whose file fails shows the failure on a call that no route matches.
	const routes = externalRoutes(store)
	provisionRouteTokens(workspace, routes, routes)

	function bearerRoute(req: IncomingMessage) {
		const bearer = req.headers.authorization
		if (req.headers.origin !== undefined || typeof bearer !== 'string') return undefined
		const failed: string[] = []
		for (const route of externalRoutes(store)) {
			try {
				if (sameSecret(bearer, `Bearer ${workspaceRouteToken(workspace, route.key)}`)) return route
			} catch (error) {
				failed.push(`${route.key}: ${(error as Error).message}`)
			}
		}
		if (failed.length) throw new Error(failed.join('; '))
		return undefined
	}

	function owns(route: Route, type: string) {
		if (!isRouted(type)) return false
		const owner = routeOf(store, type)
		return owner.consumer === 'external' && owner.key === route.key && owner.name === route.name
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

	// The same rule as checkmate work next, limited to the types that this route owns.
	function next(route: Route, input: NonNullable<Actions['next_work']>) {
		return nextWork(store, input, new Date(), (type) => owns(route, type), types)
	}

	// store.work runs inside the write transaction, after the write lock. The route must own the work at that time,
	// as the claim must be live: a settings change that waits for no lock cannot slip in between.
	function write(route: Route, name: Exclude<Bound, 'next_work' | 'lease_resource'>, input: unknown) {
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
			if (name === 'release_resource')
				return releaseResources(store, actor, parsed as NonNullable<Actions['release_resource']>)
			return failWork(store, actor, parsed as NonNullable<Actions['fail_work']>)
		} finally {
			store.work = undefined
		}
	}

	// The route and the claim are checked in each write of the lease. The prepare command runs as a child
	// between the two writes, and a hold that a recovery can end starts the recovery: the caller asks again.
	async function lease(route: Route, input: unknown) {
		const parsed = actionInput('lease_resource', input)
		const answer = await leaseStep(
			store,
			`${workService(route.key)}:${route.name}`,
			{ token: parsed.token, signal: closing.signal },
			(run) => {
				store.work = () => {
					const workId = tokenWork(store, parsed.token)
					return workId === undefined ? undefined : requireOwned(route, workId)
				}
				try {
					return run()
				} finally {
					store.work = undefined
				}
			}
		)
		if (answer.data.recoverable) recoverSoon()
		return answer
	}

	async function perform(route: Route, name: Bound, body: unknown, url: URL, res: ServerResponse) {
		if (name === 'lease_resource') return lease(route, body)
		if (name !== 'next_work') {
			const answer = write(route, name, body)
			// The end of a work can leave a cleanup owed. The recovery runs it.
			if (answer.status === 'completed' && answer.data.recorded !== false) {
				settleWork(store)
				if (name === 'finish_work' || name === 'fail_work') recoverSoon()
			}
			return answer
		}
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
			route = bearerRoute(req)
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
		if (!res.destroyed) reply(res, actionRecovery(name, answer), name === 'next_work' || name === 'claim_work')
	}

	return {
		handles: (pathname) => pathname.startsWith(prefix),
		handle,
		close() {
			closed = true
			closing.abort()
		},
	}
}
