import { visionConfig } from './vision-config.ts'
import { MediaProviderError } from './media-provider-error.ts'
import { companionRenditions, type CompanionRendition } from './companion-card-media.ts'
import { modelJSON, profile, type ModelCallReceipt } from './model-api.ts'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { access, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import {
  artPlacements, anchorInstructions, layoutArtifacts, identityConstraint, narrativeConstraint, referenceBinding,
  type ArtPlacement, type ArtAnchor,
} from './art-direction.ts'
import { portraits } from './bebop-portraits.ts'
import { bebopArt, casinoArt } from '@anime/shared/media'
import { MEDIA_TASK_KIND } from './executions.ts'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import {
  defineExtension,
  defineTask,
  type Harness,
} from '@earendil-works/pi-durable'

const dir = process.env.FOLIO_MEDIA_DIR || '/media'
const refHash =
  '3fd00b6fc23478697107451fe61359eaaf81571be9875fd6d85644d892192eff'
const hash = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
const scenes = [
  '清晨的白帆港刚亮起来。阿澪沿码头送信，步子带动腰侧的棕色邮包；海面反光轻轻托亮帽檐下的脸。',
  '雨夜的渡口，渡船已经离岸。阿澪在暖色路灯下回望，灯光照亮帽檐的雨珠，她望着远处的船影。',
  '渡船舷梯旁，阿澪捏住旧信一角，低头细看褪色的邮戳。从眼睛顺着手指看到信封上的圆印，印记只画形状。',
]
const cameras = [
  '平视中景，阿澪稍靠右，左侧能看出她身处港口。',
  '从侧前方靠近，以岸边一角作前景，把清晰的轮廓留给阿澪的侧脸和动作。',
  '稍退一步拍半身环境像，顺着船舷或码头边沿的斜线把目光带回阿澪。',
]
type Job = {
  batch?: string
  art?: {
    kind: 'scene' | 'portrait'
    companionCard?: boolean
    originalWork?: boolean
    referenceDigest?: string
    imageModel?: string
    references?: { asset_id: string; public_sha: string; image: string }[]
    brief: string
    series: string
    edition?: string
    title: string
    episode: number
    referenceURL: string
    sourceSHA: string
    character?: string
    referenceName?: string
    box?: number[]
    anchor?: ArtAnchor
    placement?: ArtPlacement
    companion?: { character: string; name?: string; referenceURL: string; sourceSHA: string; box?: number[] }
  }
  position?: number
  referenceSHA?: string
  slot: number
  correction?: number
  attempt?: number
  reviewVersion?: number
  round: number
  step: 'reference' | 'generate' | 'review' | 'recrop' | 'recheck'
  focus: number
  reason: string
}
type Result = {
  placement?: ArtPlacement
  prompt_sha?: string
  anchor?: ArtAnchor
  public_sha?: string
  source?: string
  firstOpinion?: string
  secondModel?: string
  image?: string
  native_image?: string
  reference?: string
  phone?: string
  desktop?: string
  review_preview?: string
  sha?: string
  reference_sha?: string
  model?: string
  decision?: string
  reason?: string
  focus?: number
  checks?: Record<string, boolean>
  receipt?: ModelCallReceipt
  renditions?: CompanionRendition[]
}
const position = (j: Job) => j.position ?? j.slot
const isPortrait = (j: Job) =>
  j.batch === 'bebop-portrait' || j.art?.kind === 'portrait'
const portrait = (j: Job) => portraits[position(j) - 1]
const configuredRef = (j: Job) => j.art?.companion
  ? j.batch + '-reference-' + hash(Buffer.from(JSON.stringify([j.art.character, j.art.sourceSHA, j.art.box, j.art.companion]))) + '.png'
  :
  j.art?.character && /^[a-f0-9]{64}$/.test(j.art.sourceSHA)
    ? j.batch + '-reference-' + j.art.sourceSHA + '.png'
    : j.batch + '-reference.png'
const portraitRef = (j: Job) =>
  j.art ? configuredRef(j) : 'portrait-ref-' + portrait(j).id + '.jpg'
const sceneIndex = (j: Job) => Math.floor((position(j) - 1) / 3)
const isBebopScene = (j: Job) =>
  j.art?.kind === 'scene' || j.batch === 'bebop' || j.batch === 'bebop-e3'
const sceneFor = (j: Job) =>
  j.art ?? (j.batch === 'bebop-e3' ? casinoArt : bebopArt[sceneIndex(j)])
const sceneBrief = (j: Job) =>
  j.art
    ? j.art.brief
    : isPortrait(j)
      ? portrait(j).name + '。' + portrait(j).traits
      : isBebopScene(j)
        ? sceneFor(j).brief
        : scenes[sceneIndex(j)]
const key = (j: Job) => `${j.batch ?? 'mio'}-${position(j)}-r${j.round}`
const spikeReference = 'bebop-reference-v1.png'
const spikeTraits =
  '斯派克·斯皮格尔，1998 TV 动画版，高挑瘦削、蓬松凌乱的深墨绿色卷发、偏长而清瘦的脸、深蓝色便西装、浅黄色衬衫与松垮的深色细领带。'
const shaKey = (j: Job) =>
  j.art?.companionCard ? key(j) + '-' + j.step :
  j.step === 'reference'
    ? j.art
      ? (j.art.character ? configuredRef(j) : j.batch + '-reference')
      : isPortrait(j)
        ? portraitRef(j)
        : 'bebop-reference-v1'
    : key(j) + '-' + j.step
// Replaying a transport failure keeps its original idempotency key. A
// corrected payload is a new request, including its subsequent retries.
const correctionSuffix = (j: Job) => j.correction ? '-corrected-' + j.correction : ''
const cached = async (p: string) =>
  access(p).then(
    () => true,
    () => false,
  )
async function save(name: string, data: Buffer) {
  const p = join(dir, name)
  const temp = p + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, data)
    await rename(temp, p)
  } finally {
    await rm(temp, { force: true })
  }
}
async function ref(j: Job) {
  const data = await readFile(
    j.art
      ? join(dir, configuredRef(j))
      : isPortrait(j)
        ? join(dir, portraitRef(j))
        : isBebopScene(j)
          ? join(dir, spikeReference)
          : '/mio-reference.webp',
  )
  if (hash(data) !== (j.batch === 'mio' || !j.batch ? refHash : j.referenceSHA))
    throw Error('参考图版本变化，请核对图像指纹')
  return data
}
const imageProfile = (j: Job) =>
  profile('image', !j.art && (!j.batch || j.batch === 'mio'))
