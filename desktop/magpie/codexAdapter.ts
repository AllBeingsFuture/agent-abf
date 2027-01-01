// Loaded with --import only in the Magpie codex-acp process. Link prepares the
// private catalog before sending initialize. Leave that message for ACP to read.
import childProcess from 'node:child_process'
import { once } from 'node:events'
import { syncBuiltinESMExports } from 'node:module'

const catalog = process.env.ABF_MAGPIE_CODEX_CATALOG
delete process.env.ABF_MAGPIE_CODEX_CATALOG
if (!catalog) throw Error('缺少 Magpie 模型目录。')
await once(process.stdin, 'readable')
if (!process.stdin.readableLength) process.exit(0)

// codex-acp 2.16 forwards CODEX_CONFIG.model_catalog_json to thread/start only.
// model/list instead uses the app-server startup config, where a global catalog
// overrides even a provider's model_catalog_url. Add the file at that layer too.
childProcess.spawn = new Proxy(childProcess.spawn, {
  apply(spawn, self, args) {
    const [file, argv] = args
    const codex = process.env.CODEX_PATH
    if (Array.isArray(argv) && (codex ? file === codex && argv[0] === 'app-server'
      : file === process.execPath && argv[1] === 'app-server'))
      args[1] = [...argv, '-c', 'model_catalog_json=' + JSON.stringify(catalog)]
    return Reflect.apply(spawn, self, args)
  },
})
syncBuiltinESMExports()
