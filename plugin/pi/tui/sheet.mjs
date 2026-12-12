import { closest, hasClass } from './html.mjs'

const none = { display: 'none' }
const block = { display: 'block' }
const inline = { display: 'inline' }
const keep = { keep: true }
const muted = { fg: 'muted' }
const hot = { fg: 'you' }
const mark = (glyph, fg) => ({ before: glyph, fg, atom: true, tight: true })
const cell = (glyph, fg) => ({ before: glyph, fg, tight: true })

const tags = {
	'#root': block,
	html: block,
	body: block,
	head: none,
	script: none,
	style: none,
	template: none,
	dialog: none,
	title: none,
	address: block,
	article: block,
	aside: block,
	blockquote: { display: 'block', indent: 2, fg: 'muted' },
	dd: block,
	details: { display: 'details' },
	div: block,
	dl: { display: 'facts' },
	dt: { display: 'block', fg: 'muted', after: ':' },
	fieldset: { display: 'block', above: 1 },
	figure: block,
	figcaption: { display: 'block', fg: 'muted' },
	footer: block,
	form: block,
	h1: { display: 'block', above: 1 },
	h2: { display: 'block', above: 1 },
	h3: { display: 'block', above: 1 },
	h4: block,
	h5: block,
	h6: block,
	header: block,
	hr: { display: 'rule' },
	legend: { display: 'block', fg: 'muted' },
	li: block,
	main: block,
	nav: block,
	ol: block,
	p: block,
	pre: { display: 'pre', keep: true },
	section: block,
	summary: block,
	table: { display: 'table' },
	textarea: { display: 'textarea', keep: true },
	ul: block,
	br: { display: 'break' },
	img: { display: 'image' },
	input: { display: 'control', keep: true },
	select: { display: 'control' },
	button: { display: 'inline', before: '‹ ', after: ' ›', atom: true },
	code: keep,
	samp: keep,
	kbd: { before: '[', after: ']', atom: true, tight: true },
	th: muted,
	a: { underline: false },
	s: muted,
	del: muted,
}

