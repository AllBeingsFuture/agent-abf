import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as delay } from 'node:timers/promises'
import { git, deliver } from '../build/git.js'
import { Engine } from '../build/engine.js'
import { routeFeedback } from '../build/automation.js'
import { github, prepareGitHubTask } from '../build/github.js'

const repo = 'org/repo'
const url = 'https://github.com/' + repo
async function fixture(ctx) {
  const root = mkdtempSync(join(tmpdir(), 'abf-github-'))
  const path = join(root, 'repo')
  mkdirSync(path)
  const before = process.env.PATH
  ctx.after(() => {
    process.env.PATH = before
    rmSync(root, { recursive: true, force: true })
  })
  const g = (...args) => git(path, ...args)
  await g('init','-qb','main')
  await g('remote','add','origin',url+'.git')
  const commit = async msg => {
    writeFileSync(join(path, 'value'), msg)
    await g('add', 'value')
    await g('-c','user.name=test','-c','user.email=test@example.org','-c','commit.gpgSign=false','commit','-qm',msg)
    return g('rev-parse','HEAD')
  }
  const base = await commit('local')
  await g('switch','-qc','remote')
  const sha = await commit('github')
  await g('switch','-q','main')
  const project = { path, base:'main' }
  const pr = { number: 42, title: 'Review this', state:'OPEN', url: url+'/pull/42',
    baseRefOid:base, headRefOid:sha, headRefName:'remote', baseRefName:'main', body:'<script>never()</script>',
    statusCheckRollup:{state:'FAILURE',contexts:{totalCount:2,nodes:[
      { name:'build', conclusion:'FAILURE', detailsUrl: url+'/actions/runs/501/job/201' },
      { name:'other', conclusion:'SUCCESS', detailsUrl: 'https://github.com/other/app/actions/runs/601/job/301' },
    ]}},
    reviewThreads:{nodes:[{ id:'T1', isResolved:false, isOutdated:false, path:'value', comments:{nodes:[{body:'fix it'}]} }]},
  }
  const issue = { number: 7, title: 'Bug', state:'OPEN', url:url+'/issues/7', author:{login:'author'} }
  const mock = data => writeFileSync(join(root,'gh'), `#!/usr/bin/env node
    const args = process.argv.slice(2)
    const assert = require('node:assert/strict')
    const pull = ${JSON.stringify(data)}
    const issue = ${JSON.stringify(issue)}
    if (args[0] === 'pr') {
      assert.deepEqual(args.slice(1,5), ['view','42','--repo','github.com/org/repo'])
      console.log(JSON.stringify({ ...pull,statusCheckRollup:pull.statusCheckRollup.contexts.nodes }))
    } else if (args.includes('/repos/org/repo/actions/jobs/201/logs')) {
      console.log('Github token=ghp_shouldnotleak123')
      console.log('job test failed')
    } else if (args.includes('/repos/org/repo/actions/jobs/201')) {
      console.log(JSON.stringify({run_id:501,id:201,conclusion:'failure'}))
    } else if (args.includes('/repos/org/repo/actions/runs/501')) {
      console.log(JSON.stringify({id:501,run_number:15,head_sha:pull.headRefOid}))
    } else {
      assert.deepEqual(args.slice(0,4), ['api','--hostname','github.com','graphql'])
      const query=args.find(a=>a.startsWith('query='))
      assert.ok(query.startsWith('query=query('))
      const search=args.find(a=>a.startsWith('q='))
      if (search) assert.ok(search.startsWith('q=repo:org/repo is:'))
      else assert.ok(args.includes('owner=org') && args.includes('name=repo'))
      const target=query.includes('pullRequest') || search?.includes('is:pr') ? pull : issue
      const rows={total:25,nodes:[target],pageInfo:{hasNextPage:true,endCursor:'Q2F0'}}
      console.log(JSON.stringify({data:{repository:{target,rows},search:rows}}))
    }
  `,{mode:0o755})
  mock(pr)
  process.env.PATH = root + ':' + before
  const request = d => github(project,{repo,kind:'pull',...d})
  const source = {repo, kind:'pull', number:42, url:pr.url, sha}
  return { root, path, base, sha, g, mock, pr, source, project, request }
}

test('startup upgrades saved folders in place without changing tasks, removed projects or existing bases', async ctx => {
  const { root, path, g } = await fixture(ctx)
  const e = new Engine(root, process.cwd(), process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close() })
  const id = await e.command('add', { path })
  const saved = e.project(id)
  Object.assign(saved, { name: 'Custom name', base: '', pinned: true })
  const task = e.create(id, 'codex', 'Old task', 'Keep me')
  Object.assign(task, { phase: 'done', cwd: saved.path })
  const before = structuredClone(task)
  saved.removed = true
  await e.detectRepositories()
  assert.equal(saved.base, '')
  saved.removed = false
  await e.detectRepositories()
  const state = JSON.parse(e.db.prepare('SELECT data FROM state WHERE id=1').get().data)
  assert.deepEqual(state.projects, [{ ...saved, id, name: 'Custom name', pinned: true, base: 'main' }])
  assert.deepEqual(task, before)
  await g('switch', 'remote')
  await e.detectRepositories()
  assert.equal(saved.base, 'main')
})

