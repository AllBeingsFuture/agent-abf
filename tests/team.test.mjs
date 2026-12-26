import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../build/engine.js'
import { assignment, outgoing, teamResults } from '../build/team.js'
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

test('verification shortens only confirmed long reports, preserves corrections and keeps the source intact', () => {
  const original = { from: 2, status: 'sent', text: 'Start ' + 'x'.repeat(1200) + 'Detailed evidence' + 'y'.repeat(1200) + ' End' }
  const correction = { from: 2, status: 'queued', text: 'Correction\n\nkept\n\nkept\n\nLatest result' }
  const lead = { id: 'root', teamReports: [original, { ...correction }, correction] }
  const state = { tasks: [lead, { parent: lead.id, seq: 2 }] }
  const before = structuredClone(lead.teamReports)
  const replay = teamResults(state, lead, new WeakSet([original]))[0].report
  assert.match(replay, /^Start .*End/s)
  assert.doesNotMatch(replay, /Detailed evidence/)
  assert.ok(replay.endsWith(correction.text))
  assert.equal(replay.split('Latest result').length, 2)
  assert.match(teamResults(state, lead)[0].report, /Detailed evidence/)
  assert.deepEqual(lead.teamReports, before)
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

test('Auto chat answers directly, confirms later delegation and wakes on user updates while waiting', async ctx => {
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
  const id = await e.command('chat', { auto: true, manual: true, agent: 'codex', text: 'hello' })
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
  await e.command('send', { id, text: 'progress?' })
  await wait(() => lead.phase === 'team' && calls.at(-1).endsWith('progress?'))
  assert.equal(child.phase, 'running')
  resolve()
  await wait(() => lead.phase === 'review')
  assert.equal(lead.messages.at(-1).text, 'checked')
  assert.ok(calls.at(-1).includes('"report":"ready"'))
  assert.match(calls[0], /Proactive multi-agent delegation is active/)
  assert.doesNotMatch(calls.join('\n'), /separate workspace|share this folder|own workspace|inspect relevant project files/)
  await e.command('send', { id, text: 'thanks' })
  await wait(() => lead.phase === 'review')
  assert.equal(lead.messages.at(-1).text, 'direct')
  assert.equal(e.state.tasks.length, 2)
})

async function dispatchFixture(ctx) {
  const dir = mkdtempSync(join(tmpdir(), 'abf-dispatch-'))
  const e = new Engine(dir, dir, process.execPath, () => {})
  e.maxWorkers = 6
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

test('Auto forwards all three reports while the lead works and verifies them even when live delivery fails', async ctx => {
  const { e } = await dispatchFixture(ctx)
  const working = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const live = [], checks = [], assignments = []
  let dispatch
  const tasks = ['Drafts', 'Queue', 'Archive'].map(title => ({ title, brief: title, agent: 'codex' }))
  e.connect = async task => {
    task.controls = [{ kind: 'reasoning', key: 'effort', value: 'ultra', options: [] }]
    return {
      supportsSteering: true,
      steer: async text => {
        live.push(text)
        if (live.length === 1) throw Error('steering unavailable')
        return true
      },
      send: async text => {
        let reply
        if (task.parent) {
          assignments.push(text)
          await working.promise
          reply = 'Finding for ' + task.title
        } else if (task.auto.verifying) {
          checks.push(text)
          reply = 'Checked all three'
        } else if (text.endsWith('Work in parallel')) {
          working.resolve()
          await finish.promise
          reply = 'Progress'
        } else {
          dispatch = text
          const token = text.match(/ABF_AUTO_[a-f0-9-]+/)[0]
          reply = token + ' ' + JSON.stringify({ tasks, work: 'Work in parallel' })
        }
        task.messages.push({ role: 'agent', text: reply })
      },
    }
  }
  const id = await e.command('chat', { auto: true, manual: true, agent: 'codex', text: 'Review' })
  const lead = e.task(id)
  await wait(() => lead.phase === 'plan')
  await e.command('launch', { id })
  await wait(() => e.state.tasks.filter(t => t.parent === id && t.phase === 'review').length === 3)
  const beforeCheck = lead.teamReports.map(r => r.status)
  finish.resolve()
  await wait(() => !e.jobs.size)
  assert.equal(lead.phase, 'review', lead.error)
  assert.match(dispatch, /Proactively delegate/)
  assert.deepEqual(beforeCheck, ['queued', 'sent', 'sent'])
  assert.equal(checks.length, 1)
  for (const { title } of tasks) {
    assert.equal(live.join('\n').split('Finding for ' + title).length, 2)
    assert.equal(checks[0].split('Finding for ' + title).length, 2)
  }
  assert.equal(lead.teamLog.length, 0)
  assert.equal(lead.teamReports.filter(r => r.status === 'sent').length, 3)
  assert.deepEqual(lead.messages.filter(m => m.role === 'user').map(m => m.text), ['Review'])
  assert.ok(assignments.every(text => text.includes('AG-1') && text.includes('automatically')))
})

test('auto assesses a fast worker, follows up and closes it while another worker is still running', async ctx => {
  const { e, create } = await dispatchFixture(ctx)
  const slow = Promise.withResolvers()
  ctx.after(() => slow.resolve())
  const tasks = ['Fast', 'Slow'].map(title => ({ title, agent: 'codex', brief: title }))
  const calls = [], reviews = [], checks = []
  e.connect = async t => ({ send: async text => {
    const token = text.match(/ABF-[a-f0-9-]+/)?.[0]
    let reply
    if (t.title === 'Slow') {
      await slow.promise
      reply = 'Slow finished'
    } else if (t.title === 'Fast') {
      calls.push(text)
      reply = calls.length === 1 ? 'Missing case' : 'Case covered'
    } else if (t.auto.verifying) {
      checks.push(text)
      reply = 'All checked'
    } else if (text.endsWith('Resume Fast')) {
      reply = token + ' {"action":"followup_task","to":2,"text":"Verify once more"}'
    } else if (text.endsWith('Start')) {
      reply = text.match(/ABF_AUTO_[a-f0-9-]+/)[0] + ' ' + JSON.stringify({ tasks })
    } else {
      reviews.push(text)
      reply = reviews.length === 1
        ? token + ' {"action":"send_message","to":2,"text":"Use existing fixture"}\n' +
          token + ' {"action":"followup_task","to":2,"text":"Cover the missing case"}'
        : token + ' {"action":"stop_agent","to":2}'
    }
    t.messages.push({ role: 'agent', text: reply })
  } })
  const id = await create({ auto: true, text: 'Start' })
  const fast = () => e.state.tasks.find(t => t.title === 'Fast')
  await wait(() => fast()?.teamStatus === 'closed')
  assert.equal(e.state.tasks.find(t => t.title === 'Slow').phase, 'running')
  assert.equal(checks.length, 0)
  assert.equal(reviews.length, 2)
  assert.match(reviews[0], /Missing case/)
  assert.match(reviews[1], /Case covered/)
  assert.equal(calls.length, 2)
  assert.match(calls[1], /Use existing fixture[\s\S]*Cover the missing case/)
  assert.equal(e.slots(e.task(id)), 5)
  slow.resolve()
  await wait(() => !e.jobs.size)
  assert.equal(checks.length, 1)
  assert.match(checks[0], /Case covered/)
  assert.match(checks[0], /Slow finished/)
  const original = fast().id
  await e.command('send', { id, text: 'Resume Fast' })
  await wait(() => !e.jobs.size)
  assert.equal(fast().id, original)
  assert.equal(fast().teamStatus, undefined)
  assert.equal(calls.length, 3)
  assert.match(calls[2], /Verify once more/)
  assert.equal(e.slots(e.task(id)), 4)
  assert.equal(checks.length, 2)
})

test('a full auto team can receive scoped follow-ups from the lead without allocating new slots', async ctx => {
  const { e, create } = await dispatchFixture(ctx)
  const tasks = Array.from('ABCDEF', title => ({ title, agent: 'codex', brief: 'Review ' + title }))
  const routed = [], verifications = []
  let followUp
  e.connect = async t => ({ send: async text => {
    let reply
    if (t.parent) {
      if (text.endsWith('Review ' + t.title)) reply = 'Finding ' + t.title
      else {
        routed.push(t.seq)
        reply = 'Repaired ' + t.title
      }
    } else if (t.auto.verifying) {
      verifications.push(text)
      reply = 'Verified'
    } else if (text.endsWith('Start')) {
      reply = text.match(/ABF_AUTO_[a-f0-9-]+/)[0] + ' ' + JSON.stringify({ tasks })
    } else {
      followUp = text
      const token = text.match(/ABF-[a-f0-9-]+/)?.[0]
      reply = [2, 3, 4, 5, 6].map(to => token + ' ' + JSON.stringify({ to, text: 'Fix ' + to })).join('\n')
    }
    t.messages.push({ role: 'agent', text: reply })
  } })
  const id = await create({ auto: true, text: 'Start' })
  await wait(() => !e.jobs.size)
  await e.command('send', { id, text: '只修复 A 到 E 的问题' })
  await wait(() => !e.jobs.size)
  assert.match(followUp, /Finding E/)
  assert.doesNotMatch(followUp, /By default answer or complete the work yourself/)
  assert.deepEqual(routed.sort(), [2, 3, 4, 5, 6])
  assert.equal(e.state.tasks.length, 7)
  assert.equal(verifications.length, 2)
  assert.match(verifications[1], /Repaired E/)
  assert.equal(e.task(id).phase, 'review')
})

test('team summaries keep the report across a message-only follow-up and exclude peer messages', async ctx => {
  const { e, create } = await dispatchFixture(ctx)
  const template = ['A', 'B'].map(title => ({ title, agent: 'codex', brief: title }))
  let summary
  e.connect = async task => ({ send: async text => {
    const token = text.match(/ABF-[a-f0-9-]+/)?.[0]
    const first = task.pending === task.messages[0].text
    let reply = 'Done'
    if (task.title === 'A') reply = first
      ? 'Original audit findings'
      : token + ' {"to":3,"text":"peer only"}'
    else if (task.title === 'B' && first) {
      task.messages.push({ role: 'agent', text: 'Second report' })
      reply = token + ' {"to":2,"text":"check"}'
    } else if (!task.parent) summary = text
    task.messages.push({ role: 'agent', text: reply })
  } })
  const id = await create({ text: 'Review', template })
  await wait(() => !e.jobs.size)
  assert.equal(e.task(id).phase, 'done')
  assert.match(summary, /Original audit findings/)
  assert.match(summary, /Second report/)
  assert.doesNotMatch(summary, /已处理协作请求|peer only|ABF-/)
})

test('a full team log cannot drop a lead-directed result or turn an empty answer into a report', async ctx => {
  const { e, create } = await dispatchFixture(ctx)
  const template = ['A', 'B'].map(title => ({ title, agent: 'codex', brief: title }))
  let summary
  e.connect = async task => ({ send: async text => {
    if (task.title === 'B') return
    if (!task.parent) {
      summary = text
      task.messages.push({ role: 'agent', text: 'Summary' })
      return
    }
    const lead = e.task(task.parent)
    lead.teamLog = Array.from({ length: 24 }, () => ({ status: 'sent' }))
    const token = text.match(/ABF-[a-f0-9-]+/)[0]
    task.messages.push({ role: 'agent', text: token + ' {"to":1,"text":"Final finding"}' })
  } })
  const id = await create({ text: 'Review', template })
  await wait(() => !e.jobs.size)
  assert.equal(e.task(id).teamLog.length, 24)
  assert.deepEqual(e.task(id).teamReports, [{ from: 2, text: 'Final finding', status: 'sent' }])
  assert.match(summary, /Final finding/)
  assert.match(summary, /No report provided/)
  assert.doesNotMatch(summary, /ABF-|已处理协作请求/)
})

test('a failed parallel lead retains queued and late reports for resumed verification', async ctx => {
  const { e } = await dispatchFixture(ctx)
  const fail = Promise.withResolvers(), late = Promise.withResolvers()
  const tasks = ['Early', 'Late'].map(title => ({ title, brief: title, agent: 'codex' }))
  let verified
  e.connect = async task => ({ send: async text => {
    let reply
    if (task.parent) {
      if (task.title === 'Late') await late.promise
      reply = 'Report ' + task.title
    } else if (task.auto.verifying) {
      verified = text
      reply = 'Summary'
    } else if (text.endsWith('parallel work')) {
      await fail.promise
      throw Error('temporary failure')
    } else if (!task.teamLog) {
      reply = text.match(/ABF_AUTO_[a-f0-9-]+/)[0] + ' ' + JSON.stringify({ tasks, work: 'parallel work' })
    } else reply = 'Resuming'
    task.messages.push({ role: 'agent', text: reply })
  } })
  const id = await e.command('chat', { auto: true, manual: true, agent: 'codex', text: 'review' })
  const lead = e.task(id)
  await wait(() => lead.phase === 'plan')
  await e.command('launch', { id })
  await wait(() => lead.teamReports?.length === 1)
  fail.resolve()
  await wait(() => lead.phase === 'failed')
  late.resolve()
  await wait(() => !e.jobs.size)
  assert.deepEqual(lead.teamReports.map(r => r.status), ['queued', 'queued'])
  await e.command('send', { id, text: 'continue' })
  await wait(() => !e.jobs.size)
  assert.equal(lead.phase, 'review')
  assert.match(verified, /Report Early/)
  assert.match(verified, /Report Late/)
})

test('stopping a team cancels pending reports without claiming delivery on a later user turn', async ctx => {
  const { e, create } = await dispatchFixture(ctx)
  const template = ['A', 'B'].map(title => ({ title, agent: 'codex', brief: title }))
  const blocked = Promise.withResolvers()
  const calls = []
  e.connect = async task => ({ send: async text => {
    calls.push(text)
    if (task.title === 'B') await blocked.promise
    task.messages.push({ role: 'agent', text: 'Audit ' + task.title })
  } })
  const id = await create({ text: 'Review', template })
  const lead = e.task(id)
  await wait(() => lead.teamReports?.length === 1)
  await e.command('stop', { id }, true)
  blocked.resolve()
  await wait(() => !e.jobs.size)
  await e.command('send', { id, text: 'New request' })
  await wait(() => !e.jobs.size)
  assert.deepEqual(lead.teamReports, [{ from: 2, text: 'Audit A', status: 'cancelled' }])
  assert.doesNotMatch(calls.at(-1), /Audit A/)
  assert.doesNotMatch(calls.at(-1), /ABF-/)
})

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
  assert.equal(worker.text.split(text.slice(0, 4000)).length, plan[0].brief.split(text.slice(0, 4000)).length)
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
  const members = e.state.tasks.filter(t => t.parent === id)
  const other = await e.command('create', { project, agent: 'codex' })
  await e.command('session', { id: members[0].id, action: 'archive' })
  assert.ok(!e.task(id).archived && members.slice(1).every(t => !t.archived))
  await e.command('session', { id: members[1].id, action: 'pin' })
  await e.command('session', { id, action: 'archive' })
  assert.ok([e.task(id), ...members].every(t => t.archived && t.archivedAt && !t.pinned))
  assert.ok(!e.task(other).archived)
})
