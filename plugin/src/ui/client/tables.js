function labelCells(table) {
	const heads = [...table.querySelectorAll('thead th')].map((head) => head.textContent.trim())
	for (const row of table.tBodies[0]?.rows ?? [])
		for (const cell of row.cells) {
			const head = heads[cell.cellIndex] ?? ''
			if (cell.dataset.th !== head) cell.dataset.th = head
		}
}

export function attachTables() {
	const scroller = document.querySelector('[data-scroll]')
	if (!scroller) return
	const label = () => {
		for (const table of scroller.querySelectorAll('.e84-tablewrap > table')) labelCells(table)
	}
	label()
	new window.MutationObserver(label).observe(scroller, { childList: true, subtree: true })
}
