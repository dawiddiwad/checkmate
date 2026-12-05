import type { Store } from './store.ts'
import { all } from './store.ts'
import { owedCleanups, settleCleanups } from './resets.ts'
import { runResult } from './runs.ts'
import { explorationStatus } from './explorers.ts'
import { hasOwnedProcesses } from './work.ts'

const runningStates = ['starting', 'testing', 'recording', 'verifying', 'following']

function runWorkIds(store: Store, runId: string) {
	return all<{ work_id: string }>(
		store,
		"SELECT work_id FROM work WHERE type = 'qa.execute' AND body ->> '$.input.runId' = ?",
		runId
	).map((row) => row.work_id)
}

// A cleanup owed by a run or exploration that has ended is settled before the next run or exploration
// starts on the workspace. A cleanup owed by a run that is started but not finished stays owed, and
// the status names the command that settles it.
export function settleEnded(store: Store) {
	const ended = owedCleanups(store)
		.map((item) => item.id)
		.filter((id) => {
			if (runResult(store, id)) return !runWorkIds(store, id).some((workId) => hasOwnedProcesses(store, workId))
			try {
				// The cleanup waits until no process of the test can use the data.
				const { state, workId } = explorationStatus(store, id)
				return !runningStates.includes(state) && !(workId && hasOwnedProcesses(store, workId))
			} catch {
				return false
			}
		})
	return ended.length ? settleCleanups(store, ended) : []
}

export function owedLines(store: Store) {
	return owedCleanups(store).map((item) => `Cleanup owed by ${item.id}: checkmate cleanup ${item.id}`)
}
