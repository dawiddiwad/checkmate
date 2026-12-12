export function createAgent(origin) {
	const base = new URL(origin)
	const cookies = new Map()

	function keepCookies(response) {
		for (const line of response.headers.getSetCookie()) {
			const [pair] = line.split(';')
			const at = pair.indexOf('=')
			if (at > 0) cookies.set(pair.slice(0, at).trim(), pair.slice(at + 1).trim())
		}
	}

	function headers(extra = {}) {
		const cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
		return { ...(cookie ? { Cookie: cookie } : {}), ...extra }
	}

	async function request(path, fields = null, binary = false) {
		let url = new URL(path, base)
		let body = fields ? new URLSearchParams(fields) : null
		for (let hops = 0; hops < 8; hops++) {
			const response = await fetch(url, {
				method: body ? 'POST' : 'GET',
				body,
				redirect: 'manual',
				headers: headers(body ? { Origin: base.origin } : {}),
				signal: AbortSignal.timeout(30_000),
			})
			keepCookies(response)
			const next = response.headers.get('location')
			if (response.status >= 300 && response.status < 400 && next) {
				url = new URL(next, url)
				body = null
				continue
			}
			const type = (response.headers.get('content-type') ?? '').split(';')[0].trim()
			const readable = type.startsWith('text/') || type === 'application/json'
			return {
				path: url.pathname + url.search + url.hash,
				status: response.status,
				type,
				text: readable && !binary ? await response.text() : '',
				bytes: binary ? Buffer.from(await response.arrayBuffer()) : null,
			}
		}
		throw new Error('Checkmate redirected too many times.')
	}

	function events(path, onMessage) {
		const stop = new AbortController()
		async function listen() {
			while (!stop.signal.aborted) {
				try {
					const response = await fetch(new URL(path, base), { headers: headers(), signal: stop.signal })
					const decoder = new TextDecoder()
					let pending = ''
					for await (const chunk of response.body) {
						pending += decoder.decode(chunk, { stream: true })
						const messages = pending.split('\n\n')
						pending = messages.pop()
						if (messages.some((message) => /^data:/m.test(message))) onMessage()
					}
				} catch {}
				await new Promise((resolve) => setTimeout(resolve, 2000))
			}
		}
		listen()
		return () => stop.abort()
	}

	return {
		origin: base.origin,
		get: (path) => request(path),
		bytes: (path) => request(path, null, true),
		post: (path, fields) => request(path, fields),
		events,
	}
}
