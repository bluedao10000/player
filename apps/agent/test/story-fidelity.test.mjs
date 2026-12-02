import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { checkNarrativeFidelity, parseNarrativePlan, repairNarrativePlan } from '../src/story-fidelity.ts'
import { scopedStyleProfile, supportsStyleClaim } from '../src/story-intelligence.ts'

const analysis = {mode: 'narrative_analysis', primary: 'get_narrative_links', supporting: []}
const storytelling = {mode: 'storytelling', primary: 'get_story_events', supporting: []}
const card = (n, text, extras = {}) => ({
  id: `work/1/assertion/${n}`, kind: 'assertion', assertionType: 'fact', domain: 'event', predicate: 'action',
  source: 'Published evidence', title: 'Title', href: '/work/work/chapter/chapter-a#reading-1',
  evidenceIds: ['work/1/chapter-a/evidence/offset-a'], text, ...extras,
})
const source = (card, quote = card.text) => ({cardId: card.id, quote})
const segment = (card, text, type = 'fact') => ({type, text, cardIds: [card.id]})
const approve = (index, proofs, styleClaims = []) => ({index, proofs, styleClaims})
const report = (approved = [], coverage = [], missing = [], additionalOmissions = []) => ({
  approved, coverage, missing, additionalOmissions,
})
const byId = cards => new Map(cards.map(card => [card.id, card]))

test('the archived payoff draft does not satisfy the independently identified final action', () => {
  const raw = JSON.parse(readFileSync(new URL('../../../evals/story-fixture/graph-probe/after/tidepost-watch.json', import.meta.url)))
  const [payoff] = raw.readerResponse.cards
  const before = source(payoff, '颤了一下')
  const after = source(payoff, '向前走了一格')
  const beats = [before, after].map(ref => ({kind: 'interpretation', sources: [ref]}))
  const {question} = raw
  const plan = parseNarrativePlan({facets: [{part: '怎样呼应', beats}]}, [payoff], question, ['怎样呼应'])
  const parts = [segment(payoff, raw.answer, 'interpretation')]
  const incomplete = checkNarrativeFidelity(report([approve(0, [before])], [
    {beatId: 'q1:1', indexes: [0]},
    {beatId: 'q1:2', indexes: [0]},
  ]), parts, byId([payoff]), question, plan, analysis)
  assert.equal(incomplete.valid, true)
  assert.deepEqual(incomplete.kept, parts)
  assert.deepEqual(incomplete.omitted.map(beat => beat.sources[0]), [after])
  const missingRow = checkNarrativeFidelity(report([approve(0, [before])], [{beatId: 'q1:1', indexes: [0]}]),
    parts, byId([payoff]), question, plan, analysis)
  assert.equal(missingRow.valid, false)
  assert.deepEqual(missingRow.kept, parts)
  assert.deepEqual(missingRow.omitted.map(beat => beat.sources[0]), [after])

  const revised = [segment(payoff, '等船时，表针只是一颤。离开时，它才向前迈了一格。', 'interpretation')]
  const complete = checkNarrativeFidelity(report([approve(0, [before, after])], [
    {beatId: 'q1:1', indexes: [0]},
    {beatId: 'q1:2', indexes: [0]},
  ]), revised, byId([payoff]), question, plan, analysis)
  assert.deepEqual(complete.omitted, [])
  assert.deepEqual(complete.kept, revised)
})

test('planned facts require fact cards and verbatim evidence for every source', () => {
  const fact = card(1, '明把灯交给了清。')
  const reading = card(2, '两人把这盏灯当成许诺。', {assertionType: 'interpretation'})
  const question = '谁交出灯？清后来怎么用了灯？'
  const planWith = (src, kind = 'fact') => ({facets: [{part: '谁交出灯', beats: [{kind, sources: [src]}]}]})
  assert.equal(parseNarrativePlan(planWith(source(fact, '清把灯送给明')), [fact], question), undefined)
  assert.equal(parseNarrativePlan(planWith(source(reading)), [fact, reading], question), undefined)
  const partial = parseNarrativePlan(planWith(source(fact)), [fact], question, ['清后来怎么用了灯'])
  assert.equal(partial.facets[0].beats.length, 1)
  assert.deepEqual(partial.facets[1], {id: 'q2', part: '清后来怎么用了灯', beats: []})
  assert.ok(parseNarrativePlan(planWith(source(reading), 'interpretation'), [fact, reading], question))
})

