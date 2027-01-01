import { test } from 'node:test'
import assert from 'node:assert/strict'
import { magpieExternal, magpiePage, magpieRequest } from '../build/magpie/viewPolicy.js'

const origin = 'http://127.0.0.1:3430'
const key = 'example-web-key_1234'
const link = origin + '/?k=' + key

test('Magpie splits the managed login into a clean origin and a port-specific cookie', () => {
  assert.deepEqual(magpiePage(link), { origin, cookie: 'magpie_web_3430', key })
  for (const invalid of [link.replace('127.0.0.1', 'localhost'), link.replace('127.0.0.1', 'example.org'),
      link.replace('127.', 'user@127.'), link.replace('3430', '65536'), link.replace('3430', '0'),
      link.replace('/?', '/api?'), link + '&k=bad', link + '#fragment', link.replace(key, 'short')])
    assert.equal(magpiePage(invalid), undefined)
})

test('every Magpie request stays on the management port, including frames and downloads', () => {
  for (const type of ['mainFrame', 'subFrame', 'script', 'image', 'xhr', 'webSocket', 'ping', 'download', 'other']) {
    for (const address of ['http://127.0.0.1:3425/', 'http://localhost:3430/', 'https://127.0.0.1:3430/',
        'ws://127.0.0.1:3425/', 'http://user@127.0.0.1:3430/', 'https://example.org', 'file:///tmp/test',
        'javascript:void(0)', 'blob:http://127.0.0.1:3425/abc'])
      assert.equal(magpieRequest(origin, address, type), false, type + ' ' + address)
  }
  assert.ok(magpieRequest(origin, origin + '/?view=settings', 'mainFrame'))
  assert.ok(magpieRequest(origin, origin + '/api/usage/requests.csv', 'download'))
  assert.ok(magpieRequest(origin, 'blob:' + origin + '/abc', 'download'))
  assert.ok(magpieRequest(origin, 'about:srcdoc', 'subFrame'))
  assert.ok(magpieRequest(origin, 'data:image/svg+xml,test', 'image'))
  for (const address of ['blob:' + origin + '/abc', 'data:text/html,test', 'about:srcdoc'])
    assert.equal(magpieRequest(origin, address, 'mainFrame'), false)
})

test('external browser confirmation accepts HTTPS sign-in links without exposing the management key', () => {
  const login = 'https://login.example.org/auth?redirect_uri=http%3A%2F%2Flocalhost%3A5000&state=example'
  assert.equal(magpieExternal(login, key)?.href, login)
  for (const address of [link, 'file:///tmp/test', 'magpie://import', 'javascript:void(0)', 'http://example.org',
      'https://user:password@example.org', 'https://127.0.0.1:3430', 'https://localhost/', 'https://[::1]/',
      'https://test.localhost./', 'https://[::ffff:127.0.0.1]/', 'https://192.168.0.1/',
      'https://example.org/?k=other', 'https://example.org/#' + key, 'https://example.org/' + key.replace('e', '%65')])
    assert.equal(magpieExternal(address, key), undefined)
})

const gateway = 'http://127.0.0.1:53420'
const id = 'abcdefghijklmnopqrstuvwxyz'

test('only the confirmed gateway chat page and artifact pages open as local browser links', () => {
  for (const path of ['/deepseek-chat/', '/a/' + id + '/', '/a/' + id + '@17/', '/a/' + id + '/#install',
      '/a/' + '2'.repeat(26) + '@1/#install']) {
    const address = gateway + path
    assert.equal(magpieExternal(address, key, gateway)?.href, address)
    assert.equal(magpieExternal(address, key), undefined)
    assert.equal(magpieExternal(address, key, origin), undefined)
    for (const type of ['mainFrame', 'subFrame', 'xhr', 'download'])
      assert.equal(magpieRequest(origin, address, type), false)
  }
  assert.equal(magpieExternal(gateway + '/a/' + id + '/', id, gateway), undefined)
})

test('local browser links require exact loopback host, port, path, ID, version and fragment', () => {
  for (const host of [origin, 'http://127.0.0.1:5342', 'http://localhost:53420', 'http://127.1:53420',
      'http://user@127.0.0.1:53420', gateway + '@example.org', 'http://[::1]:53420',
      'https://127.0.0.1:53420', 'http://example.org:53420'])
    assert.equal(magpieExternal(host + '/deepseek-chat/', key, gateway), undefined)
  for (const untrusted of ['http://localhost:53420', 'http://127.0.0.1:0', 'http://127.0.0.1:65536',
      'http://example.org', gateway + '/prefix', gateway + '/'])
    assert.equal(magpieExternal(untrusted + '/deepseek-chat/', key, untrusted), undefined)
  for (const path of ['/', '/v1/models', '/deepseek-chat', '/deepseek-chat/?', '/deepseek-chat/?p=1',
      '/deepseek-chat/#install', '/deepseek-chat/extra', '/other/../deepseek-chat/', '/a/' + id + '/?k=value',
      '/a/' + id + '/#other', '/a/' + id + '/#install?next', '/a/' + id + '/?p=1', '/a/' + id + '/file.html',
      '/a/' + id + '@0/', '/a/' + id + '@01/', '/a/' + id + '@-1/', '/a/' + id + '%401/', '/a/' + id,
      '/a/' + id.slice(1) + '/', '/a/' + id.toUpperCase() + '/', '/a/' + id.replace('a', '8') + '/'])
    assert.equal(magpieExternal(gateway + path, key, gateway), undefined, path)
})
