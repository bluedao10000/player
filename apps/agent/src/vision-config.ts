function modelEndpoint(value: string) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || url.hash || url.search ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) throw Error('VISION_AI_BASE_URL 无效')
  return { base: url.href.replace(/\/$/, ''), origin: url.origin }
}

const deepseek = 'https://api.deepseek.com'
const openai = 'https://api.openai.com/v1'
const openaiOrigin = new URL(openai).origin

function visionProvider(env: NodeJS.ProcessEnv, origin?: string) {
  if (env.VISION_AI_PROVIDER?.trim()) return env.VISION_AI_PROVIDER.trim()
  if (origin === deepseek) return 'deepseek'
  if (origin) return origin === openaiOrigin ? 'openai' : 'openai-compatible'
  const model = env.VISION_AI_MODEL?.trim()
  if (env.VISION_AI_API_KEY || (model && !model.startsWith('deepseek-'))) return 'openai'
  if (env.DEEPSEEK_API_KEY || model?.startsWith('deepseek-')) return 'deepseek'
  return env.OPENAI_API_KEY ? 'openai' : 'deepseek'
}

export function visionConfig(env = process.env) {
  const endpoint = env.VISION_AI_BASE_URL
    ? modelEndpoint(env.VISION_AI_BASE_URL)
    : undefined
  const provider = visionProvider(env, endpoint?.origin)

  if (!['deepseek', 'openai', 'openai-compatible'].includes(provider))
    throw Error('VISION_AI_PROVIDER 无效')
  if (provider === 'openai-compatible' && !endpoint)
    throw Error('需要配置 VISION_AI_BASE_URL')
  const native = provider === 'deepseek'
  if (endpoint && ((native && endpoint.origin !== deepseek) ||
      (provider === 'openai' && endpoint.origin !== openaiOrigin)))
    throw Error('VISION_AI_BASE_URL 与所选供应商不匹配')

  // Older installations bound a purpose-specific key to this exact origin.
  const legacyDeepSeekKey = !env.VISION_AI_PROVIDER?.trim() && endpoint?.origin === deepseek ? env.VISION_AI_API_KEY : undefined
  const key = native ? env.DEEPSEEK_API_KEY || legacyDeepSeekKey : env.VISION_AI_API_KEY ||
    (provider === 'openai' && env.OPENAI_API_KEY)
  if (!key) throw Error('需要配置 ' + (native ? 'DEEPSEEK_API_KEY' : 'VISION_AI_API_KEY'))
  const model = env.VISION_AI_MODEL?.trim() || (native ? 'deepseek-flash' : 'gpt-4.1-mini')
  const secondary = env.VISION_AI_SECOND_MODEL?.trim() || (native ? model : 'gpt-4.1')
  if (native && [model, secondary].includes('deepseek-v4-pro'))
    throw Error('deepseek-v4-pro 仅支持文本，验图请配置支持图片的 VISION_AI_MODEL 和 VISION_AI_SECOND_MODEL')
  return {
    purpose: 'vision' as const, visionProvider: provider,
    account: env.VISION_AI_ACCOUNT || (native ? 'deepseek' : 'default'),
    base: endpoint?.base || (native ? deepseek : openai), key, model, secondary,
  }
}
