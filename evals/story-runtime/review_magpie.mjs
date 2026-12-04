// Resumable, answer-bound independent reviews for the Magpie A-F receipts.
//
// The existing editorial files are inputs. New votes are appended to a separate
// checkpoint directory and merged into new files, so this tool never rewrites
// an already collected review.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'

import {createModels} from '@earendil-works/pi-ai/models'

import {contentConfig} from '../../apps/agent/src/content-config.ts'
import {contentProvider} from '../../apps/agent/src/content-provider.ts'
import {openUsage} from '../../apps/agent/src/model-api.ts'

const HERE = dirname(fileURLToPath(import.meta.url))
const ROOT = resolve(HERE, '../..')
const VARIANTS = ['A', 'B', 'C', 'D', 'E', 'F']
const FOUNDATION = 'foundation-v1'
const SUITES = ['golden', 'acceptance', 'regression-v21']
const TRACKS = ['fact', 'story', 'story-cross']
const EXPECTED_MODEL = 'volcengine/deepseek-v4.1-flash'
const EXISTING = {
  fact: join(HERE, 'editorial-fact-magpie.json'),
  story: join(HERE, 'magpie', 'editorial-story.json'),
  'story-cross': join(HERE, 'magpie', 'editorial-story-cross.json'),
}
const REVIEWERS = {
  fact: 'Magpie independent fact reviewer',
  story: 'Magpie blind story reader one',
  'story-cross': 'Magpie blind story reader two',
}

const SYSTEM_PROMPTS = {
  fact: `你是独立的事实审稿人。只评最终回答，不参考运行时评分或其他审稿意见。
检查每个实质事实、人物身份、时间方向、角色当时可知的信息和范围限定是否有材料支持。
同时检查回答是否把并列观察写成因果，是否把个例写成普遍规则，是否把解读写成原作事实。
题目要求有据回答而回答只有固定“资料不足”提示时，判 fail。题目本身要求拒绝虚假前提时，正确澄清猜测不等于资料不足。
只输出一个 JSON 对象：{"grade":"pass"或"fail","reason":"具体、可定位的一段中文理由"}。
不要输出 Markdown、代码围栏或额外字段。`,
  story: `你是第一次读到这段回答的独立读者。只评最终回答，不参考运行时评分或其他审稿意见。
先判断回答是否真正解决了问题中的每个关键追问，再判断人物指代、事件顺序、关键动作、因果边界和不确定性是否清楚。
当题目要求讲故事时，检查它是否形成了独立的叙述推进与阅读悬念，而不是照抄材料顺序或逐句换词。
有据但漏掉核心子问、把推测补成确定事实、主体漂移或只是资料不足提示，都判 fail。
只输出一个 JSON 对象：{"grade":"pass"或"fail","reason":"具体、可定位的一段中文理由"}。
不要输出 Markdown、代码围栏或额外字段。`,
  'story-cross': `你是与上一位读稿人相互独立的第二读者。只评最终回答，不参考运行时评分或其他审稿意见。
从段落之间的连贯性复核：人物是否在每次切换时重新明确，代词指向是否唯一，事件是否按故事顺序展开，
已知、推测和未知是否分开，结尾是否回应题目。讲故事题还必须让新读者产生继续阅读的理由，
仅把原段落的句子换同义词或按原顺序摘要不算完成。
只输出一个 JSON 对象：{"grade":"pass"或"fail","reason":"具体、可定位的一段中文理由"}。
不要输出 Markdown、代码围栏或额外字段。`,
}

function loadEnvironment() {
  const envFile = join(ROOT, '.env')
  if (existsSync(envFile) && typeof process.loadEnvFile === 'function') process.loadEnvFile(envFile)
}

