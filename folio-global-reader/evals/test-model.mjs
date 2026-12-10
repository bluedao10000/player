import test from 'node:test'
import assert from 'node:assert/strict'
import { evaluateModel } from './model.mjs'

const prompt = {prompt: '请用 JSON 回答', instructions: '只使用已经给定的证据'}
const chat = {choices: [{message: {content: '{"score":1}'}}]}

function mock(response) {
  const requests = []
  const send = async (url, options) => {
    requests.push({url, ...options, body: JSON.parse(options.body)})
    return Response.json(response)
  }
  return {requests, send}
}

test('DeepSeek uses the bound chat credential and independent judge', async () => {
  const env = {CONTENT_AI_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'deepseek-fixture', CONTENT_AI_API_KEY: 'old-fixture',
    OPENAI_API_KEY: 'openai-fixture', CONTENT_AI_REVIEW_MODEL: 'deepseek-v4-pro'}
  const {requests, send} = mock(chat)
  assert.equal(await evaluateModel('review-model', {}, env, send), 'deepseek-v4-pro')
  assert.equal(requests.length, 0)
  assert.equal(await evaluateModel('answer', prompt, env, send), '{"score":1}')
  await evaluateModel('judge', {prompt: prompt.prompt, structured: true}, env, send)
  assert.deepEqual(requests.map(r => r.body.model), ['deepseek-flash', 'deepseek-v4-pro'])
  assert.deepEqual(requests[0].body.messages, [{role:'system', content:prompt.instructions}, {role:'user', content:prompt.prompt}])
  assert.deepEqual(requests[1].body.response_format, {type:'json_object'})
  for (const request of requests) {
    assert.equal(request.url, 'https://api.deepseek.com/chat/completions')
    assert.deepEqual(request.headers, {Authorization:'Bearer deepseek-fixture', 'Content-Type':'application/json'})
    assert.equal(request.redirect, 'error')
    assert.deepEqual(request.body.thinking, {type:'disabled'})
  }
})

test('old custom Responses configuration preserves its address, protocol, key and fallback judge model', async () => {
  const env = {CONTENT_AI_BASE_URL: 'https://compat.example/v1/', CONTENT_AI_API_KEY: 'compat-fixture',
    CONTENT_AI_MODEL:'custom', DEEPSEEK_API_KEY:'unused'}
  const {requests, send} = mock({output:[{type:'reasoning'}, {type:'message', content:[{type:'output_text',text:'A'}, {type:'output_text',text:'B'}]}]})
  assert.equal(await evaluateModel('judge', {...prompt, structured:true}, env, send), 'AB')
  assert.equal(requests[0].url, 'https://compat.example/v1/responses')
  assert.equal(requests[0].headers.Authorization, 'Bearer compat-fixture')
  assert.deepEqual(requests[0].body, {model:'custom', input:prompt.prompt, instructions:prompt.instructions, text:{format:{type:'json_object'}}})
})

test('Magpie routes keep full IDs and local gateway credentials', async () => {
  const env = {CONTENT_AI_MODE:'magpie', MAGPIE_CONTENT_MODEL:'provider/writer', MAGPIE_CONTENT_REVIEW_MODEL:'volcengine/kimi-k3.1-pro',
    DEEPSEEK_API_KEY:'unused', OPENAI_API_KEY:'unused'}
  const {requests, send} = mock(chat)
  await evaluateModel('judge', {...prompt, structured:true}, env, send)
  assert.equal(requests[0].url, 'http://127.0.0.1:3425/v1/chat/completions')
  assert.equal(requests[0].headers.Authorization, 'Bearer magpie')
  assert.equal(requests[0].body.model, 'volcengine/kimi-k3.1-pro')
  assert.deepEqual(requests[0].body.thinking, {type:'disabled'})
})

test('custom hosts cannot acquire dedicated DeepSeek or OpenAI credentials', async () => {
  const env = {CONTENT_AI_BASE_URL:'https://custom.example/v1', DEEPSEEK_API_KEY:'unused', OPENAI_API_KEY:'unused'}
  const {requests, send} = mock(chat)
  await assert.rejects(evaluateModel('answer', prompt, env, send), /CONTENT_AI_API_KEY/)
  await assert.rejects(evaluateModel('answer', prompt, {...env, CONTENT_AI_PROVIDER:'deepseek'}, send), /不匹配/)
  assert.equal(requests.length, 0)
})

test('legacy DeepSeek URL with a host-bound content key keeps its selected protocol', async () => {
  const env = {CONTENT_AI_BASE_URL:'https://api.deepseek.com/v1', CONTENT_AI_API_KEY:'bound-fixture',
    CONTENT_AI_PROTOCOL:'chat-completions', CONTENT_AI_MODEL:'deepseek-chat'}
  const {requests, send} = mock(chat)
  await evaluateModel('answer', prompt, env, send)
  assert.equal(requests[0].url, 'https://api.deepseek.com/v1/chat/completions')
  assert.equal(requests[0].headers.Authorization, 'Bearer bound-fixture')
  assert.equal(requests[0].body.thinking, undefined)
})

test('an explicitly selected official OpenAI model uses its dedicated research credentials', async () => {
  const env = {CONTENT_AI_PROVIDER:'openai', RESEARCH_OPENAI_API_KEY:'research-fixture', DEEPSEEK_API_KEY:'unused'}
  const {requests, send} = mock({output:[{type:'message',content:[{type:'output_text',text:'ok'}]}]})
  await evaluateModel('answer', prompt, env, send)
  assert.equal(requests[0].url, 'https://api.openai.com/v1/responses')
  assert.equal(requests[0].headers.Authorization, 'Bearer research-fixture')
})
