import { repairPrompt, type RepairKind } from './prompts.js'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import { macPath } from './discovery.js'
import { git } from './git.js'
import { getRun, jobLog } from './githubActions.js'
import { githubRepo } from './issues.js'
import type { Task, Workflow } from './shared.js'

// Only the user-defined command is executable. Never interpolate task or PR data.
export function testArgs(command: string, label = '测试') {
  if (typeof command !== 'string' || command.length > 1024 || /[\0\r\n]/.test(command))
    throw Error(label + '命令限一行，最多 1024 个字符。')
  const args: string[] = []
  let token = '', quote = ''
  for (const c of command.trim()) {
    if (quote) {
      if (c === quote) quote = ''
      else token += c
    } else if (c === '"' || c === "'") quote = c
    else if (/\s/.test(c)) {
      if (token) args.push(token)
      token = ''
    } else if (/[;&|<>]/.test(c)) throw Error('请仅填写一条' + label + '命令，不支持管道或重定向。')
    else token += c
  }
  if (token) args.push(token)
  if (quote || !args.length) throw Error('请检查' + label + '命令及引号。')
  return args
}

export function automationOptions(w: Workflow): Workflow {
  if (w.testCommand != null && w.testCommand !== '') testArgs(w.testCommand)
  if (w.setupCommand != null && w.setupCommand !== '') testArgs(w.setupCommand, '初始化')
  return {
    setupCommand: w.setupCommand?.trim() || undefined,
    testCommand: w.testCommand?.trim() || undefined,
    autoCI: w.autoCI === true,
    autoCILogs: w.autoCI === true && w.autoCILogs === true,
    autoFeedback: w.autoFeedback === true,
    autoConflict: w.autoConflict === true,
  }
}

const repairTitles = { tests: '本地测试失败', ci: 'CI 失败', feedback: 'PR 审查意见', conflict: 'PR 合并冲突' }

function repair(t: Task, kinds: RepairKind[], details: string) {
  const title = kinds.map(k => repairTitles[k]).join('、')
  const limit = t.workflow?.maxFixes ?? 1
  const count = t.fixCount ?? 0
  if (count >= limit) {
    t.messages.push({ role: 'system', text: title + '，已达到修复上限，请手动检查。' })
    return
  }
  t.fixCount = count + 1
  t.pending = repairPrompt(kinds, details)
  t.phase = 'queued'
  t.messages.push({ role: 'system', text: title + '，已交回执行者修复（' + t.fixCount + '/' + limit + '）。' })
}

export async function routeFeedback(t: Task, quitting: () => boolean) {
  const pr = t.pr
  const w = t.workflow
  if (!pr || !w || t.prTracking === 'watch' || !pr.headRefOid || pr.state !== 'OPEN' || !t.branch || !t.cwd ||
      t.archived || t.phase !== 'review' || t.role !== 'worker' || t.followups?.length) return
  const events: [RepairKind, string][] = []
  if (w.autoCI && pr.ci === 'failed') events.push(['ci', pr.failures || pr.checks])
  if (w.autoFeedback && pr.feedback) events.push(['feedback', pr.feedback])
  if (w.autoConflict && (pr.mergeable === 'CONFLICTING' || pr.mergeStateStatus === 'DIRTY'))
    events.push(['conflict', '对照本地目标分支分析冲突。若无法安全地通过普通文件修改解决，请给出人工处理建议。'])
  // Preserve existing feedback fingerprints across prompt translations.
  const fresh = events.map(([kind, text]) => ({
    kind, text: kind === 'conflict' ? '' : text, key: createHash('sha256').update(JSON.stringify([pr.url, pr.headRefOid, repairTitles[kind], text])).digest('hex'),
  })).filter(x => !t.handledFeedback?.includes(x.key))
  if (!fresh.length || quitting()) return
  // Log availability must not change the feedback fingerprint or retrigger a repair.
  const ci = fresh.find(x => x.kind === 'ci')
  const job = pr.failedJob
  if (ci && job && w.autoCILogs && (t.fixCount ?? 0) < (w.maxFixes ?? 1)) {
    try {
      const repo = await githubRepo({ base: t.base, path: t.cwd })
      const run = await getRun(t.cwd, repo, job.runId)
      if (run.sha === pr.headRefOid &&
          pr.url.toLowerCase() === ('https://github.com/' + repo + '/pull/' + pr.number).toLowerCase()) {
        const tail = await jobLog(t.cwd, repo, job.runId, job.jobId)
        ci.text += '\nLog tail for failed job #' + job.jobId + '\n' + tail.slice(-3000)
      }
    } catch { /* expired or restricted logs should not suppress the failure itself */ }
  }
  // A review of a previous commit must not trigger work on a dirty or diverged branch.
  const [branch, head, dirty] = await Promise.all([
    git(t.cwd, 'branch', '--show-current'), git(t.cwd, 'rev-parse', 'HEAD'), git(t.cwd, 'status', '--porcelain'),
  ])
  if (quitting() || t.pr !== pr || t.phase !== 'review' || t.archived ||
      branch !== t.branch || head !== pr.headRefOid || dirty) return
  t.handledFeedback = [...(t.handledFeedback ?? []), ...fresh.map(x => x.key)].slice(-32)
  repair(t, fresh.map(x => x.kind), fresh.map(x => x.text).join('\n'))
}

