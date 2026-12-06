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

// The commands of a person. An agent of a claim cannot run them, with or without a token.
export const personCommands = [
	'work cancel',
	'work claim',
	'work recover',
	'qa setup',
	'qa plan',
	'qa revise',
	'qa execute',
	'factory build',
	'factory fix',
	'claim handoff',
	'services save',
	'plan mode',
	'plan promote',
	'test',
	'explore start',
	'explore follow',
	'explore finish',
	'explore stop',
	'explore permit',
	'run begin',
	'run resume',
	'scope drop',
	'harvest',
]
export const oracleDecisions = [
	'gap answer',
	'claim accept',
	'claim reject',
	'plan approve',
	'plan reject',
	'result accept',
	'result reject',
]
// What is reserved for a person, the assistant prepares and the person confirms.
export const assistantProposes = [...personCommands, ...oracleDecisions]
