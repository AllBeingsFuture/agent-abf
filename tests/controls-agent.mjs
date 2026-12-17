import { createInterface } from 'node:readline'
const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
const values = { model: 'a', effort: 'low', mode: process.env.INITIAL_AGENT_MODE || 'read' }
function options() {
  return Object.entries(values).map(([id, currentValue]) => ({
    id, name: id, type: 'select', category: id === 'effort' ? 'thought_level' : id, currentValue,
    options: ({ model: ['a', 'b'], effort: ['low', 'high'], mode: ['read', 'write', 'agent-full-access', 'agent', 'workspace-write', 'read-only'] })[id]
      .map((value) => ({ name: value, value })),
  }))
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } })
  else if (method === 'session/new' || method === 'session/load')
    send({ id, result: { sessionId: 'session', configOptions: options() } })
  else if (method === 'session/set_config_option') {
    values[params.configId] = params.value
    send({ id, result: { configOptions: options() } })
  } else if (method === 'session/prompt') {
    const text = params.prompt[0].text
    send({ method: 'session/update', params: {
      sessionId: 'session', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
      },
    } })
    send({ id, result: { stopReason: 'end_turn' } })
  }
}
