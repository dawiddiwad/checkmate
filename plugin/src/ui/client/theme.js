function applySwitch(button) {
	const root = document.documentElement
	if (button.name === 'theme') {
		root.dataset.theme = button.value
		const contrast = button.value === 'contrast'
		button.value = contrast ? 'crt' : 'contrast'
		button.textContent = contrast ? 'Theme:Contrast' : 'Theme:CRT'
		for (const frame of document.querySelectorAll('.e84-evidence__frame')) {
			const url = new URL(frame.src)
			url.searchParams.set('theme', root.dataset.theme)
			frame.src = url.href
		}
		return
	}
	root.dataset.effects = button.value
	const off = button.value === 'off'
	button.value = off ? 'on' : 'off'
	button.textContent = off ? 'FX:Off' : 'FX:On'
}

export function attachTheme() {
	document.addEventListener('submit', (event) => {
		const form = event.target
		if (!form.matches('[data-theme-form]')) return
		event.preventDefault()
		const button = form.querySelector('button')
		const data = new URLSearchParams(new FormData(form))
		data.set(button.name, button.value)
		fetch(form.action, { method: 'POST', body: data, redirect: 'manual' }).catch(() => {})
		applySwitch(button)
	})
}
