import assert from 'node:assert/strict'
import { test } from 'node:test'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { parseAgentConfig } from '../src/agent-config.ts'

const keys = {
  FOLIO_AGENT_TOKEN_PRODUCER: 'p'.repeat(32),
  FOLIO_AGENT_TOKEN_USAGE: 'u'.repeat(32),
}
const strict = {
  ...keys, NODE_ENV: 'production', AGENT_DB_PATH: '/tmp/owned/agent.sqlite',
  FOLIO_AGENT_INSTANCE_ID: 'producer-test',
}

test('producer always requires separate credentials, with a private state path in production', () => {
  const config = parseAgentConfig(keys)
  assert.deepEqual([config.strict, config.instanceId, config.host, config.port], [false, 'dev', '127.0.0.1', 4312])
  assert.equal(config.path, resolve(homedir(), '.local/share/folio/agent.sqlite'))
  assert.equal(parseAgentConfig({ ...keys, AGENT_DB_PATH: 'relative.sqlite' }).path, resolve('relative.sqlite'))
  assert.equal(parseAgentConfig({ ...keys, AGENT_PORT: '0' }).port, 0)
  assert.equal(parseAgentConfig(strict).strict, true)
  assert.equal(parseAgentConfig({ ...strict, NODE_ENV: 'test', FOLIO_AGENT_STRICT: '1' }).strict, true)
  assert.throws(() => parseAgentConfig({ ...strict, FOLIO_AGENT_STRICT: '0' }), /FOLIO_AGENT_STRICT/)
  for (const name of Object.keys(strict).filter(name => name !== 'NODE_ENV')) {
    for (const value of [undefined, ''])
      assert.throws(() => parseAgentConfig({ ...strict, [name]: value }), new RegExp(name))
  }
  assert.throws(() => parseAgentConfig({ ...strict, AGENT_DB_PATH: 'relative.sqlite' }), /AGENT_DB_PATH/)
  assert.throws(() => parseAgentConfig({}), /TOKEN_PRODUCER/)
  assert.throws(() => parseAgentConfig({ ...keys, FOLIO_AGENT_TOKEN_USAGE: undefined }), /TOKEN_USAGE/)
})

test('agent config rejects malformed and colliding tokens and validates numeric inputs', () => {
  const name = 'FOLIO_AGENT_TOKEN_USAGE'
  for (const value of ['', 'x'.repeat(31), 'x'.repeat(129), 'x'.repeat(32) + ',', '秘'.repeat(32), 'x'.repeat(32) + '\n']) {
    assert.throws(() => parseAgentConfig({ ...keys, [name]: value }), /TOKEN_USAGE/)
    assert.throws(() => parseAgentConfig({ ...keys, [name + '_PREVIOUS']: value }), /TOKEN_USAGE_PREVIOUS/)
  }
  for (const value of Object.values(keys))
    assert.throws(() => parseAgentConfig({ ...keys, [name + '_PREVIOUS']: value }), /TOKEN_USAGE_PREVIOUS/)
  assert.throws(() => parseAgentConfig({ ...keys, [name]: keys.FOLIO_AGENT_TOKEN_PRODUCER }), /TOKEN_USAGE/)
  for (const [name, values] of [
    ['FOLIO_AGENT_STRICT', ['', 'true', '2']],
    ['FOLIO_AGENT_ADOPT_STATE', ['', 'true', '2']],
    ['AGENT_PORT', ['', '65536', '-1', '+1', '1.0', ' 1', '1\n']],
    ['FOLIO_AGENT_MAX_PRODUCER_REQUESTS', ['0', '257']],
  ]) for (const value of values) assert.throws(() => parseAgentConfig({ ...keys, [name]: value }), new RegExp(name))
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
