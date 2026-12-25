export const baseNetworks = {
  8453: {
    hex: '0x2105', name: 'Base Mainnet', label: 'web3.mainnet',
    rpc: 'https://mainnet.base.org', explorer: 'https://basescan.org',
    token: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
  },
  84532: {
    hex: '0x14a34', name: 'Base Sepolia', label: 'web3.sepolia',
    rpc: 'https://sepolia.base.org', explorer: 'https://sepolia.basescan.org',
    token: '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
  },
} as const

export type BaseChain = keyof typeof baseNetworks
export const isBaseChain = (chain: unknown): chain is BaseChain => chain === 8453 || chain === 84532
export const isAddress = (address: unknown): address is string =>
  typeof address === 'string' && /^0x[0-9a-f]{40}$/i.test(address) && !/^0x0{40}$/i.test(address)
export const isTxHash = (hash: unknown): hash is string =>
  typeof hash === 'string' && /^0x[0-9a-f]{64}$/i.test(hash)
export const isOrderId = (id: unknown): id is string =>
  typeof id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)

export type Offer = {
  plan: 'plus' | 'pro'
  chain_id: BaseChain
  fiat_currency: 'USD'
  fiat_minor: string
  token_units: string
  token: string
  token_decimals: 6
  credits: number
  term_hours: 720
  treasury: string
}
export const receiptStatuses = ['pending', 'confirming', 'verified', 'failed', 'mismatch', 'underpaid', 'overpaid',
  'outside_window', 'reorganized', 'review'] as const
export type ReceiptStatus = typeof receiptStatuses[number]
export type Order = Offer & {
  id: string
  payer: string
  created_at: string
  expires_at: string
  starts_at?: string
  ends_at?: string
  attempts?: { tx_hash: string; status: ReceiptStatus }[]
}

export const validDate = (value: unknown): value is string =>
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value) && Number.isFinite(Date.parse(value))
const money = (value: unknown): value is string => typeof value === 'string' && /^[1-9]\d{0,18}$/.test(value)
const whole = (value: unknown): value is number => Number.isSafeInteger(value) && Number(value) >= 0
const record = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
  ? value as Record<string, unknown> : null

export function validOffer(value: unknown): value is Offer {
  const o = record(value)
  return !!o && (o.plan === 'plus' || o.plan === 'pro') && isBaseChain(o.chain_id) &&
    o.fiat_currency === 'USD' && o.token_decimals === 6 && o.term_hours === 720 &&
    isAddress(o.token) && o.token.toLowerCase() === baseNetworks[o.chain_id].token &&
    money(o.fiat_minor) && money(o.token_units) && BigInt(o.token_units) === BigInt(o.fiat_minor) * 10000n &&
    isAddress(o.treasury) && whole(o.credits) && o.credits > 0
}

export function validOrder(value: unknown): value is Order {
  const o = record(value)
  return !!o && isOrderId(o.id) && isAddress(o.payer) && isAddress(o.treasury) &&
    o.payer.toLowerCase() !== o.treasury.toLowerCase() && validDate(o.created_at) && validDate(o.expires_at) &&
    Date.parse(o.created_at) < Date.parse(o.expires_at) && validOffer(o)
}

export type CreditUsage = {
  id: string
  reason: 'exploration' | 'story_scene'
  microcredits: number
  recordedAt: string
}
export type GlobalMembership = {
  plan: 'free' | 'plus' | 'pro'
  periodStart: string | null
  periodEnd: string | null
  credits: number
  usedMicro: number
  creditUsage: CreditUsage[]
  wallets: string[]
  walletChainId?: BaseChain
  paymentAvailable: boolean
  offers: Offer[]
  paypalAvailable: boolean
  paypalOffers: PayPalOffer[]
}
export const unavailableMembership: GlobalMembership = {
  plan: 'free', periodStart: null, periodEnd: null, credits: 0, usedMicro: 0,
  creditUsage: [], wallets: [], paymentAvailable: false, offers: [], paypalAvailable: false, paypalOffers: [],
}

export function globalMembership(value: unknown): GlobalMembership | undefined {
  const m = record(value)
  if (!m || (m.plan !== 'free' && m.plan !== 'plus' && m.plan !== 'pro') ||
    !validDate(m.periodStart) || !validDate(m.periodEnd) || Date.parse(m.periodStart) >= Date.parse(m.periodEnd) ||
    !whole(m.credits) || !whole(m.usedMicro) ||
    !Array.isArray(m.creditUsage) || !Array.isArray(m.wallets) ||
    !m.wallets.every(isAddress) || (m.walletChainId !== undefined && !isBaseChain(m.walletChainId)) ||
    typeof m.paymentAvailable !== 'boolean' || !Array.isArray(m.offers) ||
    !m.offers.every(validOffer) || m.paymentAvailable !== (m.offers.length > 0)) return
  const creditUsage: CreditUsage[] = []
  for (const value of m.creditUsage) {
    const row = record(value)
    if (!row || typeof row.id !== 'string' || (row.reason !== 'exploration' && row.reason !== 'story_scene') ||
      !whole(row.microcredits) || !validDate(row.recordedAt)) return
    creditUsage.push({ id: row.id, reason: row.reason, microcredits: row.microcredits, recordedAt: row.recordedAt })
  }
  const offers = m.offers.map(({ plan, chain_id, fiat_currency, fiat_minor, token_units, token, token_decimals, credits, term_hours, treasury }) =>
    ({ plan, chain_id, fiat_currency, fiat_minor, token_units, token, token_decimals, credits, term_hours, treasury }))
  return {
    plan: m.plan, periodStart: m.periodStart, periodEnd: m.periodEnd, credits: m.credits, usedMicro: m.usedMicro,
    creditUsage, wallets: m.wallets, offers, paymentAvailable: m.paymentAvailable, walletChainId: m.walletChainId,
    ...payPalMembership(m),
  }
}

