import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, realpathSync, rmSync } from 'node:fs'

function endProcessesIn(...workspaces: string[]) {
	const pids =
		process.platform === 'darwin'
			? (
					spawnSync('/usr/sbin/lsof', ['-nP', '-a', '-d', 'cwd', '-t', ...workspaces], {
						encoding: 'utf8',
					}).stdout ?? ''
				)
					.trim()
					.split(/\s+/)
			: readdirSync('/proc').filter((pid) => {
					try {
						return workspaces.includes(realpathSync(`/proc/${pid}/cwd`))
					} catch {
						return false
					}
				})
	for (const pid of pids.filter((pid) => /^[1-9]\d*$/.test(pid))) {
		try {
			process.kill(-Number(pid), 'SIGKILL')
		} catch {}
		try {
			process.kill(Number(pid), 'SIGKILL')
		} catch {}
	}
}
export function removeWorkspaces(paths: string[]) {
	const workspaces = paths.filter((path) => existsSync(path)).map((path) => realpathSync(path))
	if (!workspaces.length) return
	endProcessesIn(...workspaces)
	for (const path of paths) rmSync(path, { recursive: true, force: true })
}
