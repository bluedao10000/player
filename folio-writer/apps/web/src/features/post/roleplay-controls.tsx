import { SourceText } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import type { ReactNode } from 'react'
import { Icon } from './icons'

export function Narration({ children }: { children: ReactNode }) {
  return <p><SourceText>{children}</SourceText></p>
}
export function Dialogue({ text }: { text: string }) {
  return <p className="standfirst"><SourceText>{text}</SourceText></p>
}
export function ChoiceButton({
  children,
  disabled,
  onClick,
}: {
  children: ReactNode
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button disabled={disabled} onClick={onClick}>
      {children}
      <Icon name="arrow" />
    </button>
  )
}
export function RoleplayComposer({
  options,
  ready,
  onChoose,
}: {
  options: readonly string[]
  ready: boolean
  onChoose: (index: number) => void
}) {
  const { t: copy } = useMessages()

  return (
    <>
      <h2>{copy('play.whatWillYouDo')}</h2>
      <div className="choices">
        {options.map((label, i) => (
          <ChoiceButton
            key={label}
            disabled={!ready}
            onClick={() => onChoose(i)}
          >
            <SourceText>{label}</SourceText>
          </ChoiceButton>
        ))}
      </div>
    </>
  )
}
