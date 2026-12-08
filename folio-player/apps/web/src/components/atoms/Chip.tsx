import type { ReactNode } from 'react'

export type ChipTone = 'neutral' | 'accent' | 'green' | 'amber' | 'web'

export type ChipProps = {
  children: ReactNode
  tone?: ChipTone
  pill?: boolean
  className?: string
}

/** Inline hairline token / metadata chip modeled on Beautiful UI Chip & ToolChips. */
export function Chip({
  children,
  tone = 'neutral',
  pill = false,
  className = '',
}: ChipProps) {
  return (
    <span
      data-tone={tone}
      data-pill={pill ? 'true' : undefined}
      className={className ? `ui-chip ${className}` : 'ui-chip'}
    >
      {children}
    </span>
  )
}
