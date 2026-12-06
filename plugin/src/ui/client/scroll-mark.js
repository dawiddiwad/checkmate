function markMore(scroller) {
	const more = scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1
	scroller.classList.toggle('is-more', more)
}

export function attachScrollMark() {
	const scroller = document.querySelector('[data-scroll]')
	if (!scroller) return
	const update = () => markMore(scroller)
	scroller.addEventListener('scroll', update, { passive: true })
	const sizes = new window.ResizeObserver(update)
	sizes.observe(scroller)
	for (const child of scroller.children) sizes.observe(child)
	new window.MutationObserver(() => {
		for (const child of scroller.children) sizes.observe(child)
		update()
	}).observe(scroller, { childList: true })
	update()
}
