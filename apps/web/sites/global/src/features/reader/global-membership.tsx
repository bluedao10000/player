import { useCallback, useEffect, useRef, useState } from 'react'
import { useMessages } from '../i18n/provider'
import { refresh, request } from './account'
import { CreditActivity, CreditBalance } from './membership-credits'
import { PayPalMembership } from './paypal-membership'
import { broadcastOnce, displayUSDC, recoveredTransactions, rememberTransaction, WalletError } from './wallet-browser'
import { useWalletPicker, WalletPicker, web3Error } from './wallet-controls'
import {
  baseNetworks, globalMembership, isTxHash, receiptStatuses, unavailableMembership, validOrder,
  type BaseChain, type GlobalMembership as Summary, type Offer, type Order, type ReceiptStatus,
} from './web3-contract'

const planName = { free: 'Free', plus: 'Plus', pro: 'Pro' }
const pending = new Set<ReceiptStatus>(['pending', 'confirming', 'reorganized'])

function recentOrders(data: unknown) {
  return Array.isArray(data) ? data.filter(validOrder) : []
}

export function GlobalMembership({ readerId, onWalletChain }: {
  readerId: string
  onWalletChain?: (chain: BaseChain | undefined) => void
}) {
  const { t, format } = useMessages()
  const [summary, setSummary] = useState<Summary>()
  const [orders, setOrders] = useState<Order[]>([])
  const [selected, setSelected] = useState<Order>()
  const [payer, setPayer] = useState('')
  const [hash, setHash] = useState('')
  const [recovered, setRecovered] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [issue, setIssue] = useState('')
  const [revision, setRevision] = useState(0)
  const restoredOrder = useRef(false)
  const quoteRequest = useRef<{ scope: string; id: string }>(null)
  const inFlight = useRef(false)
  const picker = useWalletPicker(summary?.paymentAvailable === true)
  const at = (date: string) => format.date(new Date(date), 'UTC', { dateStyle: 'short', timeStyle: 'short' })
  const reload = useCallback(() => setRevision(value => value + 1), [setRevision])

  useEffect(() => {
    try {
      setRecovered({ ...recoveredTransactions(localStorage, readerId, 8453), ...recoveredTransactions(localStorage, readerId, 84532) })
    } catch {}
  }, [readerId])

  useEffect(() => {
    const abort = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let checks = 0
    const get = (path: string) => request(path, undefined, undefined, false, abort.signal)
    void get('membership').then(data => {
      if (!abort.signal.aborted) setSummary(previous => globalMembership(data) ?? previous ?? unavailableMembership)
    }).catch(() => {
      if (!abort.signal.aborted) setSummary(previous => previous ?? unavailableMembership)
    })
    const verified = new Set<string>()
    async function readOrders() {
      try {
        const recent = recentOrders(await get('payment-orders'))
        if (abort.signal.aborted) return
        setOrders(recent)
        let active = false
        let changed = false
        for (const order of recent) {
          if (order.attempts?.some(row => row.status === 'verified') && !verified.has(order.id)) {
            verified.add(order.id)
            changed = true
          }
          active ||= order.attempts?.some(row => pending.has(row.status)) ?? false
        }
        if (changed) {
          const data = await get('membership')
          if (abort.signal.aborted) return
          setSummary(previous => globalMembership(data) ?? previous ?? unavailableMembership)
          void refresh()
        }
        if (active && checks++ < 12) timer = setTimeout(readOrders, 5000)
      } catch {}
    }
    void readOrders()
    return () => { abort.abort(); clearTimeout(timer) }
  }, [readerId, revision])

  useEffect(() => { onWalletChain?.(summary?.walletChainId) }, [onWalletChain, summary?.walletChainId])

  useEffect(() => {
    if (restoredOrder.current || selected) return
    const next = orders.find(order => recovered[order.id] && !order.attempts?.some(row => row.status === 'verified'))
    if (!next) return
    restoredOrder.current = true
    setSelected(next)
    setHash(recovered[next.id])
  }, [orders, recovered, selected])

  useEffect(() => {
    window.addEventListener('focus', reload)
    return () => window.removeEventListener('focus', reload)
  }, [])

  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setIssue('')
    try { await operation() }
    catch (error) { setIssue(web3Error(error, t)) }
    finally { inFlight.current = false; setBusy(false) }
  }

  function select(order: Order) {
    restoredOrder.current = true
    setSelected(order)
    setHash(recovered[order.id] ?? '')
    setIssue('')
  }

  async function quote(offer: Offer) {
    if (!payer) return
    const scope = [offer.plan, offer.chain_id, payer].join(':')
    if (quoteRequest.current?.scope !== scope) quoteRequest.current = { scope, id: crypto.randomUUID() }
    const order: unknown = await request('payment-orders', { request_id: quoteRequest.current.id, plan: offer.plan, payer }, readerId)
    if (!validOrder(order) || order.plan !== offer.plan || order.token_units !== offer.token_units ||
      order.payer.toLowerCase() !== payer.toLowerCase() || order.chain_id !== offer.chain_id ||
      order.treasury.toLowerCase() !== offer.treasury.toLowerCase() ||
      Date.now() >= Date.parse(order.expires_at)) {
      quoteRequest.current = null
      reload()
      throw new WalletError('invalidQuote')
    }
    quoteRequest.current = null
    select(order)
    reload()
  }

  async function submit(order: Order, txHash: string) {
    await request(`payment-orders/${order.id}/transactions`, { tx_hash: txHash }, readerId)
    reload()
  }

  async function send(order: Order) {
    if (!picker.provider) return
    const sent = await broadcastOnce(localStorage, readerId, order, picker.provider)
    setRecovered(previous => ({ ...previous, [order.id]: sent }))
    setHash(sent)
    await submit(order, sent)
  }

  const period = summary?.periodStart && summary.periodEnd
    ? { ...summary, periodStart: summary.periodStart, periodEnd: summary.periodEnd } : undefined
  const selectedOrder = selected && (orders.find(order => order.id === selected.id) ?? selected)
  const completed = selectedOrder?.attempts?.some(row => row.status === 'verified')
  const showPay = selectedOrder && summary?.paymentAvailable && !completed && !recovered[selectedOrder.id] &&
    !selectedOrder.attempts?.length && Date.now() < Date.parse(selectedOrder.expires_at)
  const status = (value: ReceiptStatus) => t(receiptStatuses.includes(value) ? `web3.status.${value}` : 'web3.status.review')
  return <section id="membership" className="me-card me-membership web3-membership" aria-label={t('billing.membershipAndCredits')}>
    <div className="me-card-head">
      <h2>{t('billing.membershipAndCredits')}</h2>
      {summary?.periodEnd && <span className="me-plan-badge" data-plan={summary.plan}>{planName[summary.plan]}</span>}
    </div>
    {!summary && <p role="status">{t('billing.loadingMembershipBenefits')}</p>}
    {period && <>
      <div id="balance"><CreditBalance period={period} timezone="UTC" showStart /></div>
      <details className="me-drawer">
        <summary>{t('billing.creditActivityThisPeriod')}</summary>
        <CreditActivity period={period} timezone="UTC" />
      </details>
    </>}
    <PayPalMembership key={readerId} readerId={readerId} offers={summary?.paypalOffers} revision={revision} reload={reload} />
    {summary && !summary.paymentAvailable && !summary.paypalAvailable && <p role="status">{t('billing.paymentsUnavailable')}</p>}
    {summary?.paymentAvailable && <div className="web3-fields">
      {summary.wallets.length > 0 ? <label>
        <span>{t('web3.payer')}</span>
        <select value={payer} disabled={busy} onChange={event => setPayer(event.target.value)}>
          <option value="">{t('web3.selectPayer')}</option>
          {summary.wallets.map(address => <option key={address} value={address}>{address}</option>)}
        </select>
      </label> : <p>{t('web3.linkToPay')}</p>}
      <ul className="me-plan-cards">
        {summary.offers.map(offer => <li className="me-plan-item" key={offer.plan + offer.chain_id}>
          <div className="me-plan-copy"><b>{planName[offer.plan]}</b>
            <small>{t(baseNetworks[offer.chain_id].label)} · <code>{displayUSDC(offer.token_units)}</code> USDC</small>
            <small>{format.number(offer.credits)} {t('billing.credits')} · {t('web3.thirtyDays')}</small>
          </div>
          <button type="button" className="me-pill-btn" disabled={!payer || busy} onClick={() => void run(() => quote(offer))}>
            {t('web3.reviewPayment')}
          </button>
        </li>)}
      </ul>
    </div>}
    {summary?.paymentAvailable && selectedOrder && <div className="me-checkout-box">
      <h3>{t('web3.confirmation')}</h3>
      <dl className="web3-quote">
        <dt>{t('web3.plan')}</dt><dd>{planName[selectedOrder.plan]}</dd>
        <dt>{t('web3.network')}</dt><dd>{t(baseNetworks[selectedOrder.chain_id].label)}</dd>
        <dt>{t('web3.amount')}</dt><dd><code>{displayUSDC(selectedOrder.token_units)}</code> USDC</dd>
        <dt>{t('web3.treasury')}</dt><dd><code>{selectedOrder.treasury}</code></dd>
        <dt>{t('web3.payer')}</dt><dd><code>{selectedOrder.payer}</code></dd>
        <dt>{t('web3.expiry')}</dt><dd>{at(selectedOrder.expires_at)} UTC</dd>
        <dt>{t('web3.gas')}</dt><dd>ETH</dd>
      </dl>
      {showPay && <div className="web3-fields">
        <WalletPicker picker={picker} disabled={busy} />
        <button type="button" className="me-form-submit" disabled={busy || !picker.provider} onClick={() => void run(() => send(selectedOrder))}>
          {t('web3.sendUSDC')}
        </button>
      </div>}
      {!completed && <form className="web3-fields" onSubmit={event => {
        event.preventDefault()
        const tx = hash.trim().toLowerCase()
        if (!isTxHash(tx)) return
        void run(async () => {
          try { rememberTransaction(localStorage, readerId, selectedOrder.chain_id, selectedOrder.id, tx) } catch {}
          setRecovered(previous => ({ ...previous, [selectedOrder.id]: tx }))
          await submit(selectedOrder, tx)
        })
      }}>
        <label><span>{t('web3.txHash')}</span><input value={hash} onChange={event => setHash(event.target.value)}
          autoComplete="off" spellCheck={false} maxLength={66} disabled={busy} /></label>
        <button className="me-pill-btn" disabled={busy || !isTxHash(hash.trim())}>{t('web3.submitHash')}</button>
      </form>}
      <button type="button" className="me-text-btn" disabled={busy} onClick={() => setSelected(undefined)}>{t('billing.cancel')}</button>
    </div>}
    {orders.length > 0 && <details className="me-drawer" open>
      <summary>{t('billing.membershipOrders')}</summary>
      <ul className="me-order-list web3-history">
        {orders.map(order => <li key={order.id}>
          <div><b>{planName[order.plan]}</b> · {t(baseNetworks[order.chain_id].label)} · <code>{displayUSDC(order.token_units)}</code> USDC
            {order.starts_at && order.ends_at && <p>{at(order.starts_at)} – {at(order.ends_at)} UTC</p>}
            {order.attempts?.map(row => <p key={row.tx_hash}><code>{row.tx_hash}</code> · {status(row.status)}</p>)}
            {!order.attempts?.length && <p>{t(Date.now() < Date.parse(order.expires_at) ? 'web3.awaitingTransfer' : 'web3.quoteExpired')}</p>}
          </div>
          {summary?.paymentAvailable && <button type="button" className="me-pill-btn" disabled={busy} onClick={() => select(order)}>{t('web3.openOrder')}</button>}
        </li>)}
      </ul>
      <button type="button" className="me-text-btn" onClick={reload}>{t('billing.refreshPaymentStatus')}</button>
    </details>}
    {issue && <p className="reader-alert" role="alert">{issue}</p>}
  </section>
}
