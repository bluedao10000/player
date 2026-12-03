import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import test from 'node:test'
import { createModels } from '@earendil-works/pi-ai/models'
import { contentConfig, officialOpenAIConfig } from '../src/content-config.ts'
import { contentProvider } from '../src/content-provider.ts'
import { openUsage, pendingUsage } from '../src/model-api.ts'

test('direct content resolves dedicated credentials within each configured origin', () => {
  assert.throws(() => contentConfig({}), /DEEPSEEK_API_KEY/)
  const deepseek = {DEEPSEEK_API_KEY:'deepseek-only', OPENAI_API_KEY:'openai-only'}
  assert.equal(contentConfig(deepseek).model, 'deepseek-flash')
  assert.equal(contentConfig(deepseek).base, 'https://api.deepseek.com')
  assert.equal(contentConfig(deepseek).key, 'deepseek-only')
  assert.equal(contentConfig({...deepseek, CONTENT_AI_REVIEW_MODEL:'deepseek-v4-pro'}).reviewModel, 'deepseek-v4-pro')
  assert.throws(() => contentConfig({CONTENT_AI_PROVIDER:'deepseek', CONTENT_AI_API_KEY:'old-key',OPENAI_API_KEY:'old-fallback'}), /DEEPSEEK_API_KEY/)
  assert.throws(() => contentConfig({...deepseek, CONTENT_AI_PROVIDER:'deepseek', CONTENT_AI_BASE_URL:'https://another.example/v1'}), /不匹配/)
  assert.throws(() => contentConfig({...deepseek, CONTENT_AI_BASE_URL:'https://another.example/v1'}), /CONTENT_AI_API_KEY/)
  assert.throws(() => contentConfig({...deepseek, CONTENT_AI_PROVIDER:'deepseek',CONTENT_AI_PROTOCOL:'responses'}), /PROTOCOL/)
  const legacy = {CONTENT_AI_BASE_URL:'https://api.deepseek.com/v1',CONTENT_AI_API_KEY:'bound-to-deepseek',
    CONTENT_AI_MODEL:'deepseek-chat',CONTENT_AI_PROTOCOL:'chat-completions'}
  assert.deepEqual([contentConfig(legacy).provider,contentConfig(legacy).key,contentConfig(legacy).base],
    ['openai','bound-to-deepseek','https://api.deepseek.com/v1'])
  assert.throws(() => contentConfig({...legacy, CONTENT_AI_PROVIDER:'deepseek'}), /DEEPSEEK_API_KEY/)
  assert.equal(contentConfig({RESEARCH_OPENAI_API_KEY:'old-openai', RESEARCH_MODEL:'old-gpt'}).model,'old-gpt')
  assert.equal(contentConfig({...deepseek, CONTENT_AI_PROVIDER:'openai'}).key,'openai-only')
  assert.equal(contentConfig({...deepseek, CONTENT_AI_BASE_URL:'https://proxy.example/v1',CONTENT_AI_API_KEY:'bound-proxy'}).key,'bound-proxy')
  assert.equal(contentConfig({...deepseek, CONTENT_AI_MODE:'magpie',MAGPIE_CONTENT_MODEL:'vendor/chat',MAGPIE_CONTENT_REVIEW_MODEL:'vendor/audit'}).reviewModel,'vendor/audit')
  assert.equal(officialOpenAIConfig({...deepseek, CONTENT_AI_PROVIDER:'deepseek', CONTENT_AI_API_KEY:'alien'}).key,'openai-only')
  assert.equal(officialOpenAIConfig({CONTENT_AI_BASE_URL:'https://proxy.example/v1', CONTENT_AI_API_KEY:'proxy', OPENAI_API_KEY:'official'}).key, 'official')
  assert.throws(() => officialOpenAIConfig({DEEPSEEK_API_KEY:'only'}), /OpenAI/)
})

