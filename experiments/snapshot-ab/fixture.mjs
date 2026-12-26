import { createServer } from 'node:http'

function page(rows, broken, id) {
	const list = Array.from({ length: rows }, (_, i) => `<li>Order ${1000 + i} ready for dispatch</li>`).join('')
	return `<!doctype html><meta charset="utf-8"><title>Orders</title>
	<header>Shop ${id}</header>
	<input aria-label="Coupon">
	<h2>Total 100</h2><button>Apply</button><span>Draft</span>
	<ul>${list}</ul>
	<script>
	const broken = ${broken}
	const total = document.querySelector('h2')
	function advance(amount, label) {
		total.textContent = 'Total ' + amount
		const next = document.createElement('button')
		next.textContent = label
		document.querySelector('button').replaceWith(next)
	}
	document.addEventListener('click', event => {
		switch(event.target.textContent) {
			case 'Apply': advance(document.querySelector('input').value === 'SAVE' ? (broken ? 95 : 90) : 100, 'Ship'); break
			case 'Ship': advance(110, 'Tax'); break
			case 'Tax': advance(broken ? 115 : 120, 'Review'); break
			case 'Review': advance(120, 'Publish'); break
			case 'Publish':
				document.querySelector('span').remove()
				if (broken) document.body.insertAdjacentHTML('beforeend', '<span>Draft</span>')
				advance(120, 'Refresh')
				break
			case 'Refresh':
				total.textContent = 'Total 0'
				setTimeout(() => advance(broken ? 140 : 130, 'Confirm'), 450)
				break
			case 'Confirm': advance(130, 'Done')
		}
	})
	</script>`
}

export function fixture() {
	return createServer((request, response) => {
		const [, rows, version, id] = request.url.split('/')
		if (!['4', '8', '80'].includes(rows) || !['clean', 'broken'].includes(version) || !id || !/^\w+$/.test(id))
			return response.writeHead(404).end()
		response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' })
		response.end(page(Number(rows), version === 'broken', id))
	})
}
