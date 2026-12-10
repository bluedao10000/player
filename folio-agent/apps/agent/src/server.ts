import { once } from 'node:events'
import type { Server } from 'node:http'
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context'
import { createModels } from '@earendil-works/pi-ai/models'
import { createRegistry, type Harness } from '@earendil-works/pi-durable'
import { growthCommand, growthExtension } from './growth.ts'
import { countVisionInput, createVisionCountClient } from './episode-vision-count.ts'
import { mediaExtension, mediaStatus } from './media.ts'
import { openUsage, closeUsage, pendingUsage, acknowledgeUsage, configureVisionCount, waitForStreamUsage } from './model-api.ts'
import { prepareEpisodeConfiguration } from './episode-configuration-task.ts'
import { runProductionModel } from './production-model.ts'
import { streamWorkbenchRun } from './workbench.ts'
import { research } from './research.ts'
import { ExecutionCounters, readAgentStatus } from './executions.ts'
import { storySceneHandler } from './story-scene-service.ts'
import { acquireStateLease, ensureWritableSqliteTempDir, summarizeRuntimeError } from './sqlite-runtime.ts'
import { parseAgentConfig } from './agent-config.ts'
import { closeAgentListener, createAgentHandler, createAgentServer } from './agent-http.ts'
import { createAdmission } from './admission.ts'
import { closeStageHarness, hasFailedStageCleanup, openStageHarness } from './stage-deadline.ts'

const config = parseAgentConfig()
const lease = acquireStateLease(config, 'server')
const { dir, path } = lease
const admission = createAdmission(config.maxScenes, config.maxProducerRequests)
let server: Server | undefined
let harness: Harness | undefined
let shutdown: Promise<void> | undefined

async function cleanup() {
  const failures: unknown[] = []
  try { await closeAgentListener(server) } catch (error) { failures.push(error) }
  await admission.waitForIdle()
  if (harness) {
    try { await closeStageHarness(path, harness) } catch (error) { failures.push(error) }
  }
  await waitForStreamUsage()
  try { closeUsage() } catch (error) { failures.push(error) }
  if (hasFailedStageCleanup(dir)) failures.push(new Error('State storage cleanup failed'))
  if (failures.length) throw new AggregateError(failures, 'Folio agent cleanup failed')
  lease.release()
}

function stop() {
  shutdown ??= cleanup().catch(error => {
    console.error('[agent] shutdown failed', summarizeRuntimeError(error))
    process.exitCode = 1
  })
}

try {
  const sqliteTmpDir = ensureWritableSqliteTempDir(dir)
  if (sqliteTmpDir !== '/tmp') console.log('Agent SQLite temp dir configured', { sqliteTmpDir })
  openUsage(dir)
  const registry = createRegistry()
  registry.install(mediaExtension)
  registry.install(growthExtension)
  const main = await openStageHarness(path, {
    models: createModels(),
    registry,
    onReport(report) {
      console.error('[agent] harness report', { kind: report.kind, ...summarizeRuntimeError(report.error) })
    },
  })
  harness = main
  const startedAt = new Date().toISOString()
  const counters = new ExecutionCounters()
  server = createAgentServer(createAgentHandler(config, {
    admission,
    counters,
    scene: storySceneHandler(dir, undefined, admission, config.sceneTimeoutMs),
    status: () => readAgentStatus(main, BACKGROUND_CONTEXT, config.version, startedAt, counters),
    pendingUsage,
    acknowledgeUsage,
    growth: input => growthCommand(main, input),
    media: input => mediaStatus(main, input),
    count: countVisionInput,
    workbench: streamWorkbenchRun,
    configuration: (id, input, deadline) => prepareEpisodeConfiguration(dir, id, input, deadline),
    planning: (id, round, attempt, body, deadline) => runProductionModel(dir, id, round, attempt, 'planning', body, deadline),
    research: (id, phase, body, deadline) => research(dir, id, phase, body, deadline),
  }))
  const listening = once(server, 'listening')
  server.listen(config.port, config.host)
  await listening
  const address = server.address()
  if (config.profile === 'producer') {
    if (address && typeof address === 'object') configureVisionCount(createVisionCountClient(address, config.keys.producer?.current))
    main.resume()
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
  console.log('Agent listening', address)
} catch (error) {
  await cleanup().catch(failure => console.error('[agent] startup cleanup failed', summarizeRuntimeError(failure)))
  throw error
}