const classes = {
	'e84-sr': none,
	'e84-skip': none,
	'e84-cursor': none,
	'e84-row__more': none,
	'e84-check__box': none,
	'e84-radio__dot': none,
	'e84-toggle__box': none,
	'e84-prompt__hints': none,
	'e84-prompt__say': none,
	'e84-bulk': none,
	'e84-undo': none,
	'e84-saystrip': none,
	'e84-thread__back': none,

	'e84-muted': muted,
	'e84-hot': hot,
	'e84-fail': { fg: 'fail' },
	'e84-lower': keep,
	'e84-lede': { keep: true, fg: 'muted' },
	'e84-note': { keep: true, fg: 'muted' },
	'e84-prose': keep,
	'e84-md': keep,
	'e84-chip': keep,
	'e84-ref': keep,
	'e84-steps': keep,
	'e84-code__pre': keep,
	'e84-edit__code': keep,
	'e84-kept': keep,
	'e84-ell': { single: true },

	'e84-frame': { display: 'frame', frame: 'double' },
	'e84-frame--single': { frame: 'single' },
	'e84-frame--hot': { fg: 'you' },
	'e84-card': { display: 'frame', frame: 'single' },
	'e84-tcard': { display: 'frame', frame: 'single' },
	'e84-setuphelp': { display: 'frame', frame: 'single', keep: true },
	'e84-frame__title': none,
	'e84-card__title': none,
	'e84-frame__head': { display: 'row', fg: 'muted' },
	'e84-frame__foot': { display: 'block', fg: 'muted', above: 1, single: true },
	'e84-section': { display: 'block', before: '├── ', fg: 'muted', above: 1, fillRule: true, head: true },
	'e84-section--sub': { before: '│ · ' },
	'e84-group': { display: 'block', before: '├── ', fg: 'muted', fillRule: true, head: true },
	'e84-subgroup': { display: 'block', before: '┌─ ', fg: 'muted' },
	'e84-heading': { display: 'row' },

	'e84-key': { before: '[', after: ']', atom: true, tight: true },
	'e84-glyph': { atom: true },
	'e84-status': { atom: true },
	'e84-mark--testing': mark('[~]', 'ink'),
	'e84-mark--accepted': mark('[█]', 'ink'),
	'e84-mark--failed': mark('[X]', 'fail'),
	'e84-mark--critical': mark('[XX]', 'fail'),
	'e84-mark--blocks': mark('[!]', 'you'),
	'e84-mark--approve': mark('[!]', 'you'),
	'e84-mark--triage': mark('[?]', 'you'),
	'e84-mark--question': mark('[Q]', 'you'),
	'e84-mark--waiting': mark('[:]', 'ink'),
	'e84-mark--notrun': mark('[ ]', 'muted'),
	'e84-mark--stopped': mark('[-]', 'muted'),
	'e84-mark__word': { before: ' ', tight: true },
	'e84-cell--pass': cell('█', 'ink'),
	'e84-cell--run': cell('▒', 'ink'),
	'e84-cell--fail': cell('X', 'fail'),
	'e84-cell--you': cell('?', 'you'),
	'e84-cell--none': cell('·', 'muted'),
	'e84-board': { display: 'block', w: 'fit' },
	'e84-board__row': block,
	'e84-board__cols': none,
	'e84-board__label': none,
	'e84-meter': { fg: 'muted', atom: true },

	'e84-btn': { before: '‹ ', after: ' ›', atom: true },
	'e84-btn--quiet': { before: '', after: '' },
	'e84-btn--icon': { before: '', after: '' },
	'e84-btn--primary': { bg: 'fill', fg: 'on' },
	'e84-btn--needs-you': { bg: 'fill-you', fg: 'on' },
	'e84-btn--inverse': { bg: 'glass', fg: 'you' },
	'e84-btn--danger': { fg: 'fail' },
	'e84-actions': { display: 'block', above: 1 },
	'e84-options': block,
	'e84-option-form': inline,

	'e84-field__label': { display: 'block', fg: 'muted', after: ':', above: 1 },
	'e84-field__help': { display: 'block', fg: 'muted', keep: true },
	'e84-field__error': { display: 'block', fg: 'fail', keep: true, before: '[X] ' },
	'e84-radios': block,
	'e84-radio': block,
	'e84-check': block,
	'e84-toggle': block,
	'e84-form__req': { display: 'block', fg: 'muted', keep: true, before: '· ' },

	'e84-notice': { display: 'row', above: 1 },
	'e84-notice__mark': { w: 4 },
	'e84-notice__text': keep,
	'e84-notice--error': { fg: 'fail' },
	'e84-banner': { display: 'block', bg: 'fill-you', fg: 'on' },
	'e84-banner__box': { display: 'block', indent: 1 },
	'e84-banner__line': block,
	'e84-banner__actions': block,
	'e84-banner__tag': { display: 'block', before: '═[ ', after: ' ]═' },
	'e84-banner__figure': block,
	'e84-banner__title': block,
	'e84-banner__text': block,
	'e84-metric': block,
	'e84-metric__n': {},
	'e84-metric--hot': hot,
	'e84-hint': { after: '  ' },
	'e84-legend': inline,
	'e84-empty': { display: 'block', above: 1 },
	'e84-empty__text': { keep: true, fg: 'muted' },

	'e84-head': { display: 'row', gap: 3 },
	'e84-logo': { w: 'fit', logo: true },
	'e84-plans': block,
	'e84-planrow__head': { display: 'row', fg: 'muted' },
	'e84-planrow': { display: 'row' },
	'e84-planrow__pointer': { w: 1, pointer: true },
	'e84-planrow__id': { w: 16, single: true },
	'e84-planrow__state': { w: 20, single: true },
	'e84-planrow__subject': { single: true, above: 0 },
	'e84-planrow__board': { w: 7, optional: true },
	'e84-planrow__cover': { w: 10, fg: 'muted', optional: true },
	'e84-planrow__num': { w: 3, right: true },
	'e84-planrow__num--hot': hot,
	'e84-planrow__more': { below: true, display: 'row', focusOnly: true },
	'e84-planrow__facts': { fg: 'muted' },
	'e84-planrow__act': { w: 'fit', right: true },

	'e84-list': block,
	'e84-row': { display: 'row' },
	'e84-row__mark': { w: 4 },
	'e84-row__id': { w: 9, single: true, fg: 'muted' },
	'e84-row__title': { single: true },
	'e84-row__meta': { w: 'fit', max: 34, single: true, fg: 'muted', right: true, optional: true },
	'e84-row__options': { below: true, display: 'block', focusOnly: true, indent: 14 },
	'e84-row__extra': { below: true, display: 'block', indent: 14 },
	'e84-review__state': { right: true },
	'e84-review__lead': { display: 'block', fg: 'muted' },
	'e84-review__head': block,
	'e84-crumb': { display: 'block', single: true },
	'e84-crumb__sep': { before: ' \\ ', fg: 'muted', tight: true },
	'e84-refs': block,
	'e84-ref__link': { underline: true },
	'e84-statline': block,

	'e84-rail__section': { display: 'block', fg: 'muted', above: 1, head: true },
	'e84-rail__item': { display: 'row' },
	'e84-rail__id': { w: 'fit', fg: 'muted', tree: true },
	'e84-rail__text': { single: true },
	'e84-rail__count': { w: 'fit', right: true, fg: 'muted' },
	'e84-rail__count--hot': hot,
	'e84-rail__cells': { w: 'fit', right: true },
	'e84-rail__builds': { display: 'row', fg: 'muted' },
	'e84-rail__build': { before: ' ' },
	'e84-rail__item--rule': { indent: 1 },

	'e84-drawer__head': { display: 'row', fg: 'muted' },
	'e84-drawer__path': { single: true },
	'e84-drawer__question': { display: 'block', keep: true, above: 1 },
	'e84-drawer__top': block,

	'e84-tabs': { display: 'block', above: 1 },
	'e84-tab': { before: '[ ', after: ' ]', atom: true },
	'e84-tab--current': { bg: 'fill', fg: 'on' },
	'e84-phases': { display: 'block' },
	'e84-steps__id': { before: '» ', fg: 'muted' },
	'e84-code': { display: 'block', bg: 'panel' },
	'e84-diff__line--add': { display: 'block', before: '+ ' },
	'e84-diff__line--del': { display: 'block', before: '- ', fg: 'fail' },
	'e84-diff__line--chg': { display: 'block', before: '~ ' },
	'e84-diff__was': { fg: 'muted', keep: true },
	'e84-diff__now': keep,
	'e84-version__id': muted,
	'e84-step__rail': { before: '├─ ', fg: 'muted' },

	'e84-turn': { display: 'block', above: 1 },
	'e84-turn__speaker': { after: '>', fg: 'muted' },
	'e84-turn__body': { display: 'block', keep: true, indent: 2 },
	'e84-turn__ask': { keep: true },
	'e84-turn__activity': { keep: true, fg: 'muted' },
	'e84-turn__changes': { keep: true, fg: 'muted' },
	'e84-request__asked': { display: 'pre', keep: true, wrap: true },
	'e84-chatitem': { display: 'row' },
	'e84-chatitem__title': { single: true },
	'e84-chatitem__meta': { w: 'fit', max: 70, right: true, fg: 'muted', single: true },
	'e84-chatitem__unread': hot,
	'e84-attach__item': { before: '[+] ' },
	'e84-tcard__line': keep,
	'e84-instance': { display: 'block', above: 1 },
	'e84-instance__url': keep,
	'e84-instance__act': block,
	'e84-instance__note': { display: 'block', keep: true, fg: 'muted' },
	'e84-instance__resources': { display: 'block', keep: true },
	'e84-perm__why': { display: 'block', keep: true, fg: 'muted', indent: 4 },
	'e84-run-check__text': { keep: true },
	'e84-run-check__reason': { display: 'block', keep: true, bg: 'panel', indent: 2 },
	'e84-gap__q': keep,
	'e84-gap__why': { keep: true, fg: 'muted' },
	'e84-found__text': keep,
	'e84-compare__text': keep,
	'e84-plan-check__text': keep,
	'e84-dialog__text': { display: 'block', keep: true },
	'e84-dialog__actions': { display: 'block', above: 1 },

	'e84-evidence': { display: 'block', above: 1 },
	'e84-evidence__bar': { display: 'row' },
	'e84-evidence__title': { single: true },
	'e84-evidence__name': keep,
	'e84-evidence__size': { fg: 'muted', before: ' · ' },
	'e84-evidence__acts': { w: 'fit', right: true },
	'e84-evidence__shot': block,
	'e84-evidence__play': none,
	'e84-evidence__none': { display: 'block', fg: 'muted', keep: true },
	'e84-evidence__cut': { display: 'block', fg: 'muted', keep: true },
	'e84-file': { display: 'row' },
	'e84-file__n': { w: 2, right: true, fg: 'muted' },
	'e84-file__name': { single: true, keep: true },
	'e84-file__size': { w: 'fit', fg: 'muted' },
	'e84-file__kind': { w: 'fit', fg: 'muted' },
	'e84-file__open': { w: 'fit', optional: true },
	'e84-viewer__caption': { display: 'block', fg: 'muted', above: 1 },
	'e84-prompt': { display: 'row' },
	'e84-prompt__path': { single: true },
	'e84-prompt__status': { w: 'fit', right: true },
	'e84-prompt__link': { before: ' ' },
	'e84-prompt__actor': { before: ' ', fg: 'muted' },
	'e84-prompt__form': inline,
	'e84-prompt__live': { before: ' [~] ', fg: 'muted' },
	'e84-fbar': { display: 'row', gap: 1 },
	'e84-fkey': { display: 'row', gap: 0, before: '', after: '' },
	'e84-fkey__n': { w: 2, right: true, fg: 'muted', tight: true },
	'e84-fkey__l': { single: true, bg: 'fill', fg: 'on', pad: 1 },
}

