import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('disabling legacy exploration leaves its SQLite unopened and the Agent healthy', async (t) => {
  const probe = createServer()
  try {
    probe.listen(0, '127.0.0.1')
    await once(probe, 'listening')
    await new Promise((resolve, reject) => probe.close((error) => error ? reject(error) : resolve()))
  } catch (error) {
    if (error.code !== 'EPERM' && error.code !== 'EACCES') throw error
    t.skip('loopback sockets are unavailable')
    return
  }

  for (const disabled of ['0', 'false']) {
    await t.test(disabled, async (t) => {
      const dir = await mkdtemp(join(tmpdir(), 'folio-legacy-switch-'))
      t.after(() => rm(dir, { recursive: true, force: true }))
      const child = spawn(process.execPath, [fileURLToPath(new URL('../src/server.ts', import.meta.url))], {
        env: {
          ...process.env,
          AGENT_DB_PATH: join(dir, 'agent.sqlite'),
          AGENT_PORT: '0',
          AGENT_HOST: '127.0.0.1',
          FOLIO_LEGACY_EXPLORATION_ENABLED: disabled,
          FOLIO_EXPLORATION_TOKEN: 'fixture-exploration-token-for-switch-test',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      t.after(async () => {
        if (child.exitCode !== null || child.signalCode !== null) return
        const exited = once(child, 'exit')
        child.kill()
        await exited
      })
      let stdout = ''
      let stderr = ''
      child.stderr.on('data', (chunk) => { stderr += chunk })
      const port = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`Agent startup timed out: ${stderr}`)), 5000)
        child.once('error', (error) => {
          clearTimeout(timer)
          reject(error)
        })
        child.once('exit', (code) => {
          clearTimeout(timer)
          reject(new Error(`Agent exited with status ${code}: ${stderr}`))
        })
        child.stdout.on('data', (chunk) => {
          stdout += chunk
          const match = stdout.match(/Agent listening .*port: (\d+)/s)
          if (match) {
            clearTimeout(timer)
            resolve(Number(match[1]))
          }
        })
      })
      const request = (path, method = 'GET') => fetch(`http://127.0.0.1:${port}${path}`, {
        method, signal: AbortSignal.timeout(3000),
      })
      const health = await request('/healthz')
      assert.equal(health.status, 200)
      assert.deepEqual(await health.json(), { service: 'agent', status: 'ok', exploration: 'disabled' })
      for (const path of ['/internal/exploration', '/internal/exploration/interrupt', '/internal/exploration/other?probe=1']) {
        const response = await request(path, 'POST')
        assert.equal(response.status, 503)
        assert.deepEqual(await response.json(), {
          code: 'legacy_exploration_disabled', error: 'legacy exploration worker is disabled',
        })
      }
      assert.equal((await request('/internal/story/scene', 'POST')).status, 403)
      assert.ok((await readdir(dir)).some((name) => name === 'agent.sqlite'))
      assert.ok((await readdir(dir)).every((name) => !name.startsWith('exploration.sqlite')))
    })
  }
})
