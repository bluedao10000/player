import { MediaProviderError, mediaProviderFailure, mediaRequestId } from './media-provider-error.ts'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { validateStateDatabase } from './sqlite-runtime.ts'

const arkImageBase = 'https://ark.cn-beijing.volces.com/api/v3'

export function imageConfig(model: string) {
  const key = process.env.ARK_API_KEY?.trim()
  if (!key) throw Error('需要配置 ARK_API_KEY')
  return {
    purpose: 'image' as const,
    account: process.env.ARK_ACCOUNT || 'volcengine-ark',
    base: arkImageBase, key, model,
  }
}

type Meta = {
  account: string
  size?: string
  purpose: 'image' | 'vision'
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
      request: res && mediaRequestId(res, m.purpose === 'image'),
      response: typeof body?.id === 'string' ? body.id : undefined,
      resolved: typeof body?.model === 'string' ? body.model : undefined,
      usage: complete ? counters(body?.usage) : undefined,
      images: complete ? imageCount(m, body) : undefined,
    }
    append(result)
    return result
  }
  return finish
}

export type ModelCallReceipt = ReturnType<ReturnType<typeof start>>

async function budgetDispatch(meta: Meta, init: RequestInit) {
  const signal = init.signal ?? undefined
  signal?.throwIfAborted()
  if (process.env.EPISODE_CALL_BUDGET !== 'required' && !existsSync('/state/episode-budget.required')) return
  const call = randomUUID()
  const endpoint = process.env.EPISODE_BUDGET_URL || 'http://127.0.0.1:14328'
  const post = (path: string, body: unknown, parent?: AbortSignal) => {
    const timeout = AbortSignal.timeout(10000)
    return fetch(endpoint + path, { method: 'POST', body: JSON.stringify(body),
      signal: parent ? AbortSignal.any([parent, timeout]) : timeout })
  }
  const result = await post('/reserve', { subject: meta.subject, call, step: meta.operation, allowance: 16000 }, signal)
  if (!result.ok) throw Error('分集预算未获预留 HTTP ' + result.status)
  const owner = await result.json()
  if (owner === 'unmanaged') return
  if (meta.purpose === 'vision' && typeof init.body === 'string') {
    init.body = JSON.stringify({ ...JSON.parse(init.body), max_output_tokens: 1024 })
  }
  return async (body?: Receipt, complete = true) => {
    const u = body?.usage
    const tokens = u?.total_tokens ?? (typeof u?.input_tokens === 'number' && typeof u.output_tokens === 'number'
      ? u.input_tokens + u.output_tokens : null)
    const reply = await post('/settle', { owner, call, tokens: complete && typeof tokens === 'number' && tokens > 0 ? tokens : null })
    if (!reply.ok) throw Error('分集用量结算失败，预留已保留')
  }
}

// Consume the provider response once. Record it before image validation or review parsing.
export async function modelJSON(
  meta: Meta,
  url: string,
  init: RequestInit,
  onReceipt?: (receipt: ModelCallReceipt) => void,
): Promise<Receipt> {
  if (meta.purpose === 'image' && url !== arkImageBase + '/images/generations')
    throw Error('方舟图片请求地址与官方端点不一致')
  const settle = await budgetDispatch(meta, init)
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
      throw new MediaProviderError(mediaProviderFailure(res, body?.error, url, meta.model))
    }
    body = await res.json()
    if (!body || typeof body !== 'object') throw Error('模型返回了无效数据')
    complete = true
    if (meta.purpose === 'image') {
      arkError = body.error || (Array.isArray(body.data) && body.data.find(item => item?.error)?.error)
      if (arkError) throw new MediaProviderError(mediaProviderFailure(res, arkError, url, meta.model))
    }
    return body
  } finally {
    try {
      await settle?.(body, complete)
    } catch (error) {
      // An issued request keeps its reservation. Preserve the upstream HTTP
      // failure for media triage even when its independent settlement fails.
      if (!res || (res.ok && !arkError)) throw error
      console.warn('图片请求结算待核对', meta.subject, res.status)
    } finally {
      const receipt = finish(res, body, complete, body?.status === 'failed' || Boolean(body?.error) || Boolean(arkError))
      onReceipt?.(receipt)
    }
  }
}
