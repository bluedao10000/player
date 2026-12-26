import { sceneCopy } from './scene-copy'

export type SuggestionDraftResult = {
  nextDraft: string
  applied: boolean
  keptExisting: boolean
}

export const keptDraftNotice = sceneCopy.edit

// Selecting any recommended topic or next-line chip fills the editable draft
// instead of auto-sending, and never overwrites text the reader already wrote.
export function selectSuggestionDraft(
  currentDraft: string,
  candidate: string,
  siblingCandidates: readonly string[] = [],
): SuggestionDraftResult {
  const value = candidate.trim()
  if (!value) return { nextDraft: currentDraft, applied: false, keptExisting: false }
  const existing = currentDraft.trim()
  const replaceable =
    existing === '' ||
    existing === '/' ||
    siblingCandidates.some(item => item.trim() === existing)
  if (!replaceable) {
    return { nextDraft: currentDraft, applied: false, keptExisting: true }
  }
  return { nextDraft: value, applied: true, keptExisting: false }
}

export function focusComposerTextarea(root: ParentNode | null | undefined, selector = 'textarea', expectedValue?: string) {
  if (!root) return
  const el = root.querySelector<HTMLTextAreaElement>(selector)
  if (!el) return
  el.focus()
  if (expectedValue !== undefined && el.value !== expectedValue) return
  try {
    const end = el.value.length
    el.setSelectionRange(end, end)
  } catch { /* Non-selectable inputs can ignore caret placement. */ }
}
