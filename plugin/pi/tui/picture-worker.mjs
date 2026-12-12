import { parentPort } from 'node:worker_threads'
import { decodePng } from './picture.mjs'

parentPort.on('message', ({ id, bytes }) => {
	const image = decodePng(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))
	if (!image) return parentPort.postMessage({ id, image: null })
	const data = new Uint8Array(image.data)
	parentPort.postMessage({ id, image: { ...image, data } }, [data.buffer])
})
