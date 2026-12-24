import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../build/engine.js'
import { assignment, outgoing } from '../build/team.js'
async function wait(check) {
  for (let i=0;i<200;i++) {
    if (check()) return
    await new Promise(r=>setTimeout(r,10))
  }
  assert.fail(String(check))
}
test('team routing and active leader in a project folder', async ctx=>{
  const dir=mkdtempSync(join(tmpdir(),'abf-team-'))
  const path=join(dir,'folder')
  mkdirSync(path)
  const e=new Engine(dir,process.cwd(),process.execPath,()=>{})
  ctx.after(()=>{e.shutdown();e.db.close();rmSync(dir,{recursive:true,force:true})})
  let release
  const blocked=new Promise(r=>{release=r})
  const calls=[]
  e.connect=async t=>({send:async text=>{
    calls.push([t.title,text])
    let reply='ok'
    const token=text.match(/ABF-[0-9a-f-]+/)?.[0]
    if(t.role==='lead' && !t.coordinating && !t.summary)
      reply=JSON.stringify({tasks:['A','B'].map(title=>({title,brief:title,agent:'codex'}))})
    else if(t.title==='B' && t.pending==='B')
      reply='sent\n'+token+' {"to":1,"text":"coordinate"}'
    else if(t.coordinating && text.endsWith('coordinate'))
      reply='forwarded\n'+token+' {"to":2,"text":"change color"}'
    else if(t.title==='A' && t.pending==='A') {
      await blocked
      reply='sent\n'+token+' {"to":3,"text":"check layout"}'
    }
    t.messages.push({role:'agent',text:reply})
  }})
  const project=await e.command('add',{path})
  const id=await e.command('create',{project,agent:'codex',text:'root',team:true,manual:true})
  const lead=e.task(id)
  await wait(()=>lead.phase==='plan')
  await e.command('launch',{id})
  const first=e.state.tasks.find(t=>t.title==='A')
  await wait(()=>calls.some(([title])=>title==='A'))
  await assert.rejects(e.command('send',{id,text:'coordinate'}), /正在执行/)
  assert.equal(first.phase,'running')
  await wait(()=>lead.phase==='team' && lead.teamLog.length===2)
  assert.notEqual(lead.cwd,first.cwd)
  await wait(()=>calls.some(([title])=>title==='B'))
  await e.command('teamAdd',{id,agent:'claude',text:'C'})
  release()
  await wait(()=>lead.phase==='done')
  assert.ok(calls.some(([title,text])=>title==='B'&&text.endsWith('check layout')))
  assert.ok(calls.some(([title])=>title==='C'))
  assert.ok(calls.some(([title,text])=>title==='A'&&text.endsWith('change color')))
  assert.deepEqual(lead.teamLog.map(m=>m.status),['sent','sent','sent'])
  await assert.rejects(e.command('teamAdd',{id,agent:'codex',text:'late'}))
})
test('only exact per-turn envelopes at end of reply are routed',()=>{
  assert.equal(outgoing('old {"to":3,"text":"x"}','new').messages.length,0)
  assert.equal(outgoing('new {"to":3,"text":"x"}\nother','new').messages.length,0)
})

test('Auto only accepts a current, final and valid assignment for a permitted agent', () => {
  const agents = [{ id: 'codex' }]
  const data = JSON.stringify({ tasks: [{ title: 'UI', brief: 'Fix', agent: 'codex' }] })
  for (const reply of [data, 'old ' + data, 'now ' + data + '\nnext', 'example now ' + data])
    assert.equal(assignment(reply, 'now', agents), undefined)
  assert.throws(() => assignment('now ' + data, 'now', []))
  assert.throws(() => assignment('now ' + data + ' text', 'now', agents))
  assert.throws(() => assignment('now {"tasks":[]}', 'now', agents))
  assert.equal(assignment('ok\nnow ' + data, 'now', agents).body, 'ok')
})

