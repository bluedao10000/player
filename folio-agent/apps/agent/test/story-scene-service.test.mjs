import {test} from 'node:test'
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {randomUUID} from 'node:crypto'
import {storySceneHandler} from '../src/story-scene-service.ts'

test('scene endpoint authorizes the host and shares a running turn only for identical scoped input', async t=>{
  const token='t'.repeat(32), started=Promise.withResolvers(), done=Promise.withResolvers()
  let calls=0
  const handle=storySceneHandler('/unused',async()=>{ calls++; started.resolve(); await done.promise; return {scene:'returned'} })
  const server=createServer((req,res)=>handle(req,res,token))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const url='http://127.0.0.1:'+server.address().port
  const post=(body,key=token)=>fetch(url,{method:'POST',headers:{Authorization:'Bearer '+key},body:JSON.stringify(body)})
  const body={sessionId:randomUUID(),turnId:randomUUID(),branchId:randomUUID(),version:1,revision:0,work:'work',question:'Continue?',state:{},cards:[]}
  assert.equal((await post(body,'wrong')).status,403)
  assert.equal((await post({...body,branchId:'invalid'})).status,400)
  const first=post(body)
  await started.promise
  const second=post({...body})
  assert.equal((await post({...body,revision:1})).status,409)
  done.resolve()
  for (const response of await Promise.all([first,second])) assert.deepEqual(await response.json(),{scene:'returned'})
  assert.equal(calls,1)
})

