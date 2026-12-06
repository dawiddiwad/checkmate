import type { Socket } from 'node:net'
import { spawnSync } from 'node:child_process'

const loopback = ['127.0.0.1', '::1', '::ffff:127.0.0.1']

// The processes that hold the other end of a connection to this server: the socket whose local port is the
// remote port of this socket, and whose remote port is the local port of this socket. An empty list when no
// process of this user on this machine holds it. A text when lsof cannot say.
// lsof is the program at a fixed system place that the server found at its start, never one from PATH.
export function peerPids(socket: Socket, lsof: string | undefined): number[] | string {
	const { localPort, remotePort } = socket
	if (!localPort || !remotePort || !loopback.includes(socket.remoteAddress ?? '')) return []
	if (!lsof) return 'lsof is not in /usr/sbin or /usr/bin'
	const listed = spawnSync(lsof, ['-nP', `-iTCP:${remotePort}`, '-sTCP:ESTABLISHED', '-Fpn'], {
		encoding: 'utf8',
		timeout: 5000,
	})
	if (listed.error) return `lsof did not run: ${listed.error.message}`
	// lsof exits 1 when it lists nothing.
	if (listed.status !== 0 && listed.stdout) return `lsof failed with status ${listed.status}`
	const holders = new Set<number>()
	let pid = 0
	for (const line of (listed.stdout ?? '').split('\n')) {
		if (line.startsWith('p')) pid = Number(line.slice(1))
		const ends = line.startsWith('n') ? /:(\d+)->.*:(\d+)$/.exec(line) : null
		if (ends && Number(ends[1]) === remotePort && Number(ends[2]) === localPort && Number.isInteger(pid))
			holders.add(pid)
	}
	return [...holders]
}
