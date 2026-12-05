import type { ReactNode } from 'react'

export type ShimmerTextProps = {
  children: ReactNode
  className?: string
}

/** Sweeping-highlight text atom for live AI progress states, modeled on Beautiful UI Shimmer. */
export function ShimmerText({ children, className = '' }: ShimmerTextProps) {
  return (
    <span className={className ? `ui-shimmer ${className}` : 'ui-shimmer'}>
      {children}
    </span>
  )
}
