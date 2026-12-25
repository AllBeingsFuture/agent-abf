import { Worker, parentPort, workerData } from 'node:worker_threads'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type * as Ort from 'onnxruntime-common'

// CPU inference runs outside Electron's main thread. All sessions share one
// lazy worker and release its model when there are no recent memory requests.
export class MemoryVectors {
  private worker?: Worker
  private serial = 0
  private pending = new Map<number, (value?: Float32Array) => void>()
  private timer?: NodeJS.Timeout
  constructor(private directory: string) {}

  encode(text: string): Promise<Float32Array | undefined> {
    if (!this.worker) {
      if (!existsSync(join(this.directory, 'model_quantized.onnx'))) return Promise.resolve(undefined)
      const worker = this.worker = new Worker(new URL(import.meta.url), { workerData: this.directory })
      worker.on('message', ({ id, vector }) => {
        if (worker !== this.worker) return
        this.pending.get(id)?.(vector)
        this.pending.delete(id)
        if (!this.pending.size) this.timer = setTimeout(() => this.close(), 120000).unref()
      })
      worker.on('error', () => { if (worker === this.worker) this.close() })
      worker.on('exit', () => { if (worker === this.worker) this.close() })
    }
    clearTimeout(this.timer)
    const id = ++this.serial
    return new Promise(resolve => {
      const timeout = setTimeout(() => this.close(), 15000)
      this.pending.set(id, value => { clearTimeout(timeout); resolve(value) })
      this.worker!.postMessage({ id, text: text.slice(0, 4000) })
    })
  }

  close() {
    clearTimeout(this.timer)
    void this.worker?.terminate()
    this.worker = undefined
    for (const resolve of this.pending.values()) resolve()
    this.pending.clear()
  }
}

async function serve(directory: string) {
  const { Tokenizer } = await import('@huggingface/tokenizers')
  const read = (file: string) => readFileSync(join(directory, file))
  const tokenizer = new Tokenizer(JSON.parse(read('tokenizer.json').toString()), JSON.parse(read('tokenizer_config.json').toString()))
  const ort: typeof Ort = await import(pathToFileURL(join(directory, 'ort.node.min.mjs')).href)
  ort.env.wasm.numThreads = 1
  const model = await ort.InferenceSession.create(read('model_quantized.onnx'))
  parentPort!.on('message', async ({ id, text }) => {
    const ids = tokenizer.encode(text).ids
    if (ids.length > 256) ids.splice(255, ids.length - 256)
    const tensor = (values: BigInt64Array) => new ort.Tensor('int64', values, [1, ids.length])
    const result = await model.run({
      input_ids: tensor(BigInt64Array.from(ids, BigInt)),
      attention_mask: tensor(new BigInt64Array(ids.length).fill(1n)),
      token_type_ids: tensor(new BigInt64Array(ids.length)),
    })
    // Mean-pool unpadded word pieces and normalize for cosine similarity.
    const hidden = result.last_hidden_state.data as Float32Array
    const vector = new Float32Array(384)
    for (let i = 0; i < hidden.length; i++) vector[i % vector.length] += hidden[i]
    const length = Math.hypot(...vector) || 1
    for (let i = 0; i < vector.length; i++) vector[i] /= length
    parentPort!.postMessage({ id, vector })
  })
}

if (parentPort) await serve(workerData)
