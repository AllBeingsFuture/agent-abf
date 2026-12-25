import test from 'node:test'
import assert from 'node:assert/strict'
import { MobileAPI } from '../build/mobile/api.js'
import { DatabaseSync } from 'node:sqlite'
import { Attachments } from '../build/attachments.js'

const preview = 'data:image/jpeg;base64,/9j/AA=='
const photo = Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(150000, 42)])
function setup(ctx) {
  const db = new DatabaseSync(':memory:')
  ctx.after(() => db.close())
  const attachments = new Attachments(db)
  const task = {id:'t',project:'p',title:'Images',seq:1,updated:1,agent:'codex',role:'worker',phase:'review',
    workflow:{codexMode:'workspace-write'},messages:[],questions:[]}
  const calls = []
  const engine = {state:{projects:[{id:'p',name:'Project'}],tasks:[task]},mobileBusy:()=>false,
    command:async (...args) => {
      calls.push(args)
      const [op, request] = args
      return op === 'messageImage' ? attachments.get(request.id, request.imageId) : 'created'
    }}
  const api = new MobileAPI(engine,{grants:{p:'control'},limit:'agent-full-access'})
  const call = (op,args,id=crypto.randomUUID()) => api.handle({type:'request',op,args,id})
  const chunk = (uploadId, offset, scope={taskId:'t'}) => ({...scope,uploadId,total:photo.length,offset,preview,
    data:photo.subarray(offset,Math.min(offset+65536,photo.length)).toString('base64')})
  async function upload(id, scope={taskId:'t'}) {
    for (let offset=0;offset<photo.length;offset+=65536) {
      const response = await call('image.upload',chunk(id,offset,scope))
      assert.equal(response.ok,true,JSON.stringify(response.error))
    }
  }
  return {task,calls,api,call,chunk,upload,attachments}
}

test('chunked photos reach image-only send/create once, with scoped readback',async ctx=>{
  const {task,calls,call,chunk,upload,api,attachments} = setup(ctx)
  const id=crypto.randomUUID(), first=chunk(id,0)
  assert.equal((await call('image.upload',first)).data.nextOffset,65536)
  assert.equal((await call('image.upload',first)).data.nextOffset,65536)
  await upload(id)
  const requestId=crypto.randomUUID(), args={taskId:'t',text:'',imageIds:[id]}
  assert.equal((await call('task.send',args,requestId)).ok,true)
  assert.equal((await call('task.send',args,requestId)).ok,true)
  assert.equal(calls.filter(([op])=>op==='send').length,1)
  const sent=calls.find(([op])=>op==='send')[1]
  assert.equal(sent.text,'')
  assert.deepEqual(Buffer.from(sent.images[0].data,'base64'),photo)
  assert.equal(sent.images[0].preview,preview)
  assert.equal((await call('task.send',args)).error.code,'invalid_request')

  const created=crypto.randomUUID()
  await upload(created,{projectId:'p'})
  assert.equal((await call('task.create',{projectId:'p',text:'',imageIds:[created]})).ok,true)
  assert.equal(calls.find(([op])=>op==='create')[1].images.length,1)

  const [{id:stored}]=attachments.store(task.id,sent.images)
  task.messages.push({role:'user',text:'Photo',images:[{id:stored,preview}]})
  assert.deepEqual(api.liveDetail('t').messages[0].images,[{id:stored,preview}])
  api.policy.grants.p='view'
  const received=[]
  for(let offset=0;offset<photo.length;) {
    const response=await call('image.get',{taskId:'t',imageId:stored,offset})
    assert.equal(response.ok,true)
    const part=Buffer.from(response.data.data,'base64')
    received.push(part); offset+=part.length
  }
  assert.deepEqual(Buffer.concat(received),photo)
  assert.equal(calls.filter(([op])=>op==='messageImage').length,1)
  assert.equal((await call('image.get',{taskId:'t',imageId:crypto.randomUUID(),offset:0})).error.code,'not_found')
  delete api.policy.grants.p
  assert.equal((await call('image.get',{taskId:'t',imageId:stored,offset:0})).error.code,'not_found')
})

test('photo upload rejects gaps, changed retries, invalid scope, revoked control and incomplete sends',async ctx=>{
  const {api,call,chunk,upload}=setup(ctx)
  const id=crypto.randomUUID()
  assert.equal((await call('image.upload',chunk(id,65536))).error.code,'invalid_request')
  assert.equal((await call('image.upload',chunk(id,0))).ok,true)
  assert.equal((await call('image.upload',{...chunk(id,0),data:Buffer.alloc(65536,1).toString('base64')})).error.code,'invalid_request')
  assert.equal((await call('image.upload',{...chunk(id,65536),projectId:'p'})).error.code,'invalid_request')
  assert.equal((await call('task.send',{taskId:'t',text:'',imageIds:[id]})).error.code,'invalid_request')
  await upload(id)
  assert.equal((await call('task.create',{projectId:'p',text:'',imageIds:[id]})).error.code,'invalid_request')
  api.policy.grants.p='view'
  assert.equal((await call('image.upload',chunk(id,0))).error.code,'forbidden')
  assert.equal((await call('task.send',{taskId:'t',text:'',imageIds:[id]})).error.code,'forbidden')
  api.policy.grants.p='control'
  assert.equal((await call('image.upload',{...chunk(crypto.randomUUID(),0),total:7*1024*1024})).error.code,'invalid_request')
  assert.equal((await call('image.upload',{...chunk(crypto.randomUUID(),0),data:'invalid base64'})).error.code,'invalid_request')
  assert.equal((await call('image.upload',{...chunk(crypto.randomUUID(),0),data:photo.subarray(0,65537).toString('base64')})).error.code,'invalid_request')
  api.clearTransfers()
  assert.equal((await call('task.send',{taskId:'t',text:'',imageIds:[id]})).error.code,'invalid_request')
})
