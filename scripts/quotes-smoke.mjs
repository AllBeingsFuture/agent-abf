import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { launch, waitForPhase } from './desktop-fixture.mjs'

const dir = mkdtempSync(resolve('.quotes-'))
const log = join(dir, 'requests')
const app = await launch(dir, {}, ['--record', log, 'modern'])
try {
  const page = await app.firstWindow()
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.locator('.newChat').waitFor()
  await page.evaluate(() => window.relay.call('chat', { agent: 'codex', text: 'First question' }))
  await waitForPhase(page)
  const open = () => page.locator('.sidebarSession').getByText('First question').click()
  await open()
  const box = page.locator('.composer textarea')
  const select = async (side = false) => {
    await page.locator('.replyTurn article p').first().evaluate(p => {
      window.getSelection().setBaseAndExtent(p.firstChild, 6, p.firstChild, 12)
    })
    await page.getByRole('button', { name: side ? '在侧边聊天中提问' : '添加到对话', exact: true }).click()
  }
  await box.fill('请说明')
  await select()
  assert.equal(await box.inputValue(), '请说明')
  assert.equal(await page.locator('.composer .quoteChip span').innerText(), 'result')
  await page.getByTitle('更多回复操作').first().click()
  await page.getByRole('button', { name: '引用回复' }).click()
  await page.getByRole('button', { name: '新聊天', exact: true }).click()
  await open()
  await page.locator('.composer .quoteChip').nth(1).waitFor()
  await select(true)
  const side = page.getByLabel('侧聊问题')
  await side.waitFor()
  await page.getByLabel('任务上下文').uncheck()
  await side.fill('侧聊提问')
  await side.press('Enter')
  await page.locator('.sideReply', { hasText: 'local result' }).waitFor()
  assert.equal(await page.locator('.sideQuestion').innerText(), '侧聊提问')
  assert.equal(await page.locator('.sideTurn .sentQuotes summary').innerText(), '1 条注释')
  await box.press('Enter')
  await page.locator('.userTurn .sentQuotes summary').click()
  await waitForPhase(page)
  assert.deepEqual(await page.locator('.userTurn .sentQuotes blockquote').allTextContents(), ['result', 'local result'])
  assert.equal(await page.locator('.userTurn .user').last().innerText(), '请说明')
  assert.equal(await page.locator('.quoteChip').count(), 0)
  const prompts = readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    .filter(r => r.method === 'session/prompt').map(r => r.params.prompt[0].text)
  assert.match(prompts[1], /\["result"\][\s\S]*侧聊提问$/)
  assert.match(prompts[2], /\["result","local result"\][\s\S]*请说明$/)
  assert.deepEqual(errors, [])
  console.log('Reply excerpts, draft restoration, side chat and prompt delivery OK')
} finally {
  await app.close()
  rmSync(dir, { recursive: true, force: true })
}
