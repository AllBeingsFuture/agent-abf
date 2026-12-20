import assert from 'node:assert/strict'
import test from 'node:test'
import { browserReply } from '../build/browserCompletion.js'
import { forkHistory } from '../build/forks.js'

const marker = '::browser-complete{title="已验证虚拟光标并切歌"}'
const reply = text => ({ role: 'agent', agent: 'codex', text })

test('separates Codex completions from adjacent Markdown, standalone updates and saved history', () => {
  const text = '**验证成功！**\n\n已切歌。'
  const titles = ['已验证虚拟光标并切歌']
  for (const gap of ['', ' ', '\n', '\r\n\r\n'])
    assert.deepEqual(browserReply(reply(marker + gap + text)), { titles, text })
  assert.deepEqual(browserReply({ role: 'agent', text: marker }), { titles, text: '' })
  const second = '::browser-complete{title="Opened \\"A}B\\""}'
  assert.deepEqual(browserReply(reply('First\n' + marker + second + '\nLast')), {
    titles: [...titles, 'Opened "A}B"'], text: 'First\nLast',
  })
})

test('every possible streaming prefix stays out of the reply until the title is complete', () => {
  for (let i = 1; i < marker.length; i++) {
    const partial = marker.slice(0, i)
    assert.deepEqual(browserReply(reply(partial), true), { titles: [], text: '' })
    assert.equal(browserReply(reply('Before\n' + partial), true).text, 'Before')
    assert.equal(browserReply(reply(partial)).text, partial)
  }
  assert.deepEqual(browserReply(reply(marker + 'Body'), true), browserReply(reply(marker + 'Body')))
})

test('never interprets user data, other agents, code examples or malformed syntax', () => {
  for (const input of [
    { role: 'user', text: marker }, { role: 'tool', text: marker }, { role: 'system', text: marker },
    { role: 'agent', agent: 'claude', text: marker },
    ...['See ' + marker, '> ' + marker, '    ' + marker, '`' + marker + '`',
      '````md\n```\n' + marker + '\n````', '~~~\n' + marker + '\n~~~',
      '::other{title="unrelated"}', '::browser-complete{title=""}',
      '::browser-complete{title="oops" extra="value"}', '::browser-complete{title="\\q"}',
    ].map(reply),
  ]) assert.deepEqual(browserReply(input), { text: input.text, titles: [] })
})

test('a fork retains user text and the selected answer without changing source messages or indices', () => {
  const messages = [{ role: 'user', text: marker }, reply(marker), reply(marker + 'Body'), reply('Later')]
  const task = { phase: 'review', agent: 'codex', messages }
  assert.deepEqual(forkHistory(task, 2).map(m => m.text), [marker, 'Body'])
  assert.equal(messages[2].text, marker + 'Body')
})
