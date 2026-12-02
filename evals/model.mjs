import { readFileSync } from 'node:fs'
import { contentConfig } from '../apps/agent/src/content-config.ts'

// Keys stay in this process. Only the selected model's name or answer is
// returned to DeepEval; requests never follow a redirect to another host.
export async function evaluateModel(operation, input, env = process.env, send = fetch) {
  const route = contentConfig(env)
  if (operation === 'review-model') return route.reviewModel
  if (operation !== 'answer' && operation !== 'judge') throw Error('未知评测操作')

  const model = operation === 'answer' ? route.model : route.reviewModel
  const {prompt, instructions, structured} = input
  const responses = route.protocol === 'responses'
  const format = {type: 'json_object'}
  // The reader's Pi synthesis and verification steps run with thinkingLevel off.
  const disableThinking = route.connection === 'deepseek' || (route.gateway && model === 'volcengine/kimi-k3.1-pro')
  const payload = responses ? {
    model, input: prompt, ...(instructions && {instructions}), ...(structured && {text: {format}}),
  } : {
    model,
    messages: [...(instructions ? [{role: 'system', content: instructions}] : []), {role: 'user', content: prompt}],
    ...(structured && {response_format: format}),
    ...(disableThinking && {thinking: {type: 'disabled'}}),
  }

  const endpoint = route.base + (responses ? '/responses' : '/chat/completions')
  const response = await send(endpoint, {
    method: 'POST', headers: {Authorization: 'Bearer ' + route.key, 'Content-Type': 'application/json'},
    redirect: 'error', signal: AbortSignal.timeout(180000), body: JSON.stringify(payload),
  })
  if (!response.ok) throw Error('评测模型 HTTP ' + response.status)
  const data = await response.json()
  if (data.error || data.status === 'failed') throw Error('评测模型返回执行错误')
  const answer = responses
    ? data.output?.filter(item => item.type === 'message').flatMap(item => item.content)
      .filter(part => part.type === 'output_text').map(part => part.text).join('')
    : data.choices?.[0]?.message?.content
  if (typeof answer !== 'string' || !answer.trim()) throw Error('评测模型未返回文本')
  return answer
}

if (import.meta.main) {
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'))
    process.stdout.write(await evaluateModel(process.argv[2], input))
  } catch (error) {
    // Parsing an invalid provider response can include a raw request fragment
    // in a SyntaxError. Keep upstream bodies out of evaluation logs.
    console.error(error instanceof SyntaxError ? '评测模型响应无法解析' : error.message)
    process.exitCode = 1
  }
}
