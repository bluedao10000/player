import { useEffect, useLayoutEffect, useRef, useState } from 'react'

export type SegmentedOption<T extends string | number> = {
  value: T
  label: string
}

export type SegmentedControlProps<T extends string | number> = {
  options: readonly SegmentedOption<T>[]
  value: T
  onChange: (value: T) => void
  ariaLabel?: string
  className?: string
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

/** Sliding-thumb segmented tab control modeled on Beautiful UI SegmentedControl. */
export function SegmentedControl<T extends string | number>({
  options,
  value,
  onChange,
  ariaLabel,
  className = '',
}: SegmentedControlProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Map<T, HTMLButtonElement>>(new Map())
  const [thumb, setThumb] = useState<{ left: number; width: number } | null>(null)

  useIsomorphicLayoutEffect(() => {
    const container = containerRef.current
    const active = itemRefs.current.get(value)
    if (!container || !active) return
    setThumb({
      left: active.offsetLeft,
      width: active.offsetWidth,
    })
  }, [value, options.length])

  return (
    <div
      ref={containerRef}
      role="tablist"
      aria-label={ariaLabel}
      className={className ? `ui-segmented ${className}` : 'ui-segmented'}
    >
      <span
        aria-hidden="true"
        className="ui-segmented-thumb"
        style={{
          transform: `translateX(${thumb?.left ?? 2}px)`,
          width: thumb ? `${thumb.width}px` : 0,
          opacity: thumb ? 1 : 0,
        }}
      />
      {options.map(option => {
        const selected = option.value === value
        return (
          <button
            key={String(option.value)}
            ref={node => {
              if (node) itemRefs.current.set(option.value, node)
              else itemRefs.current.delete(option.value)
            }}
            type="button"
            role="tab"
            aria-selected={selected}
            className="ui-segmented-item"
            onClick={() => onChange(option.value)}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}
