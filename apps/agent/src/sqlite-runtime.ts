import { accessSync, constants, mkdirSync } from 'node:fs'
import { join } from 'node:path'

function isWritableDir(dir: string | undefined): dir is string {
  if (!dir) return false
  try {
    accessSync(dir, constants.W_OK)
    return true
  } catch {
    return false
  }
}

/**
 * Ensure SQLite has a writable temp directory before opening any database.
 * In read-only container filesystems without a writable /tmp mount, SQLite
 * succeeds on small in-memory transactions and later fails mid-request with
 * SQLITE_IOERR_GETTEMPPATH (6410), permanently sealing the pi-durable Session.
 */
export function ensureWritableSqliteTempDir(stateDir: string, env: NodeJS.ProcessEnv = process.env): string {
  if (isWritableDir(env.SQLITE_TMPDIR)) return env.SQLITE_TMPDIR
  if (isWritableDir(env.TMPDIR)) {
    env.SQLITE_TMPDIR = env.TMPDIR
    return env.TMPDIR
  }
  if (isWritableDir('/tmp')) return '/tmp'
  const fallback = join(stateDir, 'tmp')
  mkdirSync(fallback, { recursive: true })
  env.SQLITE_TMPDIR = fallback
  env.TMPDIR = fallback
  return fallback
}

export function summarizeRuntimeError(error: unknown): { name: string; code?: string; errcode?: number; message: string } {
  if (error instanceof AggregateError && error.errors.length > 0) {
    const first = summarizeRuntimeError(error.errors[0])
    return {
      name: first.name,
      code: first.code,
      errcode: first.errcode,
      message: `${error.message}: ${first.message}`,
    }
  }
  if (error instanceof Error) {
    const rec = error as Error & { code?: unknown; errcode?: unknown; cause?: unknown }
    const cause = rec.cause ? summarizeRuntimeError(rec.cause) : undefined
    const message = cause && !error.message.includes(cause.message)
      ? `${error.message} (${cause.message})`
      : error.message
    return {
      name: error.name || 'Error',
      ...(typeof rec.code === 'string' && { code: rec.code }),
      ...(typeof rec.errcode === 'number' && { errcode: rec.errcode }),
      ...(cause?.errcode !== undefined && typeof rec.errcode !== 'number' && { errcode: cause.errcode }),
      message: message.slice(0, 300),
    }
  }
  return { name: 'UnknownError', message: String(error).slice(0, 300) }
}
