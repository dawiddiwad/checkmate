import { main as core, run as coreRun } from '../../plugin/src/index.ts'
import { versionLines } from '../../plugin/src/build.ts'
import { pluginRoot } from '../../plugin/src/sessions.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { serveActions } from '../../plugin/src/action-mcp.ts'
import { browserTool } from '../../plugin/src/browser-tool.ts'
import { serveToolServer } from '../../plugin/src/tool-servers.ts'
export { actionToolDefinitions, callActionTool } from '../../plugin/src/action-tools.ts'

function version() {
	const manifest = join(pluginRoot, '.claude-plugin', 'plugin.json')
	return versionLines(
		JSON.parse(readFileSync(manifest, 'utf8')).version as string,
		import.meta.url,
		process.env
	).join('\n')
}

function help(json: boolean) {
	return coreRun([...(json ? ['--json'] : []), '--help'], { cwd: process.cwd(), env: {}, stdin: () => '' }).output
}

if (import.meta.main) {
	const argv = process.argv.slice(2)
	if (argv[0] === 'mcp' && argv.length === 1) await serveActions()
	else if (argv[0] === 'tool-server' && argv.length >= 5)
		serveToolServer(argv[1], argv[2], argv[3], argv[4], argv.slice(5))
	else if (argv[0] === 'browser-tool') process.exitCode = browserTool(argv.slice(1), process.env)
	else if (argv[0] === '--version') process.stdout.write(version() + '\n')
	else if (!argv.length || argv[0] === '--help' || (argv[0] === '--json' && argv[1] === '--help'))
		process.stdout.write(help(argv.includes('--json')) + '\n')
	else await core(argv)
}
