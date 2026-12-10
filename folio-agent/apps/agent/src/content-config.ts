import { modelEndpoint } from './model-endpoint.ts'

export type ContentConnection = 'deepseek' | 'openai' | 'openai-compatible' | 'magpie'

const deepseekBase = 'https://api.deepseek.com'
const openaiBase = 'https://api.openai.com/v1'
const openaiHost = new URL(openaiBase).origin

function directConnection(env: NodeJS.ProcessEnv, origin?: string): Exclude<ContentConnection, 'magpie'> {
  const selected = env.CONTENT_AI_PROVIDER?.trim()
  if (selected) {
    if (selected !== 'deepseek' && selected !== 'openai' && selected !== 'openai-compatible') throw Error('CONTENT_AI_PROVIDER 无效')
    if (origin && ((selected === 'deepseek' && origin !== deepseekBase) || (selected === 'openai' && origin !== openaiHost)))
      throw Error('CONTENT_AI_BASE_URL 与所选供应商不匹配')
    if (selected === 'openai-compatible' && !origin)
      throw Error('openai-compatible 需要独立的 CONTENT_AI_BASE_URL')
    return selected
  }
  if (origin === deepseekBase) {
    // Before native DeepSeek, an explicit URL bound the content key and the
    // SQLite provider id (openai) to this same compatible endpoint.
    return env.CONTENT_AI_API_KEY && !env.DEEPSEEK_API_KEY ? 'openai-compatible' : 'deepseek'
  }
  if (origin) return origin === openaiHost ? 'openai' : 'openai-compatible'
  if (env.CONTENT_AI_API_KEY || env.CONTENT_AI_PROTOCOL === 'responses' || (env.CONTENT_AI_MODEL && !env.CONTENT_AI_MODEL.startsWith('deepseek-'))) return 'openai'
  if (env.DEEPSEEK_API_KEY || env.CONTENT_AI_MODEL?.startsWith('deepseek-')) return 'deepseek'
  return env.OPENAI_API_KEY || env.RESEARCH_OPENAI_API_KEY || env.RESEARCH_MODEL ? 'openai' : 'deepseek'
}

export function contentConfig(env = process.env) {
  const mode = env.CONTENT_AI_MODE || 'direct'
  if (mode === 'magpie') {
    const {base, local} = modelEndpoint(env.MAGPIE_BASE_URL || 'http://127.0.0.1:3425/v1', 'MAGPIE_BASE_URL', true)
    const model = env.MAGPIE_CONTENT_MODEL?.trim()
    const reviewModel = env.MAGPIE_CONTENT_REVIEW_MODEL?.trim() || model
    if (!model || !/^[^/\s]+\/\S+$/.test(model)) throw Error('需要配置 MAGPIE_CONTENT_MODEL 完整路由')
    if (!reviewModel || !/^[^/\s]+\/\S+$/.test(reviewModel)) throw Error('需要配置 MAGPIE_CONTENT_REVIEW_MODEL 完整路由')
    const key = env.MAGPIE_API_KEY || (local ? 'magpie' : '')
    if (!key) throw Error('远程网关需要 MAGPIE_API_KEY')
    return {purpose:'content', connection:'magpie', provider:'openai', gateway:true, protocol:'chat-completions',
      account:env.MAGPIE_ACCOUNT || 'magpie', base, key, model, reviewModel} as const
  }
  if (mode !== 'direct') throw Error('CONTENT_AI_MODE 无效')
  const configured = env.CONTENT_AI_BASE_URL ? modelEndpoint(env.CONTENT_AI_BASE_URL, 'CONTENT_AI_BASE_URL') : undefined
  const connection = directConnection(env, configured?.origin)
  const deepseek = connection === 'deepseek'
  const base = configured?.base || (deepseek ? deepseekBase : openaiBase)
  const key = deepseek ? env.DEEPSEEK_API_KEY : env.CONTENT_AI_API_KEY || (connection === 'openai' ? env.RESEARCH_OPENAI_API_KEY || env.OPENAI_API_KEY : undefined)
  if (!key) throw Error('需要配置 ' + (deepseek ? 'DEEPSEEK_API_KEY' : 'CONTENT_AI_API_KEY'))
  const model = env.CONTENT_AI_MODEL?.trim() || (deepseek ? 'deepseek-flash' : env.RESEARCH_MODEL || 'gpt-4.1-mini')
  const protocol = env.CONTENT_AI_PROTOCOL || (deepseek || env.CONTENT_AI_PROVIDER === 'openai-compatible' ? 'chat-completions' : 'responses')
  if ((protocol !== 'responses' && protocol !== 'chat-completions') || (deepseek && protocol !== 'chat-completions')) throw Error('CONTENT_AI_PROTOCOL 与所选供应商不匹配')
  return {purpose:'content', connection, provider:deepseek ? 'deepseek' : 'openai', gateway:false, protocol,
    account:env.CONTENT_AI_ACCOUNT || (deepseek ? 'deepseek' : 'default'), base, key, model, reviewModel:env.CONTENT_AI_REVIEW_MODEL?.trim() || model} as const
}

// OpenAI's hosted search, response retrieval and token counting require its official origin.
export function officialOpenAIConfig(env = process.env) {
  const explicit = env.CONTENT_AI_BASE_URL ? modelEndpoint(env.CONTENT_AI_BASE_URL, 'CONTENT_AI_BASE_URL') : undefined
  const contentIsOpenAI = env.CONTENT_AI_MODE !== 'magpie' && directConnection(env, explicit?.origin) === 'openai'
  const key = (contentIsOpenAI && env.CONTENT_AI_API_KEY) || env.RESEARCH_OPENAI_API_KEY || env.OPENAI_API_KEY
  if (!key) throw Error('来源恢复需要 OpenAI 官方凭据 RESEARCH_OPENAI_API_KEY 或 OPENAI_API_KEY')
  return {purpose:'content', gateway:false, base:openaiBase, key, account:contentIsOpenAI && env.CONTENT_AI_ACCOUNT || 'default',
    model:contentIsOpenAI && env.CONTENT_AI_MODEL || env.RESEARCH_MODEL || 'gpt-4.1-mini'} as const
}
