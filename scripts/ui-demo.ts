import type { PlanCandidate, PlanRequest, Profile } from '../plugin/src/types.ts'
import type { Store } from '../plugin/src/store.ts'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { crc32, deflateSync } from 'node:zlib'
import {
	acceptResult,
	addInstance,
	answerGap,
	approvePlan,
	beginRun,
	checkAssertion,
	closeStore,
	closeTest,
	editPlan,
	finishRun,
	openPlan,
	openStore,
	openTarget,
	planCandidate,
	planDetail,
	recordFinding,
	recordGap,
	retireInstance,
	revisePlan,
	savePlan,
	saveTarget,
} from '../plugin/src/index.ts'
import { openExploration } from '../plugin/src/explorations.ts'
import {
	cancelWork,
	claimBuiltinWork,
	claimWork,
	failWork,
	finishWork,
	guardWrites,
	openWork,
	reportWork,
	settleWork,
	takeWork,
} from '../plugin/src/work.ts'
import { currentAnswerWait } from '../plugin/src/oracle.ts'
import { addResource, requestLeases } from '../plugin/src/leases.ts'
import { defaultServices, saveServices } from '../plugin/src/settings.ts'
import { planLinks } from '../plugin/src/links.ts'
import { startExploration, stopExploration } from '../plugin/src/explorers.ts'
import { nextActions } from '../plugin/src/agents.ts'
import { claudeSessionName } from '../plugin/src/sessions.ts'
import { requestQaWork } from '../plugin/src/qa-work.ts'
import { requestFactoryBuild, requestFactoryFix } from '../plugin/src/factory-work.ts'
import { askRequest, requestOf, type RequestContext } from '../plugin/src/requests.ts'
import { decidePermission, requestPermission } from '../plugin/src/permissions.ts'
import { keepClaimToken } from '../plugin/src/work-claims.ts'
import { archiveRecord } from '../plugin/src/record-commands.ts'
import { done, ended, event, launch, launched } from '../test/explorations.ts'
import { isInk, textWidth } from './demo-font.ts'

export const human = 'qa-lead'
export const agent = 'checkmate-agent'

const RealDate = Date
let offsetMinutes = 0

class DemoDate extends RealDate {
	constructor(...args: unknown[]) {
		if (args.length) super(...(args as [string]))
		else super(RealDate.now() - offsetMinutes * 60_000)
	}
	static now() {
		return RealDate.now() - offsetMinutes * 60_000
	}
}

export function minutesAgo(minutes: number) {
	offsetMinutes = minutes
}

export function withDemoClock(run: () => void) {
	globalThis.Date = DemoDate as DateConstructor
	try {
		run()
	} finally {
		globalThis.Date = RealDate
	}
}

export function profile(): Profile {
	return {
		contractVersion: 'toolkit-2',
		targetId: 'shop-local',
		revision: 1,
		entryPoints: [{ name: 'web', kind: 'url', purpose: 'Shop web application and HTTP API.' }],
		capabilities: ['browser', 'http'],
		tools: [
			{
				name: 'playwright-cli',
				kind: 'cli',
				purpose: 'Drive the browser.',
				version: '0.1.23',
				reachable: true,
			},
			{ name: 'node', kind: 'cli', purpose: 'Send HTTP requests.', version: '24.12.0', reachable: true },
		],
		authentication: { kind: 'none', references: [] },
		allowedOperations: ['sign_in', 'read_catalog', 'create_fixture_order', 'apply_fixture_discount'],
		startup: { owner: 'factory', command: null },
		cleanup: 'Close the run browser session. The fixture stores no records.',
		readyForLiveExecution: true,
		reset: { owner: 'environment', command: null, policy: { text: 'The test fixture keeps no records.' } },
		approvals: { plan: 'required', result: 'required' },
	}
}

const loginRequest: PlanRequest = {
	objective: 'Verify sign-in and the account lockout for customer accounts.',
	requirements: [
		{ id: 'L1', text: 'A customer with a valid password can sign in.', source: 'brief://accounts#sign-in' },
		{ id: 'L2', text: 'Five failed attempts lock the account for 15 minutes.', source: 'brief://accounts#lockout' },
	],
	sourceContext: [{ uri: 'brief://accounts', content: 'Sign-in uses email and password. Lockout after 5 failures.' }],
}

const loginCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'Sign in with a valid password',
			requirementIds: ['L1'],
			capability: 'browser',
			operations: ['sign_in'],
			dependsOn: [],
			body: 'Fixture customer anna@example.test exists. Open the sign-in page, enter valid credentials, and submit.',
			assertions: [
				{ id: 'A1', check: 'The account page shows the customer name.', checkKind: 'agent_observation' },
				{
					id: 'A2',
					check: 'The session cookie has the HttpOnly flag.',
					checkKind: 'deterministic',
					observe: 'the Set-Cookie attributes of the session cookie',
					expected: 'HttpOnly',
				},
			],
		},
		{
			id: 'T2',
			title: 'Lockout after five failures',
			requirementIds: ['L2'],
			capability: 'http',
			operations: ['sign_in'],
			dependsOn: [],
			body: 'Fixture customer ben@example.test has no failed attempts. Send six sign-in requests with a wrong password.',
			assertions: [
				{
					id: 'A1',
					check: 'The sixth attempt returns HTTP 423.',
					checkKind: 'deterministic',
					observe: 'the HTTP status of the sixth attempt',
					expected: '423',
				},
				{ id: 'A2', check: 'The response names the unlock time.', checkKind: 'agent_observation' },
				{
					id: 'A3',
					check: 'A sign-in with the right password for another fixture customer returns HTTP 200.',
					checkKind: 'deterministic',
					observe: 'the HTTP status of that sign-in',
					expected: '200',
				},
			],
		},
	],
	gaps: [],
}

const checkoutRequest: PlanRequest = {
	objective: 'Verify checkout totals, the spring promotion, and refund eligibility.',
	references: [
		'https://acme.atlassian.net/browse/SHOP-142',
		'Refund rules: https://acme.atlassian.net/wiki/spaces/QA/pages/12345/Refund+policy',
		'https://github.com/acme/shop/pull/88',
		'Release 2.4',
	],
	requirements: [
		{
			id: 'R1',
			text: 'A standard order for a 400 PLN item has a total of 400 PLN.',
			source: 'brief://checkout#total',
		},
		{
			id: 'R2',
			text: 'The 40 percent spring promotion applies to the cart total.',
			source: 'brief://checkout#spring',
			metadata: { jira: 'SHOP-41' },
		},
		{ id: 'R3', text: 'Customers can refund eligible orders.', source: 'brief://checkout#refunds' },
		{ id: 'R4', text: 'The checkout page announces the promotion.', source: 'brief://checkout#banner' },
	],
	sourceContext: [{ uri: 'brief://checkout', content: 'One item at 400 PLN. SPRING40 gives 40 percent.' }],
}

const checkoutCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'Standard order total',
			requirementIds: ['R1'],
			capability: 'browser',
			operations: ['create_fixture_order'],
			dependsOn: ['login:T1'],
			body: 'Signed-in customer with an empty cart. Add the 400 PLN item, complete checkout, and read the confirmation.',
			assertions: [
				{ id: 'A1', check: 'The confirmation shows a total of 400 PLN.', checkKind: 'agent_observation' },
				{
					id: 'A2',
					check: 'The order API returns one line item.',
					checkKind: 'deterministic',
					observe: 'the number of line items in the order API response',
					expected: '1',
				},
			],
		},
		{
			id: 'T2',
			title: 'Promotion replaces loyalty',
			requirementIds: ['R2'],
			capability: 'http',
			operations: ['apply_fixture_discount'],
			dependsOn: ['T1'],
			body: 'Cart with one 400 PLN item and a 20 PLN loyalty credit. Apply the code SPRING40 and read the quote.',
			metadata: { priority: 'high', component: 'pricing', xrayKey: 'SHOP-T7' },
			assertions: [
				{
					id: 'A1',
					check: 'The response status is HTTP 200.',
					checkKind: 'deterministic',
					observe: 'the HTTP status of the quote',
					expected: '200',
				},
				{
					id: 'A2',
					check: 'totalPLN equals 220.',
					checkKind: 'deterministic',
					observe: 'totalPLN in the quote',
					expected: '220',
				},
				{
					id: 'A3',
					check: 'The quote does not list the loyalty discount.',
					checkKind: 'deterministic',
					observe: 'the discount lines in the quote',
					expected: 'none',
				},
			],
		},
		{
			id: 'T3',
			title: 'Refund eligibility',
			requirementIds: ['R3'],
			capability: 'http',
			operations: ['read_catalog'],
			dependsOn: [],
			body: 'A delivered fixture order. Request a refund for the delivered order.',
			assertions: [],
		},
		{
			id: 'T4',
			title: 'Promotion banner',
			requirementIds: ['R4'],
			capability: 'browser',
			operations: ['read_catalog'],
			dependsOn: [],
			body: 'Cart with one item. Open the checkout page and read the banner.',
			assertions: [
				{ id: 'A1', check: 'The checkout page shows a promotion banner.', checkKind: 'agent_observation' },
				{ id: 'A2', check: 'The banner states a 40 percent discount.', checkKind: 'agent_observation' },
			],
		},
	],
	gaps: [
		{
			id: 'G1',
			severity: 'blocking',
			status: 'open',
			requirementIds: ['R2'],
			testIds: ['T2'],
			question: 'Does the spring promotion stack with the loyalty credit?',
			consequence: 'The expected quote total is unknown.',
			decisionId: null,
		},
		{
			id: 'G2',
			severity: 'blocking',
			status: 'open',
			requirementIds: ['R3'],
			testIds: ['T3'],
			question: 'Which orders can a customer refund, and for how many days after delivery?',
			consequence: 'Refund eligibility cannot be asserted.',
			decisionId: null,
		},
		{
			id: 'G3',
			severity: 'non_blocking',
			status: 'open',
			requirementIds: ['R4'],
			testIds: ['T4'],
			question: 'Must the banner show on screens narrower than 400 px?',
			consequence: 'The narrow layout is not checked.',
			decisionId: null,
		},
	],
}

const searchRequest: PlanRequest = {
	objective: 'Verify catalog search ranking and the empty result.',
	requirements: [
		{ id: 'S1', text: 'A search for "lamp" lists lamps first.', source: 'brief://search#ranking' },
		{ id: 'S2', text: 'An unknown term shows a helpful empty state.', source: 'brief://search#empty' },
	],
	sourceContext: [{ uri: 'brief://search', content: 'Search ranks by title match, then popularity.' }],
}

const searchCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'Lamps rank first',
			requirementIds: ['S1'],
			capability: 'browser',
			operations: ['read_catalog'],
			dependsOn: [],
			body: 'The fixture catalog is loaded. Search for "lamp" and read the first five results.',
			assertions: [
				{ id: 'A1', check: 'The first three results are lamps.', checkKind: 'agent_observation' },
				{
					id: 'A2',
					check: 'The result count is 12.',
					checkKind: 'deterministic',
					observe: 'the result count',
					expected: '12',
				},
			],
		},
		{
			id: 'T2',
			title: 'Empty state for an unknown term',
			requirementIds: ['S2'],
			capability: 'browser',
			operations: ['read_catalog'],
			dependsOn: [],
			body: 'Search for "zzqx".',
			assertions: [
				{
					id: 'A1',
					check: 'The page says that nothing matches and offers popular items.',
					checkKind: 'agent_observation',
				},
			],
		},
	],
	gaps: [],
}

export function png(width: number, height: number, paint: (x: number, y: number) => [number, number, number]) {
	const rows = Buffer.alloc((width * 3 + 1) * height)
	for (let y = 0; y < height; y++) {
		rows[y * (width * 3 + 1)] = 0
		for (let x = 0; x < width; x++) {
			const offset = y * (width * 3 + 1) + 1 + x * 3
			const [r, g, b] = paint(x, y)
			rows[offset] = r
			rows[offset + 1] = g
			rows[offset + 2] = b
		}
	}
	const chunk = (type: string, data: Buffer) => {
		const length = Buffer.alloc(4)
		length.writeUInt32BE(data.length)
		const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
		const crc = Buffer.alloc(4)
		crc.writeUInt32BE(crc32(body))
		return Buffer.concat([length, body, crc])
	}
	const header = Buffer.alloc(13)
	header.writeUInt32BE(width, 0)
	header.writeUInt32BE(height, 4)
	header.set([8, 2, 0, 0, 0], 8)
	return Buffer.concat([
		Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
		chunk('IHDR', header),
		chunk('IDAT', deflateSync(rows)),
		chunk('IEND', Buffer.alloc(0)),
	])
}

function inside(x: number, y: number, box: [number, number, number, number]) {
	return x >= box[0] && y >= box[1] && x < box[0] + box[2] && y < box[1] + box[3]
}

export function pageShot(variant: 'confirmation' | 'banner' | 'account') {
	return png(480, 300, (x, y) => {
		if (y < 36) return [27, 36, 32]
		if (inside(x, y, [24, 12, 60, 12])) return [227, 235, 231]
		if (variant === 'banner' && inside(x, y, [24, 56, 432, 44])) {
			if (inside(x, y, [40, 70, 150, 16])) return [255, 255, 255]
			return [44, 97, 80]
		}
		if (variant === 'confirmation' && inside(x, y, [24, 60, 432, 120])) {
			if (inside(x, y, [44, 84, 180, 14]) || inside(x, y, [44, 112, 120, 22])) return [27, 36, 32]
			if (inside(x, y, [44, 150, 260, 8])) return [190, 200, 195]
			return [227, 239, 234]
		}
		if (variant === 'account' && inside(x, y, [24, 60, 200, 18])) return [27, 36, 32]
		for (let row = 0; row < 4; row++)
			if (inside(x, y, [24, 200 + row * 22, 432 - row * 70, 10])) return [221, 227, 223]
		return [246, 247, 245]
	})
}

type Color = [number, number, number]
type Layer = { color: Color } & (
	{ box: [number, number, number, number] } | { text: string; at: [number, number]; scale?: number }
)

// A made-up shop cart after the customer applies a coupon code, with text that reads at README width.
export function cartShot(code: string, accepted: boolean) {
	const ink: Color = [27, 36, 32]
	const muted: Color = [96, 108, 102]
	const line: Color = [214, 221, 217]
	const white: Color = [255, 255, 255]
	const green: Color = [44, 97, 80]
	const red: Color = [178, 40, 40]
	const right = (text: string, y: number): [number, number] => [464 - textWidth(text, 2), y]
	const totals: Array<[string, string]> = accepted
		? [
				['Subtotal', '400.00 PLN'],
				['SPRING40 (-40%)', '-160.00 PLN'],
				['Total', '240.00 PLN'],
			]
		: [
				['Subtotal', '400.00 PLN'],
				['Total', '400.00 PLN'],
			]
	const layers: Layer[] = [
		{ box: [0, 0, 480, 36], color: ink },
		{ text: 'Lamp shop', at: [16, 11], color: white },
		{ text: 'Cart (1)', at: right('Cart (1)', 11), color: white },
		{ text: 'Your cart', at: [16, 50], color: ink, scale: 3 },
		{ text: 'Your cart', at: [17, 50], color: ink, scale: 3 },
		{ box: [16, 84, 36, 36], color: line },
		{ box: [31, 92, 6, 18], color: muted },
		{ box: [24, 88, 20, 8], color: [214, 168, 60] },
		{ text: 'Desk lamp LAMP-01', at: [64, 95], color: ink },
		{ text: '400.00 PLN', at: right('400.00 PLN', 95), color: ink },
		{ box: [16, 132, 448, 1], color: line },
		{ text: 'Coupon code', at: [16, 144], color: muted },
		{ box: [16, 164, 196, 30], color: line },
		{ box: [17, 165, 194, 28], color: white },
		{ text: code, at: [26, 172], color: ink },
		{ box: [220, 164, 84, 30], color: green },
		{ text: 'Apply', at: [233, 172], color: white },
		accepted
			? { text: 'Code applied', at: [16, 202], color: green }
			: { text: 'Code not valid', at: [16, 202], color: red },
		{ box: [16, 222, 448, 1], color: line },
		...totals.flatMap(([label, value], index): Layer[] => {
			const y = 230 + index * 22
			const color = index === totals.length - 1 ? ink : muted
			return [
				{ text: label, at: [16, y], color },
				{ text: value, at: right(value, y), color },
			]
		}),
	]
	return png(480, 300, (x, y) => {
		for (const layer of layers.toReversed()) {
			const hit =
				'box' in layer
					? inside(x, y, layer.box)
					: isInk(layer.text, layer.at[0], layer.at[1], layer.scale ?? 2, x, y)
			if (hit) return layer.color
		}
		return [246, 247, 245]
	})
}