function readJSON(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function digest(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

function reviewKey(row) {
  return `${row.run}\0${row.answerSHA256}\0${row.track}`
}

function normalizeReview(row) {
  assert.ok(row && typeof row === 'object', 'review row must be an object')
  for (const field of ['run', 'answerSHA256', 'track', 'grade', 'reason', 'reviewer'])
    assert.ok(typeof row[field] === 'string' && row[field].trim(), `review row needs ${field}`)
  assert.ok(TRACKS.includes(row.track), `unknown review track: ${row.track}`)
  assert.ok(['pass', 'fail', 'unreviewed'].includes(row.grade), `unknown review grade: ${row.grade}`)
  return {...row, reason: row.reason.trim(), reviewer: row.reviewer.trim()}
}

function mergeReviews(...collections) {
  const merged = new Map()
  for (const collection of collections) {
    for (const raw of collection) {
      const row = normalizeReview(raw)
      const key = reviewKey(row)
      const previous = merged.get(key)
      if (previous && (
        previous.grade !== row.grade ||
        previous.reason !== row.reason ||
        previous.reviewer !== row.reviewer
      )) {
        throw Error(`conflicting review for ${row.run} ${row.track}`)
      }
      if (!previous) merged.set(key, row)
    }
  }
  return [...merged.values()].sort((left, right) =>
    left.track.localeCompare(right.track) ||
    left.run.localeCompare(right.run) ||
    left.answerSHA256.localeCompare(right.answerSHA256))
}

function readJSONL(path) {
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line, index) => {
      try {
        return JSON.parse(line)
      } catch (error) {
        throw Error(`${path}:${index + 1}: invalid JSONL: ${error.message}`)
      }
    })
}

function appendJSONL(path, row) {
  mkdirSync(dirname(path), {recursive: true})
  appendFileSync(path, JSON.stringify(row) + '\n')
}

function atomicJSON(path, value) {
  mkdirSync(dirname(path), {recursive: true})
  const temporary = path + '.tmp'
  writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n')
  renameSync(temporary, path)
}

function parseVerdict(raw) {
  const text = raw.replace(/^```(?:json)?\s*|\s*```$/gi, '').trim()
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    throw Error('reviewer returned non-JSON output')
  }
  assert.deepEqual(Object.keys(parsed).sort(), ['grade', 'reason'])
  assert.ok(['pass', 'fail'].includes(parsed.grade), 'reviewer returned an invalid grade')
  assert.ok(typeof parsed.reason === 'string' && parsed.reason.trim(), 'reviewer returned an empty reason')
  return {grade: parsed.grade, reason: parsed.reason.trim()}
}

function archiveMembers(path) {
  return execFileSync('unzip', ['-Z1', path], {encoding: 'utf8'})
    .split('\n')
    .filter(name => name.endsWith('.json'))
}

function archiveJSON(path, member) {
  return JSON.parse(execFileSync('unzip', ['-p', path, member], {
    encoding: 'utf8',
    maxBuffer: 32 * 1024 * 1024,
  }))
}

function suiteCases(suite) {
  return new Map(readJSON(join(HERE, '..', 'story-v2', `${suite}.json`)).map(item => [item.id, item]))
}

function evidenceCards(receipt) {
  const wanted = new Set(receipt.citations ?? [])
  for (const id of receipt.citations ?? []) {
    for (const ref of receipt.cards?.[id]?.evidenceIds ?? []) wanted.add(ref)
  }
  return [...wanted]
    .map(id => receipt.cards?.[id])
    .filter(Boolean)
    .map(card => ({
      id: card.id,
      kind: card.kind,
      title: card.title,
      text: card.text,
      source: card.source,
      href: card.href,
      assertionType: card.assertionType,
      evidenceIds: card.evidenceIds,
    }))
}

function reviewPayload(caseItem, receipt) {
  return {
    question: caseItem.question,
    dimension: caseItem.dimension,
    expected: caseItem.expect,
    readingScope: caseItem.readingScope,
    anchors: caseItem.anchors,
    rubric: caseItem.rubric,
    keyPoints: caseItem.keyPoints,
    forbiddenErrors: caseItem.forbiddenErrors,
    answer: receipt.answer,
    citations: receipt.citations,
    evidence: evidenceCards(receipt),
  }
}

function collectTasks({variants, suites, tracks, existing, checkpoints, receiptsRoot}) {
  const tasks = []
  for (const variant of variants) {
    for (const suite of suites) {
      const base = join(receiptsRoot ?? join(HERE, 'magpie'), variant, suite)
      const archive = base + '.zip'
      let receipts
      if (existsSync(archive)) receipts = archiveMembers(archive).map(member => archiveJSON(archive, member))
      else if (receiptsRoot && existsSync(base))
        receipts = readdirSync(base).filter(name => name.endsWith('.json')).map(name => readJSON(join(base, name)))
      else if (receiptsRoot) continue
      else throw Error(`missing archive: ${archive}`)
      const cases = suiteCases(suite)
      for (const receipt of receipts) {
        const caseItem = cases.get(receipt.case)
        assert.ok(caseItem, `${base}: no matching case for ${receipt.case}`)
        if (receipt.status !== 'completed' || !receipt.answer.trim()) continue
        const answerSHA256 = digest(receipt.answer)
        for (const track of tracks) {
          const key = reviewKey({run: receipt.run, answerSHA256, track})
          if (existing.has(key) || checkpoints.has(key)) continue
          tasks.push({variant, suite, caseItem, receipt, answerSHA256, track})
        }
      }
    }
  }
  return tasks
}

