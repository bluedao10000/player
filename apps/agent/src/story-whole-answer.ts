import { STORY_CITATION_LIMIT } from './story-evidence.ts'
import { finalEditorInstructions, finalSources, finalVerdict, finalVerifierInstructions, parseFinalDraft } from './story-final-review.ts'
import { reviewedStoryFacets, sourcePassages, storySourceInstructions, type Assertion, type Segment, type StoryIntent } from './story-intelligence.ts'

type StoryPhase = (stage: string, instructions: string, role: 'renderer' | 'verifier', payload: unknown) => Promise<unknown>

type WholeAnswerInput = {
  question: string
  language: string
  context: Record<string, unknown>
  cards: Assertion[]
  primaryIds: string[]
  intent: StoryIntent
  phase: StoryPhase
}

type WholeAnswer = {answer: string; items: Segment[]; cardIds: string[]}

const composeTask = '直接回答原问各部分，先用 primarySources 里的来源回答核心问题。把解读或假设的性质写进给读者看的正文。每段只引用实际支撑该段的来源，核对行动者与相邻事件。需要写出局限时说明哪个结论缺少怎样的依据。'

export async function wholeAnswer({question, language, context, cards, primaryIds, intent, phase}: WholeAnswerInput): Promise<WholeAnswer | undefined> {
  const sources = finalSources(cards)
  const primarySources = sources.filter(source => primaryIds.includes(source.id)).map(source => source.index)
  if (!primarySources.length) return
  const input = {question, language, context, intent, primarySources, sources}
  const indices = new Map(sources.map(source => [source.id, source.index]))
  const paragraphs = (items: Segment[]) => items.map(({type, text, cardIds}, index) => ({
    index, type, text, sources: cardIds.map(id => indices.get(id)!),
  }))
  let issues: string[] = []
  async function check(stage: string, items: Segment[] | undefined): Promise<WholeAnswer | undefined> {
    if (!items?.length) {
      issues = ['稿件格式、段落模式、原样引用长度或来源编号无效。请按约定提交整篇，可改用短句和更少来源。']
      return
    }
    const cardIds = [...new Set(items.flatMap(item => item.cardIds))]
    if (!cardIds.some(id => primaryIds.includes(id)) || cardIds.length > STORY_CITATION_LIMIT) {
      issues = ['以核心问题的一项 primarySources 为依据，每段只引用必需的来源，整篇引用总数不超过16。']
      return
    }
    if (intent.counterfactual && !items.some(item => item.type === 'hypothesis')) {
      issues = ['先说明实际作出的选择，再另用 hypothesis 分析所问的替代选择和一个有依据的条件性后果。']
      return
    }
    const answer = items.map(item => item.text).join('\n\n')
    const verdict = finalVerdict(await phase(stage, finalVerifierInstructions, 'verifier', {
      ...input, answer, segments: paragraphs(items),
    }), items, cards)
    issues = verdict.issues
    if (verdict.accepted) return {answer, items, cardIds}
  }
  async function edit(stage: string, extra: Record<string, unknown>) {
    const submitted = await phase(stage, finalEditorInstructions, 'renderer', {...input, task:composeTask, ...extra})
    return parseFinalDraft(submitted, cards, intent)
  }

  const first = await edit('compose', {})
  const approved = await check('verify', first)
  if (approved) return approved
  const revised = await edit('revise', {previous:paragraphs(first ?? []), issues})
  const repaired = await check('recheck', revised)
  if (repaired) return repaired

  // Recover original evidence from the same scoped receipts. Original sentences
  // can lose their antecedents or sequence as soon as they are concatenated.
  const byId = new Map(cards.map(card => [card.id, card]))
  const passages = new Map(cards.map(card => [card.id, sourcePassages(card)]))
  const selection = await phase('sources', storySourceInstructions, 'verifier', {
    ...input, sources:sources.map(source => ({...source, passages:passages.get(source.id)})), issues,
  })
  const selected = reviewedStoryFacets(selection, byId, passages, question)
  if (!selected.kept.length) return
  const extracts = paragraphs(selected.kept)
  const rewritten = await edit('recompose', {
    extracts, missing:selected.missing, issues,
    task:composeTask + ' 根据所选原句重新组织完整答案。可查阅同章相邻来源辨明省略的主语与时序。摘录的排列与 missing 都是候选；回到证据核实，不能直接附在答案后。'
  })
  const recomposed = await check('recomposed-check', rewritten)
  if (recomposed) return recomposed
  // The selected source text is itself another candidate, subject to exactly
  // the same copy, mode, primary-source and whole-passage checks as a rewrite.
  const excerpt = parseFinalDraft({segments:extracts}, cards, intent)
  return check('excerpt-check', excerpt)
}
