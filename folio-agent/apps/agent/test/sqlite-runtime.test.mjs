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