function evidence(store: Store, runId: string, name: string, content: string | Buffer) {
	const directory = join(store.workspace, '.checkmate', 'tmp', runId)
	mkdirSync(directory, { recursive: true })
	writeFileSync(join(directory, name), content)
	return `.checkmate/tmp/${runId}/${name}`
}

export type DemoFile = [string, string | Buffer]

export function check(
	store: Store,
	runId: string,
	reference: string,
	result: 'passed' | 'failed' | 'inconclusive' | undefined,
	observed: string,
	file: DemoFile,
	reason?: string
) {
	return checkFiles(store, runId, reference, result, observed, [file], reason)
}

export function checkFiles(
	store: Store,
	runId: string,
	reference: string,
	result: 'passed' | 'failed' | 'inconclusive' | undefined,
	observed: string,
	files: DemoFile[],
	reason?: string
) {
	const [testId, assertionId] = reference.split('.')
	return checkAssertion(store, agent, {
		runId,
		testId,
		assertionId,
		result,
		observed,
		reason,
		evidence: files.map(([name, content]) => ({ file: evidence(store, runId, name, content) })),
	})
}

export const demoVideo = Buffer.from(
	'GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQJChYECGFOAZwEAAAAAAAQXEU2bdLpNu4tTq4QVSalmU6yBoU27i1OrhBZUrmtTrIHYTbuMU6uEElTDZ1OsggE0TbuMU6uEHFO7a1OsggQB7AEAAAAAAABZAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmsirXsYMPQkBNgI1MYXZmNjMuMTYuMTAwV0GNTGF2ZjYzLjE2LjEwMESJiECjiAAAAAAAFlSua9euAQAAAAAAAE7XgQFzxYixoO0vcXVh0pyBACK1nIN1bmSIgQCGhVZfVlA4g4EBI+ODhA7msoDgkLCBoLqBWpqBAlWwhFW5gQFV7oEA7AEAAAAAAAACAAASVMNn/HNzoGPAgGfImkWjh0VOQ09ERVJEh41MYXZmNjMuMTYuMTAwc3PWY8CLY8WIsaDtL3F1YdJnyKFFo4dFTkNPREVSRIeUTGF2YzYzLjI0LjEwMCBsaWJ2cHhnyKFFo4hEVVJBVElPTkSHkzAwOjAwOjAyLjUwMDAwMDAwMAAfQ7Z1QkbngQCjQUmBAACAUA4AnQEqoABaAABHCIWFiIWEiAICAsSVC0r+XtxHldEB/oH2gboD+QG8A/wHeAeAB/SDgAf4D/D/v/XQDJmf9A1T78r/BrkAfhAevVI+XmfoABQmpbDzottWX27F+WwJltedJjW6xjepzZXkETHu6vWupCklH+fJdOPEAP7//tWkf/gF/943+kHN+lTwzfGwoCmn/f3ly/7TD0rgjq6EEMUQdzCKyLH+r/X3jXBSrb2rNXiCBkvinvkKJFMQ9h//921+kINfqTwuidXs1EEYzr/2PHo7V10Xecci6LlIUzvQ9r9tnoXR/yTzb/LNFzee///vG/x/Br0q8l0TqrQkuvbARwO6dH//SOLlFwoZy5TTm8uVTin6sjUtgE9wjwcefLnN/8SajeJp4Znk6Q2x2Y+NZogZ3Zl9yTcfRPzZYw+y/D2AAKOmgQD6ALECAAUQEAAYDOr/7DTeZObAircFbu2JAEeBoIT+7FzjYACjmIEB9AARAgAFEBAAGAAYWC+H6AiAnRYAAKOYgQLuABECAAUQEAAYABhYL/QACICBAAAAo5iBA+gAEQIABRAQABgAGFgv9AAIgIEAAACjmIEE4gARAgAFEBAAGAAYWC/0AAiAgQAAAKOYgQXcABECAAUQEAAYABhYL/QACICBAAAAo5eBBtYA8QEABRAQFGAAYWC/0ACRAx2QAKOYgQfQABECAAUQEAAYABhYL/QACICBAAAAo5iBCMoAEQIABRAQABgAGFgv9AAIgIEAAAAcU7trkbuPs4EAt4r3gQHxggG18IED',
	'base64'
)

export const demoArchive = Buffer.from([
	0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00, 0x08, 0x00, 0x21, 0x8c, 0x5a, 0x59, 0x00, 0x00, 0x00, 0x00, 0xff,
	0xfe, 0x01, 0x02, 0x03, 0x00, 0x00, 0x00, 0x74, 0x72, 0x61, 0x63, 0x65, 0x2e, 0x6a, 0x73, 0x6f, 0x6e, 0x00, 0x9c,
	0x8b, 0x07,
])

export function json(value: unknown) {
	return JSON.stringify(value, null, 2) + '\n'
}

function seedLogin(store: Store) {
	minutesAgo(4320)
	openPlan(store, agent, { planId: 'login', target: 'shop-local@1', request: loginRequest })
	savePlan(store, agent, { planId: 'login', candidate: loginCandidate })
	minutesAgo(4200)
	approvePlan(store, human, { reference: 'login@1', rationale: 'Both requirements have deterministic checks.' })
}

function seedLoginRun(store: Store) {
	minutesAgo(190)
	beginRun(store, agent, {
		runId: 'run-3',
		reference: 'login@1',
		tests: ['T1', 'T2'],
		build: 'fixture-build-2',
		instance: 'local',
	})
	check(store, 'run-3', 'T1.A1', 'passed', 'Account page shows "Test Customer".', [
		'T1-account.png',
		pageShot('account'),
	])
	check(store, 'run-3', 'T1.A2', undefined, 'HttpOnly', [
		'T1-cookie.txt',
		'Set-Cookie: sid=redacted; Path=/; HttpOnly; SameSite=Lax\n',
	])
	closeTest(store, agent, { runId: 'run-3', testId: 'T1' })
	check(store, 'run-3', 'T2.A1', undefined, '423', [
		'T2-lockout.json',
		json({ request: { attempt: 6 }, response: { status: 423 } }),
	])
	check(store, 'run-3', 'T2.A2', 'passed', 'Body says "Try again at 14:41."', [
		'T2-lockout-body.txt',
		'Your account is locked. Try again at 14:41.\n',
	])
	check(store, 'run-3', 'T2.A3', undefined, '200', [
		'T2-control.json',
		json({ request: { customer: 'other@example.test' }, response: { status: 200 } }),
	])
	closeTest(store, agent, { runId: 'run-3', testId: 'T2' })
	minutesAgo(180)
	finishRun(store, agent, {
		runId: 'run-3',
		completion: 'completed',
		cleanup: 'completed',
		cleanupReason: 'Closed the run browser session.',
	})
	minutesAgo(170)
	acceptResult(store, human, { runId: 'run-3', rationale: 'All checks passed with evidence.' })
}

function seedCheckout(store: Store) {
	minutesAgo(1560)
	openPlan(store, agent, { planId: 'checkout', target: 'shop-local@1', request: checkoutRequest })
	savePlan(store, agent, { planId: 'checkout', candidate: checkoutCandidate })
	minutesAgo(210)
	answerGap(store, human, {
		planId: 'checkout',
		gapId: 'G1',
		kind: 'clarify',
		value: 'The promotion replaces the loyalty credit. The expected total is 240 PLN.',
		source: 'oracle://pricing-decisions#spring40',
		rationale: 'Confirmed by the pricing owner on 10 November.',
	})
	answerGap(store, human, {
		planId: 'checkout',
		gapId: 'G3',
		kind: 'accept_assumption',
		value: 'The banner shows at all widths.',
		rationale: 'Same rule as the other promotions.',
	})
}

