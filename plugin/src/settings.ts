import type { Store } from './store.ts'
import type { Services } from './types.ts'
import { canonical, completed, one, write } from './store.ts'
import { requireChoice, requireCondition, requireWellFormed, validate } from './contracts.ts'
import { effortLevels } from './model-catalog.ts'
import type { Harness } from './pi.ts'
import { piSavedModelEnv } from './pi.ts'
import type { Env } from './sessions.ts'
import { piToolNames, revokeRouteToken, workspaceRouteToken } from './sessions.ts'
import { reopenOracleWaits } from './oracle.ts'

export const defaultTesterRules = 'Read Bash'

function setting(store: Store, name: string) {
	return one<{ value: string }>(
		store,
		'SELECT value FROM workspace_settings WHERE name = ? ORDER BY rowid DESC LIMIT 1',
		name
	)?.value
}

function insertSetting(store: Store, name: string, value: string, operationId: string) {
	store.db
		.prepare('INSERT INTO workspace_settings (name, value, operation_id) VALUES (?, ?, ?)')
		.run(name, value, operationId)
}

export function workspaceHarness(store: Store): Harness {
	return setting(store, 'harness') === 'pi' ? 'pi' : 'claude'
}

export function workspaceEnv(store: Store, env: Env): Env {
	return env.CHECKMATE_HARNESS?.trim() ? env : { ...env, CHECKMATE_HARNESS: workspaceHarness(store) }
}

export function workspaceUiEnv(store: Store, env: Env): Env {
	const saved = setting(store, 'harness')
	return saved === 'claude' || saved === 'pi' ? { ...env, CHECKMATE_HARNESS: saved } : env
}

export function saveWorkspaceHarness(store: Store, actor: string | undefined, text: string) {
	return write(
		store,
		{ actor, command: 'setting set', subject: 'harness', input: { harness: text } },
		(operationId, at, actor) => {
			const harness = requireChoice(text, ['claude', 'pi'] as const, 'agent harness')
			const previous = oracleRoutes(store)
			insertSetting(store, 'harness', harness, operationId)
			reopenChangedOracleWaits(store, previous, operationId, at, actor)
			return { reply: completed('harness', { harness }), subjects: ['settings'] }
		}
	)
}

export const routedTypes = {
	qa: ['qa.setup', 'qa.plan', 'qa.revise', 'qa.explore', 'qa.follow', 'qa.execute'],
	factory: ['factory.build', 'factory.fix', 'factory.prepare', 'factory.cleanup'],
	oracle: ['oracle.answer', 'oracle.approve', 'oracle.accept', 'oracle.triage', 'oracle.permit'],
} as const
export type RoutedService = keyof typeof routedTypes
export const routedServices = Object.keys(routedTypes) as RoutedService[]
const routeTypePattern = /^(qa|factory|oracle)\.[a-z][a-z-]*$/
export const guardedTypes: readonly string[] = ['oracle.approve', 'oracle.accept']
export const aiOracleDisclaimer =
	'With a built-in AI oracle, the rule that target content cannot authorize a change has no guard. The agent that reads the target also decides.'
export const defaultClaimSeconds = 120
export const humanClaimSeconds = 28800
// The claim period of a host session. Each step call renews it. The longest time between two step calls of
// a live host is one agent task: the longest task budget of a level is 900 seconds, and 300 seconds of
// margin give 1200.
export const defaultSessionSeconds = 1200
export const defaultServices: Services = {
	qa: { consumer: 'builtin' },
	factory: { consumer: 'human' },
	oracle: { consumer: 'human' },
	types: {},
	next: {
		reviseAfterAnswer: false,
		fixAfterAcceptedClaim: false,
		retestAfterBuild: false,
		planAfterBuild: false,
		exploreAgain: { on: false, maxExplorations: 3 },
	},
}

export type Route = {
	key: string
	consumer: Services['qa']['consumer']
	harness?: Harness
	name?: string
	claimSeconds: number
}

export function servicesSetting(store: Store): Services {
	const saved = setting(store, 'services')
	return saved === undefined ? defaultServices : (JSON.parse(saved) as Services)
}

export function isRouted(type: string) {
	return type.split('.')[0] !== 'assistant'
}

export function claimSecondsOf(store: Store, type: string) {
	return isRouted(type) ? routeOf(store, type).claimSeconds : defaultClaimSeconds
}

