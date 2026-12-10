import type { VisionCountClient } from './episode-vision-count.ts'
import { visionConfig } from './vision-config.ts'
import { modelEndpoint } from './model-endpoint.ts'
import { contentConfig } from './content-config.ts'
import { MediaProviderError, mediaProviderFailure, mediaRequestId } from './media-provider-error.ts'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { validateStateDatabase } from './sqlite-runtime.ts'

const arkImageBase = 'https://ark.cn-beijing.volces.com/api/v3'

type Purpose = 'content' | 'image' | 'vision'
export function profile(purpose: Purpose, originalImage = false) {
  if (purpose === 'content') return contentConfig()
  if (purpose === 'vision') return visionConfig()
  const originalMode = originalImage ? process.env.ORIGINAL_MEDIA_AI_MODE : undefined
  const imageMode = originalMode || process.env.MEDIA_AI_MODE
  const preferArk = !imageMode && process.env.ARK_API_KEY && !process.env.MEDIA_AI_API_KEY
  if (imageMode === 'ark' || preferArk) {
    const key = process.env.ARK_API_KEY?.trim()
    if (!key) throw Error('需要配置 ARK_API_KEY')
    return {
      purpose, imageProvider: 'ark' as const, gateway: false,
      account: process.env.ARK_ACCOUNT || 'volcengine-ark',
      base: arkImageBase, key,
      model: process.env.ARK_IMAGE_MODEL?.trim() || 'doubao-seedream-5-5-261028',
    }
  }
  const mode = imageMode || 'direct'
  if (mode !== 'direct' && mode !== 'magpie') throw Error('MEDIA_AI_MODE 无效')
  const gateway = mode === 'magpie'
  const {base, local} = gateway
    ? modelEndpoint(process.env.MAGPIE_BASE_URL || 'http://127.0.0.1:3425/v1', 'MAGPIE_BASE_URL', true)
    : modelEndpoint(process.env.MEDIA_AI_BASE_URL || 'https://api.openai.com/v1', 'MEDIA_AI_BASE_URL')
  if (gateway) {
    const route = originalMode ? 'MAGPIE_ORIGINAL_IMAGE_MODEL' : 'MAGPIE_IMAGE_MODEL'
    const model = process.env[route]?.trim()
    if (!model || !/^[^/\s]+\/\S+$/.test(model)) throw Error('需要配置 ' + route + ' 完整路由')
    const key = process.env.MAGPIE_API_KEY || (local ? 'magpie' : '')
    if (!key) throw Error('远程网关需要 MAGPIE_API_KEY')
    return { purpose, gateway, account: process.env.MAGPIE_ACCOUNT || 'magpie', base, key, model }
  }
  const key = process.env.MEDIA_AI_API_KEY
  if (!key) throw Error('需要配置 MEDIA_AI_API_KEY')
  return {
    purpose, gateway, account: process.env.MEDIA_AI_ACCOUNT || 'default',
    base, key, model: process.env.MEDIA_AI_MODEL || 'gpt-image-2',
  }
}
type Meta = {
  visionProvider?: string
  imageProvider?: 'ark'
  gateway?: boolean
  account: string
  size?: string
  quality?: string
  purpose: Purpose
  base: string
  model: string
  subject: string
  operation: string
}
type Counts = Record<string, unknown>
type Receipt = {
  usage?: Counts
  model?: string
  id?: string
  status?: string
  error?: unknown
  data?: { b64_json?: string; url?: string; error?: unknown }[]
  output?: { content?: { text?: string }[] }[]
}
let db: DatabaseSync | undefined
export function closeUsage() {
  db?.close()
  db = undefined
}