function seedRevision(store: Store) {
	minutesAgo(125)
	revisePlan(store, agent, {
		planId: 'checkout',
		delta: {
			tests: {
				T2: {
					assertions: [
						{
							check: 'The response status is HTTP 200.',
							checkKind: 'deterministic',
							observe: 'the HTTP status of the quote',
							expected: '200',
						},
						{
							check: 'totalPLN equals 240.',
							checkKind: 'deterministic',
							observe: 'totalPLN in the quote',
							expected: '240',
						},
						{
							check: 'No loyalty line in the quote.',
							checkKind: 'deterministic',
							observe: 'the discount lines in the quote',
							expected: 'none',
						},
					],
				},
			},
		},
	})
	minutesAgo(110)
	approvePlan(store, human, {
		reference: 'checkout@2',
		rationale: 'G1 is clarified. T3 waits for the refund answer; run the ready tests.',
	})
}

function seedCheckoutRun(store: Store) {
	minutesAgo(40)
	beginRun(store, agent, {
		runId: 'run-7',
		reference: 'checkout@2',
		tests: ['T1', 'T2', 'T4'],
		build: 'fixture-build-2',
		instance: 'local',
		partial: 'ready_only',
	})
	check(store, 'run-7', 'T1.A1', 'passed', 'Confirmation shows "Total: 400.00 PLN".', [
		'T1-confirmation.png',
		pageShot('confirmation'),
	])
	check(store, 'run-7', 'T1.A2', undefined, '1', [
		'T1-order.json',
		json({ orderId: 'fx-1042', lineItems: [{ sku: 'LAMP-01', quantity: 1, pricePLN: 400 }], totalPLN: 400 }),
	])
	closeTest(store, agent, { runId: 'run-7', testId: 'T1' })
	minutesAgo(30)
	const quote = json({
		request: { method: 'POST', path: '/api/quote', body: { code: 'SPRING40' } },
		response: {
			status: 200,
			body: {
				subtotalPLN: 400,
				discounts: [{ code: 'SPRING40', amountPLN: 160 }],
				loyaltyPLN: 20,
				totalPLN: 220,
			},
		},
	})
	check(store, 'run-7', 'T2.A1', undefined, '200', ['T2-quote-status.json', quote])
	const failed = checkFiles(store, 'run-7', 'T2.A4', undefined, '220', [
		['T2-quote.json', quote],
		[
			'T2-quote.yaml',
			'totalPLN: 220\nsubtotalPLN: 400\ndiscounts:\n  - code: SPRING40\n    amountPLN: 160\nloyaltyPLN: 20\n',
		],
		[
			'T2-server.txt',
			'POST /api/quote 200 12ms\npricing: SPRING40 applied (-160 PLN)\npricing: loyalty credit applied (-20 PLN)\n',
		],
		['T2-response-headers', 'HTTP/1.1 200 OK\ncontent-type: application/json\nx-pricing-rule: stack\n'],
		['T2-checkout.webm', demoVideo],
		['T2-trace.zip', demoArchive],
	])
	check(store, 'run-7', 'T2.A5', undefined, 'none', [
		'T2-quote-lines.txt',
		'Lines: SPRING40 −160 PLN\nNo loyalty line.\n',
	])
	recordFinding(store, agent, {
		runId: 'run-7',
		finding: {
			id: 'F1',
			type: 'defect',
			severity: 'high',
			assertionIds: ['T2.A4'],
			requirementIds: ['R2'],
			title: 'The promotion stacks with the loyalty credit',
			expected: 'totalPLN is 240: the promotion replaces the loyalty credit.',
			observed: 'totalPLN is 220: the quote subtracts both the promotion and the 20 PLN credit.',
			reproduction: [
				'Sign in as anna@example.test.',
				'Add LAMP-01 (400 PLN) to the cart.',
				'Apply the code SPRING40.',
				'Read totalPLN in the quote response.',
			],
			evidenceIds: failed.data.evidenceIds as string[],
			metadata: { jiraKey: 'SHOP-142', component: 'pricing', regression: true },
		},
	})
	closeTest(store, agent, { runId: 'run-7', testId: 'T2' })
	minutesAgo(22)
	check(store, 'run-7', 'T4.A1', 'passed', 'Banner visible above the cart.', ['T4-banner.png', pageShot('banner')])
	check(
		store,
		'run-7',
		'T4.A2',
		'inconclusive',
		'Banner text is cut off at "Save 4…".',
		['T4-banner-crop.png', pageShot('banner')],
		'The screenshot does not show the full rate.'
	)
	recordGap(store, agent, {
		runId: 'run-7',
		gap: {
			id: 'G4',
			severity: 'non_blocking',
			status: 'open',
			requirementIds: ['R4'],
			testIds: ['T4'],
			question: 'Must the banner text wrap instead of being cut off?',
			consequence: 'T4.A2 cannot show the full rate on a narrow banner.',
			decisionId: null,
		},
	})
	closeTest(store, agent, { runId: 'run-7', testId: 'T4' })
	minutesAgo(14)
	finishRun(store, agent, {
		runId: 'run-7',
		completion: 'completed',
		cleanup: 'completed',
		cleanupReason: 'Closed the run browser session. The fixture stores no records.',
	})
}

const accountRequest: PlanRequest = {
	objective: 'Verify that a customer can change the account profile.',
	requirements: [{ id: 'P1', text: 'A customer can change the display name.', source: 'brief://accounts#profile' }],
	sourceContext: [{ uri: 'brief://accounts', content: 'The profile page edits the display name.' }],
}

const accountCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'Change the display name',
			requirementIds: ['P1'],
			capability: 'browser',
			operations: ['sign_in'],
			dependsOn: [],
			body: 'Signed in as anna@example.test. Open the profile page and save a new display name.',
			assertions: [
				{
					id: 'A1',
					check: 'The header shows the new name.',
					checkKind: 'deterministic',
					observe: 'the name shown in the header after the save',
					expected: 'Test Customer',
				},
			],
		},
	],
	gaps: [],
}

const accountTitles = [
	'Change the display name',
	'Change the display name and reload',
	'Change the display name on the profile page',
	'Save a new display name',
	'Save a new display name and reload',
	'Save a new display name from the profile page',
	'Save a new display name and see it in the header',
]

function seedAccount(store: Store) {
	minutesAgo(3000)
	openPlan(store, agent, { planId: 'account', target: 'shop-local@1', request: accountRequest })
	savePlan(store, agent, { planId: 'account', candidate: accountCandidate })
	for (const [index, title] of accountTitles.slice(1).entries()) {
		const revision = index + 1
		minutesAgo(2900 - index * 100)
		approvePlan(store, human, { reference: `account@${revision}`, rationale: 'The check is clear.' })
		const candidate = planCandidate(planDetail(store, 'account').plan)
		candidate.tests[0].title = title
		editPlan(store, agent, { reference: `account@${revision}`, candidate })
	}
	approvePlan(store, human, { reference: `account@${accountTitles.length}`, rationale: 'The check is clear.' })
}

function seedSearch(store: Store) {
	minutesAgo(50)
	openPlan(store, agent, { planId: 'search', target: 'shop-local@1', request: searchRequest })
	savePlan(store, agent, { planId: 'search', candidate: searchCandidate })
}

function seedStartedRun(store: Store) {
	minutesAgo(5)
	beginRun(store, agent, {
		runId: 'run-8',
		reference: 'login@1',
		tests: ['T1', 'T2'],
		build: 'fixture-build-3',
		instance: 'staging',
	})
	minutesAgo(3)
	check(store, 'run-8', 'T1.A1', 'passed', 'Account page shows "Test Customer".', [
		'T1-account.png',
		pageShot('account'),
	])
}

export function seedDemo(workspace: string) {
	const store = openStore(workspace)
	try {
		withDemoClock(() => seedAll(store))
	} finally {
		closeStore(store)
	}
}