export function sessionSecondsOf(store: Store) {
	return servicesSetting(store).qa.sessionSeconds ?? defaultSessionSeconds
}

export function humanClaimSecondsOf(store: Store, type: string) {
	if (!isRouted(type)) return humanClaimSeconds
	const route = routeOf(store, type)
	const own = servicesSetting(store)[type.split('.')[0] as RoutedService].claimSeconds
	return route.consumer === 'human' && own !== undefined ? own : humanClaimSeconds
}

export function routeOf(store: Store, type: string): Route {
	const service = type.split('.')[0]
	requireCondition(service !== 'assistant', `${type} has no route. Core owns the assistant.`)
	requireCondition(
		Object.hasOwn(routedTypes, service),
		`Work type ${type} has no service. Use qa, factory, or oracle.`
	)
	const services = servicesSetting(store)
	const own = services[service as RoutedService]
	const typeRoute = services.types[type] ?? (guardedTypes.includes(type) ? { consumer: 'human' as const } : undefined)
	const route = typeRoute ?? own
	return {
		key: typeRoute ? type : service,
		consumer: route.consumer,
		...(route.consumer === 'builtin' ? { harness: route.harness ?? workspaceHarness(store) } : {}),
		...(route.name === undefined ? {} : { name: route.name }),
		claimSeconds: own.claimSeconds ?? defaultClaimSeconds,
	}
}

export function noBuiltinFactoryText(where: string) {
	return `Factory has no built-in agent in this version. Route ${where} to an external consumer or to a person.`
}

function checkedRoute(where: string, route: Services['types'][string]) {
	const oracle = where.startsWith('oracle')
	requireWellFormed(!where.startsWith('factory') || route.consumer !== 'builtin', noBuiltinFactoryText(where))
	requireWellFormed(
		route.consumer !== 'external' || route.name !== undefined,
		`The external route of ${where} needs a name.`,
		'The name records the consumer as <service>:<name>.'
	)
	requireWellFormed(
		route.consumer === 'external' || route.name === undefined,
		`Only an external route has a name. Remove the name of ${where}.`
	)
	requireWellFormed(
		route.consumer === 'builtin' || route.harness === undefined,
		`Only a built-in route has a harness. Remove the harness of ${where}.`
	)
	if (oracle && route.consumer === 'builtin')
		requireWellFormed(
			route.confirmed === 'ai-oracle',
			`The built-in oracle route of ${where} needs confirmed: "ai-oracle". ${aiOracleDisclaimer}`,
			'Confirm the disclaimer to let a built-in agent decide as the oracle.'
		)
	else
		requireWellFormed(
			route.confirmed === undefined,
			`Only a built-in oracle route has confirmed. Remove it from ${where}.`
		)
}

export function checkedServices(value: unknown): Services {
	const services = validate('services', value)
	const known: readonly string[] = Object.values(routedTypes).flat()
	for (const type of Object.keys(services.types)) {
		requireWellFormed(
			!type.startsWith('assistant.'),
			`${type} has no route. Core owns the assistant.`,
			'Remove the route of the assistant.'
		)
		requireWellFormed(
			routeTypePattern.test(type),
			`${type} is not a work type that a route can name.`,
			`Use <qa|factory|oracle>.<name>, for example ${known.join(', ')}.`
		)
	}
	for (const service of routedServices) checkedRoute(service, services[service])
	for (const service of routedServices)
		requireWellFormed(
			service === 'qa' || services[service].sessionSeconds === undefined,
			`Only the QA service has a session period. Remove sessionSeconds of ${service}.`
		)
	for (const [type, route] of Object.entries(services.types)) checkedRoute(type, route)
	return services
}

function externalOf(services: Services) {
	return [...routedServices.map((key) => [key, services[key]] as const), ...Object.entries(services.types)]
		.filter(([, route]) => route.consumer === 'external')
		.map(([key, route]) => ({ key, name: route.name! }))
}

export function externalRoutes(store: Store) {
	return externalOf(servicesSetting(store))
}

export type RouteTokens = { issued: string[]; kept: string[]; revoked: string[]; failed: string[] }

