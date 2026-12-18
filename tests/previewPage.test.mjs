import assert from 'node:assert/strict'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { pageOperation } from '../build/previewPage.js'

const origin = 'http://localhost:5173'

function preview(context) {
  return {
    getURL: () => origin + '/demo?private',
    isLoadingMainFrame: () => false,
    executeJavaScriptInIsolatedWorld(world, [{ code }], gesture) {
      assert.ok(world > 0 && world !== 999)
      assert.equal(gesture, false)
      return runInNewContext(code, context, { timeout: 1000 })
    },
  }
}

test('preview rejects invalid operations before invoking Chromium', async () => {
  const contents = { isLoadingMainFrame: () => assert.fail('unexpected page access') }
  for (const action of [
    { action: 'click', selector: ' ' },
    { action: 'click', selector: 'x'.repeat(257) },
    { action: 'type', selector: '#a', text: 'x'.repeat(2001) },
    { action: 'type', selector: '#a', text: 1 },
    { action: 'scroll', dy: 0.1 },
    { action: 'scroll', dy: -5001 },
    { action: 'evaluate' },
  ]) await assert.rejects(pageOperation(contents, action), /selector|text|scroll|Unsupported/)
})

test('delayed operations fail closed after an origin change or expiry', async () => {
  for (const context of [
    { location: { origin: 'http://localhost:5174' } },
    { location: { origin }, document: { body: {} }, Date: { now: () => Infinity } },
  ]) await assert.rejects(pageOperation(preview(context), { action: 'scroll', dy: 1 }), /expired/)
})

test('quoted selector is passed as data into the isolated world', async () => {
  const selector = 'button[title="say \\"hello\\""]'
  let received
  const contents = preview({
    location: { origin },
    document: { body: {}, querySelectorAll(css) { received = css; return [] } },
  })
  await assert.rejects(pageOperation(contents, { action: 'click', selector }), /exactly one/)
  assert.equal(received, selector)
})
