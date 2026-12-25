import { useEffect, useState } from 'react'
import { FolderOpen, MessagesSquare } from 'lucide-react'
import type { MineStatus } from '../desktop/memoryTypes'
import type { ModuleProps } from './MemoryGraph'

const phases = {
  scanning: '正在扫描',
  ready: '待确认',
  running: '正在挖掘',
  finished: '挖掘完成',
  cancelled: '已取消',
  failed: '挖掘失败',
}

export function MemoryMining({ call, wing, changed }: ModuleProps & { changed: () => void }) {
  const [job, update] = useState<MineStatus>()
  const [offset, skip] = useState(0)
  const [files, list] = useState<string[]>([])
  const [excluded, omit] = useState<number[]>([])
  const [room, category] = useState('')
  const [prune, setPrune] = useState(false)
  const [busy, wait] = useState(false)
  const running = job?.phase === 'running' || job?.phase === 'scanning'
  const action = (op: string, data = {}) => call('memPalace', { action: 'mine', wing, op, ...data })
  useEffect(() => {
    let live = true
    async function poll() {
      const state = await call('memPalace', { action: 'mine', wing, op: 'status' })
      if (live) update(state)
    }
    void poll()
    const timer = setInterval(poll, 600)
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [wing, call])

  useEffect(() => {
    let live = true
    if (job?.phase === 'ready' && job.wing === wing) {
      void call('memPalace', { wing, action: 'mine', op: 'files', id: job.id, offset }).then(result => {
        if (live && result) list(result)
      })
    } else list([])
    return () => {
      live = false
    }
  }, [call, wing, job?.id, job?.phase, offset])
  useEffect(() => {
    omit([])
    skip(0)
    setPrune(false)
  }, [job?.id])

  useEffect(() => {
    if (!job || job.phase !== 'ready' || job.wing !== wing) return
    // A preview belongs to this panel. Cancel it if the selection is left
    // behind; a running import can still be revisited.
    return () => {
      void call('memPalace', { action: 'mine', wing, op: 'discardPreview', id: job.id })
    }
  }, [call, wing, job?.id, job?.phase])
  async function start(op: string) {
    wait(true)
    try {
      const r = await action(op, { id: job?.id, room, prune, excluded })
      if (r) update(r)
      if (op === 'run') changed()
      setPrune(false)
    } finally {
      wait(false)
    }
  }

  return (
    <div className="memoryModule">
      <h3>批量挖掘</h3>
      <p>
        按段落拆分文本、代码、会话和文档，保留来源。支持 PDF 文本层、DOCX、PPTX、XLSX、EPUB 和 RTF。每个文件最多 32
        MiB。
      </p>
      <p>跳过隐藏目录、符号链接、常见敏感文件与所选目录内的 Git 忽略项。请确认所选内容可以提供给当前模型。</p>
      <div className="form mpFilter">
        <label>
          目标分类
          <input
            aria-label="目标分类"
            maxLength={100}
            placeholder="留空按一级子目录分类，会话归入 chat"
            disabled={running || busy}
            value={room}
            onChange={e => {
              category(e.target.value)
              if (job?.phase === 'ready') void action('cancel', { id: job.id })
            }}
          />
        </label>
        <div className="memoryBar">
          <button className="secondary" disabled={busy || running} onClick={() => start('directory')}>
            <FolderOpen />
            选择目录
          </button>
          <button className="secondary" disabled={busy || running || wing === 'global'} onClick={() => start('chats')}>
            <MessagesSquare />
            预览本范围会话
          </button>
        </div>
      </div>
      {job && (
        <article>
          <div className="memoryBar">
            <h3>{phases[job.phase]}</h3>
            <span>
              {job.source} · {job.files} 项 · 已跳过 {job.skipped} 项
            </span>
            {(running || job.phase === 'ready') && (
              <button
                onClick={async () => {
                  await action('cancel', { id: job.id })
                  update(undefined)
                }}
              >
                取消
              </button>
            )}
          </div>
          {job.phase === 'ready' && (
            <>
              <p>已选择 {job.files - excluded.length} 项。更新文件会使旧分块失效，手动编辑过的记忆会保留。</p>
              <div className="mpSamples">
                {files.map((s, i) => (
                  <label className="inline" key={i + offset}>
                    <input
                      type="checkbox"
                      checked={!excluded.includes(i + offset)}
                      onChange={e =>
                        omit(e.target.checked ? excluded.filter(n => n !== i + offset) : [...excluded, i + offset])
                      }
                    />
                    {s}
                  </label>
                ))}
              </div>
              {job.files > 50 && (
                <div className="memoryBar">
                  <button disabled={!offset} onClick={() => skip(offset - 50)}>
                    上一页
                  </button>
                  <span>
                    {offset / 50 + 1} / {Math.ceil(job.files / 50)}
                  </span>
                  <button disabled={offset + 50 >= job.files} onClick={() => skip(offset + 50)}>
                    下一页
                  </button>
                </div>
              )}
              {job.stale > 0 && (
                <label className="inline">
                  <input type="checkbox" checked={prune} onChange={e => setPrune(e.target.checked)} />将 {job.stale}{' '}
                  项已移除或被忽略的来源对应的记忆标为失效
                </label>
              )}
              {job.wing !== wing ? (
                <p>这是其他范围的预览，请重新选择来源。</p>
              ) : (
                <button
                  className="primary"
                  disabled={busy || (!files.length && !!job.files) || (job.files === excluded.length && !prune)}
                  onClick={() => start('run')}
                >
                  开始挖掘
                </button>
              )}
            </>
          )}
          {(job.phase === 'running' || job.phase === 'finished' || job.phase === 'failed') && (
            <>
              <progress max={job.files || 1} value={job.processed} />
              <p>
                已处理 {job.processed} / {job.files} · 未变 {job.unchanged} · 新增 {job.added} 条 · 失效 {job.retired}{' '}
                条 · 失败 {job.failed} 项
              </p>
              <p>{job.current}</p>
              {job.errors.map(error => (
                <p key={error}>{error}</p>
              ))}
            </>
          )}
        </article>
      )}
    </div>
  )
}
