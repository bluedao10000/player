import type { ExplorationCard } from '@anime/shared/exploration'
import { storyIntent, type Assertion, type DomainTool, type StoryIntent } from './story-intelligence.ts'

const boundary = /[。？！?!；;\n]+|[、，,](?=(?:随后|后来|然后|又是|如何|为什么|为何|哪些|有哪些|最后|how |why |what ))/iu
const reasoning = {
  get_character_decision: '分别核对处境、所知、目标、约束、可选行动、实际行动与后果。标明可证的选择与未发生的替代方案。',
  get_character_state: '按人物和知情时点分开证据。区分读者的第三人称判断和角色亲历。',
  get_relationship: '用起初的行动、触发变化的事件和后来的行动解释关系。共同出现不能证明亲缘、信任、动机。',
  get_event_causes: '分别确认取得或发生、经过和结果。因果必须有直接出处，仅有先后的部分按先后表达。',
  get_narrative_links: '分别说明先前线索、后来的揭晓与二者的关联，区分早期伏笔、直接铺垫和局部呼应。',
  get_world_knowledge: '区分可观察的一次做法和有明确条件的规则，分别说明有依据的适用范围、限制和例外。',
  get_style_profile: '分别核对提到的风格特征、表达手段和适用范围。具体动作或剪接怎样产生读者感受属于解读。',
  get_character_profile: '从题目限定的行为说明有什么依据可以怎样理解人物，长期信念和心理需要额外证据。',
  get_story_timeline: '区分故事发生顺序和读者看到的顺序，讲出每个所问物件或事件的具体变化。',
  get_story_events: '按读者限定的片段选择行动、冲突和结果。给新读者讲述时让双方的行动产生悬念。',
  get_work_profile: '核对当前发行版，明确区分在本版能确认的事实与来自另一版本的前提。',
} satisfies Record<DomainTool, string>

export function storyQuestions(question: string, intent: StoryIntent, suggested: unknown[] = []) {
  const clauses = question.split(boundary).map(part => part.trim()).filter(Boolean)
  const children = [...new Set(suggested.filter((part): part is string =>
    typeof part === 'string' && part.trim() === part && part.length >= 2 && part.length <= 160 && question.includes(part)))]
  const parts = clauses.flatMap(clause => {
    const nested = children.filter(part => clause.includes(part) && part !== clause)
    const distinct = nested.filter(part => !nested.some(other => other !== part && other.includes(part)))
    return distinct.length >= 2 ? [clause, ...distinct] : [clause]
  }).slice(0,8)
  return parts.map(part => {
    const local = storyIntent(part)
    const tool = intent.primary === 'get_character_state' ? intent.primary : local?.primary ?? intent.primary
    return {part, tool, reasoning: reasoning[tool], counterfactual: Boolean(local?.counterfactual)}
  })
}

export function collectionTools(question: string, intent: StoryIntent) {
  if (intent.primary === 'get_character_state' || intent.readerTheory) return [intent.primary]
  return [...new Set([intent.primary, ...intent.supporting, ...storyQuestions(question, intent).map(facet => facet.tool)])]
}

export function publishedPassage(card: ExplorationCard, work: string, chapter: string): Assertion | undefined {
  // The original ID travels unchanged through the audit and the Gin citation check.
  const [w, version, ch, group] = card.id.split('/')
  if (card.kind !== 'evidence' || w !== work || !/^\d+$/.test(version) || ch !== chapter ||
    group !== 'evidence' || !card.source || !card.href || !card.text.trim()) return
  return {...card, domain: 'passage', predicate: 'observation', assertionType: 'fact', evidenceIds: [card.id]}
}

// A point-in-time assertion about what a character has not yet learned is
// available as history, but cannot describe the current decision by default.
export function appliesToDecision(card: Assertion, chapter: string, question: string) {
  if (!chapter || !/^(knowledge|state|knows)(?:[._]|$)/iu.test(card.predicate) ||
    card.evidenceIds.some(id=>id.split('/')[2] === chapter)) return true
  return /回顾|此前.{0,10}(知道|状态)|当初.{0,10}知道|从.{1,24}到.{1,24}(变化|改变)|previously knew|earlier knowledge/iu.test(question)
}
