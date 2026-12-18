import { ui } from './i18n'
import { useId, useState } from 'react'
import type { Approval } from '../desktop/shared'
import { validateAnswer, type Answer, type AnswerResult, type QuestionField } from '../desktop/questions'
import './question.css'

function Field({ field: f, value, edit }: { field: QuestionField; value?: Answer; edit: (v?: Answer) => void }) {
  const group = useId()
  const limits = [f.min != null && ui('至少 ') + f.min, f.max != null && f.max < 12000 && ui('最多 ') + f.max]
    .filter(Boolean).join('，')
  const unit = f.kind === 'array' ? ui(' 项') : f.kind === 'string' ? ui(' 个字符') : ''
  return <fieldset className="questionField">
    <legend>{f.title} <small>{f.required ? ui('必填') : ui('选填')}</small></legend>
    {f.hint && <p className="hint">{f.hint}</p>}
    {limits && <p className="hint">{limits}{unit}</p>}
    {f.choices ? <div className="questionChoices">
      {f.choices.map(option => {
        const multi = f.kind === 'array'
        const list = Array.isArray(value) ? value : []
        const checked = multi ? list.includes(option.value) : value === option.value
        return <label key={option.value}>
          <input name={group} type={multi ? 'checkbox' : 'radio'} checked={checked} aria-label={option.title}
            disabled={multi && !checked && list.length === f.max}
            onChange={() => edit(!multi ? option.value : checked ? list.filter(s => s !== option.value) : [...list, option.value])}/>
          <span>{option.title}{option.hint && <small>{option.hint}</small>}</span>
        </label>
      })}
      {value != null && !f.required && <button type="button" onClick={() => edit()}>{ui('清除选择')}</button>}
    </div> : f.kind === 'boolean' ?
      <select aria-label={f.title} value={value == null ? '' : String(value)} onChange={e => edit(e.target.value === '' ? undefined : e.target.value === 'true')}>
        <option value="">{ui('请选择')}</option><option value="true">{ui('是')}</option><option value="false">{ui('否')}</option>
      </select> : f.kind === 'string' ?
      <textarea rows={2} autoComplete="off" spellCheck={false} aria-label={f.title} value={String(value ?? '')}
        placeholder={{ email: ui('电子邮箱'), date: 'YYYY-MM-DD', 'date-time': '2026-12-18T09:00:00+08:00', uri: 'URI', '': ui('填写回答') }[f.format || '']}
        onChange={e => edit(e.target.value || undefined)}/> :
      <input type="number" aria-label={f.title} step={f.kind === 'integer' ? 1 : 'any'} min={f.min} max={f.max}
        defaultValue="" placeholder={f.kind === 'integer' ? ui('填写整数') : ui('填写数字')}
        onChange={e => edit(e.target.value === '' ? undefined : e.target.valueAsNumber)}/>}
  </fieldset>
}

export default function Question({ request, submit, busy }: {
  request: Approval; submit: (answer: AnswerResult) => Promise<unknown>; busy?: boolean
}) {
  const [values, set] = useState<Record<string, Answer>>({})
  const [pending, wait] = useState(false)
  const [error, fail] = useState('')
  async function reply(action: AnswerResult['action']) {
    if (pending || busy) return
    wait(true); fail('')
    try { await submit(validateAnswer(request.fields!, action, values)) }
    catch (e) { fail(e instanceof Error ? e.message : ui('提交未确认，请检查当前问题。')) }
    finally { wait(false) }
  }
  return <section className="setup question" aria-label={ui('Agent 提问')}>
    <strong>{request.title}</strong>
    {request.detail && <p>{request.detail}</p>}
    <fieldset disabled={busy || pending}>
      {request.fields?.map(f => <Field key={f.key} field={f} value={Object.hasOwn(values, f.key) ? values[f.key] : undefined}
        edit={value => {
          const next = { ...values }
          if (value === undefined) delete next[f.key]
          else next[f.key] = value
          set(next); fail('')
        }}/>) }
      <p className="hint">{ui('提交后回答会发给当前 Agent，可能交给发起请求的工具。请勿填写密码、密钥或验证码。')}</p>
      {error && <div role="alert">{error}</div>}
      <div className="row wrap">
        <button type="button" className="primary" onClick={() => reply('accept')}>{request.fields?.length ? ui('提交回答') : ui('确认请求')}</button>
        <button type="button" className="secondary" onClick={() => reply('decline')}>{ui('拒绝')}</button>
        <button type="button" onClick={() => reply('cancel')}>{ui('取消请求')}</button>
      </div>
    </fieldset>
  </section>
}
