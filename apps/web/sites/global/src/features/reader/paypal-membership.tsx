import { useEffect, useRef, useState } from 'react'
import { useMessages, useReaderView } from '../i18n/provider'
import type { PlainMessageKey } from '../i18n/schema'
import { ReaderRequestError, refresh, request } from './account'
import { clearPayPalReturn, payPalReturn, payPalReturnCaptures } from './paypal-return'
import { payPalApproval, payPalCapture, payPalHistory, type PayPalOffer, type PayPalOrder } from './web3-contract'

type Notice = {
  key: PlainMessageKey
  retryToken?: string
  error?: boolean
} | { key: 'paypal.scheduled'; startsAt: string }

function purchaseError(error: unknown, fallback: PlainMessageKey): PlainMessageKey {
  if (!(error instanceof ReaderRequestError)) return fallback
  if (error.status === 401) return 'billing.authRequired'
  switch (error.code) {
    case 'payment_unavailable': return 'paypal.error.unavailable'
    case 'paypal_not_approved': return 'paypal.error.notApproved'
    case 'paypal_declined': return 'paypal.error.declined'
    case 'paypal_refunded': return 'paypal.error.refunded'
    default: return fallback
  }
}

async function capture(reader: string, token: string) {
  const order = payPalCapture(await request('paypal/orders/' + token + '/capture', {}, reader), token)
  if (!order) throw new Error('Invalid PayPal capture response')
  return order
}

