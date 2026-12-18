import { ui, uiLabel, locale } from './i18n'
import { drafts } from './prompts'
import { useEffect, useRef, useState } from 'react'
import { ArrowUpRight, CircleCheck, CircleX, Clock3, FileCode2, GitBranch, LoaderCircle } from 'lucide-react'
import type {
  GitHubDetail as Detail, GitHubDraft, GitHubJob, GitHubRun, GitHubSource,
} from '../desktop/githubTypes'
import { GitHubWrite } from './GitHubWrite'
import './github-detail.css'

type Props = {
  project: string; repo: string; kind: GitHubSource['kind']; number: number
  onDraft: (draft: GitHubDraft) => void; refresh: number; onChange?: () => void
}
type Data = { run: GitHubRun; jobs: GitHubJob[] } | Detail
type Log = { runId: number; jobId: number; text?: string; error?: string; include?: boolean }
type Check = { name: string; state: string; failedSteps?: string[]; runId?: number; jobId?: number }
const tabs = ['概览', '检查', '审查', '文件']
const labels = new Map(Object.entries({
  open: '开放中', closed: '已关闭', merged: '已合并', draft: '草稿', queued: '排队中',
  in_progress: '进行中', waiting: '等待中', pending: '等待中', requested: '已请求',
  success: '通过', passed: '通过', failure: '失败', failed: '失败', error: '出错',
  timed_out: '超时', startup_failure: '启动失败', cancelled: '已取消', skipped: '已跳过',
  action_required: '待处理操作', neutral: '中立', stale: '已过期', completed: '已完成',
  approved: '已批准', changes_requested: '要求修改', review_required: '等待审查',
  commented: '已评论', none: '暂无检查', conflicting: '存在冲突', mergeable: '无冲突',
  unknown: '待确认', dirty: '存在冲突', behind: '落后于基准分支', blocked: '合并受限',
}))
const label = (state: string) => uiLabel(labels.get(state.toLowerCase()) || state)
const failed = (state: string) => ['failure', 'failed', 'error', 'timed_out', 'startup_failure',
  'action_required'].includes(state.toLowerCase())
const errorText = (e: unknown) => e instanceof Error ? e.message.replace(/^.*Error: /, '') : ui('无法访问 GitHub。')
const isSha = (s?: string) => !!s && /^[a-f\d]{40}$/i.test(s)

function Status({ state }: { state: string }) {
  const value = state.toLowerCase()
  const bad = failed(state) || value === 'changes_requested' || value === 'conflicting'
  const good = ['approved', 'success', 'passed', 'open'].includes(value)
  const Icon = bad ? CircleX : good ? CircleCheck : Clock3
  return <span className={'ghOutcome' + (bad ? ' negative' : good ? ' positive' : '')}>
    <Icon size={14} />{label(state)}
  </span>
}

// Only the task description and verified object identifiers are instructions.
// Keep every line of repository text inside the bounded quotation.
function draft(source: GitHubSource, data: Data, review: boolean, log?: Log): GitHubDraft {
  const run = 'run' in data
  const issue = source.kind === 'issue'
  const title = run ? 'Actions #' + data.run.number : (issue ? 'Issue #' : 'PR #') + source.number
  const goal = review
    ? drafts.prReview
    : issue ? drafts.issuePlan
    : run && !failed(data.run.conclusion) ? drafts.workflow
    : drafts.fixChecks
  const metadata = [title, source.url]
  if (source.sha) metadata.push(drafts.target + source.sha)
  if (!run && !issue && isSha(data.baseSha)) metadata.push(drafts.base + data.baseSha)
  const context = run
    ? [data.run.workflow, data.run.title, data.run.conclusion || data.run.status,
      ...data.jobs.filter(j => failed(j.conclusion)).slice(0, 20)
        .map(j => j.name + ' · ' + j.failedSteps.join(' / '))]
    : [data.title, data.conflict && drafts.conflict, data.pull?.failures,
      data.pull?.feedback || data.threads?.map(t => t.path + ' · ' + t.body).join('\n').slice(0, 3000),
      data.body.slice(0, 4000),
      ...data.comments.slice(-5).map(c => '@' + c.author + ' · ' + c.body.slice(0, 600))]
  const quote = (s: string) => s.replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/^/gm, '> ')
  const text = [
    ...metadata, goal, drafts.githubLimits,
    drafts.githubData,
    quote(context.filter(Boolean).join('\n')).slice(0, 10000),
  ]
  if (log?.include && log.text)
    text.push(drafts.jobLog + log.jobId, quote(log.text.slice(-4000)))
  return { source, title: (review ? ui('审查 ') : '') + title, text: text.join('\n'), review }
}

export function GitHubDetail(props: Props) {
  const { project, repo, kind, number } = props
  return <section className="githubDetail" aria-label={ui('GitHub 详情')}>
    <LoadDetail key={JSON.stringify([project, repo, kind, number])} {...props} />
  </section>
}

