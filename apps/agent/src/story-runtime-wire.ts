import { isDeepStrictEqual } from 'node:util'
import type { RuntimePhase } from './story-runtime-review.ts'

export type RuntimeRawPhase = (...args: Parameters<RuntimePhase>) => Promise<{ parsed: unknown; raw?: string }>
type JsonObject = Record<string, unknown>
type WireContract = { task: string; example: JsonObject; review?: boolean }

function object(value: unknown): value is JsonObject {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function sampleEvidence(payload: unknown) {
  const snapshot = object(payload) && object(payload.snapshot) ? payload.snapshot : undefined
  const evidence = snapshot && Array.isArray(snapshot.evidence) ? snapshot.evidence : []
  const sample = evidence.find((row: unknown) => object(row) && row.reader_visibility === 'visible' && row.evidence_type === 'grounded')
  return object(sample) && typeof sample.evidence_id === 'string' ? sample.evidence_id : 'evidence-id'
}

function contract(stage: string, payload: unknown): WireContract | undefined {
  if (/(?:^|-)(?:facts|story-editor|story-reader)$/u.test(stage) && object(payload) && Array.isArray(payload.criteria)) {
    const keys = payload.criteria.filter((key): key is string => typeof key === 'string')
    return {
      task: '独立核对当前轨道的全部指定 criteria。每项填写布尔值。单项失败必须给出实际段号和具体问题。通过时 issues 为空。保持证据支持与文学判断各自的审核范围。',
      example: {
        checks: Object.fromEntries(keys.map((key, index) => [key, index !== 0])),
        issues: keys.length ? [{ paragraph: 0, criterion: keys[0], reason: '此处填写依据实际正文发现的问题' }] : [],
      },
      review: true,
    }
  }
  if (stage === 'runtime-understanding') {
    return {
      task: 'Select only literal, grounded events and reviewed analyses from the receipts. Every quote must be an exact substring. Skip unsupported relationships or emotions. Arrays may be empty.',
      example: {
        events: [{ cardId: 'event-card-id', quote: 'exact action quote', predicate: 'action verb',
          arguments: { actor: 'literal character' }, state: 'Completed', timeRelation: 'NORMAL' }],
        analyses: [{ cardId: 'analysis-card-id', quote: 'exact analysis quote', role: 'turning_point' }],
        relationships: [{ initialCardId: 'initial-card-id', initialQuote: 'exact initial quote',
          conflictCardId: 'conflict-card-id', conflictQuote: 'exact conflict quote',
          changeCardId: 'change-card-id', changeQuote: 'exact change quote', aEventCardId: 'first-event-card-id',
          aRole: 'actor', bEventCardId: 'second-event-card-id', bRole: 'actor' }],
      },
    }
  }
  if (stage === 'runtime-plan' || stage === 'runtime-plan-correct') {
    return {
      task: '按原问、模式与冻结快照选事件。每个事件只出现一次，最多 12 个；没有事件可用空数组。role 取 input.roles 中的值，relation 与事件的原时序标签一致。',
      example: { beats: [{ role: 'Opening', event_id: 'event-id-from-snapshot', relation: 'NORMAL', completed: false, arousal: 2 }] },
    }
  }
  const segment = { type: 'fact', text: '在此填写本段实际有证据支持的正文。', cardIds: [sampleEvidence(payload)] }
  if (/^runtime-(?:review|recompose)-\d+-compress$/u.test(stage)) {
    return {
      task: '压缩 draft 中已给出的正文，保留原有结论和引用。段间两个换行也计入 maximumCodePoints，整篇不可超限。',
      example: { segments: [segment] },
    }
  }
  if (stage === 'runtime-compose' || stage === 'runtime-recompose' || stage === 'runtime-recompose-repair') {
    return {
      task: '直接按原问语言写正文，通常两到四段，最多六段。第一句直接回应原问，跳过无关支线。讲故事遇到 plan.entry.scene 时，第一段必须从 scene.interruption 的受阻动作进入，引用 scene.evidenceId，随后补 preceding/context 的必要背景，最后再写 outcome；不要按来源卡片顺序逐条摘要。没有 scene 时才用 setup 与 pressure 的困境作为入口。背景按读者需要穿插，结尾让此前的选择有落点。几条事实来自不同线索时，不擅自使用同时、已经、此时等时点联系。无需复述每张来源卡。所有事实段只引可见且 grounded 的证据；有补充型依据的分析放在 interpretation 段。只有反事实问题允许 hypothesis，只有讲述题末段允许有据的疑问 hook。',
      example: { segments: [segment] },
    }
  }
  if (/^runtime-repair-\d+-ending$/u.test(stage)) {
    return {
      task: '保留已通过审核的事实段，只写一个追加的 hook 段。问句必须点名 plan 中已有的人物、目标、追兵、交易中断或未完成行动，不得泛问“接下来会怎样”，不得新增事实、动机、药效、胜负或后续结局。',
      example: { segments: [{ ...segment, type: 'hook' }] },
    }
  }
  if (stage.startsWith('runtime-repair-')) {
    return {
      task: '只写 target 的替换段。preceding 和 following 是保留原样的邻段，禁止复述邻段已经讲过的行动。若反馈明确判定该段重复且邻段已完整承担其信息，可返回仅含 omit 值为 true 的 JSON；其他情况返回一个有出处的新段。',
      example: { segments: [segment] },
    }
  }
  if (stage === 'runtime-limited') {
    return {
      task: '只写原问中能确认的一至两段事实。使用可见且 grounded 的证据编号，保留具体未知边界。',
      example: { segments: [segment] },
    }
  }
  if (stage === 'runtime-limited-repair') {
    return {
      task: '只修复 previous 中的 schema 或引用错误。保留已有结论，type 只能使用 fact，cardIds 只能使用 snapshot 中 reader_visibility 为 visible 且 evidence_type 为 grounded 的证据。',
      example: { segments: [segment] },
    }
  }
}

function withoutPseudoJson(instructions: string) {
  // Earlier stage prompts included JavaScript shorthand as a schema example.
  // Keep the surrounding evidence and scope instructions, and move exact JSON
  // examples to the end of the user message.
  let normalized = ''
  let depth = 0
  for (const character of instructions) {
    if (character === '{') {
      if (depth === 0) normalized += '指定的 JSON 对象'
      depth += 1
    } else if (character === '}' && depth > 0) {
      depth -= 1
    } else if (depth === 0) {
      normalized += character
    }
  }
  return normalized
}

function strictObject(raw: string): JsonObject | undefined {
  try {
    const value: unknown = JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/giu, ''))
    return object(value) ? value : undefined
  } catch {
    return undefined
  }
}