function seedAll(store: Store) {
	minutesAgo(5000)
	const value = profile()
	openTarget(store, agent, {
		targetId: value.targetId,
		entryPoints: value.entryPoints,
		capabilities: value.capabilities,
		allowedOperations: value.allowedOperations,
	})
	saveTarget(store, agent, { targetId: value.targetId, profile: value })
	addInstance(store, agent, {
		targetId: value.targetId,
		instanceId: 'preview',
		instance: { entries: { web: 'http://127.0.0.1:4100' }, environment: 'Old preview build' },
	})
	addInstance(store, agent, {
		targetId: value.targetId,
		instanceId: 'local',
		instance: { entries: { web: 'http://127.0.0.1:4173' }, environment: 'Local fixture' },
	})
	addInstance(store, agent, {
		targetId: value.targetId,
		instanceId: 'staging',
		instance: {
			entries: { web: 'https://staging.shop.example' },
			environment: 'Shared staging',
			references: ['STAGING_LOGIN'],
		},
	})
	retireInstance(store, agent, { targetId: value.targetId, instanceId: 'preview' })
	seedLogin(store)
	seedAccount(store)
	seedCheckout(store)
	seedLoginRun(store)
	seedRevision(store)
	seedSearch(store)
	seedCheckoutRun(store)
	seedStartedRun(store)
	seedTakenWork(store)
}

function seedTakenWork(store: Store) {
	const work = openWork(store, 'oracle').find(
		(item) => item.dedupeKey === currentAnswerWait(store, 'checkout', 'G4').key
	)!
	claimWork(store, 'oracle-bot', {
		workId: work.workId,
		consumer: 'oracle-bot',
		kind: 'external',
		claimSeconds: 86400,
	})
}

export const showcasePlans: Array<{ planId: string; request: PlanRequest; tests: Array<[string, string, string]> }> = [
	{
		planId: 'shipping',
		request: {
			objective: 'Verify delivery fees and the delivery date on the confirmation.',
			requirements: [
				{ id: 'H1', text: 'Standard delivery is free above 200 PLN.', source: 'brief://shipping#free' },
				{ id: 'H2', text: 'Express delivery costs 25 PLN.', source: 'brief://shipping#express' },
				{ id: 'H3', text: 'The confirmation shows the delivery date.', source: 'brief://shipping#date' },
			],
			sourceContext: [{ uri: 'brief://shipping', content: 'Free standard delivery above 200 PLN.' }],
		},
		tests: [
			['H1', 'Free standard delivery', 'The delivery fee is 0 PLN for a 240 PLN cart.'],
			['H2', 'Express fee', 'The delivery fee is 25 PLN for express delivery.'],
			['H3', 'Delivery date', 'The confirmation shows a delivery date.'],
		],
	},
	{
		planId: 'returns',
		request: {
			objective: 'Verify the return form and the return label.',
			requirements: [
				{
					id: 'N1',
					text: 'A customer can start a return from the order page.',
					source: 'brief://returns#start',
				},
				{ id: 'N2', text: 'The return label is a PDF download.', source: 'brief://returns#label' },
			],
			sourceContext: [{ uri: 'brief://returns', content: 'Returns start from the order page.' }],
		},
		tests: [
			['N1', 'Start a return', 'The order page opens the return form.'],
			['N2', 'Return label', 'The label downloads as a PDF.'],
		],
	},
]

const coupons: PlanRequest = {
	objective: 'Verify coupon codes: one per order, expiry, case, and totals.',
	requirements: [
		{ id: 'C1', text: 'One coupon applies per order.', source: 'ticket://SHOP-412#one' },
		{ id: 'C2', text: 'An expired code is refused.', source: 'ticket://SHOP-412#expiry' },
		{ id: 'C3', text: 'A code is not case sensitive.', source: 'ticket://SHOP-412#case' },
		{ id: 'C4', text: 'A coupon never makes the total negative.', source: 'ticket://SHOP-412#total' },
	],
	sourceContext: [{ uri: 'ticket://SHOP-412', content: 'Coupon rules for checkout.' }],
}

function explore(
	store: Store,
	planId: string,
	explorationId: string,
	build: string,
	minutes: number,
	found: Record<string, unknown[]>
) {
	minutesAgo(minutes)
	openExploration(store, 'checkmate', { planId, build, explorationId, instance: 'local' })
	event(store, explorationId, { step: 'start', detail: { ...launch, explorers: Object.keys(found).length } })
	event(store, explorationId, { step: 'supervisor', detail: { pid: process.pid } })
	for (const explorer of Object.keys(found)) launched(store, explorationId, explorer)
	minutesAgo(minutes - 20)
	for (const [explorer, list] of Object.entries(found)) ended(store, explorationId, explorer, list)
	minutesAgo(minutes - 30)
	done(store, explorationId)
}

function criterion(id: string, rule: string, verdict: 'ok' | 'wrong', saw: string) {
	return { kind: 'criterion', id, rule, text: `Checked ${rule}.`, verdict, saw }
}

function defect(id: string, rule: string, severity: string, title: string, expected: string, actual: string) {
	return {
		kind: 'defect',
		id,
		rule,
		severity,
		title,
		expected,
		actual,
		steps: ['Open the shop.', 'Follow the rule.'],
	}
}

export function acceptedPlan(store: Store, plan: (typeof showcasePlans)[number], minutes: number, runId: string) {
	minutesAgo(minutes)
	openPlan(store, agent, { planId: plan.planId, target: 'shop-local@1', request: plan.request })
	savePlan(store, agent, {
		planId: plan.planId,
		candidate: {
			tests: plan.tests.map(([rule, title, check], index) => ({
				id: `T${index + 1}`,
				title,
				requirementIds: [rule],
				capability: 'browser',
				operations: ['read_catalog'],
				dependsOn: [],
				body: `Check that ${check.charAt(0).toLowerCase()}${check.slice(1)}`,
				assertions: [{ id: 'A1', check, checkKind: 'agent_observation' }],
			})),
			gaps: [],
		},
	})
	minutesAgo(minutes - 10)
	approvePlan(store, human, { reference: `${plan.planId}@1`, rationale: 'Each rule has a clear check.' })
	const rules = plan.tests.map(([rule, , check]) => [rule, check])
	explore(store, plan.planId, `${runId}-x1`, 'fixture-build-1', minutes - 30, {
		e1: rules.map(([rule, check], index) =>
			criterion(`C${index + 1}`, rule, index === 1 ? 'wrong' : 'ok', index === 1 ? 'Not yet.' : check)
		),
	})
	explore(store, plan.planId, `${runId}-x2`, 'fixture-build-2', minutes - 120, {
		e1: rules.map(([rule, check], index) => criterion(`C${index + 11}`, rule, 'ok', check)),
	})
	minutesAgo(minutes - 160)
	beginRun(store, agent, { runId, reference: `${plan.planId}@1`, build: 'fixture-build-2', instance: 'local' })
	plan.tests.forEach(([, , text], index) => {
		check(store, runId, `T${index + 1}.A1`, 'passed', text, [`T${index + 1}.txt`, `${text}\n`])
		closeTest(store, agent, { runId, testId: `T${index + 1}` })
	})
	finishRun(store, agent, {
		runId,
		completion: 'completed',
		cleanup: 'completed',
		cleanupReason: 'Nothing to clean.',
	})
	minutesAgo(minutes - 180)
	acceptResult(store, human, { runId, rationale: 'Every check passed with evidence.' })
}

