import { metaGap, isWindows } from '../platform'
import { useEffect, useState } from 'react'
import type { SpeechProvider, SpeechStatus } from '../../desktop/speechTypes'

const names = { deepseek: 'DeepSeek', compatible: 'OpenAI 兼容服务' }

export function SpeechPreferences({ call }: { call: (op: string, data?: any) => Promise<any> }) {
  const [saved, setSaved] = useState<SpeechStatus>()
  const [draft, setDraft] = useState<SpeechStatus>()
  const [keys, setKeys] = useState<Partial<Record<SpeechProvider, string>>>({})
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  useEffect(() => {
    void call('speech', { action: 'status' }).then(value => { setSaved(value); setDraft(value) })
  }, [call])
  if (!draft || !saved) return null
  const compatible = draft.input === 'compatible' || draft.output === 'compatible'
  const changedUrl = draft.baseUrl.trim().replace(/\/+$/, '') !== saved.baseUrl
  const provider = (label: string, side: 'input' | 'output') => {
    return <label>{label}
      <select aria-label={label} value={draft[side]} onChange={e => setDraft({ ...draft, [side]: e.target.value })}>
        <option value="deepseek">DeepSeek</option>
        <option value="compatible">OpenAI 兼容服务</option>
      </select>
    </label>
  }
  const credential = (id: SpeechProvider) => {
    const configured = saved.configured[id]
    if (!configured && draft.input !== id && draft.output !== id) return null
    const changed = id === 'compatible' && changedUrl
    const remove = keys[id] === ''
    const hasKey = configured && !changed && !remove
    return <div className="speechKey">
      <label htmlFor={'speech-' + id}>{names[id]} API Key</label>
      <div className="row">
        <input id={'speech-' + id} type="password" autoComplete="off" spellCheck={false}
          placeholder={hasKey ? isWindows ? '输入新密钥可替换' : '已设置 · 输入新密钥可替换' : remove ? '保存后删除密钥' : '粘贴 API Key'}
          value={keys[id] ?? ''} onChange={e => setKeys({ ...keys, [id]: e.target.value.trim() || undefined })} />
        {configured && !changed && <button type="button" className="secondary"
          onClick={() => { setDone(false); setKeys({ ...keys, [id]: remove ? undefined : '' }) }}>
          {remove ? '撤销删除' : '删除密钥'}
        </button>}
      </div>
    </div>
  }
  async function save() {
    setBusy(true)
    const value = await call('speech', { action: 'save', settings: draft, ...keys })
    setBusy(false)
    if (value) {
      setKeys({})
      setSaved(value)
      setDraft(value)
      setDone(true)
    }
  }
  return <fieldset className="form speechSettings" disabled={busy} onChange={() => setDone(false)}>
    <p>听写录音（最长 2 分钟）和朗读正文会发送至所选服务，可能收费。听写结果仅插入草稿。</p>
    <div className="speechFields">
      {provider('语音转文字', 'input')}
      {provider('文字转语音', 'output')}
    </div>
    {draft.output === 'deepseek' && <label>DeepSeek 音色
      <select aria-label="DeepSeek 音色" value={draft.voice} onChange={e => setDraft({ ...draft, voice: e.target.value as SpeechStatus['voice'] })}>
        <option value="stella">Stella{metaGap}女声</option><option value="tide">Tide{metaGap}男声</option>
      </select>
    </label>}
    {credential('deepseek')}
    {compatible && <>
      <label>兼容服务地址（包含版本路径）
        <input value={draft.baseUrl} placeholder="https://api.example.com/v1" onChange={e => {
          setDraft({ ...draft, baseUrl: e.target.value })
          setKeys({ ...keys, compatible: undefined })
        }} />
      </label>
      {changedUrl && saved.configured.compatible && <p>保存新地址会删除旧地址的密钥。请为新地址填写密钥。</p>}
      {draft.input === 'compatible' && <label>识别模型
        <input value={draft.inputModel} onChange={e => setDraft({ ...draft, inputModel: e.target.value })} />
      </label>}
      {draft.output === 'compatible' && <>
        <div className="speechFields">
          <label>合成模型<input value={draft.outputModel} placeholder="服务商提供的模型 ID"
            onChange={e => setDraft({ ...draft, outputModel: e.target.value })} /></label>
          <label>音色<input value={draft.outputVoice} onChange={e => setDraft({ ...draft, outputVoice: e.target.value })} /></label>
        </div>
        <p>需要支持 /audio/speech 接口并返回 24 kHz 单声道 PCM 音频。</p>
      </>}
    </>}
    {credential('compatible')}
    <p>密钥以明文保存在本机应用数据目录，保存后不再显示。</p>
    <div className="row">
      <button className="primary" onClick={save}>保存语音设置</button>
      {done && <span role="status">已保存</span>}
    </div>
  </fieldset>
}