function originalReview(raw: string): JsonObject | undefined {
  // Permit quoting bare keys, but never edit strings, numbers, verdict values,
  // or prose. Object equivalence is checked against this mechanical decoding.
  const quoteKeys = /("(?:\\[\s\S]|[^"\\])*")|([,{]\s*)([a-zA-Z_][a-zA-Z0-9_]*)\s*:/gu
  return strictObject(raw.replace(quoteKeys, (match, string, prefix, key) => string ? match : prefix + JSON.stringify(key) + ':'))
}

export function withStoryRuntimeWire(phase: RuntimePhase, phaseWithRaw?: RuntimeRawPhase): RuntimePhase {
  const submit: RuntimeRawPhase = phaseWithRaw ?? (async (...args) => ({ parsed: await phase(...args) }))
  return async (stage, instructions, role, payload) => {
    const wire = contract(stage, payload)
    if (!wire) return phase(stage, instructions, role, payload)
    const normalized = withoutPseudoJson(instructions)
    const request = {
      input: payload,
      task: wire.task,
      response: '只返回一个严格 JSON 对象。JSON 键与字符串一律用双引号。不要输出 Markdown、前言或解释。以下是格式示例，请按实际材料填写。',
      exactJSONExample: wire.example,
    }
    const first = await submit(stage, normalized, role, request)
    if (object(first.parsed)) return first.parsed

    const raw = first.raw?.slice(0, 24000)
    const knownReview = wire.review && raw ? originalReview(raw) : undefined
    // A format retry must never run a fresh fact or story adjudication.
    if (wire.review && !knownReview) return first.parsed
    const repair = await submit(stage + '-wire-repair', normalized, role, {
      ...(!wire.review && !raw && { input: payload }),
      task: raw
        ? '将上一次回包转为可解析的指定 JSON。保留其原有结论、布尔判定、段号和证据。不重新评阅，不新增事实。'
        : wire.task,
      ...(raw && { previousResponse: raw }),
      response: request.response,
      exactJSONExample: wire.example,
    })
    if (!object(repair.parsed)) return first.parsed
    if (wire.review && !isDeepStrictEqual(knownReview, repair.parsed)) return first.parsed
    return repair.parsed
  }
}
