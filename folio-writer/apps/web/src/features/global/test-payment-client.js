import { chooseWallet, connectedWallet } from '../wallet/discovery.js'

const panel = document.querySelector('#test-payment')
const status = panel.querySelector('#test-payment-status')
const offerStatus = panel.querySelector('#test-payment-offer')
const membershipLink = panel.querySelector('#test-payment-membership')
const activeAttempts = new Set(['pending', 'confirming', 'reorganized'])
const createButton = panel.querySelector('#test-payment-create')
const payButton = panel.querySelector('#test-payment-confirm')
const submitButton = panel.querySelector('#test-payment-submit')
const getButton = panel.querySelector('#test-payment-check')
const quote = panel.querySelector('#test-payment-quote')
const hashInput = panel.querySelector('#test-payment-hash')
const prefix = '/en/account/test-payment-orders'
const storageKey = 'folio:test-payment:' + panel.dataset.reader
let order
let refreshTimer
let refreshes = 0
let saved
try {
  saved = JSON.parse(localStorage.getItem(storageKey)) ?? {}
} catch {
  saved = {}
}

function remember(values) {
  Object.assign(saved, values)
  try {
    localStorage.setItem(storageKey, JSON.stringify(saved))
  } catch {
    // The current page can still finish the flow without browser storage.
  }
}

async function request(path, body) {
  const response = await fetch(prefix + path, body ? {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Reader-ID': panel.dataset.reader },
    body: JSON.stringify(body),
  } : {})
  if (!response.ok) {
    const messages = {
      404: 'The order or wallet is unavailable. Sign in with the wallet you want to use.',
      409: 'This request conflicts with an existing quote. Resume your order or wait for its quote to expire.',
    }
    throw new Error(messages[response.status] || 'The test payment service is temporarily unavailable.')
  }
  if (response.status !== 202) return response.json()
}

function testUSDC(units) {
  const value = units.padStart(7, '0')
  return value.slice(0, -6) + '.' + value.slice(-6).replace(/0+$/, '').padEnd(2, '0') + ' test USDC'
}

function scheduleStatusCheck(orderID) {
  refreshTimer = setTimeout(async () => {
    if (order?.id !== orderID) return
    if (document.visibilityState === 'hidden') {
      scheduleStatusCheck(orderID)
      return
    }
    refreshes++
    try {
      const updated = await request('/' + orderID)
      if (order?.id === orderID) display(updated)
    } catch {
      if (order?.id !== orderID) return
      status.textContent = 'Status refresh interrupted. Folio will retry automatically.'
      scheduleStatusCheck(orderID)
    }
  }, refreshes < 30 && document.visibilityState !== 'hidden' ? 10_000 : 30_000)
}

function displayProgress(attempt) {
  panel.querySelector('#test-payment-progress').hidden = !attempt
  if (!attempt) return
  const blocks = panel.querySelector('#test-payment-blocks')
  const evidence = attempt.evidence ?? {}
  const link = panel.querySelector('#test-payment-explorer')
  link.hidden = !/^0x[0-9a-f]{64}$/i.test(attempt.tx_hash)
  if (!link.hidden) link.href = 'https://sepolia.basescan.org/tx/' + attempt.tx_hash
  const included = ['confirming', 'verified'].includes(attempt.status)
  const stage = attempt.status === 'verified' ? 3 : included ? 2 : attempt.status === 'pending' ? 1 : -1
  for (const [index, item] of [...panel.querySelectorAll('[data-payment-stage]')].entries()) {
    item.dataset.state = index < stage ? 'complete' : index === stage ? 'current' : 'waiting'
  }
  blocks.textContent = ''
  if (Number.isSafeInteger(evidence.receipt_block) && Number.isSafeInteger(evidence.latest_block)) {
    const count = Math.max(0, evidence.latest_block - evidence.receipt_block + 1)
    const number = (value) => new Intl.NumberFormat('en').format(value)
    blocks.textContent = 'Receipt block ' + number(evidence.receipt_block) + ' · ' + number(count) +
      (count === 1 ? ' confirmation' : ' confirmations') +
      (Number.isSafeInteger(evidence.finalized_block) ? ' · Finalized through block ' + number(evidence.finalized_block) : '')
  }
}

function display(data) {
  clearTimeout(refreshTimer)
  if (order?.id !== data.id) refreshes = 0
  order = data
  const expires = new Date(data.expires_at)
  quote.hidden = false
  for (const [field, value] of Object.entries({
    amount: testUSDC(data.token_units), payer: data.payer, treasury: data.treasury, expires: expires.toLocaleString(),
  })) quote.querySelector('[data-quote="' + field + '"]').textContent = value
  const attempts = data.attempts || []
  payButton.hidden = attempts.length > 0 || !!saved.hash || expires.getTime() <= Date.now()
  panel.querySelector('#test-payment-recovery').hidden = false
  submitButton.hidden = getButton.hidden = hashInput.hidden = false
  panel.querySelector('label[for="test-payment-hash"]').hidden = false
  const settled = attempts.find(attempt => attempt.status === 'verified')
  displayProgress(settled ?? attempts.find(attempt => activeAttempts.has(attempt.status)) ?? attempts.at(-1))
  const verified = Boolean(settled)
  membershipLink.hidden = !verified
  if (verified) {
    status.textContent = 'Testnet transfer verified.'
  } else if (attempts.length) {
    const labels = {
      pending: 'Waiting for the transaction receipt.',
      confirming: 'The transfer is on-chain. Plus activates after Base Sepolia finalizes its block.',
      failed: 'The transaction failed on-chain.',
      mismatch: 'The transfer does not match the quote.',
      underpaid: 'The transfer amount is below the quote.',
      overpaid: 'The transfer amount is above the quote.',
      outside_window: 'The transfer was made outside the quote window.',
      reorganized: 'The block changed. The service will check again.',
      review: 'This transfer needs reconciliation.',
    }
    status.textContent = attempts.map(attempt => labels[attempt.status] || 'Receipt check pending.').join(' ')
    if (attempts.some(attempt => activeAttempts.has(attempt.status))) scheduleStatusCheck(data.id)
  }
}

