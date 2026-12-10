import assert from 'node:assert/strict'
import { test } from 'node:test'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { parseAgentConfig, parseStateConfig } from '../src/agent-config.ts'

const strict = {
  NODE_ENV: 'production', AGENT_DB_PATH: '/tmp/owned/agent.sqlite',
  FOLIO_AGENT_PROFILE: 'reader', FOLIO_AGENT_INSTANCE_ID: 'reader-cn',
  FOLIO_AGENT_TOKEN_READER_SCENE: 'a'.repeat(32), FOLIO_AGENT_TOKEN_USAGE: 'b'.repeat(32),
  FOLIO_AGENT_TOKEN_STATUS: 'c'.repeat(32), FOLIO_EXPLORATION_TOKEN: 'd'.repeat(32),
}

test('agent config preserves legacy defaults and requires per-profile strict identity and credentials', () => {
  const legacy = parseAgentConfig({})
  assert.deepEqual([legacy.strict, legacy.profile, legacy.instanceId, legacy.host, legacy.port, legacy.scoped],
    [false, 'producer', 'dev', '127.0.0.1', 4312, false])
  assert.equal(legacy.path, resolve(homedir(), '.local/share/folio/agent.sqlite'))
  assert.equal(parseAgentConfig({ AGENT_DB_PATH: 'relative.sqlite', AGENT_HOST: '0.0.0.0', AGENT_PORT: '0' }).path,
    resolve('relative.sqlite'))
  assert.equal(parseAgentConfig({ AGENT_PORT: '0' }).port, 0)
  assert.equal(parseAgentConfig({ ...strict }).strict, true)
  assert.equal(parseAgentConfig({ ...strict, NODE_ENV: 'test', FOLIO_AGENT_STRICT: '1' }).strict, true)
  assert.throws(() => parseAgentConfig({ ...strict, FOLIO_AGENT_STRICT: '0' }), /FOLIO_AGENT_STRICT/)
  for (const name of Object.keys(strict).filter(name => name !== 'NODE_ENV')) {
    assert.throws(() => parseAgentConfig({ ...strict, [name]: undefined }), new RegExp(name))
    assert.throws(() => parseAgentConfig({ ...strict, [name]: '' }), new RegExp(name))
  }
  assert.throws(() => parseAgentConfig({ ...strict, AGENT_DB_PATH: 'relative.sqlite' }), /AGENT_DB_PATH/)
  const producer = { ...strict, FOLIO_AGENT_PROFILE: 'producer' }
  assert.throws(() => parseAgentConfig(producer), /FOLIO_AGENT_TOKEN_PRODUCER/)
  const keyed = { ...producer, FOLIO_AGENT_TOKEN_PRODUCER: 'p'.repeat(32) }
  assert.equal(parseAgentConfig(keyed).profile, 'producer')
  for (const value of ['', 'a'.repeat(31), 'a'.repeat(32) + ',', 'a'.repeat(32) + ' ']) {
    assert.throws(() => parseAgentConfig({ ...keyed, FOLIO_GROWTH_REVIEW_TOKEN: value }), /FOLIO_GROWTH_REVIEW_TOKEN/)
  }
  assert.equal(parseStateConfig({ ...strict, FOLIO_AGENT_TOKEN_USAGE: undefined }).profile, 'reader')
})

test('agent config rejects malformed, orphaned and colliding service tokens and validates numeric inputs', () => {
  const name = 'FOLIO_AGENT_TOKEN_STATUS'
  assert.throws(() => parseAgentConfig({ [name + '_PREVIOUS']: 'p'.repeat(32) }), /STATUS_PREVIOUS/)
  for (const value of ['', 'x'.repeat(31), 'x'.repeat(129), 'x'.repeat(32) + ',', '秘'.repeat(32), 'x'.repeat(32) + '\n']) {
    assert.throws(() => parseAgentConfig({ [name]: value }), /TOKEN_STATUS/)
  }
  assert.equal(parseAgentConfig({ [name]: 'z'.repeat(32) }).scoped, true)
  for (const value of [strict[name], strict.FOLIO_AGENT_TOKEN_READER_SCENE, strict.FOLIO_EXPLORATION_TOKEN]) {
    assert.throws(() => parseAgentConfig({ ...strict, [name + '_PREVIOUS']: value }), /STATUS_PREVIOUS/)
  }
  assert.throws(() => parseAgentConfig({ ...strict, FOLIO_GROWTH_REVIEW_TOKEN: strict[name] }), /STATUS/)
  for (const [name, values] of [
    ['FOLIO_AGENT_STRICT', ['', 'true', '2']],
    ['FOLIO_AGENT_ADOPT_STATE', ['', 'true', '2']],
    ['AGENT_PORT', ['', '65536', '-1', '+1', '1.0', ' 1', '1\n']],
    ['FOLIO_AGENT_MAX_SCENES', ['0', '257', '1e1']],
    ['FOLIO_AGENT_MAX_PRODUCER_REQUESTS', ['0', '257']],
    ['FOLIO_AGENT_SCENE_TIMEOUT_MS', ['0', '2147483648']],
    ['FOLIO_AGENT_PRODUCTION_TIMEOUT_MS', ['0', '2147483648']],
    ['FOLIO_AGENT_RESEARCH_TIMEOUT_MS', ['0', '2147483648']],
  ]) for (const value of values) assert.throws(() => parseAgentConfig({ [name]: value }), new RegExp(name))
  assert.throws(() => parseAgentConfig({ ...strict, AGENT_PORT: '0' }), /AGENT_PORT/)
})

test('strict bind accepts only the configured private literal address ranges', () => {
  for (const value of ['127.0.0.0', '127.255.255.255', '10.0.0.0', '10.255.255.255', '172.16.0.0',
    '172.31.255.255', '192.168.0.0', '192.168.255.255', '100.64.0.0', '100.127.255.255',
    '::1', '0:0:0:0:0:0:0:1', 'fc00::', 'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff']) {
    assert.equal(parseAgentConfig({ ...strict, AGENT_HOST: value }).host, value)
  }
  for (const value of ['0.0.0.0', '::', 'localhost', '127.1', '8.8.8.8', '172.15.255.255', '172.32.0.0',
    '100.63.255.255', '100.128.0.0', '169.254.1.1', '::ffff:127.0.0.1', '::ffff:7f00:1',
    'fe80::1', 'fd00::1%eth0', '2001:4860::1', 'fbff::1', 'fe00::1']) {
    assert.throws(() => parseAgentConfig({ ...strict, AGENT_HOST: value }), /AGENT_HOST/, value)
  }
})
