import { createHash } from 'node:crypto'
import { type Assertion, type Segment, type StoryIntent } from './story-intelligence.ts'
import {
  assessRuntimeEvidence,
  buildRuntimeUnderstanding,
  collectRuntimeEvidence,
} from './story-runtime-evidence.ts'
import { reasoningForTool, reasonStoryUnderstanding } from './story-runtime-reasoning.ts'
import {
  composeRuntimeStory,
  renderRuntimeAnswer,
  runtimeAnswerFits,
  RUNTIME_ANSWER_LIMIT,
  narrativeStructureIssue,
  storyRuntimeReaderSnapshot,
  parseRuntimeSegments,
  planRuntimeStory,
} from './story-runtime-narrative.ts'
import { reviewStoryTracks, type ReviewIssue, type RuntimePhase } from './story-runtime-review.ts'
import { runStoryTask, type StoryTaskCheckpointStore } from './story-task-runtime.ts'
import { checkCausality } from './story-causality.ts'
import { checkClaimStrength } from './story-claim-strength.ts'
import { storyQuestions } from './story-reasoning.ts'
import { reviewSnapshotHash, validFoundationReview, validatePipelineOutput, type PipelineOutputs } from './story-runtime-validation.ts'
import type { StoryUnderstandingState } from './story-understanding-state.ts'

type Retrieval = PipelineOutputs['retrieval']
type Input = {
  foundation?: boolean
  identity?: string
  taskId: string
  question: string
  intent: StoryIntent
  scope: Omit<Parameters<typeof collectRuntimeEvidence>[1], 'primaryCardIds'>
  retrieve?: () => Promise<Retrieval>
  cards?: Assertion[]
  primaryCardIds?: readonly string[]
  isInterruption?: (error: unknown) => boolean
  signal?: AbortSignal
  language?: string
  phase: RuntimePhase
  checkpointStore: StoryTaskCheckpointStore
  facets?: readonly { query: string; cardIds: readonly string[] }[]
  expand?: (
    queries: readonly string[],
    workVersion: string,
  ) => Promise<{ query: string; cards: Assertion[]; primaryCardIds: string[] }[]>
}
function parseLimitedResponse(
  raw: unknown,
  understanding: StoryUnderstandingState,
  intent: StoryIntent,
): { segments: Segment[]; issues: string[] } {
  if (!raw || typeof raw !== 'object' || !('segments' in raw) || !Array.isArray(raw.segments)) {
    return { segments: [], issues: ['回包必须是一个包含 segments 数组的 JSON 对象。'] }
  }
  const issues: string[] = []
  if (!raw.segments.length) issues.push('segments 不能为空，必须保留一到两段有据事实。')
  if (raw.segments.length > 2) issues.push('segments 最多只能包含两段，当前为 ' + raw.segments.length + ' 段。')

  const evidence = new Map(understanding.evidence.map(row => [row.evidence_id, row]))
  const segments: Segment[] = []
  raw.segments.forEach((item, index) => {
    const paragraph = index + 1
    if (!item || typeof item !== 'object') {
      issues.push('第 ' + paragraph + ' 段不是 JSON 对象。')
      return
    }
    if (!('type' in item) || item.type !== 'fact') {
      issues.push(
        '第 ' + paragraph + ' 段的 type 必须是 "fact"，实际为 '
          + ('type' in item ? JSON.stringify(item.type) : '缺失') + '。',
      )
    }
    if (!('text' in item) || typeof item.text !== 'string' || !item.text.trim() || [...item.text].length > 1200) {
      issues.push('第 ' + paragraph + ' 段必须有 1 到 1200 字的 text。')
    }
    if (
      !('cardIds' in item)
      || !Array.isArray(item.cardIds)
      || !item.cardIds.length
      || item.cardIds.length > 8
      || !item.cardIds.every((id: unknown) => typeof id === 'string')
    ) {
      issues.push('第 ' + paragraph + ' 段的 cardIds 必须是包含 1 到 8 个字符串的数组。')
      return
    }
    const inaccessible = item.cardIds.filter((id: string) => {
      const row = evidence.get(id)
      return !row || row.reader_visibility !== 'visible'
    })
    if (inaccessible.length) {
      issues.push(
        '第 ' + paragraph + ' 段引用了读者不可见或未知的证据：'
          + [...new Set(inaccessible)].join(', ') + '。',
      )
    }
    const nonGrounded = item.cardIds.filter((id: string) => {
      const row = evidence.get(id)
      return row?.reader_visibility === 'visible' && row.evidence_type !== 'grounded'
    })
    if (nonGrounded.length) {
      issues.push(
        '第 ' + paragraph + ' 段的事实只能引用 grounded 证据，不能引用：'
          + [...new Set(nonGrounded)].join(', ') + '。',
      )
    }
    if (issues.some(issue => issue.startsWith('第 ' + paragraph + ' 段'))) return
    const parsed = parseRuntimeSegments({ segments: [item] }, understanding, intent)
    if (parsed.length === 1) segments.push(parsed[0])
    else issues.push('第 ' + paragraph + ' 段未通过段落 schema 校验。')
  })
  return { segments: segments.slice(0, 2), issues }
}