test('native DeepSeek streams tools, handles tool results, and records actual per-model usage', async t => {
  const dir = await mkdtemp(join(tmpdir(),'folio-deepseek-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  openUsage(dir)
  for (const [key,value] of Object.entries({CONTENT_AI_MODE:'direct',CONTENT_AI_PROVIDER:'deepseek',CONTENT_AI_PROTOCOL:'chat-completions',
      CONTENT_AI_BASE_URL:'',CONTENT_AI_MODEL:'deepseek-flash',CONTENT_AI_REVIEW_MODEL:'deepseek-v4-pro',CONTENT_AI_ACCOUNT:'fixture-account',
      DEEPSEEK_API_KEY:'deepseek-fixture',CONTENT_AI_API_KEY:'stale-fixture'})) {
    const previous = process.env[key]
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous)
    process.env[key] = value
  }
  const requests = []
  const server = createServer(async (req,res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = JSON.parse(Buffer.concat(chunks).toString())
    requests.push({key:req.headers.authorization, body, path:req.url})
    const first = requests.length === 1
    const chunk = (choices, usage) => res.write('data: ' + JSON.stringify({id:'stream-1',model:body.model,choices,usage}) + '\n\n')
    res.writeHead(200,{'Content-Type':'text/event-stream'})
    chunk([{index:0,delta:first ? {role:'assistant',tool_calls:[{index:0,id:'search-1',type:'function',function:{name:'lookup',arguments:'{"q":"chapter"}'}}]} :
      {role:'assistant',content:'ok'},finish_reason:null}])
    chunk([{index:0,delta:{},finish_reason:first ? 'tool_calls' : 'stop'}])
    chunk([], {prompt_tokens:8,completion_tokens:2,total_tokens:10,prompt_cache_hit_tokens:3,prompt_cache_miss_tokens:5})
    res.end('data: [DONE]\n\n')
  })
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections()}))
  const originalFetch = globalThis.fetch
  // Intercept after the actual Pi SDK has built its official URL and headers.
  t.mock.method(globalThis,'fetch',(url,options) => {
    assert.equal(new URL(url).origin,'https://api.deepseek.com')
    return originalFetch('http://127.0.0.1:' + server.address().port + new URL(url).pathname, options)
  })
  const models = createModels()
  const provider = contentProvider('fixture','verify','exploration')
  models.setProvider(provider)
  assert.equal(provider.id,'deepseek')
  const [generation,review] = provider.getModels()
  assert.equal(generation.compat.thinkingFormat,'deepseek')
  const tools = [{name:'lookup',description:'Find a paragraph',parameters:{type:'object',properties:{q:{type:'string'}},required:['q']}}]
  const messages = [{role:'user',timestamp:1,content:'look up a chapter'}]
  const first = await models.completeSimple(generation,{messages,tools})
  assert.equal(first.stopReason, 'toolUse',first.errorMessage)
  assert.deepEqual(first.content.find(p => p.type === 'toolCall')?.arguments, {q:'chapter'})
  const result = {role:'toolResult',toolCallId:'search-1',toolName:'lookup',isError:false,timestamp:2,content:[{type:'text',text:'chapter found'}]}
  const final = await models.completeSimple(review,{messages:[...messages,first,result],tools})
  assert.equal(final.stopReason,'stop',final.errorMessage)
  assert.equal(final.usage.cacheRead,3)
  assert.deepEqual(requests.map(r => [r.path,r.key,r.body.model]), [
    ['/chat/completions','Bearer deepseek-fixture',generation.id],['/chat/completions','Bearer deepseek-fixture',review.id],
  ])
  assert.equal(requests[0].body.stream_options.include_usage,true)
  assert.equal(requests[0].body.thinking.type,'disabled')
  assert.equal(requests[1].body.messages.at(-1).role,'tool')
  const receipts = pendingUsage().map(r => r.event).filter(e => e.finished)
  assert.deepEqual(receipts.map(r => [r.model,r.resolved,r.usage.total_tokens,r.usage.prompt_cache_hit_tokens,r.account,r.endpoint]),
    [generation,review].map(m => [m.id,m.id,10,3,'fixture-account','https://api.deepseek.com']))
  assert.doesNotMatch(JSON.stringify(receipts),/chapter found|stale-fixture|deepseek-fixture/)
})

test('new Durable checkpoints distinguish compatible endpoints and accounts with the same model name', async t => {
  const {registerDurableContent} = await import('../src/content-provider.ts')
  const initial = {...process.env}
  for (const k of ['CONTENT_AI_MODE','CONTENT_AI_PROVIDER','CONTENT_AI_API_KEY','CONTENT_AI_BASE_URL','CONTENT_AI_MODEL','CONTENT_AI_ACCOUNT']) {
    t.after(() => initial[k] === undefined ? delete process.env[k] : process.env[k] = initial[k])
  }
  Object.assign(process.env,{CONTENT_AI_MODE:'direct',CONTENT_AI_PROVIDER:'openai-compatible',CONTENT_AI_API_KEY:'first',
    CONTENT_AI_BASE_URL:'https://one.example/v1',CONTENT_AI_ACCOUNT:'account-one',CONTENT_AI_MODEL:'same-model'})
  const select = () => {
    const models = createModels()
    const {generate} = registerDurableContent(models,'fixture','generate','plan')
    return {models,generate}
  }
  const one = select().generate
  process.env.CONTENT_AI_API_KEY = 'rotated'
  assert.deepEqual(select().generate,one)
  process.env.CONTENT_AI_ACCOUNT = 'account-two'
  assert.equal(select().models.getModel(one.provider,one.modelId),undefined)
  process.env.CONTENT_AI_ACCOUNT = 'account-one'
  process.env.CONTENT_AI_BASE_URL = 'https://two.example/v1'
  const moved = select()
  assert.equal(moved.models.getModel(one.provider,one.modelId),undefined)
  assert.equal(moved.models.getModel('openai','same-model'),undefined)
  assert.equal(moved.models.getModel(moved.generate.provider,moved.generate.modelId).baseUrl,'https://two.example/v1')
})