export function openUsage(dir: string) {
  const path = join(dir, 'model-usage.sqlite')
  validateStateDatabase(path)
  closeUsage()
  db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS outbox (event_id TEXT PRIMARY KEY, payload TEXT NOT NULL)`)
  } catch (error) {
    closeUsage()
    throw error
  }
}

function usageDb() {
  if (!db) throw Error('Usage outbox is closed')
  return db
}
function append(payload: object) {
  usageDb().prepare('INSERT INTO outbox VALUES(?,?)').run(
    randomUUID(),
    JSON.stringify(payload),
  )
}
export function pendingUsage() {
  return usageDb()
    .prepare('SELECT event_id,payload FROM outbox ORDER BY rowid LIMIT 50')
    .all()
    .map((r) => ({
      event_id: r.event_id,
      event: JSON.parse(String(r.payload)),
    }))
}
export function acknowledgeUsage(ids: string[]) {
  const db = usageDb()
  const del = db.prepare('DELETE FROM outbox WHERE event_id=?')
  db.exec('BEGIN')
  try {
    for (const id of ids) del.run(id)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}
function counters(value: unknown, depth = 0): Counts | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return
  const kept: Counts = {}
  for (const [k, v] of Object.entries(value)) {
    if (k.length > 64) continue
    if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) kept[k] = v
    else if (depth < 2 && v && typeof v === 'object' && !Array.isArray(v))
      kept[k] = counters(v, depth + 1)
  }
  return kept
}
function imageCount(meta: Meta, body?: Receipt) {
  if (meta.purpose !== 'image') return
  const data = Array.isArray(body?.data) ? body.data : undefined
  if (meta.imageProvider !== 'ark') return data?.length
  // Ark includes failed items in data. Its successful image counter remains
  // available in the untouched numeric usage breakdown for reconciliation.
  const generated = body?.usage?.generated_images
  if (!data?.some(item => item?.error) && typeof generated === 'number' && Number.isSafeInteger(generated) && generated >= 0)
    return generated
  return data?.filter(item => !item?.error && (item?.b64_json || item?.url)).length
}

function start(m: Meta, idempotencyKey?: string | null) {
  const event = {
    id: randomUUID(),
    purpose: m.purpose,
    account: m.account,
    size: m.size,
    quality: m.quality,
    idempotency_key: idempotencyKey || undefined,
    endpoint: m.base,
    model: m.model,
    subject: m.subject,
    operation: m.operation,
    started: new Date().toISOString(),
  }
  append({ ...event, outcome: 'started' })
  const finish = (
    res?: Response,
    body?: Receipt,
    complete = true,
    providerFailed = false,
  ) => {
    const result = {
      ...event,
      finished: new Date().toISOString(),
      outcome:
        !res || !complete
          ? 'unknown'
          : res.ok
            ? providerFailed
              ? 'provider_error'
              : 'ok'
            : 'http_error',
      status: res?.status,
      request: res && mediaRequestId(res, m.imageProvider === 'ark'),
      response: typeof body?.id === 'string' ? body.id : undefined,
      resolved: typeof body?.model === 'string' ? body.model : undefined,
      usage: complete ? counters(body?.usage) : undefined,
      images: complete ? imageCount(m, body) : undefined,
    }
    append(result)
    return result
  }
  return Object.assign(finish, { id: event.id })
}

let configuredCount: { client: VisionCountClient; lifetime: AbortController } | undefined
export function configureVisionCount(client: VisionCountClient | undefined) {
  const previous = configuredCount
  configuredCount = undefined
  previous?.lifetime.abort()
  if (!client) return
  const lifetime = new AbortController()
  configuredCount = {
    lifetime,
    async client(body, parent) {
      const signal = parent ? AbortSignal.any([parent, lifetime.signal]) : lifetime.signal
      signal.throwIfAborted()
      const count = await client(body, signal)
      signal.throwIfAborted()
      return count
    },
  }
}

type BudgetOptions = { countClient?: VisionCountClient; countEnabled?: () => boolean }

async function budgetDispatch(meta: Meta, init: RequestInit, options?: BudgetOptions) {
  const signal = init.signal ?? undefined
  signal?.throwIfAborted()
  const noop = async (_body?:Receipt, _complete?:boolean) => {}
  if((process.env.EPISODE_CALL_BUDGET !== 'required' && !existsSync('/state/episode-budget.required')) || !/^(research|media):/.test(meta.subject))return noop
  const call=randomUUID()
  const endpoint=process.env.EPISODE_BUDGET_URL || 'http://127.0.0.1:14328'
  const post = (path: string, body: unknown, parent?: AbortSignal) => {
    const timeout = AbortSignal.timeout(10000)
    return fetch(endpoint + path, { method: 'POST', body: JSON.stringify(body),
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout })
  }
  const text=typeof init.body==='string'?init.body:''
  const episodeWriting=meta.subject.startsWith('research:') && ['write','review'].includes(meta.operation)
  const limit=meta.purpose==='vision'?1024:episodeWriting?1536:4096
  let allowance=meta.purpose==='content'?Buffer.byteLength(text)+limit+1024:16000
  const client = options && 'countClient' in options ? options.countClient : configuredCount?.client
  const enabled = options?.countEnabled ?? (() => existsSync('/state/episode-vision-count.enabled'))
  if (meta.purpose === 'vision' && meta.visionProvider !== 'deepseek' && client && enabled()) {
    try {
      const count = await client(text, signal)
      if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0) allowance = count + limit + 128
    } catch { /* A failed count uses the existing full reservation. */ }
  }
  signal?.throwIfAborted()
  const result=await post('/reserve',{subject:meta.subject,call,step:meta.operation,allowance},signal)
  if(!result.ok)throw Error('分集预算未获预留 HTTP '+result.status)
  const owner=await result.json()
  if(owner==='unmanaged')return noop
  if(meta.purpose!=='image'){
    const payload=JSON.parse(text)
    if('max_completion_tokens' in payload)payload.max_completion_tokens=limit
    else if('input' in payload)payload.max_output_tokens=limit
    else payload.max_tokens=limit
    init.body=JSON.stringify(payload)
  }
  return async (body?:Receipt,complete=true)=>{
    const u=body?.usage
    const tokens=u?.total_tokens??(typeof u?.input_tokens==='number'&&typeof u.output_tokens==='number'?u.input_tokens+u.output_tokens:null)
    const reply=await post('/settle',{owner,call,tokens:complete&&typeof tokens==='number'&&tokens>0?tokens:null})
    if(!reply.ok)throw Error('分集用量结算失败，预留已保留')
  }
}

// Consume the provider response once. Record it before image validation or review parsing.
export async function modelJSON(
  meta: Meta,
  url: string,
  init: RequestInit,
  onReceipt?: (receipt: ModelCallReceipt) => void,
  budget?: BudgetOptions,
): Promise<Receipt> {
  if (meta.imageProvider === 'ark' && url !== arkImageBase + '/images/generations')
    throw Error('方舟图片请求地址与官方端点不一致')
  const settle=await budgetDispatch(meta,init,budget)
  const finish = start(meta, new Headers(init.headers).get('idempotency-key'))
  let res: Response | undefined,
    body: Receipt | undefined,
    complete = false
  let arkError: unknown
  try {
    init.signal?.throwIfAborted()
    res = await fetch(url, { ...init, redirect: 'error' })
    if (!res.ok) {
      body = await res.json().catch(() => undefined)
      complete = true
      if (meta.subject.startsWith('media:')) throw new MediaProviderError(mediaProviderFailure(res, body?.error, url, meta.model))
      throw Error('模型服务 HTTP ' + res.status)
    }
    const result: Receipt = await res.json()
    // Magpie Images synthesizes three zero counters when its upstream omitted usage.
    // Keep the image count, without treating that unknown cost as measured zero.
    const u = result.usage
    const unknownImageUsage = meta.purpose === 'image' && meta.gateway
      && result.data?.length && u?.input_tokens === 0 && u?.output_tokens === 0 && u?.total_tokens === 0
    body = unknownImageUsage ? { ...result, usage: undefined } : result
    complete = true
    if (meta.imageProvider === 'ark') {
      arkError = body.error || (Array.isArray(body.data) && body.data.find(item => item?.error)?.error)
      if (arkError) throw new MediaProviderError(mediaProviderFailure(res, arkError, url, meta.model))
    }
    return result
  } finally {
    try {
      await settle(body,complete)
    } catch (error) {
      // An issued request keeps its reservation. Preserve the upstream HTTP
      // failure for media triage even when its independent settlement fails.
      if (!meta.subject.startsWith('media:') || !res || (res.ok && !arkError)) throw error
      console.warn('图片请求结算待核对', meta.subject, res.status)
    } finally {
      const receipt = finish(res, body, complete, body?.status === 'failed' || Boolean(body?.error) || Boolean(arkError))
      onReceipt?.(receipt)
    }
  }
}

// Pi can perform multiple turns and transport retries for one durable step.
// Observe each actual HTTP dispatch, including a final streaming usage receipt.
export type ModelCallReceipt = ReturnType<ReturnType<typeof start>>
// 单次规划调用预留 16000 token、输出上限 2048。日文与中文正文约每字 3 字节、每字不超过 1 token，
// 40000 字节仍在预留之内，同时容得下两份各 6000 字的分集来源。
const planInputBytes = 40000
const pendingStreams = new Set<{ signal?: AbortSignal; promise: Promise<void> }>()

export async function waitForStreamUsage(signal?: AbortSignal) {
  await Promise.all([...pendingStreams].filter(dispatch => !signal || dispatch.signal === signal).map(dispatch => dispatch.promise))
}

export function streamFetch(
  meta: Meta,
  onReceipt?: (receipt: ModelCallReceipt) => void,
  stageSignal?: AbortSignal,
  budget?: BudgetOptions,
): typeof fetch {
  let sent = false
  return async (input, init) => {
    if (meta.subject.startsWith('plan:')) {
      if (sent) throw Error('再次规划调用需要独立预算预留')
      if (typeof init?.body !== 'string' || Buffer.byteLength(init.body) > planInputBytes)
        throw Error('规划输入超过预留范围')
      const payload = JSON.parse(init.body)
      if ('max_completion_tokens' in payload) payload.max_completion_tokens = 2048
      else if ('max_output_tokens' in payload || String(input).endsWith('/responses')) payload.max_output_tokens = 2048
      else payload.max_tokens = 2048
      init = {...init, body:JSON.stringify(payload)}
      sent = true
    }
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.origin !== new URL(meta.base).origin)
      throw Error('模型请求地址与配置不一致')
    const signals = [stageSignal, init?.signal, input instanceof Request ? input.signal : undefined]
      .filter((signal): signal is AbortSignal => Boolean(signal))
    const signal = signals.length ? AbortSignal.any(signals) : undefined
    init = { ...init, signal }
    const settle = await budgetDispatch(meta, init, budget)
    const finish = start(meta)
    let finalized!: () => void
    const promise = new Promise<void>(resolve => { finalized = resolve })
    const dispatch = { signal: stageSignal, promise }
    pendingStreams.add(dispatch)
    let finalizing: Promise<void> | undefined
    let settlementFailure: unknown
    function finalize(res?: Response, receipt?: Receipt, complete = false, providerFailed = false, publish = false) {
      return finalizing ??= Promise.resolve().then(async () => {
        try {
          await settle(receipt, complete)
        } catch (error) {
          settlementFailure = error
          console.warn('[agent] usage settlement failed', { callId: finish.id })
          throw error
        } finally {
          const recorded = finish(res, receipt, complete, providerFailed)
          if (publish) onReceipt?.(recorded)
        }
      }).finally(() => {
        pendingStreams.delete(dispatch)
        finalized()
      })
    }

    async function finalizeAfterError(error: unknown, result: Promise<void>) {
      try {
        await result
      } catch (failure) {
        if (failure !== error && failure !== settlementFailure) {
          return new AggregateError([error, failure], 'Provider and usage finalization failed')
        }
      }
      return error
    }

    let res: Response
    try {
      signal?.throwIfAborted()
      res = await fetch(input, { ...init, redirect: 'error' })
    } catch (error) {
      throw await finalizeAfterError(error, finalize())
    }
    if (!res.ok) {
      let body: Receipt | undefined
      try { body = await res.clone().json() } catch { /* HTTP status is authoritative. */ }
      await finalize(res, body, true)
      return res
    }
    if (!res.body) {
      await finalize(res)
      return res
    }
    let reader: ReadableStreamDefaultReader<Uint8Array>
    try {
      reader = res.body.getReader()
    } catch (error) {
      throw await finalizeAfterError(error, finalize(res))
    }
    let decoder: TextDecoder | undefined
    let line = ''
    let receipt: Receipt | undefined
    let terminal = false
    let providerFailed = false
    function observe(data: string) {
      if (!data.startsWith('data:')) return
      const s = data.slice(5).trim()
      if (s === '[DONE]') {
        terminal = true
        return
      }
      try {
        const obj = JSON.parse(s)
        const b = obj.response ?? obj
        // Responses may expose provisional counters before its terminal frame.
        // Chat Completions supplies final usage in a separate chunk.
        if (!receipt || (!obj.type && b.usage))
          receipt = {
            id: b.id ?? receipt?.id,
            model: b.model ?? receipt?.model,
            usage: obj.type ? undefined : b.usage,
          }
        if (obj.type === 'response.failed' || obj.type === 'error' || obj.error) providerFailed = true
        if (
          [
            'response.completed',
            'response.incomplete',
            'response.failed',
            'error',
          ].includes(obj.type)
        ) {
          receipt = b
          terminal = true
        }
      } catch {
        /* Truncated SSE frames have no authoritative usage. */
      }
    }
    const end = () => finalize(res, receipt, terminal, providerFailed, terminal)
    const abort = () => {
      // Wakes a stalled read even when the transport returns a custom response body.
      void reader.cancel(signal?.reason).catch(() => {})
      void end().catch(() => {})
    }
    const detach = () => signal?.removeEventListener('abort', abort)
    const body = new ReadableStream<Uint8Array>({
      start() {
        if (signal?.aborted) abort()
        else signal?.addEventListener('abort', abort, { once: true })
      },
      async pull(controller) {
        let item: ReadableStreamReadResult<Uint8Array>
        try {
          signal?.throwIfAborted()
          item = await reader.read()
          signal?.throwIfAborted()
        } catch (error) {
          detach()
          controller.error(await finalizeAfterError(error, end()))
          return
        }
        try {
          decoder ??= new TextDecoder()
          if (item.done) {
            observe(line + decoder.decode())
            await end()
            detach()
            controller.close()
            return
          }
          const lines = (line + decoder.decode(item.value, { stream: true })).split('\n')
          line = lines.pop()!
          for (const value of lines) observe(value)
          if (terminal) await end()
          controller.enqueue(item.value)
        } catch (error) {
          detach()
          void reader.cancel(error).catch(() => {})
          controller.error(await finalizeAfterError(error, finalizing ?? finalize(res, receipt)))
        }
      },
      async cancel(reason) {
        detach()
        const result = end()
        // Attach immediately while the upstream cancellation is pending.
        void result.catch(() => {})
        try {
          await reader.cancel(reason)
        } catch (error) {
          throw await finalizeAfterError(error, result)
        }
        await result
      },
    })
    return new Response(body, {
      status: res.status,
      statusText: res.statusText,
      headers: res.headers,
    })
  }
}