export async function runRuntimePipeline(input: Input) {
  const { question, intent, phase } = input
  const requirements = storyQuestions(question, intent)
  const writer: RuntimePhase = (name, instructions, role, payload) =>
    phase(name, instructions, role, { ...(payload as object), requirements })
  const state = await runStoryTask<PipelineOutputs>({
    ...(input.foundation && {
      identity: input.identity ?? createHash('sha256').update(JSON.stringify([question, intent, input.scope, input.language,
        input.cards, input.primaryCardIds, input.facets])).digest('hex'),
      validateOutput: validatePipelineOutput(intent, input.scope.work),
    }),
    taskId: input.taskId,
    checkpointStore: input.checkpointStore,
    signal: input.signal,
    isInterruption: input.isInterruption,
    stages: {
      retrieval: () =>
        input.retrieve?.() ?? {
          cards: input.cards ?? [],
          primaryCardIds: input.primaryCardIds ?? [],
          facets: input.facets ?? [],
          events: [],
        },
      async evidence({ retrieval }) {
        const scope = { ...input.scope, primaryCardIds: retrieval.primaryCardIds }
        let context = collectRuntimeEvidence(retrieval.cards, scope)
        let assessment = assessRuntimeEvidence(context, retrieval.facets)
        if (!assessment.reliable && input.expand) {
          const queries = assessment.queries.length ? assessment.queries : [question]
          const extra = await input.expand(queries, context.workVersion)
          context = collectRuntimeEvidence([...retrieval.cards, ...extra.flatMap((hit) => hit.cards)], {
            ...scope,
            primaryCardIds: [...scope.primaryCardIds, ...extra.flatMap((hit) => hit.primaryCardIds)],
          })
          const facets = retrieval.facets.map((facet) => ({
            ...facet,
            cardIds: [
              ...facet.cardIds,
              ...extra
                .filter((hit) => hit.query === facet.query)
                .flatMap((hit) => hit.cards.map((card) => card.id)),
            ],
          }))
          assessment = assessRuntimeEvidence(context, facets)
        }
        return { context, reliable: assessment.reliable }
      },
      understanding: ({ evidence }) =>
        buildRuntimeUnderstanding(evidence.context, question, (instructions, payload) =>
          phase('runtime-understanding', instructions, 'renderer', payload),
          input.foundation ? 2 : 1,
        ),
      reasoning: ({ understanding }) => reasonStoryUnderstanding(understanding, reasoningForTool(intent.primary)),
      planning: ({ evidence, understanding, reasoning }) =>
        planRuntimeStory(understanding, reasoning, question, intent, writer,
          evidence.context.candidates.map(candidate => candidate.card)),
      composition: ({ understanding, reasoning, planning }) =>
        composeRuntimeStory(understanding, reasoning, planning, question, intent, writer),
      async review({ understanding, reasoning, planning, composition, evidence }) {
        if (input.foundation && planning.blocked) {
          return { parts: [], limited: true, rounds: [], failureReasons: ['叙事计划经修正后仍未通过结构或事件时序校验。'] }
        }
        const cards = evidence.context.candidates.map((c) => c.card)
        const visibleSnapshot = storyRuntimeReaderSnapshot(understanding)
        const rounds: PipelineOutputs['review']['rounds'] = []
        const snapshotHash = input.foundation ? reviewSnapshotHash(understanding) : undefined
        async function inspect(key: string, parts: Segment[]) {
          const byId = new Map(cards.map((card) => [card.id, card]))
          const [result, scopeIssues, causalIssues] = await Promise.all([
            reviewStoryTracks(
              key,
              question,
              intent.mode,
              understanding,
              [],
              parts,
              phase,
              input.scope.castNames,
              !input.foundation && key.endsWith('limited-review'),
            ),
            checkClaimStrength(key, question, parts, byId, phase),
            checkCausality(key, question, parts, byId, phase),
          ])
          for (const reason of [...scopeIssues, ...causalIssues]) {
            const index = Number(/^第 (\d+) 段/.exec(reason)?.[1] ?? '1') - 1
            result.fact.issues.push({ paragraph: index, criterion: 'accuracy', reason })
            result.pass = result.fact.pass = false
          }
          const structure = intent.mode === 'storytelling' &&
            narrativeStructureIssue(parts, cards, understanding, planning.entry?.scene?.evidenceId, input.scope.castNames)
          if (structure) {
            result.story.issues.push(structure)
            result.pass = result.story.pass = false
          }
          rounds.push(snapshotHash ? {
            ...result,
            candidate: { stage: key, parts, limited: !evidence.reliable || key.endsWith('limited-review'), snapshotHash },
          } : result)
          return result
        }
        async function fitDraft(stage: string, draft: Segment[]) {
          if (runtimeAnswerFits(draft)) return draft
          const raw = await writer(stage + '-compress',
            '压缩此稿，保留有据的结论、事件顺序和引用。完整正文含段间两个换行最多6000个 Unicode 码点。'
              + '只返回 {segments:[{type,text,cardIds}]}。不得增加新出处。',
            'renderer', { question, intent, snapshot: visibleSnapshot, draft, maximumCodePoints: RUNTIME_ANSWER_LIMIT })
          const compressed = parseRuntimeSegments(raw, understanding, intent)
          const available = new Set(draft.flatMap(item => item.cardIds))
          return runtimeAnswerFits(compressed) && compressed.every(item => item.cardIds.every(id => available.has(id)))
            ? compressed : []
        }
        let factChecked: Segment[] = []
        let parts = [...composition]
        for (let attempt = 0; parts.length && attempt < 3; attempt++) {
          parts = await fitDraft('runtime-review-' + attempt, parts)
          if (!parts.length) break
          const result = await inspect('runtime-review-' + attempt, parts)
          if (result.fact.pass) factChecked = parts
          if (result.pass) return { parts, limited: !evidence.reliable, rounds }
          if (attempt === 2) break
          const endingOnly = result.fact.pass && result.story.issues.length > 0
            && result.story.issues.every((issue) => issue.criterion === 'ending')
          if (endingOnly && (!input.foundation || intent.mode === 'storytelling')) {
            const raw = await phase(
              'runtime-repair-' + attempt + '-ending',
              '现有事实段已经通过事实审核，不要改写或删除。只追加一个自然收尾、独立的 type:"hook" 问句段。'
                + '问句必须点名 plan 中已经出现的人物、目标、冲突或未完成行动，'
                + '不能只写“接下来会怎样”，不得新增原文没有的事实、动机、心理或后续结局。'
                + '问句只能引用可见且 grounded 的证据。返回 {segments:[{type:"hook",text,cardIds}]}。',
              'renderer',
              {
                question,
                intent,
                requirements,
                snapshot: visibleSnapshot,
                reasoning,
                plan: planning,
                prior: parts,
                feedback: result.story.issues,
              },
            )
            const hook = parseRuntimeSegments(raw, understanding, intent)
            if (hook.length === 1 && hook[0].type === 'hook') {
              parts = [...parts.filter((part) => part.type !== 'hook'), hook[0]]
              continue
            }
          }
          const issues = [...result.fact.issues, ...result.story.issues]
          const byParagraph = new Map<number, ReviewIssue[]>()
          for (const issue of issues)
            byParagraph.set(issue.paragraph, [...(byParagraph.get(issue.paragraph) ?? []), issue])
          // Rewriting several paragraphs independently can repeat the same evidence in every replacement.
          // Give cross-paragraph analysis feedback one document-level revision within the existing review budget.
          if (input.foundation && intent.mode !== 'storytelling' && attempt === 0 && byParagraph.size > 1) {
            const raw = await writer('runtime-revise-analysis',
              '结合两轨反馈修订整篇分析，保持和朋友聊剧情的自然口吻，不出现“这份资料/现有材料/片段没有交代”等审稿套话。把各小问的结论和相应证据放在一起；一个行动只在首次解释它时写出。'
                + '保留有据部分，推论自然点出依据。最后一句回答读者关心的问题或自然收住还没交代的地方。',
              'renderer', { question, intent, snapshot:visibleSnapshot, plan:planning, reasoning, prior:parts, issues })
            const revised = parseRuntimeSegments(raw,understanding,intent)
            if (revised.length && JSON.stringify(revised) !== JSON.stringify(parts)) {
              parts = revised
              continue
            }
          }
          const next = [...parts]
          const removed = new Set<number>()
          for (const [paragraph, feedback] of byParagraph) {
            const raw = await phase(
              'runtime-repair-' + attempt + '-' + paragraph,
              '只修订指定段落，语气与上下文自然衔接，不写审稿套话。上下文段落必须保留原样。返回仅一个段落的 {segments:[{type,text,cardIds}]}。以冻结快照为依据，解决该段所有反馈。',
              'renderer',
              {
                question,
                intent,
                requirements,
                snapshot: visibleSnapshot,
                paragraph,
                feedback,
                preceding: parts.slice(0, paragraph).map((item) => item.text),
                target: parts[paragraph],
                following: parts.slice(paragraph + 1).map((item) => item.text),
              },
            )
            if (
              raw &&
              typeof raw === 'object' &&
              'omit' in raw &&
              raw.omit === true &&
              parts.length - removed.size > 1 &&
              feedback.some((issue) => issue.criterion === 'expression' || issue.criterion === 'pace')
            ) {
              removed.add(paragraph)
              continue
            }
            // Some renderers echo the surrounding document. Select only the flagged slot.
            const response =
              raw &&
              typeof raw === 'object' &&
              'segments' in raw &&
              Array.isArray(raw.segments) &&
              raw.segments.length === parts.length
                ? { segments: [raw.segments[paragraph]] }
                : raw
            const repaired = parseRuntimeSegments(response, understanding, intent)
            if (repaired.length === 1) next[paragraph] = repaired[0]
          }
          const revised = next.filter((_, i) => !removed.has(i))
          if (JSON.stringify(parts) === JSON.stringify(revised)) break
          parts = revised
        }
        if (parts.length && intent.mode === 'storytelling' && planning.entry?.scene) {
          let prior = parts
          let feedback = rounds.at(-1)
            ? [...rounds.at(-1)!.fact.issues, ...rounds.at(-1)!.story.issues]
            : []
          for (let attempt = 0; attempt < 2; attempt++) {
            const recomposeInstructions = attempt === 0
              ? '前稿虽保留了有据事实，但讲述结构、入口或原文复用未通过。依据冻结快照和 plan.entry.scene 重写全文，语气自然有画面感，不出现审稿套话：'
                + '第一段先从受阻的行动、计划或冲突切入，再补 preceding/context 的必要背景，最后写 outcome。'
                + '每个名词和动作都必须在 plan 或引用原文中找到，不得添加原文没有的细节、动机、心理或后续结局。'
                + '如果原问要求继续看，且 plan 中存在已建立的未解目标、冲突或中断行动，末段必须单独返回 type:"hook" 的具体问句；'
                + '问句只能连接 plan 中已有的人物、目标、行动或 interruption，不得预告答案。没有可指认的未解处时停在已证结果。'
                + '保持短段落，避免逐句复述背景，也不复用来源中任意连续五个汉字，专名和作品内的引号词除外。'
              : '只按上一轮 issues 修订对应段落或结尾，保留其他已通过事实审核的句子，保持自然讲述口吻。'
                + '如果 issue 指向没有来源的细节，删除该细节，不要改写成一个新的细节；如果 issue 指向结尾，'
                + '优先保留已有事实动作，并把最后一段改成 type:"hook" 的具体问句；没有可指认的未解处时停在已证结果。'
                + '不得新增原文没有的人物、动机、心理、细节或未发生的动作。'
                + '如果 issue 指向原文复用，重写被点名的段落，换掉信息焦点和句法，确保不出现来源中的连续五个汉字，'
                + '人物名、专名和作品内的引号词除外；不要用同义词逐句替换，也不要改变已证事件顺序。'
                + '继续遵守 plan.entry.scene 的入口和引用要求，返回完整正文。'
            const candidate = parseRuntimeSegments(await phase(
              attempt === 0 ? 'runtime-recompose' : 'runtime-recompose-repair',
              recomposeInstructions
                + '返回完整的 {segments:[{type,text,cardIds}]}，每条事实必须绑定可见且 grounded 的原段。',
              'renderer',
              {
                question,
                intent,
                requirements,
                snapshot: visibleSnapshot,
                reasoning,
                plan: planning,
                prior,
                issues: feedback,
              },
            ), understanding, intent)
            const recomposed = await fitDraft('runtime-recompose-' + attempt, candidate)
            if (!recomposed.length) break
            const result = await inspect(
              attempt === 0 ? 'runtime-review-recompose' : 'runtime-review-recompose-repair',
              recomposed,
            )
            if (result.pass) return { parts: recomposed, limited: !evidence.reliable, rounds }
            if (result.fact.pass) factChecked = recomposed
            prior = recomposed
            feedback = [...result.fact.issues, ...result.story.issues]
          }
          parts = prior
        }
        const raw = await phase(
          'runtime-limited',
          '用自然聊天的口吻，只回答原问中目前能看清的一到两点，顺口说明其余部分剧情还没交代，不写“现有材料/片段未交代”等公文套话。返回 {segments:[{type:"fact",text,cardIds}]}。'
            + '每条结论必须有对应原文，不得凭空延伸。若存在已通过的入口计划，先保留其受阻动作，再补必要背景；'
            + '不要把来源按卡片顺序逐条复述。',
          'renderer',
          {
            question,
            intent,
            requirements,
            snapshot: visibleSnapshot,
            plan: planning,
            prior: parts,
            issues: rounds.at(-1)
              ? [...rounds.at(-1)!.fact.issues, ...rounds.at(-1)!.story.issues]
              : [],
          },
        )
        let limitedDraft = parseLimitedResponse(raw, understanding, intent)
        if (limitedDraft.issues.length) {
          const repaired = await phase(
            'runtime-limited-repair',
            '只修正上一版有限回答的 schema 或引用错误。保留已通过校验的正文和结论，'
              + '把 type 改为 "fact"，移除读者不可见、未知或非 grounded 的 cardIds，并保留仍能由其余原段直接证明的锚点。'
              + '最终只返回一到两段 {segments:[{type:"fact",text,cardIds}]}。',
            'renderer',
            {
              question,
              intent,
              snapshot: visibleSnapshot,
              previous: raw,
              issues: limitedDraft.issues,
            },
          )
          const correction = parseLimitedResponse(repaired, understanding, intent)
          if (correction.segments.length) limitedDraft = correction
        }
        const candidates = limitedDraft.segments
        const limited = candidates.length
          ? candidates
          : factChecked.filter((part) => part.type === 'fact').slice(0, 2)
        const verdict = limited.length && (await inspect('runtime-limited-review', limited))
        if (verdict && (input.foundation ? verdict.pass : verdict.fact.pass)) return { parts: limited, limited: true, rounds }
        const previous = factChecked.filter(part => part.type === 'fact').slice(0, 2)
        if (previous.length && candidates.length && JSON.stringify(previous) !== JSON.stringify(limited)) {
          const checked = await inspect('runtime-prior-limited-review', previous)
          if (input.foundation ? checked.pass : checked.fact.pass) return { parts: previous, limited: true, rounds }
        }
        return {
          parts: [], limited: true, rounds,
          ...(input.foundation && { failureReasons: [...new Set([
            ...limitedDraft.issues,
            ...rounds.flatMap(round => [...round.fact.issues, ...round.story.issues].map(issue => issue.reason)),
          ])] }),
        }
      },
    },
  })
  return runtimeDelivery(state.understanding, state.review, { intent, reliable: state.evidence.reliable })
}

/** Apply the same delivery boundary to fresh and historical review outputs. */
export function runtimeDelivery(
  understanding: StoryUnderstandingState,
  review: { parts: readonly Readonly<Omit<Segment, 'cardIds'> & { cardIds: readonly string[] }>[]; limited: boolean },
  context?: { intent: StoryIntent; reliable: boolean },
) {
  if (understanding.schema_version === 2 && (!context || !validFoundationReview(review, understanding, context.reliable, context.intent))) {
    throw new TypeError('Foundation delivery requires a matching review of the final candidate')
  }
  const parts: Segment[] = review.parts.map((p) => ({ ...p, cardIds: [...p.cardIds] }))
  if (!parts.length || !runtimeAnswerFits(parts)) {
    return understanding.evidence.some(row => row.reader_visibility === 'visible' && row.evidence_type === 'grounded')
      ? { failure: 'writing_failed' as const } : undefined
  }
  return {
    answer: renderRuntimeAnswer(parts),
    parts,
    cardIds: [...new Set(parts.flatMap((p) => p.cardIds))],
    limited: review.limited,
  }
}
