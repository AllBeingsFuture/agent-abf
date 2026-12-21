import { checkTree, cleanupTree } from './files.js'
import { pull } from './git.js'
import { activeDevServer } from './devserver.js'
import { activeSidechat } from './sidechat.js'
import type { Engine } from './engine.js'
import type { CleanupRow, Task } from './shared.js'

function checkIdle(engine: Engine, task: Task, checkPR = true) {
  if (engine.quitting || !engine.state.tasks.includes(task) || (!task.archived && !task.folded) ||
      task.pinned || task.questions.length || task.teamInbox?.length ||
      !['ready', 'review', 'done'].includes(task.phase) || engine.jobs.has(task.id))
    throw Error('会话仍在使用或已恢复。')
  if (checkPR && task.pr && !['CLOSED', 'MERGED'].includes(task.pr.state))
    throw Error('关联的 PR 仍然开放或状态未知。')
  if (activeDevServer(task.id) || activeSidechat(engine, task.id))
    throw Error('请先停止开发服务器或侧聊。')
  if (task.parent && !engine.task(task.parent).summary) throw Error('请等协作任务结束。')
}

export async function archivedWorkspaces(engine: Engine, query: { action: string; ids: string[] },
  release: (id: string) => void) {
  const { ids, action } = query
  if (!Array.isArray(ids) || !ids.length || ids.length > 50 || new Set(ids).size !== ids.length ||
      !ids.every(id => typeof id === 'string') || !['preview', 'release'].includes(action))
    throw Error('请一次选择 1 至 50 个归档工作区。')
  const rows: CleanupRow[] = []
  for (const id of ids) {
    if (engine.quitting) break
    try {
      const t = engine.task(id)
      const p = engine.project(t.project)
      if (engine.busy.has(id)) throw Error('工作区正在使用，请稍后重试。')
      checkIdle(engine, t, false)
      engine.busy.add(id)
      if (action === 'release') engine.cleaning.add(id)
      try {
        // Archived tasks are not polled. A closed PR can reopen between preview and release.
        if (t.pr && t.pr.state !== 'MERGED') {
          const pr = await pull(t).catch(() => { throw Error('无法核实 PR 状态，请检查 GitHub 连接后重试。') })
          checkIdle(engine, t, false)
          if (pr.number !== t.pr.number || !['OPEN', 'CLOSED', 'MERGED'].includes(pr.state))
            throw Error('无法核实关联的 PR。')
          t.pr = pr
          engine.save()
          checkIdle(engine, t)
        }
        if (action === 'preview') {
          await checkTree(t, p, engine.state.tasks, engine.dir)
          checkIdle(engine, t)
          rows.push({ id, status: 'ready' })
          continue
        }
        await cleanupTree(t, p, engine.state.tasks, engine.dir, () => {
          checkIdle(engine, t)
          release(id)
        })
        engine.save()
        rows.push({ id, status: 'released' })
      } finally {
        engine.cleaning.delete(id)
        engine.busy.delete(id)
        engine.pump()
      }
    } catch (e) {
      rows.push({ id, status: 'skipped', reason: e instanceof Error ? e.message.slice(0, 240) : '无法检查此工作区。' })
    }
  }
  return rows
}
