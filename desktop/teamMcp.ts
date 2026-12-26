// Stdio MCP adapter. All tool arguments are validated again by the Rust controller.
import { createConnection, type Socket } from 'node:net'
import { createInterface } from 'node:readline'
import { collaborationTools } from './prompts.js'

const active = new Map<string | number, Socket>()
const input = createInterface({ input: process.stdin })
input.on('close', () => { for (const socket of active.values()) socket.destroy() })
input.on('line', line => {
  let request
  try { request = JSON.parse(line) } catch { return }
  const { id, method, params } = request ?? {}
  const send = (response: object) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...response }) + '\n')
  if (method === 'notifications/cancelled') active.get(params?.requestId)?.destroy()
  if (typeof id !== 'number' && typeof id !== 'string') return
  if (method === 'initialize') return send({ result: {
    protocolVersion: params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} },
    serverInfo: { name: 'abf_team', version: '1.0.0' },
  } })
  if (method === 'ping') return send({ result: {} })
  if (method === 'tools/list') return send({ result: { tools: collaborationTools } })
  if (method !== 'tools/call') return send({ error: { code: -32601, message: 'Unknown method' } })
  const socket = createConnection(process.env.ABF_TEAM_PIPE!)
  active.set(id, socket)
  let response = ''
  socket.setEncoding('utf8').on('data', chunk => { response += chunk })
  socket.on('error', () => socket.destroy())
  socket.on('close', () => {
    active.delete(id)
    let body
    try { body = JSON.parse(response) } catch { body = { error: 'Collaboration session ended.' } }
    // Keep the V2 wait result independent of any mail that could not be
    // delivered through ACP while the model was blocked on this tool.
    let mail: string[] = []
    if (params?.name === 'wait_agent' && Array.isArray(body.result?.messages)) {
      mail = body.result.messages
      delete body.result.messages
    }
    const text = body.error ?? (typeof body.result === 'string' ? body.result : JSON.stringify(body.result))
    send({ result: { isError: !!body.error, content: [text, ...mail].map(text => ({ type: 'text', text })) } })
  })
  socket.write(JSON.stringify({ token: process.env.ABF_TEAM_TOKEN, name: params?.name, args: params?.arguments ?? {} }) + '\n')
})
