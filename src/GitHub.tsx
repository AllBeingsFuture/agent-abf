import { useEffect, useState } from 'react'
import { Activity, ChevronLeft, ChevronRight, CircleDot, GitPullRequest, Github, LoaderCircle, RefreshCw, Search, X } from 'lucide-react'
import type { Project, Task } from '../desktop/shared'
import type { GitHubDraft, GitHubItem, GitHubList, GitHubPage, GitHubRun, GitHubSource } from '../desktop/githubTypes'
import { GitHubDetail } from './GitHubDetail'
import { GitHubRepos } from './GitHubRepos'
import { GitHubIntake } from './GitHubIntake'
import { TrackedPulls } from './TrackedPulls'
import './github.css'

type Kind = GitHubSource['kind']
type Row = GitHubItem | GitHubRun
const tabs = [['pull', 'Pull requests', GitPullRequest], ['run', 'CI / Actions', Activity], ['issue', 'Issues', CircleDot]] as const
const filters: Record<Kind, Record<string,string>> = {
  pull: { open: '开放中', draft: '草稿', merged: '已合并', closed: '已关闭', all: '全部状态' },
  issue: { open: '开放中', closed: '已关闭', all: '全部状态' },
  run: { all: '全部状态', failure: '失败', success: '通过', in_progress: '进行中', queued: '排队中', cancelled: '已取消' },
}
const outcome: Record<string,string> = { passed: 'CI 通过', pending: 'CI 等待中', failed: 'CI 失败', none: '暂无检查',
  ...filters.run, timed_out: '超时', skipped: '已跳过', action_required: '待处理' }
const err = (e: any) => String(e?.message || e).replace(/^.*Error: /, '')
const idOf = (row: Row) => 'id' in row ? row.id : row.number
const stamp = (value: string) => new Date(value).toLocaleString('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
})
type Props = {
  project?: Project; projects: Project[]; tasks: Task[]
  onOpen: (id: string) => void; open: (t: Task) => void; onDraft: (draft: GitHubDraft) => void
}

function useRepository(project?: Project) {
  const [repo, set] = useState('')
  const [error, fail] = useState('')
  const [retry, update] = useState(0)
  useEffect(() => {
    if (!project) return
    let live = true
    fail('')
    void window.relay.call<string>('github', { action: 'repo', project: project.id }).then(name => {
      if (live) { set(name); fail('') }
    }, e => { if (live) { fail(err(e)); set('') } })
    return () => { live = false }
  }, [project?.id, project?.base, retry])
  return { repo, error, retry: () => update(v => v + 1) }
}