function mediaSubject(j: Job) {
  return (
    'media:' + j.slot + ':r' + j.round + ':' + j.step + ':a' + (j.attempt ?? 1)
  )
}
async function decodeImage(
  body: { data?: { b64_json?: string }[] },
  width: number,
  height: number,
  gateway = false,
  model?: string,
) {
  if (body.data?.length !== 1 || !body.data[0].b64_json)
    throw Error('生成服务未返回单张图片')
  const bytes = Buffer.from(body.data[0].b64_json, 'base64')
  const meta = await sharp(bytes).metadata()
  if (gateway && model === 'codex/gpt-image-2' && meta.width && meta.height &&
      Math.min(meta.width, meta.height) >= 512 && ['png', 'jpeg', 'webp'].includes(meta.format ?? '') &&
      (meta.width !== width || meta.height !== height)) {
    // The ChatGPT gateway may return its own canvas. Keep the entire character in frame.
    return sharp(bytes).rotate().resize(width, height, { fit: 'contain', background: '#eeeeee' }).png().toBuffer()
  }
  if (gateway && meta.width && meta.height && ['png', 'jpeg', 'webp'].includes(meta.format ?? '') &&
      Math.min(meta.width, meta.height) >= 768 && Math.abs(meta.width / meta.height - width / height) < 0.055) {
    // Gemini chooses native pixel dimensions for an aspect ratio. Preserve them for review.
    return sharp(bytes).png().toBuffer()
  }
  if (meta.format !== 'png' || meta.width !== width || meta.height !== height)
    throw Error('原图格式或尺寸不符合任务要求')
  await sharp(bytes).stats()
  return bytes
}
async function configuredReference(j: Job): Promise<Result> {
  const a = j.art!
  if (a.companion) {
    const { companion, ...primary } = a
    if (!primary.character || primary.character === companion.character || primary.sourceSHA === companion.sourceSHA || !/^[a-f0-9]{64}$/.test(companion.sourceSHA))
      throw Error('双人场景须分别绑定两名人物的参考')
    const sources = await Promise.all([primary, { ...primary, ...companion, box: companion.box }].map(art => configuredReference({ ...j, art })))
    const reference = configuredRef(j)
    if (!(await cached(join(dir, reference)))) {
      const panels = await Promise.all(sources.map(async (r, index) => ({
        input: await sharp(join(dir, r.reference!)).resize(480, 600, { fit: 'contain', background: '#25252a' }).png().toBuffer(),
        left: index * 480, top: 0,
      })))
      await save(reference, await sharp({ create: { width: 960, height: 600, channels: 3, background: '#25252a' } }).composite(panels).png().toBuffer())
    }
    return { source: sources.map(r => r.source).join(' · '), reference, reference_sha: hash(await readFile(join(dir, reference))) }
  }
  const url = new URL(a.referenceURL)
  const publishedPortrait = url.host === 'www.folio.example' && /^\/art\/portraits\/[a-f0-9]{64}\.webp$/.test(url.pathname) &&
    url.pathname.endsWith('/' + a.sourceSHA + '.webp')
  if (
    url.protocol !== 'https:' ||
    url.username || url.password ||
    !((url.href === 'https://www.folio.example/art/bebop/spike.webp' && a.series === '星际牛仔')
      || publishedPortrait
      || ['cmsapi-frontend.naruto-official.com', 'lain.bgm.tv'].includes(url.host)
      || (url.host === 'img2.animatetimes.com' && /^\/2026\/(07|08|09|10|11)\//.test(url.pathname))
      || (url.host === 'nama-anaru.com' && (/^\/teaser_assets\/img\/(episode|chara)\//.test(url.pathname) || /^\/episode\/SYS\/CONTENTS\/story_\d+_photo_\d+$/.test(url.pathname)))
      || (url.host === 'toaru-project.com' && /^\/item\/core_sys\/images\/contents\/\d+\/block\/\d+\/\d+\.jpg$/.test(url.pathname))
      || (url.host === 'korinojoheki-pr.com' && /^\/wp\/wp-content\/themes\/[0-9a-f]+\/static\/assets\/character\/0[1-4]\/main\.webp$/.test(url.pathname))
      || (url.host === 'romelia-senki.com' && /^\/news\/wp\/wp-content\/uploads\/2026\/09\/romelia_ep01_\d+\.jpg$/.test(url.pathname))
      || (url.host === 'www.aniplex.co.jp' && /^\/SYS\/CONTENTS\/story_(4709|4648)_photo_\d+$/.test(url.pathname))
      || (url.host === 'anime-yukionna.af-original.com' && /^\/wp-content\/uploads\/sites\/4\/c[12]_face\.png$/.test(url.pathname))
      || (url.host === 'tenken-anime.com' && url.pathname === '/assets/character/4c.webp')
      || (url.host === 'www.lastboss-anime.com' && (/^\/core_sys\/images\/contents\/00000034\/block\/00000171\/000001(5[6-9]|6[01])\.jpg$/.test(url.pathname)
        || url.pathname === '/core_sys/images/main/cont/chara/chara17-stand.png'))
      || (url.host === 'darksummoner.deregula.com' && /^\/wp-content\/uploads\/(amona|roni)_main\.png$/.test(url.pathname))
      || (url.host === 'fxkurumi-info.com' && /^\/story\/img\/ep02\/02_[1-6]\.jpg$/.test(url.pathname))
      || (url.host === 'lookback-anime.com' && url.pathname.startsWith('/assets/img/'))
      || (url.host === 'www.tbs.co.jp' && url.pathname.startsWith('/anime/takopi_project/series/')))
  )
    throw Error('参考图来源无效')
  const reference = configuredRef(j)
  let source = url
  if (!(await cached(join(dir, reference)))) {
    const request = (address: URL) => fetch(address, {
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    })
    let data: Buffer
    const localPortrait = join(dir, a.sourceSHA + '.webp')
    if (publishedPortrait && await cached(localPortrait)) {
      data = await readFile(localPortrait)
    } else {
      let res = await request(source)
      if (res.status === 404 && publishedPortrait) {
        await res.body?.cancel()
        source = new URL('https://img.folio.example/i/' + a.sourceSHA)
        res = await request(source)
      }
      if (!res.ok) throw Error('参考图 HTTP ' + res.status)
      data = Buffer.from(await res.arrayBuffer())
    }
    if (hash(data) !== a.sourceSHA) throw Error('参考图来源指纹变化')
    const im = sharp(data)
    if (a.box) {
      const { width, height } = await im.metadata()
      const [x, y, w, h] = a.box
      im.extract({
        left: Math.floor(x * width!),
        top: Math.floor(y * height!),
        width: Math.floor(w * width!),
        height: Math.floor(h * height!),
      })
    }
    await save(reference, await im.png().toBuffer())
  }
  return {
    source: source.href,
    reference,
    reference_sha: hash(await readFile(join(dir, reference))),
  }
}
async function preparePortrait(j: Job): Promise<Result> {
  const spec = portrait(j)
  const reference = portraitRef(j)
  const source = 'https://lain.bgm.tv/pic/crt/l/' + spec.path
  if (!(await cached(join(dir, reference)))) {
    const response = await fetch(source, {
      headers: { 'User-Agent': 'Tidepost-Knowledge/1.0' },
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) throw Error('人物资料图 HTTP ' + response.status)
    const data = Buffer.from(await response.arrayBuffer())
    if (hash(data) !== spec.sha) throw Error('人物资料图已变更')
    await save(reference, data)
  }
  if (hash(await readFile(join(dir, reference))) !== spec.sha)
    throw Error('人物资料图指纹不匹配')
  return { reference, reference_sha: spec.sha, source }
}

type ImageReference = { bytes: Buffer; mime: string; name: string }

async function requestImage(
  j: Job, p: ReturnType<typeof imageProfile>, prompt: string, size: string,
  idempotencyKey: string, reference?: ImageReference,
) {
  const headers: Record<string, string> = {
    Authorization: 'Bearer ' + p.key,
    'Idempotency-Key': idempotencyKey,
  }
  const parameters = { model: p.model, prompt, size, output_format: 'png' }
  const ark = 'imageProvider' in p && p.imageProvider === 'ark'
  let path = '/images/generations'
  let body: FormData | string
  if (ark) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify({
      ...parameters, response_format: 'b64_json', watermark: false,
      ...(reference && { image: 'data:' + reference.mime + ';base64,' + reference.bytes.toString('base64') }),
    })
  } else if (reference) {
    path = '/images/edits'
    const form = new FormData()
    for (const [k, v] of Object.entries({ ...parameters, n: '1', quality: 'medium' })) form.set(k, v)
    form.set('image', new Blob([new Uint8Array(reference.bytes)], { type: reference.mime }), reference.name)
    if (p.gateway) form.set('response_format', 'b64_json')
    body = form
  } else {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify({ ...parameters, n: 1, quality: 'medium', ...(p.gateway && { response_format: 'b64_json' }) })
  }
  const response = await modelJSON(
    { ...p, subject: mediaSubject(j), operation: reference ? 'edit' : 'reference', size, quality: ark ? undefined : 'medium' },
    p.base + path,
    { method: 'POST', headers, body, signal: AbortSignal.timeout(300000) },
  )
  if (p.gateway && response.model !== p.model)
    throw Error('网关返回的出图模型与指定路由不一致')
  const [width, height] = size.split('x').map(Number)
  return decodeImage(response, width, height, p.gateway, p.model)
}

async function prepareReference(j: Job): Promise<Result> {
  await access(dir, constants.W_OK)
  const path = join(dir, spikeReference)
  const p = imageProfile(j)
  if (!(await cached(path))) {
    const prompt = spikeTraits +
      '为非官方分集导读画角色参考图。素净的单色背景中，斯派克松着肩膀，略侧身让镜头看见四分之三侧脸，目光落在镜头旁；从头到腰完整入画，侧光勾出颧骨和领口。保留本版手绘赛璐璐的线条与阴影色块。单幅，无文字、标志、水印或拼贴。'
    const bytes = await requestImage(j, p, prompt, '1024x1536', 'bebop-reference-v1' + correctionSuffix(j))
    await save(spikeReference, bytes)
  }
  return {
    reference: spikeReference,
    reference_sha: hash(await readFile(path)),
    model: imageProfile(j).model,
  }
}
function placement(j: Job): ArtPlacement | undefined {
  return j.art?.placement ?? (isPortrait(j) ? 'portrait' : isBebopScene(j) ? 'scene' : undefined)
}
const sizeOf = (j: Job) => artPlacements[placement(j) ?? 'reference'].size

function roleBinding(j: Job) {
  return referenceBinding(j.art?.referenceName ?? j.art?.character, j.art?.companion?.name ?? j.art?.companion?.character)
}

function framing(j: Job) {
  const use = placement(j)
  return [
    use && artPlacements[use].brief,
    j.art?.companion && use !== 'interaction' && artPlacements.interaction.brief,
  ].filter(Boolean).join('\n')
}

export function generationPrompt(j: Job) {
  const portrait = isPortrait(j)
  const wide = isBebopScene(j)
  const use = placement(j)
  const source = j.art?.anchor?.source
  const correction = source ? j.reason.replaceAll(source, '本段原文') : j.reason
  return [
    j.art?.placement ? `为《${j.art.series}》画一幅作品导读插画。` : portrait ? `为《${j.art?.series ?? '星际牛仔'}》画一张方形单角色肖像。`
      : wide ? `为《${j.art?.series ?? '星际牛仔'}》画一幅横向分集插画。` : '为《潮汐邮局》画一幅阿澪的竖幅角色页插画。',
    j.art?.edition && '版本：' + j.art.edition + '。',
    framing(j),
    sceneBrief(j),
    j.art?.anchor && anchorInstructions(j.art.anchor),
    roleBinding(j),
    identityConstraint,
    narrativeConstraint,
    '沿用本作的线条、明暗分块与材质。',
    use && !['portrait', 'scene', 'chapter'].includes(use) ? '' : portrait
      ? '让角色看向与场景有关的位置，用眉眼表现表情的变化。让背景与头部轮廓有明暗对比。胸像居中，面部约占画面一半，头部轮廓和关键配饰都留在圆形头像安全区。原件是满版方画，背景色与环境延伸到四角；圆形蒙版由网页裁出，原画不画圆框、圆盘或白角。非人角色按原本形态取景。'
      : [
          (wide ? [
            '平视中景，先看清角色在做什么，再从背后的环境认出地点。',
            '从略低的侧前方靠近，把视线与关键动作留在同一条视觉线上。',
            '从斜侧方稍稍拉远，让前景交代空间，中景的动作仍一眼可见。',
          ] : cameras)[(position(j) - 1) % 3],
          wide
            ? (j.art ? '' : spikeTraits) + '用场景自身的光源带出动作和表情。角色与关键动作放在中部偏右，左下以低对比的环境色留出标题安全区。'
            : '附图是阿澪唯一的角色设定：保留年龄、脸型、棕色短发、带圆形徽章的深蓝邮差帽、制服和棕色邮包。脸在上方三分之一，手与动作集中在中上部，下方留出排字安全区。',
        ].join('\n'),
    '交付单幅完整原画，无文字、无水印、无边框或分格。',
    j.round > 1 ? '按上一轮指出的位置修正：' + correction : '',
  ].filter(Boolean).join('\n')
}

async function cardReferences(j: Job): Promise<Buffer[]> {
  return Promise.all(j.art!.references!.map(async entry => {
    let data: Buffer
    if (entry.image === '/art/companion/' + entry.public_sha + '.webp') {
      const origin = process.env.COMPANION_MEDIA_REFERENCE_API
      if (!origin) throw Error('需要设置设定卡参考图读取端点')
      const url = new URL('/api/v1/reader/companion-art/' + entry.public_sha + '/desktop', origin)
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (!response.ok || response.headers.get('content-type') !== 'image/webp') throw Error('设定卡参考图无法读取')
      data = Buffer.from(await response.arrayBuffer())
    } else {
      data = await readFile(join(dir, 'companion-reference-' + entry.public_sha + '.webp'))
    }
    if (data.length > 1_200_000 || hash(data) !== entry.public_sha) throw Error('设定卡参考图字节不合规')
    return data
  }))
}

async function generateCompanion(j: Job, onReceipt: (receipt: ModelCallReceipt) => void): Promise<Result> {
  const route = profile('image', j.art?.originalWork === true)
  if (!('imageProvider' in route) || route.imageProvider !== 'ark' || !j.art?.imageModel)
    throw Error('设定卡需要配置方舟出图')
  const p = {...route,model:j.art.imageModel}
  const image = key(j) + '.png'
  const manifest = join(dir, image + '.receipt.json')
  if (await cached(manifest)) {
    const r: Result = JSON.parse(await readFile(manifest,'utf8'))
    if (r.sha !== hash(await readFile(join(dir,image)))) throw Error('原图与上游回执不匹配')
    return r
  }
  const refs = await cardReferences(j)
  const prompt = [
    `为《${j.art!.series}》读者制作一幅独立的${isPortrait(j) ? '人物肖像' : '场景插画'}。`,
    j.art!.brief, '横竖裁切都保留主体。画面只含说明需要的元素，不画文字、按钮、边框和关系线。',
  ].join('\n')
  const idempotency = key(j) + '-' + j.referenceSHA
  // A durable intent survives an interrupted response. An unknown charge
  // never causes the same slot to send a second generation request.
  await writeFile(join(dir, image + '.requested'), idempotency, { flag:'wx', mode:0o600 })
  let receipt: ModelCallReceipt | undefined
  const data = await modelJSON({...p,subject:mediaSubject(j),operation:'generate',size:'2K'},
    p.base + '/images/generations', {
      method:'POST',headers:{Authorization:'Bearer '+p.key,'Content-Type':'application/json','Idempotency-Key':idempotency},
      body:JSON.stringify({model:p.model,prompt,size:'2K',output_format:'png',response_format:'b64_json',watermark:true,
        ...(refs.length>0 && {image:refs.length===1 ? 'data:image/webp;base64,'+refs[0].toString('base64') :
          refs.map(b=>'data:image/webp;base64,'+b.toString('base64'))})}),
      signal:AbortSignal.timeout(240000),
    }, value => { receipt=value; onReceipt(value) })
  if (data.data?.length !== 1 || !data.data[0].b64_json || !receipt || receipt.outcome !== 'ok')
    throw Error('方舟未返回单张可核验原图')
  const bytes = Buffer.from(data.data[0].b64_json,'base64')
  const meta = await sharp(bytes,{limitInputPixels:12_000_000}).metadata()
  if (meta.format !== 'png' || !meta.width || !meta.height || Math.min(meta.width,meta.height)<512) throw Error('方舟原图格式或尺寸不符')
  const result = {image,sha:hash(bytes),reference_sha:j.referenceSHA,model:p.model,receipt}
  await save(image,bytes)
  await writeFile(manifest,JSON.stringify(result),{mode:0o600})
  return result
}

async function companionReview(j: Job) {
  const name = key(j) + '.png'
  const saved: Result = JSON.parse(await readFile(join(dir,name+'.receipt.json'),'utf8'))
  const original = await readFile(join(dir,name))
  if (!saved.sha || !saved.receipt || !saved.receipt.request && !saved.receipt.response)
    throw Error('方舟原图缺少可追溯回执')
  const renditions = await companionRenditions(original,saved.sha,j.slot,j.round,isPortrait(j),
    saved.receipt.response || saved.receipt.request!)
  const phone = key(j) + '-labeled-phone.webp'
  await save(phone,Buffer.from(renditions.find(r=>r.kind==='phone')!.body,'base64'))
  const result = await review(j)
  return {...result,phone,sha:saved.sha,...(result.decision==='pass' && {renditions})}
}

async function generate(j: Job) {
  await access(dir, constants.W_OK)
  const name = key(j) + '.png'
  if (await cached(join(dir, name))) {
    // Legacy originals have no prompt receipt. A newer template cannot establish their provenance.
    const sha = hash(await readFile(join(dir, name)))
    const path = join(dir, name + '.prompt.json')
    if (await cached(path)) {
      const receipt = JSON.parse(await readFile(path, 'utf8'))
      if (receipt.sha !== sha) throw Error('原图与提示词回执摘要不符')
      return {
        image: name, sha, prompt_sha: hash(Buffer.from(receipt.prompt)),
        ...(receipt.native_image && { native_image: receipt.native_image }),
      }
    }
    return { image: name, sha }
  }
  const prompt = generationPrompt(j)
  const p = imageProfile(j)
  const nameOfReference = j.art ? configuredRef(j) : isPortrait(j)
    ? portraitRef(j) : isBebopScene(j) ? spikeReference : 'mio-reference.webp'
  const mime = j.art || isBebopScene(j) ? 'image/png' : isPortrait(j) ? 'image/jpeg' : 'image/webp'
  let bytes = await requestImage(
    j, p, prompt, sizeOf(j), shaKey(j) + '-' + (j.referenceSHA || refHash) + correctionSuffix(j),
    { bytes: await ref(j), name: nameOfReference, mime },
  )
  let native_image: string | undefined
  if (p.gateway && j.art?.placement === 'scene') {
    // Gateway models choose native dimensions. Freeze a PNG master that Go
    // can validate, and retain the native-size render beside it.
    const image = sharp(bytes)
    const { width, height } = await image.metadata()
    const [masterWidth, masterHeight] = sizeOf(j).split('x').map(Number)
    if (width !== masterWidth || height !== masterHeight) {
      native_image = key(j) + '-native.png'
      await save(native_image, bytes)
      bytes = await image.resize(masterWidth, masterHeight, { fit: 'cover' }).png().toBuffer()
    }
  }
  const sha = hash(bytes)
  await save(name + '.prompt.json', Buffer.from(JSON.stringify({ sha, prompt, anchor: j.art?.anchor, native_image })))
  await save(name, bytes)
  return { image: name, sha, prompt_sha: hash(Buffer.from(prompt)), ...(native_image && { native_image }) }
}

// The character hero measures 390 × 616 on a 390 × 844 phone. Its image
// occupies 79% of that height. Text positions follow the measured H5 hero.
const overlay = Buffer.from(
  `<svg width="390" height="616" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x2="0" y2="1" gradientUnits="objectBoundingBox"><stop offset=".35" stop-color="#0d0e16" stop-opacity="0"/><stop offset=".60" stop-color="#0d0e16" stop-opacity=".57"/><stop offset=".79" stop-color="#0d0e16" stop-opacity=".97"/><stop offset=".90" stop-color="#0d0e16"/></linearGradient></defs><rect width="390" height="616" fill="url(#g)"/><g text-anchor="middle" fill="#faf6fd" font-family="Noto Sans CJK SC"><text x="195" y="419" font-family="Noto Serif CJK SC" font-size="65" font-weight="bold">阿澪</text><text x="195" y="454" font-size="13">夜班邮差 · 白帆港</text><text x="195" y="498" font-size="19">「替每一封迷路的信，</text><text x="195" y="528" font-size="19">找到靠岸的灯。」</text><rect x="111" y="552" width="168" height="44" rx="22" fill="#c7b7ec"/><text x="195" y="580" fill="#181523" font-size="15">与阿澪进入剧情　→</text></g></svg>`,
)
function cropName(j: Job) {
  return key(j) + (j.step === 'recrop' || j.step === 'recheck' ? '-crop1.jpg' : '-crop0.jpg')
}

function layoutNames(phone: string) {
  const stem = phone.slice(0, -'.jpg'.length)
  return { phone, desktop: stem + '-desktop.jpg', review_preview: stem + '-review.jpg' }
}

async function crop(j: Job): Promise<Pick<Result, 'phone' | 'desktop' | 'review_preview'>> {
  const phone = cropName(j)
  if (j.art?.placement) {
    const names = layoutNames(phone)
    const title = j.art.placement === 'hero' ? j.art.series : j.art.title
    const images = await layoutArtifacts(join(dir, key(j) + '.png'), j.art.placement, j.focus, title)
    await Promise.all([
      save(phone, images.phone),
      save(names.desktop, images.desktop),
      save(names.review_preview, images.reviewPreview),
    ])
    return names
  }
  const isBebop = isBebopScene(j)
  const width = isBebop ? 358 : 390
  const height = isBebop ? 225 : 616
  const imageHeight = isBebop ? height : 487
  const resized = await sharp(join(dir, key(j) + '.png'))
    .resize(width)
    .png()
    .toBuffer({ resolveWithObject: true })
  const cut = await sharp(resized.data)
    .extract({
      left: 0,
      top: Math.round(((resized.info.height - imageHeight) * j.focus) / 100),
      width,
      height: imageHeight,
    })
    .png()
    .toBuffer()
  const scene = sceneFor(j)
  const cover = isBebop
    ? Buffer.from(
        `<svg width="358" height="225" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="g" x1="0" y1="1" x2=".25" y2="0"><stop stop-color="#10101d"/><stop offset=".32" stop-color="#151726" stop-opacity=".73"/><stop offset=".76" stop-color="#151726" stop-opacity="0"/></linearGradient></defs><rect width="358" height="225" fill="url(#g)"/><g font-family="Noto Sans CJK SC"><text x="24" y="146" fill="#d9c9f7" font-size="13">${(j.art?.series ?? '星际牛仔').replace(/[<>&]/g, '')} · 第 ${scene.episode} 集</text><text x="24" y="190" font-size="35" font-weight="bold" fill="white">${scene.title.replace(/[<>&]/g, '')}</text></g></svg>`,
      )
    : overlay
  const rendered = await sharp({
    create: { width, height, channels: 3, background: '#0d0e16' },
  })
    .composite([{ input: cut, left: 0, top: 0 }, { input: cover }])
    .jpeg({ quality: 90 })
    .toBuffer()
  await save(phone, rendered)
  return { phone }
}
async function portraitPreview(j: Job, image: string) {
  const webp = await sharp(join(dir, image))
    .resize(720, 720)
    .webp({ quality: 86 })
    .toBuffer()
  const digest = hash(webp)
  await save(digest + '.webp', webp)
  const avatar = await sharp(webp)
    .resize(52, 52)
    .ensureAlpha()
    .composite([
      {
        input: Buffer.from(
          '<svg width="52" height="52"><circle cx="26" cy="26" r="26" fill="white"/></svg>',
        ),
        blend: 'dest-in',
      },
    ])
    .png()
    .toBuffer()
  const phone = key(j) + '-crop0.jpg'
  await save(
    phone,
    await sharp({
      create: { width: 358, height: 430, channels: 3, background: '#10101a' },
    })
      .composite([
        {
          input: await sharp(webp).resize(358, 358).toBuffer(),
          left: 0,
          top: 0,
        },
        { input: avatar, left: 10, top: 368 },
      ])
      .jpeg({ quality: 92 })
      .toBuffer(),
  )
  return { phone, public_sha: digest }
}
export function reviewPrompt(j: Job) {
  const portrait = isPortrait(j)
  return [
    `核对《${j.art?.series ?? (portrait || isBebopScene(j) ? '星际牛仔' : '潮汐邮局')}》的${portrait ? '角色肖像' : '场景插画'}：${sceneBrief(j)}`,
    j.art?.edition && '版本：' + j.art.edition + '。',
    j.art?.anchor && anchorInstructions(j.art.anchor),
    j.art?.anchor && '出处定位：' + j.art.anchor.source,
    roleBinding(j),
    framing(j),
    '第一图是角色与本作画风的参照；第二图是候选原画；第三图是页面实装预览。逐项检查：',
    'identity：' + identityConstraint + ' 对照第一、二图判断。',
    'scene：' + narrativeConstraint + (j.art?.placement && !['portrait','chapter','scene'].includes(j.art.placement)
      ? ' 对照该用途的构图与段落依据检查第二图。'
      : portrait ? ' 核对单角色胸像，非人角色按原形态判断。'
      : ' 从第二图核对目标地点和关键动作，时间以可见的叙事线索为准。'),
    'anatomy：检查第二图能看见的面部、肢体与连接处是否有明显结构错误；按本作造型判断，不把透视、遮挡或非人形态当成缺陷。',
    'clean：只查第二图；原画须为单幅，无文字、水印、额外边框或分格。第三图的标题、台词、按钮是页面设计。',
    j.art?.placement && j.art.placement !== 'portrait' ? 'crop：第三图上部是桌面效果，下部是手机效果。逐幅检查焦点、主体、关键动作和页面文字安全区。' : portrait
      ? 'crop：看第三图的 358px 大图和 52px 圆形头像；两处都要保住面部和辨认角色所需的细节。第二图原件为满版方形；圆形只出现在第三图的小头像中。原件如自行画圆盘或留白角，列入 clean 缺陷。'
      : `crop：在第三图实看${isBebopScene(j) ? '左下标题' : '下方排字'}是否压住脸或关键动作，或裁切是否切掉叙事重点；安全区内有背景不必退回。`,
    '只记录看得见、能定位且足以退回的缺陷。只返回 JSON {violations:[{field,detail}],reason,focus}。field 只能取以上五项；通过时 violations 为空数组。detail 用中文写明哪张图、哪个位置、哪里不对；reason 用中文概述观察。',
    portrait ? '肖像 focus 固定为 50。' : `focus 给出纵向裁切建议，0 为顶部，100 为底部，当前 ${j.focus}。`,
  ].join('\n')
}

async function review(j: Job): Promise<Result> {
  // Recreate derivatives from the current round and focus when reviewing a
  // generation receipt written by an older worker.
  const phone = cropName(j)
  let artifacts: Pick<Result, 'phone' | 'desktop' | 'review_preview'> = { phone }
  if (j.art?.placement && !j.art.companionCard && !isPortrait(j)) {
    const names = layoutNames(phone)
    const files = await Promise.all(Object.values(names).map(name => cached(join(dir, name))))
    artifacts = files.every(Boolean) ? names : await crop(j)
  }
  const isCard = j.art?.companionCard
  const references = isCard ? await cardReferences(j) : [await ref(j)]
  const input = [
    ...references,
    await readFile(join(dir, key(j) + '.png')),
    await readFile(join(dir, isCard ? key(j)+'-labeled-phone.webp' : (artifacts.review_preview ?? artifacts.phone)!)),
  ]
  const images = await Promise.all(
    input.map(async (b) => ({
      type: 'input_image',
      image_url:
        'data:image/jpeg;base64,' +
        (
          await sharp(b)
            .resize({ width: 768, withoutEnlargement: true })
            .jpeg({ quality: 90 })
            .toBuffer()
        ).toString('base64'),
    })),
  )
  const p = visionConfig()
  const primary = p.model
  const fields = ['identity', 'scene', 'anatomy', 'clean', 'crop']
  async function judge(model: string, operation: string) {
    const content = [
      { type: 'input_text', text: isCard
        ? `按下列五项验收设定卡：identity（主体与说明或提供的参考相符）、scene（地点、动作和道具正确）、anatomy（人物若出现形体自然）、clean（图面无多余文字和界面，允许交付图角标）、crop（手机图主体完整且角标可读）。任务：${j.art!.brief}。前 ${references.length} 张为参考，最后两张为原图与手机图。只输出 JSON {"violations":[{"field":"scene","detail":"具体问题"}],"reason":"说明","focus":40}，无问题时 violations 为空。`
        : reviewPrompt(j) },
      ...images.flatMap((image, i) => [
        {
          type: 'input_text',
          text: i < references.length ? '参考图' : i === references.length ? '候选原图' : '手机效果',
        },
        image,
      ]),
    ]
    const body = await modelJSON(
      { ...p, model, subject: mediaSubject(j), operation },
      p.base + '/responses',
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + p.key,
        },
        signal: AbortSignal.timeout(90000),
        body: JSON.stringify({
          model,
          ...(p.visionProvider === 'deepseek' && { reasoning: { effort: 'none' } }),
          input: [{ role: 'user', content }],
          text: { format: { type: 'json_object' } },
        }),
      },
    )
    const verdictText = body.output
      ?.flatMap((o) => o.content ?? [])
      .map((v) => v.text ?? '')
      .join('')
    if (!verdictText) throw Error('视觉模型没有返回验图意见')
    const r = JSON.parse(verdictText)
    if (
      !Array.isArray(r.violations) ||
      typeof r.reason !== 'string' ||
      !r.reason.trim() ||
      !Number.isFinite(r.focus) ||
      r.focus < 0 ||
      r.focus > 100
    )
      throw Error('验图意见不完整')
    const checks: Record<string, boolean> = Object.fromEntries(
      fields.map((k) => [k, true]),
    )
    const issues: string[] = []
    for (const issue of r.violations) {
      if (
        !fields.includes(issue?.field) ||
        typeof issue.detail !== 'string' ||
        !issue.detail.trim()
      )
        throw Error('验图缺陷无定位')
      checks[issue.field] = false
      issues.push(issue.detail)
    }
    return {
      checks,
      reason: (issues.length ? issues.join('；') : r.reason).slice(0, 400),
      focus: Math.round(r.focus),
    }
  }
  let assessment = await judge(primary, 'review')
  let secondModel, firstOpinion
  if (Object.values(assessment.checks).some((v) => !v)) {
    firstOpinion = assessment.reason
    secondModel = p.secondary
    assessment = await judge(secondModel, 'second-review')
  }
  const checks = assessment.checks
  const decision =
    !checks.identity || !checks.scene || !checks.anatomy || !checks.clean
      ? 'redraw'
      : !checks.crop
        ? isPortrait(j)
          ? 'redraw'
          : 'recrop'
        : 'pass'
  return {
    ...artifacts,
    model: primary,
    decision,
    ...assessment,
    ...(secondModel ? { secondModel, firstOpinion } : {}),
  }
}

const task = defineTask<Job, { phase: 'run' }, Result>({
  name: MEDIA_TASK_KIND,
  version: 1,
  initial: () => ({ phase: 'run' }),
  phases: {
    run: async (t, r, c) => {
      let receipt: ModelCallReceipt | undefined
      try {
        const j = t.input
        let result: Result
        if (j.art?.companionCard) {
          if (j.step === 'reference') {
            await cardReferences(j)
            result = {reference_sha:j.art.referenceDigest}
          } else if (j.step === 'generate') result = await generateCompanion(j, value => { receipt=value })
          else result = await companionReview(j)
        } else if (j.step === 'reference')
          result = j.art
            ? await configuredReference(j)
            : isPortrait(j)
              ? await preparePortrait(j)
              : await prepareReference(j)
        else if (j.step === 'generate') {
          const generated = await generate(j)
          result = {
            ...generated,
            ...(generated.prompt_sha && { placement: placement(j), anchor: j.art?.anchor }),
            ...(isPortrait(j)
              ? await portraitPreview(j, generated.image)
              : await crop(j)),
            reference_sha:
              isPortrait(j) || isBebopScene(j) ? j.referenceSHA : refHash,
            model: imageProfile(j).model,
          }
        } else if (j.step === 'recrop') {
          result = { ...await crop(j), focus: j.focus }
        } else result = await review(j)
        await r.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'completed', result },
          }),
          c,
        )
      } catch (e) {
        const detail = {
          ...(e instanceof MediaProviderError && {provider_error: e.detail}),
          ...(receipt && {receipt: {
            id: receipt.id, outcome: receipt.outcome, status: receipt.status ?? null,
            request: receipt.request ?? null, response: receipt.response ?? null,
          }}),
        }
        await r.commit(
          () => ({
            status: 'terminal',
            outcome: {
              status: 'failed',
              error: {
                message: e instanceof Error ? e.message : '图片任务失败',
                ...(Object.keys(detail).length > 0 && {detail}),
              },
            },
          }),
          c,
        )
      }
    },
  },
  abort: (_t, r, c) =>
    r.commit(() => ({ status: 'terminal', outcome: { status: 'aborted' } }), c),
})
export const mediaExtension = defineExtension({
  name: 'mio-media',
  tasks: [task],
})