test('opening GitHub retries detection after Git init and defers the switch during active tasks', async ctx => {
  const { root } = await fixture(ctx)
  const path = join(root, 'folder')
  mkdirSync(path)
  const e = new Engine(root, process.cwd(), process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close() })
  const id = await e.command('add', { path })
  const detect = () => e.command('github', { project: id, action: 'repo' }, true)
  await assert.rejects(detect(), /未检测到 Git/)
  await git(path, 'init', '-qb', 'trunk')
  await git(path, 'remote', 'add', 'origin', url + '.git')
  await assert.rejects(detect(), /首次提交/)
  await git(path, '-c', 'user.name=test', '-c', 'user.email=test@example.org', '-c',
    'commit.gpgSign=false', 'commit', '--allow-empty', '-qm', 'init')
  const task = e.create(id, 'codex', 'Active', 'Working')
  task.phase = 'waiting'
  await assert.rejects(detect(), /任务结束/)
  assert.equal(e.project(id).base, '')
  task.phase = 'done'
  assert.equal(await detect(), repo)
  assert.equal(e.project(id).base, 'trunk')
  assert.equal(e.state.projects.length, 1)
})

test('GitHub pages, search and numbered issue lookup stay on the selected origin', async ctx => {
  const { request } = await fixture(ctx)
  assert.equal(await request({action:'repo'}),repo)
  const list=await request({action:'list',filter:'open'})
  assert.equal(list.total,25)
  assert.equal(list.items[0].ci,'failed')
  assert.equal(list.cursor,'Q2F0')
  assert.equal((await request({action:'list',query:'fix',cursor:list.cursor})).items[0].number,42)
  const issues=await request({action:'list',kind:'issue',query:'#7'})
  assert.equal(issues.items[0].author,'author')
  assert.equal(issues.hasMore,false)
  await assert.rejects(request({action:'list',kind:'issue',filter:'merged'}))
  await assert.rejects(request({action:'list',query:'abc\nxyz'}))
  await assert.rejects(request({action:'url',number:'1; uname'}))
  await assert.rejects(request({action:'list',repo:'org/other'}), /origin/)
  await assert.rejects(request({action:'detail',number:111}))
})

test('PR detail links only same-repo checks and keeps unresolved threads and text inert',async ctx=>{
  const {request,pr,mock}=await fixture(ctx)
  const read=()=>request({action:'detail',number:42})
  const detail=await read()
  assert.equal(detail.pull.feedback,'value · fix it')
  assert.equal(detail.checks[0].jobId,201)
  assert.equal(detail.checks[1].jobId,undefined)
  assert.equal(detail.body,pr.body)
  mock({...pr,url:'https://github.com/another/project/pull/42'})
  await assert.rejects(read(),/来源/)
})

test('manual PR tracking checks origin, branch and head again on confirmation, and never upgrades a watch', async ctx => {
  const { root, path, project, pr, base, sha, mock } = await fixture(ctx)
  const e = new Engine(root, process.cwd(), process.execPath, () => {})
  ctx.after(() => { e.shutdown(); e.db.close() })
  e.connect = async () => ({ send: async () => {} })
  const projectId = await e.command('add', { path })
  const id = await e.command('create', { project: projectId, text: 'Read the workspace', agent: 'codex', workflow: { autoCI: true } }, true)
  for (let n = 0; n < 240 && e.jobs.size; n++) await delay(20)
  const t = e.task(id)
  const call = (op, data) => e.command(op, { id, ...data }, true)
  const peek = value => call('previewPull', { value })
  const link = preview => call('trackPull', { preview })
  const unlink = () => call('trackPull', { unlink: pr.url })
  assert.equal(t.phase, 'review', t.error)
  const exact = { ...pr, headRefOid: base, headRefName: t.branch, isCrossRepository: false }
  mock(exact)
  for (const invalid of ['#0', 'abc', '-9', 'github.com/org/repo/pull/42', url + '/issues/42',
    url + '/pull/42?x', 'https://github.com/bad/repo/pull/42', 'https://github.com@host/pull/42'])
    await assert.rejects(peek(invalid))
  const preview = await peek('#42')
  assert.equal(t.pr, undefined)
  assert.equal(preview.watch, false)
  await assert.rejects(e.command('trackPull', { id, preview }))
  await assert.rejects(link({ ...preview, title: 'different' }), /变化/)
  mock({ ...exact, headRefOid: sha })
  await assert.rejects(link(preview), /变化/)
  assert.equal((await peek('42')).watch, true)
  mock({ ...exact, isCrossRepository: true })
  const fork = await peek(pr.url)
  assert.equal(fork.watch, true)
  await link(fork)
  assert.equal(t.prTracking, 'watch')
  assert.equal(t.pr.ci, 'failed')
  await assert.rejects(deliver(t, project, 'publish'), /仅跟踪/)
  await assert.rejects(call('publish'), /仅跟踪/)
  mock(exact)
  await call('refresh')
  await routeFeedback(t, () => false)
  assert.equal(t.phase, 'review')
  assert.equal(t.prTracking, 'watch')
  mock({ ...exact, state: 'MERGED' })
  await call('refresh')
  assert.equal(t.pr.state, 'MERGED')
  assert.equal(t.phase, 'review')
  await assert.rejects(call('trackPull', { unlink: pr.url + '0' }), /变化/)
  await unlink()
  assert.equal(t.pr, undefined)
  assert.equal(t.ignoredPull, pr.url)
  await assert.rejects(peek(pr.url), /开放/)
  mock(exact)
  await link(await peek('42'))
  assert.equal(t.prTracking, 'linked')
  assert.equal(t.ignoredPull, undefined)
  assert.equal(t.phase, 'review')
  mock({ ...exact, baseRefName: 'other' })
  await call('refresh')
  assert.equal(t.prTracking, 'watch')
  assert.equal(t.phase, 'review')
  await unlink()
  await git(t.cwd, 'switch', '-qc', 'different')
  await assert.rejects(peek('42'), /工作分支/)
  assert.equal(await git(t.cwd, 'rev-parse', 'HEAD'), base)
  assert.equal(t.messages.length, 1)
})