export function GitHub(props: Props & { allTasks: Task[]; openHere: () => void }) {
  const { project, projects, onOpen } = props
  const { repo, error, retry } = useRepository(project)
  const [kind, select] = useState<Kind>('pull')
  const [tracked, setTracked] = useState(false)
  if (!project && !projects.length) return <div className="page projectStart">
    <Github aria-hidden="true" />
    <h1>GitHub</h1>
    <p>打开仓库，查看 PR、Issues 和构建结果。</p>
    <div className="row">
      <button className="primary" onClick={props.openHere}>打开本地仓库</button>
      <GitHubRepos onOpen={onOpen} />
    </div>
  </div>
  return <div className="ghHub">
    <div className="row ghTop">
      <Github size={21} />
      <h2>GitHub</h2>
      {!tracked && projects.length > 0 && <select aria-label="GitHub 项目" value={project?.id}
        onChange={e => onOpen(e.target.value)}>
        {projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
      </select>}
      {!tracked && <span className="ghRepoName" title={repo}>{repo}</span>}
      <span className="spacer" />
      <button className="secondary trackedButton" aria-pressed={tracked} onClick={() => setTracked(!tracked)}>
        <GitPullRequest />{tracked ? '返回仓库' : '跨项目 PR'}
      </button>
      <GitHubRepos onOpen={onOpen} />
    </div>
    {tracked ? <TrackedPulls projects={projects} tasks={props.allTasks} open={props.open} />
      : !project ? <div className="ghEmpty">请打开本地 Git 仓库，或从 GitHub 克隆项目。</div>
      : !repo ? <div className="ghEmpty">{error || '正在读取仓库…'}
        {error && <button className="secondary" onClick={retry}>重新检测</button>}</div>
      : <>
        <div className="tabs ghTabs">
          {tabs.map(([key, title, Icon]) => <button key={key} className={kind === key ? 'active' : ''}
            onClick={() => select(key)}><Icon/>{title}</button>)}
        </div>
        {kind === 'issue' && <GitHubIntake project={project} />}
        <Browser key={kind} {...props} project={project} repo={repo} kind={kind} />
      </>}
  </div>
}

function Browser({ project, repo, kind, onDraft, tasks, open }:
    Props & { project: Project; repo: string; kind: Kind }) {
  const [filter, setFilter] = useState(kind === 'run' ? 'all' : 'open')
  const [input, type] = useState('')
  const [query, search] = useState('')
  const [history, turn] = useState<string[]>([])
  const [result, show] = useState<GitHubList | GitHubPage<GitHubRun>>()
  const [selected, select] = useState<number>()
  const [loading, busy] = useState(false)
  const [error, fail] = useState('')
  const [refresh, tick] = useState(0)
  const [time, synced] = useState(0)
  const page = history.length + 1
  const cursor = history.at(-1)
  const reload = () => tick(i => i + 1)
  useEffect(() => {
    let live = true
    busy(true)
    const data = { action: kind === 'run' ? 'runs' : 'list', project: project.id, repo, kind, filter, page, cursor, query }
    void window.relay.call<GitHubList | GitHubPage<GitHubRun>>('github', data).then(list => {
      if (!live) return
      show(list)
      select(id => id && list.items.some(row => idOf(row) === id) ? id :
        list.items.length ? idOf(list.items[0]) : undefined)
      fail('')
      synced(Date.now())
    }).catch(e => { if (live) fail(err(e)) }).finally(() => { if (live) busy(false) })
    return () => { live = false }
  }, [project.id, repo, kind, filter, query, cursor, page, refresh])
  useEffect(() => {
    const interval = window.setInterval(() => {
      if (!document.hidden && !document.querySelector('dialog[open], .veil')) reload()
    }, 120000)
    return () => window.clearInterval(interval)
  }, [])
  function reset(next: string[] = []) {
    show(undefined)
    select(undefined)
    turn(next)
    fail('')
    reload()
  }
  const items = result?.items ?? []
  const current = items.find(r => idOf(r) === selected)
  const linked = tasks.filter(t => [t.pr?.url, t.github?.url].some(url =>
    !!url && url.toLowerCase() === current?.url.toLowerCase()))
  const total = result && 'total' in result ? result.total : undefined
  const emptyOpen = result && !items.length && !query && filter === 'open' && page === 1
  const label = kind === 'pull' ? 'PR' : 'Issue'
  return <>
    <div className="row ghBar">
      <select aria-label="筛选状态" value={filter} onChange={e => { setFilter(e.target.value); reset() }}>
        {Object.entries(filters[kind]).map(([key,text]) => <option key={key} value={key}>{text}</option>)}
      </select>
      {kind !== 'run' && <form className="search" onSubmit={e => { e.preventDefault(); search(input.trim()); reset() }}>
        <button title="搜索" type="submit"><Search size={14} /></button>
        <input placeholder="输入标题或 #编号，回车搜索" value={input} maxLength={150}
          onChange={e => type(e.target.value)} />
        {(input || query) && <button type="button" title="清除搜索" onClick={() => { type(''); search(''); reset() }}>
          <X size={13} /></button>}
      </form>}
      {total !== undefined && <span>{total} 条</span>}
      <span className="spacer" />
      {!!time && <span>上次同步 {new Date(time).toLocaleTimeString('zh-CN')}</span>}
      <button title="刷新 GitHub" onClick={reload} disabled={loading}><RefreshCw size={15} className={loading ? 'spin' : ''}/></button>
    </div>
    {error && <div role="alert" className="ghProblem">{result && '刷新失败，保留上次结果。'}{error}</div>}
    <div className="ghSplit">
      <div className="ghLeft">
        <div className="ghRows" key={page + filter + query}>
          {items.map(row => <RowButton key={idOf(row)} row={row} active={idOf(row) === selected}
            kind={kind} onClick={() => select(idOf(row))}/>)}
          {!items.length && <div className="ghEmpty">{loading ? <LoaderCircle size={19} className="spin"/> :
            error ? <button onClick={reload}>重试</button> : emptyOpen ? <>
              暂无开放的 {label}
              <button className="secondary" onClick={() => { setFilter('all'); reset() }}>查看全部 {label}</button>
            </> : '没有符合条件的记录'}</div>}
        </div>
        <div className="row ghPager">
          <button title="上一页" disabled={loading || page === 1} onClick={() => reset(history.slice(0,-1))}><ChevronLeft size={15}/></button>
          第 {page} 页
          <button title="下一页" disabled={loading || !result?.hasMore}
            onClick={() => result && reset([...history, 'cursor' in result ? result.cursor! : String(page)])}><ChevronRight size={15}/></button>
        </div>
      </div>
      <div className="ghRight">
        {linked.length > 0 && <div className="row ghLinks">关联任务
          {linked.map(t => <button key={t.id} onClick={() => open(t)}>AG-{t.seq}</button>)}</div>}
        {current && selected ? <GitHubDetail project={project.id} repo={repo} kind={kind} number={selected}
          refresh={refresh} onChange={reload} onDraft={onDraft} /> :
          <div className="ghEmpty">{loading ? '正在同步 GitHub…' : items.length ? '选择左侧记录查看详情'
            : error ? '同步失败' : result ? '已连接 ' + repo : null}</div>}
      </div>
    </div>
  </>
}

function RowButton({ row, active, kind, onClick }: { row: Row; active: boolean; kind: Kind; onClick: () => void }) {
  const run = 'id' in row
  const state = run ? row.conclusion || row.status : row.ci
  const meta = run ? row.workflow + ' · ' + row.branch :
    [row.draft ? '草稿' : filters[kind][row.state.toLowerCase()], row.conflict && '冲突',
      row.review === 'CHANGES_REQUESTED' && '要求修改', row.author && '@' + row.author, row.labels[0]].filter(Boolean).join(' · ')
  return <button className="ghRow" title={row.title} aria-pressed={active} onClick={onClick}>
    <span className="row"><strong>#{row.number}</strong>
      {state && <span className={'ghMark gh-' + state}>{outcome[state] || state}</span>}
      <span className="spacer"/>{stamp(row.updatedAt)}</span>
    <b>{row.title}</b>
    <span className="ghMeta">{meta}</span>
  </button>
}

export function TaskGitHub({ t, project, append }: { t: Task; project: Project; append: (text: string) => void }) {
  const { repo, error } = useRepository(project)
  const [refresh, tick] = useState(0)
  const [source, choose] = useState(!!t.pr ? 'pull' : t.github?.kind)
  const [stale, warn] = useState(false)
  const current = source === 'pull' && t.pr ? { kind: 'pull' as const, ...t.pr } : t.github
  const reload = () => tick(n => n+1)
  useEffect(() => {
    const timer = window.setInterval(() => { if (!document.hidden && !document.querySelector('dialog[open]')) reload() }, 120000)
    return () => clearInterval(timer)
  }, [])
  if (!repo || !current) return <div className="ghEmpty">{error || '正在读取仓库…'}</div>
  if (!current.url.toLowerCase().startsWith('https://github.com/' + repo.toLowerCase() + '/'))
    return <div className="ghEmpty">任务和项目的 GitHub 仓库不一致，请核对 origin。</div>
  return <>
    <div className="row ghTaskBar">
      {t.github?.kind === 'issue' && t.pr && <>
        <button aria-pressed={source === 'pull'} onClick={() => { warn(false); choose('pull') }}>PR #{t.pr.number}</button>
        <button aria-pressed={source === 'issue'} onClick={() => { warn(false); choose('issue') }}>Issue #{t.github?.number}</button>
      </>}
      <span className="ghRepoName">{repo}</span>
      <span className="spacer" />
      <button title="刷新 GitHub" onClick={reload}><RefreshCw size={14}/></button>
    </div>
    {stale && <div className="ghProblem" role="alert">远端提交已变化。请从 GitHub 页面重新导入最新快照。</div>}
    <GitHubDetail inTask project={project.id} repo={repo} kind={current.kind} number={current.number}
      refresh={refresh} onDraft={draft => {
        if (t.github?.sha && t.github.sha !== draft.source.sha) return warn(true)
        append(draft.text)
      }}/>
  </>
}
