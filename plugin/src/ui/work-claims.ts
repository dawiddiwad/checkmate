import type { Store } from '../store.ts'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { Refusal } from '../contracts.ts'
import { readPrivateFile, writePrivateFile } from '../sessions.ts'
import { liveClaim } from '../work.ts'

export function claimTokenPath(workspace: string, workId: string) {
	return join(workspace, '.checkmate', 'claims', workId)
}

export function keepClaimToken(workspace: string, workId: string, token: string) {
	writePrivateFile(claimTokenPath(workspace, workId), token)
}

export function forgetClaimToken(workspace: string, workId: string) {
	rmSync(claimTokenPath(workspace, workId), { force: true })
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
		forgetClaimToken(workspace, workId)
		return undefined
	}
	return held.body.workId === workId && held.claim.consumer === actor ? token : undefined
}
