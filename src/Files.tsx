import { useEffect, useState } from 'react'
import { ArrowLeft, ExternalLink, File, Folder, FolderOpen, Play, RefreshCw, Save, Search } from 'lucide-react'
import { replyFileAction } from '../desktop/replyLinks'
import type { Task } from '../desktop/shared'
import { GitHubArtifact } from './GitHubArtifact'
import { pathMention, quotedText, type TextSelection } from './References'
import './files.css'
import { composing, fileManager, isMac, isWindows } from './platform'

type Listing = { rows: { path: string; folder: boolean }[]; truncated: boolean; skipped: number }
type Content =
  | { type: 'text'; text: string; version: string }
  | { type: 'image'; src: string; version: string }
  | { type: 'external' }
type Draft = { original: string; text: string; version: string }
const drafts = new Map<string, Draft>()

export function Files({ t, action, artifacts, quote, initialPath }: {
  initialPath?: string
  t: Task
  action: (op: string, extra?: any) => Promise<any>
  artifacts: boolean
  quote: (value: string) => void
}) {
  const [folder, setFolder] = useState(() => initialPath?.split('/').slice(0, -1).join('/') ?? '')
  const [listing, setListing] = useState<Listing | null>(null)
  const [search, setSearch] = useState('')
  const [file, setFile] = useState('')
  const [content, setContent] = useState<Content | null>(null)
  const [loading, setLoading] = useState(false)
  const [opening, openInitial] = useState(initialPath)
  const [reload, setReload] = useState(0)
  const key = t.id + '/' + file
  const [draft, setDraft] = useState('')
  const [selection, select] = useState<TextSelection>()
  const visible = draft.replace(/\r\n?/g, '\n')
  const excerpt = selection ? visible.slice(selection.start, selection.end) : visible
  const tooLong = excerpt.length > 16000
  function quoteText() {
    const value = quotedText(file, visible, selection, dirty)
    if (value) quote(value)
  }
  const dirty = content?.type === 'text' && draft !== content.text
  useEffect(() => {
    let cancelled = false
    setListing(null)
    setLoading(true)
    action(artifacts ? 'fileArtifacts' : 'fileList', { path: folder }).then((data) => {
      if (cancelled) return
      setListing(data)
      if (opening) {
        openInitial(undefined)
        void view(opening)
      } else setLoading(false)
    })
    return () => { cancelled = true }
  }, [folder, artifacts, t.cwd, reload])

  function navigate(path: string) {
    setSearch('')
    setFolder(path)
  }
  async function view(path: string) {
    const unsaved = drafts.get(t.id + '/' + path)
    setLoading(true)
    const next: Content | null = unsaved
      ? { type: 'text', text: unsaved.original, version: unsaved.version }
      : await action('fileRead', { path })
    setLoading(false)
    if (!next) return
    select(undefined)
    setContent(next)
    setFile(path)
    if (next.type === 'text') setDraft(unsaved?.text ?? next.text)
  }
  async function save() {
    if (!dirty || loading || content?.type !== 'text') return
    setLoading(true)
    const result = await action('fileSave', { path: file, text: draft, version: content.version })
    if (result) {
      drafts.delete(key)
      setContent({ type: 'text', text: draft, version: result.version })
    }
    setLoading(false)
  }
  const rows = listing?.rows.filter(({ path }) => path.toLowerCase().includes(search.toLowerCase()))
  const title = file || folder || (artifacts ? '工作区产物' : '工作目录')
  const runnable = replyFileAction(file) === 'run'
  const openLabel = runnable ? '运行 ' + file.split('/').at(-1) : '用默认应用打开'
  const openDefault = () => action('openFile', { path: file })
  const reveal = () => action('revealFile', { path: file })
  return (
    <div className="workspaceFiles">
      <div className="row fileBar">
        {(folder || file) && (
          <button title="返回列表" disabled={loading} onClick={() => {
            if (file) {
              setFile('')
              setContent(null)
            } else navigate(folder.split('/').slice(0, -1).join('/'))
          }}><ArrowLeft size={16} /></button>
        )}
        <strong title={title}>{title}</strong>
        <span className="spacer" />
        {file ? <>
          <button title={dirty ? '请先保存修改' : openLabel} aria-label={openLabel} disabled={loading || dirty} onClick={openDefault}>
            {runnable ? <Play size={16} /> : <ExternalLink size={16} />}
          </button>
          <button title={'在' + fileManager + '中显示'} onClick={reveal}>
            <FolderOpen size={16} />
          </button>
          {artifacts && t.cwd && t.branch && t.project !== 'chat' && !t.archived &&
            content?.type === 'text' && (
              <GitHubArtifact key={key} project={t.project} file={file} text={draft}
                dirty={dirty} disabled={loading} />
            )}
          {dirty && <button disabled={loading} onClick={() => {
            drafts.delete(key)
            if (content?.type === 'text') setDraft(content.text)
            void view(file)
          }}>放弃修改并重新加载</button>}
          {content?.type === 'text' && (
            <button className="primary" disabled={!dirty || loading} onClick={save}>
              <Save size={14} />保存
            </button>
          )}
        </> : <>
          <label className="row"><Search size={14} />
            <input placeholder="筛选文件" value={search} onChange={(e) => setSearch(e.target.value)} />
          </label>
          <button title="刷新列表" disabled={loading} onClick={() => setReload(reload + 1)}>
            <RefreshCw size={15} />
          </button>
        </>}
      </div>
      {content?.type === 'text' ? <>
        <textarea spellCheck={false} readOnly={loading} aria-label={file}
          onSelect={e => {
            const { selectionStart: start, selectionEnd: end } = e.currentTarget
            select(start === end ? undefined : { start, end })
          }}
          value={draft} onChange={(e) => {
            select(undefined)
            const text = content.text.includes('\r\n')
              ? e.target.value.replace(/\n/g, '\r\n') : e.target.value
            setDraft(text)
            if (text === content.text) drafts.delete(key)
            else drafts.set(key, { original: content.text, text, version: content.version })
          }}
          onKeyDown={(e) => {
            if ((isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) &&
                !e.shiftKey && !e.altKey && !composing(e.nativeEvent) && e.key.toLowerCase() === 's') {
              e.preventDefault()
              void save()
            }
          }} />
        <div className="row quoteFile">
          <span className="hint">{isWindows ? <>{dirty ? '未保存，退出会丢失草稿' : 'UTF-8'}　Ctrl+S 保存</>
            : <>{dirty ? '未保存 · 退出应用后草稿会丢失' : 'UTF-8'} · {isMac ? '⌘S' : 'Ctrl+S'} 保存</>}</span>
          <button className="secondary" disabled={loading} title="将相对路径加入对话草稿"
            onClick={() => quote(pathMention(file))}>引用路径</button>
          <button className="secondary" disabled={loading || tooLong || !excerpt}
            title={tooLong ? '请选中最多 16000 字符' : '将当前' + (selection ? '选中内容' : '文件全文') + '加入对话草稿'}
            onMouseDown={e => e.preventDefault()} onClick={quoteText}>
            {tooLong ? '请选择较短片段' : selection ? '引用选区' : '引用全文'}</button>
        </div>
      </> : content?.type === 'image' ? (
        <img src={content.src} alt={file} />
      ) : content?.type === 'external' ? (
        <div className="blank">
          文件大于 1 MB 或不支持预览。
          <div className="row">
            <button className="secondary" onClick={openDefault}>{runnable ? '运行' : openLabel}</button>
            <button className="secondary" onClick={reveal}>在{fileManager}中显示</button>
          </div>
        </div>
      ) : (
        <div className="scroll">
          {artifacts && <div className="hint">汇总此工作区的文档、图片、音视频和压缩包，包含已有文件。</div>}
          {rows?.map(({ path, folder: isDir }) => (
            <button className="fileRow" key={path} disabled={loading} title={path}
              onClick={() => isDir ? navigate(path) : view(path)}>
              {isDir ? <Folder size={16} /> : <File size={16} />}
              <span>{artifacts ? path : path.split('/').at(-1)}</span>
              {drafts.has(t.id + '/' + path) && <small>未保存</small>}
            </button>
          ))}
          {!rows?.length && (
            <div className="blank">{loading ? '读取中…' : !listing ? '读取失败，请刷新' : '暂无匹配文件'}</div>
          )}
          {(listing?.truncated || !!listing?.skipped) && <div className="hint">仅显示部分结果，已跳过超出上限或无法读取的目录和文件。</div>}
        </div>
      )}
    </div>
  )
}
