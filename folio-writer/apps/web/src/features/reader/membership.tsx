import { useMessages } from '../i18n/provider'
import { useEffect, useState } from 'react'
import { request, readerError, ReaderRequestError } from './account'

type PlanId = 'free' | 'plus' | 'pro'
type Plan = { id: PlanId; fen: number; credits: number }
type Order = {
  id: string
  plan: PlanId
  amount_fen: number
  status: 'paid' | 'closed' | 'pending' | 'refunded'
}
type CreditUsage = {
  id: string
  reason: 'exploration' | 'story_scene'
  microcredits: number
  recordedAt: string
}
type Summary = {
  enabled: boolean
  plan: PlanId
  periodEnd: string
  periodStart: string
  credits: number
  usedMicro: number
  plans: Plan[]
  orders: Order[]
  creditUsage?: CreditUsage[]
}
const names = { free: 'Free', plus: 'Plus', pro: 'Pro' }

function Chevron({ open }: { open: boolean }) {
  return (
    <svg
      className="me-chevron"
      data-open={open ? 'true' : undefined}
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function Membership({ readerId }: { readerId: string }) {
  const { t: copy, format } = useMessages()
  const amount = (fen: number) => format.currency(fen / 100, 'CNY')
  const creditTime = (value: string) => format.date(new Date(value), 'Asia/Shanghai', {
    dateStyle: 'short', timeStyle: 'short',
  })
  const states = {
    paid: copy('billing.paid'),
    closed: copy('billing.closed'),
    pending: copy('billing.awaitingPayment'),
    refunded: copy('billing.refunded'),
  }

  const [data, setData] = useState<Summary>()
  const [issue, setIssue] = useState('')
  const [selected, setSelected] = useState<Plan>()
  const [plansOpen, setPlansOpen] = useState(false)
  const [creditsOpen, setCreditsOpen] = useState(false)
  const [ordersOpen, setOrdersOpen] = useState(
    () =>
      typeof location !== 'undefined' &&
      new URLSearchParams(location.search).has('payment'),
  )
  const [busy, setBusy] = useState(false)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let revision = 0
    let checks = 0
    async function load() {

      clearTimeout(timer)
      const current = ++revision
      try {
        const next: Summary = await request('membership')
        if (!active || current !== revision) return
        setData(next)
        setIssue('')
        if (next.orders.some((o) => o.status === 'pending') && checks++ < 12)
          timer = setTimeout(load, 5000)
      } catch {
        if (active && current === revision) setIssue(copy('billing.membershipInformationCouldNotBeLoaded'))
      }
    }
    void load()
    window.addEventListener('focus', load)
    return () => {
      active = false
      clearTimeout(timer)
      window.removeEventListener('focus', load)
    }
  }, [readerId, retry])

  async function pay() {

    if (!selected || busy) return
    setBusy(true)
    setIssue('')
    try {
      const result = await request(
        'membership/checkout',
        { plan: selected.id, expectedFen: selected.fen },
        readerId,
      )
      const url = new URL(result.checkout_url)
      if (
        url.origin !== 'https://openapi.alipay.com' ||
        url.pathname !== '/gateway.do'
      )
        throw new Error(copy('billing.couldNotOpenAlipayTryAgain'))
      location.assign(url.href)
    } catch (e) {
      setIssue(e instanceof ReaderRequestError ? readerError(e, copy, 'billing.couldNotPlaceTheOrderTryAgain') : copy('billing.couldNotOpenAlipayTryAgain'))
      setBusy(false)
    }
  }

  const remaining = data
    ? Math.floor(Math.max(0, data.credits - data.usedMicro / 1000000))
    : 0
  const ratio =
    data && data.credits > 0
      ? Math.max(0, Math.min(100, Math.round((remaining / data.credits) * 100)))
      : 0

  return (
    <section className="me-card me-membership" aria-label={copy('billing.membershipBenefits')}>
      <div className="me-card-head">
        <h2>{copy('billing.membershipAndCredits')}</h2>
        {data && (
          <span
            data-plan={data.plan}
            className={
              data.plan === 'free'
                ? 'me-plan-badge'
                : 'me-plan-badge me-plan-badge-paid'
            }
          >
            {data.plan === 'free' ? 'Free' : names[data.plan] + copy('billing.membershipLeading')}
          </span>
        )}
      </div>

      {data && (
        <>
          <div className="me-credits">
            <div className="me-credits-row">
              <strong>{format.number(remaining)}</strong>
              <span>/ {format.number(data.credits)}{' '}{copy('billing.credits')}</span>
            </div>
            <div className="me-meter" aria-hidden="true">
              <span className="me-meter-fill" style={{ width: ratio + '%' }} />
            </div>
            <p className="me-credits-meta">{copy('billing.currentPeriodEnds')}{' '}
              {format.date(new Date(data.periodEnd), 'Asia/Shanghai')}
            </p>
          </div>

          <div className="me-drawers">
            <div className="me-drawer">
              <button
                type="button"
                className="me-expand-trigger"
                aria-expanded={creditsOpen}
                onClick={() => {
                  if (!creditsOpen) setRetry((r) => r + 1)
                  setCreditsOpen(!creditsOpen)
                }}
              >
                <span>{copy('billing.creditActivityThisPeriod')}</span>
                <Chevron open={creditsOpen} />
              </button>
              {creditsOpen && (
                <div className="me-drawer-body">
                  <p className="me-credits-meta">{copy('billing.eachCompletedAnswerOrStoryContinuationCosts1Credit')}</p>
                  <ul className="me-order-list">
                    {data.creditUsage?.map((entry) => (
                      <li key={entry.id}>
                        <span>
                          <b>{entry.reason === 'story_scene' ? copy('billing.storyContinuation') : copy('billing.aiStoryDiscussion')}</b>
                          {' · '}
                          {creditTime(entry.recordedAt)}
                        </span>
                        <span>−{format.number(entry.microcredits / 1000000)}</span>
                      </li>
                    ))}
                    <li>
                      <span>
                        <b>{copy('billing.creditsThisPeriod')}</b>
                        {' · '}
                        {creditTime(data.periodStart)}
                      </span>
                      <span>+{format.number(data.credits)}</span>
                    </li>
                  </ul>
                </div>
              )}
            </div>
            <div className="me-drawer">
              <button
                type="button"
                className="me-expand-trigger"
                aria-expanded={plansOpen}
                onClick={() => setPlansOpen((open) => !open)}
              >
                <span>
                  {data.plan === 'free' ? copy('billing.viewPlansAndUpgrades') : copy('billing.viewMembershipBenefits')}
                </span>
                <Chevron open={plansOpen} />
              </button>

              {plansOpen && (
                <div className="me-drawer-body">
                  <ul className="me-plan-cards">
                    {data.plans.map((p) => {
                      const isCurrent = p.id === data.plan
                      const isSelected = selected?.id === p.id
                      return (
                        <li
                          key={p.id}
                          className="me-plan-item"
                          data-plan={p.id}
                          data-selected={isSelected ? 'true' : undefined}
                        >
                          <div className="me-plan-copy">
                            <div>
                              <b>{names[p.id]}</b>
                              {isCurrent && (
                                <span className="me-current-tag">{copy('billing.current')}</span>
                              )}
                              {p.id === 'plus' && !isCurrent && (
                                <span className="me-recommended-tag">{copy('billing.recommended')}</span>
                              )}
                            </div>
                            <small>
                              {p.credits}{' '}{copy('billing.credits2')}{' '}
                              {p.id === 'free'
                                ? copy('billing.freeResetsMonthly')
                                : amount(p.fen) + copy('billing.30DaysLeading')}
                            </small>
                          </div>
                          {p.id !== 'free' &&
                            data.plan === 'free' &&
                            data.enabled && (
                              <button
                                className="me-pill-btn me-pill-accent"
                                type="button"
                                onClick={() => {
                                  setSelected(p)
                                  setIssue('')
                                }}
                              >{copy('billing.buy', { plan: names[p.id] })}
                              </button>
                            )}
                        </li>
                      )
                    })}
                  </ul>

                  {selected && data.plan === 'free' && (
                    <div className="me-checkout-box">
                      <p>
                        {names[selected.id]} · {selected.credits}{' '}{copy('billing.creditsFor30DaysPayOnceWithNoAutomatic')}</p>
                      <div className="me-checkout-actions">
                        <button
                          className="me-form-submit"
                          disabled={busy}
                          type="button"
                          onClick={() => void pay()}
                        >
                          {busy
                            ? copy('billing.openingAlipay')
                            : copy('billing.payWithAlipayTrailing') + amount(selected.fen)}
                        </button>
                        <button
                          className="me-text-btn"
                          type="button"
                          disabled={busy}
                          onClick={() => setSelected(undefined)}
                        >{copy('billing.cancel')}</button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>

            {data.orders.length > 0 && (
              <div className="me-drawer">
                <button
                  type="button"
                  className="me-expand-trigger"
                  aria-expanded={ordersOpen}
                  onClick={() => setOrdersOpen((open) => !open)}
                >
                  <span className="me-order-summary">{copy('billing.membershipOrders')}<span
                      className="me-order-state"
                      data-status={data.orders[0].status}
                    >
                      {states[data.orders[0].status]}
                    </span>
                  </span>
                  <Chevron open={ordersOpen} />
                </button>

                {ordersOpen && (
                  <div className="me-drawer-body">
                    <ul className="me-order-list">
                      {data.orders.map((o) => (
                        <li key={o.id}>
                          <span>
                            <b>{names[o.plan]}</b> · {amount(o.amount_fen)}
                          </span>
                          <span className="me-order-state" data-status={o.status}>
                            {states[o.status]}
                          </span>
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      className="me-text-btn"
                      onClick={() => setRetry((r) => r + 1)}
                    >{copy('billing.refreshPaymentStatus')}</button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {!data && !issue && (
        <p className="me-card-status" role="status">{copy('billing.loadingMembershipBenefits')}</p>
      )}
      {issue && (
        <div className="me-inline-error-row" role="alert">
          <span>{issue}</span>
          <button
            type="button"
            className="me-text-btn"
            onClick={() => setRetry((r) => r + 1)}
          >
            {data ? copy('billing.refresh') : copy('billing.retry')}
          </button>
        </div>
      )}
    </section>
  )
}
