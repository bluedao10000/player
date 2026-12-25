import { useMessages } from '../../features/i18n/provider'
import { useEffect, useRef, useState } from 'react'

export type CopyButtonProps = {
  text: string
  label?: string
  copiedLabel?: string
  className?: string
}

/** Tactile clipboard button with check-morph confirmation, modeled on Beautiful UI StreamingText. */
export function CopyButton({
  text,
  label: providedLabel,
  copiedLabel: providedCopiedLabel,
  className = '',
}: CopyButtonProps) {
  const { t: copy } = useMessages()
  const label = providedLabel ?? copy('copy.copyContent')
  const copiedLabel = providedCopiedLabel ?? copy('copy.copied')

  const [copied, setCopied] = useState(false)
  const timerRef = useRef<number | undefined>(undefined)

  useEffect(() => () => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
  }, [])

  function handleCopy() {
    if (!text || typeof navigator === 'undefined' || !navigator.clipboard) return
    navigator.clipboard.writeText(text).then(() => {
      setCopied(true)
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
      timerRef.current = window.setTimeout(() => setCopied(false), 1600)
    }).catch(() => { /* clipboard unavailable */ })
  }

  return (
    <button
      type="button"
      className={className ? `ui-copy-btn ${className}` : 'ui-copy-btn'}
      data-copied={copied ? 'true' : 'false'}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={handleCopy}
    >
      {copied ? (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M20 6L9 17l-5-5" />
        </svg>
      ) : (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <rect x="9" y="9" width="12" height="12" rx="2.5" />
          <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
        </svg>
      )}
    </button>
  )
}
