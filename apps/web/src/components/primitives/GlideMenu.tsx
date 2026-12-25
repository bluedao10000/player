import { useRef, useState, type ReactNode } from 'react'

export type GlideMenuProps = {
  children: ReactNode
  className?: string
  rowSelector?: string
}

/** Shared gliding hover/focus highlight modeled on Beautiful UI GlideMenu. */
export function GlideMenu({
  children,
  className = '',
  rowSelector = '[data-menu-row]',
}: GlideMenuProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const [box, setBox] = useState<{ top: number; height: number } | null>(null)
  const [visible, setVisible] = useState(false)

  function moveTo(target: EventTarget | null) {
    const container = containerRef.current
    if (!(target instanceof Element) || !container) return
    const row = target.closest(rowSelector)
    if (!(row instanceof HTMLElement) || !container.contains(row)) return
    const containerRect = container.getBoundingClientRect()
    const rowRect = row.getBoundingClientRect()
    setBox({ top: rowRect.top - containerRect.top, height: rowRect.height })
    setVisible(true)
  }

  return (
    <div
      ref={containerRef}
      className={className ? `ui-glide-menu ${className}` : 'ui-glide-menu'}
      onMouseOver={event => moveTo(event.target)}
      onMouseLeave={() => setVisible(false)}
      onFocusCapture={event => moveTo(event.target)}
      onBlurCapture={event => {
        if (!containerRef.current?.contains(event.relatedTarget as Node | null)) setVisible(false)
      }}
    >
      <span
        aria-hidden="true"
        className="ui-glide-highlight"
        style={{
          top: box?.top ?? 0,
          height: box?.height ?? 0,
          opacity: box && visible ? 1 : 0,
        }}
      />
      {children}
    </div>
  )
}
