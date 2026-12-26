#!/usr/bin/env node
// Mechanical architecture/build checks. No test counts or coverage claims here.
import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const runId = new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid
const dir = resolve(root, '.local/quality/static', runId)
mkdirSync(dir, { recursive: true })
const env = {
  ...process.env,
  FOLIO_SITE_DOMAIN: 'example.org',
  VITE_IMAGE_PUBLIC_ORIGIN: 'https://img.example.org',
  VITE_MEDIA_PUBLIC_ORIGIN: 'https://media.example.org',
}
const steps = [
  ['sql-bindings', 'npm', ['run', 'check:sql-bindings']],
  ['module-boundaries', 'npm', ['run', 'check:imports']],
  ['web-build', 'npm', ['run', 'build:web']],
  ['reader-relay-build', 'npm', ['run', 'build:reader-api', '-w', '@anime/web']],
  ['agent-types', process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'apps/agent/tsconfig.json']],
  ['web-types', process.execPath, ['node_modules/typescript/bin/tsc', '--noEmit', '-p', 'apps/web/tsconfig.json']],
  ['go-format', 'gofmt', ['-l', 'apps/api', 'apps/agent', 'db']],
  ['go-analysis', 'go', ['vet', './...']],
]
const report = { schema: 'folio-static-checks/v1', startedAt: new Date().toISOString(), status: 'running', checks: [] }
try {
  const [major, minor] = process.versions.node.split('.').map(Number)
  if (major !== 24 || minor < 13) throw new Error('Use Node >=24.13 and <25, as required by package.json.')
  for (const [id, command, args] of steps) {
    console.log(`\n[static] ${id}`)
    const began = Date.now()
    const result = spawnSync(command, args, { cwd: root, env, encoding: 'utf8', timeout: 600_000, maxBuffer: 16 * 1024 * 1024 })
    const output = (result.stdout || '') + (result.stderr || '')
    writeFileSync(resolve(dir, `${id}.log`), output)
    const formatError = id === 'go-format' && !!result.stdout?.trim()
    const passed = result.status === 0 && !result.error && !formatError
    report.checks.push({ id, status: passed ? 'passed' : 'failed', durationMs: Date.now() - began, log: `${id}.log` })
    if (!passed) {
      process.stderr.write(output)
      throw new Error(`${id} failed${result.error ? ': ' + result.error.message : ''}; see ${relative(root, resolve(dir, `${id}.log`))}`)
    }
    console.log(`[static] ${id} passed`)
  }
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'
  report.error = error.message
  console.error(error.message)
  process.exitCode = 1
} finally {
  report.finishedAt = new Date().toISOString()
  writeFileSync(resolve(dir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  console.log('Static report: ' + relative(root, resolve(dir, 'report.json')))
}