export class WorkspaceCommands {
  private stops = new Map<string, () => void>()

  stop(t: Task) {
    this.stops.get(t.id)?.()
    for (const run of [t.setupRun, t.testRun]) {
      if (run?.status !== 'running') continue
      run.status = 'cancelled'
      run.finished = Date.now()
    }
  }

  async run(t: Task, save: () => void, stage: 'setup' | 'test' = 'test') {
    const setup = stage === 'setup'
    const command = setup ? t.workflow?.setupCommand : t.workflow?.testCommand
    if (!command || (setup && t.setupRun?.status === 'passed')) return true
    const label = setup ? '初始化' : '测试'
    const [file, ...args] = testArgs(command, label)
    const env: NodeJS.ProcessEnv = { ...process.env, PATH: macPath(), CI: '1', GIT_TERMINAL_PROMPT: '0' }
    for (const key of Object.keys(env))
      if (key.startsWith('RELAY_') || key.startsWith('ELECTRON_') || key === 'NODE_OPTIONS') delete env[key]
    const run: NonNullable<Task['testRun']> = { status: 'running', started: Date.now(), output: '' }
    if (setup) t.setupRun = run
    else t.testRun = run
    t.messages.push({ role: 'system', text: (setup ? '正在初始化工作区' : '正在运行本地测试') + ' · ' + command })
    save()
    const child = spawn(file, args, {
      cwd: t.cwd, env, detached: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let error = ''
    const kill = () => {
      if (child.pid) {
        try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL') } catch {}
      }
    }
    this.stops.set(t.id, kill)
    const timer = setTimeout(() => {
      error = label + '超过 5 分钟，已停止。'
      kill()
    }, 300_000)
    let output = ''
    const collect = (chunk: string) => {
      t.lastActivity = Date.now()
      output = (output + chunk).slice(-8000)
    }
    child.stdout.setEncoding('utf8').on('data', collect)
    child.stderr.setEncoding('utf8').on('data', collect)
    child.once('error', e => { error = e.message })
    const code = await new Promise<number | null>(resolve => child.once('close', resolve))
    clearTimeout(timer)
    this.stops.delete(t.id)
    if (run.status === 'cancelled' || t.phase !== 'running') return false
    run.finished = Date.now()
    run.output = stripVTControlCharacters(output).trimEnd()
      .replace(/https?:\/\/[^\s/@]+@/gi, 'https://***@')
      .replace(/((?:authorization|cookie|password|secret|api[_-]?key|token)\b["']?\s*[:=]\s*|bearer\s+).*/gi, '$1[已省略]')
    run.status = code === 0 && !error ? 'passed' : 'failed'
    if (run.status === 'passed') {
      t.messages.push({ role: 'system', text: setup ? '工作区初始化完成。' : '本地测试通过。' })
      return true
    }
    if (setup) {
      run.output = (error || '退出码 ' + code) + '\n' + run.output
      throw Error('工作区初始化失败，尚未启动 Agent。请在任务详情检查输出、修改命令后重试。')
    }
    t.phase = 'review'
    if (error || code === null) {
      run.output = (error || '测试进程意外中断。') + '\n' + run.output
      t.messages.push({ role: 'system', text: '本地测试未完成，请检查测试命令和环境。' })
    } else {
      repair(t, ['tests'], 'Exit code ' + code + '\n' + run.output)
      run.output = '退出码 ' + code + '\n' + run.output
    }
    return false
  }
}
