import { STORY_CITATION_LIMIT } from './story-evidence.ts'
import { finalEditorInstructions, finalSources, finalVerdict, finalVerifierInstructions, parseFinalDraft } from './story-final-review.ts'
import { sourcePassages, type Assertion, type Segment, type StoryIntent } from './story-intelligence.ts'

type StoryPhase = (stage: string, instructions: string, role: 'renderer' | 'verifier', payload: unknown) => Promise<unknown>

type WholeAnswerInput = {
  question: string
  language: string
  context: Record<string, unknown>
  cards: Assertion[]
  primaryIds: string[]
  castNames?: readonly string[]
  intent: StoryIntent
  phase: StoryPhase
}

type WholeAnswer = {answer: string; items: Segment[]; cardIds: string[]}

const composeTask = '用原问的语言说清答案。动笔前只挑出回答各小问必需的动作、原因、结果或时点，按证据核对主体与先后。通常一到两段，中文约100～220字；复杂问题可适当延长。一个段落可以合用几个出处。不要复述整集、补上题外后续或反复概括。仅在请你讲故事时把悬念收在尾句。解读或假设要在正文中说明。'
const selectInstructions = '为回答原问选择必要的完整原句。按叙述所需顺序列出最多六行，涵盖每个能回答的子问及辨明主语的相邻句。只输出 JSON {"rows":[[0,1],[2,0]]}。每行是两个整数，分别为来源 index 和该来源 passages 的零起始下标。无合适原句时用空数组。'
const words = new Intl.Segmenter(undefined,{granularity:'word'})

function selectedRows(report: unknown, cards: Assertion[], passages: string[][]): Segment[] {
  if (!report || typeof report !== 'object' || !('rows' in report) || !Array.isArray(report.rows) || report.rows.length > 6) return []
  const selected: Segment[] = []
  for (const row of report.rows) {
    if (!Array.isArray(row) || row.length !== 2 || !row.every(Number.isInteger)) return []
    const [i,j] = row
    const text = passages[i]?.[j]
    if (!text) return []
    if (!selected.some(s => s.text === text)) selected.push({type:cards[i].assertionType, text, cardIds:[cards[i].id]})
  }
  return selected
}

function recoverySeeds(question: string, cards: Assertion[], primary: Set<string>, passages: string[][]): Segment[] {
  const terms = Array.from(words.segment(question.toLowerCase()), word=>word.segment.trim())
    .filter(word=>[...word].length>1 && !/^(如何|什么|为什么|怎样|哪些|请问|这一|这个|哪种|时候|what|which|when|would|could|this|that|the)$/iu.test(word))
  const linked = new Set(cards.filter(card=>primary.has(card.id)).flatMap(card=>card.evidenceIds))
  const ranked = cards.flatMap((card,i)=>passages[i].map((text,j)=>{
    const matches = terms.filter(term=>text.toLowerCase().includes(term)).length
    const focus = primary.has(card.id) || linked.has(card.id)
    return {i,j,text,score:matches*3 + Number(focus)*2 + Number(primary.has(card.id) && card.kind==='assertion'),usable:focus || matches>0}
  })).filter(row=>row.usable).sort((a,b)=>b.score-a.score || a.i-b.i || a.j-b.j)
  const picks: typeof ranked = []
  for (const row of ranked) {
    if (picks.some(p=>p.text===row.text) || picks.filter(p=>p.i===row.i).length>=2) continue
    picks.push(row)
    if (picks.length===6) break
  }
  picks.sort((a,b)=>(cards[a.i].releaseOrder ?? 0)-(cards[b.i].releaseOrder ?? 0) ||
      (cards[a.i].position ?? 0)-(cards[b.i].position ?? 0) || a.i-b.i || a.j-b.j)
  return picks.map(({i,text})=>({type:cards[i].assertionType,text,cardIds:[cards[i].id]}))
}

function adjacentEvidence(cited: Assertion[], other: Assertion, cards: Map<string,Assertion>) {
  const position = other.position
  if (other.kind!=='evidence' || typeof position!=='number') return false
  const anchors = cited.flatMap(card=>[card,...card.evidenceIds.flatMap(id=>cards.get(id) ?? [])])
  return anchors.some(anchor=>(anchor.id===other.id || anchor.evidenceIds.includes(other.id)) ||
    anchor.kind==='evidence' && typeof anchor.position==='number' && Math.abs(anchor.position-position)<=1 &&
    anchor.id.split('/').slice(0,3).join('/')===other.id.split('/').slice(0,3).join('/'))
}

// Once an excerpt gets its own paragraph, an anaphoric opening no longer
// inherits the original narrative's subjects or the event "this" referred to.
const unanchoredExcerpt = /^(?:(?:而|随后|于是|此时|随后，|后来，)?[，, ]*(?:他|她|它|他们|她们|两人|二人|双方|这次|这场|这一幕|这时|那时|那场|这种做法|所谓)|.{1,8}(?:死在|交给|跟随|跟着|落入)[他她](?:手中|手里|身后)|(?:he|she|they|both|this (?:meeting|choice)|this time)\b)/iu

