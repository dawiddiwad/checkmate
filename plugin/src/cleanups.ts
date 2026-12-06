import type { Store } from './store.ts'
import { all } from './store.ts'
import { owedCleanups, settleCleanups } from './resets.ts'
import { runResult } from './runs.ts'
import { explorationStatus } from './explorers.ts'
import { hasOwnedProcesses } from './work.ts'
import { endLostHooks, leaseInUse, requestFactoryCleanups } from './leases.ts'

const runningStates = ['starting', 'testing', 'recording', 'verifying', 'following']

function runWorkIds(store: Store, runId: string) {
	return all<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE type = 'qa.execute' AND body ->> '$.input.runId' = ?",
		runId
	).map((row) => row.work_id)
}

// Settles what an ended test left. First the prepare hooks that have ended lose their processes. Then
// each cleanup runs whose data is free: the debt of a grant when its lease has fully ended, and the debt
// of a run or of a test in a session when that has ended. The settler checks the debt of a grant again in
// the write that takes it. A cleanup owed by a run that is started but not finished stays owed, and the
// status names the command that settles it. Last, Factory gets the cleanup of each Factory grant that has ended.
export function settleEnded(store: Store) {
	endLostHooks(store)
	const ended = owedCleanups(store)
		.filter((item) => {
			if (item.leaseId) return !leaseInUse(store, item.leaseId)
			if (runResult(store, item.id))
				return !runWorkIds(store, item.id).some((workId) => hasOwnedProcesses(store, workId))
			try {
				// The cleanup waits until no process of the test can use the data.
				const { state, workId } = explorationStatus(store, item.id)
				return !runningStates.includes(state) && !(workId && hasOwnedProcesses(store, workId))
			} catch {
				return false
			}
		})
		.map((item) => item.id)
	const failures = ended.length ? settleCleanups(store, ended) : []
	requestFactoryCleanups(store)
	return failures
}

export function owedLines(store: Store) {
	return owedCleanups(store).map((item) => `Cleanup owed by ${item.id}: checkmate cleanup ${item.id}`)
}
