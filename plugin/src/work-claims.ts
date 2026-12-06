import type { Store } from './store.ts'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Refusal } from './contracts.ts'
import { readPrivateFile, writePrivateFile } from './sessions.ts'
import { liveClaim } from './work.ts'

export function claimTokenPath(workspace: string, workId: string) {
	return join(workspace, '.checkmate', 'claims', workId)
}

export function keepClaimToken(workspace: string, workId: string, token: string) {
	writePrivateFile(claimTokenPath(workspace, workId), token)
}

// The token of a host session has its own file, so a person who takes the work over does not give the
// session the claim of the person.
export function sessionTokenPath(workspace: string, workId: string) {
	return `${claimTokenPath(workspace, workId)}.session`
}

export function forgetClaimToken(workspace: string, workId: string, token?: string) {
	const path = claimTokenPath(workspace, workId)
	try {
		if (token === undefined || readPrivateFile(path) === token) rmSync(path, { force: true })
	} catch {}
}

function claimOf(store: Store, token: string) {
	try {
		return liveClaim(store, token)
	} catch (error) {
		if (error instanceof Refusal) return undefined
		throw error
	}
}

export function heldToken(store: Store, workspace: string, workId: string, actor: string | null) {
	const token = readPrivateFile(claimTokenPath(workspace, workId))
	if (!token) return undefined
	const held = claimOf(store, token)
	if (!held) {
		forgetClaimToken(workspace, workId, token)
		return undefined
	}
	return held.body.workId === workId && held.claim.consumer === actor
		? { token, claim: held.claim.attempt }
		: undefined
}