export function provisionRouteTokens(
	workspace: string,
	before: Array<{ key: string; name: string }>,
	after: Array<{ key: string; name: string }>
): RouteTokens {
	const tokens: RouteTokens = { issued: [], kept: [], revoked: [], failed: [] }
	const attempt = (key: string, list: string[], action: () => unknown) => {
		try {
			action()
			list.push(key)
		} catch (error) {
			tokens.failed.push(`${key}: ${(error as Error).message}`)
		}
	}
	for (const old of before)
		if (!after.some((route) => route.key === old.key))
			attempt(old.key, tokens.revoked, () => revokeRouteToken(workspace, old.key))
	for (const route of after) {
		const same = before.some((old) => old.key === route.key && old.name === route.name)
		attempt(route.key, same ? tokens.kept : tokens.issued, () => workspaceRouteToken(workspace, route.key, !same))
	}
	return tokens
}

export function tokenFailureText(failed: string[]) {
	return `Checkmate saved the routes but could not write the token file of ${failed.join('; ')}. Fix the file or the folder .checkmate/routes and save again.`
}

function oracleRoutes(store: Store) {
	return routedTypes.oracle.map((type) => {
		const { key, consumer, name, harness } = routeOf(store, type)
		return canonical({ key, consumer, name, harness })
	})
}

function reopenChangedOracleWaits(store: Store, before: string[], operationId: string, at: string, actor: string) {
	const after = oracleRoutes(store)
	reopenOracleWaits(
		store,
		routedTypes.oracle.filter((_, index) => before[index] !== after[index]),
		operationId,
		at,
		actor
	)
}

export function saveServices(store: Store, actor: string | undefined, value: unknown) {
	let before: Array<{ key: string; name: string }> = []
	let after: Array<{ key: string; name: string }> = []
	const reply = write(
		store,
		{ actor, command: 'setting set', subject: 'services', input: value },
		(operationId, at, actor) => {
			const services = checkedServices(value)
			before = externalRoutes(store)
			after = externalOf(services)
			const encoded = canonical(services)
			if (encoded !== setting(store, 'services')) {
				const previous = oracleRoutes(store)
				insertSetting(store, 'services', encoded, operationId)
				reopenChangedOracleWaits(store, previous, operationId, at, actor)
			}
			return { reply: completed('services', { services }), subjects: ['settings'] }
		}
	)
	const tokens = provisionRouteTokens(store.workspace, before, after)
	return {
		...reply,
		reasons: tokens.failed.length ? [tokenFailureText(tokens.failed)] : reply.reasons,
		data: { ...reply.data, tokens },
	}
}

export function ruleTokens(text: string) {
	return text.match(/(?:[^\s(]|\([^)]*(?:\)|$))+/g) ?? []
}

export function testerRulesText(store: Store, harness: Harness = 'claude') {
	return setting(store, harness === 'pi' ? 'piTesterRules' : 'testerRules') ?? defaultTesterRules
}

export function saveTesterRules(store: Store, actor: string | undefined, text: string, harness: Harness = 'claude') {
	const rules = ruleTokens(text)
	const name = harness === 'pi' ? 'piTesterRules' : 'testerRules'
	return write(store, { actor, command: 'setting set', subject: name, input: { rules } }, (operationId) => {
		requireWellFormed(
			rules.length,
			'Give at least one tool rule, for example Read Bash.',
			'The engine needs at least one rule today. With the rule, a replicant does not ask you. Without it, each call asks you in the review UI.'
		)
		if (harness === 'pi') piToolNames(rules)
		insertSetting(store, name, rules.join(' '), operationId)
		return { reply: completed(name, { rules }), subjects: ['settings'] }
	})
}

const modelPattern = /^[A-Za-z0-9][A-Za-z0-9._:/[\]-]{0,511}$/
const piModelPattern = /^[^\p{Cc}\p{Cs}]{1,512}$/u

function piRequestModel(store: Store): { model: string; providerQualified: boolean } {
	const value = setting(store, 'piRequestModel') ?? ''
	return value.startsWith('{')
		? (JSON.parse(value) as { model: string; providerQualified: boolean })
		: { model: value, providerQualified: false }
}

export function requestModelText(store: Store, harness: Harness = 'claude') {
	return harness === 'pi' ? piRequestModel(store).model : (setting(store, 'requestModel') ?? '')
}

export function piRequestModelEnv(store: Store, env: Env): Env {
	const { model, providerQualified } = piRequestModel(store)
	return piSavedModelEnv(env, model, providerQualified)
}

export function testerModelText(store: Store, harness: Harness = 'claude') {
	return setting(store, harness === 'pi' ? 'piTesterModel' : 'testerModel') ?? ''
}