export function PayPalMembership({ readerId, offers, revision, reload }: {
  readerId: string
  offers?: PayPalOffer[]
  revision: number
  reload: () => void
}) {
  const { t, format } = useMessages()
  const { locale } = useReaderView()
  const [orders, setOrders] = useState<PayPalOrder[]>([])
  const [notice, setNotice] = useState<Notice>()
  const [creating, setCreating] = useState(false)
  const [retry, setRetry] = useState(0)
  const [historyRevision, setHistoryRevision] = useState(0)
  const active = useRef(false)
  const inFlight = useRef(false)
  const requestIds = useRef(new Map<string, string>())
  const captures = useRef<ReturnType<typeof payPalReturnCaptures<PayPalOrder>>>(null)
  captures.current ??= payPalReturnCaptures(capture)
  const environment = offers?.[0]?.environment
  const visibleOrders = orders.filter(order => !environment || order.environment === environment)
  const at = (date: string) => format.date(new Date(date), 'UTC', { dateStyle: 'short', timeStyle: 'short' }) + ' UTC'
  const price = (minor: number) => format.currency(minor / 100, 'USD') + ' USD'

  useEffect(() => {
    active.current = true
    function restore(event: PageTransitionEvent) {
      if (!event.persisted) return
      inFlight.current = false
      setCreating(false)
      setNotice(previous => previous?.key === 'paypal.creating' ? undefined : previous)
    }
    window.addEventListener('pageshow', restore)
    return () => {
      active.current = false
      window.removeEventListener('pageshow', restore)
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    void request('paypal/orders', undefined, readerId, false, abort.signal).then(value => {
      const recent = payPalHistory(value)
      if (recent && !abort.signal.aborted) setOrders(recent)
    }).catch(() => {})
    return () => abort.abort()
  }, [readerId, historyRevision, revision])

  function finish(order: PayPalOrder) {
    const url = new URL(window.location.href)
    const result = payPalReturn(url)
    if (result?.type === 'return' && result.token === order.orderId) clearPayPalReturn(url, window.history)
    const startsAt = order.startsAt
    const scheduled = startsAt && Date.parse(startsAt) > Date.now()
    setNotice(scheduled ? { key: 'paypal.scheduled', startsAt } : { key: 'paypal.active' })
    reload()
    void refresh()
  }

  useEffect(() => {
    const url = new URL(window.location.href)
    const result = payPalReturn(url)
    if (!result) return
    if (result.type !== 'return') {
      clearPayPalReturn(url, window.history)
      setNotice(result.type === 'cancel' ? { key: 'paypal.cancelled' } : { key: 'paypal.error.invalidReturn', error: true })
      return
    }
    const { token } = result
    const client = captures.current!
    setNotice({ key: 'paypal.confirming' })
    return client.subscribe(readerId, token, order => {
      if (order.status === 'pending') {
        setNotice({ key: 'paypal.pending', retryToken: token })
        setHistoryRevision(value => value + 1)
      } else {
        finish(order)
        client.forget(readerId, token)
      }
    }, error => {
      const key = purchaseError(error, 'paypal.error.capture')
      const retryable = !(error instanceof ReaderRequestError) || error.status >= 500 || error.status === 429 ||
        error.code === 'paypal_not_approved'
      if (!retryable) {
        clearPayPalReturn(new URL(window.location.href), window.history)
        client.forget(readerId, token)
      }
      setNotice({ key, retryToken: retryable ? token : undefined, error: true })
    })
  }, [readerId, reload, retry])

  useEffect(() => {
    if (!notice || !('retryToken' in notice) || !notice.retryToken) return
    const order = visibleOrders.find(row => row.orderId === notice.retryToken)
    if (order?.status === 'paid') {
      finish(order)
      captures.current?.forget(readerId, notice.retryToken)
    } else if (order && ['refunded', 'failed', 'cancelled'].includes(order.status)) {
      clearPayPalReturn(new URL(window.location.href), window.history)
      captures.current?.forget(readerId, notice.retryToken)
      setNotice({
        key: order.status === 'refunded' ? 'paypal.error.refunded'
          : order.status === 'cancelled' ? 'paypal.status.cancelled' : 'paypal.status.failed',
        error: true,
      })
    }
  }, [orders, environment, notice])

  async function create(offer: PayPalOffer) {
    if (inFlight.current || notice?.key === 'paypal.confirming') return
    inFlight.current = true
    setCreating(true)
    setNotice({ key: 'paypal.creating' })
    const scope = [readerId, offer.environment, offer.plan, locale].join(':')
    try {
      const id = requestIds.current.get(scope) ?? crypto.randomUUID()
      requestIds.current.set(scope, id)
      const result: unknown = await request('paypal/orders', { request_id: id, plan: offer.plan, locale }, readerId)
      const approval = await payPalApproval(result, offer.environment)
      if (!approval) throw new Error('Invalid PayPal approval URL')
      if (active.current) {
        window.location.assign(approval)
        requestIds.current.delete(scope)
      }
    } catch (error) {
      if (error instanceof ReaderRequestError && (error.code === 'order_finalized' || error.code === 'request_conflict')) {
        requestIds.current.delete(scope)
      }
      inFlight.current = false
      if (active.current) {
        setCreating(false)
        setNotice({ key: purchaseError(error, 'paypal.error.create'), error: true })
      }
    }
  }

  function retryCapture(token: string) {
    const result = payPalReturn(new URL(window.location.href))
    if (result?.type !== 'return' || result.token !== token) return
    captures.current?.forget(readerId, token)
    setNotice({ key: 'paypal.confirming' })
    setRetry(value => value + 1)
  }

  if (!offers?.length && !visibleOrders.length && !notice) return null
  return <section className="paypal-membership" aria-label={t('paypal.title')}>
    {!!offers?.length && <>
      <h3>{t('paypal.title')}</h3>
      <p>{t('paypal.oneTime')} {environment === 'sandbox' && <span className="me-plan-badge">{t('paypal.sandbox')}</span>}</p>
      <ul className="me-plan-cards">
        {offers.map(offer => <li key={offer.plan} className="me-plan-item" data-plan={offer.plan}>
          <div className="me-plan-copy">
            <b>{t(`paypal.pass.${offer.plan}`)}</b>
            <small>{price(offer.amountMinor)}</small>
            <small>{format.number(offer.credits)} {t('billing.credits')} · {t('paypal.duration')}</small>
          </div>
          <button type="button" className="me-pill-btn" disabled={creating || notice?.key === 'paypal.confirming'}
            onClick={() => void create(offer)}>{t('paypal.pay')}</button>
        </li>)}
      </ul>
    </>}
    {notice && <div className={'error' in notice && notice.error ? 'reader-alert' : undefined}>
      <p role={'error' in notice && notice.error ? 'alert' : 'status'}>
        {notice.key === 'paypal.scheduled' ? t(notice.key, { date: at(notice.startsAt) }) : t(notice.key)}
      </p>
      {'retryToken' in notice && notice.retryToken && <button type="button" className="me-pill-btn"
        onClick={() => retryCapture(notice.retryToken!)}>{t('paypal.retry')}</button>}
    </div>}
    {(visibleOrders.length > 0 || !!offers?.length) && <details className="me-drawer" open>
      <summary>{t('paypal.history')}</summary>
      {visibleOrders.length > 0 && <ul className="me-order-list">
        {visibleOrders.map(order => <li key={order.id}>
          <div>
            <b>{t(`paypal.pass.${order.plan}`)}</b> · {price(order.amountMinor)}
            {order.environment === 'sandbox' && <> · {t('paypal.sandbox')}</>}
            {order.startsAt && order.endsAt && <p>{at(order.startsAt)} – {at(order.endsAt)}</p>}
          </div>
          <span className="me-plan-badge">{t(`paypal.status.${order.status}`)}</span>
        </li>)}
      </ul>}
      <button type="button" className="me-text-btn" onClick={reload}>{t('billing.refreshPaymentStatus')}</button>
    </details>}
  </section>
}