test('Auto chat answers directly, then confirms later delegation and rejects user updates during collaboration', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-auto-chat-'))
  const e = new Engine(dir, process.cwd(), process.execPath, () => {})
  const { promise, resolve } = Promise.withResolvers()
  ctx.after(() => { resolve(); e.shutdown(); e.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const calls = []
  e.connect = async t => ({ send: async text => {
    calls.push(text)
    let reply = 'direct'
    if (t.parent) {
      await promise
      reply = 'ready'
    } else if (t.auto.verifying) reply = 'checked'
    else if (text.endsWith('delegate')) {
      const token = text.match(/ABF_AUTO_[a-f0-9-]+/)?.[0]
      reply = token + ' ' + JSON.stringify({ tasks: [{ title: 'A', agent: 'codex', brief: 'Research' }] })
    }
    t.messages.push({ role: 'agent', text: reply })
  } })
  const id = await e.command('chat', { auto: true, agent: 'codex', text: 'hello' })
  const lead = e.task(id)
  await wait(() => lead.phase === 'review')
  assert.equal(lead.messages.at(-1).text, 'direct')
  await e.command('send', { id, text: 'delegate' })
  await wait(() => lead.phase === 'plan')
  assert.equal(e.state.tasks.length, 1)
  await e.command('launch', { id })
  const child = e.state.tasks.find(t => t.parent === id)
  await wait(() => child.phase === 'running')
  assert.equal(lead.cwd, '')
  assert.equal(child.cwd, '')
  assert.match(e.sessionInstructions(child), /standalone chat/)
  await assert.rejects(e.command('send', { id, text: 'progress?' }), /正在执行/)
  resolve()
  await wait(() => lead.phase === 'review')
  assert.equal(lead.messages.at(-1).text, 'checked')
  assert.doesNotMatch(calls.join('\n'), /separate workspace|share this folder|own workspace|inspect relevant project files/)
  await e.command('send', { id, text: 'thanks' })
  await wait(() => lead.phase === 'review')
  assert.equal(lead.messages.at(-1).text, 'direct')
  assert.equal(e.state.tasks.length, 2)
})

async function dispatchFixture(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-dispatch-'))
  const e = new Engine(dir, dir, process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const project = await e.command('add', { path: dir })
  const steps = [{ title: 'Review', brief: 'Check layout', agent: 'codex' }]
  const calls = []
  e.connect = async task => ({ send: async (text, images) => {
    const planning = task.role === 'lead' && !task.summary
    calls.push({ task, text, images })
    task.messages.push({ role: 'agent', text: planning ? JSON.stringify({ tasks: steps }) : 'ok' })
  } })
  const create = data => e.command('create', { project, team: true, agent: 'codex', ...data })
  return { e, create, calls, steps }
}

test('manual template approval preserves edits and the end of long original requests', async ctx => {
  const { e, create, calls, steps } = await dispatchFixture(ctx)
  const text = 'x'.repeat(23990) + 'Keep this final requirement'
  const id = await create({ text, template: steps, manual: true })
  const plan = structuredClone(e.task(id).steps)
  plan[0].brief = 'Edited\n' + plan[0].brief
  assert.ok(plan[0].brief.endsWith(text))
  await e.command('launch', { id, steps: plan })
  await wait(() => !e.jobs.size)
  const worker = calls.find(c => c.task.parent === id)
  assert.equal(worker.task.pending.length, plan[0].brief.length)
  assert.ok(worker.text.endsWith(plan[0].brief))
  assert.equal(e.task(id).phase, 'done')
})

test('AI-planned teams deliver the original image to workers once, with or without approval', async ctx => {
  const { e, create, calls } = await dispatchFixture(ctx)
  const image = { preview: 'data:image/jpeg;base64,/9j/AA==', data: '/9j/AA==' }
  for (const manual of [false, true]) {
    const id = await create({ text: 'Review', images: [image], manual })
    await wait(() => !e.jobs.size)
    const lead = e.task(id)
    if (manual) {
      assert.equal(lead.phase, 'plan')
      await e.command('launch', { id, steps: lead.steps })
      await wait(() => !e.jobs.size)
    }
    assert.equal(lead.phase, 'done', lead.error)
    assert.deepEqual(calls.map(c => c.images), [[image.data], [image.data], []])
    assert.equal(calls[1].task.parent, id)
    assert.notEqual(calls[1].task.messages[0].images[0].id, lead.messages[0].images[0].id)
    assert.equal(lead.pendingImages, undefined)
    calls.length = 0
  }
})

test('a failed dependency skips downstream assignments and the team can finish and archive', async ctx => {
  const dir = mkdtempSync(join(tmpdir(), 'abf-team-error-'))
  const e = new Engine(dir, dir, process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close(); rmSync(dir, { recursive: true, force: true }) })
  const received = []
  e.connect = async task => ({ send: async text => {
    received.push(task.title)
    if (task.title === 'A') throw Error('local failure')
    if (task.role === 'lead') {
      assert.match(text, /Assignment failed.*local failure/)
      assert.match(text, /前置任务/)
    }
    task.messages.push({ role: 'agent', text: 'finished' })
  } })
  const project = await e.command('add', { path: dir })
  const template = ['A', 'B', 'C', 'D'].map((title, i) => ({
    title, brief: title, agent: 'codex', after: i === 1 || i === 2 ? i : undefined,
  }))
  const id = await e.command('create', { project, text: 'lead', team: true, agent: 'codex', template })
  await wait(() => !e.jobs.size)
  assert.equal(e.task(id).phase, 'done', e.task(id).error)
  assert.deepEqual(received.sort(), ['A', 'D', 'lead'])
  for (const t of e.state.tasks) await e.command('session', { id: t.id, action: 'archive' })
})