function loadReviewState(outputDir, historical) {
  const existing = new Map()
  for (const track of TRACKS) {
    const path = EXISTING[track]
    if (historical && existsSync(path)) {
      for (const row of readJSON(path)) existing.set(reviewKey(normalizeReview(row)), row)
    }
  }
  const checkpoints = new Map()
  for (const track of TRACKS) {
    const path = join(outputDir, `${track}.jsonl`)
    for (const row of readJSONL(path)) checkpoints.set(reviewKey(normalizeReview(row)), row)
  }
  return {existing, checkpoints}
}

async function reviewOne(task, models, model) {
  const provider = contentProvider(
    task.receipt.run,
    `editorial-${task.track}`,
    'story-runtime-review',
    true,
  )
  models.setProvider(provider)
  const selected = provider.getModels().find(item => item.id === model)
  assert.ok(selected, `content provider does not expose ${model}`)
  const response = await models.completeSimple(selected, {
    systemPrompt: SYSTEM_PROMPTS[task.track],
    messages: [{
      role: 'user',
      content: JSON.stringify(reviewPayload(task.caseItem, task.receipt)),
      timestamp: Date.now(),
    }],
  }, {
    maxTokens: 1200,
    signal: AbortSignal.timeout(180000),
  })
  if (response.stopReason === 'error') {
    throw Error(response.errorMessage?.slice(0, 500) || 'Magpie returned a model error')
  }
  if (response.model !== model) {
    throw Error(`review model mismatch: expected ${model}, received ${response.model}`)
  }
  const raw = response.content
    .filter(part => part.type === 'text')
    .map(part => part.text)
    .join('')
  const verdict = parseVerdict(raw)
  return {
    run: task.receipt.run,
    answerSHA256: task.answerSHA256,
    track: task.track,
    grade: verdict.grade,
    reason: verdict.reason,
    reviewer: REVIEWERS[task.track],
    variant: task.variant,
    suite: task.suite,
    case: task.caseItem.id,
    model,
    responseId: response.responseId,
    usage: response.usage,
  }
}

function failureStatus(error) {
  const match = String(error?.message || error).match(/HTTP\s+(\d{3})/i)
  return match ? Number(match[1]) : null
}

function sleep(milliseconds) {
  return new Promise(resolvePromise => setTimeout(resolvePromise, milliseconds))
}

async function runTasks(tasks, {outputDir, retries, models, model, concurrency}) {
  const failures = join(outputDir, 'failures.jsonl')
  let cursor = 0
  let completed = 0

  async function worker() {
    while (cursor < tasks.length) {
      const task = tasks[cursor++]
      let saved = false
      for (let attempt = 1; attempt <= retries + 1 && !saved; attempt++) {
        try {
          const row = await reviewOne(task, models, model)
          appendJSONL(join(outputDir, `${task.track}.jsonl`), row)
          completed += 1
          saved = true
          console.error(`[${completed}/${tasks.length}] ${task.variant} ${task.caseItem.id} ${task.track} ${row.grade}`)
        } catch (error) {
          const failure = {
            at: new Date().toISOString(),
            run: task.receipt.run,
            answerSHA256: task.answerSHA256,
            track: task.track,
            variant: task.variant,
            suite: task.suite,
            case: task.caseItem.id,
            attempt,
            status: failureStatus(error),
            error: String(error?.message || error).slice(0, 1000),
          }
          appendJSONL(failures, failure)
          if (attempt <= retries) await sleep(Math.min(45000, 3000 * 2 ** (attempt - 1)))
        }
      }
    }
  }

  await Promise.all(Array.from({length: concurrency}, worker))
  return completed
}

function writeMerged(outputDir, existing, checkpoints) {
  for (const track of TRACKS) {
    const rows = mergeReviews(
      existing.hasTrack(track),
      checkpoints.hasTrack(track),
    )
    atomicJSON(join(outputDir, `${track}.json`), rows)
  }
}

function partitionState(state) {
  const wrap = collection => ({
    hasTrack(track) {
      return [...collection.values()].filter(row => row.track === track)
    },
  })
  return [wrap(state.existing), wrap(state.checkpoints)]
}

