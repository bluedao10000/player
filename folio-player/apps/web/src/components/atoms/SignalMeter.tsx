export type SignalMeterProps = {
  bars: 1 | 2 | 3
  tone?: 'amber' | 'green' | 'neutral'
  className?: string
}

/** 3-bar confidence / protection signal meter modeled on Beautiful UI RecommendationCard. */
export function SignalMeter({
  bars,
  tone = 'green',
  className = '',
}: SignalMeterProps) {
  return (
    <span
      data-tone={tone}
      className={className ? `ui-signal-meter ${className}` : 'ui-signal-meter'}
      aria-hidden="true"
    >
      {[0, 1, 2].map(index => (
        <span
          key={index}
          className="ui-signal-bar"
          data-on={index < bars ? 'true' : 'false'}
        />
      ))}
    </span>
  )
}