function seedShowcasePlans(store: Store, screenshot: Buffer) {
	acceptedPlan(store, showcasePlans[0], 900, 'run-4')
	acceptedPlan(store, showcasePlans[1], 700, 'run-5')
	minutesAgo(2000)
	openPlan(store, agent, { planId: 'coupons', target: 'shop-local@1', request: coupons })
	explore(store, 'coupons', 'x-3', 'fixture-build-1', 1500, {
		k1: [
			criterion('C1', 'C2', 'ok', 'WINTER10 is refused after its end date.'),
			criterion('C2', 'C3', 'wrong', 'spring40 is refused.'),
			defect('D1', 'C1', 'critical', 'Two coupons stack on one order', 'One coupon applies.', 'Both apply.'),
			defect('D2', 'C4', 'high', 'A large coupon gives a negative total', 'The total is 0 PLN.', '-40 PLN.'),
		],
	})
	explore(store, 'coupons', 'x-4', 'fixture-build-2', 300, {
		k1: [
			{ kind: 'verdict', defect: 'D1', result: 'fixed' },
			{ kind: 'verdict', defect: 'D2', result: 'not_fixed' },
			criterion('C3', 'C1', 'ok', 'The second code is refused.'),
			criterion('C4', 'C2', 'ok', 'WINTER10 is refused after its end date.'),
			{
				kind: 'defect',
				id: 'D3',
				rule: 'C3',
				severity: 'high',
				title: 'A lower-case code is refused',
				expected: 'spring40 applies like SPRING40.',
				actual: 'spring40 shows "Code not valid".',
				steps: ['Add LAMP-01 (400 PLN) to the cart.', 'Apply spring40.', 'Apply SPRING40.'],
				evidence: [
					evidence(store, 'x-4', 'k1-lower-case.png', cartShot('spring40', false)),
					evidence(store, 'x-4', 'k1-upper-case.png', cartShot('SPRING40', true)),
					evidence(
						store,
						'x-4',
						'k1-coupon-api.txt',
						'POST /api/coupon {"code":"spring40"} 422 unknown code\\n' +
							'POST /api/coupon {"code":"SPRING40"} 200 discount 160.00 PLN\\n'
					),
				],
			},
			{
				kind: 'question',
				id: 'Q1',
				rule: 'C3',
				blocking: true,
				question: 'Must a code with a trailing space still apply?',
			},
		],
	})
	explore(store, 'checkout', 'x-1', 'fixture-build-1', 400, {
		q1: [
			criterion('C1', 'R1', 'ok', 'Confirmation shows "Total: 400.00 PLN".'),
			defect(
				'D1',
				'R2',
				'high',
				'The promotion stacks with the loyalty credit',
				'Total 240 PLN.',
				'Total 220 PLN.'
			),
			defect('D2', 'R4', 'medium', 'The checkout page has no promotion banner', 'A banner.', 'No banner.'),
		],
	})
	explore(store, 'checkout', 'x-2', 'fixture-build-2', 60, {
		q1: [
			{ kind: 'verdict', defect: 'D1', result: 'not_fixed' },
			{ kind: 'verdict', defect: 'D2', result: 'fixed' },
			criterion('C2', 'R1', 'ok', 'Confirmation shows "Total: 400.00 PLN".'),
			criterion('C3', 'R4', 'ok', 'Banner visible above the cart.'),
		],
		a1: [
			{
				kind: 'defect',
				id: 'D1',
				title: 'Two coupons stack',
				severity: 'high',
				expected: 'One coupon applies.',
				actual: 'Both coupons apply.',
				suspected: true,
				steps: ['Add LAMP-01 (400 PLN) to the cart.', 'Apply SPRING40.', 'Apply WELCOME10.', 'Read the total.'],
				evidence: [
					evidence(store, 'x-2', 'a1-checkout.png', screenshot),
					evidence(
						store,
						'x-2',
						'a1-quote.json',
						json({
							request: { method: 'POST', path: '/api/quote', body: { codes: ['SPRING40', 'WELCOME10'] } },
							response: {
								status: 200,
								body: {
									subtotalPLN: 400,
									discounts: [
										{ code: 'SPRING40', amountPLN: 160 },
										{ code: 'WELCOME10', amountPLN: 40 },
									],
									totalPLN: 200,
								},
							},
						})
					),
				],
			},
		],
	})
}

const quoteRequest: PlanRequest = {
	objective: 'Verify that a sales user can build and send a quote.',
	requirements: [{ id: 'Q1', text: 'A sales user can send a quote to a lead.', source: 'ticket://CRM-88#send' }],
	sourceContext: [{ uri: 'ticket://CRM-88', content: 'Sales users send quotes from the lead page.' }],
}

function crmProfile(): Profile {
	return {
		...profile(),
		targetId: 'crm-local',
		entryPoints: [{ name: 'web', kind: 'url', purpose: 'CRM web application.' }],
		leases: { account: { per: 'work', required: true } },
	}
}

function seedCrmTarget(store: Store) {
	minutesAgo(600)
	const value = crmProfile()
	openTarget(store, agent, {
		targetId: value.targetId,
		entryPoints: value.entryPoints,
		capabilities: value.capabilities,
		allowedOperations: value.allowedOperations,
	})
	saveTarget(store, agent, { targetId: value.targetId, profile: value })
	addInstance(store, agent, {
		targetId: value.targetId,
		instanceId: 'local',
		instance: { entries: { web: 'http://127.0.0.1:4300' }, environment: 'Local CRM fixture', slots: 2 },
	})
	addInstance(store, agent, {
		targetId: value.targetId,
		instanceId: 'empty',
		instance: { entries: { web: 'http://127.0.0.1:4301' }, environment: 'CRM with no accounts' },
	})
	addResource(store, agent, {
		targetId: value.targetId,
		instanceId: 'local',
		kind: 'account',
		resourceId: 'acc1',
		resource: { facts: 'Sales user with one open lead.', references: ['CRM_SALES_LOGIN'] },
	})
}

function leasedTest(store: Store, planId: string, instance: string, minutes: number) {
	minutesAgo(minutes)
	openPlan(store, agent, { planId, target: 'crm-local@1', request: quoteRequest })
	const started = startExploration(
		store,
		human,
		{ planId, build: 'crm-build-1', instance, level: 'smoke', allow: ['Read'], claudeArgs: [] },
		process.env
	).data as { workId: string; explorationId: string }
	minutesAgo(minutes - 2)
	const token = claimWork(store, 'ci', {
		workId: started.workId,
		consumer: 'ci',
		kind: 'external',
		claimSeconds: 86400,
	}).data.token as string
	requestLeases(store, 'ci', { token })
	return started
}

function seedLeases(store: Store) {
	seedCrmTarget(store)
	const held = leasedTest(store, 'crm-quotes', 'local', 48)
	const waiting = leasedTest(store, 'crm-leads', 'local', 44)
	const refused = leasedTest(store, 'crm-export', 'empty', 40)
	return { held, waiting, refused }
}

function openWorkOf(store: Store, service: string, dedupeKey: string) {
	return openWork(store, service).find((item) => item.dedupeKey === dedupeKey)!.workId
}

function seedFailedOracleWork(store: Store) {
	minutesAgo(90)
	const workId = openWorkOf(store, 'oracle', currentAnswerWait(store, 'checkout', 'G2').key)
	const token = claimWork(store, 'oracle-bot', {
		workId,
		consumer: 'oracle-bot',
		kind: 'external',
		claimSeconds: 3600,
	}).data.token as string
	minutesAgo(85)
	failWork(store, 'oracle-bot', {
		token,
		cause: 'refused',
		reasons: ['The pricing brief does not name a refund window.'],
	})
	return workId
}

function seedExpiredOracleWork(store: Store) {
	const workId = openWork(store, 'oracle').find(
		(item) => item.type === 'oracle.answer' && item.subject === 'coupons'
	)!.workId
	for (let attempt = 0; attempt < 10; attempt++) {
		minutesAgo(400 - attempt * 10)
		claimWork(store, 'oracle-bot', { workId, consumer: 'oracle-bot', kind: 'external', claimSeconds: 60 })
	}
	minutesAgo(250)
	settleWork(store)
	return workId
}

function seedFencedSession(store: Store) {
	minutesAgo(12)
	openPlan(store, agent, { planId: 'crm-fence', target: 'crm-local@1', request: quoteRequest })
	const env = { ...process.env, [claudeSessionName]: 'host-1' }
	const started = startExploration(
		store,
		human,
		{
			planId: 'crm-fence',
			build: 'crm-build-1',
			instance: 'local',
			level: 'smoke',
			allow: ['Read'],
			claudeArgs: [],
			session: true,
		},
		env
	).data as { workId: string; explorationId: string }
	minutesAgo(10)
	nextActions(store, human, started.explorationId, env)
	minutesAgo(5)
	stopExploration(store, human, { explorationId: started.explorationId, reason: 'Wrong build.' })
	return started.workId
}

