import type { Socket } from 'node:net'
import { spawnSync } from 'node:child_process'

export function peerPid(socket: Socket): number | undefined {
	if (!socket.remotePort || !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(socket.remoteAddress ?? ''))
		return undefined
	const listed = spawnSync('lsof', ['-nP', `-iTCP:${socket.remotePort}`, '-sTCP:ESTABLISHED', '-Fp'], {
		encoding: 'utf8',
		timeout: 2000,
	})
	if (listed.error || listed.status !== 0) return undefined
	const pids = listed.stdout
		.split('\n')
		.filter((line) => line.startsWith('p'))
		.map((line) => Number(line.slice(1)))
		.filter((pid) => Number.isInteger(pid))
	// Both ends of the connection are listed. When both are this process, this process sent the form.
	return pids.find((pid) => pid !== process.pid) ?? pids.find((pid) => pid === process.pid)
}
