import type { HTMLAttributes, ReactNode } from 'react'

export type CardVariant = 'default' | 'raised' | 'interactive'

export type CardProps = HTMLAttributes<HTMLDivElement> & {
  variant?: CardVariant
  children: ReactNode
}

/** Elevated dark-mode hairline-ring surface card modeled on Beautiful UI ContextCards. */
export function Card({
  variant = 'default',
  className = '',
  children,
  ...props
}: CardProps) {
  return (
    <div
      data-variant={variant}
      className={className ? `ui-card ${className}` : 'ui-card'}
      {...props}
    >
      {children}
    </div>
  )
}