export async function wholeAnswer({question, language, context, cards, primaryIds, castNames = [], intent, phase}: WholeAnswerInput): Promise<WholeAnswer | undefined> {
  const sources = finalSources(cards)
  const primary = new Set(primaryIds)
  const primarySources = sources.filter(source => primary.has(source.id)).map(source => source.index)
  if (!primarySources.length) return
  const allowedTypes = ['fact','interpretation',...(intent.counterfactual ? ['hypothesis'] : []),...(intent.mode==='storytelling' ? ['hook'] : [])]
  const location = {workTitle:context.workTitle, edition:context.edition, chapter:context.chapter, scene:context.scene}
  const input = {question, language, context:location, intent, allowedTypes, primarySources, sources}
  const byId = new Map(cards.map(card=>[card.id,card]))
  const indices = new Map(sources.map(source => [source.id, source.index]))
  const paragraphs = (items: Segment[]) => items.map(({type, text, cardIds}, index) => ({
    index, type, text, sources: cardIds.map(id => indices.get(id)!),
  }))
  let issues: string[] = []
  async function check(stage: string, items: Segment[] | undefined): Promise<WholeAnswer | undefined> {
    if (!items?.length) {
      issues = ['请重写成 JSON segments 数组，每段含允许的 type、简短正文 text、整数下标 sources。事实段只引 fact 类来源；解读段可引事实和解读；避免原段照抄。']
      return
    }
    for (const item of items) {
      const cited = item.cardIds.map(id=>byId.get(id)!)
      const original = [...cited]
      for (const name of castNames) {
        if (!name || !item.text.includes(name) || cited.some(card=>card.text.includes(name))) continue
        const companion = cards.find(card=>card.text.includes(name) && adjacentEvidence(original,card,byId))
        if (!companion || cited.length>=6) {
          issues = [`本段出现“${name}”，但所引文字没有给出这个名字。请引用能证明该姓名与动作对应的出处，或用有据的表达重写。`]
          return
        }
        item.cardIds.push(companion.id)
        cited.push(companion)
      }
    }
    const cardIds = [...new Set(items.flatMap(item => item.cardIds))]
    if (!cardIds.some(id => primary.has(id)) || cardIds.length > STORY_CITATION_LIMIT) {
      issues = ['以核心问题的一项 primarySources 为依据，每段只引用必需的来源，整篇引用总数不超过16。']
      return
    }
    if (intent.counterfactual && !items.some(item => item.type === 'hypothesis')) {
      issues = ['先说明实际作出的选择，再另用 hypothesis 分析所问的替代选择和一个有依据的条件性后果。']
      return
    }
    const answer = items.map(item => item.text).join('\n\n')
    const verdict = finalVerdict(await phase(stage, finalVerifierInstructions, 'verifier', {
      ...input, answer, segments: paragraphs(items).map(segment=>({...segment,
        cited:segment.sources.map(index=>({index,text:sources[index].text})),
      })),
    }), items, cards)
    issues = verdict.issues
    if (verdict.accepted) return {answer, items, cardIds}
  }
  async function edit(stage: string, extra: Record<string, unknown>) {
    const submitted = await phase(stage, finalEditorInstructions, 'renderer', {...input, evidenceBrief:context.brief, task:composeTask, ...extra})
    if (submitted && typeof submitted==='object' && 'segments' in submitted && Array.isArray(submitted.segments)) {
      // Some renderers append an unrequested speculation or teaser. Submit the
      // remaining complete candidate to the whole reviewer, which checks coverage anew.
      const segments = submitted.segments.filter(row=>!(row && ['hook','hypothesis'].includes(row.type) && !allowedTypes.includes(row.type)))
      return parseFinalDraft({segments}, cards, intent)
    }
  }

  const first = await edit('compose', {})
  const approved = await check('verify', first)
  if (approved) return approved
  const revised = await edit('revise', {previous:paragraphs(first ?? []), issues})
  const repaired = await check('recheck', revised)
  if (repaired) return repaired

  const passages = cards.map(sourcePassages)
  const selection = await phase('sources', selectInstructions, 'verifier', {
    ...input, sources:sources.map(source=>({...source,passages:passages[source.index]})), issues,
  })
  let extracts = selectedRows(selection, cards, passages)
  if (!extracts.length) extracts = recoverySeeds(question,cards,primary,passages)
  if (!extracts.length) return
  const rewritten = await edit('recompose', {
    extracts:paragraphs(extracts), issues,
    task:composeTask + ' 根据这些原句重组答案；可引同章紧邻原段辨明人物与时点。与原问无关的原句不用，摘录的排序和读者应如何理解，都须回到原文。'
  })
  const recomposed = await check('recomposed-check', rewritten)
  if (recomposed) return recomposed
  if (extracts.some(item=>unanchoredExcerpt.test(item.text))) {
    const clarified = await edit('excerpt-revise', {extracts:paragraphs(extracts), issues,
      task:composeTask+' 摘录脱离前文后开头指代不清。请用出处中可以确认的具体人物或事件替换代词、删掉所指不明的细节，再直接回答原问。'})
    return check('excerpt-recheck',clarified)
  }
  const excerpt = parseFinalDraft({segments:paragraphs(extracts)}, cards, intent)
  return check('excerpt-check', excerpt)
}
