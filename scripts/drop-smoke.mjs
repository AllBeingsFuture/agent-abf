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

  const nested = join(folder, 'images.png')
  const file = join(folder, '文档 "1".txt')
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
  console.log('Standalone chat: no workspace, permission choice, folder references and mixed drops OK')
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