test('a declined hook cannot establish coverage, and unsupported portions do not erase grounded actions', () => {
  const fact = card(1, '通信箱里有一封没有落款的信。')
  const question = '箱子里有什么？能确定寄信人吗？'
  const plan = parseNarrativePlan({facets: [
    {part: '箱子里有什么', beats: [{kind: 'fact', sources: [source(fact, '没有落款的信')]}]},
    {part: '能确定寄信人吗', beats: [], gap: '寄信人'},
  ]}, [fact], question)
  const draft = [
    segment(fact, '箱里装着一封信，信上没署名。'),
    segment(fact, '这封无须落款的信为何到了这里？', 'hook'),
  ]
  const result = checkNarrativeFidelity(report([approve(0, [source(fact)])],
    [{beatId: 'q1:1', indexes: [0, 1]}], ['箱子里有什么', '寄信人']), draft, byId([fact]), question, plan, storytelling)
  assert.deepEqual(result.kept, [draft[0]])
  assert.deepEqual(result.missing, ['寄信人'])
  assert.deepEqual(result.omitted, [])
})

test('a missed action cannot prove an exemption, even inside an approved hook', () => {
  const observation = card(1, '门上没有盖通行章。')
  const rule = card(2, '白班进入这扇门不必盖通行章。', {domain: 'world', predicate: 'rule'})
  const question = '通行章是怎么回事？'
  const draft = [
    segment(observation, '这扇不必盖章的门通向哪里？', 'hook'),
    segment(observation, '看见门上没盖章，并不能说明不必盖章。', 'interpretation'),
    segment(rule, '白班从这里进，可以不用盖章，不需要出示章印。'),
  ]
  const result = checkNarrativeFidelity(report([
    approve(0, [source(observation)]), approve(1, [source(observation)]), approve(2, [source(rule)]),
  ]), draft, byId([observation, rule]), question, undefined, storytelling)
  assert.deepEqual(result.kept, draft.slice(1))
})

test('repair makes an independently discovered omission a mandatory reviewed beat', () => {
  const fact = card(1, '钥匙回来后，苍用它勾开了闸门。')
  const question = '钥匙成了什么用场？'
  const rawOmission = {part: '什么用场', kind: 'fact', sources: [source(fact, '勾开了闸门')]}
  const missed = checkNarrativeFidelity(report([], [], [], [rawOmission]), [], byId([fact]), question, undefined, analysis)
  assert.equal(missed.valid, true)
  const plan = repairNarrativePlan(undefined, missed.omitted)
  const invalid = checkNarrativeFidelity(report(), [], byId([fact]), question, plan, analysis)
  assert.equal(invalid.valid, false)
  assert.equal(invalid.omitted.length, 1)
})

test('exact proofs do not authorize passage copying or an unsupported cause', () => {
  const fact = card(1, '经过空空荡荡的走廊，霞放下借来的旧伞，然后把没有上锁的木门轻轻合上。')
  const question = '门和伞之间有什么关系？'
  const draft = [segment(fact, fact.text), segment(fact, '因为归还旧伞，木门便被锁上。')]
  const result = checkNarrativeFidelity(report(draft.map((_, index) => approve(index, [source(fact)]))),
    draft, byId([fact]), question, undefined, analysis)
  assert.equal(result.valid, true)
  assert.deepEqual(result.kept, [])
})

