import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { ensureWritableSqliteTempDir, summarizeRuntimeError } from '../src/sqlite-runtime.ts'

test('ensureWritableSqliteTempDir preserves writable SQLITE_TMPDIR and falls back cleanly', () => {
  const base = mkdtempSync(join(tmpdir(), 'folio-sqlite-tmp-'))
  try {
    const env = { SQLITE_TMPDIR: base }
    assert.equal(ensureWritableSqliteTempDir(base, env), base)

    const envFromTmpdir = { TMPDIR: base }
    assert.equal(ensureWritableSqliteTempDir(base, envFromTmpdir), base)
    assert.equal(envFromTmpdir.SQLITE_TMPDIR, base)

    const missing = { SQLITE_TMPDIR: join(base, 'nonexistent'), TMPDIR: join(base, 'also-missing') }
    const resolved = ensureWritableSqliteTempDir(base, missing)
    assert.ok(existsSync(resolved))
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})

test('summarizeRuntimeError extracts nested SQLite error code from AggregateError', () => {
  const sqliteErr = Object.assign(new Error('disk I/O error'), { code: 'ERR_SQLITE_ERROR', errcode: 6410 })
  const agg = new AggregateError([sqliteErr, new Error('cannot rollback')], 'SQLite transaction failed and rollback failed')
  const summary = summarizeRuntimeError(agg)
  assert.equal(summary.code, 'ERR_SQLITE_ERROR')
  assert.equal(summary.errcode, 6410)
  assert.match(summary.message, /disk I\/O error/)
})

const { spawn } = await import('node:child_process')
const { once } = await import('node:events')
const { chmodSync, readFileSync, writeFileSync, symlinkSync, mkdirSync } = await import('node:fs')
const { createServer } = await import('node:http')
const { DatabaseSync } = await import('node:sqlite')
const { createModels } = await import('@earendil-works/pi-ai/models')
const { createRegistry } = await import('@earendil-works/pi-durable')
const { acquireStateLease } = await import('../src/sqlite-runtime.ts')
const { parseStateConfig } = await import('../src/agent-config.ts')
const { closeUsage, openUsage } = await import('../src/model-api.ts')
const { closeStageHarness, openStageHarness } = await import('../src/stage-deadline.ts')
const runtime = new URL('../src/sqlite-runtime.ts', import.meta.url).href
const daemon = new URL('../src/server.ts', import.meta.url)
const sourceCli = new URL('../src/episode-source-cli.ts', import.meta.url).pathname
const strict = (path, extra = {}) => parseStateConfig({
  FOLIO_AGENT_STRICT: '1', FOLIO_AGENT_PROFILE: 'reader',
  FOLIO_AGENT_INSTANCE_ID: 'test-reader', AGENT_DB_PATH: path, ...extra,
})

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'folio-lease-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

async function child(t, args, extra, ready) {
  const proc = spawn(process.execPath, args, { env: { ...process.env, ...extra }, stdio: ['ignore', 'pipe', 'pipe'] })
  const closed = once(proc, 'close')
  t.after(async () => {
    if (proc.exitCode === null && proc.signalCode === null) proc.kill('SIGKILL')
    await closed
  })
  let stdout = '', stderr = ''
  const listening = Promise.withResolvers()
  proc.stdout.on('data', data => {
    stdout += data
    if (ready?.test(stdout)) listening.resolve(stdout)
  })
  proc.stderr.on('data', data => { stderr += data })
  void closed.then(([code, signal]) => listening.reject(new Error('Exited early: ' + code + ' ' + signal + ' ' + stderr)))
  if (ready) await listening.promise
  else void listening.promise.catch(() => {})
  return { proc, closed, stdout: () => stdout, stderr: () => stderr }
}

async function holder(t, config, writer) {
  return child(t, ['--input-type=module', '-e', `
    import { acquireStateLease } from ${JSON.stringify(runtime)};
    const lease = acquireStateLease(${JSON.stringify(config)}, ${JSON.stringify(writer)});
    setInterval(() => {}, 1000);
    process.on('SIGTERM', () => { lease.release(); process.exit(0) });
    console.log('leased');
  `], {}, /leased/)
}

test('exclusive leases coordinate daemon and CLI across basenames and directory aliases, surviving process death', async t => {
  const dir = temp(t)
  const owned = join(dir, 'owned'), alias = join(dir, 'alias')
  const config = strict(join(owned, 'agent.sqlite'))
  const first = await holder(t, config, 'server')
  symlinkSync(owned, alias)
  for (const attempted of [join(owned, 'other.sqlite'), join(alias, 'other.sqlite')]) {
    assert.throws(() => acquireStateLease(strict(attempted), 'cli'), /contending writer/)
    assert.throws(() => acquireStateLease(strict(attempted), 'server'), /contending writer/)
    assert.equal(existsSync(attempted), false)
  }
  acquireStateLease(strict(join(dir, 'separate', 'agent.sqlite')), 'server').release()
  first.proc.kill('SIGTERM')
  assert.deepEqual(await first.closed, [0, null])
  const writer = await holder(t, config, 'cli')
  assert.throws(() => acquireStateLease(config, 'server'), /contending writer/)
  writer.proc.kill('SIGKILL')
  assert.deepEqual(await writer.closed, [null, 'SIGKILL'])
  acquireStateLease(config, 'server').release()
})

test('legacy CLI shares a SQLite read lock and legacy servers contend', async t => {
  const path = join(temp(t), 'main.sqlite')
  const legacy = parseStateConfig({ AGENT_DB_PATH: path })
  await holder(t, legacy, 'cli')
  acquireStateLease(legacy, 'cli').release()
  assert.throws(() => acquireStateLease(strict(path), 'server'), /contending writer/)
  const daemonLease = acquireStateLease(legacy, 'server')
  try {
    assert.throws(() => acquireStateLease(legacy, 'server'), /contending writer/)
    acquireStateLease(legacy, 'cli').release()
  } finally {
    daemonLease.release()
  }
})

test('adoption preserves existing files and cannot override mismatch, corruption or symlinks', t => {
  const dir = temp(t)
  const path = join(dir, 'main.sqlite')
  writeFileSync(path, 'existing data')
  assert.throws(() => acquireStateLease(strict(path), 'server'), /ADOPT_STATE/)
  const config = strict(path, { FOLIO_AGENT_ADOPT_STATE: '1' })
  acquireStateLease(config, 'server').release()
  assert.equal(readFileSync(path, 'utf8'), 'existing data')
  const marker = join(dir, '.folio-agent-owner.json')
  assert.deepEqual(JSON.parse(readFileSync(marker)), { version: 1, instanceId: 'test-reader', profile: 'reader' })
  for (const changes of [{ instanceId: 'other' }, { profile: 'producer' }]) {
    assert.throws(() => acquireStateLease({ ...config, ...changes }, 'server'), /does not match/)
  }
  assert.throws(() => acquireStateLease(parseStateConfig({ AGENT_DB_PATH: path }), 'server'), /strict Folio agent owner/)
  writeFileSync(marker, '{')
  assert.throws(() => acquireStateLease(config, 'server'), /Invalid .* owner marker/)
  for (const name of ['main.sqlite', '.folio-agent-lock.sqlite', '.folio-agent-owner.json']) {
    const linked = join(dir, 'linked-' + name)
    mkdirSync(linked, { mode: 0o700 })
    symlinkSync(path, join(linked, name))
    assert.throws(() => acquireStateLease(strict(join(linked, 'main.sqlite')), 'server'), /reserved symlink/)
  }
})

test('strict leases reject permissive or foreign-owned resolved directories before opening the lock', t => {
  const dir = temp(t)
  const alias = join(temp(t), 'alias')
  symlinkSync(dir, alias)
  const path = join(alias, 'agent.sqlite')
  const config = strict(path, { FOLIO_AGENT_ADOPT_STATE: '1' })
  for (const mode of [0o770, 0o701]) {
    chmodSync(dir, mode)
    assert.throws(() => acquireStateLease(config, 'server'), /no group or other permissions/)
    assert.equal(existsSync(join(dir, '.folio-agent-lock.sqlite')), false)
  }
  chmodSync(dir, 0o700)
  const uid = process.geteuid()
  const owner = t.mock.method(process, 'geteuid', () => uid + 1)
  assert.throws(() => acquireStateLease(config, 'cli'), /owned by the effective user/)
  assert.equal(existsSync(join(dir, '.folio-agent-lock.sqlite')), false)
  owner.mock.restore()
  acquireStateLease(config, 'server').release()
})

test('strict adopted state rejects linked outbox and per-job databases at open', async t => {
  const dir = temp(t)
  const target = join(temp(t), 'foreign.sqlite')
  const foreign = new DatabaseSync(target)
  foreign.exec('CREATE TABLE untouched (payload TEXT)')
  foreign.close()
  const before = readFileSync(target)
  const outbox = join(dir, 'model-usage.sqlite')
  const job = join(dir, 'scene-existing.sqlite')
  symlinkSync(target, outbox)
  symlinkSync(target, job)
  const lease = acquireStateLease(strict(join(dir, 'main.sqlite'), { FOLIO_AGENT_ADOPT_STATE: '1' }), 'server')
  t.after(() => { closeUsage(); lease.release() })
  const previousStrict = process.env.FOLIO_AGENT_STRICT
  process.env.FOLIO_AGENT_STRICT = '1'
  t.after(() => previousStrict === undefined ? delete process.env.FOLIO_AGENT_STRICT : process.env.FOLIO_AGENT_STRICT = previousStrict)

  assert.throws(() => openUsage(lease.dir), /reserved symlink: model-usage\.sqlite/)
  await assert.rejects(async () => {
    const harness = await openStageHarness(job, { models: createModels(), registry: createRegistry() })
    await closeStageHarness(job, harness)
  }, /reserved symlink: scene-existing\.sqlite/)
  assert.deepEqual(readFileSync(target), before)
})

test('writing source CLI requires the strict database path and rejects a conflicting positional directory', { timeout: 5000 }, async t => {
  const fixture = temp(t)
  const configured = join(fixture, 'configured')
  const positional = join(fixture, 'positional')
  const cases = join(fixture, 'cases.json')
  writeFileSync(cases, '[]')
  mkdirSync(configured, { mode: 0o700 })
  mkdirSync(positional, { mode: 0o700 })
  const env = { FOLIO_AGENT_STRICT: '1', FOLIO_AGENT_PROFILE: 'producer', FOLIO_AGENT_INSTANCE_ID: 'source-cli' }
  const missing = await child(t, [sourceCli, cases, positional], { ...env, AGENT_DB_PATH: undefined })
  assert.deepEqual(await missing.closed, [1, null])
  assert.match(missing.stderr(), /Invalid or missing AGENT_DB_PATH/)
  const conflict = await child(t, [sourceCli, cases, positional], { ...env, AGENT_DB_PATH: join(configured, 'custom.sqlite') })
  assert.deepEqual(await conflict.closed, [1, null])
  assert.match(conflict.stderr(), /Positional state directory does not match AGENT_DB_PATH/)
  for (const dir of [configured, positional]) {
    assert.equal(existsSync(join(dir, '.folio-agent-lock.sqlite')), false)
    assert.equal(existsSync(join(dir, '.folio-agent-owner.json')), false)
    assert.equal(existsSync(join(dir, 'model-usage.sqlite')), false)
  }
})

test('writing source CLI accepts a realpath alias and validates the configured database basename', { timeout: 5000 }, async t => {
  const fixture = temp(t)
  const dir = join(fixture, 'state')
  const alias = join(fixture, 'alias')
  const target = join(fixture, 'foreign.sqlite')
  const cases = join(fixture, 'cases.json')
  const episodes = [1, 2].map(number => ({ number, title: 'Episode ' + number, official: 'https://official.example/list' }))
  writeFileSync(cases, JSON.stringify(episodes))
  writeFileSync(target, 'foreign')
  mkdirSync(dir, { mode: 0o700 })
  symlinkSync(dir, alias)
  symlinkSync(target, join(dir, 'custom.sqlite'))
  const preload = 'data:text/javascript,' + encodeURIComponent('globalThis.fetch = async () => new Response("[]")')
  const run = await child(t, ['--import', preload, sourceCli, cases, alias], {
    FOLIO_AGENT_STRICT: '1', FOLIO_AGENT_PROFILE: 'producer', FOLIO_AGENT_INSTANCE_ID: 'source-cli',
    AGENT_DB_PATH: join(dir, 'custom.sqlite'),
  })
  assert.deepEqual(await run.closed, [1, null])
  assert.match(run.stderr(), /reserved symlink: custom\.sqlite/)
  assert.equal(existsSync(join(dir, '.folio-agent-owner.json')), false)
  assert.equal(readFileSync(target, 'utf8'), 'foreign')
})

test('occupied port startup unwinds the outbox and directory lease before immediate restart', async t => {
  const dir = temp(t)
  const blocker = createServer()
  blocker.listen(0, '127.0.0.1')
  await once(blocker, 'listening')
  t.after(() => new Promise(resolve => blocker.close(resolve)))
  const env = { NODE_ENV: 'test', FOLIO_AGENT_STRICT: '0', FOLIO_AGENT_PROFILE: 'reader',
    AGENT_DB_PATH: join(dir, 'main.sqlite'), AGENT_HOST: '127.0.0.1', AGENT_PORT: String(blocker.address().port) }
  const failed = await child(t, [daemon.pathname], env)
  assert.deepEqual(await failed.closed, [1, null])
  assert.match(failed.stderr(), /EADDRINUSE/)
  assert.doesNotMatch(failed.stderr(), /startup cleanup failed/)
  assert.equal(existsSync(join(dir, 'model-usage.sqlite-wal')), false)
  assert.equal(existsSync(join(dir, 'model-usage.sqlite-shm')), false)
  const restarted = await child(t, [daemon.pathname], { ...env, AGENT_PORT: '0' }, /Agent listening/)
  const port = Number(/port: (\d+)/.exec(restarted.stdout())[1])
  assert.equal((await fetch('http://127.0.0.1:' + port + '/healthz')).status, 200)
  restarted.proc.kill('SIGTERM')
  assert.deepEqual(await restarted.closed, [0, null])
})