async function run(button, fn) {
  button.disabled = true
  try {
    await fn()
  } catch (error) {
    status.textContent = error?.code === 4001
      ? 'The wallet request was cancelled.'
      : error instanceof Error ? error.message : 'The wallet request failed.'
  } finally {
    button.disabled = false
  }
}

async function history() {
  const orders = await request('')
  const area = panel.querySelector('#test-payment-history')
  const list = area.querySelector('ul')
  list.replaceChildren()
  for (const item of orders) {
    const element = document.createElement('li')
    const button = document.createElement('button')
    button.className = 'ui-btn'
    button.type = 'button'
    button.textContent = 'Plus test order · ' + new Date(item.created_at).toLocaleString()
    button.addEventListener('click', () => run(button, async () => {
      const resumed = await request('/' + item.id)
      const submitted = resumed.attempts?.at(-1)?.tx_hash || ''
      const preserved = item.id === saved.orderID ? saved.hash : ''
      remember({ orderID: item.id, hash: submitted || preserved })
      hashInput.value = saved.hash
      status.textContent = ''
      display(resumed)
    }))
    element.append(button)
    list.append(element)
  }
  area.hidden = orders.length === 0
}

createButton.addEventListener('click', () => run(createButton, async () => {
  if (order && new Date(order.expires_at).getTime() > Date.now()) {
    display(await request('/' + order.id))
    return
  }
  const provider = await chooseWallet()
  if (!provider) return
  const { address } = await connectedWallet(provider, 84532)
  const requestID = !saved.orderID && saved.requestID ? saved.requestID : crypto.randomUUID()
  remember({ requestID, orderID: '', hash: '' })
  const next = await request('', { payer: address.toLowerCase(), request_id: requestID })
  remember({ orderID: next.id })
  hashInput.value = ''
  status.textContent = 'Review the quote before confirming in your wallet. Your wallet may charge testnet gas.'
  display(next)
  await history()
}))

payButton.addEventListener('click', () => run(payButton, async () => {
  if (saved.hash || !order || Date.now() >= new Date(order.expires_at).getTime()) {
    throw new Error('This quote is no longer available for another transfer.')
  }
  const activeOrderID = order.id
  const provider = await chooseWallet()
  if (!provider) return
  const { address } = await connectedWallet(provider, 84532)
  if (order.id !== activeOrderID || Date.now() >= new Date(order.expires_at).getTime()) {
    throw new Error('The quote changed or expired. Review it again before sending.')
  }
  const from = address.toLowerCase()
  if (from !== order.payer || order.chain_id !== 84532 || order.token !== '0x036cbd53842c5426634e7929541ec2318f3dcf7e') {
    throw new Error('Reconnect the wallet and network shown in the quote.')
  }
  const amount = BigInt(order.token_units).toString(16).padStart(64, '0')
  const data = '0xa9059cbb' + order.treasury.slice(2).padStart(64, '0') + amount
  const hash = await provider.request({
    method: 'eth_sendTransaction',
    params: [{ from, to: order.token, data }],
  })
  hashInput.value = hash
  remember({ hash })
  payButton.hidden = true
  await submit()
}))

async function submit() {
  const hash = hashInput.value.trim()
  if (!/^0x[0-9a-f]{64}$/i.test(hash)) throw new Error('Enter a valid transaction hash.')
  remember({ hash })
  status.textContent = 'Checking the submitted transaction…'
  await request('/' + order.id + '/transactions', { tx_hash: hash })
  refreshes = 0
  display(await request('/' + order.id))
}

submitButton.addEventListener('click', () => run(submitButton, submit))
getButton.addEventListener('click', () => run(getButton, async () => display(await request('/' + order.id))))
if (saved.orderID) {
  hashInput.value = saved.hash || ''
  void run(getButton, async () => display(await request('/' + saved.orderID)))
}

void history().catch(() => {
  if (!status.textContent) status.textContent = 'Recent test orders are temporarily unavailable.'
})

void request('/offer').then(offer => {
  offerStatus.textContent = testUSDC(offer.token_units) + (offer.credits ? ' · ' +
    new Intl.NumberFormat('en').format(BigInt(offer.credits)) + (offer.credits === '1' ? ' test credit included' : ' test credits included') : '')
  createButton.disabled = false
}).catch(() => {
  offerStatus.textContent = 'The price is temporarily unavailable. Refresh this page to try again.'
})
