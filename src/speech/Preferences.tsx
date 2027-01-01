import { useEffect, useState } from 'react'
import type { MagpieSpeechModels, SpeechStatus } from '../../desktop/speechTypes'

const names = { deepseek: 'DeepSeek', compatible: 'OpenAI 兼容服务' }
type Call = (op: string, data?: any) => Promise<any>

function MagpieFields({ call, draft, setDraft }: {
  call: Call; draft: SpeechStatus; setDraft: (value: SpeechStatus) => void
}) {
  const [models, setModels] = useState<MagpieSpeechModels | null>()
  const [refresh, setRefresh] = useState(0)
  useEffect(() => {
    let active = true
    setModels(undefined)
    void call('speech', { action: 'magpieModels' }).then(result => { if (active) setModels(result) })
    return () => { active = false }
  }, [call, refresh])

  function model(label: string, kind: keyof MagpieSpeechModels, field: 'magpieInputModel' | 'magpieOutputModel') {
    const value = draft[field], ids = models?.[kind] ?? []
    return <label>{label}
      <select aria-label={label} value={value} disabled={!ids.length} onChange={e => setDraft({ ...draft, [field]: e.target.value })}>
        <option value="" disabled>{models === undefined ? '正在读取…' : ids.length ? '请选择模型' : '暂无可用模型'}</option>
        {value && !ids.includes(value) && <option value={value}>{value}{models ? '（目录中未列出）' : ''}</option>}
        {ids.map(id => <option key={id} value={id}>{id}</option>)}
      </select>
    </label>
  }
  return <>
    <div className="row">
      <p>使用「设置 → Magpie」中的本机网关。断开时不会切换到其他语音服务。</p>
      <button type="button" className="secondary" disabled={models === undefined} onClick={() => setRefresh(n => n + 1)}>刷新模型</button>
    </div>
    {models === null && <p role="alert">无法读取语音模型，请检查 Magpie 连接后刷新。</p>}
    {models && ((draft.input === 'magpie' && !models.transcription.length) || (draft.output === 'magpie' && !models.speech.length)) &&
      <p>请在 Magpie 中启用相应的语音模型，再刷新列表。</p>}
    {draft.input === 'magpie' && model('Magpie 识别模型', 'transcription', 'magpieInputModel')}
    {draft.output === 'magpie' && <>
      <div className="speechFields">
        {model('Magpie 合成模型', 'speech', 'magpieOutputModel')}
        <label>Magpie 音色<input value={draft.magpieOutputVoice}
          onChange={e => setDraft({ ...draft, magpieOutputVoice: e.target.value })} /></label>
      </div>
      <p>音色由合成模型决定，模型需支持 24 kHz 单声道 PCM 音频。</p>
    </>}
  </>
}

export function SpeechPreferences({ call }: { call: Call }) {
  const [saved, setSaved] = useState<SpeechStatus>()
  const [draft, setDraft] = useState<SpeechStatus>()
  const [keys, setKeys] = useState<Partial<Record<keyof typeof names, string>>>({})
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState(false)
  useEffect(() => {
    void call('speech', { action: 'status' }).then(value => { setSaved(value); setDraft(value) })
  }, [call])
  if (!draft || !saved) return null
  const compatible = draft.input === 'compatible' || draft.output === 'compatible'
  const magpie = draft.input === 'magpie' || draft.output === 'magpie'
  const changedUrl = draft.baseUrl.trim().replace(/\/+$/, '') !== saved.baseUrl
  const provider = (label: string, side: 'input' | 'output') => {
    return <label>{label}
      <select aria-label={label} value={draft[side]} onChange={e => setDraft({ ...draft, [side]: e.target.value })}>
        <option value="deepseek">DeepSeek</option>
        <option value="compatible">OpenAI 兼容服务</option>
        <option value="magpie">Magpie</option>
      </select>
    </label>
  }
  const credential = (id: keyof typeof names) => {
    const configured = saved.configured[id]
    if (!configured && draft.input !== id && draft.output !== id) return null
    const changed = id === 'compatible' && changedUrl
    const remove = keys[id] === ''
    const hasKey = configured && !changed && !remove
    return <div className="speechKey">
      <label htmlFor={'speech-' + id}>{names[id]} API Key</label>
      <div className="row">
        <input id={'speech-' + id} type="password" autoComplete="off" spellCheck={false}
          placeholder={hasKey ? '已设置 · 输入新密钥可替换' : remove ? '保存后删除密钥' : '粘贴 API Key'}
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
    <p>听写结束或录满 2 分钟后，录音会发给所选服务，转写结果只插入草稿。朗读时会分段发送回复正文，由 AI 合成声音。服务商可能收费。</p>
    <div className="speechFields">
      {provider('语音转文字', 'input')}
      {provider('文字转语音', 'output')}
    </div>
    {magpie && <MagpieFields call={call} draft={draft} setDraft={setDraft} />}
    {draft.output === 'deepseek' && <label>DeepSeek 音色
      <select aria-label="DeepSeek 音色" value={draft.voice} onChange={e => setDraft({ ...draft, voice: e.target.value as SpeechStatus['voice'] })}>
        <option value="stella">Stella · 女声</option><option value="tide">Tide · 男声</option>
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
    <p>手动填写的密钥以明文保存在当前用户的应用数据目录中，保存后不会在界面显示。{magpie && '语音设置不会保存 Magpie 密钥。'}</p>
    <div className="row">
      <button className="primary" onClick={save}>保存语音设置</button>
      {done && <span role="status">已保存</span>}
    </div>
  </fieldset>
}
