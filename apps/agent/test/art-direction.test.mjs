import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { artPlacements, identityConstraint, narrativeConstraint, layoutArtifacts } from '../src/art-direction.ts'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'

test('each explicit placement prepares its desktop and phone crop, including off-center framing', async () => {
  const input = await sharp({create:{width:180,height:240,channels:3,background:'#702322'}})
    .composite([{input:await sharp({create:{width:180,height:80,channels:3,background:'#2b8275'}}).png().toBuffer(),top:160,left:0}]).png().toBuffer()
  for (const [use,{desktop,phone}] of Object.entries(artPlacements)) {
    const preview = await layoutArtifacts(input,use,50,'小镇 & 码头')
    for (const [bytes, size] of [[preview.desktop, desktop], [preview.phone, phone], [preview.reviewPreview, [desktop[0], desktop[1]+12+phone[1]]]]) {
      const { width, height, format } = await sharp(bytes).metadata()
      assert.deepEqual([width, height, format], [...size, 'jpeg'], use)
    }
  }
  assert.notDeepEqual(await layoutArtifacts(input,'hero',0,'小镇'),await layoutArtifacts(input,'hero',100,'小镇'))
})

test('Pi binds two independent portrait digests in order and keeps the evidence on retry', async t => {
  const dir = await mkdtemp(join(tmpdir(),'folio-art-proof-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const previous = process.env.FOLIO_MEDIA_DIR
  process.env.FOLIO_MEDIA_DIR = dir
  t.after(() => { if(previous === undefined) delete process.env.FOLIO_MEDIA_DIR; else process.env.FOLIO_MEDIA_DIR = previous })
  const { mediaStatus, mediaExtension, generationPrompt, reviewPrompt } = await import('../src/media.ts')
  const registry = createRegistry()
  registry.install(mediaExtension)
  const harness = await Harness.open(await openNodeSqliteStorage(join(dir,'test.sqlite')),{registry,models:createModels()},ctx)
  harness.resume()
  t.after(()=>harness.close(ctx))
  const references = []
  for (const [character,color] of [['旅人','#c83030'],['邮差','#2758ba']]) {
    const image = await sharp({create:{width:40,height:80,channels:3,background:color}}).webp().toBuffer()
    const sourceSHA=createHash('sha256').update(image).digest('hex')
    await writeFile(join(dir,sourceSHA+'.webp'),image)
    references.push({character,sourceSHA,referenceURL:'https://www.folio.example/art/portraits/'+sourceSHA+'.webp'})
  }
  const art={...references[0],companion:references[1],kind:'scene',placement:'chapter',series:'示例',edition:'TV 样版',episode:1,title:'送信',brief:'旅人和邮差进门',
    anchor:{chapter:'letter',scene:'arrival',place:'码头',source:'guide-1#3',quote:'旅人和邮差走进邮局。',cast:['旅人','邮差']}}
  const job={batch:'cfg-1',slot:1,round:1,focus:50,reason:'',step:'reference',art}
  for(const prompt of [generationPrompt(job),reviewPrompt(job)]){
    assert.match(prompt,/旅人和邮差走进邮局/); assert.match(prompt,/TV 样版/)
  }
  assert.doesNotMatch(generationPrompt(job), /出处定位|guide-1#3/)
  assert.match(reviewPrompt(job), /出处定位：guide-1#3/)
  const redraw = generationPrompt({ ...job, round: 2, reason: 'guide-1#3 中两人还在走向柜台' })
  assert.doesNotMatch(redraw, /guide-1#3/)
  assert.match(redraw, /两人还在走向柜台/)
  assert.match(generationPrompt(job),/左侧为旅人，右侧为邮差/)
  await assert.rejects(mediaStatus(harness,{...job,art:{...art,placement:'portrait'}}),/无效图片任务/)
  await assert.rejects(mediaStatus(harness,{...job,art:{...art,placement:'interaction',companion:undefined}}),/无效图片任务/)
  const settled=async input=>{
    for(let i=0;i<200;i++){
      const receipt=await mediaStatus(harness,input)
      if(receipt.state!=='running')return receipt
      await new Promise(ok=>setTimeout(ok,15))
    }
    throw Error('Pi reference timed out')
  }
  const receipt=await settled(job)
  assert.equal(receipt.state,'done')
  const mixed=await readFile(join(dir,receipt.result.reference))
  assert.equal(createHash('sha256').update(mixed).digest('hex'),receipt.result.reference_sha)
  const {info,data}=await sharp(mixed).removeAlpha().raw().toBuffer({resolveWithObject:true})
  const sample=x=>[...data.subarray((300*info.width+x)*3,(300*info.width+x)*3+3)]
  assert.ok(sample(240)[0]>sample(240)[2]);assert.ok(sample(720)[2]>sample(720)[0])
  assert.deepEqual(await settled(job),receipt)

  // Exercise the same multipart request and on-disk receipt as a generation worker.
  const { openUsage } = await import('../src/model-api.ts')
  openUsage(dir)
  const responseImages = new Map()
  async function providerImage(size) {
    if (!responseImages.has(size)) {
      const [width, height] = size.split('x').map(Number)
      responseImages.set(size, await sharp({ create: { width, height, channels: 3, background: '#345' } }).png().toBuffer())
    }
    return responseImages.get(size)
  }
  const generatedImage = await providerImage('1536x1024')
  const settings = {
    MEDIA_AI_MODE: 'direct', MEDIA_AI_API_KEY: 'test', MEDIA_AI_BASE_URL: 'https://images.test/v1',
    VISION_AI_API_KEY: 'test', VISION_AI_BASE_URL: 'https://vision.test/v1',
    VISION_AI_PROVIDER: 'openai-compatible', DEEPSEEK_API_KEY: 'native-vision', VISION_AI_MODEL: '', VISION_AI_SECOND_MODEL: '',
    MAGPIE_BASE_URL: 'http://127.0.0.1:3425/v1', MAGPIE_IMAGE_MODEL: 'fixture/gateway-image',
  }
  for (const [key, value] of Object.entries(settings)) {
    const original = process.env[key]
    process.env[key] = value
    t.after(() => {
      if (original === undefined) delete process.env[key]
      else process.env[key] = original
    })
  }
  let sentPrompt, sentReview
  const nativeReviews = []
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (url === 'https://api.deepseek.com/responses') {
      assert.equal(init.headers.Authorization, 'Bearer native-vision')
      const request = JSON.parse(init.body)
      assert.equal(request.reasoning.effort, 'none')
      assert.equal(request.text.format.type, 'json_object')
      assert.equal(request.input[0].content.filter(item => item.type === 'input_image' && item.image_url.startsWith('data:image/jpeg;base64,')).length, 3)
      nativeReviews.push(request.model)
      const violations = nativeReviews.length === 1 ? [{ field: 'crop', detail: '第三图右侧裁掉了手。' }] : []
      const verdict = { violations, reason: '已检查参考图、候选图与手机裁切。', focus: 50 }
      return Response.json({ output: [{ content: [{ text: JSON.stringify(verdict) }] }] })
    }
    if (url === 'https://vision.test/v1/responses') {
      sentReview = JSON.parse(init.body).input[0].content[0].text
      const verdict = { violations: [], reason: '两位人物的步态与原句相符。', focus: 50 }
      return Response.json({ output: [{ content: [{ text: JSON.stringify(verdict) }] }] })
    }
    if (process.env.MEDIA_AI_MODE === 'magpie') {
      assert.equal(url, 'http://127.0.0.1:3425/v1/images/edits')
      assert.equal(init.body.get('size'), '1536x1024')
      return Response.json({ model: 'fixture/gateway-image', data: [{ b64_json: (await providerImage('1500x1000')).toString('base64') }] })
    }
    assert.equal(url, 'https://images.test/v1/images/edits')
    sentPrompt = init.body.get('prompt')
    return Response.json({ data: [{ b64_json: (await providerImage(init.body.get('size'))).toString('base64') }] })
  })
  const generated = await settled({ ...job, step: 'generate', referenceSHA: receipt.result.reference_sha })
  assert.equal(generated.state, 'done', JSON.stringify(generated))
  const saved = JSON.parse(await readFile(join(dir, generated.result.image + '.prompt.json'), 'utf8'))
  assert.equal(sentPrompt, generationPrompt(job))
  assert.equal(saved.prompt, sentPrompt)
  assert.deepEqual(saved.anchor, art.anchor)
  assert.equal(saved.sha, createHash('sha256').update(generatedImage).digest('hex'))
  assert.equal(generated.result.prompt_sha, createHash('sha256').update(sentPrompt).digest('hex'))
  const reviewed = await settled({ ...job, step: 'review', referenceSHA: receipt.result.reference_sha })
  assert.equal(reviewed.state, 'done', JSON.stringify(reviewed))
  assert.equal(sentReview, reviewPrompt(job))

  const uses = [
    ['hero', '环境远景'], ['chapter', '交代本话开局'], ['scene', '一个瞬间'],
    ['reference', '中性光呈现全身或半身'], ['expression', '头肩近景'],
    ['action', '交代发力和运动方向'], ['interaction', '同一镜头容纳两人'], ['environment', '广角远景'],
  ]
  for (const [index, [placement, framing]] of uses.entries()) {
    const companion = placement === 'interaction' ? art.companion : undefined
    const input = { ...job, slot: index + 2, art: { ...art, placement, companion } }
    const reference = await settled(input)
    assert.equal(reference.state, 'done')
    const work = { ...input, referenceSHA: reference.result.reference_sha }
    const generation = await settled({ ...work, step: 'generate' })
    assert.equal(generation.state, 'done', JSON.stringify(generation))
    assert.ok(sentPrompt.includes(framing), placement)
    const layoutReview = await settled({ ...work, step: 'review' })
    assert.equal(layoutReview.state, 'done', JSON.stringify(layoutReview))
    assert.ok(sentReview.includes(framing), placement)
    for (const prompt of [sentPrompt, sentReview]) {
      assert.ok(prompt.includes(identityConstraint) && prompt.includes(narrativeConstraint))
      if (companion) assert.match(prompt, /左侧为旅人，右侧为邮差/)
    }
  }

  process.env.MEDIA_AI_MODE = 'magpie'
  const gatewayJob = { ...job, batch: 'cfg-2', art: { ...art, placement: 'scene' } }
  const ref = await settled(gatewayJob)
  assert.equal(ref.state, 'done')
  const scoped = { ...gatewayJob, referenceSHA: ref.result.reference_sha }
  const gateway = await settled({ ...scoped, step: 'generate' })
  assert.equal(gateway.state, 'done', JSON.stringify(gateway))
  const size = async name => {
    const { width, height, format } = await sharp(await readFile(join(dir, name))).metadata()
    return [width, height, format]
  }
  assert.deepEqual(await size(gateway.result.native_image), [1500, 1000, 'png'])
  assert.deepEqual(await size(gateway.result.image), [1536, 1024, 'png'])
  assert.deepEqual(await size(gateway.result.phone), [358, 225, 'jpeg'])
  assert.deepEqual(await size(gateway.result.desktop), [550, 344, 'jpeg'])
  const recrop = await settled({ ...scoped, step: 'recrop', focus: 10 })
  assert.equal(recrop.state, 'done')
  assert.match(recrop.result.phone, /-crop1\.jpg$/)
  assert.deepEqual(await size(recrop.result.phone), [358, 225, 'jpeg'])
  process.env.VISION_AI_BASE_URL = ''
  process.env.VISION_AI_PROVIDER = 'deepseek'
  const recheck = await settled({ ...scoped, step: 'recheck', focus: 10 })
  assert.equal(recheck.state, 'done', JSON.stringify(recheck))
  assert.deepEqual(nativeReviews, ['deepseek-flash', 'deepseek-flash'])
  assert.equal(recheck.result.decision, 'pass')
  assert.equal(recheck.result.firstOpinion, '第三图右侧裁掉了手。')
  assert.equal(recheck.result.review_preview, recrop.result.review_preview)
  assert.deepEqual(await size(recheck.result.review_preview), [550, 581, 'jpeg'])

})
