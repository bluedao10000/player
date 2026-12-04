import { isDeepStrictEqual } from 'node:util'
import type { RuntimePhase } from './story-runtime-review.ts'
import { compileStoryPrompt } from './story-prompt-compiler.ts'
import { assembleStoryContext } from './story-context-assembler.ts'
import { isRecord as object } from './record.ts'

export type RuntimeRawPhase = (...args: Parameters<RuntimePhase>) => Promise<{ parsed: unknown; raw?: string }>
type JsonObject = Record<string, unknown>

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

export function withStoryRuntimeWire(phase: RuntimePhase, phaseWithRaw?: RuntimeRawPhase, work?: string): RuntimePhase {
  const submit: RuntimeRawPhase = phaseWithRaw ?? (async (...args) => ({ parsed: await phase(...args) }))
  return async (stage, instructions, role, payload) => {
    const compiled = compileStoryPrompt(stage, instructions, payload, work)
    if (!compiled) {
      if (work === undefined) return phase(stage, instructions, role, payload)
      // The claim-level reviewers use their own strict proof schema.
      if (role === 'verifier' && /^runtime-.+-(?:strength|causality|causality-proof)$/u.test(stage))
        return phase(stage, instructions, role, assembleStoryContext('proof', payload, work))
      throw Error('Unregistered story task or missing prompt contract: ' + stage)
    }
    const { instructions: normalized, request, review } = compiled
    if (work && role !== (review ? 'verifier' : 'renderer')) throw Error('Story task has the wrong model role')
    const first = await submit(stage, normalized, role, request)
    if (object(first.parsed)) return first.parsed

    const raw = first.raw?.slice(0, 24000)
    const knownReview = review && raw ? originalReview(raw) : undefined
    // A format retry must never run a fresh fact or story adjudication.
    if (review && !knownReview) return first.parsed
    const repair = await submit(stage + '-wire-repair', normalized, role, {
      ...(!review && !raw && { input: request.input }),
      task: raw
        ? '将上一次回包转为可解析的指定 JSON。保留其原有结论、布尔判定、段号和证据。不重新评阅，不新增事实。'
        : request.task,
      ...(raw && { previousResponse: raw }),
      response: request.response,
      exactJSONExample: request.exactJSONExample,
    })
    if (!object(repair.parsed)) return first.parsed
    if (review && !isDeepStrictEqual(knownReview, repair.parsed)) return first.parsed
    return repair.parsed
  }
}
