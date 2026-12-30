import { build } from 'esbuild'
import { readFile } from 'node:fs/promises'

// The pinned 0.2.0 uses CAP for both input buffers and the entire archive.
// Adapt the eviction calculation in our bundled copy. Keep upstream's
// per-file bounds, locking, publication order and least-recently-used eviction.
await build({
  entryPoints: ['desktop/liveCompactRuntime.ts'],
  outfile: 'build/liveCompactRuntime.js',
  platform: 'node', format: 'esm', bundle: true,
  plugins: [{
    name: 'compact-storage',
    setup(builder) {
      // Claude does not send Codex turn metadata. A bound server must never
      // accept a different archive id from the model or a client request.
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]mcp-server\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const lookup = 'const id = meta?.threadId ||'
        if (!source.includes(lookup)) throw Error('Review Live Compact MCP session binding.')
        return { contents: source.replace(lookup, 'const id = process.argv[4] || meta?.threadId ||') }
      })
      // Validate the original bytes directly instead of allocating another
      // full-size buffer to round-trip the decoded log back to UTF-8.
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]ingress\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const check = "const text = bytes.toString()\n  if (text.includes('\\0') || !Buffer.from(text).equals(bytes)) return"
        if (!source.includes(check)) throw Error('Review Live Compact UTF-8 validation.')
        return { contents: 'import { isUtf8 } from "node:buffer"\n' +
          source.replace(check, 'if (bytes.includes(0) || !isUtf8(bytes)) return\n  const text = bytes.toString()') }
      })
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]shadow\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const eviction = 'let needed = bytes + size - cap'
        const stats = 'return { budget: CAP, vaultBytes: bytes, sessions }'
        if (source.split(eviction).length !== 2 || !source.includes(stats))
          throw Error('Review the Live Compact storage adapter for this upstream version.')
        return {
          contents: 'import { compactBudget } from "./shared.js"\n' + source
            .replace(eviction, 'let needed = bytes + size - compactBudget')
            .replace(stats, 'return { budget: compactBudget, vaultBytes: bytes, sessions }'),
        }
      })
    },
  }],
  external: ['./shared.js'],
})
