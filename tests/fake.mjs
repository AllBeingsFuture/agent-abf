// Local ACP protocol fixture. Runs offline in a disposable repository.
import { createInterface } from 'node:readline'
import { writeFileSync } from 'node:fs'
const send = (p) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...p }) + '\n')
const result = (id, result) => send({ id, result })
let waiting, loaded
const settings = { model: '6.3 Astra', effort: 'medium' }
function configOptions() {
  return Object.entries(settings).map(([id, currentValue]) => ({
    id, name: id, type: 'select', currentValue, category: id === 'model' ? 'model' : 'thought_level',
    options: (id === 'model' ? ['6.3 Astra', 'Fast'] : ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'persistent']).map(value => ({ value, name: value })),
  }))
}
function finish(id, text, usage) {
  for (const token of [text.slice(0, 3), text.slice(3)])
    send({
      method: 'session/update',
      params: {
        sessionId: 'test',
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: token } },
      },
    })
  result(id, { stopReason: 'end_turn', usage })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result: r } = JSON.parse(line)
  if (method === 'initialize')
    result(id, {
      protocolVersion: 1,
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true } },
      agentInfo: { name: 'Local fixture', version: '1' },
    })
  else if (method === 'session/new' || method === 'session/load') {
    loaded = method === 'session/load' && params.sessionId === 'test'
    result(id, { sessionId: 'test', configOptions: configOptions() })
  }
  else if (method === 'session/set_config_option') {
    settings[params.configId] = params.value
    result(id, { configOptions: configOptions() })
  }
  else if (method === 'session/prompt') {
    const p = params.prompt[0].text
    if (params.prompt[1]?.type === 'image') {
      finish(id, 'received ' + params.prompt[1].mimeType + ' ' + params.prompt[1].data)
      continue
    }
    if (p.includes('verify-load') && !loaded) process.exit(2)
    if (p.includes('项目协调者'))
      finish(
        id,
        JSON.stringify({
          tasks: [
            { title: 'task-a', brief: 'code-a', agent: 'codex' },
            { title: 'task-b', brief: 'code-b', agent: 'claude' },
          ],
        }),
      )
    else if (p.includes('向用户汇总以下执行结果')) finish(id, '合计 2 项')
    else if (p.includes('stream-ui-test')) {
      const update = (update) => send({ method: 'session/update', params: { sessionId: 'test', update } })
      await new Promise(resolve => setTimeout(resolve, 350))
      for (const key of ['a', 'b'])
        update({ sessionUpdate: 'tool_call', toolCallId: key, title: key, status: 'completed' })
      for (let i = 0; i < 12; i++) {
        update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '长回复测试 🌈\n\n'.repeat(6) } })
        await new Promise(resolve => setTimeout(resolve, 120))
      }
      update({ sessionUpdate: 'usage_update', used: 16300, size: 200000 })
      finish(id, '流式结束', {
        inputTokens: 3000, cachedReadTokens: 12000, cachedWriteTokens: 1000,
        outputTokens: 300, totalTokens: 16300,
      })
    }
    else if (p.includes('permission-test')) {
      waiting = id
      send({
        method: 'session/request_permission',
        id: 900,
        params: {
          sessionId: 'test',
          toolCall: { toolCallId: '1', title: 'approval test' },
          options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' }],
        },
      })
    } else if (!p.includes('hold-test')) {
      if (p.includes('code-')) writeFileSync('result.txt', p.slice(-6))
      setTimeout(() => finish(id, 'local result'), 80)
    }
  } else if (id === 900) finish(waiting, r.outcome.optionId || 'cancelled')
  else if (id != null) result(id, {})
}