function planModeRequest(objective: string, build?: string): PlanRequest {
	return {
		objective,
		requirements: [{ id: 'W1', text: objective, source: 'ticket://SHOP-500#rule' }],
		sourceContext: [{ uri: 'ticket://SHOP-500', content: objective }],
		mode: 'plan',
		...(build ? { build } : {}),
	}
}

const giftCardCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'Pay with a gift card',
			requirementIds: ['W1'],
			capability: 'browser',
			operations: ['create_fixture_order'],
			dependsOn: [],
			body: 'A gift card with 100 PLN. Pay a 60 PLN order with the gift card.',
			assertions: [{ id: 'A1', check: 'The card keeps 40 PLN.', checkKind: 'agent_observation' }],
		},
	],
	gaps: [
		{
			id: 'G1',
			severity: 'blocking',
			status: 'open',
			requirementIds: ['W1'],
			testIds: ['T1'],
			question: 'Can a customer pay one order with two gift cards?',
			consequence: 'The split payment is not tested.',
			decisionId: null,
		},
	],
}

function qaRequest(type: 'qa.plan' | 'qa.execute', subject: string, instance?: string) {
	return { type, subject, instance, allow: [], claudeArgs: [], nativeTools: false }
}

const aiOracle = 'oracle:built-in-ai-claude'

// The built-in AI Oracle answers a gap under its own claim, as its runner does: it reports usage, then decides.
function aiAnswer(store: Store, input: Parameters<typeof answerGap>[2]) {
	const workId = openWorkOf(store, 'oracle', currentAnswerWait(store, input.planId, input.gapId).key)
	const token = claimWork(store, aiOracle, { workId, consumer: aiOracle, kind: 'builtin' }).data.token as string
	reportWork(store, aiOracle, {
		token,
		seq: 1,
		items: [{ kind: 'usage', observedModels: ['claude-sonnet-5-5'], costUsd: 0.18 }],
	})
	guardWrites(store, { CHECKMATE_WORK: token })
	try {
		answerGap(store, aiOracle, input)
	} finally {
		store.work = undefined
		store.authorize = undefined
	}
	return workId
}

function seedPlanModes(store: Store) {
	minutesAgo(240)
	openPlan(store, agent, {
		planId: 'catalog-import',
		target: 'shop-local@1',
		request: planModeRequest('Verify the catalog import of a supplier file.', 'catalog-build-1'),
	})
	minutesAgo(230)
	openPlan(store, agent, {
		planId: 'wishlist',
		target: 'shop-local@1',
		request: planModeRequest('Verify that a customer can keep a wishlist.', 'wishlist-build-1'),
	})
	const build = requestFactoryBuild(store, human, { planId: 'wishlist' }).data.workId as string
	minutesAgo(220)
	openPlan(store, agent, {
		planId: 'loyalty',
		target: 'shop-local@1',
		request: planModeRequest('Verify that orders earn loyalty points.', 'fixture-build-4'),
	})
	const plan = requestQaWork(store, human, qaRequest('qa.plan', 'loyalty', 'fix-4'), {}).data.workId as string
	minutesAgo(200)
	takeWork(store, 'dana', { workId: plan })
	minutesAgo(180)
	openPlan(store, agent, {
		planId: 'gift-cards',
		target: 'shop-local@1',
		request: planModeRequest('Verify payment with a gift card.'),
	})
	savePlan(store, agent, { planId: 'gift-cards', candidate: giftCardCandidate })
	const routes = {
		...defaultServices,
		qa: { consumer: 'human' as const },
		next: { ...defaultServices.next, reviseAfterAnswer: true },
	}
	saveServices(store, human, {
		...routes,
		types: { 'oracle.answer': { consumer: 'builtin', confirmed: 'ai-oracle', harness: 'claude' } },
	})
	minutesAgo(170)
	const ai = aiAnswer(store, {
		planId: 'gift-cards',
		gapId: 'G1',
		kind: 'clarify',
		value: 'One gift card for each order.',
		source: 'oracle://payments#gift-cards',
		rationale: 'The payment provider takes one card.',
	})
	saveServices(store, human, routes)
	// The route change withdrew the live claim of checkout G4. Take it again.
	seedTakenWork(store)
	const linked = planLinks(store, 'gift-cards')[0].workId as string
	return { build, plan, linked, ai }
}

const returnsCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'A clerk approves a return',
			requirementIds: ['W1'],
			capability: 'browser',
			operations: ['create_fixture_order'],
			dependsOn: [],
			body: 'Given a **delivered order**, when the buyer asks for a return, then a clerk approves it.',
			assertions: [],
			steps: [
				{
					id: 'S1',
					body: 'Sign in as the buyer. Ask to return the delivered order.',
					accountRole: { label: 'buyer' },
					assertions: [
						{ id: 'A1', check: 'The order shows the return as requested.', checkKind: 'agent_observation' },
					],
				},
				{
					id: 'S2',
					body: 'Sign in as the clerk. Approve the return.',
					accountRole: { label: 'clerk', kind: 'account' },
					assertions: [
						{ id: 'A2', check: 'The return shows as approved.', checkKind: 'agent_observation' },
						{
							id: 'A3',
							check: 'The refund is the order total.',
							checkKind: 'deterministic',
							observe: 'Refund amount',
							expected: '400 PLN',
						},
					],
				},
			],
		},
		{
			id: 'T2',
			title: 'A return after 30 days is refused',
			requirementIds: ['W1'],
			capability: 'browser',
			operations: ['create_fixture_order'],
			dependsOn: [],
			body: 'Ask to return an order delivered 31 days ago.',
			assertions: [{ id: 'A1', check: 'The shop refuses the return.', checkKind: 'agent_observation' }],
		},
	],
	gaps: [],
}

// A plan with steps for the step editor, the step-aware test cards, and a run in progress. Also one archived plan.
function seedStepPlans(store: Store) {
	minutesAgo(90)
	openPlan(store, agent, {
		planId: 'return-approval',
		target: 'shop-local@1',
		request: {
			...planModeRequest('Verify that a clerk can approve a return.'),
			references: ['SHOP-512', 'Spec https://github.com/acme/shop/issues/512'],
		},
	})
	savePlan(store, agent, { planId: 'return-approval', candidate: returnsCandidate })
	approvePlan(store, human, { reference: 'return-approval@1', rationale: 'Each step has a check.' })
	minutesAgo(60)
	beginRun(store, agent, {
		runId: 'run-12',
		reference: 'return-approval@1',
		build: 'fixture-build-4',
		instance: 'local',
	})
	minutesAgo(400)
	openPlan(store, agent, {
		planId: 'banner-copy',
		target: 'shop-local@1',
		request: planModeRequest('Verify the copy of the summer banner.'),
	})
	archiveRecord(store, human, { kind: 'plan', id: 'banner-copy', archived: true })
}

function take(store: Store, workId: string) {
	const token = takeWork(store, human, { workId }).data.token as string
	keepClaimToken(store.workspace, workId, token)
	return token
}

const giftWrapRequest: PlanRequest = {
	objective: 'Verify the gift wrap option and its fee.',
	requirements: [
		{ id: 'K1', text: 'Gift wrap adds 10 PLN to the order.', source: 'ticket://SHOP-77#fee' },
		{ id: 'K2', text: 'The confirmation names the gift wrap.', source: 'ticket://SHOP-77#confirmation' },
	],
	sourceContext: [{ uri: 'ticket://SHOP-77', content: 'Gift wrap costs 10 PLN.' }],
}

const giftWrapCandidate: PlanCandidate = {
	tests: [
		{
			id: 'T1',
			title: 'Gift wrap fee',
			requirementIds: ['K1'],
			capability: 'http',
			operations: ['create_fixture_order'],
			dependsOn: [],
			body: 'Cart with one 300 PLN item. Add gift wrap and read the quote.',
			assertions: [
				{
					id: 'A1',
					check: 'totalPLN equals 310.',
					checkKind: 'deterministic',
					observe: 'totalPLN in the quote',
					expected: '310',
				},
			],
		},
		{
			id: 'T2',
			title: 'Gift wrap on the confirmation',
			requirementIds: ['K2'],
			capability: 'http',
			operations: ['create_fixture_order'],
			dependsOn: [],
			body: 'An order with gift wrap. Read the order confirmation.',
			assertions: [
				{
					id: 'A1',
					check: 'The confirmation lists the gift wrap line.',
					checkKind: 'deterministic',
					observe: 'the gift wrap line of the confirmation',
					expected: 'present',
				},
			],
		},
	],
	gaps: [],
}

