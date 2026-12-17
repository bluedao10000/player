import { visionConfig } from './vision-config.ts'
import { MediaProviderError } from './media-provider-error.ts'
import { companionRenditions } from './companion-card-media.ts'
import { modelJSON, imageConfig, type ModelCallReceipt } from './model-api.ts'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import sharp from 'sharp'
import { isRecord } from './record.ts'
import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context'
import {
  defineExtension,
  defineTask,
  type Harness,
} from '@earendil-works/pi-durable'

export const mediaDir = process.env.FOLIO_MEDIA_DIR || '/media'
const hash = (buf: Buffer) => createHash('sha256').update(buf).digest('hex')
const isDigest = (s: unknown) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)

export type MediaJob = {
  batch: string
  position: 1
  slot: number
  round: number
  step: 'reference' | 'generate' | 'review'
  attempt: number
  reviewVersion?: number
  referenceSHA: string
  art: {
    companionCard: true
    kind: 'scene' | 'portrait'
    series: string
    brief: string
    imageModel: string
    referenceDigest: string
    references: { public_sha: string; image: string }[]
  }
}

export function isMediaJob(j: unknown): j is MediaJob {
  if (!isRecord(j) || !isRecord(j.art)) return false
  const art = j.art
  return typeof j.slot === 'number' && Number.isSafeInteger(j.slot) && j.slot > 0 &&
    j.batch === 'companion-' + j.slot && j.position === 1 && (j.round === 1 || j.round === 2) &&
    (j.step === 'reference' || j.step === 'generate' || j.step === 'review') &&
    (j.attempt === 1 || (j.step === 'review' && j.attempt === 2)) &&
    (j.reviewVersion === undefined || j.reviewVersion === 2 || j.reviewVersion === 3) &&
    art.companionCard === true && (art.kind === 'scene' || art.kind === 'portrait') &&
    typeof art.series === 'string' && art.series.trim().length > 0 &&
    typeof art.brief === 'string' && art.brief.trim().length > 0 &&
    typeof art.imageModel === 'string' && /^[a-zA-Z0-9._-]{1,96}$/.test(art.imageModel) &&
    isDigest(art.referenceDigest) && art.referenceDigest === j.referenceSHA &&
    Array.isArray(art.references) && art.references.length <= 2 &&
    art.references.every(r => isRecord(r) && isDigest(r.public_sha) && typeof r.image === 'string')
}

type Generation = {
  image: string
  sha: string
  reference_sha: string
  model: string
  receipt: ModelCallReceipt
}

type Result = Generation | { reference_sha: string } | Awaited<ReturnType<typeof companionReview>>

const isPortrait = (j: MediaJob) => j.art.kind === 'portrait'
const key = (j: MediaJob) => `${j.batch}-${j.position}-r${j.round}`
const mediaSubject = (j: MediaJob) => `media:${j.slot}:r${j.round}:${j.step}:a${j.attempt}`

async function save(name: string, data: Buffer) {
  const p = join(mediaDir, name)
  const temp = p + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, data, { mode: 0o600 })
    await rename(temp, p)
  } finally {
    await rm(temp, { force: true })
  }
}

async function cardReferences(j: MediaJob): Promise<Buffer[]> {
  return Promise.all(j.art.references.map(async entry => {
    let data: Buffer
    if (entry.image === '/art/companion/' + entry.public_sha + '.webp') {
      const origin = process.env.COMPANION_MEDIA_REFERENCE_API
      if (!origin) throw Error('需要设置设定卡参考图读取端点')
      const url = new URL('/api/v1/reader/companion-art/' + entry.public_sha + '/desktop', origin)
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) })
      if (!response.ok || response.headers.get('content-type') !== 'image/webp') throw Error('设定卡参考图无法读取')
      data = Buffer.from(await response.arrayBuffer())
    } else {
      data = await readFile(join(mediaDir, 'companion-reference-' + entry.public_sha + '.webp'))
    }
    if (data.length > 1_200_000 || hash(data) !== entry.public_sha) throw Error('设定卡参考图字节不合规')
    return data
  }))
}