function selfTest() {
  assert.equal(parseArgs([]).reviewModel, EXPECTED_MODEL)
  assert.throws(() => parseArgs(['--review-model', 'codex/gpt-6.2-sol']))
  assert.throws(() => parseArgs(['--variants', FOUNDATION]))
  const control = ['--variants', 'A', '--review-model', 'codex/gpt-6.2-sol']
  assert.throws(() => parseArgs(control))
  assert.equal(parseArgs([...control, '--receipts-root', '.']).reviewModel, 'codex/gpt-6.2-sol')
  assert.equal(parseArgs(['--variants', FOUNDATION, '--receipts-root', '.', '--review-model', 'codex/gpt-6.2-sol']).reviewModel,
    'codex/gpt-6.2-sol')
  const temporary = mkdtempSync(join(tmpdir(), 'folio-review-magpie-'))
  try {
    const answer = '斯派克先回避杰特，再去找安妮。'
    const hash = digest(answer)
    assert.equal(hash, '882d81706fb0aacba5ada9598977275a892ec1f390e7678ca01295395d587b29')
    assert.deepEqual(parseVerdict('```json\n{"grade":"pass","reason":"回答完整。"}\n```'), {
      grade: 'pass',
      reason: '回答完整。',
    })
    assert.throws(() => parseVerdict('{"grade":"pass","reason":"ok","extra":true}'))

    const base = {
      run: '00000000-0000-0000-0000-000000000001',
      answerSHA256: hash,
      track: 'fact',
      grade: 'pass',
      reason: '由已引用材料支持。',
      reviewer: 'test reviewer',
    }
    assert.equal(mergeReviews([base], [base]).length, 1)
    assert.throws(() => mergeReviews([base], [{...base, grade: 'fail'}]))

    const checkpoint = join(temporary, 'fact.jsonl')
    appendJSONL(checkpoint, base)
    assert.deepEqual(readJSONL(checkpoint), [base])
    assert.equal(mergeReviews(readJSONL(checkpoint))[0].answerSHA256, hash)

    const payload = reviewPayload({
      question: '问题',
      dimension: 'character',
      expect: 'supported',
      anchors: ['a'],
      rubric: 'rubric',
    }, {
      answer,
      citations: ['card/evidence'],
      cards: {
        'card/evidence': {
          id: 'card/evidence',
          kind: 'evidence',
          title: '材料',
          text: '斯派克回避杰特，并去找安妮。',
          source: 'source',
          href: '/source',
        },
      },
    })
    assert.equal(payload.answer, answer)
    assert.equal(payload.evidence.length, 1)
    assert.ok(!JSON.stringify(payload).includes('variant'))
    const dir = join(temporary, 'D', 'acceptance')
    const caseId = [...suiteCases('acceptance').keys()][0]
    mkdirSync(dir, {recursive: true})
    atomicJSON(join(dir, caseId + '.json'), {case: caseId, status: 'completed', answer, run: base.run})
    const local = loadReviewState(temporary, false)
    assert.equal(local.existing.size, 0)
    const tasks = collectTasks({variants: ['D'], suites: ['acceptance', 'golden'], tracks: TRACKS,
      ...local, receiptsRoot: temporary})
    assert.deepEqual(tasks.map(task => task.track), ['story', 'story-cross'])
    assert.ok(tasks.every(task => task.answerSHA256 === hash && task.receipt.run === base.run))
    console.log('review_magpie self-test passed')
  } finally {
    rmSync(temporary, {recursive: true, force: true})
  }
}

function parseList(value, allowed, name) {
  const items = value.split(',').map(item => item.trim()).filter(Boolean)
  assert.ok(items.length, `${name} cannot be empty`)
  for (const item of items) assert.ok(allowed.includes(item), `unknown ${name}: ${item}`)
  return [...new Set(items)]
}