test('style coverage requires independent chapters of the same work and edition, with distinct dimensions', () => {
  const local = card(1, '本段多用停顿。', {domain: 'style', predicate: 'pacing', assertionType: 'interpretation',
    href: '/work/work/scene/waiting#reading-1'})
  const repeated = card(2, '这一段常有停顿。', {domain: 'style', predicate: 'pacing',
    href: local.href, evidenceIds: ['work/1/chapter-a/evidence/offset-b']})
  const visual = card(3, '街道以深蓝调为主。', {domain: 'style', predicate: 'visual',
    evidenceIds: ['work/1/chapter-b/evidence/offset-a']})
  const voice = card(4, '清讲话经常省掉主语。', {domain: 'character', predicate: 'voice', subject: 'qing'})
  const fromOtherEdition = card(5, '这一版经常停顿。', {id: 'work/2/assertion/5', domain: 'style', predicate: 'pacing',
    evidenceIds: ['work/2/chapter-b/evidence/offset-a']})
  const fromChapterB = card(6, '第二章用停顿拉长了等待。', {domain: 'style', predicate: 'pacing',
    evidenceIds: ['work/1/chapter-b/evidence/offset-a']})
  const linked = {...fromChapterB, links: [{kind: 'payoff', targetId: repeated.id, evidenceId: repeated.evidenceIds[0]}]}
  const unclassified = card(7, '一条未经分类的观察。', {domain: 'style', predicate: 'unclassified'})
  const onlyLocal = [local, repeated, visual, voice, fromOtherEdition, linked, unclassified]
  const localProfile = scopedStyleProfile(onlyLocal)
  assert.ok(!localProfile.some(item => item.scope === 'work'))
  assert.ok(localProfile.some(item => item.scope === 'scene' && item.scene === 'waiting'))
  assert.ok(localProfile.some(item => item.scope === 'chapter' && item.dimension === 'visual'))
  assert.ok(localProfile.some(item => item.scope === 'character_voice' && item.character === 'qing'))
  const cards = [local, repeated, visual, voice, fromOtherEdition, fromChapterB, unclassified]
  const whole = scopedStyleProfile(cards).filter(item => item.scope === 'work')
  assert.equal(whole.length, 1)
  assert.equal(whole[0].assertionType, 'interpretation')
  assert.deepEqual(whole[0].chapters, ['chapter-a', 'chapter-b'])
  const claim = {scope: 'work', dimension: 'pacing'}
  const part = {type: 'interpretation', text: '在读过的两章里，叙述都为等待留出停顿。', cardIds: [local.id, fromChapterB.id]}
  assert.ok(supportsStyleClaim(part, cards, claim))
  assert.ok(!supportsStyleClaim({...part, type: 'fact'}, cards, claim))
  assert.ok(!supportsStyleClaim(part, cards, {scope: 'work', dimension: 'language'}))
  assert.ok(!supportsStyleClaim({...part, cardIds: [local.id, repeated.id]}, cards, claim))
})

test('indexed source sentences support independent coverage and preserve inference limits', () => {
  const fact = card(1, '那封信没有落款。')
  const q = '没有落款是否等于不用落款？'
  const plan = parseNarrativePlan({facets:[{part:'没有落款',beats:[{kind:'fact',sources:[source(fact,'没有落款')]}]}]},[fact],q)
  const draft = [segment(fact,'因此，一次没有落款，不等于规章规定无需落款。','interpretation')]
  const indexed = report([approve(0,[{source:0,sentence:0}])],[{beatId:'q1:1',indexes:[0]}])
  assert.deepEqual(checkNarrativeFidelity(indexed,draft,byId([fact]),q,plan,analysis).kept,draft)
  assert.equal(checkNarrativeFidelity(indexed,draft,byId([fact]),q,plan,analysis).omitted.length,0)
  const outside = report([approve(0,[{source:0,sentence:1}])],[{beatId:'q1:1',indexes:[0]}])
  assert.equal(checkNarrativeFidelity(outside,draft,byId([fact]),q,plan,analysis).kept.length,0)
})

test('a reviewer can remove an unused citation only after confirming the whole statement', () => {
  const letter=card(1,'许摊开一封信，纸上没有落款。'), other=card(2,'门外停着一辆车。')
  const draft=[{...segment(letter,'纸上没写寄信人的名字。'),cardIds:[letter.id,other.id]}]
  const verify=flag=>checkNarrativeFidelity(report([{...approve(0,[source(letter,'没有落款')]),allClaimsSupported:flag}]),draft,byId([letter,other]),'有落款吗？',undefined,analysis)
  assert.deepEqual(verify(false).kept,[])
  assert.deepEqual(verify(true).kept[0].cardIds,[letter.id])
})

test('an overfull facet keeps independently verifiable beats within the limit', () => {
  const c=card(1,'松果掉下来。')
  const beats=Array.from({length:7},()=>({kind:'fact',sources:[source(c,'松果掉下来')]}))
  const plan=parseNarrativePlan({facets:[{part:'发生了什么',beats:[{kind:'invalid'},...beats]}]},[c],'发生了什么？')
  assert.ok(plan && plan.facets[0].beats.length>0 && plan.facets[0].beats.length<=4)
})

test('a proof outside the approved sentence citations cannot cover an omitted action', () => {
  const open=card(1,'小钟在开头响了两声。'), end=card(2,'结尾小钟落入水中。')
  const q='结尾有什么呼应？'
  const plan=parseNarrativePlan({facets:[{part:'结尾',beats:[{kind:'fact',sources:[source(end,'落入水中')]}]}]},[open,end],q)
  const proof=approve(0,[source(open),source(end)])
  const audit=checkNarrativeFidelity(report([proof],[{beatId:'q1:1',indexes:[0]}]),
    [segment(open,'一开始传来两声钟响。')],byId([open,end]),q,plan,analysis)
  assert.equal(audit.kept.length,1)
  assert.equal(audit.omitted.length,1)
})
