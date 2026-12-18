import { mobileQuestion } from './mobileQuestion.js'

export const mobilePage = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>abf · 手机端</title>
<style>
:root { color-scheme:light dark; font:16px/1.55 -apple-system,system-ui,sans-serif }
body { max-width:36rem; margin:auto; padding:1rem; overflow-wrap:anywhere }
header { display:flex; justify-content:space-between; align-items:center; gap:12px }
button,input,textarea,select { box-sizing:border-box; border:1px solid #8885; border-radius:12px; padding:10px 14px; font:inherit }
input,textarea,select { width:100% }
button { background:#505be0; color:white; margin:6px 6px 6px 0 }
button.alt { color:inherit; background:transparent }
button:disabled { opacity:.6 }
pre { font:inherit; white-space:pre-wrap; border-radius:15px; padding:14px; background:#8881 }
.user { background:#505be022; margin-left:12% }
small { opacity:.75 }
details { margin:10px 0; border:1px solid #8884; border-radius:12px; padding:10px 14px }
summary { cursor:pointer; font-weight:550 }
details textarea { margin-top:8px }
output { display:block; font-size:.9rem }
#phase { padding:4px 12px; background:#505be022; border-radius:18px }
#patch { max-height:45vh; overflow:auto; font:13px/1.5 ui-monospace,monospace }
[role=alert] { color:light-dark(#a73034,#ffb2b3) }
#question form { margin:14px 0; border:1px solid #8884; border-radius:16px; padding:14px; background:#8881 }
#question fieldset { min-width:0; margin:16px 0; border:0; padding:0 }
#question legend { padding:0; font-weight:550; margin-bottom:6px; max-width:100% }
#question legend small { font-weight:400 }
#question label { display:flex; align-items:center; gap:10px; min-height:44px }
#question input[type=checkbox] { width:20px; height:20px; flex:none; accent-color:#505be0 }
#question small:not(legend small) { display:block; white-space:pre-wrap }
#question p:empty { margin:0 }
</style>
<header><strong>abf</strong><span id="phase" aria-live="polite" hidden></span></header>
<form id="login"><label>临时密钥<input id="key" type="password" autocomplete="off" required></label><button>连接</button></form>
<p id="error" role="alert"></p>
<main hidden>
<h3 id="title"></h3>
<small id="expires"></small>
<p><button class="alt" id="notify" hidden>开启状态提醒</button><button class="alt" id="diff" hidden>查看代码差异</button></p>
<pre hidden id="patch"></pre>
<details id="reviews" hidden><summary>PR 与审查摘要</summary><div id="report"></div></details>
<details id="request" hidden><summary>提交新任务</summary>
<form id="proposal">
<small>发送到同一项目。在 Mac 上核对并确认后才会启动。</small>
<textarea id="brief" aria-label="新任务说明" maxlength="4000" rows="3" required placeholder="描述希望完成的工作…"></textarea>
<button id="propose">提交到 Mac</button><small id="remaining"></small>
</form>
<output id="receipt" aria-live="polite"></output>
</details>
<section id="question"></section>
<section id="approvals"></section>
<form id="reply" hidden>
<textarea id="draft" placeholder="发送后续指令…" maxlength="4000" rows="3" required></textarea>
<button>发送</button><button class="alt" type="button" id="voice" hidden>语音输入</button>
<small id="voiceHint">也可使用手机键盘听写。</small>
</form>
<p><small>最近 12 条消息，最新在前。每条保留末尾 4000 字。</small></p>
<section id="messages"></section>
<button class="alt" id="exit">断开连接</button>
</main>
<script src="/mobile.js"></script></html>`

export const mobileScript = String.raw`
const el = id => document.getElementById(id)
let key = '', busy = false, notify = false, expiry, speech, registration
const node = (tag, text) => {
  const n = document.createElement(tag)
  n.textContent = text
  return n
}
function request(path, method = 'GET', body, token = key) {
  return fetch(path, {
    method, body, redirect: 'error', credentials: 'omit', referrerPolicy: 'same-origin',
    signal: AbortSignal.timeout(15000),
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  })
}
function reset() {
  clearTimeout(expiry)
  key = ''
  notify = false
  el('notify').textContent = '开启状态提醒'
  el('diff').textContent = '查看代码差异'
  if (speech) speech.abort()
  document.querySelector('main').hidden = true
  el('login').hidden = false
  el('patch').hidden = el('phase').hidden = true
  el('draft').value = ''
  el('brief').value = ''
  el('reviews').open = el('request').open = false
  for (const id of ['title','phase','messages','question','approvals','patch','report','remaining','receipt']) el(id).replaceChildren()
}
${mobileQuestion}
function renderReport(summary) {
  el('reviews').hidden = !summary
  const report = el('report')
  report.replaceChildren()
  if (!summary) return
  const p = summary.pull
  const ci = { passed:'通过', pending:'等待中', failed:'失败', none:'无检查' }
  const review = { APPROVED:'已批准', CHANGES_REQUESTED:'要求修改', REVIEW_REQUIRED:'等待审查' }
  if (p) report.append(node('p', ['PR #' + p.number, p.state, 'CI ' + (ci[p.ci] || '未知'),
    review[p.review] || p.review, p.at && new Date(p.at).toLocaleString()].filter(Boolean).join(' · ')))
  for (const item of summary.reviews) {
    report.append(node('small', (item.auto ? '自动' : '手动') + '审查 · ' + new Date(item.at).toLocaleString()),
      node('pre', item.text + (item.truncated ? '\n… 已截断' : '')))
  }
  if (!p && !summary.reviews.length) report.append(node('p', '暂无关联 PR 或已完成的审查。'))
}
function render(data) {
  el('login').hidden = true
  document.querySelector('main').hidden = false
  el('title').textContent = data.title
  const prev = el('phase').textContent
  el('phase').hidden = false
  el('phase').textContent = data.phase
  if (prev && prev !== data.phase && notify) showStatus(data.phase)
  el('expires').textContent = new Date(data.expires).toLocaleTimeString() + ' 到期 · 页面打开时更新'
  clearTimeout(expiry)
  expiry = setTimeout(() => { reset(); el('error').textContent = '共享已到期。' }, Math.max(0, data.expires - Date.now()))
  el('reply').hidden = !data.reply
  renderQuestion(data.question)
  renderReport(data.summary)
  el('request').hidden = data.remaining == null
  el('proposal').hidden = !data.remaining
  el('remaining').textContent = data.remaining ? '剩余 ' + data.remaining + ' 个' : ''
  if (data.remaining === 0 && !el('receipt').textContent) el('receipt').textContent = '已达到本次共享的任务上限。'
  if (!data.reply && speech) speech.abort()
  el('diff').hidden = !data.diff
  if (!data.diff) {
    el('patch').hidden = true
    el('patch').textContent = ''
  }
  el('messages').replaceChildren(...data.messages.reverse().map(m => {
    const item = node('pre', (m.role === 'user' ? '我' : 'Agent') + '\n' + m.text)
    item.className = m.role
    return item
  }))
  el('approvals').replaceChildren(...data.approvals.map(q => {
    const box = node('article', q.title)
    box.append(node('pre', q.detail))
    for (const c of q.choices) {
      const button = node('button', c.name)
      button.onclick = () => {
        if (confirm('确认选择「' + c.name + '」？')) refresh({ action:'approve', key:q.id, choice:c.id })
      }
      box.append(button)
    }
    return box
  }))
}
async function refresh(action) {
  if (!key) return
  if (busy) {
    if (action) el('error').textContent = '正在刷新，请稍后重试。'
    return
  }
  busy = true
  const current = key
  const buttons = document.querySelectorAll('button:not(#exit)')
  buttons.forEach(button => button.disabled = true)
  try {
    if (action) {
      const response = await request('/action', 'POST', JSON.stringify(action))
      if (current !== key) return
      if (response.status === 422 && action.action === 'answer') {
        const { error } = await response.json()
        const form = el('question').firstElementChild
        if (current === key && form?.dataset.request === action.key)
          form.querySelector('[role=alert]').textContent = error
        return
      }
      if (response.status === 401 || response.status === 410) reset()
      if (!response.ok) throw Error()
      if (action.action === 'answer') renderQuestion()
      if (action.action === 'request') {
        const { seq } = await response.json()
        if (current !== key) return
        if (el('brief').value === action.text) el('brief').value = ''
        el('receipt').textContent = 'AG-' + seq + ' 已提交，请在 Mac 上确认。'
      }
      if (action.action === 'reply' && el('draft').value === action.text) el('draft').value = ''
    }
    const response = await request('/task')
    if (current !== key) return
    if (response.status === 401 || response.status === 410) reset()
    if (!response.ok) throw Error()
    const data = await response.json()
    if (current !== key) return
    render(data)
    el('error').textContent = ''
  } catch {
    el('error').textContent = action ? '操作未确认，请核对任务状态后再试。' : '连接失败，请检查临时密钥和共享状态。'
  } finally {
    buttons.forEach(button => button.disabled = false)
    busy = false
  }
}
el('login').onsubmit = event => {
  event.preventDefault()
  if (busy) return
  key = el('key').value.trim()
  el('key').value = ''
  refresh()
}
el('reply').onsubmit = event => {
  event.preventDefault()
  refresh({ action:'reply', text:el('draft').value })
}
el('proposal').onsubmit = event => {
  event.preventDefault()
  const text = el('brief').value
  if (text.trim()) refresh({ action:'request', text })
}
el('brief').oninput = () => { el('receipt').textContent = '' }
el('exit').onclick = () => {
  void request('/disconnect', 'POST').catch(() => {})
  reset()
}
el('diff').onclick = async () => {
  const patch = el('patch')
  patch.hidden = !patch.hidden
  el('diff').textContent = patch.hidden ? '查看代码差异' : '收起差异'
  patch.textContent = ''
  if (patch.hidden) return
  const current = key
  patch.textContent = '读取中…'
  try {
    const response = await request('/diff')
    if (!response.ok) throw Error()
    const data = await response.json()
    if (current !== key || patch.hidden) return
    patch.textContent = (data.patch || '没有文件改动') + (data.truncated ? '\n… 仅显示前 4 万字。' : '')
  } catch {
    if (current === key && !patch.hidden) patch.textContent = '读取失败，请收起后重新打开。'
  }
}
async function showStatus(phase) {
  const title = 'abf · ' + phase
  try {
    if (registration?.active) await registration.showNotification(title, { tag: 'abf' })
    else new Notification(title, { tag: 'abf' })
  } catch { notify = false; el('notify').textContent = '仅支持页面内提醒' }
}
if ('Notification' in window && window.isSecureContext) {
  el('notify').hidden = false
  el('notify').onclick = async () => {
    try {
      notify = !notify && await Notification.requestPermission() === 'granted'
      if (notify && 'serviceWorker' in navigator)
        registration = await navigator.serviceWorker.register('/abf-status/worker.js').catch(() => null)
      el('notify').textContent = notify ? '关闭状态提醒' : Notification.permission === 'denied' ? '提醒权限已关闭' : '开启状态提醒'
    } catch { el('notify').textContent = '仅支持页面内提醒' }
  }
}
const Dictation = window.SpeechRecognition || window.webkitSpeechRecognition
if (Dictation && window.isSecureContext) {
  el('voice').hidden = false
  el('voice').onclick = () => {
    if (speech) return speech.stop()
    if (!confirm('浏览器可能将语音发送给语音识别服务。识别结果只加入草稿，继续？')) return
    try {
      const mic = speech = new Dictation()
      mic.lang = 'zh-CN'
      mic.onresult = event => {
        if (speech !== mic || !key || el('reply').hidden) return
        el('draft').value = (el('draft').value + event.results[0][0].transcript).slice(0, 4000)
      }
      mic.onerror = () => { el('voiceHint').textContent = '听写不可用，可改用手机键盘。' }
      mic.onend = () => { speech = null; el('voice').textContent = '语音输入' }
      mic.start()
      el('voice').textContent = '停止听写'
    } catch { speech = null; el('voiceHint').textContent = '请使用手机键盘听写。' }
  }
}
async function pair() {
  const code = new URLSearchParams(location.hash.slice(1)).get('pair')
  if (!code) return
  history.replaceState(null, '', '/')
  el('login').hidden = true
  try {
    if (location.protocol !== 'https:') throw Error()
    const response = await request('/pair', 'POST', undefined, code)
    if (!response.ok) throw Error()
    key = (await response.json()).key
    await refresh()
  } catch {
    reset()
    el('error').textContent = '配对失败，请在 Mac 上重新生成配对码。'
  }
}
void pair()
setInterval(() => { if (!document.hidden && el('login').hidden) refresh() }, 5000)
document.addEventListener('visibilitychange', () => { if (!document.hidden && key) refresh() })
`
