import assert from 'node:assert/strict'
import test from 'node:test'
import { visionConfig } from '../src/vision-config.ts'

test('DeepSeek vision uses the native key for both reviews even with a separate OpenAI research key', () => {
  const config = visionConfig({ DEEPSEEK_API_KEY: 'native', ARK_API_KEY: 'images', RESEARCH_OPENAI_API_KEY: 'research' })
  assert.equal(config.key, 'native')
  assert.equal(config.base, 'https://api.deepseek.com')
  assert.equal(config.visionProvider, 'deepseek')
  assert.equal(config.account, 'deepseek')
  assert.equal(config.model, 'deepseek-flash')
  assert.equal(config.secondary, config.model)
  assert.throws(() => visionConfig({ VISION_AI_PROVIDER: 'deepseek', VISION_AI_API_KEY: 'previous' }), /DEEPSEEK_API_KEY/)
  assert.throws(() => visionConfig({ DEEPSEEK_API_KEY: 'native', VISION_AI_SECOND_MODEL: 'deepseek-v4-pro' }), /仅支持文本/)
  assert.throws(() => visionConfig({ VISION_AI_PROVIDER: 'deepseek', DEEPSEEK_API_KEY: 'native', VISION_AI_BASE_URL: 'https://other.example' }), /不匹配/)
})

test('previous vision keys remain bound to their selected endpoint', () => {
  const old = visionConfig({ VISION_AI_BASE_URL: 'https://api.deepseek.com/v1', VISION_AI_API_KEY: 'bound', VISION_AI_MODEL: 'deepseek-flash' })
  assert.equal(old.key, 'bound')
  const keys = { DEEPSEEK_API_KEY: 'native', OPENAI_API_KEY: 'research' }
  const legacy = visionConfig({ ...keys, VISION_AI_API_KEY: 'vision', MEDIA_REVIEW_MODEL: 'gpt-4.1-mini' })
  assert.equal(legacy.key, 'vision')
  assert.equal(legacy.secondary, 'gpt-4.1')
  const custom = { ...keys, VISION_AI_PROVIDER: 'openai-compatible', VISION_AI_BASE_URL: 'https://vision.example/v1' }
  assert.throws(() => visionConfig(custom), /VISION_AI_API_KEY/)
  const isolated = visionConfig({ ...custom, VISION_AI_API_KEY: 'custom', VISION_AI_MODEL: 'v1', VISION_AI_SECOND_MODEL: 'v2' })
  assert.deepEqual([isolated.key, isolated.model, isolated.secondary], ['custom', 'v1', 'v2'])
})
