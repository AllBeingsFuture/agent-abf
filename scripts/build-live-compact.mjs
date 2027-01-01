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
    name: 'live-compact',
    setup(builder) {
      // Claude does not send Codex turn metadata. A bound server must never
      // accept a different archive id from the model or a client request.
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]mcp-server\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const lookup = 'const id = meta?.threadId ||'
        if (!source.includes(lookup)) throw Error('Review Live Compact MCP session binding.')
        return { contents: source.replace(lookup, 'const id = process.argv[4] || meta?.threadId ||') }
      })
      // Use a 160-token estimate for the shorter standard preview in both the
      // literal cat check and final admission. Actual savings and reread cost
      // still decide whether to replace the output.
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]session-policy\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const policy = 'ingressPolicy(s, failed = false)'
        const base = 'const base = computeBashIngressThreshold(...args,POLICY_PRIORS.DEFAULT_PREVIEW_TOKENS,q)'
        if (!source.includes(policy) || !source.includes(base) || !source.includes('threshold:Math.max(base,'))
          throw Error('Review Live Compact ingress thresholds.')
        return { contents: source
          .replace(policy, 'ingressPolicy(s, failed = false, mcp = false)')
          .replace(base, "const concise = p.cfg.preset === 'latest' && !failed && !mcp\n" +
            '  const base = computeBashIngressThreshold(...args,concise ? 160 : POLICY_PRIORS.DEFAULT_PREVIEW_TOKENS,q)')
          .replace('threshold:Math.max(base,', 'concise, threshold:Math.max(base,') }
      })
      // Reuse upstream JSON summaries and diagnostic matching for both previews.
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]preview\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        return { contents: source + '\nexport { structured }' }
      })
      builder.onLoad({ filter: /[\\/]codex-live-compact[\\/]src[\\/]ingress\.js$/ }, async ({ path }) => {
        const source = await readFile(path, 'utf8')
        const check = "const text = bytes.toString()\n  if (text.includes('\\0') || !Buffer.from(text).equals(bytes)) return"
        const pricing = 'ingressPolicy(s,failed || Boolean(code))'
        const sample = 'preview(text,target,bytes.length,code,stderr)'
        if (![check, pricing, sample].every(part => source.includes(part))) throw Error('Review Live Compact output handling.')
        return { contents: 'import { isUtf8 } from "node:buffer"\n' +
          'import { diagnostic, structured } from "./preview.js"\n' +
          'import { concisePreview } from "./liveCompactPreview.js"\n' +
          source.replace(pricing, 'ingressPolicy(s,failed || Boolean(code),mcp)')
            .replace(check, 'if (bytes.includes(0) || !isUtf8(bytes)) return\n  const text = bytes.toString()')
            .replace(sample, 'pricing.concise ? concisePreview(text,target,bytes.length,code,stderr,diagnostic,structured) : ' + sample) }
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
  external: ['./shared.js', './liveCompactPreview.js'],
})