test('HTTP scene service carries only a committed branch predecessor through real Pi/SQLite turns, forks and replay', async t => {
  const {mkdtemp,rm}=await import('node:fs/promises')
  const {tmpdir}=await import('node:os')
  const {join}=await import('node:path')
  const {createProvider}=await import('@earendil-works/pi-ai/models')
  const {openaiProvider}=await import('@earendil-works/pi-ai/providers/openai')
  const {createAssistantMessageEventStream}=await import('@earendil-works/pi-ai/utils/event-stream')
  const {runScene}=await import('../src/story-scene-service.ts')
  const {input,plan,draft}=await import('./fixtures/original-scene.mjs')
  const token='p'.repeat(32), dir=await mkdtemp(join(tmpdir(),'folio-scene-lineage-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const model=openaiProvider().getModels().find(row=>row.id==='gpt-4.1-mini')
  let calls=0
  const register=models=>{
    function stream(selected,context) {
      const messages=createAssistantMessageEventStream()
      const last=context.messages.filter(row=>row.role==='user').at(-1).content
      const p=JSON.parse(typeof last==='string' ? last : last.map(part=>part.text).join(''))
      let value
      calls++
      if (p.example?.cast) {
        value=structuredClone(plan)
        value.stateChanges[0].before=p.branch.characters.Mara.location
        value.stateChanges[0].after=value.stateChanges[0].before==='pier' ? 'tower' : 'pier'
        value.relationshipChanges=[]
      } else if (p.actor) {
        value={ranked:p.actor.options.map(option=>({option,possible:true,motive:'guide boats',cost:'risk'})),
          steps:p.beats.map(b=>({beat:b.index,cue:'light',option:p.actor.options[0],action:b.event,reason:'help'})),emotion:'resolved',dialogue:'',knowledgeUsed:[]}
      } else if (p.criteria) value={checks:Object.fromEntries(p.criteria.map(c=>[c,true])),issues:[]}
      else if (p.decisions) value=draft
      else value={events:[],relationships:[],analyses:[]}
      messages.end({role:'assistant',api:selected.api,provider:selected.provider,model:selected.id,timestamp:Date.now(),stopReason:'stop',
        usage:{input:1,output:1,cacheRead:0,cacheWrite:0,totalTokens:2,cost:{input:0,output:0,cacheRead:0,cacheWrite:0,total:0}},
        content:[{type:'text',text:JSON.stringify(value)}]})
      return messages
    }
    models.setProvider(createProvider({id:model.provider,baseUrl:model.baseUrl,models:[model],
      auth:{apiKey:{name:'fixture',resolve:async()=>({auth:{apiKey:'fixture'}})}},api:{stream,streamSimple:stream}}))
    const ref={provider:model.provider,modelId:model.id}
    return {generate:ref,review:ref}
  }
  const handler=storySceneHandler(dir,(path,body,digest)=>runScene(path,body,digest,register))
  const server=createServer((req,res)=>handler(req,res,token))
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise(resolve=>server.close(resolve)))
  const post=body=>fetch('http://127.0.0.1:'+server.address().port,{method:'POST',headers:{Authorization:'Bearer '+token},body:JSON.stringify(body)})
  const branch=randomUUID()
  const body={sessionId:randomUUID(),turnId:randomUUID(),branchId:branch,revision:0,work:input.work,question:input.question,version:1,state:input.state,cards:input.cards}
  const first=await post(body)
  assert.equal(first.status,200)
  const previous=(await first.json()).understanding
  assert.equal(previous.revision,1)
  const next={...body,turnId:randomUUID(),revision:1,previousUnderstanding:previous,state:{...structuredClone(input.state),world:{tide:'high'}}}
  const second=await post(next)
  assert.equal(second.status,200)
  const result=await second.json()
  assert.equal(result.understanding.revision,2)
  assert.equal(result.understanding.parentSnapshotId,previous.snapshotId)
  assert.ok(result.understanding.findings.some(row=>row.kind==='user_generated'&&row.value?.key==='tide'))
  const beforeReplay=calls
  assert.deepEqual(await (await post(next)).json(),result)
  assert.equal(calls,beforeReplay)
  const fork={...next,turnId:randomUUID(),branchId:randomUUID(),revision:0}
  const denied=await post(fork)
  assert.equal(denied.status,422)
  const inherited=await post({...fork,turnId:randomUUID(),understandingAncestorId:branch})
  assert.equal(inherited.status,200)
  const child=(await inherited.json()).understanding
  assert.equal(child.parentSnapshotId,previous.snapshotId)
  assert.equal(child.branchId,fork.branchId)
  assert.ok(child.findings.filter(row=>row.kind==='user_generated').every(row=>row.citations.every(ref=>ref.id.startsWith('branch/'+fork.branchId+'/'))))
})

test('a changed candidate, reviewer policy, or unbound historical conversation receives a separate durable stage', async () => {
  const {bindScenePhase}=await import('../src/story-scene-service.ts')
  const {understandingDigest}=await import('../src/story-work-understanding.ts')
  const state={}
  const stage='original-canon-review'
  const receipt=(text,instructions)=>understandingDigest([instructions,'verifier',{scene:text}])
  const first=receipt('Draft A','check')
  assert.equal(bindScenePhase(state,stage,first),stage)
  assert.equal(bindScenePhase(state,stage,first),stage)
  const changed=bindScenePhase(state,stage,receipt('Draft B','check'))
  assert.notEqual(changed,stage)
  assert.notEqual(bindScenePhase(state,stage,receipt('Draft B','different policy')),changed)
  assert.equal(bindScenePhase(state,stage,receipt('Draft B','check')),changed)
  assert.notEqual(bindScenePhase({wholePhases:{[stage]:1}},stage,first),stage)
})

test('a full scene pool still joins, detects conflict and keeps disconnected work until it settles', async t => {
  const { createAdmission } = await import('../src/admission.ts')
  const { mkdtemp, readdir, rm } = await import('node:fs/promises')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = await mkdtemp(join(tmpdir(), 'folio-scene-admission-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const admission = createAdmission(1, 1)
  const token = 't'.repeat(32)
  const hold = Promise.withResolvers()
  const began = Promise.withResolvers()
  let calls = 0
  const deadlines = []
  const handler = storySceneHandler(dir, async (_dir, _input, _digest, _register, deadline) => {
    deadlines.push(deadline)
    if (++calls === 1) {
      began.resolve()
      return hold.promise
    }
    if (calls === 2) throw new Error('fixture')
    return { ok: true }
  }, admission, 2000)
  const server = createServer((req, res) => handler(req, res, token))
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const endpoint = 'http://127.0.0.1:' + server.address().port
  const body = { sessionId: randomUUID(), turnId: randomUUID(), branchId: randomUUID(), version: 1,
    revision: 0, work: 'work', question: 'Continue?', state: { b: 2, a: 1 }, cards: [] }
  const post = (input, signal) => fetch(endpoint, { method: 'POST', headers: { Authorization: 'Bearer ' + token }, body: JSON.stringify(input), signal })
  const client = new AbortController()
  const first = post(body, client.signal)
  const disconnected = assert.rejects(first, { name: 'AbortError' })
  await began.promise
  const second = post({ ...body, state: { a: 1, b: 2 } })
  const conflict = await post({ ...body, question: 'Different?' })
  assert.equal(conflict.status, 409)
  assert.deepEqual(await conflict.json(), { error: 'scene_conflict' })
  const busy = await post({ ...body, turnId: randomUUID() })
  assert.equal(busy.status, 429)
  assert.equal(busy.headers.get('retry-after'), '2')
  assert.equal(busy.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await busy.json(), { error: 'busy' })
  assert.deepEqual(await readdir(dir), [])
  client.abort()
  await disconnected
  const third = post(body)
  // Keep the shared execution pending until the third request is dispatched.
  assert.equal((await post({ ...body, revision: 1 })).status, 409)
  hold.resolve({ ok: true })
  for (const result of await Promise.all([second, third])) assert.deepEqual(await result.json(), { ok: true })
  assert.equal(calls, 1)
  assert.equal((await post(body)).status, 503)
  assert.equal((await post(body)).status, 200)
  assert.equal(calls, 3)
  assert.equal(new Set(deadlines).size, 3)
  await admission.waitForIdle()
})
