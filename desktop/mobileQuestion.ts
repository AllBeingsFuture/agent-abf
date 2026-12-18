// Render only the current question. Polls for the same host-issued ID must
// leave the controls, selection, IME composition and unsent answers intact.
export const mobileQuestion = String.raw`
function renderQuestion(q) {
  const host = el('question')
  if (q && host.firstElementChild?.dataset.request === q.id) return
  host.replaceChildren()
  if (!q) return
  const form = node('form', '')
  form.dataset.request = q.id
  form.autocomplete = 'off'
  form.setAttribute('aria-label', 'Agent 提问')
  form.append(node('strong', q.title))
  if (q.detail) form.append(node('p', q.detail))
  const reads = q.fields.map(f => {
    const box = node('fieldset', '')
    const legend = node('legend', f.title)
    legend.append(node('small', f.required ? ' · 必填' : ' · 选填'))
    box.append(legend)
    if (f.hint) box.append(node('small', f.hint))
    const bounded = f.kind === 'array' || f.kind === 'string'
    const bounds = [f.min != null && (bounded ? '最少 ' : '最小值 ') + f.min,
      f.max != null && (f.kind !== 'string' || f.max < 12000) && (bounded ? '最多 ' : '最大值 ') + f.max].filter(Boolean)
    if (bounds.length) box.append(node('small', bounds.join('，') + (f.kind === 'array' ? ' 项' : f.kind === 'string' ? ' 个字符' : '')))
    form.append(box)
    if (f.kind === 'array') {
      const choices = f.choices.map(c => {
        const label = node('label', '')
        const input = node('input', '')
        input.type = 'checkbox'
        input.setAttribute('aria-label', c.title)
        const name = node('span', c.title)
        if (c.hint) name.append(node('small', c.hint))
        label.append(input, name)
        box.append(label)
        return input
      })
      const selected = () => f.choices.filter((_, i) => choices[i].checked).map(c => c.value)
      const limit = () => {
        const full = selected().length >= f.max
        choices.forEach(input => input.disabled = !input.checked && full)
      }
      box.onchange = limit
      limit()
      return () => {
        const list = selected()
        if (list.length || f.required) return list
      }
    }
    const menu = f.choices || f.kind === 'boolean'
    const input = node(menu ? 'select' : f.kind === 'string' ? 'textarea' : 'input', '')
    input.setAttribute('aria-label', f.title)
    input.required = f.required
    box.append(input)
    if (menu) {
      const options = f.choices || [{ title:'是', value:true }, { title:'否', value:false }]
      input.add(new Option('请选择', ''))
      options.forEach((c,i) => input.add(new Option(c.title, String(i))))
      const hint = node('small', '')
      box.append(hint)
      input.onchange = () => { hint.textContent = options[input.selectedIndex-1]?.hint || '' }
      return () => options[input.selectedIndex-1]?.value
    }
    if (f.kind === 'string') {
      input.rows = 2
      input.spellcheck = false
      input.placeholder = { email:'电子邮箱', date:'YYYY-MM-DD', 'date-time':'YYYY-MM-DDThh:mm:ss+08:00', uri:'URI' }[f.format] || '填写回答'
      return () => input.value || undefined
    }
    input.type = 'number'
    input.step = f.kind === 'integer' ? '1' : 'any'
    if (f.min != null) input.min = String(f.min)
    if (f.max != null) input.max = String(f.max)
    return () => input.value === '' ? undefined : input.valueAsNumber
  })
  const feedback = node('p', '')
  feedback.setAttribute('role', 'alert')
  form.oninput = () => { feedback.textContent = '' }
  form.append(node('small', '回答会交给 Agent 或发起提问的工具。请勿填写密码、密钥或验证码。'), feedback)
  const submit = node('button', q.fields.length ? '提交回答' : '确认请求')
  form.append(submit)
  form.onsubmit = event => {
    event.preventDefault()
    if (busy || !confirm('确认把回答发给当前 Agent 或提问的工具？')) return
    const content = Object.create(null)
    reads.forEach((read, i) => { content[q.fields[i].key] = read() })
    refresh({ action:'answer', key:q.id, answer:{ action:'accept', content } })
  }
  for (const [action, name] of [['decline','拒绝'], ['cancel','取消请求']]) {
    const button = node('button', name)
    button.className = 'alt'
    button.type = 'button'
    button.onclick = () => {
      if (!busy && confirm('确认' + name + '？未提交的回答将丢弃。'))
        refresh({ action:'answer', key:q.id, answer:{ action } })
    }
    form.append(button)
  }
  host.append(form)
}
`
