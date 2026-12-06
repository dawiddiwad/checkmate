import type { Store } from './store.ts'
import { owedCleanups, settleCleanups } from './resets.ts'
import { endLostHooks, leaseInUse, requestFactoryCleanups } from './leases.ts'

// Settles what an ended test left. First the prepare hooks that have ended lose their processes. Then each
// cleanup runs whose lease has fully ended. The settler checks the debt again in the write that takes it.
// Last, Factory gets the cleanup of each Factory grant that has ended.
export function settleEnded(store: Store) {
	endLostHooks(store)
	const ended = owedCleanups(store)
		.filter((item) => !leaseInUse(store, item.leaseId))
		.map((item) => item.id)
	const failures = ended.length ? settleCleanups(store, ended) : []
	requestFactoryCleanups(store)
	return failures
}

export function owedLines(store: Store) {
	return owedCleanups(store).map((item) => `Cleanup owed by ${item.id}: checkmate cleanup ${item.id}`)
}
