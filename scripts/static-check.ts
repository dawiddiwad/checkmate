import { spawn } from 'node:child_process'

const npm = process.env.npm_execpath
if (!npm) throw Error('Run npm run static:check.')

const checks = ['type:check', 'lint:check', 'format:check']
const passed = await Promise.all(
	checks.map(
		(check) =>
			new Promise<boolean>((resolve, reject) => {
				const child = spawn(process.execPath, [npm, 'run', check], { stdio: 'inherit' })
				child.once('error', reject)
				child.once('exit', (code) => resolve(code === 0))
			})
	)
)
if (passed.includes(false)) process.exitCode = 1
