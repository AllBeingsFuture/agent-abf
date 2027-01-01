import { workspaceView } from './workspace-view.mjs'
// Use an isolated user-data directory, local fixture adapter and a temporary Git repo.
import { execFileSync } from 'node:child_process'
import { launch, waitForPhase } from './desktop-fixture.mjs'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'

const dir = mkdtempSync(join(tmpdir(), 'abf-flows-'))
const repo = join(dir, '演示项目')
mkdirSync(repo)
const git = (...args) => execFileSync('git', args, { cwd: repo })
git('init', '-qb', 'main')
git('-c', 'user.name=abf', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false',
  'commit', '--allow-empty', '-qm', 'base')
git('switch', '-qc', 'release-1')
writeFileSync(join(repo, 'report.md'), '# 验收记录\n\n本地验证通过。')
git('add', '.')
git('-c', 'user.name=abf', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgSign=false',
  'commit', '-qm', 'add report')
git('switch', '-q', 'main')
const app = await launch(dir)
const page = await app.firstWindow()
const snap = async file => {
  if (process.env.ABF_UI_DIR) await page.screenshot({ path: join(process.env.ABF_UI_DIR, file + '.png'), scale: 'css' })
}
try {
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  page.setDefaultTimeout(9000)
  const call = (op, d) => page.evaluate(([op, d]) => window.relay.call(op, d), [op, d])
  const button = name => page.getByRole('button', { name, exact: true })
  const nav = name => page.locator('nav').getByText(name, { exact: true }).click()
  await page.locator('.newChat').waitFor()
  for (const label of ['产物库', '远程主机'])
    assert.equal(await page.locator('.sidebar nav').getByText(label, { exact: true }).count(), 0)
  await app.evaluate(({ dialog }, repo) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [repo] })
    dialog.showMessageBox = async () => ({ response: 1 })
  }, repo)
  const project = await call('add')
  const agent = (await call('state')).agents.at(-1).id
  const projectName = page.locator('.projectName').getByText('演示项目')
  await projectName.click()
  assert.equal(await page.locator('.projectGroup > button').count(), 0)
  await page.keyboard.press('Tab')
  assert.ok(await button('管理项目 演示项目').evaluate(el => el === document.activeElement))
  await page.keyboard.press('Tab')
  assert.ok(await button('新建会话 演示项目').evaluate(el => el === document.activeElement))
  await page.keyboard.press('Enter')
  assert.equal(await page.getByLabel('本地项目', { exact: true }).inputValue(), project)
  await button('单 Agent 执行').click()
  await page.getByLabel('起始分支').selectOption('release-1')
  await page.locator('.roleGrid select').first().selectOption(agent)
  await page.locator('.prompt').fill('核对新版本')
  await snap('new-task')
  await page.locator('.taskForm > .row .primary').click()
  await waitForPhase(page)
  const task = (await call('state')).tasks[0]
  assert.equal(task.base, 'release-1')
  const main = page.locator('main')
  assert.equal(await main.getByText('项目记忆', { exact: true }).count(), 0)
  assert.doesNotMatch(await main.textContent(), /任务详情|审查|提交工作区|合并到本地|推送|关联已有 PR/)
  await page.getByTitle('打开侧聊').click()
  const sideInput = page.getByLabel('侧聊问题')
  await sideInput.fill('保留草稿')
  for (const event of process.platform === 'win32' ? [{ isComposing: true }, { isComposing: false, keyCode: 229 }] : [{ isComposing: true }]) {
    const accepted = await sideInput.evaluate((el, init) => el.dispatchEvent(new KeyboardEvent('keydown', {
      key: 'Enter', bubbles: true, cancelable: true, ...init,
    })), event)
    assert.ok(accepted, 'The IME must retain the Enter key in side chat')
  }
  await page.getByTitle('收起侧聊').click()
  await page.getByTitle('打开侧聊').click()
  assert.equal(await page.getByLabel('侧聊问题').inputValue(), '保留草稿')
  await snap('side-chat')
  await page.getByTitle('收起侧聊').click()
  await workspaceView(page, '产物')
  await page.locator('.fileRow', { hasText: 'report.md' }).click()
  assert.equal(await page.getByLabel('report.md', { exact: true }).inputValue(), readFileSync(join(task.cwd, 'report.md'), 'utf8').replace(/\r\n?/g, '\n'))
  assert.equal(await page.locator('.fileBar .collectFile').count(), 0)
  assert.equal((await call('state')).tasks.length, 1)
  const checkStartBranch = async restored => {
    await page.locator('.projectName').getByText('演示项目').hover()
    await page.getByLabel('管理项目 演示项目').click()
    await page.locator('.projectMenu:popover-open').getByText('新建任务').click()
    const picker = page.getByLabel('起始分支')
    await picker.locator('option[value="release-1"]').waitFor({ state: 'attached' })
    assert.equal(await picker.inputValue(), 'main')
    const names = await picker.locator('option').evaluateAll(options => options.map(o => o.value))
    assert.equal(names.includes(task.branch), restored)
    await page.keyboard.press('Escape')
  }
  async function archiveSession() {
    await page.locator('.sidebarSession').hover()
    await page.locator('.sessionMore').click()
    await page.locator('.sidebarSession :popover-open').getByText('归档会话').click()
    await page.locator('.sidebarSession').waitFor({ state: 'detached' })
  }
  await archiveSession()
  await checkStartBranch(false)
  async function selectForCleanup() {
    await button('设置').click()
    await button('已归档的会话').click()
    assert.equal(await button('清理预检').count(), 0)
    await page.getByLabel('筛选归档会话').selectOption(project)
    await page.locator('.sessionRow').getByTitle('删除').waitFor()
    await button('清理预检').click()
    await button('全选可清理项').click()
  }
  await selectForCleanup()
  await button('取消归档').click()
  await page.getByText('暂无归档').waitFor()
  assert.equal(await button('清理选中项（1）').count(), 0, 'Restored tasks leave the cleanup selection')
  await button('返回应用').click()
  await archiveSession()
  await selectForCleanup()
  await snap('cleanup')
  await button('清理选中项（1）').click()
  await page.locator('.archiveCleanup .released').waitFor()
  assert.equal(existsSync(task.cwd), false)
  await button('取消归档').click()
  await page.getByText('暂无归档').waitFor()
  await button('返回应用').click()
  await checkStartBranch(true)
  await nav('新聊天')
  const input = page.locator('.composer textarea')
  await input.fill('paging-test')
  await input.press('Enter')
  await page.locator('.messages article', { hasText: 'paging completed' }).waitFor()
  const earlier = page.locator('.messages .loadHistory')
  await earlier.waitFor()
  await waitForPhase(page)
  const countBefore = await page.locator('.messages article').count()
  assert.ok(countBefore < 90)
  const firstRecord = page.getByText('history-record-0.', { exact: true })
  assert.equal(await firstRecord.count(), 0)
  await page.locator('.turnWork:not([open]) > summary').click()
  await page.getByTitle('回到最新消息').waitFor()
  assert.equal(await page.locator('.messages').evaluate(el => el.scrollTop), 0)
  assert.equal(await page.getByTitle('复制回复').count(), 1)
  await earlier.scrollIntoViewIfNeeded()
  const firstVisible = await page.locator('.replyTurn').first().elementHandle()
  const position = (await firstVisible.boundingBox()).y
  await earlier.click()
  assert.ok(await page.locator('.messages article').count() > countBefore)
  assert.ok(Math.abs((await firstVisible.boundingBox()).y - position) < 5)
  while (await earlier.count()) await earlier.click()
  await firstRecord.waitFor()
  await page.getByTitle('回到最新消息').click()
  await earlier.waitFor()
  assert.equal(await firstRecord.count(), 0)
  assert.equal((await call('state')).tasks[0].messages.filter(m => m.role === 'tool').length, 105)
  await nav('自动化')
  await page.locator('.scheduleStarters button').first().click()
  await page.locator('.schedules select').nth(1).selectOption(agent)
  await page.locator('.scheduleFields select').nth(2).selectOption('-3')
  for (const d of ['周一', '周三', '周五']) await button(d).click()
  assert.ok(await button('创建并启用').isDisabled())
  for (const d of ['周二', '周六']) await button(d).click()
  await page.getByLabel('时区', { exact: true }).selectOption('America/New_York')
  await page.getByLabel('每次执行', { exact: true }).selectOption('continue')
  assert.ok(await page.getByLabel(/报告模式/).isChecked())
  await snap('schedule')
  await button('创建并启用').click()
  await page.locator('.schedules section').getByText('暂停', { exact: true }).click()
  await page.locator('.schedules section').getByText('启用', { exact: true }).waitFor()
  for (let i = 1; i <= 2; i++) {
    await button('立即运行').click()
    await button('确认运行').click()
    for (let n = 0; n < 200; n++) {
      const state = await call('state')
      if (state.schedules[0].history.length === i && state.tasks[0].phase === 'review') break
      await delay(40)
    }
    assert.equal((await call('state')).schedules[0].history.length, i)
    assert.equal((await call('state')).tasks[0].phase, 'review')
  }
  const state = await call('state')
  assert.equal(state.tasks.length, 3)
  assert.equal(state.tasks[0].project, project)
  assert.equal(state.schedules[0].enabled, false)
  assert.deepEqual(state.schedules[0].weekdays, [2, 6])
  assert.equal(state.schedules[0].history[0].continued, true)
  assert.deepEqual(errors, [])
  await snap('templates')
  console.log('Branch selection, side chat, file browsing, archive cleanup, chat search and schedules OK')
} catch (e) {
  await snap('failure')
  throw e
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
