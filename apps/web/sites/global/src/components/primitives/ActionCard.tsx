import { useMessages } from '../../features/i18n/provider'
import { useState, type ReactNode } from 'react'
import { Button } from '../atoms/Button'
import { SignalMeter } from '../atoms/SignalMeter'
import { Collapsible } from './Collapsible'
import { GlideMenu } from './GlideMenu'

export type ActionAlternative = {
  id: string
  label: string
  hint?: string
  bars?: 1 | 2 | 3
  tone?: 'amber' | 'green' | 'neutral'
  disabled?: boolean
  onSelect: () => void
}

export type ActionCardProps = {
  title: string
  body: ReactNode
  statusLabel: string
  statusBars?: 1 | 2 | 3
  statusTone?: 'amber' | 'green' | 'neutral'
  primaryLabel: string
  acceptedLabel?: string
  primaryDisabled?: boolean
  onPrimary: () => void
  alternativesLabel?: string
  alternatives?: ActionAlternative[]
  mode?: string
  className?: string
}

/** Elevated recommendation / decision card with collapsible GlideMenu alternatives, modeled on Beautiful UI RecommendationCard. */
export function ActionCard({
  title,
  body,
  statusLabel,
  statusBars = 3,
  statusTone = 'green',
  primaryLabel,
  acceptedLabel: providedAcceptedLabel,
  primaryDisabled = false,
  onPrimary,
  alternativesLabel: providedAlternativesLabel,
  alternatives = [],
  mode,
  className = '',
}: ActionCardProps) {
  const { t: copy } = useMessages()
  const acceptedLabel = providedAcceptedLabel ?? copy('actions.applied')
  const alternativesLabel = providedAlternativesLabel ?? copy('actions.otherOptions')

  const [drawerOpen, setDrawerOpen] = useState(false)
  const [accepted, setAccepted] = useState(false)

  function handlePrimary() {
    if (primaryDisabled) return
    setAccepted(true)
    setDrawerOpen(false)
    onPrimary()
  }

  return (
    <div
      className={className ? `ui-action-card ${className}` : 'ui-action-card'}
      role="status"
      data-mode={mode}
    >
      <div className="ui-action-body">
        <div className="ui-action-title">{title}</div>
        <p className="ui-action-copy">{body}</p>
      </div>

      {alternatives.length > 0 && (
        <Collapsible open={drawerOpen}>
          <div className="ui-action-drawer-list">
            <p className="ui-action-drawer-label">{alternativesLabel}</p>
            <GlideMenu className="ui-action-drawer-rows">
              {alternatives.map(item => (
                <button
                  key={item.id}
                  type="button"
                  data-menu-row
                  className="ui-action-option"
                  disabled={item.disabled}
                  onClick={() => {
                    setDrawerOpen(false)
                    item.onSelect()
                  }}
                >
                  <SignalMeter bars={item.bars ?? 2} tone={item.tone ?? 'neutral'} />
                  <span className="ui-action-option-main">{item.label}</span>
                  {item.hint && <span className="ui-action-option-sub">{item.hint}</span>}
                </button>
              ))}
            </GlideMenu>
          </div>
        </Collapsible>
      )}

      <div className="ui-action-footer">
        <span className="ui-action-status">
          <SignalMeter bars={statusBars} tone={statusTone} />
          <span>{statusLabel}</span>
        </span>
        <span className="ui-action-buttons">
          {alternatives.length > 0 && (
            <Button
              variant="secondary"
              size="sm"
              aria-expanded={drawerOpen}
              onClick={() => setDrawerOpen(open => !open)}
            >
              {alternativesLabel}
            </Button>
          )}
          <Button
            variant={accepted ? 'success' : 'accent'}
            size="sm"
            disabled={primaryDisabled}
            onClick={handlePrimary}
          >
            {accepted ? acceptedLabel : primaryLabel}
          </Button>
        </span>
      </div>
    </div>
  )
}
