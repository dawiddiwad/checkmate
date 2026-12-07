import type { Html } from '../html.ts'
import { html } from '../html.ts'

export type ReferenceLink = { href: string; site: string | null; label: string }
export type ReferencePart = { text: string } | { link: ReferenceLink }

const address = /https?:\/\/[^\s<>"'`]+/g
const trailing = /[.,;:!?)\]}]+$/

function lastPart(url: URL) {
	return url.pathname.split('/').filter(Boolean).at(-1) ?? ''
}

function decoded(text: string) {
	try {
		return decodeURIComponent(text.replace(/\+/g, ' '))
	} catch {
		return text
	}
}

function pageTitle(slug: string) {
	return decoded(slug)
		.replace(/-?[0-9a-f]{32}$/, '')
		.replace(/[-_]+/g, ' ')
		.trim()
}

function jiraKey(url: URL) {
	const key = /\/browse\/([A-Z][A-Z0-9_]+-[0-9]+)/.exec(url.pathname)?.[1]
	return key ?? url.searchParams.get('selectedIssue') ?? null
}

function knownSite(url: URL): { site: string; label: string } | null {
	const host = url.hostname.toLowerCase()
	const parts = url.pathname.split('/').filter(Boolean)
	if (host === 'github.com' || host === 'www.github.com') {
		const [owner, repo, kind, number] = parts
		if (!owner) return { site: 'GitHub', label: host }
		if (!repo) return { site: 'GitHub', label: owner }
		const name = `${owner}/${repo}`
		return { site: 'GitHub', label: ['pull', 'issues'].includes(kind) && number ? `${name}#${number}` : name }
	}
	if (host === 'linear.app') {
		const key = parts.find((part) => /^[A-Z][A-Z0-9]*-[0-9]+$/.test(part))
		return { site: 'Linear', label: key ?? (pageTitle(lastPart(url)) || host) }
	}
	if (host.endsWith('notion.so') || host.endsWith('notion.site'))
		return { site: 'Notion', label: pageTitle(lastPart(url)) || host }
	const atlassian = host.endsWith('.atlassian.net')
	if ((atlassian && parts[0] === 'wiki') || host.includes('confluence')) {
		const pages = parts.indexOf('pages')
		const title = pages >= 0 && parts[pages + 2] ? pageTitle(parts[pages + 2]) : ''
		return { site: 'Confluence', label: title || url.searchParams.get('title') || host }
	}
	if (atlassian || host.includes('jira')) return { site: 'Jira', label: jiraKey(url) ?? host }
	return null
}

export function referenceLink(href: string): ReferenceLink {
	const url = URL.parse(href)
	if (!url) return { href, site: null, label: href }
	const known = knownSite(url)
	if (known) return { href, ...known }
	const last = decoded(lastPart(url))
	return { href, site: null, label: last ? `${url.hostname} › ${last}` : url.hostname }
}

export function referenceParts(text: string): ReferencePart[] {
	const parts: ReferencePart[] = []
	let at = 0
	for (const match of text.matchAll(address)) {
		const href = match[0].replace(trailing, '')
		if (!URL.parse(href)) continue
		if (match.index > at) parts.push({ text: text.slice(at, match.index) })
		parts.push({ link: referenceLink(href) })
		at = match.index + href.length
	}
	if (at < text.length) parts.push({ text: text.slice(at) })
	return parts
}

function linkMarkup({ href, site, label }: ReferenceLink) {
	return html`<a class="e84-ref__link" href="${href}" title="${href}" target="_blank" rel="noopener noreferrer"
		>${site ? html`<b>${site}</b> ` : ''}<span>${label}</span></a
	>`
}

export function referenceChip(text: string) {
	return html`<span class="e84-ref" data-reference
		>${referenceParts(text).map((part) =>
			'link' in part ? linkMarkup(part.link) : html`<span class="e84-ref__text">${part.text}</span>`
		)}</span
	>`
}

export function referenceList(references: string[], label = 'References'): Html | '' {
	if (!references.length) return ''
	return html`<ul class="e84-refs" aria-label="${label}">
		${references.map((reference) => html`<li>${referenceChip(reference)}</li>`)}
	</ul>`
}