function validArt(a: NonNullable<Job['art']>, batch: string | undefined) {
  if (a.companionCard) {
    return /^companion-[1-9]\d*$/.test(batch ?? '') && ['scene','portrait'].includes(a.kind) &&
      /^[a-f0-9]{64}$/.test(a.referenceDigest ?? '') && Array.isArray(a.references) && a.references.length <= 2 &&
      a.references.every(r=>/^[a-f0-9]{64}$/.test(r.public_sha)) && typeof a.brief==='string' && a.brief.trim().length>0
  }
  if (!/^cfg-[1-9]\d*$/.test(batch ?? '') || !['scene', 'portrait'].includes(a.kind)) return false
  if (a.placement !== undefined &&
      (!Object.hasOwn(artPlacements, a.placement) || (a.kind === 'portrait') !== (a.placement === 'portrait'))) return false
  if (a.placement === 'interaction' && !a.companion) return false
  if (a.companion && (a.kind !== 'scene' || !a.character || !a.companion.character || a.character === a.companion.character ||
      a.sourceSHA === a.companion.sourceSHA || !/^[a-f0-9]{64}$/.test(a.companion.sourceSHA))) return false
  if (!a.anchor) return true
  const { chapter, scene, place, source, quote, cast } = a.anchor
  return [chapter, scene, place, source, quote].every(v => typeof v === 'string' && v.trim()) &&
    Array.isArray(cast) && cast.every(name => typeof name === 'string' && name.trim())
}

