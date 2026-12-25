// Build-time only. Ship the quantized MiniLM model and the CPU WASM backend,
// never a Python distribution, package manager or runtime downloader.
import { createHash } from 'node:crypto'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const dir = resolve('build/memory-model')
await mkdir(dir, { recursive: true })
const sources = {
  'onnx/model_quantized.onnx': 'afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1',
  'tokenizer.json': 'da0e79933b9ed51798a3ae27893d3c5fa4a201126cef75586296df9b4d2c62a0',
  'tokenizer_config.json': '9261e7d79b44c8195c1cada2b453e55b00aeb81e907a6664974b4d7776172ab3',
}
const digest = data => createHash('sha256').update(data).digest('hex')
for (const [path, expected] of Object.entries(sources)) {
  const file = join(dir, path.split('/').pop())
  if (await readFile(file).then(data => digest(data) === expected, () => false)) continue
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const url = 'https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/' + path
      const response = await fetch(url, { signal: AbortSignal.timeout(120000) })
      if (!response.ok) throw Error('MiniLM download failed: HTTP ' + response.status)
      const data = new Uint8Array(await response.arrayBuffer())
      if (digest(data) !== expected) throw Error('Unexpected MiniLM build asset: ' + path)
      await writeFile(file, data)
      break
    } catch (error) {
      if (attempt === 2) throw error
    }
  }
}
const runtime = ['ort.node.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']
for (const name of runtime)
  await copyFile(join('node_modules/onnxruntime-web/dist', name), join(dir, name))
await copyFile('assets/memory-notices.txt', join(dir, 'NOTICES.txt'))

export async function copyMemoryAssets(build) {
  const target = join(build, 'memory-model')
  await mkdir(target, { recursive: true })
  for (const file of [...runtime, ...Object.keys(sources).map(path => basename(path)), 'NOTICES.txt'])
    await copyFile(join(dir, file), join(target, file))
}
