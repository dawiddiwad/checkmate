import type { Html } from '../html.ts'
import { referenceChip, referenceList } from './reference-chip.ts'

export const examples: Array<[string, Html | string]> = [
	['plain key', referenceChip('SHOP-142')],
	['link in text', referenceChip('Spec: https://docs.example.com/specs/checkout-v2.pdf (v2)')],
	[
		'known sites',
		referenceList([
			'https://acme.atlassian.net/browse/SHOP-142',
			'https://acme.atlassian.net/wiki/spaces/QA/pages/12345/Refund+policy',
			'https://www.notion.so/acme/Checkout-rules-0123456789abcdef0123456789abcdef',
			'https://github.com/acme/shop/pull/88',
			'https://linear.app/acme/issue/SHOP-9/stack-discounts',
		]),
	],
]
