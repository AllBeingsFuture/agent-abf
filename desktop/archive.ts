import { checkTree, cleanupTree } from './files.js'
import { activeTerminal } from './terminal.js'
import { activeDevServer } from './devserver.js'
import { activeSidechat } from './sidechat.js'
import type { Engine } from './engine.js'
import type { CleanupRow, Task } from './shared.js'

function checkIdle(engine: Engine, task: Task) {
  if (engine.quitting || !engine.state.tasks.includes(task) || (!task.archived && !task.folded) ||
      task.pinned || task.approvals.length || task.followups?.length || task.autoReviewId ||
      task.pr?.state === 'OPEN' || !['review', 'done'].includes(task.phase) || engine.jobs.has(task.id))
    throw Error('会话仍在使用、已恢复或关联开放的 PR。')
  if (activeTerminal(task.id) || activeDevServer(task.id) || activeSidechat(engine, task.id))
    throw Error('请先停止后台进程或侧聊。')
  if (task.parent && !engine.task(task.parent).summary) throw Error('请等协作任务结束。')
  if (engine.state.tasks.some(t => t.origin === task.id && !['review', 'done'].includes(t.phase)))
    throw Error('仍有未完成的审查。')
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
      checkIdle(engine, t)
      if (action === 'preview') {
        await checkTree(t, p, engine.state.tasks, engine.dir, true)
        checkIdle(engine, t)
        rows.push({ id, status: 'ready' })
        continue
      }
      // Re-read Git for each explicitly selected ID. Never trust a previous scan.
      engine.busy.add(id)
      engine.cleaning.add(id)
      try {
        await cleanupTree(t, p, engine.state.tasks, engine.dir, true, () => {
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