function LoadDetail(props: Props) {
  const { project, repo, kind, number, refresh } = props
  const [data, setData] = useState<Data>()
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    let active = true
    const action = kind === 'run' ? 'run' : 'detail'
    void window.relay.call<Data>('github', { project, repo, action, kind, number })
      .then(next => {
        if (!active) return
        if (kind === 'run' ? !('run' in next) || next.run.id !== number :
            'run' in next || next.number !== number) throw Error(ui('GitHub 返回的编号不匹配。'))
        setData(next)
        setError('')
      }).catch(e => { if (active) setError(errorText(e)) })
    return () => { active = false }
  }, [project, repo, kind, number, refresh, retry])
  return <>
    {error && <div role="alert">{data && ui('刷新失败，保留上次内容。')}{error}
      <button onClick={() => { setError(''); setRetry(n => n + 1) }}>{ui('重试')}</button></div>}
    {data ? <Content key={'run' in data ? data.run.sha : data.pull?.headRefOid}
      {...props} data={data} onChange={props.onChange || (() => setRetry(n => n + 1))} /> :
      !error && <div className="ghDetailLoading">
        <LoaderCircle className="spin" size={16} />{ui('读取中…')}
      </div>}
  </>
}

function Content({ project, repo, kind, number, data, onDraft, onChange }:
  Props & { data: Data; onChange: () => void }) {
  const [tab, setTab] = useState('概览')
  const [error, setError] = useState('')
  const [log, setLog] = useState<Log>()
  const ticket = useRef(0)
  const run = 'run' in data ? data.run : undefined
  const detail = 'run' in data ? undefined : data
  const pr = detail?.pull
  const checkList: Check[] = 'run' in data ? data.jobs.map(job => ({
    name: job.name, state: job.conclusion || job.status, failedSteps: job.failedSteps,
    runId: data.run.id, jobId: job.id,
  })) : data.checks
  const activeLog = log && checkList.some(c =>
    failed(c.state) && c.jobId === log.jobId && c.runId === log.runId) ? log : undefined
  const sha = run?.sha || pr?.headRefOid
  const source = { kind, repo, number, url: run?.url ?? detail!.url, sha, baseSha: detail?.baseSha }
  const actor = run?.actor || detail?.author
  const updated = Date.parse(run?.updatedAt ?? detail!.updatedAt)
  const state = run ? run.conclusion || run.status : detail!.draft ? 'draft' : detail!.state
  const caption = run ? 'Actions #' + run.number : (pr ? 'PR #' : 'Issue #') + number
  const review = pr?.review || detail?.review || ui('暂无审查')
  const needsFix = checkList.some(c => failed(c.state)) || !!detail?.conflict || !!detail?.threads?.length ||
    pr?.ci === 'failed' || !!pr?.feedback || review === 'CHANGES_REQUESTED' || !!(run && failed(state))
  async function open() {
    setError('')
    try {
      await window.relay.call('githubOpen', { project, repo, kind, number })
    } catch (e) { setError(errorText(e)) }
  }
  async function readLog(runId: number, jobId: number) {
    const key = ++ticket.current
    setLog({ runId, jobId })
    try {
      const text = await window.relay.call<string>('github', { project, repo, action: 'log', runId, jobId })
      if (key === ticket.current) setLog({ runId, jobId, text })
    } catch (e) {
      if (key === ticket.current) setLog({ runId, jobId, error: errorText(e) })
    }
  }
  return <>
    <div className="ghDetailHeader">
      <div className="row">
        <strong>{caption}</strong><Status state={state} />
        <div className="spacer" />
        <button onClick={open}>{ui('在 GitHub 打开')}<ArrowUpRight size={14} /></button>
      </div>
      <h3 title={run?.title || detail?.title}>{run?.title || detail?.title || run?.workflow}</h3>
      <div className="ghByline">
        {actor && <span>@{actor}</span>}
        {sha && <code title={sha}>{sha.slice(0, 8)}</code>}
        {Number.isFinite(updated) && <span>{new Date(updated).toLocaleString(locale(), {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        })} {ui('更新')}</span>}
      </div>
    </div>
    {error && <div role="alert">{error}</div>}
    {pr && <div className="ghDetailTabs">
      {tabs.map(name => <button key={name} aria-pressed={tab === name}
        onClick={() => setTab(name)}>{uiLabel(name)}</button>)}
    </div>}
    <div className="ghDetailScroll" key={tab}>
      {run && <div className="ghRunInfo">
        <strong>{run.workflow}</strong>
        <div>{[run.event, run.branch, run.pr && 'PR #' + run.pr].filter(Boolean).join(' · ')}</div>
      </div>}
      {detail && tab === '概览' && <>
        {pr && <div className="ghMerge">
          <div><GitBranch size={14} />{detail.branch} → {detail.base}{detail.fork && ui(' · 来自 Fork')}</div>
          <div><Status state={pr.ci || 'none'} />{label(review)}
            {detail.conflict ? <span className="negative">{ui('存在冲突')}</span> :
              pr.mergeable && <span>{label(pr.mergeable)}</span>}</div>
          {detail.queued && <div>{ui('已加入合并队列')}</div>}
        </div>}
        {!!detail.labels.length && <div className="ghLabels">
          {detail.labels.map(name => <span key={name}>{name}</span>)}
        </div>}
        {!!detail.assignees.length && <div className="ghAssignees">
          {ui('负责人')} {detail.assignees.map(name => '@' + name).join(ui('、'))}
        </div>}
        <div className="ghBody">{detail.body || ui('暂无描述')}</div>
        {!!detail.comments.length && <div className="ghComments">
          <strong>{ui('评论')}</strong>
          {detail.comments.map((c, i) => <div key={i}>
            <strong>@{c.author}</strong><div className="ghBody">{c.body}</div>
          </div>)}
        </div>}
      </>}
      {(tab === '检查' || run) && <>
        {!checkList.length && <div className="ghBody">{pr?.checks || ui('暂无作业')}</div>}
        {checkList.map((c, i) => {
          const { jobId, runId } = c
          const opened = activeLog && jobId === activeLog.jobId && runId === activeLog.runId
          return <div className="ghCheck" key={jobId ? runId + '-' + jobId : i}>
            <div className="row">
              <Status state={c.state} />
              <strong className="spacer">{c.name}</strong>
              {jobId && runId && failed(c.state) ? <button aria-expanded={!!opened} onClick={() => {
                if (opened) { ticket.current++; setLog(undefined) }
                else void readLog(runId, jobId)
              }}>{opened ? ui('收起日志') : ui('查看日志')}</button> : null}
            </div>
            {!!c.failedSteps?.length && <div className="ghFailedSteps">
              {ui('失败步骤 ·')} {c.failedSteps.join(ui('、'))}
            </div>}
            {opened && <div className="ghJobLog">
              {activeLog.error ? <div role="alert">{activeLog.error}
                <button onClick={() => readLog(activeLog.runId, activeLog.jobId)}>{ui('重试')}</button>
              </div> : activeLog.text === undefined ? ui('正在读取日志…') : !activeLog.text ? ui('暂无日志') : <>
                <pre tabIndex={0}>{activeLog.text}</pre>
                <label>
                  <input type="checkbox" aria-label={ui('附加日志')} checked={!!activeLog.include}
                    onChange={e => setLog({ ...activeLog, include: e.target.checked })} />
                  {ui('附加到草稿（末尾最多 4,000 字符，请先核对敏感信息）')}
                </label>
              </>}
            </div>}
          </div>
        })}
      </>}
      {tab === '审查' && <><strong>{label(review)}</strong>
        <div className="ghBody">{pr?.feedback || (!detail?.threads?.length && ui('暂无待处理的审查意见'))}</div>
        {detail?.threads?.filter(t => !pr?.feedback?.includes(t.body)).map(thread => <div className="ghCheck" key={thread.id}>
          <code>{thread.path}</code><div className="ghBody">{thread.body}</div>
        </div>)}
      </>}
      {tab === '文件' && detail && <>
        <div className="ghAssignees">{ui('共')} {detail.fileCount} {ui('个文件')}
          {detail.files.length < detail.fileCount && ui('，仅列出前 ') + detail.files.length + ui(' 个')}</div>
        {detail.files.map(f => <div className="ghFile" key={f.path}>
          <FileCode2 size={14} /><code className="spacer">{f.path}</code>
          <span className="positive">+{f.additions}</span>
          <span className="negative">−{f.deletions}</span>
        </div>)}
      </>}
      {detail?.truncated && <div className="ghAssignees">{ui('部分内容已截断，请在 GitHub 查看完整记录。')}</div>}
    </div>
    <div className="ghDetailActions">
      {kind !== 'run' && detail && <GitHubWrite project={project} repo={repo} kind={kind}
        item={detail} onChange={onChange} />}
      {activeLog?.include && <button onClick={() => setLog({ ...activeLog, include: false })}>
        {ui('移除附加日志')}</button>}
      <span className="spacer" />
      {pr && <button className={needsFix ? 'secondary' : 'primary'}
        title={!isSha(sha) || !isSha(detail?.baseSha) ? ui('缺少基准或目标提交，请刷新。') : ui('生成只读审查草稿')}
        disabled={!isSha(sha) || !isSha(detail?.baseSha)}
        onClick={() => onDraft(draft(source, data, true, activeLog))}>{ui('审查 PR')}</button>}
      {(!pr || needsFix) && <button className="primary" title={ui('生成任务草稿')}
        disabled={kind !== 'issue' && !isSha(sha)}
        onClick={() => onDraft(draft(source, data, false, activeLog))}>
        {needsFix ? ui('修复') : ui('交给 Agent')}
      </button>}
    </div>
  </>
}
