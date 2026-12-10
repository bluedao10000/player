import { FieldText } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import type { ReactNode } from 'react'
import { Icon } from './icons'

export function Narration({ children, owner, index }: { children: ReactNode; owner?: unknown; index: number }) {
  return <p><FieldText owner={owner} field={"replies/" + index}>{children}</FieldText></p>
}
export function Dialogue({ text, owner }: { text: string; owner?: unknown }) {
  return <p className="standfirst"><FieldText owner={owner} field="scene">{text}</FieldText></p>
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
  owner,
  options,
  ready,
  onChoose,
}: {
  owner?: unknown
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
            key={i}
            disabled={!ready}
            onClick={() => onChoose(i)}
          >
            <FieldText owner={owner} field={"options/" + i}>{label}</FieldText>
          </ChoiceButton>
        ))}
      </div>
    </>
  )
}
