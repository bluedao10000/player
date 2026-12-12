import type { ReactNode } from 'react'

export type EntityChipTone = 'amber' | 'accent' | 'green' | 'web'

export type EntityChipProps = {
  monogram: ReactNode
  children: ReactNode
  tone?: EntityChipTone
  className?: string
}

/** Inline entity reference pill with monogram badge, modeled on Beautiful UI EntityChip. */
export function EntityChip({
  monogram,
  children,
  tone = 'amber',
  className = '',
}: EntityChipProps) {
  return (
    <span
      data-tone={tone}
      className={className ? `ui-entity-chip ${className}` : 'ui-entity-chip'}
    >
      <span className="ui-entity-monogram" aria-hidden="true">
        {monogram}
      </span>
      <span>{children}</span>
    </span>
  )
}
