import type { ReactNode } from 'react'

export type CollapsibleProps = {
  open: boolean
  children: ReactNode
  className?: string
  innerClassName?: string
}

/** Smooth grid-template-rows (0fr <-> 1fr) + opacity accordion container modeled on Beautiful UI drawers. */
export function Collapsible({
  open,
  children,
  className = '',
  innerClassName = '',
}: CollapsibleProps) {
  return (
    <div
      className={className ? `ui-collapsible ${className}` : 'ui-collapsible'}
      data-open={open ? 'true' : 'false'}
    >
      <div className={innerClassName ? `ui-collapsible-inner ${innerClassName}` : 'ui-collapsible-inner'}>
        {children}
      </div>
    </div>
  )
}
