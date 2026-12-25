import { createInterface } from 'node:readline'
const send = (body) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
const values = { model: 'a', effort: 'low', mode: process.env.INITIAL_AGENT_MODE || 'read' }
const legacy = process.argv.includes('--legacy-models')
function options() {
  return Object.entries(values).filter(([id]) => !legacy || id !== 'model').map(([id, currentValue]) => ({
    id, name: id, type: 'select', category: id === 'effort' ? 'thought_level' : id, currentValue,
    options: ({ model: ['a', 'b'], effort: ['low', 'high'], mode: ['read', 'write', 'agent-full-access', 'agent', 'workspace-write', 'read-only'] })[id]
      .map((value) => ({ name: value, value })),
  }))
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, params, id } = JSON.parse(line)
  if (method === 'initialize') send({ id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true,
    ...(process.argv.includes('--echo-images') ? {promptCapabilities:{image:true}} : {}) } } })
  else if (method === 'session/new' || method === 'session/load')
    send({ id, result: { sessionId: 'session', configOptions: options(), models: {
      currentModelId: 'a', availableModels: [{ modelId: 'a', name: 'Classic' }, { modelId: 'b', name: 'Quick' },
        { modelId: 'b' }, { modelId: 'unavailable' }, { modelId: 123 }, null],
    } } })
  else if (legacy && method === 'session/set_model') {
    if (params.sessionId !== 'session' || !['a','b'].includes(params.modelId))
      send({ id, error: { code: -32602, message: 'model unavailable' } })
    else { values.model = params.modelId; send({ id, result: {} }) }
  }
  else if (method === 'session/set_config_option') {
    values[params.configId] = params.value
    send({ id, result: { configOptions: options() } })
  } else if (method === 'session/prompt') {
    let text = process.argv.includes('--echo-effort') ? values.effort : legacy ? values.model : params.prompt[0].text
    if (process.argv.includes('--echo-images')) text += '\nImages received: ' + params.prompt.filter(p=>p.type==='image').length
    send({ method: 'session/update', params: {
      sessionId: 'session', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
      },
    } })
    send({ id, result: { stopReason: 'end_turn' } })
  }
}