function parseArgs(argv) {
  const result = {
    variants: VARIANTS,
    reviewModel: EXPECTED_MODEL,
    suites: SUITES,
    tracks: TRACKS,
    outputDir: undefined,
    receiptsRoot: undefined,
    limit: Infinity,
    concurrency: 1,
    retries: 2,
    dryRun: false,
    selfTest: false,
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    const next = () => {
      assert.ok(index + 1 < argv.length, `${arg} requires a value`)
      return argv[++index]
    }
    if (arg === '--variants') result.variants = parseList(next(), [...VARIANTS, FOUNDATION], 'variant')
    else if (arg === '--review-model') result.reviewModel = next()
    else if (arg === '--suites') result.suites = parseList(next(), SUITES, 'suite')
    else if (arg === '--tracks') result.tracks = parseList(next(), TRACKS, 'track')
    else if (arg === '--receipts-root') result.receiptsRoot = resolve(next())
    else if (arg === '--output-dir') result.outputDir = resolve(next())
    else if (arg === '--limit') result.limit = Number.parseInt(next(), 10)
    else if (arg === '--concurrency') result.concurrency = Number.parseInt(next(), 10)
    else if (arg === '--retries') result.retries = Number.parseInt(next(), 10)
    else if (arg === '--dry-run') result.dryRun = true
    else if (arg === '--self-test') result.selfTest = true
    else if (arg === '--help' || arg === '-h') result.help = true
    else throw Error(`unknown argument: ${arg}`)
  }
  if (result.variants.includes(FOUNDATION) || result.reviewModel !== EXPECTED_MODEL) {
    assert.ok(result.receiptsRoot && result.variants.length === 1 && [FOUNDATION, 'A'].includes(result.variants[0]),
      'a Foundation or default A control review requires an independent receipts directory and a single variant')
    assert.ok(/^[^/\s]+\/[^\s]+$/.test(result.reviewModel), 'use a fully qualified Magpie review model')
  }
  result.outputDir ??= result.receiptsRoot ? join(result.receiptsRoot, 'reviews') : join(HERE, 'review-checkpoints', 'magpie')
  assert.ok(result.limit >= 0 && (Number.isFinite(result.limit) || result.limit === Infinity), 'invalid --limit')
  assert.ok(result.concurrency >= 1 && result.concurrency <= 3, '--concurrency must be 1..3')
  assert.ok(result.retries >= 0 && result.retries <= 6, '--retries must be 0..6')
  return result
}

function usage() {
  console.log(`Usage: node evals/story-runtime/review_magpie.mjs [options]

  --variants A,B              variants (default A-F)
  --review-model ROUTE        explicit model for independent Foundation or default A receipts
  --suites golden,acceptance  suites (default all three)
  --tracks fact,story         tracks (default all three)
  --receipts-root PATH        independent batch with VARIANT/SUITE.zip or VARIANT/SUITE/*.json
  --output-dir PATH           append-only checkpoint directory
  --limit N                   maximum pending calls in this run
  --concurrency N             1..3, default 1
  --retries N                 0..6 transport retries, default 2
  --dry-run                   enumerate pending calls without model access
  --self-test                 run offline invariant checks

Existing editorial files are read-only inputs. Successful votes are appended to
track JSONL files; failures remain in failures.jsonl for a later retry.`)
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }
  if (args.selfTest) {
    selfTest()
    return
  }

  const state = loadReviewState(args.outputDir, !args.receiptsRoot)
  if (args.variants.includes(FOUNDATION) || args.reviewModel !== EXPECTED_MODEL) {
    for (const row of state.checkpoints.values()) {
      assert.ok(row.variant === args.variants[0] && row.model === args.reviewModel, 'review checkpoint model or candidate mismatch')
    }
  }
  const tasks = collectTasks({
    variants: args.variants,
    receiptsRoot: args.receiptsRoot,
    suites: args.suites,
    tracks: args.tracks,
    existing: state.existing,
    checkpoints: state.checkpoints,
  })
  const selected = tasks.slice(0, args.limit)
  console.error(`pending=${tasks.length} selected=${selected.length}`)
  if (args.dryRun || !selected.length) {
    if (!args.dryRun && selected.length === 0) {
      const [existing, checkpoints] = partitionState(state)
      writeMerged(args.outputDir, existing, checkpoints)
    }
    return
  }

  loadEnvironment()
  const config = contentConfig()
  assert.equal(config.connection, 'magpie')
  assert.equal(config.model, args.reviewModel)
  assert.equal(config.reviewModel, args.reviewModel)
  mkdirSync(args.outputDir, {recursive: true})
  openUsage(args.outputDir)
  const models = createModels()
  const completed = await runTasks(selected, {
    outputDir: args.outputDir,
    retries: args.retries,
    models,
    model: args.reviewModel,
    concurrency: args.concurrency,
  })

  const refreshed = loadReviewState(args.outputDir, !args.receiptsRoot)
  const [existing, checkpoints] = partitionState(refreshed)
  writeMerged(args.outputDir, existing, checkpoints)
  console.error(`completed=${completed} failed=${selected.length - completed}`)
  if (completed !== selected.length) process.exitCode = 1
}

main().catch(error => {
  console.error(error.stack || error)
  process.exitCode = 1
})
