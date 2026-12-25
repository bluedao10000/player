import { useMessages } from '../i18n/provider'
import type { CreditUsage } from './web3-contract'

type CreditPeriod = {
  credits: number
  usedMicro: number
  periodStart: string
  periodEnd: string
  creditUsage?: CreditUsage[]
}

export function CreditBalance({ period, timezone = 'Asia/Shanghai', showStart = false }: {
  period: CreditPeriod
  timezone?: string
  showStart?: boolean
}) {
  const { t, format } = useMessages()
  const remaining = Math.floor(Math.max(0, period.credits - period.usedMicro / 1000000))
  const ratio = period.credits > 0 ? Math.min(100, Math.round(remaining / period.credits * 100)) : 0
  const date = (value: string) => format.date(new Date(value), timezone)
  return <div className="me-credits">
    <div className="me-credits-row">
      <strong>{format.number(remaining)}</strong>
      <span>/ {format.number(period.credits)} {t('billing.credits')}</span>
    </div>
    <div className="me-meter" aria-hidden="true">
      <span className="me-meter-fill" style={{ width: ratio + '%' }} />
    </div>
    <p className="me-credits-meta">{showStart ? date(period.periodStart) + ' – ' : t('billing.currentPeriodEnds') + ' '}
      {date(period.periodEnd)}{timezone === 'UTC' && ' UTC'}
    </p>
  </div>
}

export function CreditActivity({ period, timezone = 'Asia/Shanghai' }: { period: CreditPeriod; timezone?: string }) {
  const { t, format } = useMessages()
  const at = (date: string) => format.date(new Date(date), timezone, { dateStyle: 'short', timeStyle: 'short' })
  return <>
    <p className="me-credits-meta">{t('billing.eachCompletedAnswerOrStoryContinuationCosts1Credit')}</p>
    <ul className="me-order-list">
      {period.creditUsage?.map(entry => <li key={entry.id}>
        <span>
          <b>{t(entry.reason === 'story_scene' ? 'billing.storyContinuation' : 'billing.aiStoryDiscussion')}</b>
          {' · '}{at(entry.recordedAt)}
        </span>
        <span>−{format.number(entry.microcredits / 1000000)}</span>
      </li>)}
      <li>
        <span><b>{t('billing.creditsThisPeriod')}</b>{' · '}{at(period.periodStart)}</span>
        <span>+{format.number(period.credits)}</span>
      </li>
    </ul>
  </>
}
