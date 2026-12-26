#!/usr/bin/env node
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, mkdir, readFile, stat, writeFile } from 'node:fs/promises'
import { delimiter, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const reader = './apps/api/internal/handler/reader'
const globalReader = './apps/api/global/internal/handler/reader'
const target = (packagePath, ...tests) => ({ packagePath, tests })
const deliveryTest = 'TestSemanticFindingsNeverWithholdReplies'

// Go reports no skip event for subtests filtered out before t.Run.
export function deliverySubtests(cases) {
  if (!Array.isArray(cases) || !cases.length) throw new Error('The reply delivery fixture is empty.')
  const names = cases.map(row => {
    if (typeof row?.name !== 'string' || !row.name.trim()) throw new Error('Missing reply delivery case name.')
    return deliveryTest + '/' + row.name.replace(/\s/gu, '_')
  })
  if (new Set(names).size !== names.length) throw new Error('Duplicate reply delivery case name.')
  return names
}

// These are existing input/output contracts, not a replacement for the complete
// regression suite. A renamed or removed contract must be reviewed here too.
export const contractSuites = [
  {
    id: 'inference', title: 'Inference authentication, task isolation and cancellation', database: false,
    targets: [target('./apps/agent/inference', 'TestAuthBoundsAndTaskIsolation', 'TestCancellationStopsUpstream', 'TestNoRetryOrCredentialRedirect')],
  },
  {
    id: 'reply-delivery', title: 'Reply delivery and bounded hard-validation retries', database: false,
    targets: [target('./apps/agent/roleplay', deliveryTest, 'TestHardViolationsRewriteOnce', 'TestProviderFailureAndCancellationAreNotRetried')],
  },
  {
    id: 'reader-session', title: 'Private sessions, watched confirmation, idempotent billing and withdrawal', database: true,
    targets: [reader, globalReader].map(path => target(path, 'TestRoleplayWatchAndPrivateSession')),
  },
  {
    id: 'quota', title: 'Concurrent member and guest quota admission', database: true,
    targets: [
      target('./apps/api/internal/service/readerquota', 'TestConcurrentReaderQuota', 'TestConcurrentGuestAdmission'),
      target('./apps/api/global/internal/service/readerquota', 'TestConcurrentReaderQuota'),
    ],
  },
  {
    id: 'publication', title: 'Published content, region isolation, withdrawal and explicit routing', database: true,
    targets: [target('./apps/api/content', 'TestEmbeddedPublishedContent', 'TestContentHTTPRouteSelection', 'TestGlobalContentDatesAndWithdrawal')],
  },
  {
    id: 'reader-runtime', title: 'Replay, credit accounting, worker cancellation and takeover', database: true,
    targets: [reader, globalReader].map(path => target(path,
      'TestExplorationRuntimeReplayAndHistory', 'TestExplorationCreditsAcrossSessions',
      'TestExplorationRuntimeTwoWorkersAndStop', 'TestExplorationRuntimeTakeoverAndFinishRace')),
  },
  {
    id: 'migration', title: 'Legacy schema compatibility and concurrent migration', database: true,
    targets: [
      target('./apps/api/internal/repository/database', 'TestBackupMigrationCompatibility'),
      target('./apps/api/global/internal/repository/database', 'TestBackupMigrationCompatibility'),
    ],
  },
]

const readerJourneys = {
  id: 'reader-journeys', title: 'Guest sign-in, chapter restore, streaming fallback and published media',
  database: true, browser: true,
  targets: [target(reader, 'TestExplorationBrowserRestoresChapter', 'TestExplorationBrowserStreamsAndFallsBack', 'TestCompanionMediaSingleGapDrill')],
}

/** Reject empty, skipped, truncated or failed runs even when Go exits with 0. */
export function analyzeGoTestOutput(stdout, { packageName, requiredTests, requiredSubtests = [], exitCode, signal, timedOut = false, processError = null }) {
  const started = new Set()
  const passed = new Set()
  const failed = new Set()
  const skipped = new Set()
  const finished = new Set()
  const problems = []
  let packagePassed = false
  let invalidLines = 0
  for (const line of stdout.split(/\r?\n/)) {
    if (!line.trim()) continue
    let event
    try { event = JSON.parse(line) } catch { invalidLines++; continue }
    if (!event || typeof event.Action !== 'string') { invalidLines++; continue }
    if (event.Action === 'fail' || event.Action === 'build-fail') failed.add(event.Test || event.Package || 'build')
    if (event.Action === 'skip') skipped.add(event.Test || event.Package || 'package')
    if (event.Package !== packageName) continue
    if (event.Test) {
      if (event.Action === 'run') started.add(event.Test)
      if (event.Action === 'pass') passed.add(event.Test)
      if (['pass', 'fail', 'skip'].includes(event.Action)) finished.add(event.Test)
    } else if (event.Action === 'pass') packagePassed = true
  }
  const missing = [...requiredTests, ...requiredSubtests].filter(name => !started.has(name))
  const passedSubtests = requiredSubtests.filter(name => started.has(name) && passed.has(name))
  const incomplete = [...started].filter(name => !finished.has(name))
  const requiredPassed = requiredTests.filter(name => started.has(name) && passed.has(name))
  if (!requiredTests.length) problems.push('No required contracts were selected.')
  if (missing.length) problems.push('Required contracts did not run: ' + missing.join(', '))
  if (requiredPassed.length !== requiredTests.length) problems.push('Not every required contract completed successfully.')
  if (passedSubtests.length !== requiredSubtests.length) problems.push('Not every required subtest completed successfully.')
  if (incomplete.length) problems.push('Tests started but did not finish: ' + incomplete.join(', '))
  if (failed.size) problems.push('Failed tests or packages: ' + [...failed].join(', '))
  if (skipped.size) problems.push('Skipped tests or packages: ' + [...skipped].join(', '))
  if (!packagePassed) problems.push('The target package did not report a completed pass.')
  if (invalidLines) problems.push('Invalid go test JSON lines: ' + invalidLines)
  if (exitCode !== 0) problems.push('Go process did not exit successfully (code ' + String(exitCode) + ').')
  if (signal) problems.push('Go process was terminated by ' + signal + '.')
  if (timedOut) problems.push('The runner time limit was exceeded.')
  if (processError) problems.push(processError)
  return {
    passed: problems.length === 0, requiredTests, passedTests: requiredPassed, requiredSubtests, passedSubtests,
    observedTestCount: started.size, skippedTests: [...skipped], failedTests: [...failed],
    missingTests: missing, incompleteTests: incomplete, problems,
  }
}

export function redactLog(text, sensitiveValues = []) {
  let result = String(text)
  for (const value of [...new Set(sensitiveValues)].filter(Boolean).sort((a, b) => b.length - a.length)) {
    result = result.split(value).join('[redacted]')
    result = result.split(JSON.stringify(value).slice(1, -1)).join('[redacted]')
  }
  return result
    .replace(/\b(?:https?|postgres(?:ql)?):\/\/[^\s"'<>]+/gi, '[redacted-url]')
    .replace(/\b(Bearer)\s+[^\s"',}]+/gi, '$1 [redacted]')
    .replace(/\b(password|api[_-]?key|access[_-]?token)\s*[=:]\s*[^\s,;]+/gi, '$1=[redacted]')
}

function secretsFrom(env) {
  const values = Object.entries(env)
    .filter(([key, value]) => /(?:DATABASE_URL|TOKEN|SECRET|PASSWORD|API_KEY)/i.test(key) && value.length >= 4)
    .map(([, value]) => value)
  try {
    const url = new URL(env.KNOWLEDGE_TEST_DATABASE_URL)
    if (url.password.length >= 4) values.push(url.password, decodeURIComponent(url.password))
  } catch { /* pgx also supports non-URL connection strings. */ }
  return values
}

// Preserve build tooling and system settings, never inherit application/model
// credentials or production routing. The tests install their own local fixtures.
function isolatedEnvironment(env) {
  const names = new Set(('PATH HOME USER LOGNAME TMPDIR TMP TEMP LANG LANGUAGE TZ SYSTEMROOT SystemRoot ComSpec PATHEXT ' +
    'GOROOT GOPATH GOCACHE GOMODCACHE GOPROXY GOSUMDB GOPRIVATE GONOPROXY GONOSUMDB GOTOOLCHAIN GOFLAGS GOMAXPROCS GOOS GOARCH ' +
    'CC CXX CFLAGS CXXFLAGS CPPFLAGS LDFLAGS PKG_CONFIG_PATH SSL_CERT_FILE SSL_CERT_DIR ' +
    'HTTP_PROXY HTTPS_PROXY ALL_PROXY NO_PROXY http_proxy https_proxy all_proxy no_proxy ' +
    'LD_LIBRARY_PATH DYLD_LIBRARY_PATH NODE_EXTRA_CA_CERTS PLAYWRIGHT_BROWSERS_PATH CHROME_DEVEL_SANDBOX').split(' '))
  const result = Object.fromEntries(Object.entries(env).filter(([key]) => names.has(key) || /^(?:LC_|CGO_|XDG_)/.test(key)))
  if (env.KNOWLEDGE_TEST_DATABASE_URL) result.KNOWLEDGE_TEST_DATABASE_URL = env.KNOWLEDGE_TEST_DATABASE_URL
  result.GIN_MODE = 'release'
  return result
}

function execute(command, args, env, timeoutMs) {
  return new Promise(resolveResult => {
    const child = spawn(command, args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' })
    const stdout = [], stderr = []
    let size = 0, timedOut = false, processError = null, killTimer
    const terminate = () => {
      try { process.platform === 'win32' ? child.kill('SIGTERM') : process.kill(-child.pid, 'SIGTERM') } catch {}
      killTimer = setTimeout(() => {
        try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL') } catch {}
      }, 3000)
      killTimer.unref()
    }
    const timeout = setTimeout(() => { timedOut = true; terminate() }, timeoutMs)
    const onSignal = signal => { processError = 'Runner interrupted by ' + signal + '.'; terminate() }
    const onInt = () => onSignal('SIGINT'), onTerm = () => onSignal('SIGTERM')
    process.once('SIGINT', onInt)
    process.once('SIGTERM', onTerm)
    const collect = destination => chunk => {
      size += chunk.length
      if (size <= 16 * 1024 * 1024) destination.push(chunk)
      else if (!processError) { processError = 'Go output exceeded the runner limit.'; terminate() }
    }
    child.stdout.on('data', collect(stdout))
    child.stderr.on('data', collect(stderr))
    child.once('error', error => { processError = 'Could not execute the command (' + (error.code || 'spawn error') + ').' })
    child.once('close', (exitCode, signal) => {
      clearTimeout(timeout)
      clearTimeout(killTimer)
      process.removeListener('SIGINT', onInt)
      process.removeListener('SIGTERM', onTerm)
      resolveResult({ stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString(), exitCode, signal, timedOut, processError })
    })
  })
}

async function executable(name, env) {
  const paths = isAbsolute(name) || name.includes('/') ? [resolve(name)] : (env.PATH || '').split(delimiter).map(dir => join(dir, name))
  for (const candidate of paths) {
    try { await access(candidate, constants.X_OK); if ((await stat(candidate)).isFile()) return candidate } catch {}
  }
  return null
}

const help = `Run explicit existing Go risk contracts; skips and empty runs are failures.

Usage: node tools/quality/go-contracts.mjs [options]
  --suite NAME             contracts (default), one group below, or reader-journeys
  --list                   List groups, dependencies and exact commands; do not run
  --dry-run                Show the selected commands; do not require dependencies
  --go PATH                Go compiler executable (default: FOLIO_GO_BIN or go)
  --timeout-seconds N      Per-package Go test timeout (default: 300)
  --help, -h               Show this help

Database groups require KNOWLEDGE_TEST_DATABASE_URL for an isolated PostgreSQL
database with permission to create/drop temporary schemas. No model keys are used.
reader-journeys also requires a working Chromium (CHROME_BIN overrides discovery),
npm dependencies and apps/web/dist/reader-api/reader-api.js. It sets
FOLIO_RUN_BROWSER_TESTS=1 and a private COMPANION_MEDIA_DRILL_DIR automatically.
Reports: .local/quality/go-contracts/<suite>/<run-id>/report.json
Full regressions remain available separately; this runner never deletes tests.
`

const commandArgs = (item, seconds) => ['test', '-json', '-count=1', '-p=1', '-skip=^$', '-timeout=' + seconds + 's', item.packagePath,
  '-run', '^(' + item.tests.join('|') + ')$']

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: {
    help: { type: 'boolean', short: 'h' }, list: { type: 'boolean' }, 'dry-run': { type: 'boolean' },
    suite: { type: 'string', default: 'contracts' }, go: { type: 'string' },
    'timeout-seconds': { type: 'string', default: '300' },
  } })
  if (values.help) { console.log(help); return 0 }
  const allSuites = [...contractSuites, readerJourneys]
  const suites = values.suite === 'contracts' ? contractSuites : allSuites.filter(suite => suite.id === values.suite)
  if (!suites.length) throw new Error('Unknown suite. Use --list to see supported names.')
  const seconds = Number(values['timeout-seconds'])
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 1800) throw new Error('--timeout-seconds must be an integer from 1 to 1800.')
  if (values.list || values['dry-run']) {
    const selected = values.list ? allSuites : suites
    console.log(JSON.stringify(selected.map(suite => ({
      id: suite.id, title: suite.title, defaultContract: !suite.browser,
      dependencies: ['Go 1.25+', ...(suite.database ? ['KNOWLEDGE_TEST_DATABASE_URL'] : []), ...(suite.browser ? ['Chromium', 'npm dependencies', 'reader-api build'] : [])],
      commands: suite.targets.map(item => ['go', ...commandArgs(item, seconds)]),
    })), null, 2))
    return 0
  }

  const startedAt = new Date().toISOString()
  const reportDir = join(root, '.local/quality/go-contracts', values.suite, startedAt.replace(/[:.]/g, '-') + '-' + process.pid)
  await mkdir(reportDir, { recursive: true, mode: 0o700 })
  const sensitiveValues = secretsFrom(process.env)
  const redact = text => redactLog(text, sensitiveValues)
  const env = isolatedEnvironment(process.env)
  const report = { schema: 'folio-go-contracts/v1', suite: values.suite, startedAt, status: 'failed', preflight: {}, runs: [], problems: [] }
  const planned = suites.flatMap(suite => suite.targets.map(item => ({ suite, item })))
  report.plannedRuns = planned.length
  const reportPath = join(reportDir, 'report.json')
  try {
    if (suites.some(suite => suite.database) && !env.KNOWLEDGE_TEST_DATABASE_URL?.trim()) {
      throw new Error('Set KNOWLEDGE_TEST_DATABASE_URL to an isolated PostgreSQL test database. No tests were run.')
    }
    report.preflight.databaseConfigured = Boolean(env.KNOWLEDGE_TEST_DATABASE_URL?.trim())
    const go = await executable(values.go || process.env.FOLIO_GO_BIN || 'go', env)
    if (!go) throw new Error('Go compiler was not found. Put Go 1.25+ on PATH or use --go.')
    const version = await execute(go, ['version'], env, 15000)
    const match = version.stdout.trim().match(/^go version go(\d+)\.(\d+)(?:\.(\d+))?\S* \S+\/\S+$/)
    const minimum = (await readFile(join(root, 'go.mod'), 'utf8')).match(/^go (\d+)\.(\d+)/m)
    if (version.exitCode !== 0 || version.timedOut || !match) throw new Error('The selected go executable is not a working Go compiler (go version failed).')
    if (Number(match[1]) < Number(minimum[1]) || Number(match[1]) === Number(minimum[1]) && Number(match[2]) < Number(minimum[2])) {
      throw new Error('The selected Go compiler is older than the version required by go.mod.')
    }
    report.preflight.goVersion = version.stdout.trim()

    if (suites.some(suite => suite.browser)) {
      let browser
      for (const name of process.env.CHROME_BIN ? [process.env.CHROME_BIN] : ['google-chrome', 'chromium', 'chromium-browser']) {
        const candidate = await executable(name, env)
        if (!candidate) continue
        const result = await execute(candidate, ['--version'], env, 15000)
        if (result.exitCode === 0 && /(?:Chromium|Google Chrome|Chrome for Testing)\s+\d+/i.test(result.stdout)) { browser = candidate; break }
      }
      if (!browser) throw new Error('A working Chromium is required; CHROME_BIN must point to an executable that supports --version.')
      const build = await stat(join(root, 'apps/web/dist/reader-api/reader-api.js')).catch(() => null)
      if (!build?.isFile() || build.size === 0) throw new Error('Build the reader API first: npm run build:reader-api -w @anime/web.')
      env.CHROME_BIN = browser
      env.FOLIO_RUN_BROWSER_TESTS = '1'
      env.COMPANION_MEDIA_DRILL_DIR = join(reportDir, 'media-drill')
      await mkdir(env.COMPANION_MEDIA_DRILL_DIR, { mode: 0o700 })
      report.preflight.chromiumVerified = true
      report.preflight.readerApiBuildPresent = true
    }

    for (const [index, { suite, item }] of planned.entries()) {
      const args = commandArgs(item, seconds)
      const requiredSubtests = item.tests.includes(deliveryTest)
        ? deliverySubtests(JSON.parse(await readFile(join(root, 'apps/agent/evals/reply-contract/replies.json'), 'utf8')))
        : []
      console.log('[' + suite.id + '] ' + item.packagePath + ' (' + item.tests.length + ' required contracts)')
      const result = await execute(go, args, env, (seconds + 120) * 1000)
      const analysis = analyzeGoTestOutput(result.stdout, {
        packageName: 'folio.local/' + item.packagePath.slice(2), requiredTests: item.tests, requiredSubtests, ...result,
      })
      const logStem = String(index + 1).padStart(2, '0') + '-' + suite.id
      // Redact decoded Output strings before serializing so escaped URLs and
      // connection errors cannot preserve credentials inside JSON event logs.
      const safeEvents = result.stdout.split(/\r?\n/).filter(Boolean).map(line => {
        try { return JSON.stringify(JSON.parse(line), (_, value) => typeof value === 'string' ? redact(value) : value) }
        catch { return JSON.stringify({ Action: 'runner-output', Output: redact(line) }) }
      }).join('\n')
      await writeFile(join(reportDir, logStem + '.jsonl'), safeEvents + '\n', { mode: 0o600 })
      await writeFile(join(reportDir, logStem + '.stderr.log'), redact(result.stderr), { mode: 0o600 })
      report.runs.push({ suite: suite.id, packagePath: item.packagePath, command: ['go', ...args], ...analysis,
        exitCode: result.exitCode, signal: result.signal, log: logStem + '.jsonl', stderrLog: logStem + '.stderr.log' })
      const details = requiredSubtests.length ? ' + ' + analysis.passedSubtests.length + '/' + requiredSubtests.length + ' subtests' : ''
      console.log('[' + suite.id + '] ' + (analysis.passed ? 'PASS' : 'FAIL') + ' ' + analysis.passedTests.length + '/' + item.tests.length + details)
      if (!analysis.passed) {
        report.problems.push(...analysis.problems)
        break
      }
    }
    report.status = report.runs.length === planned.length && report.runs.every(run => run.passed) ? 'passed' : 'failed'
  } catch (error) {
    report.problems.push(redact(error.message))
  } finally {
    report.finishedAt = new Date().toISOString()
    report.notRun = planned.slice(report.runs.length).map(({ suite, item }) => ({ suite: suite.id, packagePath: item.packagePath, tests: item.tests }))
    await writeFile(reportPath, JSON.stringify(report, (_, value) => typeof value === 'string' ? redact(value) : value, 2) + '\n', { mode: 0o600 })
    console.log('Report: ' + relative(root, reportPath))
  }
  if (report.status !== 'passed') {
    for (const problem of report.problems) console.error(redact(problem))
    return 1
  }
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(code => { process.exitCode = code }).catch(error => {
    console.error('Go contract runner failed: ' + redactLog(error.message, secretsFrom(process.env)))
    process.exitCode = 1
  })
}