export async function mediaStatus(harness: Harness, j: Job) {
  if (
    !Number.isInteger(j.slot) ||
    j.slot < 1 ||
    !Number.isInteger(position(j)) ||
    position(j) < 1 ||
    position(j) > (isPortrait(j) ? portraits.length : 9) ||
    (j.art ? !validArt(j.art, j.batch) : !['mio', 'bebop', 'bebop-portrait', 'bebop-e3'].includes(j.batch ?? 'mio')) ||
    (j.step === 'reference' && !isBebopScene(j) && !isPortrait(j)) ||
    ![1, 2].includes(j.round) ||
    !['reference', 'generate', 'review', 'recrop', 'recheck'].includes(
      j.step,
    ) ||
    !Number.isInteger(j.focus) ||
    j.focus < 0 ||
    j.focus > 100 ||
    typeof j.reason !== 'string' ||
    j.reason.length > 1000
  )
    throw Error('无效图片任务')
  const root = await harness.root(ctx)
  return root.commit(async (tx) => {
    let page = await tx.scanTasks({ kind: task.definition.name }, 100)
    const same = (t: (typeof page.items)[number]) => {
      const v = t.input as Job
      return (
        shaKey(v) === shaKey(j) &&
        (v.reviewVersion ?? 1) === (j.reviewVersion ?? 1) &&
        (!j.art?.companionCard || v.slot === j.slot && v.referenceSHA === j.referenceSHA) &&
        (v.attempt ?? 1) === (j.attempt ?? 1)
      )
    }
    let old = page.items.find(same)
    while (!old && page.next) {
      page = await tx.scanTasks({ kind: task.definition.name }, 100, page.next)
      old = page.items.find(same)
    }
    if (!old) {
      await tx.createTask(task, j, { ownership: { kind: 'conversation' } })
      return { state: 'running' }
    }
    if (old.state.status !== 'terminal') return { state: 'running' }
    const outcome = old.state.outcome
    return outcome.status === 'completed'
      ? { state: 'done', result: outcome.result }
      : {
          state: 'failed',
          ...(outcome.status === 'failed' && outcome.error.detail && { result: outcome.error.detail }),
          error:
            outcome.status === 'failed' ? outcome.error.message : 'Pi 任务中断',
        }
  }, ctx)
}
