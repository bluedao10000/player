import {
  accessSync, closeSync, constants, fsyncSync, lstatSync, mkdirSync, openSync,
  readFileSync, readdirSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs'
import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { parseStateConfig, strictStateMode, type StateConfig } from './agent-config.ts'
import { basename, dirname, join } from 'node:path'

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

const leaseName = '.folio-agent-lock.sqlite'
const markerName = '.folio-agent-owner.json'
const sqliteSuffixes = ['', '-journal', '-shm', '-wal']
const leaseFiles = new Set(sqliteSuffixes.map(suffix => leaseName + suffix))

function statIfPresent(path: string) {
  try {
    return lstatSync(path)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
}

export function validateStateDatabase(path: string, strict = strictStateMode()) {
  if (!strict) return
  for (const suffix of sqliteSuffixes) {
    if (statIfPresent(path + suffix)?.isSymbolicLink()) {
      throw new Error('Folio agent state contains a reserved symlink: ' + basename(path + suffix))
    }
  }
}

function checkOwner(dir: string, config: StateConfig) {
  const path = join(dir, markerName)
  const stat = statIfPresent(path)
  if (stat) {
    if (!config.strict) throw new Error('State directory has a strict Folio agent owner')
    try {
      if (!stat.isFile()) throw new Error()
      const marker = JSON.parse(readFileSync(path, 'utf8'))
      if (typeof marker !== 'object' || marker === null || Object.keys(marker).length !== 3
        || marker.version !== 1 || typeof marker.instanceId !== 'string'
        || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(marker.instanceId)
        || (marker.profile !== 'reader' && marker.profile !== 'producer')) throw new Error()
      if (marker.instanceId === config.instanceId && marker.profile === config.profile) return
    } catch {
      throw new Error('Invalid Folio agent state owner marker')
    }
    throw new Error('Folio agent state owner does not match FOLIO_AGENT_INSTANCE_ID and FOLIO_AGENT_PROFILE')
  }
  if (!config.strict) return
  if (!config.adoptState && readdirSync(dir).some(name => !leaseFiles.has(name))) {
    throw new Error('Existing Folio agent state requires FOLIO_AGENT_ADOPT_STATE=1')
  }
  const temp = join(dir, markerName + '.' + randomUUID())
  const fd = openSync(temp, 'wx', 0o600)
  try {
    try {
      writeFileSync(fd, JSON.stringify({ version: 1, instanceId: config.instanceId, profile: config.profile }))
      fsyncSync(fd)
    } finally {
      closeSync(fd)
    }
    renameSync(temp, path)
  } catch (error) {
    if (statIfPresent(temp)) unlinkSync(temp)
    throw error
  }
  const parent = openSync(dir, 'r')
  try {
    fsyncSync(parent)
  } finally {
    closeSync(parent)
  }
}

export function acquireStateLease(config: StateConfig, writer: 'server' | 'cli') {
  const name = basename(config.path)
  if (leaseFiles.has(name) || name === markerName) throw new Error('AGENT_DB_PATH uses a reserved filename')
  const dir = dirname(config.path)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const realDir = realpathSync.native(dir)
  if (config.strict) {
    const stat = lstatSync(realDir)
    if (!stat.isDirectory() || stat.uid !== process.geteuid?.() || (stat.mode & 0o077) !== 0) {
      throw new Error('Folio agent state directory must be owned by the effective user with no group or other permissions')
    }
    validateStateDatabase(join(realDir, name), config.strict)
    validateStateDatabase(join(realDir, leaseName), config.strict)
    if (statIfPresent(join(realDir, markerName))?.isSymbolicLink()) {
      throw new Error('Folio agent state contains a reserved symlink: ' + markerName)
    }
  }
  const lease = new DatabaseSync(join(realDir, leaseName))
  try {
    lease.exec('PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE')
    if (config.strict) lease.exec('BEGIN EXCLUSIVE')
    else if (writer === 'server') lease.exec('BEGIN IMMEDIATE')
    else {
      lease.exec('BEGIN')
      lease.prepare('SELECT name FROM sqlite_schema').all()
    }
    checkOwner(realDir, config)
  } catch (error) {
    lease.close()
    if (error instanceof Error && /locked|busy/.test(error.message)) {
      throw new Error('Folio agent state directory is already leased by a contending writer', { cause: error })
    }
    throw error
  }
  let released = false
  return {
    dir: realDir,
    path: join(realDir, name),
    release() {
      if (released) return
      lease.close()
      released = true
    },
  }
}

const cliLeases = new Map<string, ReturnType<typeof acquireStateLease>>()

export function leaseCliState(config = parseStateConfig()) {
  const existing = cliLeases.get(config.path)
  if (existing) return existing.dir
  const lease = acquireStateLease(config, 'cli')
  cliLeases.set(config.path, lease)
  ensureWritableSqliteTempDir(lease.dir)
  return lease.dir
}
