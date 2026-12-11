import { SourceText } from '../../features/global/reader-view'
import { useMessages } from '../../features/i18n/provider'
import { useState, type ReactNode } from 'react'
import { CopyButton } from '../atoms/CopyButton'
import { Collapsible } from './Collapsible'
import { GlideMenu } from './GlideMenu'

export type SourceDrawerItem = {
  id: string
  badge: string
  title: string
  excerpt?: string
  localizedExcerpt?: ReactNode
  href?: string
  target?: string
  rel?: string
}

export type AnswerActionBarProps = {
  copyText?: string
  sourcesLabel?: string
  sources?: SourceDrawerItem[]
  trailingAction?: ReactNode
  trailingIcon?: ReactNode
  className?: string
}

/** Unified response footer (copy + stacked-dot expandable sources + inspector slot) modeled on Beautiful UI StreamingText. */
export function AnswerActionBar({
  copyText,
  sourcesLabel,
  sources = [],
  trailingAction,
  trailingIcon,
  className = '',
}: AnswerActionBarProps) {
  const { t: copy } = useMessages()

  const [open, setOpen] = useState(false)

  if (!copyText && !sources.length && !trailingAction) return null

  return (
    <div className={className ? `ui-answer-foot ${className}` : 'ui-answer-foot'}>
      <div className="ui-answer-bar">
        {copyText && <CopyButton text={copyText} label={copy('answer.copyAnswer')} copiedLabel={copy('answer.answerCopied')} />}

        {sources.length > 0 && (
          <button
            type="button"
            className="ui-sources-pill"
            aria-expanded={open}
            onClick={() => setOpen(v => !v)}
          >
            <span className="ui-sources-dots" aria-hidden="true">
              {sources.slice(0, 3).map((item, i) => (
                <span key={item.id} className="ui-sources-dot" data-tone={i % 3} />
              ))}
            </span>
            <span>{sourcesLabel ?? copy('answer.evidenceCount', { count: sources.length })}</span>
            <svg
              className="ui-chevron"
              data-open={open ? 'true' : 'false'}
              width="12"
              height="12"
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
        )}

        {trailingAction}
      </div>

      {sources.length > 0 && (
        <Collapsible open={open}>
          <GlideMenu className="ui-sources-box">
            {sources.map((item, i) => (
              <a
                key={item.id}
                data-menu-row
                className="ui-source-row"
                href={item.href}
                target={item.target}
                rel={item.rel}
              >
                <span className="ui-source-badge" data-tone={i % 3}>
                  {item.badge}
                </span>
                <span className="ui-source-main">
                  <strong><SourceText>{item.title}</SourceText></strong>
                  {item.excerpt && <span className="ui-source-text">{open && item.localizedExcerpt ? item.localizedExcerpt : <SourceText>{item.excerpt}</SourceText>}</span>}
                </span>
                {trailingIcon ?? (
                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M7 17L17 7M8 7h9v9" />
                  </svg>
                )}
              </a>
            ))}
          </GlideMenu>
        </Collapsible>
      )}
    </div>
  )
}
