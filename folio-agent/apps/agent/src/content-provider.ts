import { createHash } from 'node:crypto'
import type { Model, StreamOptions } from '@earendil-works/pi-ai'
import { createProvider, type MutableModels } from '@earendil-works/pi-ai/models'
import { deepseekProvider } from '@earendil-works/pi-ai/providers/deepseek'
import { openaiProvider } from '@earendil-works/pi-ai/providers/openai'
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { contentConfig } from './content-config.ts'
import { streamFetch, type ModelCallReceipt } from './model-api.ts'

export function contentProvider(run: string, phase: string, scope = 'research', structured = false, onReceipt?: (receipt: ModelCallReceipt) => void, stageSignal?: AbortSignal) {
  const p = contentConfig()
  const deepseek = p.connection === 'deepseek'
  const native = deepseek ? deepseekProvider() : openaiProvider()
  const api = p.protocol === 'responses' ? 'openai-responses' : 'openai-completions'
  const streams = deepseek ? native : p.protocol === 'responses' ? openAIResponsesApi() : openAICompletionsApi()
  const catalog = native.getModels()
  const models = [...new Set([p.model, p.reviewModel])].map((id): Model<typeof api> => {
    // The native catalog calls the V4.1 Flash endpoint deepseek-flash. Preserve
    // the requested identifier on the wire when an installation uses its alias.
    const template = catalog.find(m => m.id === id || (deepseek && id === 'deepseek-v4-flash' && m.id === 'deepseek-flash'))
    return {
      ...(template ?? {
        input: ['text'], reasoning: deepseek, contextWindow: 32000, maxTokens: 4096,
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0},
        ...(deepseek && {compat: {thinkingFormat: 'deepseek', maxTokensField: 'max_tokens', supportsStore: false,
          supportsDeveloperRole: false, requiresReasoningContentOnAssistantMessages: true}}),
      }),
      id, name: template?.name ?? id, api, baseUrl: p.base, provider: p.provider,
      ...(p.gateway && {compat: {supportsUsageInStreaming: true}}),
    }
  })
  const transports = new Map(models.map(({id}) => [id, streamFetch({
    ...p, model: id, subject: scope + ':' + run, operation: phase,
  }, onReceipt, stageSignal)]))
  const transport = <T extends StreamOptions>(id: string, options?: T) => ({
    ...options,
    ...(stageSignal && { signal: options?.signal ? AbortSignal.any([stageSignal, options.signal]) : stageSignal }),
    fetch: transports.get(id)!,
    ...(p.gateway && (id === 'volcengine/kimi-k3.1-pro' || id === 'volcengine/deepseek-v4.1-flash') ? {
      onPayload: async (payload: unknown, selected: Parameters<NonNullable<StreamOptions['onPayload']>>[1]) => ({
        ...((await options?.onPayload?.(payload, selected) ?? payload) as Record<string, unknown>),
        thinking: {type: 'disabled'},
        ...(structured ? {response_format: {type: 'json_object'}} : {}),
      }),
    } : {}),
  })
  return createProvider({
    id: p.provider, name: deepseek ? native.name : undefined, baseUrl: p.base, models,
    auth: {apiKey: {name: 'Content API', resolve: async () => ({auth: {apiKey: p.key}})}},
    api: {
      stream: (m, c, o) => streams.stream(m, c, transport(m.id, o)),
      streamSimple: (m, c, o) => streams.streamSimple(m, c, transport(m.id, o)),
    },
  })
}

// Older releases stored only openai/model. Their original host is knowable
// only from the operator's unchanged legacy settings. New checkpoints also
// bind the endpoint, protocol and billing account, including on compatible
// hosts that deliberately expose identical model names. Keys may be rotated.
export function registerDurableContent(models: MutableModels, run: string, phase: string, scope: string, structured = false, stageSignal?: AbortSignal) {
  const config = contentConfig()
  const provider = contentProvider(run, phase, scope, structured, undefined, stageSignal)
  const identity = [config.connection, config.base, config.protocol, config.account]
  const route = config.connection + '@' + createHash('sha256').update(JSON.stringify(identity)).digest('hex').slice(0,24)
  const allowLegacy = provider.id === 'openai' && !process.env.CONTENT_AI_PROVIDER
  models.setProvider(allowLegacy ? provider : {...provider, getModels:() => []})
  // Pi looks up the persisted route and streams the returned native model
  // through its real provider. This alias is confined to durable model lookup.
  models.setProvider({...provider, id:route})
  return {generate:{provider:route,modelId:config.model}, review:{provider:route,modelId:config.reviewModel}}
}