export type SavedModel = { setting: 'request' | 'tester'; model: string; providerQualified: boolean; effort: string }

// The saved model and effort of one setting. A delegated worker that tests uses the tester setting; the other stages
// use the request setting.
export function savedModel(store: Store, harness: Harness, setting: 'request' | 'tester'): SavedModel {
	const effort = setting === 'request' ? requestEffortText(store, harness) : testerEffortText(store, harness)
	if (setting === 'tester') {
		const model = testerModelText(store, harness)
		return { setting, model, providerQualified: model.includes('/'), effort }
	}
	if (harness === 'pi') return { setting, ...piRequestModel(store), effort }
	return { setting, model: requestModelText(store), providerQualified: false, effort }
}

function effortSetting(kind: 'request' | 'tester', harness: Harness) {
	if (harness === 'pi') return kind === 'request' ? 'piRequestEffort' : 'piTesterEffort'
	return kind === 'request' ? 'requestEffort' : 'testerEffort'
}

export function requestEffortText(store: Store, harness: Harness = 'claude') {
	return setting(store, effortSetting('request', harness)) ?? ''
}

export function testerEffortText(store: Store, harness: Harness = 'claude') {
	return setting(store, effortSetting('tester', harness)) ?? ''
}

export function requireEffort(harness: Harness, effort: unknown): asserts effort is string {
	requireWellFormed(
		typeof effort === 'string' && (!effort || effortLevels[harness].includes(effort)),
		'Choose a reasoning effort supported by the coding harness.'
	)
}

export function saveRequestModel(store: Store, actor: string | undefined, text: string, harness: Harness = 'claude') {
	const model = text.trim()
	const name = harness === 'pi' ? 'piRequestModel' : 'requestModel'
	return write(store, { actor, command: 'setting set', subject: name, input: { model } }, (operationId) => {
		requireModel(harness, model)
		const value = harness === 'pi' ? JSON.stringify({ model, providerQualified: false }) : model
		if (value !== setting(store, name)) {
			insertSetting(store, name, value, operationId)
			if (requestEffortText(store, harness))
				insertSetting(store, effortSetting('request', harness), '', operationId)
		}
		return { reply: completed(name, { model }), subjects: ['settings'] }
	})
}

export function saveModels(
	store: Store,
	actor: string | undefined,
	harness: Harness,
	request: string,
	tester: string,
	requestEffort?: string,
	testerEffort?: string
) {
	const requestModel = request.trim()
	const testerModel = tester.trim()
	const input = { harness, requestModel, testerModel, requestEffort, testerEffort }
	return write(store, { actor, command: 'setting set', subject: 'models', input }, (operationId) => {
		requireModel(harness, requestModel)
		requireModel(harness, testerModel)
		const requestChanged = requestModel !== requestModelText(store, harness)
		const testerChanged = testerModel !== testerModelText(store, harness)
		for (const [kind, choice, changed] of [
			['request', requestEffort, requestChanged],
			['tester', testerEffort, testerChanged],
		] as const) {
			if (choice === undefined && !changed) continue
			const effort = choice?.trim() ?? ''
			requireEffort(harness, effort)
			const name = effortSetting(kind, harness)
			if (effort !== (setting(store, name) ?? '')) insertSetting(store, name, effort, operationId)
		}
		if (requestChanged) {
			const name = harness === 'pi' ? 'piRequestModel' : 'requestModel'
			insertSetting(store, name, modelValue(name, requestModel), operationId)
		}
		if (testerChanged) {
			const name = harness === 'pi' ? 'piTesterModel' : 'testerModel'
			insertSetting(store, name, testerModel, operationId)
		}
		return { reply: completed('models', input), subjects: ['settings'] }
	})
}

function modelValue(name: string, model: string) {
	return name === 'piRequestModel' ? JSON.stringify({ model, providerQualified: model.includes('/') }) : model
}

export function requireModel(harness: Harness, model: string) {
	requireWellFormed(
		!model || (harness === 'pi' ? piModelPattern : modelPattern).test(model),
		`${model} is not a model alias or ID.`,
		harness === 'pi'
			? 'Give a Pi model ID. Leave the field empty to use the model configured in Pi.'
			: 'Use letters, digits, and the characters . : / [ ] - . Use an empty field for the default model.'
	)
}
