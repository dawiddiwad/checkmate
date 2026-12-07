function hasMore(element) {
	return element.scrollTop + element.clientHeight < element.scrollHeight - 1
}

export function attachScrollMark() {
	const scroller = document.querySelector('[data-scroll]')
	if (!scroller) return
	const frame = scroller.parentElement
	const inner = () => [...scroller.querySelectorAll('[data-scroll-inner]')]
	const update = () => frame.classList.toggle('is-more', [scroller, ...inner()].some(hasMore))
	frame.addEventListener('scroll', update, { capture: true, passive: true })
	const sizes = new window.ResizeObserver(update)
	const watch = () => {
		for (const element of [scroller, ...scroller.children, ...inner()]) sizes.observe(element)
	}
	watch()
	new window.MutationObserver(() => {
		watch()
		update()
	}).observe(scroller, { childList: true })
	update()
}