const lineTags = new Set(['a', 'span', 'b', 'i', 'em', 'strong', 'small', 'label', 'time', 'abbr', 'u', 'sup', 'sub'])

export function styleOf(node) {
	const style = { ...(tags[node.tag] ?? (lineTags.has(node.tag) ? inline : block)) }
	if (!style.display) style.display = 'inline'
	for (const name of (node.attrs.class ?? '').split(/\s+/)) Object.assign(style, classes[name])
	const parent = node.parent
	if (parent?.tag) {
		const words = Boolean(closest(parent, (each) => hasClass(each, 'e84-list--words')))
		if (hasClass(node, 'e84-row__check')) Object.assign(style, { display: 'block', w: 3, picks: true })
		if (hasClass(node, 'e84-row__mark') && words) style.w = 16
		if (hasClass(node, 'e84-mark__word') && hasClass(parent.parent ?? {}, 'e84-row__mark') && !words)
			style.display = 'none'
		if (hasClass(parent, 'e84-frame__head') && hasClass(parent.parent ?? {}, 'e84-list')) {
			const at = parent.children.filter((each) => each.tag).indexOf(node)
			Object.assign(
				style,
				[{ w: 3, picks: true }, { w: words ? 16 : 4 }, { w: 9 }, {}, { w: 'fit', right: true, optional: true }][
					at
				]
			)
		}
		if (node.tag === 'b' && hasClass(parent, 'e84-group')) Object.assign(style, { before: ' ── ', fg: 'ink' })
		if (hasClass(parent, 'e84-banner__line')) Object.assign(style, { display: 'inline', after: ' ' })
		if (hasClass(node, 'e84-banner__n') && hasClass(parent, 'e84-banner__line')) style.before = '[!] '
		if (hasClass(parent, 'e84-options')) Object.assign(style, { display: 'block' })
		const chat = hasClass(parent, 'e84-chat') ? parent.attrs['data-chat-view'] : null
		if (chat && hasClass(node, 'e84-chat__side') && chat !== 'list') style.display = 'none'
		if (chat && hasClass(node, 'e84-chat__empty') && chat === 'list') style.display = 'none'
		if (hasClass(parent, 'e84-drawer__head') && node.tag === 'a') Object.assign(style, { w: 'fit', right: true })
		if (hasClass(node, 'e84-fkey__l') && hasClass(parent, 'e84-fkey--hot')) style.bg = 'fill-you'
		if (hasClass(node, 'e84-key') && closest(parent, (each) => each.tag === 'button' || each.tag === 'a')) {
			const numbered = closest(parent, (each) => each.attrs['data-option'] !== undefined)
			Object.assign(style, numbered ? { after: '] ' } : { before: '', after: '·' })
		}
		if (node.attrs['data-option'] !== undefined) Object.assign(style, { before: '', after: '  ' })
		if (hasClass(parent, 'e84-head') && hasClass(node, 'e84-btn')) style.w = 'fit'
		if (hasClass(parent, 'e84-planrow__head')) {
			const at = parent.children.filter((each) => each.tag).indexOf(node)
			Object.assign(
				style,
				[
					{ w: 1 },
					{ w: 16 },
					{ w: 20 },
					{},
					{ w: 7, optional: true },
					{ w: 10, optional: true },
					{ w: 3, right: true },
					{ w: 3, right: true },
				][at]
			)
		}
		if (hasClass(node, 'e84-banner__box') && /e84-banner--(bar|inline)/.test(parent.attrs.class ?? ''))
			style.display = 'row'
		if (hasClass(node, 'e84-banner__actions') && /e84-banner--(bar|inline)/.test(parent.parent?.attrs?.class ?? ''))
			Object.assign(style, { w: 'fit', right: true })
		if (node.tag === 'li' && hasClass(parent, 'e84-legend'))
			Object.assign(style, { display: 'inline', after: '  ' })
		if (/e84-cell--/.test(node.attrs.class ?? '') && hasClass(parent.parent ?? {}, 'e84-legend')) style.after = ' '
		if (node.tag === 'li' && closest(parent, (each) => hasClass(each, 'e84-prompt__path')))
			Object.assign(style, { display: 'inline', before: '\\' })
		if (node.tag === 'li' && closest(parent, (each) => hasClass(each, 'e84-md')))
			style.before =
				parent.tag === 'ol' ? `${parent.children.filter((each) => each.tag).indexOf(node) + 1}. ` : '- '
		if (node.tag === 'li' && hasClass(parent, 'e84-refs')) Object.assign(style, { display: 'inline', after: '  ' })
		if (node.tag === 'li' && hasClass(parent, 'e84-phases'))
			Object.assign(style, { display: 'inline', after: ' ── ' })
		if (hasClass(node, 'e84-notice__mark')) {
			const notice = parent.attrs.class ?? ''
			style.before = /--warn/.test(notice)
				? '[!]'
				: /--error/.test(notice)
					? '[X]'
					: /--success/.test(notice)
						? '[█]'
						: '[i]'
		}
	}
	if (node.attrs['data-ev-image'] !== undefined || node.tag === 'video') style.display = 'picture'
	if (node.attrs.hidden !== undefined) style.hidden = true
	if (node.attrs['data-item-summary'] !== undefined) style.display = 'none'
	if (node.attrs['data-fold-toggle'] !== undefined) Object.assign(style, { before: '', after: '', bold: true })
	if (node.attrs['data-stale-slot'] !== undefined && !node.children.length) style.display = 'none'
	return style
}
