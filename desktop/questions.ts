// The form subset of ACP elicitation. Remote provider data is reduced to a
// display schema. Validate the submitted values again at the owning host.
export type Answer = string | number | boolean | string[]
export type AnswerResult = { action: 'accept'; content: Record<string, Answer> } | { action: 'decline' | 'cancel' }
export type QuestionField = {
  key: string; title: string; hint?: string; required: boolean
  kind: 'string' | 'integer' | 'number' | 'boolean' | 'array'
  choices?: { value: string; title: string; hint?: string }[]
  min?: number; max?: number; format?: 'email' | 'uri' | 'date' | 'date-time'
}
export type QuestionForm = { title: string; detail: string; fields: QuestionField[] }
const unsupported = () => Error('此问题包含不支持的字段，请改用普通文字沟通。')
function label(value: unknown, max: number, fallback = '') {
  if (value == null || value === '') return fallback
  if (typeof value !== 'string' || value.length > max) throw unsupported()
  return value
}
function choices(source: any, multiple: boolean) {
  const titled = multiple ? source?.anyOf : source?.oneOf
  const values = titled ?? source?.enum
  if (values == null && !multiple) return
  if (!Array.isArray(values) || !values.length || values.length > 60 || (titled && source?.enum)) throw unsupported()
  const seen = new Set<string>()
  return values.map(item => {
    const value = label(titled ? item?.const : item, 512)
    if (!value.trim() || seen.has(value)) throw unsupported()
    seen.add(value)
    return { value, title: titled ? label(item.title, 512, value) : value,
      hint: titled ? label(item.description, 1600) : '' }
  })
}
export function questionForm(request: { mode: string; message: string; requestedSchema?: unknown }): QuestionForm {
  const schema = request.requestedSchema as any
  if (request.mode !== 'form' || (schema?.type ?? 'object') !== 'object' || !schema?.properties ||
      typeof schema.properties !== 'object' || Array.isArray(schema.properties) || JSON.stringify(schema).length > 48000)
    throw unsupported()
  const entries = Object.entries<any>(schema.properties)
  const required = schema.required ?? []
  if (entries.length > 20 || !Array.isArray(required) || required.some(key =>
      typeof key !== 'string' || !Object.hasOwn(schema.properties, key))) throw unsupported()
  const fields = entries.map(([key, field]): QuestionField => {
    if (!key.trim() || key.length > 256 || /[\p{Cc}\p{Cf}]/u.test(key) || ['__proto__', 'constructor', 'prototype'].includes(key) ||
        !['string', 'array', 'integer', 'number', 'boolean'].includes(field?.type) || field.pattern != null ||
        (field.format != null && !['email', 'uri', 'date', 'date-time'].includes(field.format))) throw unsupported()
    if (field._meta?.codex?.isSecret || field._meta?.isSecret || field.writeOnly ||
        /password|passphrase|api[_ -]?key|access[_ -]?token|private[_ -]?key|secret[_ -]?key|密码|密钥/i.test(key))
      throw Error('已拒绝敏感字段请求，请通过对应服务的登录流程操作。')
    const kind = field.type
    const options = kind === 'array' ? choices(field.items, true) : kind === 'string' ? choices(field, false) : undefined
    const lengths = kind === 'array' || kind === 'string'
    const lo = kind === 'array' ? field.minItems : kind === 'string' ? field.minLength : field.minimum
    const hi = kind === 'array' ? field.maxItems : kind === 'string' ? field.maxLength : field.maximum
    if ([lo, hi].some(n => n != null && (!Number.isFinite(n) || (lengths && (n < 0 || !Number.isSafeInteger(n))))))
      throw unsupported()
    const max = lengths ? Math.min(hi ?? 12000, options && kind === 'array' ? options.length : 12000) : hi ?? undefined
    if (lo != null && max != null && lo > max) throw unsupported()
    return { key, kind, required: required.includes(key), title: label(field.title, 2400, key),
      hint: label(field.description, 4000), choices: options, min: lo ?? undefined, max, format: field.format ?? undefined }
  })
  const title = label(request.message, 4000, 'Agent 需要你的回答')
  const detail = [label(schema.title, 1200), label(schema.description, 4000)].filter(s => s && s !== title).join('\n')
  return { title, detail, fields }
}
function validFormat(field: QuestionField, value: string) {
  if (field.format === 'email') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)
  if (field.format === 'uri') return URL.canParse(value)
  if (field.format === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  if (field.format === 'date-time') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value))
  return true
}
export function validateAnswer(fields: QuestionField[], action: unknown, content?: unknown): AnswerResult {
  if (action === 'decline' || action === 'cancel') return { action }
  if (action !== 'accept' || !content || typeof content !== 'object' || Array.isArray(content) ||
      Object.keys(content).some(key => !fields.some(f => f.key === key)) || JSON.stringify(content).length > 24000)
    throw Error('请检查回答内容和长度。')
  const answer: Record<string, Answer> = {}
  for (const f of fields) {
    const value = Object.hasOwn(content, f.key) ? (content as Record<string, Answer>)[f.key] : undefined
    if (value == null) {
      if (f.required || value === null) throw Error('请回答「' + f.title + '」。')
      continue
    }
    const option = (item: string) => !f.choices || f.choices.some(c => c.value === item)
    const range = (n: number) => (f.min == null || n >= f.min) && (f.max == null || n <= f.max)
    const ok = f.kind === 'array' ? Array.isArray(value) && range(value.length) &&
      new Set(value).size === value.length && value.every(option) :
      f.kind === 'string' ? typeof value === 'string' && (!f.required || !!value.trim()) && range([...value].length) &&
        option(value) && validFormat(f, value) :
      f.kind === 'boolean' ? typeof value === 'boolean' :
        typeof value === 'number' && Number.isFinite(value) && (f.kind !== 'integer' || Number.isSafeInteger(value)) && range(value)
    if (!ok) throw Error('请检查「' + f.title + '」的格式、选项或取值范围。')
    answer[f.key] = value
  }
  return { action: 'accept', content: answer }
}
