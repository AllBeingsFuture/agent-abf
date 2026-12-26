import { randomBytes } from 'node:crypto'
import { createServer, type Socket } from 'node:net'
import { fileURLToPath } from 'node:url'

export type TeamHandler = (name: string, args: unknown, signal: AbortSignal) => Promise<unknown>

// One private IPC endpoint per ACP link. The host binds the caller to
// this link, never to a model-supplied task id. Each connection makes one call.
export class TeamBridge {
  private readonly endpoint = (process.platform === 'win32' ? '\\\\.\\pipe\\' : '/tmp/') +
    'abf-team-' + randomBytes(20).toString('hex')
  private readonly sockets = new Set<Socket>()
  private readonly token = randomBytes(32).toString('hex')
  private readonly server = createServer(socket => {
    this.sockets.add(socket)
    const controller = new AbortController()
    socket.once('close', () => {
      this.sockets.delete(socket)
      controller.abort()
    })
    socket.on('error', () => socket.destroy())
    socket.setTimeout(5000, () => socket.destroy())
    let line = ''
    socket.setEncoding('utf8').on('data', chunk => {
      line += chunk
      if (line.length > 128 * 1024) return socket.destroy()
      if (!line.includes('\n')) return
      socket.removeAllListeners('data')
      socket.setTimeout(0)
      let call
      try { call = JSON.parse(line) } catch { return socket.destroy() }
      if (call?.token !== this.token || typeof call.name !== 'string') return socket.destroy()
      void this.handle(call.name, call.args, controller.signal).then(
        result => socket.end(JSON.stringify({ result })),
        error => socket.end(JSON.stringify({ error: String(error.message ?? error) })),
      )
    })
  })
  constructor(private host: string, private handle: TeamHandler) {}
  async start() {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.endpoint, resolve)
    })
  }
  spec() {
    return {
      name: 'abf_team', command: this.host, args: [fileURLToPath(new URL('./teamMcp.js', import.meta.url))],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'ABF_TEAM_PIPE', value: this.endpoint },
        { name: 'ABF_TEAM_TOKEN', value: this.token },
      ],
    }
  }
  close() {
    this.server.close()
    for (const socket of this.sockets) socket.destroy()
  }
}
