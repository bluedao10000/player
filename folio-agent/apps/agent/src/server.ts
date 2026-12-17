import { once } from 'node:events'
import { mkdirSync } from 'node:fs'
import type { Server } from 'node:http'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, Harness } from '@earendil-works/pi-durable'
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node'
import { mediaDir, mediaExtension, mediaStatus } from './media.ts'
import { openUsage, closeUsage, pendingUsage, acknowledgeUsage } from './model-api.ts'
import { acquireStateLease, ensureWritableSqliteTempDir, summarizeRuntimeError } from './sqlite-runtime.ts'
import { parseAgentConfig } from './agent-config.ts'
import { createAgentHandler, createAgentServer } from './agent-http.ts'

const config = parseAgentConfig()
const lease = acquireStateLease(config)
let server: Server | undefined
let harness: Harness | undefined
let shutdown: Promise<void> | undefined

async function cleanup() {
  if (server?.listening) {
    const listener = server
    await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  }
  await harness?.close(BACKGROUND_CONTEXT)
  closeUsage()
  lease.release()
}

function stop() {
  shutdown ??= cleanup().catch(error => {
    console.error('[agent] shutdown failed', summarizeRuntimeError(error))
    process.exitCode = 1
  })
}

try {
  ensureWritableSqliteTempDir(lease.dir)
  mkdirSync(mediaDir, { recursive: true, mode: 0o700 })
  openUsage(lease.dir)
  const registry = createRegistry()
  registry.install(mediaExtension)
  const storage = await openNodeSqliteStorage(lease.path)
  const main = await Harness.open(storage, {
    models: createModels(),
    registry,
    onReport(report) {
      console.error('[agent] harness report', { kind: report.kind, ...summarizeRuntimeError(report.error) })
    },
  }, BACKGROUND_CONTEXT).catch(async error => {
    await storage.close(BACKGROUND_CONTEXT)
    throw error
  })
  harness = main
  server = createAgentServer(createAgentHandler(config, {
    pendingUsage,
    acknowledgeUsage,
    media: input => mediaStatus(main, input),
  }))
  const listening = once(server, 'listening')
  server.listen(config.port, config.host)
  await listening
  main.resume()
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  console.log('Agent listening', server.address())
} catch (error) {
  await cleanup().catch(failure => console.error('[agent] startup cleanup failed', summarizeRuntimeError(failure)))
  throw error
}
