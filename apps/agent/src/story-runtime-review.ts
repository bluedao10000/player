import { storyRuntimeReaderSnapshot } from './story-runtime-narrative.ts'
import { STORY_CITATION_LIMIT } from './story-evidence.ts'
import type { Segment } from './story-intelligence.ts'
import type { StoryUnderstandingState } from './story-understanding-state.ts'
import { reviewerVoiceReminder } from './story-voice.ts'

export type RuntimePhase = (
  stage: string,
  instructions: string,
  role: 'renderer' | 'verifier',
  payload: unknown,
) => Promise<unknown>
export type ReviewIssue = { paragraph: number; criterion: string; reason: string }
export type TrackReview = { pass: boolean; issues: ReviewIssue[] }
const factCriteria = ['accuracy', 'identity', 'chronology', 'causality', 'visibility', 'coverage']
const storyCriteria = ['opening', 'conflict', 'pace', 'expression', 'ending']

export function parseTrackReview(raw: unknown, criteria: string[], length: number): TrackReview {
  const invalid = { pass: false, issues: [{ paragraph: 0, criterion: 'review', reason: '审核回执不完整' }] }
  if (!raw || typeof raw !== 'object' || !('checks' in raw) || !('issues' in raw) || !Array.isArray(raw.issues))
    return invalid
  const checks = raw.checks
  if (!checks || typeof checks !== 'object' || !criteria.every((k) => typeof Reflect.get(checks, k) === 'boolean'))
    return invalid
  const issues: ReviewIssue[] = []
  for (const issue of raw.issues) {
    if (
      !issue ||
      !Number.isInteger(issue.paragraph) ||
      issue.paragraph < 0 ||
      issue.paragraph >= length ||
      !criteria.includes(issue.criterion) ||
      typeof issue.reason !== 'string' ||
      !issue.reason.trim()
    )
      return invalid
    issues.push({ paragraph: issue.paragraph, criterion: issue.criterion, reason: issue.reason })
  }
  if (criteria.some((k) => !Reflect.get(checks, k) && !issues.some((issue) => issue.criterion === k)))
    return invalid
  return { pass: !issues.length && criteria.every((k) => Reflect.get(checks, k)), issues }
}

export async function reviewStoryTracks(
  stage: string,
  question: string,
  mode: string,
  snapshot: StoryUnderstandingState | undefined,
  sources: readonly { id: string; text: string }[],
  items: Segment[],
  phase: RuntimePhase,
  castNames: readonly string[] = [],
  partial = false,
) {
  const visible = new Set(
    snapshot
      ? snapshot.evidence.filter((e) => e.reader_visibility === 'visible').map((e) => e.evidence_id)
      : sources.map((c) => c.id),
  )
  const bindingIssues: ReviewIssue[] = []
  if (!items.length) bindingIssues.push({ paragraph: 0, criterion: 'coverage', reason: '正文为空' })
  items.forEach((item, paragraph) => {
    if (!item.cardIds.length || item.cardIds.some((id) => !visible.has(id)))
      bindingIssues.push({ paragraph, criterion: 'visibility', reason: '段落引用不在读者可见快照中' })
  })
  const proof = new Map(
    snapshot
      ? snapshot.evidence.filter((e) => visible.has(e.evidence_id)).map((e) => [e.evidence_id, e.source_text])
      : sources.map((c) => [c.id, c.text]),
  )
  if (new Set(items.flatMap((row) => row.cardIds)).size > STORY_CITATION_LIMIT)
    bindingIssues.push({
      paragraph: 0,
      criterion: 'coverage',
      reason: '请仅保留直接支撑正文的出处，整篇最多16项。',
    })
  for (const [paragraph, item] of items.entries()) {
    const excerpts = item.cardIds.map((id) => proof.get(id) ?? '').join('\n')
    if (castNames.some((name) => name && item.text.includes(name) && !excerpts.includes(name)))
      bindingIssues.push({ paragraph, criterion: 'identity', reason: '本段提及的人物未出现在本段引用中。' })
  }
  const input = {
    question,
    mode,
    ...(snapshot
      ? {
          snapshot: snapshot.evidence.every((row) => row.reader_visibility === 'visible')
            ? snapshot
            : storyRuntimeReaderSnapshot(snapshot),
        }
      : { sources }),
    items,
  }
  async function inspect(name: string, criteria: string[], instructions: string) {
    const raw = await phase(
      stage + '-' + name,
      instructions +
        (name === 'facts' && partial
          ? ' 本稿作为有限回答交付。coverage 仅核对给出的各项结论是否各有充分出处。其他没有作答的小问留给完整性验收。'
          : '') +
        ' 只返回 JSON {checks:{每个 criteria 的键:boolean},issues:[{paragraph:从零开始的段号,criterion:键,reason:具体问题}]}。通过时 issues 为空。',
      'verifier',
      { ...input, criteria },
    )
    return parseTrackReview(raw, criteria, items.length)
  }
  const [facts, storyFirst, storySecond] = await Promise.all([
    inspect(
      'facts',
      factCriteria,
      (snapshot
        ? '独立核对逐段实际引用、人物、动机、事件状态、时间、剧透和原问的必要环节。某段能引多条证据。只将每段自身引用的动作当作事实。人物面对消息前已有计划时，消息不自动成为新动机。个例、容器和未执行的选择不能证明一般规程。需由原句明示才能写作规章、身体动作、配乐或对白。缺乏证据处可自然保留未知。勿评文学性。'
        : '独立核对逐段实际引用、人物、动机、事件状态、时间、剧透和原问的必要环节。某段能引多条证据。有意保留的未知可以通过。勿评文学性。') + reviewerVoiceReminder,
    ),
    inspect(
      'story-editor',
      storyCriteria,
      '以读者身份评表达。讲述题检查场景入口、冲突、推进与自然停点，留意是否夹带破坏沉浸感的“可见材料里没有”等元说明。分析题检查直接作答、例证及组织，勿强求戏剧化。评语逐段定位，判断重复信息、句式替换原文、无依据制造新悬念和生硬公文腔的写法。',
    ),
    inspect(
      'story-reader',
      storyCriteria,
      '独立作为首次阅读者评估全文是否自然耐读以及和原文的表达距离，核读人物进入顺序、高潮、重复动作、事件情绪张力的变化和最后一句。分析或简答以清楚自然、有聊天感、重点具体为准，允许朴素。',
    ),
  ])
  const fact = { pass: facts.pass && !bindingIssues.length, issues: [...bindingIssues, ...facts.issues] }
  const story = {
    pass: storyFirst.pass && storySecond.pass,
    issues: [...storyFirst.issues, ...storySecond.issues],
    votes: [storyFirst.pass, storySecond.pass],
  }
  return { fact, story, pass: fact.pass && story.pass }
}
