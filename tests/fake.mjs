// Local ACP protocol fixture. Runs offline in a disposable repository.
import { createInterface } from 'node:readline'
import { appendFileSync, writeFileSync } from 'node:fs'
const send = (p) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...p }) + '\n')
const result = (id, result) => send({ id, result })
const resumeOnly = process.argv.includes('resume-only')
const steering = process.argv.includes('--steering')
const canFork = process.argv.includes('--fork')
let sessionId = 'test'
let activePrompt, heldPrompt
let waiting, loaded, previewStep, forms, question
let repeatFailure = false, cancelAfterQuestion = false
let cursorClient, previousMessage, turn = 0, rewindMode
const cursorMessages = new Map()
const settings = { model: '6.3 Astra', effort: 'medium' }
if (process.argv.includes('--modes')) settings.mode = 'write'
const codexModes = process.argv.includes('--codex-modes')
if (codexModes) settings.mode = process.env.INITIAL_AGENT_MODE || 'agent'
const claudeModes = process.argv.includes('--claude-modes')
if (claudeModes) settings.mode = 'auto'
const modes = claudeModes ? ['default', 'acceptEdits', 'plan', 'auto', 'bypassPermissions']
  : codexModes ? ['agent', 'workspace-write', 'read-only'] : ['plan', 'write']
