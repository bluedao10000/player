import assert from 'node:assert/strict'
import { readFile, writeFile, mkdir, readdir, rename } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { execFile } from 'node:child_process'
import { canonical, digest, normalizeText, parseStrict, reviewDigest, schema, targetLocales } from '../../apps/web/sites/global/src/features/translations/core.ts'
import { validateTargets } from './translation-editorial.mjs'

const locales = ['en', 'ja', 'ko']
assert.deepEqual(new Set(locales), new Set(targetLocales))
export const json = async file => parseStrict(await readFile(file, 'utf8'))
export async function save(file, value) {
  await mkdir(dirname(file), { recursive: true })
  const tmp = file + '.' + process.pid + '.tmp'
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', { mode: 0o600 })
  await rename(tmp, file)
}

export function gateway(host) {
  assert(/^[a-z0-9][a-z0-9_.@-]*$/i.test(host))
  return input => new Promise((resolve, reject) => {
    const child = execFile('ssh', ['-oBatchMode=yes', '-oConnectTimeout=10', host,
      'sudo -n /opt/folio-ops/newsroom/translation-model.sh'], { timeout: 170000 }, (err, stdout) => {
      if (err) return reject(Error('Translation gateway unavailable'))
      try { resolve(parseStrict(stdout)) } catch { reject(Error('Expected a JSON model response')) }
    })
    child.stdin.on('error', reject)
    child.stdin.end(JSON.stringify(input))
  })
}

