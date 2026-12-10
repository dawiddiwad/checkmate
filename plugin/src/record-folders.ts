import { lstatSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, normalize } from 'node:path'

const marker = '.checkmate-record'
export type Owner = 'run' | 'exploration' | 'work'

export function createRecordFolder(workspace: string, path: string, owner: Owner) {
	const folder = join(workspace, path)
	mkdirSync(dirname(folder), { recursive: true })
	try {
		mkdirSync(folder)
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'EEXIST' && lstatSync(folder).isDirectory()) return
		throw error
	}
	writeFileSync(join(folder, marker), owner, { flag: 'wx' })
}

export function ownsRecordFolder(workspace: string, path: string, owner: Owner) {
	const folder = join(workspace, path)
	const file = join(folder, marker)
	return (
		lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() &&
		lstatSync(file, { throwIfNoEntry: false })?.isFile() &&
		readFileSync(file, 'utf8') === owner
	)
}

export function recordFolders(workspace: string) {
	const owned: Array<{ path: string; owner: Owner; id: string }> = []
	for (const area of ['work', 'tmp']) {
		const root = join(workspace, '.checkmate', area)
		if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) continue
		for (const child of readdirSync(root, { withFileTypes: true })) {
			if (!child.isDirectory()) continue
			const path = normalize(join('.checkmate', area, child.name))
			const file = join(workspace, path, marker)
			if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue
			const owner = readFileSync(file, 'utf8')
			if (area === 'work' ? owner === 'exploration' || owner === 'work' : owner === 'run')
				owned.push({ path, owner: owner as Owner, id: basename(path) })
		}
	}
	return owned
}
