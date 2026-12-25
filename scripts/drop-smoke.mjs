import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { launch, waitForPhase } from './desktop-fixture.mjs'

const dir = mkdtempSync(resolve('build', 'drop-'))
const app = await launch(dir)
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  const input = page.locator('.composer textarea')
  const session = await page.context().newCDPSession(page)
  // Native drag events provide disk-backed File objects, including directories.
  async function drop(files) {
    const { x, y, width, height } = await input.boundingBox()
    for (const type of ['dragEnter', 'dragOver', 'drop']) {
      await session.send('Input.dispatchDragEvent', {
        type, x: x + width / 2, y: y + height / 2, data: { files, items: [], dragOperationsMask: 1 },
      })
    }
  }

  const folder = join(dir, 'agent-abf')
  const large = join(folder, 'large.png')
  mkdirSync(folder)
  writeFileSync(large, '')
  truncateSync(large, 21 * 1024 * 1024)
  await page.locator('.newChat textarea').waitFor()
  const initialHeight = (await input.boundingBox()).height
  await input.fill('多行草稿\n'.repeat(40))
  assert.ok((await input.boundingBox()).height > initialHeight)
  // A failed write must not make the initially empty draft look up to date.
  await input.evaluate(el => {
    el.select()
    document.execCommand('insertText', false, ('x'.repeat(79) + '\n').repeat(3201))
  })
  await page.getByText('草稿未能保存，请先复制内容。').click()
  await input.fill('')
  assert.equal(await page.evaluate(async () =>
    (await window.relay.call('draft', { id: 'new-chat', action: 'load' })).text), '')
  const mode = page.getByLabel('Codex 权限')
  assert.equal(await mode.inputValue(), 'agent')
  await mode.selectOption('agent-full-access')
  assert.match(await page.locator('.newChat > p').textContent(), /无需审批/)
  await mode.selectOption('read-only')
  await drop([folder])
  const reference = 'Reference paths\n' + JSON.stringify(folder)
  assert.equal(await input.inputValue(), reference + '\n')
  assert.equal(await page.locator('.toast, .draftThumb').count(), 0)
  await input.press('Enter')
  await waitForPhase(page)
  assert.equal(await page.locator('.userTurn .user').innerText(), reference)

  const { tasks: [chat], projects } = await page.evaluate(() => window.relay.call('state'))
  assert.equal(chat.cwd, '')
  assert.equal(chat.workflow.codexMode, 'read-only')
  assert.equal(projects.length, 0)
  assert.equal(existsSync(join(dir, 'chats')), false)
  assert.equal(await page.getByTitle('切换工作区视图').count(), 0)
  assert.doesNotMatch(await input.getAttribute('title'), /工作区/)
  await input.fill('@')
  assert.equal(await page.getByLabel('工作区引用').count(), 0)
  await page.locator('.sidebarSession').hover()
  await page.locator('.sessionMore').click()
  await page.locator('.projectMenu:popover-open').getByText('归档会话').click()
  await page.locator('.newChat').waitFor()
  assert.equal(await page.locator('.chatLabel').count(), 0)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.getByRole('button', { name: '已归档的会话' }).click()
  await page.getByTitle('取消归档并打开会话').click()
  await page.locator('.detailhead').waitFor()
  assert.equal(await page.locator('.chatLabel').count(), 1)
  assert.equal(await input.inputValue(), '@')

  const nested = join(folder, 'images.png')
  const file = join(folder, process.platform === 'win32' ? '文档 “1”.txt' : '文档 "1".txt')
  const image = join(folder, 'preview.png')
  mkdirSync(nested)
  writeFileSync(file, 'File contents stay out of the draft')
  const png = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1])
  writeFileSync(image, Buffer.from(png, 'base64'))
  await input.fill('保留草稿')
  await drop([nested, image, file])
  await page.getByLabel('编辑图片 1').waitFor()
  assert.equal(await input.inputValue(), '保留草稿\nReference paths\n' + JSON.stringify(nested) + '\n' + JSON.stringify(file) + '\n')
  assert.equal(await page.locator('.toast').count(), 0)
  await drop([large])
  assert.match(await page.locator('.toast').innerText(), /20 MB/)
  assert.equal(await page.locator('.draftThumb').count(), 1)
  // Edit in the same event loop turn, before the desktop acknowledges the send.
  await input.evaluate(el => {
    el.focus()
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }))
    el.select()
    document.execCommand('insertText', false, '下一条编辑')
  })
  await page.locator('.userTurn').nth(1).waitFor()
  await waitForPhase(page)
  const next = await page.evaluate(id => window.relay.call('draft', { id, action: 'load' }), chat.id)
  assert.equal(next.text, '下一条编辑')
  assert.equal(next.images.length, 1)
  console.log('Standalone chat: no workspace, permission choice, folder references and mixed drops OK')
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