test('production opens an old SQLite root and selects the current provider for a never-submitted stage', async t => {
  const {BACKGROUND_CONTEXT:ctx} = await import('@earendil-works/chord/context')
  const {Harness,createRegistry} = await import('@earendil-works/pi-durable')
  const {openNodeSqliteStorage} = await import('@earendil-works/pi-durable/storage/sqlite/node')
  const {runProductionModel} = await import('../src/production-model.ts')
  const dir = await mkdtemp(join(tmpdir(),'folio-old-plan-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  openUsage(dir)
  const name = 'editor-fixture-1-1-planning'
  const storage = await openNodeSqliteStorage(join(dir,name + '.sqlite'))
  const old = await Harness.open(storage,{models:createModels(),registry:createRegistry()},ctx)
  await old.root(ctx,{agent:{model:{provider:'openai',modelId:'old-model'},tools:[],maxTurns:1}})
  await old.close(ctx)
  const initial = {...process.env}
  for (const [key,value] of Object.entries({DEEPSEEK_API_KEY:'fixture',CONTENT_AI_PROVIDER:'deepseek',CONTENT_AI_MODE:'direct',
    CONTENT_AI_MODEL:'deepseek-flash',CONTENT_AI_REVIEW_MODEL:'',CONTENT_AI_BASE_URL:'',CONTENT_AI_PROTOCOL:''})) {
    process.env[key] = value
    t.after(() => initial[key] === undefined ? delete process.env[key] : process.env[key] = initial[key])
  }
  let calls = 0
  t.mock.method(globalThis,'fetch', async (url, options) => {
    assert.equal(String(url),'https://api.deepseek.com/chat/completions')
    const body = JSON.parse(options.body)
    assert.equal(body.model,'deepseek-flash')
    calls++
    const chunk = {id:'plan',model:body.model,choices:[{index:0,delta:{role:'assistant',content:'{"episodes":[1]}'},finish_reason:'stop'}],
      usage:{prompt_tokens:5,completion_tokens:2,total_tokens:7}}
    return new Response('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n',{headers:{'Content-Type':'text/event-stream'}})
  })
  const run = () => runProductionModel(dir,'fixture',1,1,'planning','{}')
  const complete = await run()
  assert.deepEqual(complete,{value:{episodes:[1]},model:'deepseek-flash',tokens:7})
  process.env.CONTENT_AI_PROVIDER = 'openai'
  process.env.CONTENT_AI_API_KEY = 'old-configuration'
  t.after(() => initial.CONTENT_AI_API_KEY === undefined ? delete process.env.CONTENT_AI_API_KEY : process.env.CONTENT_AI_API_KEY = initial.CONTENT_AI_API_KEY)
  assert.deepEqual(await run(),complete)
  assert.equal(calls,1)
})

test('source recovery can validate a registered discovery hint without model credentials', async () => {
  const {spawnSync} = await import('node:child_process')
  const entry = new URL('../src/episode-source-recovery.ts',import.meta.url)
  const data = {domains:['source.example'],reuseOnly:true,work:'fixture',target:{title:'Two',number:2},
    sample:{title:'One',number:1,official:'https://source.example/one'},sourceCandidates:{official:'https://source.example/two'}}
  const result = spawnSync(process.execPath,[entry.pathname],{input:JSON.stringify(data),encoding:'utf8',env:{PATH:process.env.PATH}})
  assert.equal(result.status,0,result.stderr)
  assert.deepEqual(JSON.parse(result.stdout),{tokens:0,sourcePairReady:false})
})

test('source rule recovery writes with native DeepSeek and rechecks the returned rule offline on retry',async t => {
  const {spawnSync} = await import('node:child_process')
  const {writeFile} = await import('node:fs/promises')
  const {createHash} = await import('node:crypto')
  const entry = new URL('../src/episode-source-recovery.ts',import.meta.url)
  const dir = await mkdtemp(join(tmpdir(),'folio-source-recovery-'))
  t.after(() => rm(dir,{recursive:true,force:true}))
  const source = 'https://source.example/episodes'
  const input = {domains:['source.example'],work:'story',call:'trial',target:{title:'Two',number:2},
    sample:{title:'One',number:1,official:source}}
  const sha = createHash('sha256').update(JSON.stringify([input.work,input.target,input.sample,false])).digest('hex')
  await writeFile(join(dir,'source-discovery-' + sha + '.json'),JSON.stringify({official:source}))
  const officialRule = {kind:'json_episode_list',episode:'id',title:'title',body:'text'}
  const pages = [{id:'1',title:'One',text:'探す人が出発する。'.repeat(6)}, {id:'2',title:'Two',text:'探した人を見つける。'.repeat(6)}]
  const chunk = {id:'local-chat-id',model:'deepseek-flash',choices:[{index:0,delta:{role:'assistant',content:JSON.stringify({officialRule})},finish_reason:'stop'}],
    usage:{prompt_tokens:4,completion_tokens:1,total_tokens:5}}
  const hook = `globalThis.fetch = async (url, init) => {
    if (String(url) === ${JSON.stringify(source)}) return Response.json(${JSON.stringify(pages)})
    if (String(url) !== 'https://api.deepseek.com/chat/completions' || !process.env.DEEPSEEK_API_KEY ||
        new Headers(init.headers).get('authorization') !== 'Bearer deepseek-fixture') throw Error('unexpected model request')
    return new Response(${JSON.stringify('data: ' + JSON.stringify(chunk) + '\n\ndata: [DONE]\n\n')},{headers:{'Content-Type':'text/event-stream'}})
  }`
  function run(data, withKey) {
    const child = spawnSync(process.execPath,['--import','data:text/javascript,' + encodeURIComponent(hook),entry.pathname],{
      input:JSON.stringify(data),encoding:'utf8',env:{PATH:process.env.PATH,AGENT_DB_PATH:join(dir,'agent.sqlite'),
        ...(withKey && {DEEPSEEK_API_KEY:'deepseek-fixture'})},
    })
    assert.equal(child.status,0,child.stderr)
    return JSON.parse(child.stdout)
  }
  const first = run(input,true)
  assert.equal(first.error,undefined,first.error)
  assert.equal(first.tokens,5)
  assert.deepEqual(first.verified.sourceRules.officialRule,officialRule)
  const replay = run({...input,priorRule:'local-chat-id',reuseOnly:true},false)
  assert.equal(replay.error,undefined,replay.error)
  assert.equal(replay.tokens,0)
  assert.equal(replay.verified.ruleSha256,first.verified.ruleSha256)
})

test('Volcengine Flash via Magpie reserves the output budget for the visible answer', async t => {
  const route = 'volcengine/deepseek-v4.1-flash'
  const storage = await mkdtemp(join(tmpdir(),'folio-flash-wire-'))
  t.after(() => rm(storage,{recursive:true,force:true}))
  openUsage(storage)
  const settings = {CONTENT_AI_MODE:'magpie', MAGPIE_BASE_URL:'http://127.0.0.1:3425/v1',
    MAGPIE_CONTENT_MODEL:route, MAGPIE_CONTENT_REVIEW_MODEL:route}
  for (const [key,value] of Object.entries(settings)) {
    const previous = process.env[key]
    process.env[key] = value
    t.after(() => previous === undefined ? delete process.env[key] : process.env[key] = previous)
  }
  let sent
  t.mock.method(globalThis,'fetch',async (_url, options) => {
    sent=JSON.parse(options.body)
    const result={id:'fixture',model:route,choices:[{index:0,delta:{role:'assistant',content:'{}'},finish_reason:'stop'}]}
    return new Response('data: '+JSON.stringify(result)+'\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}})
  })
  const models=createModels()
  const provider=contentProvider('wire-fixture','review','exploration',true)
  models.setProvider(provider)
  const answer=await models.completeSimple(provider.getModels()[0],{messages:[{role:'user',timestamp:1,content:'Return JSON'}]})
  assert.equal(answer.stopReason,'stop',answer.errorMessage)
  assert.equal(sent.model,route)
  assert.deepEqual(sent.thinking,{type:'disabled'})
  assert.deepEqual(sent.response_format,{type:'json_object'})
})
