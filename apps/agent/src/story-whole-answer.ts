import { checkCausality } from './story-causality.ts'
import { makeStoryContinuityPlan, checkStoryContinuity } from './story-continuity.ts'
import { compositionDraftPlan, sceneEntry, planStoryComposition, reviewStoryComposition, storyComposerInstructions, storyCompositionStyleEvidence, storyCompositionFeedback, type StoryCompositionIssue } from './story-composition.ts'
import { checkClaimStrength } from './story-claim-strength.ts'
import { reusedNarrationAt } from './story-retelling.ts'
import { jointOperationIssue } from './story-joint-operation.ts'
import { checkAlternative } from './story-alternative.ts'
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
  compositionEnabled?: boolean
  disableNarrativeComposition?: boolean
  castNames?: readonly string[]
  intent: StoryIntent
  phase: StoryPhase
  reviewFinal?: (stage: string, items: Segment[]) => Promise<ReturnType<typeof finalVerdict>>
}

type WholeAnswer = {answer: string; items: Segment[]; cardIds: string[]}

const composeTask = '用原问的语言自然回答，像刚一起看完这部作品的朋友聊天。动笔前挑出回答各小问必需的动作、原因、结果或时点，按证据核对主体与先后。通常一到三段，中文约120～300字；复杂问题可自然展开。一个段落可以合用几个出处。不要写“这份资料/现有材料/片段没有交代”等审稿套话，也不要复述整集、补上题外后续或反复概括。仅在请你讲故事时把悬念收在尾句。解读或假设要在正文中自然说明。'
const selectInstructions = '为回答原问选择必要的完整原句。按叙述所需顺序列出最多六行，涵盖每个能回答的子问及辨明主语的相邻句。只输出 JSON {"rows":[[0,1],[2,0]]}。每行是两个整数，分别为来源 index 和该来源 passages 的零起始下标。无合适原句时用空数组。'
const words = new Intl.Segmenter(undefined,{granularity:'word'})

