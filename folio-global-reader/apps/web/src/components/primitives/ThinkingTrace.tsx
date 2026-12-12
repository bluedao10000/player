import { useMessages } from '../../features/i18n/provider'
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Chip } from '../atoms/Chip'
import { PixelLoader } from '../atoms/PixelLoader'
import { ShimmerText } from '../atoms/ShimmerText'
import { useElapsedSeconds } from '../atoms/useElapsedSeconds'
import { Collapsible } from './Collapsible'

export type TraceStepItem = {
  key: string | number
  title: string
  titleContent?: React.ReactNode
  detailContent?: React.ReactNode
  detail: string
  kind?: 'local' | 'web' | 'warn'
  active?: boolean
  failed?: boolean
}

export type TraceWebLink = {
  id: string
  title: string
  href: string
  host?: string
}

export type TraceNote = {
  key: string
  text: string
  tone?: 'default' | 'cited'
}

export type ThinkingTraceProps = {
  empty?: boolean
  running: boolean
  liveLabel: string
  onSettled?: (seconds: number) => void
  runningTag?: string
  summaryParts: string[]
  steps: TraceStepItem[]
  webLinks?: TraceWebLink[]
  emptyRunningText?: string
  notes?: TraceNote[]
  className?: string
}

const useIsomorphicLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect

function SparkleIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M12 2l2.4 7.2L22 12l-7.6 2.8L12 22l-2.4-7.2L2 12l7.6-2.8z" />
    </svg>
  )
}

function StepBadge({ active, web, failed }: { active: boolean; web: boolean; failed: boolean }) {
  if (active) {
    return <span className="ui-trace-step-spinner" aria-hidden="true" />
  }
  if (web) {
    return (
      <span className="ui-trace-step-globe" aria-hidden="true">
        <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
          <circle cx="12" cy="12" r="9" />
          <path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </svg>
      </span>
    )
  }
  if (failed) {
    return (
      <svg className="ui-trace-step-warn" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true">
        <path d="M18 6L6 18M6 6l12 12" />
      </svg>
    )
  }
  return (
    <svg className="ui-trace-step-check" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M20 6L9 17l-5-5" />
    </svg>
  )
}

/** Animated AI thinking & verification trace modeled on Beautiful UI ThinkingState & ToolChips. */
export function ThinkingTrace({
  empty = false,
  running,
  liveLabel,
  runningTag,
  onSettled,
  summaryParts,
  steps,
  webLinks = [],
  emptyRunningText: providedEmptyRunningText,
  notes = [],
  className = '',
}: ThinkingTraceProps) {
  const { t: copy } = useMessages()
  const emptyRunningText = providedEmptyRunningText ?? copy('trace.findingTheRelevantPartOfTheStory')

  const [manualExpanded, setManualExpanded] = useState<boolean | null>(null)
  const [autoExpanded, setAutoExpanded] = useState(running)
  const wasRunning = useRef(running)
  const traceRef = useRef<HTMLDivElement>(null)
  const [lineHeight, setLineHeight] = useState(0)
  const { elapsed, settledSeconds } = useElapsedSeconds(running)

  useEffect(() => {
    if (running) {
      wasRunning.current = true
      setAutoExpanded(true)
      return
    }
    if (wasRunning.current) {
      wasRunning.current = false
      setManualExpanded(null)
      const settle = window.setTimeout(() => setAutoExpanded(false), 460)
      return () => window.clearTimeout(settle)
    }
    setAutoExpanded(false)
  }, [running])

  const reportDuration = useEffectEvent((seconds: number) => onSettled?.(seconds))
  useEffect(() => {
    if (settledSeconds !== null) reportDuration(settledSeconds)
  }, [settledSeconds])

  const expanded = manualExpanded ?? autoExpanded

  useIsomorphicLayoutEffect(() => {
    if (traceRef.current) {
      setLineHeight(traceRef.current.offsetHeight)
    }
  }, [expanded, steps.length, running, webLinks.length, notes.length])

  if (empty) return running ? <span role="status">{liveLabel}</span> : null

  const doneSummary = settledSeconds !== null
    ? [...summaryParts, `${settledSeconds.toFixed(1)}s`].join(' · ')
    : summaryParts.join(' · ')

  return (
    <div
      className={className ? `ui-trace ${className}` : 'ui-trace'}
      data-running={running ? 'true' : 'false'}
    >
      <button
        type="button"
        className="ui-trace-trigger"
        aria-expanded={expanded}
        onClick={() => setManualExpanded(current => !(current ?? autoExpanded))}
      >
        <span className="ui-trace-icon" data-running={running ? 'true' : 'false'}>
          {running ? <PixelLoader /> : <SparkleIcon />}
        </span>

        <span role="status" className="ui-trace-status">
          {running ? (
            <>
              <ShimmerText>{liveLabel}</ShimmerText>
              {runningTag && <span className="ui-trace-meta-tag">{runningTag}</span>}
              {elapsed >= 0.2 && <span aria-hidden="true" className="ui-trace-elapsed">{elapsed.toFixed(1)}s</span>}
            </>
          ) : (
            <span className="ui-trace-done-label">{doneSummary}</span>
          )}
        </span>

        <svg
          className="ui-trace-chevron"
          data-open={expanded ? 'true' : 'false'}
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>

      <Collapsible open={expanded}>
        <div className="ui-trace-wrap">
          <span
            aria-hidden="true"
            className="ui-trace-rail"
            style={lineHeight ? { height: Math.max(0, lineHeight - 6), bottom: 'auto' } : undefined}
          />
          <div ref={traceRef} className="ui-trace-body">
            {steps.length > 0 ? (
              <ol className="ui-trace-steps">
                {steps.map((step, index) => {
                  const isActive = Boolean(step.active)
                  const chipTone = step.kind === 'web' ? 'web' : step.kind === 'warn' ? 'amber' : 'neutral'
                  return (
                    <li
                      key={step.key}
                      className="ui-trace-step"
                      data-active={isActive ? 'true' : 'false'}
                      style={{ animationDelay: `${Math.min(index, 6) * 70}ms` }}
                    >
                      <StepBadge active={isActive} web={step.kind === 'web'} failed={Boolean(step.failed)} />
                      <span className="ui-trace-step-body">
                        <strong>{step.titleContent ?? step.title}</strong>
                        <Chip tone={chipTone}>{step.detailContent ?? step.detail}</Chip>
                      </span>
                    </li>
                  )
                })}
              </ol>
            ) : running ? (
              <p className="ui-trace-note">{emptyRunningText}</p>
            ) : null}

            {webLinks.length > 0 && (
              <div className="ui-trace-web-list">
                {webLinks.map((link, index) => (
                  <a
                    key={link.id}
                    href={link.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="ui-trace-web-row"
                    style={{ animationDelay: `${index * 75}ms` }}
                  >
                    <span className="ui-trace-web-dot" data-tone={index % 3} aria-hidden="true">
                      <svg width="9" height="9" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4">
                        <circle cx="12" cy="12" r="9" />
                        <path d="M3.5 12h17M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
                      </svg>
                    </span>
                    <span className="ui-trace-web-title">{link.title}</span>
                    {link.host && <span className="ui-trace-web-host">{link.host}</span>}
                  </a>
                ))}
              </div>
            )}

            {notes.map(note => (
              <p key={note.key} className="ui-trace-note" data-tone={note.tone}>
                {note.text}
              </p>
            ))}
          </div>
        </div>
      </Collapsible>
    </div>
  )
}
