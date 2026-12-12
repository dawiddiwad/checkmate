import { spawn } from 'node:child_process'
import { accessSync, constants, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'

export function findFfmpeg(env) {
	for (const folder of (env.PATH ?? '').split(delimiter).filter(Boolean))
		for (const name of ['ffmpeg', 'ffmpeg.exe']) {
			try {
				accessSync(join(folder, name), constants.X_OK)
				return join(folder, name)
			} catch {}
		}
	return null
}

export function keepFile(bytes) {
	const folder = mkdtempSync(join(tmpdir(), 'checkmate-tui-'))
	const path = join(folder, 'evidence')
	writeFileSync(path, bytes, { mode: 0o600 })
	return { path, drop: () => rmSync(folder, { recursive: true, force: true }) }
}

export function stillPng(ffmpeg, path, second = 0) {
	return new Promise((resolve) => {
		const child = spawn(
			ffmpeg,
			[
				'-v',
				'error',
				'-ss',
				String(second),
				'-i',
				path,
				'-frames:v',
				'1',
				'-f',
				'image2pipe',
				'-c:v',
				'png',
				'-',
			],
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		)
		const parts = []
		child.stdout.on('data', (part) => parts.push(part))
		child.once('error', () => resolve(null))
		child.once('close', (code) => resolve(code === 0 && parts.length ? Buffer.concat(parts) : null))
	})
}

export function playFrames(ffmpeg, path, { width, height, rate, from }, onFrame, onEnd) {
	const child = spawn(
		ffmpeg,
		[
			'-v',
			'error',
			'-re',
			'-ss',
			String(from),
			'-i',
			path,
			'-an',
			'-vf',
			`fps=${rate},scale=${width}:${height}`,
			'-f',
			'rawvideo',
			'-pix_fmt',
			'rgb24',
			'-',
		],
		{ stdio: ['ignore', 'pipe', 'ignore'] }
	)
	const size = width * height * 3
	let pending = Buffer.alloc(0)
	let stopped = false
	child.stdout.on('data', (part) => {
		pending = pending.length ? Buffer.concat([pending, part]) : part
		while (pending.length >= size && !stopped) {
			onFrame(pending.subarray(0, size))
			pending = pending.subarray(size)
		}
	})
	child.once('error', () => stopped || onEnd())
	child.once('close', () => stopped || onEnd())
	return () => {
		stopped = true
		child.kill()
	}
}