const presentationOrder = /按(?:照)?叙事顺序|按(?:照)?(?:原文|呈现|出场)顺序|in (?:narrative|presentation) order/iu
const chronologicalOrder = /按(?:照)?(?:故事|时间|发生)?(?:先后|顺序)|按时间线|先后顺序|chronological(?:ly| order)|in (?:story|time) order/iu
const closingQuote = /[”’」』"]$/u
const attribution = /^(?:[^。！？“”「」]{0,30}(?:说道?|问道?|答道?|喊道?|念道?|补充道?|解释道?|嘀咕道?)[。！？]|(?:[\p{L}’'-]+\s+){0,6}(?:said|asked|replied|shouted|whispered)(?:\s+[\p{L}’'-]+){0,5}[.!?])$/iu

function unfinishedQuote(text: string) {
  return [['“','”'],['「','」'],['『','』'],['‘','’']].some(([open,close])=>text.lastIndexOf(open)>text.lastIndexOf(close)) ||
    (text.match(/"/gu)?.length ?? 0)%2===1
}

function wholeSourcePassages(card: Assertion) {
  // Keep the legacy sentence indexes in sourcePassages untouched. Here each
  // selectable quote stays a contiguous slice, including the speaker's words.
  const parts: {start:number; end:number; text:string}[] = []
  let offset = 0
  for (const text of sourcePassages(card)) {
    const start = card.text.indexOf(text,offset)
    offset = start+text.length
    const previous = parts.at(-1)
    if (previous && !card.text.slice(previous.end,start).trim() &&
      (unfinishedQuote(previous.text) || closingQuote.test(previous.text) && attribution.test(text))) {
      const complete = card.text.slice(previous.start,offset)
      if ([...complete].length<=200) {
        previous.text = complete
        previous.end = offset
        continue
      }
      if (closingQuote.test(previous.text) && attribution.test(text)) continue
    }
    parts.push({start,end:offset,text})
  }
  return parts.map(part=>part.text)
}

function orderGuide(question: string, cards: Assertion[], chapter: unknown) {
  const presentation = presentationOrder.test(question)
  if (!presentation && !chronologicalOrder.test(question)) return
  const chapters = new Map<string, {source:number; position:number; text:string}[]>()
  cards.forEach((card,source)=>{
    const slug = card.id.split('/')[2]
    if (card.kind!=='evidence' || !slug || typeof card.position!=='number' || chapter && slug!==chapter) return
    const pages = chapters.get(slug) ?? []
    pages.push({source,position:card.position,text:card.text})
    chapters.set(slug,pages)
  })
  if (!chapters.size) return
  return {
    format:'把所问不同人物或物件的变化穿插成一条完整的事件顺序。每一步只讲该时刻发生的变化；不要按物件分组重启时间。',
    order:presentation ? '按本章原文呈现时的位置逐步讲述。' : '按故事实际发生的次序讲述。位置只指出处；回忆或补叙需要按有据的事件时间复原。',
    chapters:[...chapters].map(([chapter,passages])=>({chapter,passages:passages.sort((a,b)=>a.position-b.position || a.source-b.source)})),
  }
}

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
const unanchoredExcerpt = /^(?:[^，,。！？；]{1,12}(?:时|后|前|之际|期间)[，,]\s*)?(?:(?:而|随后|于是|此时|随后，|后来，)?[，, ]*(?:他|她|它|他们|她们|两人|二人|双方|这次|这场|这一幕|这时|那时|那场|这种做法|所谓)|.{1,8}(?:死在|交给|跟随|跟着|落入)[他她](?:手中|手里|身后)|(?:he|she|they|both|this (?:meeting|choice)|this time)\b)/iu

// Keep the source's upper time bound distinct from an exact event time. Only
// flag a matching checkpoint and action; a separate cited eyewitness can
// establish the exact event if it explicitly places that action there.
type TimeBound = {index:number; text:string; checkpoint:string; action:string}

function timeBounds(sources: ReturnType<typeof finalSources>): TimeBound[] {
  const bounds: TimeBound[] = []
  for (const {index,text} of sources) {
    for (const clause of text.split(/[。！？；.!?;]/u)) {
      const match = clause.match(/([\p{Script=Han}]{2,25}?)(?:的时候|之际|时)(?!间|刻|代|候)[，,]?[^。！？；]{0,32}?(?:已经|早已|已然|早就|已)([\p{Script=Han}]{2,35})/u)
      if (match) bounds.push({index,text:clause.trim(),checkpoint:match[1].slice(-2),action:match[2].slice(0,2)})
    }
  }
  return bounds
}

function claimsExactTime(text: string, bound: TimeBound) {
  const anchor = new RegExp(bound.checkpoint+'(?:的时候|之际|时)(?!间|刻|代|候)[，,]?([^，,。！？；:：]{1,40})','gu')
  for (const match of text.matchAll(anchor)) {
    const at = match[1].indexOf(bound.action)
    if (at<0) continue
    const before = match[1].slice(0,at)
    if (!/(?:已经|先前|此前|之前|早就|早已|已|最迟|至少|当时已|没能|未能|不能|无法|是否|有无|并非|不是|何时)/u.test(before) &&
      !/(?:无法|不能|不知|并非|不是|不确定|不能断定|不能说明|不代表)[^，。；：]{0,15}$/u.test(text.slice(0,match.index))) return true
  }
  return false
}

function installmentKeys(text: string) {
  const keys = new Set<string>()
  const digits = '零一二三四五六七八九'
  const units: Record<string,number> = {十:10,百:100,千:1000}
  for (const match of text.matchAll(/第\s*([0-9零〇一二两三四五六七八九十百千]+)\s*([集話话章回])|\b(episode|chapter)\s+#?([0-9]+)\b/giu)) {
    const raw = match[1] ?? match[4]
    let number = Number(raw)
    if (!Number.isInteger(number)) {
      let part = 0
      number = 0
      for (const char of raw.replaceAll('〇','零').replaceAll('两','二')) {
        const digit = digits.indexOf(char)
        if (digit>=0) part = part*10+digit
        else {
          number += (part || 1) * (units[char] ?? 0)
          part = 0
        }
      }
      number += part
    }
    const kind = match[2] ? '章回'.includes(match[2]) ? 'chapter':'episode' : match[3].toLowerCase()
    keys.add(kind+' '+number)
  }
  return keys
}

// For a request explicitly about presentation order, long distinctive verbatim
// spans anchor actions to their published paragraphs. Flashbacks, comparisons
// and earlier events marked as recollections need the semantic verifier.
function presentationOrderIssue(answer: string, cards: Assertion[]) {
  const locations = new Map<string, {chapter:string; position:number} | null>()
  for (const card of cards) {
    if (card.kind!=='evidence' || typeof card.position!=='number') continue
    const chapter = card.id.split('/').slice(0,3).join('/')
    for (const phrase of card.text.match(/[\p{Script=Han}]{6,}/gu) ?? []) {
      for (let i=0;i<=phrase.length-6;i++) {
        const part=phrase.slice(i,i+6), known=locations.get(part)
        if (known===undefined) locations.set(part,{chapter,position:card.position})
        else if (known && (chapter!==known.chapter || known.position!==card.position)) locations.set(part,null)
      }
    }
  }
  let prior: {chapter:string; position:number; part:string} | undefined
  for (const clause of answer.split(/[。！？；，,:：\n]+/u)) {
    if (/回顾|回忆|闪回|此前|先前|早先|曾经|原先|起初的|回想|对比|呼应|早已/u.test(clause)) continue
    for (let i=0;i<=clause.length-6;i++) {
      const part=clause.slice(i,i+6), anchor=locations.get(part)
      if (!anchor) continue
      if (prior && prior.chapter===anchor.chapter && prior.position>anchor.position) {
        return `读者问的是原文的叙事顺序。“${part}”在第 ${anchor.position} 个来源段，“${prior.part}”在第 ${prior.position} 个来源段。请核对相关动作，把它们放回各自实际出现的位置。`
      }
      prior = {...anchor,part}
    }
  }
}

function withoutCitationMarkers(text: unknown) {
  if (typeof text!=='string') return text
  // The UI attaches turn-bound sources separately. Only remove numeric
  // reference markers at sentence boundaries; keep bracketed work titles.
  return text.replace(/([。！？；.!?;])\s*(?:\[\s*\d+(?:\s*[,，]\s*\d+)*\s*\]\s*)+/gu,'$1').trim()
}

// The brief or selected originals must supply exact evidence for a focused
// final rewrite. Preserve original indexes for the independent full audit.
function directSources(brief: unknown, selected: Segment[], prior: Segment[], primarySources: number[], cards: Assertion[], planned: number[] = []): number[] {
  if (!brief || typeof brief!=='object' || !('facets' in brief) || !Array.isArray(brief.facets)) return []
  const groups: number[][] = []
  for (const facet of brief.facets) {
    if (!facet || !Array.isArray(facet.beats)) continue
    const refs: number[] = []
    for (const beat of facet.beats) {
      if (Number.isInteger(beat?.source) && typeof beat.quote==='string' && beat.quote.trim() &&
        cards[beat.source]?.text.includes(beat.quote)) refs.push(beat.source)
    }
    if (refs.length) groups.push(refs)
  }
  const indexes = new Map(cards.map((card,i)=>[card.id,i]))
  // The brief can describe only the unresolved portion of a compound query.
  // Independently selected exact passages can still establish its positive part.
  for (const item of selected) groups.push(item.cardIds.map(id=>indexes.get(id)!))
  if (!groups.length && !planned.length) return []
  const ordered = groups.flat()
  const anchor = ordered.find(index=>primarySources.includes(index)) ?? primarySources[0]
  const byId = new Map(cards.map(card=>[card.id,card]))
  const nearby = cards.flatMap((card,index)=>adjacentEvidence([cards[anchor]],card,byId) ? [index] : [])
  const chapters = new Set(cards[anchor].evidenceIds.map(id=>id.split('/').slice(0,3).join('/')))
  const previouslyCited = prior.flatMap(item=>item.cardIds.map(id=>indexes.get(id)!)).filter(index=>
    cards[index].evidenceIds.some(id=>chapters.has(id.split('/').slice(0,3).join('/'))))
  const relevant = new Set([...primarySources,...nearby,...previouslyCited,...planned])
  const chosen = new Set([anchor])
  for (const index of [...planned, ...groups.map(refs=>refs[0]), ...ordered, ...previouslyCited, ...nearby]) {
    if (!relevant.has(index)) continue
    chosen.add(index)
    if (chosen.size === (planned.length ? 8 : 5)) break
  }
  return [...chosen]
}

export async function wholeAnswer({question, language, context, cards, primaryIds, castNames = [], intent, phase, compositionEnabled, disableNarrativeComposition, reviewFinal}: WholeAnswerInput): Promise<WholeAnswer | undefined> {
  const sources = finalSources(cards).map((source,i)=>({...source,
    sourceLabel:cards[i].source?.replace(/https?:\/\/\S+/giu,'').slice(0,300),
  }))
  const primary = new Set(primaryIds)
  const primarySources = sources.filter(source => primary.has(source.id)).map(source => source.index)
  if (!primarySources.length) return
  const allowedTypes = ['fact','interpretation',...(intent.counterfactual ? ['hypothesis'] : []),...(intent.mode==='storytelling' ? ['hook'] : [])]
  const location = {workTitle:context.workTitle, edition:context.edition, chapter:context.chapter, scene:context.scene}
  const tellsStory = compositionEnabled && !disableNarrativeComposition && intent.mode === 'storytelling'
  const storyPlan = tellsStory ? await planStoryComposition({question,language,context:location,cards,primaryIds,phase}) : undefined
  // A question about a style or personality allows a choice of examples. A
  // chronological or explicitly enumerated question still needs its event chain.
  const readingWords = /性格|价值观|怎样的人|什么样的人|气质|风格|叙事方式|叙事手法|这种感觉|表现手法|\b(?:personality|traits|values|style|mood|atmosphere)\b/iu
  const concreteFacet = question.split(/[？?。；;，,]|以及|\band (?=(?:how|why|when|what)\b)/iu).some(part=>
    /如何|怎样|怎么|为什么|何时|谁|哪些|哪件|什么|经过|先后|是否|能否|\b(?:how|what|why|when|who|whether)\b/iu.test(part) &&
    !readingWords.test(part) && !/证据|例子|举例|依据|支持这|如何表达|\b(?:examples?|evidence)\b/iu.test(part))
  const openReading = compositionEnabled && !concreteFacet &&
    !/(?:按.{0,5}顺序|逐一|逐个|分别.{0,14}(?:列出|说明)|chronological|one by one)/iu.test(question) &&
    (intent.primary === 'get_style_profile' || readingWords.test(question))
  const continuity = !compositionEnabled ? undefined : openReading ? {events:[],limits:[]} :
    await makeStoryContinuityPlan({question,cards,primaryIds,castNames,phase})
  const sequence = orderGuide(question,cards,context.chapter)
  const bounds = timeBounds(sources)
  const installments = cards.map((card,i)=>installmentKeys([card.title,card.text,sources[i].sourceLabel].join(' ')))
  const recentConversation = Array.isArray(context.history)
    ? context.history
      .filter((item): item is {question: string; answer: string} => !!item && typeof item === 'object' &&
        typeof (item as {question?: unknown}).question === 'string' && typeof (item as {answer?: unknown}).answer === 'string')
      .slice(-2)
      .map(item => ({question: item.question.slice(0, 200), answer: item.answer.slice(0, 300)}))
    : []
  const input = {question, language, context:location, intent, allowedTypes, primarySources, sources,
    ...(recentConversation.length && {recentConversation}),
    ...(openReading && {reading:'按问题每个方面选最能支持读法的一两处观察，自然说出为什么会给人这种印象或感觉。把一个章节的读法限定在这个章节。只要能解释所问方面，无须逐个叙述其他可举的事件。题目给出的形容若无依据，仅界定那个形容词。剧情事实原句、读者解读及人物自述须分清。'}),
    ...(intent.mode === 'storytelling' && {storytelling:
      '选一个已有的矛盾或独特物件切入，把相冲突的行动或目标连起来，让读者顺着画面读下去。勿顺着来源每句只换几个词，或在讲完行动后再介绍资料。悬念应由具体细节引出，留下尚未揭晓的事，不要重复已知结局或把同行者写成共同实施某项动作。'}),
    ...(bounds.length && {completionBy:bounds.map(({index,text})=>({index,text})),
      timeInstruction:'completionBy 的文字只记录到该观察点时已经发生的事。区分已证实的动作和不详的确切时刻、方式。'})}
  const byId = new Map(cards.map(card=>[card.id,card]))
  const indices = new Map(sources.map(source => [source.id, source.index]))
  const paragraphs = (items: Segment[]) => items.map(({type, text, cardIds}, index) => ({
    index, type, text, sources: cardIds.map(id => indices.get(id)!),
  }))
  let issues: string[] = []
  let storyCritique: StoryCompositionIssue[] = []
  let reusedIndex: number | undefined
  let invalidParagraph: Segment | undefined
  let reviewedNarration: WholeAnswer | undefined
  let optionalParagraph: Segment | undefined
  let rejectedAnswer: {issues:string[]; items:Segment[]} | undefined
  async function check(stage: string, items: Segment[] | undefined, offered?: Set<string>): Promise<WholeAnswer | undefined> {
    let editorialNotes: string[] = []
    invalidParagraph = undefined
    reusedIndex = undefined
    storyCritique = []
    if (!items?.length) {
      issues = ['请重写成 JSON segments 数组，每段含允许的 type、简短正文 text、整数下标 sources。事实段只引 fact 类来源；解读段可引事实和解读；避免原段照抄。']
      return
    }
    if (intent.mode === 'storytelling') reusedIndex = reusedNarrationAt(items,cards,castNames)
    if (reusedIndex !== undefined) {
      issues = [(compositionEnabled ? '需要重组的是 index '+reusedIndex+' 的这段：“'+items[reusedIndex].text+'”。' : '') + '多句正文沿用了来源的长词组；更换虚词或标点、另加一个疑问并没有重新讲述。请重新组织主语和句子，从所问的行动与冲突切入，只保留必要的姓名、原话和被引用的事实。']
      return
    }
    for (const item of items) {
      const cited = item.cardIds.map(id=>byId.get(id)!)
      for (const bound of bounds) {
        if (!cited.some(card=>card.id===cards[bound.index].id) || !claimsExactTime(item.text,bound)) continue
        if (cited.some(card=>claimsExactTime(card.text,bound))) continue
        invalidParagraph = item
        issues = [`“${bound.text}”限定了已完成的最迟时点。不能将动作固定在观察点，或补写具体手法；请只说明当时已完成的事实和真正有证据的后续。`]
        return
      }
      for (const key of installmentKeys(item.text)) {
        if (item.cardIds.some(id=>installments[indices.get(id)!].has(key))) continue
        invalidParagraph = item
        issues = ['正文提到了来源标题、出处说明和正文都没有给出的集号或章号。去掉该编号，或引用明示编号的来源；不能把内部 ID 或 position 当集号。']
        return
      }
      const original = [...cited]
      for (const name of castNames) {
        if (!name || !item.text.includes(name) || cited.some(card=>card.text.includes(name))) continue
        const companion = cards.find(card=>(!offered || offered.has(card.id)) && card.text.includes(name) && adjacentEvidence(original,card,byId))
        if (!companion || cited.length>=6) {
          invalidParagraph = item
          issues = [`本段出现“${name}”，但所引文字没有给出这个名字。请引用能证明该姓名与动作对应的出处，或用有据的表达重写。`]
          return
        }
        item.cardIds.push(companion.id)
        cited.push(companion)
      }
      const assignment = jointOperationIssue(item.text,cited.map(card=>card.text),castNames)
      if (assignment) {
        invalidParagraph = item
        issues = [assignment]
        return
      }
    }
    const cardIds = [...new Set(items.flatMap(item => item.cardIds))]
    if (!cardIds.some(id => primary.has(id)) || cardIds.length > STORY_CITATION_LIMIT) {
      issues = ['以核心问题的一项 primarySources 为依据，每段只引用必需的来源，整篇引用总数不超过16。']
      return
    }
    issues = await checkClaimStrength(stage,question,items,byId,phase)
    if (issues.length) return
    if (intent.counterfactual) {
      issues = await checkAlternative(stage,question,items,phase)
      if (issues.length) return
    }
    const answer = items.map(item => item.text).join('\n\n')
    if (presentationOrder.test(question)) {
      const reversed = presentationOrderIssue(answer,cards)
      if (reversed) { issues=[reversed]; return }
    }
    if (compositionEnabled) {
      issues = await checkCausality(stage,question,items,byId,phase)
      if (!issues.length && continuity) {
        const review = await checkStoryContinuity({question,cards,items,castNames,plan:continuity,stage,phase,examplesOptional:openReading})
        issues = review.issues
        if (review.invalidSegment !== undefined) invalidParagraph = items[review.invalidSegment]
      }
      if (!issues.length && tellsStory) {
        const args = {stage, question, language, plan:storyPlan, items, cards, phase}
        let critique = await reviewStoryComposition(args)
        if (critique.status === 'unavailable') critique = await reviewStoryComposition({...args,stage:stage+'-retry'})
        if (critique.status === 'revise') {
          storyCritique = critique.issues
          const feedback = storyCompositionFeedback(storyCritique,language)
          if (storyCritique.every(note=>['opening','ending','originality'].includes(note.dimension))) editorialNotes = feedback
          else issues = feedback
        }
        if (critique.status === 'unavailable') issues = ['未能核实叙述结构。请紧扣最有依据的冲突，重写为能独立读懂的一段。']
      }
      if (issues.length) {
        rejectedAnswer = {issues,items}
        return
      }
    }
    const mayShorten = stage === 'direct-check' && items.length > 1
    const review = reviewFinal ? undefined : await phase(stage, finalVerifierInstructions, 'verifier', {
      ...(mayShorten && {optionalDetail:'仅在问题集中于一个可删的附加段落时，随否决意见返回 omitSegment，即该段从零开始的 index。删去它应仍能回答全部原问；若需要补写内容，省略此字段。'}),
      ...input, answer, ...(editorialNotes.length && {editorialNotes,
        editorialCheck:'独立核对这些编辑意见是否还涉及资料错误、人物归属、漏答或误导，若有则按事实与覆盖标准拒绝。'}), segments: paragraphs(items).map(segment=>({...segment,
        cited:segment.sources.map(index=>({index,text:sources[index].text})),
      })),
    })
    const verdict = reviewFinal ? await reviewFinal(stage, items) : finalVerdict(review, items, cards)
    if (mayShorten && !verdict.accepted && review && typeof review === 'object' && 'omitSegment' in review &&
        typeof review.omitSegment === 'number' && Number.isInteger(review.omitSegment)) {
      optionalParagraph = items[review.omitSegment]
    }
    issues = verdict.issues
    if (verdict.accepted) {
      const result = {answer, items, cardIds}
      if (!editorialNotes.length) return result
      reviewedNarration ??= result
      issues = editorialNotes
    }
    rejectedAnswer = {issues,items}
  }
  function cleanSegment(row: unknown) {
    if (!row || typeof row !== 'object' || !('text' in row) || !('sources' in row) || !('type' in row)) return row
    const text = withoutCitationMarkers(row.text)
    const refs = row.sources
    if (row.type !== 'fact' || !Array.isArray(refs) || !refs.every(i=>Number.isInteger(i) && cards[i])) return {...row,text}
    // An editorial interpretation cannot substantiate a fact. The verifier must
    // reassess every claim in this paragraph using only the surviving factual sources.
    const facts = refs.filter(i=>cards[i].assertionType === 'fact')
    return {...row,text,sources:facts}
  }

  async function edit(stage: string, extra: Record<string, unknown>) {
    const focused = stage === 'direct-revise'
    const instructions = tellsStory ? finalEditorInstructions + '\n' + storyComposerInstructions : finalEditorInstructions
    // Keep the original prose in the planner and verifier. For a new story
    // draft the composer sees the facts in its outline and stable citation IDs.
    const writeFromPlan = tellsStory && storyPlan && (stage === 'compose' || stage === 'revise')
    const payload = writeFromPlan ? {
      question, language, context:location, allowedTypes, primarySources,
      storyPlan:compositionDraftPlan(storyPlan), sceneEntry:sceneEntry(storyPlan,cards), storyStyleEvidence:storyCompositionStyleEvidence(cards),
      sources:sources.map(({index,kind,assertionType,title})=>({index,kind,assertionType,title})),
      storyCritique, task:'如果有 sceneEntry，用它在人物的打算受阻时开场，随后再交代行动者、物件及为何有这场追逐。它来自本回合的同一原段；用自己的话组织，不把两路人并成一方。把该段已发生的结果写清。没有 sceneEntry 时，从对立行动或人物手里的关键物件入手，再补必要背景。按人物处境与动作另起自己的句子。只使用提纲有出处的事实，sources 绑定该动作的原索引。', ...extra,
    } : {
      ...input, evidenceBrief:context.brief, ...(sequence && {orderGuide:sequence}),
      ...(compositionEnabled && !focused && {storyPlan,continuity,storyCritique}), task:composeTask, ...extra,
    }
    const submitted = await phase(stage, instructions, 'renderer', payload)
    if (submitted && typeof submitted==='object' && 'segments' in submitted && Array.isArray(submitted.segments)) {
      // Some renderers append an unrequested speculation or teaser. Submit the
      // remaining complete candidate to the whole reviewer, which checks coverage anew.
      const segments = submitted.segments.filter(row=>!(row && ['hook','hypothesis'].includes(row.type) && !allowedTypes.includes(row.type)))
      const candidate = segments.map(cleanSegment)
      return parseFinalDraft({segments:candidate}, cards, intent)
    }
  }

  const first = await edit('compose', {})
  const approved = await check('verify', first)
  if (approved) return approved
  const revised = await edit('revise', {previous:paragraphs(first ?? []), issues})
  const repaired = await check('recheck', revised)
  if (repaired) return repaired

  const passages = cards.map(wholeSourcePassages)
  const selection = await phase('sources', selectInstructions, 'verifier', {
    ...input, sources:sources.map(source=>({...source,passages:passages[source.index]})), issues,
  })
  const selected = selectedRows(selection, cards, passages)
  const extracts = selected.length ? selected : recoverySeeds(question,cards,primary,passages)
  if (!extracts.length) return reviewedNarration
  const rewritten = await edit('recompose', {
    extracts:paragraphs(extracts), issues,
    task:composeTask + ' 根据这些原句重组答案；可引同章紧邻原段辨明人物与时点。与原问无关的原句不用，摘录的排序和读者应如何理解，都须回到原文。'
  })
  const recomposed = await check('recomposed-check', rewritten)
  if (recomposed) return recomposed
  // An incidental paragraph may introduce an unsupported name, date or time.
  // The remaining draft is a new answer, including for coverage and antecedents.
  if (invalidParagraph && rewritten && rewritten.length > 1) {
    const shorter = rewritten.filter(item=>item!==invalidParagraph)
    const reviewed = await check('shorter-check', shorter)
    if (reviewed) return reviewed
  }
  let fromExcerpt: WholeAnswer | undefined
  if (extracts.some(item=>unanchoredExcerpt.test(item.text))) {
    const clarified = await edit('excerpt-revise', {extracts:paragraphs(extracts), issues,
      task:composeTask+' 摘录脱离前文后开头指代不清。请用出处中可以确认的具体人物或事件替换代词、删掉所指不明的细节，再直接回答原问。'})
    fromExcerpt = await check('excerpt-recheck',clarified)
  } else {
    const excerpt = parseFinalDraft({segments:paragraphs(extracts)}, cards, intent)
    fromExcerpt = await check('excerpt-check',excerpt)
  }
  if (fromExcerpt || !rejectedAnswer) return fromExcerpt ?? reviewedNarration
  const planned = [
    ...(continuity?.events.flatMap(event=>[event.source,...(event.actorSource === undefined ? [] : [event.actorSource])]) ?? []),
    ...(continuity?.limits.map(limit=>limit.source) ?? []),
    ...(storyPlan?.beats.flatMap(beat=>[beat.source,...(beat.identity ? [beat.identity.source] : [])]) ?? []),
  ]
  const focus = directSources(context.brief,selected,rejectedAnswer.items,primarySources,cards,planned)
  if (!focus.length) return reviewedNarration
  const offered = new Set(focus.map(index=>cards[index].id))
  const direct = await edit('direct-revise', {
    sources:focus.map(index=>sources[index]), primarySources:primarySources.filter(index=>focus.includes(index)),
    ...(compositionEnabled && {
      previous:paragraphs(rejectedAnswer.items.filter(item=>item.cardIds.every(id=>offered.has(id)))),
      editing:'这是定点修订。previous 是未通过的正文。保留已有依据、已答到原问的完整分句，按 issues 只修相关部分并重新核对相邻分句。出处中叙述者交代的理由不能改写为当事人解释过的理由。不把时间相邻或同处一地写成动机、目击或碰面。各段可重选 sources。不把任何编辑指令写给读者。',
    }),
    ...(continuity && {continuity:{
      events:continuity.events.filter(event=>focus.includes(event.source) && (event.actorSource === undefined || focus.includes(event.actorSource))),
      limits:continuity.limits.filter(limit=>focus.includes(limit.source)),
    }}),
    evidenceBrief:undefined, orderGuide:undefined, completionBy:input.completionBy?.filter(bound=>focus.includes(bound.index)),
    issues:[...new Set([...issues,...rejectedAnswer.issues])].slice(0,4),
    task:compositionEnabled && intent.counterfactual ? composeTask+' 先用 fact 写出原有打算和后来所知，再用单独的 hypothesis 段写不同选择与最近的条件性后果。每段附实际支持它的来源。' :
      tellsStory ? '只用所给事实，按上一条具体编辑意见从不同的一方或一个受阻动作开场。用自己的句子呈现冲突，不加入介绍材料或解释怎么写的段落。' :
      compositionEnabled ? '按原问的几个部分分别作答。每段先找有依据的回答，再点出原问确实需要的具体边界。将动机、人物知道的消息、相继发生的行动和假设分别写清。若有一部分答不了，保留其他已证部分。逐段引用对应 index。' :
      '只根据眼前几条来源，用一至两段直接回答原问。先写清每项能证实的动作及其主语，用一句话界定超出材料的部分。只有一人说了某话或做了选择时就写那一人。删去不影响作答的枝节。只可引用这些来源原有的 index。',
  })
  if (!direct?.every(item=>item.cardIds.every(id=>offered.has(id)))) return reviewedNarration
  const reviewed = await check('direct-check',direct,offered)
  if (reviewed) return reviewed
  if (!optionalParagraph) {
    if (!compositionEnabled || !issues.length || issues.length > 4) return reviewedNarration
    // Keep the other paragraphs and their sources immutable for a local fix.
    // The changed paragraph must still pass the independent whole-answer gates.
    const correction = await phase('correct-paragraph',finalEditorInstructions,'renderer',{
      question,language,segments:paragraphs(direct),issues,sources:focus.map(index=>sources[index]),
      ...(reusedIndex !== undefined && {targetIndex:reusedIndex}),
      task:'如果以上问题可以在单独一段内修好，返回 {"index":该段零起始下标,"segment":{"type":"该段原类型","text":"修正后的完整段落","sources":[实际来源下标]}}。保留其他段、已证的关键环节和具体范围。若提供 targetIndex，修订必须位于这一段。若只改一段仍答不了则返回 {}。不要在读者文字里提审稿。',
    })
    if (correction && typeof correction === 'object' && 'index' in correction && typeof correction.index === 'number' &&
        Number.isInteger(correction.index) && (reusedIndex === undefined || correction.index === reusedIndex) && direct[correction.index] && 'segment' in correction) {
      const patched = paragraphs(direct)
      const index = correction.index
      const segment = correction.segment
      if (segment && typeof segment === 'object' && 'type' in segment && segment.type === patched[index].type) {
        const candidate = parseFinalDraft({segments:patched.map((original,i)=>i===index ? cleanSegment(segment) : original)},cards,intent)
        if (candidate?.every(item=>item.cardIds.every(id=>offered.has(id)))) {
          return await check('corrected-paragraph-check',candidate,offered) ?? reviewedNarration
        }
      }
    }
    return reviewedNarration
  }
  // A reviewer can flag an incidental paragraph. Its removal creates a new
  // answer and can uncover a missing subquestion or an unresolved pronoun.
  return await check('direct-shorter-check',direct.filter(item=>item!==optionalParagraph),offered) ?? reviewedNarration
}
