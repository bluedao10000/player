import { useMessages } from '../../features/i18n/provider'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { SegmentedControl } from '../atoms/SegmentedControl'
import { GlideMenu } from './GlideMenu'

export type TopicDockItem<T = unknown> = {
  id: string
  label: string
  icon?: ReactNode
  payload: T
}

export type TopicDockGroup<T = unknown> = {
  id: string
  hint?: string
  title: string
  items: TopicDockItem<T>[]
}

export type TopicDockProps<T = unknown> = {
  groups: TopicDockGroup<T>[]
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (item: TopicDockItem<T>) => void
  disabled?: boolean
  showStrip?: boolean
  stripCount?: number
  moreLabel?: string
  stripAriaLabel?: string
  popoverAriaLabel?: string
  resetKey?: string
  className?: string
}

/** Floating topic recommendation strip + anchored category popover with sliding SegmentedControl & GlideMenu. */
export function TopicDock<T = unknown>({
  groups,
  open,
  onOpenChange,
  onSelect,
  disabled = false,
  showStrip = true,
  stripCount = 3,
  moreLabel: providedMoreLabel,
  stripAriaLabel: providedStripAriaLabel,
  popoverAriaLabel: providedPopoverAriaLabel,
  resetKey,
  className = '',
}: TopicDockProps<T>) {
  const { t: copy } = useMessages()
  const moreLabel = providedMoreLabel ?? copy('topics.moreTopics')
  const stripAriaLabel = providedStripAriaLabel ?? copy('topics.suggestedTopics')
  const popoverAriaLabel = providedPopoverAriaLabel ?? copy('topics.pickATopic')

  const dockRef = useRef<HTMLDivElement>(null)
  const [stripOffset, setStripOffset] = useState(0)
  const [activeGroupId, setActiveGroupId] = useState<string>(groups[0]?.id ?? '')

  useEffect(() => {
    setStripOffset(0)
    setActiveGroupId(groups[0]?.id ?? '')
  }, [resetKey])

  useEffect(() => {
    if (!groups.some(group => group.id === activeGroupId) && groups[0]) {
      setActiveGroupId(groups[0].id)
    }
  }, [groups, activeGroupId])

  useEffect(() => {
    if (!open) return
    function onPointerDown(event: PointerEvent) {
      const target = event.target as Node | null
      if (!target) return
      // Allow clicking toggle buttons outside the dock (e.g. composer trigger) to handle their own toggle.
      if (target instanceof Element && target.closest('[data-topic-dock-trigger]')) return
      if (dockRef.current && !dockRef.current.contains(target)) onOpenChange(false)
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') onOpenChange(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, onOpenChange])

  const allItems = groups.flatMap(group => group.items)
  if (!allItems.length) return null

  const quickItems = Array.from(
    { length: Math.min(stripCount, allItems.length) },
    (_, i) => allItems[(stripOffset + i) % allItems.length],
  )
  const activeGroup = groups.find(group => group.id === activeGroupId) ?? groups[0]
  const tabOptions = groups.map(group => ({ value: group.id, label: group.title }))

  return (
    <div ref={dockRef} className={className ? `ui-topic-dock ${className}` : 'ui-topic-dock'}>
      {open && activeGroup && (
        <div className="ui-topic-popover" role="dialog" aria-label={popoverAriaLabel}>
          <div className="ui-topic-pop-head">
            <SegmentedControl
              options={tabOptions}
              value={activeGroup.id}
              onChange={setActiveGroupId}
              ariaLabel={copy('topics.topicCategories')}
            />
            <button
              type="button"
              className="ui-topic-close"
              aria-label={copy('topics.hideTopics')}
              onClick={() => onOpenChange(false)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true">
                <path d="M18 6L6 18M6 6l12 12" />
              </svg>
            </button>
          </div>
          {activeGroup.hint && <small className="wc-topic-hint">{activeGroup.hint}</small>}
          <GlideMenu className="ui-topic-pop-list">
            {activeGroup.items.map((item, idx) => (
              <button
                key={item.id}
                type="button"
                data-menu-row
                className="ui-topic-pop-row"
                disabled={disabled}
                style={{ animationDelay: `${idx * 45}ms` }}
                onClick={() => {
                  onOpenChange(false)
                  onSelect(item)
                }}
              >
                {item.icon}
                <span>{item.label}</span>
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M7 17L17 7M8 7h9v9" />
                </svg>
              </button>
            ))}
          </GlideMenu>
        </div>
      )}

      {showStrip && <div className="ui-topic-strip" aria-label={stripAriaLabel}>
        <div className="ui-topic-pills">
          {quickItems.map((item, idx) => (
            <button
              key={item.id}
              type="button"
              className="ui-topic-chip"
              disabled={disabled}
              style={{ animationDelay: `${idx * 55}ms` }}
              onClick={() => {
                onOpenChange(false)
                onSelect(item)
              }}
            >
              {item.icon}
              <span>{item.label}</span>
            </button>
          ))}
        </div>
        <div className="ui-topic-strip-actions">
          {allItems.length > stripCount && (
            <button
              type="button"
              className="ui-topic-util"
              aria-label={copy('topics.showMoreTopics')}
              title={copy('topics.showMoreTopics')}
              onClick={() => setStripOffset(n => (n + stripCount) % allItems.length)}
            >
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M21 12a9 9 0 1 1-2.64-6.36M21 3v6h-6" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="ui-topic-more"
            aria-expanded={open}
            onClick={() => onOpenChange(!open)}
          >
            <span>{moreLabel}</span>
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
              <path d="M6 15l6-6 6 6" />
            </svg>
          </button>
        </div>
      </div>}
    </div>
  )
}
