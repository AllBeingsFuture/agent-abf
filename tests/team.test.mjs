import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Engine } from '../build/engine.js'
import { outgoing } from '../build/team.js'
async function wait(check) {
  for (let i=0;i<200;i++) {
    if (check()) return
    await new Promise(r=>setTimeout(r,10))
  }
  assert.fail(String(check))
}
for (const chat of [false,true]) test('team routing and active leader ' + (chat?'chat':'folder'), async ctx=>{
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
    else if(t.coordinating && text.endsWith('coordinate'))
      reply='forwarded\n'+token+' {"to":2,"text":"change color"}'
    else if(t.title==='A' && t.pending==='A') {
      await blocked
      reply='sent\n'+token+' {"to":3,"text":"check layout"}'
    }
    t.messages.push({role:'agent',text:reply})
  }})
  const project=chat?'chat':await e.command('add',{path})
  const id=await e.command(chat?'chat':'create',{project,agent:'codex',text:'root',team:true,manual:true})
  const lead=e.task(id)
  await wait(()=>lead.phase==='plan')
  await e.command('launch',{id})
  const first=e.state.tasks.find(t=>t.title==='A')
  await wait(()=>calls.some(([title])=>title==='A'))
  await e.command('send',{id,text:'coordinate'})
  await wait(()=>lead.phase==='team' && lead.teamLog.length===1)
  assert.equal(first.phase,'running')
  assert.notEqual(lead.cwd,first.cwd)
  await wait(()=>calls.some(([title])=>title==='B'))
  await e.command('teamAdd',{id,agent:'claude',text:'C'})
  release()
  await wait(()=>lead.phase==='done')
  assert.ok(calls.some(([title,text])=>title==='B'&&text.endsWith('check layout')))
  assert.ok(calls.some(([title,text])=>title==='A'&&text.endsWith('change color')))
  assert.ok(calls.some(([title])=>title==='C'))
  assert.deepEqual(lead.teamLog.map(m=>m.status),['sent','sent'])
  await assert.rejects(e.command('teamAdd',{id,agent:'codex',text:'late'}))
})
test('only exact per-turn envelopes at end of reply are routed',()=>{
  assert.equal(outgoing('old {"to":3,"text":"x"}','new').messages.length,0)
  assert.equal(outgoing('new {"to":3,"text":"x"}\nother','new').messages.length,0)
})