test('PR and run tasks pin the verified commit before worktree creation, reject stale IDs and preserve local state',async ctx=>{
  const {root,path,project,sha,base,g,source}=await fixture(ctx)
  await assert.rejects(prepareGitHubTask(project,{...source,sha:base}), /变化/)
  await assert.rejects(prepareGitHubTask(project,{...source,url:url+'/pull/2'}))
  const e=new Engine(root,process.cwd(),process.execPath,()=>{})
  ctx.after(()=>{e.shutdown();e.db.close()})
  e.connect=async()=>({send:async()=>{}})
  const id=await e.command('add',{path})
  await e.command('workflow',{project:id,workflow:{autoCI:true,testCommand:'false',codexMode:'agent-full-access'}})
  const start = github=>e.command('create',{project:id,github,text:'Review',agent:'codex'},true)
  await assert.rejects(e.command('create',{project:id,github:source,text:'Review',agent:'codex'}))
  const pr=e.task(await start(source))
  const run=e.task(await start({kind:'run',number:501,repo,url:url+'/actions/runs/501',sha}))
  const issue=e.task(await start({kind:'issue',number:7,repo,url:url+'/issues/7',sha}))
  for(let i=0;i<250 && e.jobs.size;i++) await delay(20)
  for(const task of [pr,run,issue]) {
    assert.equal(task.phase,'review',task.error)
    assert.equal(task.workflow.codexMode,'read-only')
    assert.equal(task.workflow.autoCI,false)
    assert.equal(task.testRun,undefined)
    assert.equal(task.start,task===issue?base:sha)
    assert.equal(readFileSync(join(task.cwd,'value'),'utf8'),task===issue?'local':'github')
  }
  await e.command('refresh',{id:pr.id})
  assert.equal(pr.pr.number,42)
  await assert.rejects(deliver(pr,project,'publish'),/快照/)
  await assert.rejects(deliver(run,project,'merge'),/快照/)
  assert.equal(await g('rev-parse','HEAD'),base)
  assert.equal(await g('status','--porcelain'),'')
})

test('automatic log feedback requires opt-in and a matching run, and dedupes independently of log text', async ctx => {
  const { path, g, request, pr, mock, base } = await fixture(ctx)
  await g('switch','remote')
  const pull = (await request({ action:'detail',number:42 })).pull
  const make = enabled => ({
    project:'p', branch:'remote', base:'main', cwd:path, role:'worker', phase:'review',
    messages:[], pr:pull, workflow:{ autoCI:true, autoCILogs:enabled, maxFixes:2 },
  })
  const noLog = make(false)
  await routeFeedback(noLog,()=>false)
  assert.doesNotMatch(noLog.pending,/job test failed/)
  const opted = make(true)
  await routeFeedback(opted,()=>false)
  assert.match(opted.pending,/job test failed/)
  assert.doesNotMatch(opted.pending,/shouldnotleak/)
  mock({ ...pr, headRefOid: base })
  opted.phase='review'
  await routeFeedback(opted,()=>false)
  assert.equal(opted.fixCount,1)
  const stale = make(true)
  await routeFeedback(stale,()=>false)
  assert.doesNotMatch(stale.pending,/job test failed/)
})

test('transient GitHub read failures retry once, permission failures never retry', async ctx => {
  const { root, request } = await fixture(ctx)
  const attempts = join(root,'attempts')
  for (const [status, count] of [[503,2],[403,1]]) {
    writeFileSync(attempts,'')
    writeFileSync(join(root,'gh'), '#!/bin/sh\nprintf x >> "' + attempts + '"\necho "HTTP ' + status + '" >&2\nexit 1\n',{mode:0o755})
    await assert.rejects(request({action:'list',kind:'issue'}))
    assert.equal(readFileSync(attempts,'utf8').length,count)
  }
})