function failedRun(store: Store, runId: string, testId: string, observed: string, title: string) {
	beginRun(store, agent, {
		runId,
		reference: 'gift-wrap@1',
		tests: [testId],
		build: 'fixture-build-2',
		instance: 'local',
	})
	const failed = check(store, runId, `${testId}.A1`, undefined, observed, [`${testId}.json`, json({ observed })])
	recordFinding(store, agent, {
		runId,
		finding: {
			id: 'F1',
			type: 'defect',
			severity: 'medium',
			assertionIds: [`${testId}.A1`],
			requirementIds: [testId === 'T1' ? 'K1' : 'K2'],
			title,
			expected: giftWrapCandidate.tests.find((test) => test.id === testId)!.assertions[0].check,
			observed: `The run observed ${observed}.`,
			reproduction: ['Add LAMP-01 to the cart.', 'Choose gift wrap.', 'Place the order.'],
			evidenceIds: failed.data.evidenceIds as string[],
		},
	})
	closeTest(store, agent, { runId, testId })
	finishRun(store, agent, {
		runId,
		completion: 'completed',
		cleanup: 'completed',
		cleanupReason: 'Nothing to clean.',
	})
}

function seedFixes(store: Store) {
	minutesAgo(340)
	openPlan(store, agent, { planId: 'gift-wrap', target: 'shop-local@1', request: giftWrapRequest })
	savePlan(store, agent, { planId: 'gift-wrap', candidate: giftWrapCandidate })
	approvePlan(store, human, { reference: 'gift-wrap@1', rationale: 'Both checks are deterministic.' })
	minutesAgo(330)
	failedRun(store, 'run-10', 'T1', '300', 'Gift wrap adds no fee')
	minutesAgo(320)
	const delivered = requestFactoryFix(store, human, { planId: 'gift-wrap' }).data.workId as string
	minutesAgo(310)
	const token = take(store, delivered)
	minutesAgo(290)
	finishWork(store, human, {
		token,
		reply: {
			build: 'fixture-build-4',
			instanceId: 'fix-4',
			instance: { entries: { web: 'http://127.0.0.1:4184' }, environment: 'Fix of the gift wrap fee' },
		},
	})
	minutesAgo(280)
	failedRun(store, 'run-11', 'T2', 'absent', 'The confirmation has no gift wrap line')
	minutesAgo(270)
	const open = requestFactoryFix(store, human, { planId: 'gift-wrap' }).data.workId as string
	minutesAgo(265)
	take(store, open)
	return { delivered, open }
}

function seedRuns(store: Store) {
	minutesAgo(16)
	const execute = requestQaWork(store, human, qaRequest('qa.execute', 'run-8'), {}).data.workId as string
	minutesAgo(12)
	beginRun(store, agent, {
		runId: 'run-9',
		reference: 'account@7',
		tests: ['T1'],
		build: 'fixture-build-3',
		instance: 'local',
	})
	return execute
}

function chatContext(planId: string | null = null): RequestContext {
	return planId ? { planId, record: null, planChat: true } : { planId: null, record: null, page: 'plans' }
}

function ask(store: Store, text: string, context: RequestContext, chatId?: string | null) {
	return requestOf(store, askRequest(store, human, { text, context, chatId }))!
}

function answer(store: Store, workId: string, text: string) {
	const token = claimBuiltinWork(store, workId).data.token as string
	finishWork(store, 'assistant:claude', { token, reply: { answer: text } })
}

function seedEndedTurns(store: Store) {
	minutesAgo(26)
	const first = ask(store, 'Which plans wait on me today?', chatContext(), null)
	answer(store, first.workId, 'Two plans wait on you: checkout needs an answer to G2, and search waits for approval.')
	minutesAgo(24)
	const failed = ask(store, 'Summarize run-7 for the release notes.', chatContext(), first.conversation)
	const token = claimBuiltinWork(store, failed.workId).data.token as string
	failWork(store, 'assistant:claude', {
		token,
		cause: 'agent_unavailable',
		reasons: ['Claude Code stopped: the session limit is reached.'],
	})
	minutesAgo(23)
	const stopped = ask(store, 'Draft a bug report for F1.', chatContext(), first.conversation)
	cancelWork(store, human, { workId: stopped.workId, reason: 'Stopped by you.' })
	minutesAgo(10)
	const planChat = ask(store, 'Why does G2 block the refund test?', chatContext('checkout'), null)
	answer(store, planChat.workId, 'T3 has no assertion until the refund window is known. G2 asks for that window.')
	return { ended: first.conversation, failed: failed.id, planChat: planChat.conversation }
}

function seedLiveTurns(store: Store) {
	minutesAgo(0)
	const running = ask(store, 'Compare run-3 and run-8 for the login plan.', chatContext(), null)
	claimBuiltinWork(store, running.workId)
	ask(store, 'Then list the failed checks of run-8.', chatContext(), running.conversation)
	return { live: running.conversation, running: running.id }
}

function seedPermissionHistory(store: Store) {
	minutesAgo(58)
	const commands = ['npx playwright-cli open http://127.0.0.1:4173', 'curl -s http://127.0.0.1:4173/api/quote']
	const ids = commands.map((command) => {
		const made = requestPermission(store, {
			askerId: 'x-2',
			who: 'q1',
			tool: 'Bash',
			input: { command },
			suggestions: [],
			cwd: store.workspace,
		})
		decidePermission(store, human, { askerId: 'x-2', requestId: made.id, decision: 'allow' })
		return made.id
	})
	return `/permissions/x-2/${ids[0]}`
}

function seedServiceStates(store: Store) {
	seedShowcasePlans(store, pageShot('confirmation'))
	minutesAgo(800)
	saveServices(store, human, { ...defaultServices, qa: { consumer: 'human' } })
	const expired = seedExpiredOracleWork(store)
	const fixes = seedFixes(store)
	const modes = seedPlanModes(store)
	const failed = seedFailedOracleWork(store)
	const decided = seedPermissionHistory(store)
	const leases = seedLeases(store)
	const execute = seedRuns(store)
	seedStepPlans(store)
	const chats = seedEndedTurns(store)
	const fenced = seedFencedSession(store)
	const live = seedLiveTurns(store)
	return {
		work: {
			factoryBuild: modes.build,
			qaPlan: modes.plan,
			qaExecute: execute,
			oracleAnswer: openWorkOf(store, 'oracle', currentAnswerWait(store, 'checkout', 'G4').key),
			factoryFix: fixes.open,
			factoryDelivered: fixes.delivered,
			failed,
			expired,
			leaseWait: leases.waiting.workId,
			fenced,
			linked: modes.linked,
			aiDecision: modes.ai,
		},
		explorations: { leaseWait: leases.waiting.explorationId },
		chats: { ...chats, ...live },
		permissions: { decided },
	}
}

export type ServiceStates = ReturnType<typeof seedServiceStates>

export function seedServices(workspace: string) {
	const store = openStore(workspace)
	try {
		let seeded: ServiceStates | undefined
		withDemoClock(() => (seeded = seedServiceStates(store)))
		return seeded!
	} finally {
		closeStore(store)
	}
}

// Damages the store by hand: the approval work of plan search gets a body that is not JSON. Needs you names it as a
// problem and shows the other waits. Other pages read all open work, so the screenshots take this state last.
export function damageOracleWork(workspace: string) {
	const store = openStore(workspace)
	try {
		const trigger = store.db
			.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'work_update'")
			.get() as { sql: string }
		store.db.exec('DROP TRIGGER work_update')
		store.db.prepare("UPDATE work SET body = '{' WHERE type = 'oracle.approve' AND subject = 'search'").run()
		store.db.exec(trigger.sql)
	} finally {
		closeStore(store)
	}
}
