/* 3x3 pixel chevron wavefront delays (ms), modeled on Beautiful UI LoadingState. */
const CHEVRON_DELAYS = Array.from({ length: 9 }, (_, i) => {
  const row = Math.floor(i / 3)
  const col = i % 3
  return (col + Math.abs(row - 1)) * 90
})

export type PixelLoaderProps = {
  size?: 'sm' | 'md'
  className?: string
}

/** 3x3 animated pixel wavefront loader shared across thinking traces and progress indicators. */
export function PixelLoader({ size = 'sm', className = '' }: PixelLoaderProps) {
  return (
    <span
      data-size={size}
      className={className ? `ui-pixel-loader ${className}` : 'ui-pixel-loader'}
      aria-hidden="true"
    >
      {CHEVRON_DELAYS.map((delay, index) => (
        <span
          key={index}
          className="ui-pixel-cell"
          style={{ animationDelay: `${delay}ms` }}
        />
      ))}
    </span>
  )
}