export type PayPalEnvironment = 'sandbox' | 'live'
export type PayPalOffer = {
  plan: 'plus' | 'pro'
  currency: 'USD'
  amountMinor: number
  credits: number
  termHours: 720
  environment: PayPalEnvironment
}
const paypalStatuses = ['pending', 'paid', 'refunded', 'failed', 'cancelled'] as const
export type PayPalOrder = PayPalOffer & {
  id: string
  orderId: string | null
  status: typeof paypalStatuses[number]
  createdAt: string
  capturedAt: string | null
  startsAt: string | null
  endsAt: string | null
  refundedAt: string | null
}

export const isPayPalOrderId = (id: unknown): id is string =>
  typeof id === 'string' && /^[A-Z0-9]{1,36}$/.test(id)

function payPalOffer(value: unknown): PayPalOffer | undefined {
  const o = record(value)
  if (!o || (o.plan !== 'plus' && o.plan !== 'pro') || o.currency !== 'USD' ||
    !whole(o.amountMinor) || o.amountMinor < 1 || o.amountMinor > 99_999_999 ||
    !whole(o.credits) || o.credits !== (o.plan === 'plus' ? 125 : 625) || o.termHours !== 720 ||
    (o.environment !== 'sandbox' && o.environment !== 'live')) return
  const { plan, currency, amountMinor, credits, termHours, environment } = o
  return { plan, currency, amountMinor, credits, termHours, environment }
}

function payPalMembership(m: Record<string, unknown>) {
  if (m.paypalAvailable === true && Array.isArray(m.paypalOffers) && m.paypalOffers.length === 2) {
    const [first, second] = m.paypalOffers.map(payPalOffer)
    if (first && second && first.plan !== second.plan && first.environment === second.environment) {
      return { paypalAvailable: true, paypalOffers: [first, second] }
    }
  }
  return { paypalAvailable: false, paypalOffers: [] }
}

function payPalStatus(value: unknown): value is PayPalOrder['status'] {
  return paypalStatuses.some(status => status === value)
}

const isoUTC = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(value) && validDate(value) &&
  new Date(value).toISOString().slice(0, 19) === value.slice(0, 19)
const nullableUTC = (value: unknown): value is string | null => value === null || isoUTC(value)

function payPalOrder(value: unknown): PayPalOrder | undefined {
  const o = record(value)
  const offer = payPalOffer(o)
  if (!o || !offer) return
  const { id, orderId, status, createdAt, capturedAt, startsAt, endsAt, refundedAt } = o
  if (!isOrderId(id) || (orderId !== null && !isPayPalOrderId(orderId)) || !payPalStatus(status) ||
    !isoUTC(createdAt) || !nullableUTC(capturedAt) || !nullableUTC(startsAt) ||
    !nullableUTC(endsAt) || !nullableUTC(refundedAt)) return
  if ((status === 'refunded') !== (refundedAt !== null) ||
    (status === 'paid' && capturedAt === null) ||
    (capturedAt === null) !== (startsAt === null) ||
    (startsAt === null) !== (endsAt === null)) return
  if (startsAt && endsAt && (!orderId || (status !== 'paid' && status !== 'refunded') ||
    Date.parse(endsAt) - Date.parse(startsAt) !== offer.termHours * 3_600_000 ||
    startsAt.slice(20, -1).padEnd(9, '0') !== endsAt.slice(20, -1).padEnd(9, '0'))) return
  return { ...offer, id, orderId, status, createdAt, capturedAt, startsAt, endsAt, refundedAt }
}

export function payPalHistory(value: unknown): PayPalOrder[] | undefined {
  const rows = record(value)?.orders
  if (!Array.isArray(rows) || rows.length > 20) return
  const orders: PayPalOrder[] = []
  const ids = new Set<string>()
  for (const row of rows) {
    const order = payPalOrder(row)
    if (!order || ids.has(order.id) || (orders.length && orders[0].environment !== order.environment)) return
    orders.push(order)
    ids.add(order.id)
  }
  return orders
}

export function payPalCapture(value: unknown, expectedId: string) {
  const order = payPalOrder(record(value)?.order)
  if (order?.orderId !== expectedId || (order.status !== 'pending' && order.status !== 'paid')) return
  return order
}

const approvalOrigins: Readonly<Record<PayPalEnvironment, string>> = {
  sandbox: '909de0df0f80541729a3f0474251859e84c1a9d336c4fc6f9065df16298004d1',
  live: '05303377d5ee8601bd54c0679141db61c5af81bcc9f20812f194dcff81850e11',
}

export async function payPalApproval(
  value: unknown,
  environment: PayPalEnvironment,
  digests = approvalOrigins,
) {
  const response = record(value)
  const raw = response?.approveUrl
  if (!isPayPalOrderId(response?.orderId) || typeof raw !== 'string' || raw.length > 4096 ||
    /[\\#\s\x00-\x1f\x7f-\x9f]/.test(raw)) return
  const origin = /^https:\/\/[^/?]+/.exec(raw)?.[0]
  if (!origin) return
  try {
    const url = new URL(raw)
    if (url.origin !== origin || url.username || url.password || /[\\\x00-\x1f\x7f-\x9f]/.test(decodeURIComponent(url.pathname))) return
    const tokens = url.searchParams.getAll('token')
    if (tokens.length && (tokens.length !== 1 || tokens[0] !== response.orderId)) return
    const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(url.origin))
    const digest = Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
    if (digest === digests[environment]) return raw
  } catch {}
}
