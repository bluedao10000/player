import { useEffect, useState } from 'react'
import { request } from './account'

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
const states = {
  paid: '已付款',
  closed: '已关闭',
  pending: '待付款',
  refunded: '已退款',
}
const amount = (fen: number) =>
  '¥' + (fen / 100).toLocaleString('zh-CN', { maximumFractionDigits: 2 })
const creditTime = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'short',
  timeStyle: 'short',
  timeZone: 'Asia/Shanghai',
})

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
        if (active && current === revision) setIssue('会员信息暂时加载不出来。')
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
        throw new Error('支付宝支付页暂时打不开，请重试。')
      location.assign(url.href)
    } catch (e) {
      setIssue(e instanceof Error ? e.message : '下单失败，请重试。')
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
    <section id="membership" className="me-card me-membership" aria-label="会员权益">
      <div className="me-card-head">
        <h2>会员与积分</h2>
        {data && (
          <span
            data-plan={data.plan}
            className={
              data.plan === 'free'
                ? 'me-plan-badge'
                : 'me-plan-badge me-plan-badge-paid'
            }
          >
            {data.plan === 'free' ? 'Free' : names[data.plan] + ' 会员'}
          </span>
        )}
      </div>

      {data && (
        <>
          <div className="me-credits">
            <div className="me-credits-row">
              <strong>{remaining.toLocaleString('zh-CN')}</strong>
              <span>/ {data.credits.toLocaleString('zh-CN')} 积分</span>
            </div>
            <div className="me-meter" aria-hidden="true">
              <span className="me-meter-fill" style={{ width: ratio + '%' }} />
            </div>
            <p className="me-credits-meta">
              本期可用至{' '}
              {new Date(data.periodEnd).toLocaleDateString('zh-CN', {
                timeZone: 'Asia/Shanghai',
              })}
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
                <span>本期积分明细</span>
                <Chevron open={creditsOpen} />
              </button>
              {creditsOpen && (
                <div className="me-drawer-body">
                  <p className="me-credits-meta">每次成功生成的问答或续写消耗 1 积分。</p>
                  <ul className="me-order-list">
                    {data.creditUsage?.map((entry) => (
                      <li key={entry.id}>
                        <span>
                          <b>{entry.reason === 'story_scene' ? '剧情续写' : 'AI 剧情问答'}</b>
                          {' · '}
                          {creditTime.format(new Date(entry.recordedAt))}
                        </span>
                        <span>−{(entry.microcredits / 1000000).toLocaleString('zh-CN')}</span>
                      </li>
                    ))}
                    <li>
                      <span>
                        <b>本期额度</b>
                        {' · '}
                        {creditTime.format(new Date(data.periodStart))}
                      </span>
                      <span>+{data.credits.toLocaleString('zh-CN')}</span>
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
                  {data.plan === 'free' ? '查看套餐与升级' : '查看会员权益'}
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
                                <span className="me-current-tag">当前</span>
                              )}
                              {p.id === 'plus' && !isCurrent && (
                                <span className="me-recommended-tag">推荐</span>
                              )}
                            </div>
                            <small>
                              {p.credits} 积分 ·{' '}
                              {p.id === 'free'
                                ? '免费 · 每月重置'
                                : amount(p.fen) + ' / 30 天'}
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
                              >
                                购买 {names[p.id]}
                              </button>
                            )}
                        </li>
                      )
                    })}
                  </ul>

                  {selected && data.plan === 'free' && (
                    <div className="me-checkout-box">
                      <p>
                        {names[selected.id]} · {selected.credits} 积分，有效期 30
                        天。单次付款，到期不自动续费。
                      </p>
                      <div className="me-checkout-actions">
                        <button
                          className="me-form-submit"
                          disabled={busy}
                          type="button"
                          onClick={() => void pay()}
                        >
                          {busy
                            ? '正在前往支付宝…'
                            : '去支付宝支付 ' + amount(selected.fen)}
                        </button>
                        <button
                          className="me-text-btn"
                          type="button"
                          disabled={busy}
                          onClick={() => setSelected(undefined)}
                        >
                          取消
                        </button>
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
                  <span className="me-order-summary">
                    会员订单
                    <span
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
                    >
                      刷新到账状态
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}

      {!data && !issue && (
        <p className="me-card-status" role="status">
          正在加载会员权益…
        </p>
      )}
      {issue && (
        <div className="me-inline-error-row" role="alert">
          <span>{issue}</span>
          <button
            type="button"
            className="me-text-btn"
            onClick={() => setRetry((r) => r + 1)}
          >
            {data ? '刷新' : '重试'}
          </button>
        </div>
      )}
    </section>
  )
}
