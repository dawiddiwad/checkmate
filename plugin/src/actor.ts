import { execFileSync } from 'node:child_process'
import { userInfo } from 'node:os'

export const requestVariable = 'CHECKMATE_REQUEST'

export function requestOfEnv(env: Record<string, string | undefined>) {
	const named = env[requestVariable]?.trim()
	return named && /^R[1-9][0-9]{0,8}$/.test(named) ? named : undefined
}

export function hostSession(env: NodeJS.ProcessEnv) {
	return env.CHECKMATE_HOST_SESSION === '1' || requestOfEnv(env) !== undefined
}

export function defaultActor(workspace: string, env: Record<string, string | undefined>) {
	const named = env.CHECKMATE_ACTOR?.trim()
	if (named) return named
	try {
		const name = execFileSync('git', ['config', 'user.name'], {
			cwd: workspace,
			env,
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'ignore'],
		}).trim()
		if (name) return name
	} catch {}
	try {
		return userInfo().username
	} catch {
		return undefined
	}
}

// A stored record that a command of a person acts on. A proposal stores the stamp of each one.
export type Subject = {
	kind:
		| 'plan'
		| 'work'
		| 'run'
		| 'exploration'
		| 'claim'
		| 'gap'
		| 'permission'
		| 'settings'
		| 'target'
		| 'lease policy'
		| 'cleanup'
		| 'cleanups'
		| 'fence'
	id: string
}
type Parsed = Record<string, string | string[] | boolean>
type PersonRule = {
	subjects: (args: Parsed) => Subject[]
	// Only these uses of the command are for a person. Without it, every use is.
	when?: (args: Parsed) => boolean
	// The command changes the record outside the write of the store, so the proposal is used in a write of its
	// own before the command runs.
	usedBefore?: true
}

const text = (args: Parsed, name: string) => String(args[name] ?? '')
const planOf = (args: Parsed, name: string): Subject[] => [{ kind: 'plan', id: text(args, name).split('@')[0] }]
const plan = (args: Parsed) => planOf(args, 'planId')
const work = (args: Parsed): Subject[] => [{ kind: 'work', id: text(args, 'workId') }]
const run = (args: Parsed): Subject[] => [{ kind: 'run', id: text(args, 'runId') }]
const exploration = (args: Parsed): Subject[] => [{ kind: 'exploration', id: text(args, 'explorationId') }]
const claim = (args: Parsed): Subject[] => [{ kind: 'claim', id: `${text(args, 'planId')}/${text(args, 'claimId')}` }]
const leasePolicy = (args: Parsed): Subject[] => [
	{ kind: 'lease policy', id: `${text(args, 'targetId')}/${text(args, 'kind')}` },
]

// The commands of a person, and the records that each one acts on. An agent of a claim cannot run them, with
// or without a token. Under the claim of a chat turn, the CLI keeps each one as a proposal. The guards use
// this table, so a command that is not in it cannot be guarded.
export const personCommands = {
	'work cancel': { subjects: work },
	'work claim': { subjects: work },
	'work recover': { subjects: () => [{ kind: 'cleanups', id: 'workspace' }], usedBefore: true },
	'work unfence': { subjects: (args) => [...work(args), { kind: 'fence', id: text(args, 'workId') }] },
	'qa setup': { subjects: (args) => [{ kind: 'target', id: text(args, 'targetId') }] },
	'qa plan': { subjects: plan },
	'qa revise': { subjects: plan },
	'qa execute': { subjects: run },
	'factory build': { subjects: plan },
	'factory fix': { subjects: plan },
	'claim handoff': {
		subjects: (args) => [
			...plan(args),
			...(args.claimIds as string[]).map((id): Subject => ({
				kind: 'claim',
				id: `${text(args, 'planId')}/${id}`,
			})),
		],
	},
	'services save': { subjects: () => [{ kind: 'settings', id: 'services' }] },
	'plan mode': { subjects: plan },
	'plan promote': { subjects: (args) => planOf(args, 'reference') },
	test: { subjects: plan },
	'explore start': { subjects: plan },
	'explore follow': { subjects: exploration },
	'explore finish': { subjects: exploration },
	'explore stop': { subjects: exploration },
	'explore permit': {
		subjects: (args) => [{ kind: 'permission', id: `${text(args, 'explorationId')}/${text(args, 'requestId')}` }],
	},
	'run begin': { subjects: (args) => planOf(args, 'reference') },
	'run resume': { subjects: run },
	'run permanent': { subjects: plan },
	'scope drop': { subjects: plan },
	harvest: { subjects: exploration },
	cleanup: {
		subjects: (args) => [{ kind: 'cleanup', id: text(args, 'ownerId') }],
		when: (args) => args.forget === true,
		usedBefore: true,
	},
	'target lease set': { subjects: leasePolicy },
	'target lease remove': { subjects: leasePolicy },
	'gap answer': { subjects: (args) => [{ kind: 'gap', id: `${text(args, 'planId')}/${text(args, 'gapId')}` }] },
	'claim accept': { subjects: claim },
	'claim reject': { subjects: claim },
	'plan approve': { subjects: (args) => planOf(args, 'reference') },
	'plan reject': { subjects: (args) => planOf(args, 'reference') },
	'result accept': { subjects: run },
	'result reject': { subjects: run },
} satisfies Record<string, PersonRule>

export type PersonCommand = keyof typeof personCommands

// The decisions of the oracle. They are commands of a person too.
export const oracleDecisions: PersonCommand[] = [
	'gap answer',
	'claim accept',
	'claim reject',
	'plan approve',
	'plan reject',
	'result accept',
	'result reject',
]

// The rule of a command for this use, or undefined when this use is not for a person only.
export function personRule(name: string, args: Parsed): PersonRule | undefined {
	const rule = (personCommands as Record<string, PersonRule>)[name]
	return rule && (rule.when?.(args) ?? true) ? rule : undefined
}