async function generateCompanion(j: MediaJob, onReceipt: (receipt: ModelCallReceipt) => void): Promise<Generation> {
  const image = key(j) + '.png'
  const manifest = join(mediaDir, image + '.receipt.json')
  if (existsSync(manifest)) {
    const saved: Generation = JSON.parse(await readFile(manifest, 'utf8'))
    if (saved.sha !== hash(await readFile(join(mediaDir, image))) ||
        saved.model !== j.art.imageModel || saved.reference_sha !== j.referenceSHA)
      throw Error('原图与上游回执不匹配')
    return saved
  }
  const p = imageConfig(j.art.imageModel)
  const refs = await cardReferences(j)
  const prompt = [
    `为《${j.art.series}》读者制作一幅独立的${isPortrait(j) ? '人物肖像' : '场景插画'}。`,
    j.art.brief, '横竖裁切都保留主体。画面只含说明需要的元素，不画文字、按钮、边框和关系线。',
  ].join('\n')
  const idempotency = key(j) + '-' + j.referenceSHA
  // Never reissue a paid generation after an interruption with an unknown outcome.
  await writeFile(join(mediaDir, image + '.requested'), idempotency, { flag: 'wx', mode: 0o600 })
  let receipt: ModelCallReceipt | undefined
  const images = refs.map(b => 'data:image/webp;base64,' + b.toString('base64'))
  const data = await modelJSON({ ...p, subject: mediaSubject(j), operation: 'generate', size: '2K' },
    p.base + '/images/generations', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + p.key, 'Content-Type': 'application/json', 'Idempotency-Key': idempotency },
      body: JSON.stringify({
        model: p.model, prompt, size: '2K', output_format: 'png', response_format: 'b64_json', watermark: true,
        ...(images.length > 0 && { image: images.length === 1 ? images[0] : images }),
      }),
      signal: AbortSignal.timeout(240000),
    }, value => { receipt = value; onReceipt(value) })
  if (data.data?.length !== 1 || !data.data[0].b64_json || !receipt || receipt.outcome !== 'ok')
    throw Error('方舟未返回单张可核验原图')
  const bytes = Buffer.from(data.data[0].b64_json, 'base64')
  const meta = await sharp(bytes, { limitInputPixels: 12_000_000 }).metadata()
  if (meta.format !== 'png' || !meta.width || !meta.height || Math.min(meta.width, meta.height) < 512)
    throw Error('方舟原图格式或尺寸不符')
  const result = { image, sha: hash(bytes), reference_sha: j.referenceSHA, model: p.model, receipt }
  await save(image, bytes)
  await save(image + '.receipt.json', Buffer.from(JSON.stringify(result)))
  return result
}

async function companionReview(j: MediaJob) {
  const name = key(j) + '.png'
  const saved: Generation = JSON.parse(await readFile(join(mediaDir, name + '.receipt.json'), 'utf8'))
  const original = await readFile(join(mediaDir, name))
  const providerID = saved.receipt?.response || saved.receipt?.request
  if (!providerID || saved.receipt.outcome !== 'ok' ||
      saved.reference_sha !== j.referenceSHA || saved.model !== j.art.imageModel)
    throw Error('方舟原图缺少可追溯回执')
  const renditions = await companionRenditions(original, saved.sha, j.slot, j.round, isPortrait(j), providerID)
  const phone = key(j) + '-labeled-phone.webp'
  const preview = Buffer.from(renditions.find(r => r.kind === 'phone')!.body, 'base64')
  await save(phone, preview)
  const references = await cardReferences(j)
  const input = [...references, original, preview]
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
      { type: 'input_text', text: `按下列五项验收设定卡：identity（主体与说明或提供的参考相符）、scene（地点、动作和道具正确）、anatomy（人物若出现形体自然）、clean（图面无多余文字和界面，允许交付图角标）、crop（手机图主体完整且角标可读）。任务：${j.art.brief}。前 ${references.length} 张为参考，最后两张为原图与手机图。只输出 JSON {"violations":[{"field":"scene","detail":"具体问题"}],"reason":"说明","focus":40}，无问题时 violations 为空。` },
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
    let r
    try {
      r = JSON.parse(verdictText)
    } catch {
      throw Error('验图意见格式错误')
    }
    if (
      !Array.isArray(r?.violations) ||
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
    phone, sha: saved.sha,
    ...(decision === 'pass' && { renditions }),
    model: primary,
    decision,
    ...assessment,
    ...(secondModel ? { secondModel, firstOpinion } : {}),
  }
}

const task = defineTask<MediaJob, { phase: 'run' }, Result>({
  // Persisted by Pi as the task kind. Keep it stable so pending polls find their receipts.
  name: 'tidepost.media-candidate',
  version: 1,
  initial: () => ({ phase: 'run' }),
  phases: {
    run: async (t, r, c) => {
      let receipt: ModelCallReceipt | undefined
      try {
        const j = t.input
        if (!isMediaJob(j)) throw Error('无效图片任务')
        let result: Result
        if (j.step === 'reference') {
          await cardReferences(j)
          result = { reference_sha: j.art.referenceDigest }
        } else if (j.step === 'generate') {
          result = await generateCompanion(j, value => { receipt = value })
        } else {
          result = await companionReview(j)
        }
        await r.commit(
          () => ({
            status: 'terminal',
            outcome: { status: 'completed', result },
          }),
          c,
        )
      } catch (e) {
        const detail = {
          ...(e instanceof MediaProviderError && { provider_error: e.detail }),
          ...(receipt && { receipt: {
            id: receipt.id, outcome: receipt.outcome, status: receipt.status ?? null,
            request: receipt.request ?? null, response: receipt.response ?? null,
          } }),
        }
        await r.commit(
          () => ({
            status: 'terminal',
            outcome: {
              status: 'failed',
              error: {
                message: e instanceof Error ? e.message : '图片任务失败',
                ...(Object.keys(detail).length > 0 && { detail }),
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
  name: 'companion-media',
  tasks: [task],
})

export async function mediaStatus(harness: Harness, j: MediaJob) {
  const root = await harness.root(ctx)
  return root.commit(async (tx) => {
    let page = await tx.scanTasks({ kind: task.definition.name }, 100)
    const same = (t: (typeof page.items)[number]) => {
      const v = t.input as MediaJob
      return v.art?.companionCard && v.slot === j.slot && v.round === j.round && v.step === j.step &&
        v.referenceSHA === j.referenceSHA && v.attempt === j.attempt && v.reviewVersion === j.reviewVersion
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
