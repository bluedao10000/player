import assert from 'node:assert/strict'
import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { analyzeGoTestOutput, deliverySubtests, redactLog } from '../../tools/quality/go-contracts.mjs'

const packageName = 'folio.local/contract'
const requiredTests = ['TestReaderJourney']
const event = (Action, Test, extra = {}) => ({ Action, Package: packageName, ...(Test ? { Test } : {}), ...extra })
const inspect = (events, overrides = {}) => analyzeGoTestOutput(events.map(item => JSON.stringify(item)).join('\n'), {
  packageName, requiredTests, exitCode: 0, ...overrides,
})
const complete = [event('run', requiredTests[0]), event('pass', requiredTests[0]), event('pass')]

test('a passing parent cannot cover a filtered fixture without events', () => {
  const requiredSubtests = deliverySubtests([{ name: 'one case' }])
  const result = inspect(complete, { requiredSubtests })
  assert.equal(result.passed, false)
  assert.deepEqual(result.missingTests, requiredSubtests)
  assert.throws(() => deliverySubtests([]), /empty/)
  assert.throws(() => deliverySubtests([{ name: ' ' }]), /Missing/)
  assert.throws(() => deliverySubtests([{ name: 'one case' }, { name: 'one_case' }]), /Duplicate/)
})

test('reply delivery runs every fixture even with a GOFLAGS subtest filter', () => {
  const root = new URL('../../', import.meta.url)
  const output = execFileSync(process.execPath, ['tools/quality/go-contracts.mjs', '--suite', 'reply-delivery'], {
    cwd: root, encoding: 'utf8', env: { ...process.env, GOFLAGS: '-skip=^TestSemanticFindingsNeverWithholdReplies$/.*' },
  })
  const readJSON = path => JSON.parse(readFileSync(new URL(path, root), 'utf8'))
  const report = readJSON(output.match(/^Report: (.+)$/m)[1])
  const cases = readJSON('apps/agent/evals/reply-contract/replies.json')
  assert.deepEqual(report.runs[0].passedSubtests, deliverySubtests(cases))
  assert.equal(report.status, 'passed')
})

test('accepts completed required contracts and their completed subtests', () => {
  const result = inspect([
    event('start'), event('run', requiredTests[0]), event('run', requiredTests[0] + '/retry'),
    event('pause', requiredTests[0] + '/retry'), event('cont', requiredTests[0] + '/retry'),
    event('pass', requiredTests[0] + '/retry'), event('pass', requiredTests[0]), event('pass'),
  ])
  assert.equal(result.passed, true)
  assert.deepEqual(result.passedTests, requiredTests)
  assert.equal(result.observedTestCount, 2)
})

test('a successful Go exit cannot hide a skipped contract or skipped subtest', () => {
  for (const events of [
    [event('run', requiredTests[0]), event('skip', requiredTests[0]), event('pass')],
    [event('run', requiredTests[0]), event('run', requiredTests[0] + '/database'),
      event('skip', requiredTests[0] + '/database'), event('pass', requiredTests[0]), event('pass')],
  ]) {
    const result = inspect(events)
    assert.equal(result.passed, false)
    assert.equal(result.skippedTests.length, 1)
  }
})

test('zero matches, wrong packages and missing required contracts cannot pass', () => {
  for (const events of [
    [event('output', undefined, { Output: 'testing: warning: no tests to run\n' }), event('pass')],
    complete.map(item => ({ ...item, Package: 'folio.local/wrong' })),
    [event('pass', requiredTests[0]), event('pass')],
  ]) {
    const result = inspect(events)
    assert.equal(result.passed, false)
    assert.deepEqual(result.missingTests, requiredTests)
  }
  assert.equal(inspect(complete, { requiredTests: [...requiredTests, 'TestBilling'] }).passed, false)
})

test('a child failure cannot be hidden by a later parent pass', () => {
  const result = inspect([event('run', requiredTests[0]), event('run', requiredTests[0] + '/billing'),
    event('fail', requiredTests[0] + '/billing'), event('pass', requiredTests[0]), event('pass')])
  assert.equal(result.passed, false)
  assert.deepEqual(result.failedTests, [requiredTests[0] + '/billing'])
})

test('truncated JSON streams, unfinished subtests and process failures stay failures', () => {
  assert.equal(inspect(complete.slice(0, -1)).passed, false)
  assert.equal(inspect([event('run', requiredTests[0]), event('run', requiredTests[0] + '/unfinished'),
    event('pass', requiredTests[0]), event('pass')]).passed, false)
  for (const overrides of [{ exitCode: 1 }, { exitCode: null, signal: 'SIGTERM' }, { timedOut: true }, { processError: 'spawn failed' }]) {
    assert.equal(inspect(complete, overrides).passed, false)
  }
  const output = complete.map(item => JSON.stringify(item)).join('\n') + '\n{"Action":'
  assert.equal(analyzeGoTestOutput(output, { packageName, requiredTests, exitCode: 0 }).passed, false)
})

test('reports redact database URLs, extracted passwords and bearer credentials', () => {
  const password = 'local-private-credential'
  const dsn = 'postgresql://reader:' + password + '@private.example/test'
  const log = `connection failed: ${dsn}\npassword=${password}\nAuthorization: Bearer private-token\nhttps://private.example/?token=private-token`
  const redacted = redactLog(log, [dsn, password])
  assert.doesNotMatch(redacted, /private\.example|local-private-credential|private-token|postgresql:\/\//)
  assert.match(redacted, /connection failed/)
})