if (process.argv.includes('--record-channel')) {
  const baseUrl = JSON.parse(process.env.CODEX_CONFIG || '{}').model_providers?.abf_relay?.base_url
  appendFileSync(process.argv[3], JSON.stringify({ method: 'fixture/channel', baseUrl }) + '\n')
}
function configOptions() {
  const efforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
  if (settings.model === '6.3 Astra') efforts.push('persistent')
  if (!efforts.includes(settings.effort)) settings.effort = 'medium'
  return Object.entries(settings).map(([id, currentValue]) => ({
    id, name: id, type: 'select', currentValue, category: id === 'effort' ? 'thought_level' : id,
    options: (id === 'mode' ? modes : id === 'model' ? ['6.3 Astra', 'Fast'] : efforts)
      .map(value => ({ value, name: value })),
  }))
}
function finish(id, text, usage) {
  for (const token of [text.slice(0, 3), text.slice(3)])
    send({
      method: 'session/update',
      params: {
        sessionId,
        update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: token } },
      },
    })
  result(id, { stopReason: 'end_turn', usage })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result: r } = JSON.parse(line)
  if (process.argv[2] === '--record' && (method?.startsWith('session/') || method === '_session/steering'))
    appendFileSync(process.argv[3], JSON.stringify({ method, params }) + '\n')
  if (method === 'initialize') forms = params.clientCapabilities?.elicitation?.form
  if (method === 'initialize') cursorClient = params.clientCapabilities?.session?.rewind
  if (method === 'initialize')
    result(id, {
      protocolVersion: 1,
      authMethods: process.argv.includes('--login') ? [
        { id: 'api-key', name: 'API Key' }, { id: 'chat-gpt', name: 'ChatGPT' },
      ] : [],
      _meta: steering ? { steering: { supported: true } } : undefined,
      agentCapabilities: { loadSession: !resumeOnly, sessionCapabilities: resumeOnly ? { resume: {} } :
        process.argv[4] === 'modern' ? { systemPrompt: {}, ...(canFork && { fork: {} }) } : {}, promptCapabilities: { image: true } },
      agentInfo: { name: 'Local fixture', version: '1' },
    })
  else if (method === 'authenticate' && process.argv.includes('--login')) {
    appendFileSync(process.argv[3], JSON.stringify(params) + '\n')
    result(id, {})
  }
  else if (method === 'session/fork' && canFork) {
    sessionId = params.sessionId + '-fork'
    result(id, { sessionId, configOptions: configOptions() })
  }
  else if (method === 'session/new' || method === 'session/load' || method === 'session/resume') {
    if (method === 'session/load' && resumeOnly) throw Error('agent only supports resume')
    loaded = method !== 'session/new' && params.sessionId === 'test'
    if (canFork && params.sessionId) sessionId = params.sessionId
    send({ method: 'session/update', params: { sessionId: 'test', update: {
      sessionUpdate: 'available_commands_update', availableCommands: [
        { name: 'tests', description: '列出测试', input: { hint: '文件' } },
        { name: 'test-plan', description: '生成测试计划' },
        { name: 'bad\nname', description: 'invalid' },
      ],
    } } })
    result(id, { sessionId, configOptions: configOptions() })
  }
  else if (method === 'session/set_config_option') {
    settings[params.configId] = params.value
    result(id, { configOptions: configOptions() })
  }
  else if (method === 'session/rewind') {
    if (rewindMode === 'refuse') {
      send({ id, error: { code: -32602, message: 'Cursor expired' } })
      continue
    }
    previousMessage = cursorMessages.get(params.cursorId)
    if (rewindMode !== 'silent') send({ method: 'session/update', params: { sessionId: 'test', update: {
      sessionUpdate: 'session_rewound', cursorId: rewindMode === 'mismatch' ? 'cut-2' : params.cursorId,
    } } })
    result(id, {})
  }
  else if (method === '_session/steering') {
    if (!steering || !activePrompt || params.sessionId !== 'test' ||
        params._meta?.steering?.idleBehavior !== 'promptRequired') throw Error('Invalid steering request')
    const text = params.prompt[0].text
    if (text === 'reject-steer') {
      send({ id, error: { code: -32602, message: 'Invalid input' } })
    } else if (text === 'end-before-steer') {
      finish(activePrompt, 'original reply')
      activePrompt = undefined
      setTimeout(() => result(id, { outcome: 'promptRequired', reason: 'noRunningTurn' }), 30)
    } else {
      result(id, { outcome: 'injected' })
      if (params.prompt.length > 1) {
        finish(activePrompt, 'steered with ' + params.prompt.slice(1).map(image => image.mimeType).join(', '))
        activePrompt = undefined
      }
    }
  }
  else if (method === '_fixture/end' && heldPrompt != null) {
    finish(heldPrompt, 'local result')
    heldPrompt = undefined
  }
  else if (method === '_fixture/update' && heldPrompt != null) {
    send({ method: 'session/update', params: { sessionId, ...params } })
  }
  else if (method === 'session/prompt') {
    const p = params.prompt[0].text
    if (activePrompt) throw Error('Concurrent prompts')
    if (p.endsWith('decline-test') || p.endsWith('permission-stop-test')) {
      waiting = id
      const options = [
        { optionId: 'allow_once', kind: 'allow_once', name: 'Yes' },
        { optionId: 'cancel', kind: 'reject_once', name: 'Stop' },
      ]
      if (p.endsWith('decline-test')) options.push({ optionId: 'decline', kind: 'reject_once', name: 'Skip' })
      send({ method: 'session/request_permission', id: 902, params: {
        sessionId: 'test', toolCall: { toolCallId: '1', title: 'approval test' }, options,
      } })
      continue
    }
    if (p.includes('failed-tool-test') || repeatFailure) {
      const emit = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      const toolCallId = 'command-' + id
      emit({ sessionUpdate: 'tool_call', toolCallId, kind: 'execute', title: 'git status', status: 'in_progress' })
      emit({ sessionUpdate: 'tool_call_update', toolCallId, status: 'failed' })
      if (p.endsWith('hold-test')) continue
      repeatFailure = p.endsWith('failed-tool-test twice')
      cancelAfterQuestion = p.includes('question-test')
      if (!cancelAfterQuestion) {
        result(id, { stopReason: p.endsWith('refusal') ? 'refusal' : p.endsWith('complete') ? 'end_turn' : 'cancelled' })
        continue
      }
    }
    if (p.endsWith('cancel-only-test')) {
      result(id, { stopReason: 'cancelled' })
      continue
    }
    if (steering && p.endsWith('steer-test')) {
      activePrompt = id
      send({ method: 'session/update', params: { sessionId: 'test', update: {
        sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'awaiting follow-up' },
      } } })
      continue
    }
    if (p.includes('rewind-test')) {
      if (!cursorClient) throw Error('rewind capability missing')
      const emit = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      turn++
      rewindMode = ['silent', 'refuse', 'mismatch'].find(mode => p.includes(mode))
      if (previousMessage && !p.includes('no-cursor')) {
        const cursorId = 'cut-' + turn
        cursorMessages.set(cursorId, previousMessage)
        emit({ sessionUpdate: 'cursor_update', cursorId, capabilities: { rewind: {} },
          anchor: { type: 'agent_message', messageId: previousMessage, position: 'after' } })
        if (p.includes('withdrawn')) emit({ sessionUpdate: 'cursor_update', cursorId, capabilities: null })
      }
      previousMessage = 'reply-' + turn
      emit({ sessionUpdate: 'agent_message_chunk', messageId: previousMessage, content: { type: 'text', text: 'answered-' + turn } })
      if (p.includes('early-cursor')) {
        const cursorId = 'early-' + turn
        cursorMessages.set(cursorId, previousMessage)
        emit({ sessionUpdate: 'cursor_update', cursorId, capabilities: { rewind: {} },
          anchor: { type: 'agent_message', messageId: previousMessage, position: 'after' } })
      }
      result(id, { stopReason: 'end_turn' })
      continue
    }
    if (process.argv.includes('--workspace-edits') && p.endsWith('检查导航栏在不同窗口下的表现。')) {
      const emit = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      emit({ sessionUpdate: 'plan', entries: ['读取导航配置', '检查窄窗口布局', '验证键盘操作'].map((content, i) =>
        ({ content, priority: 'medium', status: ['completed', 'in_progress', 'pending'][i] })) })
      emit({ sessionUpdate: 'tool_call', toolCallId: 'view', kind: 'read', title: 'src/导航.ts', status: 'completed' })
      emit({ sessionUpdate: 'tool_call', toolCallId: 'run', kind: 'execute', title: 'npm run test:windows', status: 'in_progress' })
      continue
    }
    if (process.argv.includes('--workspace-edits') && p.endsWith('整理导航栏的改动和验证结果。')) {
      const emit = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      emit({ sessionUpdate: 'tool_call', toolCallId: 'nav', kind: 'edit', title: 'Editing files', status: 'completed',
        content: [{ type: 'diff', path: 'src/导航.ts', oldText: 'const gap = 6', newText: 'const gap = 8\nconst size = 16' }] })
      emit({ sessionUpdate: 'usage_update', used: 24200, size: 128000 })
      const fullUsage = process.argv.includes('--report-usage')
      if (fullUsage) await new Promise(resolve => setTimeout(resolve, 500))
      finish(id, [
        '## 导航栏已更新', '统一了侧栏和工具栏的间距，保留了原有的键盘操作。',
        '| 检查项 | 结果 |\n|---|---|\n| 窄窗口 | 长标题自动省略 |\n| 键盘导航 | Tab 顺序正常 |',
        '在 `src/导航.ts` 中调整了两处尺寸：', '```ts\nconst gap = 8\nconst size = 16\n```',
        '> 修改仅在 Windows 上生效。',
      ].join('\n\n'), fullUsage ? { inputTokens: 6000, cachedReadTokens: 18000, outputTokens: 80, totalTokens: 24080 } : undefined)
      continue
    }
    if (process.argv.includes('--workspace-edits') && p.includes('统一导航和工具栏')) {
      const emit = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      emit({ sessionUpdate: 'plan', entries: ['整理导航', '核对颜色'].map(content =>
        ({ content, priority: 'medium', status: 'completed' })) })
      emit({ sessionUpdate: 'tool_call', toolCallId: 'read', kind: 'read', title: '读取配置', status: 'completed' })
      for (const [i, path] of ['src\\导航.ts', process.cwd().replaceAll('\\', '/') + '/SRC/导航.TS', 'src/theme.css', 'notes.md', 'tests/nav.ts', 'failed.md'].entries()) {
        emit({ sessionUpdate: 'tool_call', toolCallId: 'edit-' + i, kind: 'edit', title: 'Editing files',
          status: path === 'failed.md' ? 'failed' : 'completed', locations: [{ path }],
          content: [{ type: 'diff', path, oldText: 'before', newText: 'after' }] })
      }
      finish(id, '已统一侧栏和工具栏的配色，补充了键盘导航测试。')
      continue
    }
    if (p.includes('activity-test')) {
      const update = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      update({ sessionUpdate: 'plan_update', plan: { type: 'markdown', planId: 'p', content: '先检查样式，然后跑测试。' } })
      update({ sessionUpdate: 'compaction_summary_chunk', compactionId: 'c', content: { type: 'text', text: '已检查' } })
      update({ sessionUpdate: 'compaction_summary_chunk', compactionId: 'c', content: { type: 'text', text: '样式。' } })
      update({ sessionUpdate: 'compaction_update', compactionId: 'c', status: 'completed' })
      update({ sessionUpdate: 'notice', title: '本轮已使用缓存', severity: 'info' })
      update({ sessionUpdate: 'prompt_suggestions_update', suggestions: [
        { prompt: [{ type: 'text', text: '查看本轮测试报告' }] },
      ] })
      finish(id, 'activity recorded')
      continue
    }
    if (p.includes('question-test')) {
      if (!forms) throw Error('Form capability not advertised')
      question = id
      send({ method: 'elicitation/create', id: 901, params: {
        sessionId: p.includes('wrong-session') ? 'other' : 'test', mode: 'form', message: '请选择布局',
        requestedSchema: { type: 'object', description: '请确认实现方式', properties: {
          approach: { type: 'string', title: '请选择布局', oneOf: [
            { const: 'grid', title: '网格', description: '适合图片展示' }, { const: 'list', title: '列表' },
          ] },
          platforms: { type: 'array', title: '平台', items: { type: 'string', enum: ['iOS', 'Android'] }, minItems: 1 },
          count: { type: 'integer', title: '每页条数', minimum: 1, maximum: 100 },
          enabled: { type: 'boolean', title: '启用动画' },
          note: { type: 'string', title: '备注', maxLength: 80, _meta: { codex: { isSecret: p.includes('secret-field') } } },
        }, required: ['approach', 'platforms', 'count', 'enabled'] },
      } })
      continue
    }
    if (p.endsWith('reply-links-test')) {
      finish(id, '[View screenshot](./build/ui-check/typography.png) · [Watch video](./build/ui-check/demo%20clip.mp4) · https://example.invalid/docs · ' +
        '[View source](./build/ui-check/示例.ts) · [View report](./build/ui-check/启动%20工具.command) · ' +
        '![Diagram](https://example.invalid/image.png) · [Unsupported](data:text/plain,test)')
      continue
    }
    if (p.includes('paging-test')) {
      const emit = update => send({ method: 'session/update', params: { sessionId: 'test', update } })
      for (let n = 0; n < 105; n++) {
        emit({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'history-record-' + n + '.' } })
        emit({ sessionUpdate: 'tool_call', toolCallId: 'page-' + n, kind: 'read', title: 'File ' + n, status: 'completed' })
      }
      finish(id, 'paging completed')
      continue
    }
    const marker = p.match(/ABF_BROWSER_[a-f0-9-]+/)?.[0]
    if (p.includes('exercise preview bridge') && marker) previewStep = 0
    if (marker && previewStep !== undefined) {
      const actions = [
        { action: 'snapshot' }, { action: 'type', selector: '#query', text: 'worked' },
        { action: 'click', selector: '#submit' }, { action: 'screenshot' },
      ]
      if (previewStep === 1 && !p.includes('#submit')) throw Error('Missing snapshot')
      if (previewStep === 3 && !p.includes('received worked')) throw Error('Interaction failed')
      if (previewStep === 4) {
        if (!params.prompt[1]?.data.startsWith('iVBOR')) throw Error('Missing PNG')
        previewStep = undefined
        finish(id, 'preview interaction completed')
      } else finish(id, marker + ' ' + JSON.stringify(actions[previewStep++]))
      continue
    }
    if (params.prompt[1]?.type === 'image') {
      finish(id, 'received ' + params.prompt[1].mimeType + ' ' + params.prompt[1].data)
      continue
    }
    if (p.includes('verify-load') && !loaded) process.exit(2)
    const auto = p.match(/ABF_AUTO_[a-f0-9-]+/)?.[0]
    if (process.argv.includes('--windows-team') && p.includes('检查新版工作区') && p.includes('\nTeam results\n')) {
      const reports = JSON.parse(p.split('\nTeam results\n').at(-1))
      finish(id, `已汇总 ${reports.length} 份子任务报告`)
      continue
    }
    if (process.argv.includes('--windows-team') && p.includes('检查导航和键盘操作')) {
      if (auto && p.endsWith('检查导航和键盘操作')) {
        finish(id, '我会分别检查界面和键盘操作，再核对两份结果。\n' + auto + ' ' + JSON.stringify({
          tasks: [
            { title: '调整导航栏布局', brief: '整理侧栏间距，保留常用入口。', agent: 'codex' },
            { title: '检查键盘操作', brief: '验证焦点顺序和键盘快捷键。', agent: 'claude' },
          ],
        }))
      } else if (auto) finish(id, '已核对两份报告。导航栏布局和键盘操作可分别在子任务中验收。')
      else if (p.endsWith('整理侧栏间距，保留常用入口。')) {
        writeFileSync('导航 样式.css', '.sidebar { padding: 12px; }\n')
        finish(id, '已调整侧栏间距，常用入口保持可见。')
      } else {
        writeFileSync('检查.md', 'Tab 焦点顺序正常。\n')
        finish(id, '已验证 Tab 和 Shift+Tab，可双向切换焦点。')
      }
      continue
    }
    if (auto && p.endsWith('planning fixture'))
      finish(id, 'I can delegate two independent changes.\n' + auto + ' ' + JSON.stringify({
        tasks: ['a', 'b'].map(title => ({ title, brief: 'code-' + title, agent: 'codex' })),
      }))
    else if (p.includes('read-only project coordinator'))
      finish(
        id,
        JSON.stringify({
          tasks: [
            { title: 'task-a', brief: 'code-a', agent: 'codex' },
            { title: 'task-b', brief: 'code-b', agent: 'claude' },
          ],
        }),
      )
    else if (p.includes('Summarize the results, unresolved issues')) finish(id, '合计 2 项')
    else if (p.includes('stream-ui-test')) {
      const update = (update) => send({ method: 'session/update', params: { sessionId: 'test', update } })
      update({ sessionUpdate: 'plan', entries: [
        { content: '查看项目', status: 'completed', priority: 'high' },
        { content: '运行检查', status: 'in_progress', priority: 'medium' },
      ] })
      await new Promise(resolve => setTimeout(resolve, 350))
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Checking the workspace.' } })
      update({ sessionUpdate: 'tool_call', toolCallId: 'a', kind: 'execute', title: 'git status --short', status: 'completed' })
      update({ sessionUpdate: 'tool_call', toolCallId: 'b', kind: 'execute',
        title: 'rg -n "toolGroup" src/main.tsx src/style.css scripts/smoke.mjs tests/fake.mjs desktop/engine.ts', status: 'in_progress' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed' })
      update({ sessionUpdate: 'tool_call_update', toolCallId: 'b',
        content: [{ type: 'content', content: { type: 'text', text: 'src/style.css:1039:.toolGroup summary' } }] })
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
    } else if (p.includes('hold-test')) {
      heldPrompt = id
      if (p.endsWith('reasoning-hold-test')) send({ method: 'session/update', params: { sessionId, update: {
        sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'private fixture thought' },
      } } })
    }
    else {
      if (p.includes('code-')) writeFileSync('result.txt', p.slice(-6))
      setTimeout(() => finish(id, 'local result'), 80)
    }
  } else if (id === 902) {
    if (r.outcome.outcome === 'cancelled' || r.outcome.optionId === 'cancel') result(waiting, { stopReason: 'cancelled' })
    else finish(waiting, r.outcome.optionId)
  } else if (id === 901 && cancelAfterQuestion) result(question, { stopReason: 'cancelled' })
  else if (id === 901) finish(question, 'form-response ' + JSON.stringify(r))
  else if (id === 900) finish(waiting, r.outcome.optionId || 'cancelled')
  else if (id != null) result(id, {})
}
