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
}
export const unavailableMembership: GlobalMembership = {
  plan: 'free', periodStart: null, periodEnd: null, credits: 0, usedMicro: 0,
  creditUsage: [], wallets: [], paymentAvailable: false, offers: [],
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
  }
}
