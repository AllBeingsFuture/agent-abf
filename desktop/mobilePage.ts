export const mobilePage = `<!doctype html>
<html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>abf · 手机端</title>
<style>
:root { color-scheme:light dark; font:16px/1.55 -apple-system,system-ui,sans-serif; }
body { max-width:36rem; margin:auto; padding:1rem; overflow-wrap:anywhere; }
button,input,textarea { box-sizing:border-box; border:1px solid #8885; border-radius:12px; padding:12px; font:inherit }
input,textarea { width:100% }
button { background:#505be0; color:white; margin:6px 6px 6px 0 }
pre { font:inherit; white-space:pre-wrap; border-radius:15px; padding:14px; background:#8881 }
.user { background:#505be022; margin-left:12% }
small { opacity:.75 }
</style>
<h2>abf</h2>
<form id="login"><label>临时密钥<input id="key" type="password" autocomplete="off" required></label><button>连接</button></form>
<p id="error" role="alert"></p>
<main hidden>
<h3 id="title"></h3><small id="phase"></small>
<section id="approvals"></section>
<form id="reply" hidden><textarea id="draft" placeholder="发送后续指令…" maxlength="4000" required></textarea><button>发送</button></form>
<p><small>最近 12 条消息，最新在前。每条保留末尾 4000 字。</small></p>
<section id="messages"></section>
<button id="exit">断开连接</button>
</main>
<script src="/mobile.js"></script></html>`

export const mobileScript = String.raw`
const el = id => document.getElementById(id)
let key = '', busy = false
const node = (tag, text) => {
  const n = document.createElement(tag)
  n.textContent = text
  return n
}
function render(data) {
  el('login').hidden = true
  document.querySelector('main').hidden = false
  el('title').textContent = data.title
  el('phase').textContent = data.phase
  el('reply').hidden = !data.reply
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
  const buttons = document.querySelectorAll('button:not(#exit)')
  buttons.forEach(button => button.disabled = true)
  const headers = { Authorization:'Bearer ' + key, 'Content-Type':'application/json' }
  try {
    if (action) {
      const response = await fetch('/action', { method:'POST', headers, body:JSON.stringify(action), redirect:'error' })
      if (!response.ok) throw Error()
      if (action.action === 'reply' && el('draft').value === action.text) el('draft').value = ''
    }
    const response = await fetch('/task', { headers, redirect:'error' })
    if (response.status === 401 || response.status === 410) {
      key = ''
      el('login').hidden = false
      document.querySelector('main').hidden = true
      el('messages').replaceChildren()
      el('approvals').replaceChildren()
    }
    if (!response.ok) throw Error()
    render(await response.json())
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
el('exit').onclick = () => {
  key = ''
  el('draft').value = ''
  location.reload()
}
setInterval(() => { if (!document.hidden && el('login').hidden) refresh() }, 5000)
`