export async function translateBatch(ask, work, sources, glossary) {
  const data = { work, sources, glossary }
  let feedback
  for (let attempt = 0; attempt < 3; attempt++) {
    const { rows } = await ask({ task: 'translate', ...data, feedback })
    try {
      assert(Array.isArray(rows) && rows.length === sources.length, 'Incorrect row count')
      for (const [i, row] of rows.entries()) {
        assert(Array.isArray(row) && row.length === 3, 'Expected three languages')
        for (const [j, target] of row.entries()) {
          const { text, field } = sources[i]
          assert(typeof target === 'string' && target.trim() && target.length <= Math.max(120, text.length * 10) &&
            normalizeText(target) !== normalizeText(text) && !/[<>\u0000-\u0008]|https?:\/\//i.test(target), 'Invalid translation')
          if (locales[j] === 'en' && /\p{Letter}/u.test(text))
            assert(/[a-z]/i.test(target) && !/[ぁ-ヿ가-힣]/u.test(target), 'Expected English text')
          const source = { identity: { work, page: 'chapter/translation' },
            fields: [{ kind: 'portable', path: '/' + field, raw: text }] }
          validateTargets(source, { locale: locales[j], strings: { [text]: target } })
        }
      }
    } catch (err) {
      feedback = err.message.slice(0, 240)
      continue
    }
    const check = await ask({ task: 'review', ...data, rows })
    if (check.approved === true) return rows
    feedback = String(check.feedback || 'Please retranslate accurately').slice(0, 1000)
  }
  throw Error('Translation review failed for ' + work)
}

async function loadMemory(root) {
  const records = new Map()
  const works = new Map()
  for (const locale of locales) {
    const dir = join(root, locale)
    for (const file of (await readdir(dir, { recursive: true })).sort()) {
      if (!file.endsWith('.review.json')) continue
      const side = await json(join(dir, file))
      const { strings } = await json(join(dir, file.replace(/\.review\.json$/, '.json')))
      const record = { ...side, strings }
      const { work, page } = record
      assert(file === work + '/' + page + '.review.json' && record.locale === locale &&
        record.review_status === 'reviewed' && record.review_digest === await reviewDigest(record), 'Bad baseline ' + file)
      records.set(locale + '/' + work + '/' + page, record)
      if (!works.has(work)) works.set(work, new Map())
      const dict = works.get(work)
      for (const [raw, value] of [...Object.entries(strings), ...Object.values(record.extras).map(x => [x.source, x.target])]) {
        if (!dict.has(raw)) dict.set(raw, {})
        dict.get(raw)[locale] = value
      }
    }
  }
  return { records, works }
}

function sourceLanguage(raw) {
  if (/[ぁ-ヿ]/u.test(raw)) return 'ja'
  if (/[가-힣]/u.test(raw)) return 'ko'
  if (/\p{Script=Han}/u.test(raw)) return 'zh-CN'
  return /[a-z]/i.test(raw) ? 'en' : 'und'
}

export async function prepare(source, baseline, output, cache, ask) {
  const { records, works } = await loadMemory(baseline)
  for (const key of records.keys()) {
    if (!source.inventory.has(key.slice(3))) throw Error('Public inventory shrank, review required: ' + key)
  }
  const plans = []
  const pending = new Map()
  for (const [key, { source: item }] of source.inventory) {
    const { work, page } = item.identity
    const dict = works.get(work) ?? new Map()
    for (const locale of locales) {
      const prev = records.get(locale + '/' + key)
      if (prev?.source_hash === item.hash) continue
      if (prev && prev.work_id !== item.identity.work_id) throw Error('Work identity changed: ' + work)
      const originals = [], strings = Object.create(null), extras = Object.create(null)
      const record = { schema, ...item.identity, locale, source_hash: item.hash, review_status: 'reviewed', extras, originals, strings }
      const before = new Map(prev?.originals?.map(x => [x.path, x]))
      for (const { path, kind, raw, required } of item.fields) {
        if (!raw?.trim()) continue
        const old = before.get(path)
        if (old?.source === raw || kind === 'original') {
          originals.push(old?.source === raw ? old : { path, source: raw, lang: sourceLanguage(raw) })
          continue
        }
        const extra = prev?.extras[path]
        let value = kind === 'extra' ? extra?.source === raw && extra.target :
          prev && Object.hasOwn(prev.strings, raw) && prev.strings[raw]
        if (!value && dict.get(raw)?.[locale]) {
          // A path-specific editorial exception must not travel to a new field.
          const target = dict.get(raw)[locale]
          try {
            validateTargets({ identity: item.identity, fields: [{ path, kind, raw }] },
              { locale, strings: { [raw]: target }, extras: { [path]: { source: raw, target } } })
            value = target
          } catch {
            value = undefined
          }
        }
        const number = /^第\s*(\d+)\s*集$/u.exec(raw)?.[1]
        if (!value && number) value = { en: 'Episode ' + number, ja: 'エピソード' + number, ko: number + '화' }[locale]
        if (!value && !required) continue
        const assign = v => {
          if (kind === 'extra') extras[path] = { source: raw, target: v }
          else strings[raw] = v
        }
        if (value) assign(value)
        else {
          if (!pending.has(work)) pending.set(work, new Map())
          const fields = pending.get(work)
          if (!fields.has(raw)) fields.set(raw, { field: path.split('/').at(-1), text: raw, setters: [] })
          fields.get(raw).setters.push(row => assign(row[locales.indexOf(locale)]))
        }
      }
      if (prev?.title_attribution && item.fields.filter(f => f.path.endsWith('/title') && f.raw)
        .every(f => Object.hasOwn(prev.strings, f.raw) || before.get(f.path)?.source === f.raw))
        record.title_attribution = prev.title_attribution
      plans.push({ key, record })
    }
  }

  let translated = 0
  for (const [work, fields] of pending) {
    const entries = [...fields.values()]
    const terms = [...(works.get(work) ?? [])].filter(([s]) => s.length <= 28 && entries.some(e => e.text.includes(s)))
    const glossary = Object.fromEntries(terms.slice(0, 40))
    for (let start = 0; start < entries.length; ) {
      const batch = []
      let size = 0
      while (start < entries.length && batch.length < 10 && size < 1300) {
        const e = entries[start++]
        batch.push(e)
        size += e.text.length
      }
      const sources = batch.map(({ field, text }) => ({ field, text }))
      const id = await digest(canonical({ work, sources, glossary, version: '1' }))
      const file = join(cache, id + '.json')
      let rows
      try { rows = await json(file) } catch (err) {
        if (err.code !== 'ENOENT') throw err
        rows = await translateBatch(ask, work, sources, glossary)
        await save(file, rows)
      }
      for (const [i, e] of batch.entries()) for (const set of e.setters) set(rows[i])
      translated += sources.length
    }
  }
  for (const { key, record } of plans) {
    const { work, page, locale, strings, public_revision: revision } = record
    record.review_digest = await reviewDigest(record)
    const { strings: _, ...review } = record
    const base = join(output, locale, key)
    await save(base + '.json', { work, page, locale, revision, strings })
    await save(base + '.review.json', review)
  }
  return { changed: [...new Set(plans.map(p => p.key))], translated }
}
