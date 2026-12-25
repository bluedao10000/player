import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryHistory, createRouter, RouterProvider } from '@tanstack/react-router'
import { createServer } from 'vite'

const id = '00000000-0000-4000-8000-000000000001'
const payer = '0x' + '1'.repeat(40)
const treasury = '0x' + '2'.repeat(40)
const tx = '0x' + 'a'.repeat(64)
const noDomestic = /WeChat|微信|ウィーチャット|위챗|Alipay|支付宝|アリペイ|알리페이|CNY|¥|￥|login-switch-back|me-bind-icon-wechat/i
let vite, helpers, contract

before(async () => {
  vite = await createServer({
    root: fileURLToPath(new URL('..', import.meta.url)),
    configFile: false,
    server: { middlewareMode: true, ws: false, watch: null },
    optimizeDeps: { noDiscovery: true },
    plugins: [{
      name: 'mock-reader-snapshots',
      enforce: 'pre',
      transform(source, id) {
        if (id.endsWith('/features/reader/account.ts')) {
          return source.replace('() => undefined,\n  )', '() => globalThis.readerFixture,\n  )')
        }
        if (id.endsWith('/features/reader/wallet-controls.tsx')) {
          return source.replace('useState<{ google: boolean; wallet: boolean }>()',
            'useState<{ google: boolean; wallet: boolean }>(globalThis.methodsFixture)')
        }
        if (id.endsWith('/features/reader/global-membership.tsx')) {
          return source
            .replace('useState<Summary>()', 'useState<Summary>(globalThis.membershipFixture)')
            .replace('useState<Order[]>([])', 'useState<Order[]>(globalThis.checkoutFixture ? [globalThis.checkoutFixture.order] : globalThis.web3HistoryFixture ?? [])')
            .replace('useState<Order>()', 'useState<Order>(globalThis.checkoutFixture?.order)')
            .replace("const [hash, setHash] = useState('')", "const [hash, setHash] = useState(globalThis.checkoutFixture?.hash ?? '')")
            .replace('const [revision, setRevision] = useState(0)', 'const [revision, setRevision] = globalThis.checkoutFixture?.revision ?? useState(0)')
            .replace('const picker = useWalletPicker(summary?.paymentAvailable === true)', 'const picker = globalThis.checkoutFixture?.picker ?? useWalletPicker(summary?.paymentAvailable === true)')
            .replace('useEffect(() => {\n    const abort', 'const useOrderEffect = globalThis.checkoutFixture?.orderEffect ?? useEffect\n  useOrderEffect(() => {\n    const abort')
        }
        if (id.endsWith('/features/reader/paypal-membership.tsx')) {
          return source
            .replace('useState<PayPalOrder[]>([])', 'useState<PayPalOrder[]>(globalThis.paypalHistoryFixture ?? [])')
            .replace('const [retry, setRetry] = useState(0)', 'const [retry, setRetry] = globalThis.paypalRetryFixture ?? useState(0)')
            .replace('const [notice, setNotice] = useState<Notice>()',
              'const [notice, setNotice] = globalThis.paypalNoticeFixture ?? useState<Notice>()')
            .replace('useEffect(() => {\n    const url = new URL(window.location.href)',
              'const useReturnEffect = globalThis.paypalEffectFixture ?? useEffect\n  useReturnEffect(() => {\n    const url = new URL(window.location.href)')
        }
        if (id.endsWith('/features/reader/membership.tsx')) {
          return source.replace('useState<Summary>()', 'useState<Summary>(globalThis.membershipFixture)')
        }
      },
    }],
  })
  helpers = await vite.ssrLoadModule('/src/features/reader/wallet-browser.ts')
  contract = await vite.ssrLoadModule('/src/features/reader/web3-contract.ts')
})
after(() => vite?.close())

function quote(chain) {
  return {
    id, plan: 'plus', chain_id: chain, fiat_currency: 'USD', fiat_minor: '123',
    token_units: '1230000', token: contract.baseNetworks[chain].token, token_decimals: 6,
    credits: 100, term_hours: 720, payer, treasury,
    created_at: new Date(Date.now() - 1000).toISOString(), expires_at: new Date(Date.now() + 60000).toISOString(),
  }
}

test('localized routes retain global policy through beforeLoad and their reader providers', async t => {
  const { routeTree } = await vite.ssrLoadModule('/src/routeTree.localized.gen.ts')
  const { messagesFor } = await vite.ssrLoadModule('/src/features/i18n/catalog.ts')
  t.mock.method(globalThis, 'fetch', async () => Response.json({ items: [] }))
  t.after(() => {
    delete globalThis.readerFixture
    delete globalThis.methodsFixture
    delete globalThis.membershipFixture
    delete globalThis.location
  })
  async function render(path) {
    const router = createRouter({
      routeTree, history: createMemoryHistory({ initialEntries: [path] }),
      context: { localeRouting: true, sitePolicy: 'global', overlay: true, view: { locale: 'zh', localized: false } },
    })
    globalThis.location = new URL(path, 'https://reader.example')
    await router.load()
    const match = router.state.matches.at(-1)
    assert.equal(match.status, 'success', path)
    assert.deepEqual(match.context.view, { locale: path.split('/')[1], localized: true, sitePolicy: 'global', overlay: true })
    const html = renderToStaticMarkup(createElement(RouterProvider, { router }))
    const main = html.match(/<main\b[\s\S]*?<\/main>/)
    assert.ok(main, path)
    return main[0]
  }
  for (const locale of ['en', 'zh', 'ja', 'ko']) {
    const { t: copy } = messagesFor(locale)
    const path = '/' + locale + '/login'
    globalThis.readerFixture = null
    const loading = await render(path + '?wechat=conflict')
    assert.match(loading, /class="login-email-form"/)
    assert.doesNotMatch(loading, noDomestic)
    const confirmation = await render(path + '?google=confirm-email')
    assert.ok(confirmation.includes(copy('web3.google.confirmEmail')))
    assert.match(confirmation, /autocomplete="one-time-code"/i)
    assert.doesNotMatch(confirmation, noDomestic)
  }

  globalThis.readerFixture = { id, plan: 'free', email: 'mail@example.test', bookmarks: [], positions: [] }
  globalThis.membershipFixture = contract.unavailableMembership
  assert.equal('orders' in globalThis.membershipFixture, false)
  const me = await render('/en/me')
  assert.match(me, /class="me-card me-membership web3-membership"/)
  assert.ok(me.includes(messagesFor('en').t('billing.paymentsUnavailable')))
  assert.doesNotMatch(me, noDomestic)
})

test('wallet and recovery submissions accept empty 202, refresh orders and poll without another transfer', async t => {
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { GlobalMembership } = await vite.ssrLoadModule('/src/features/reader/global-membership.tsx')
  const { request } = await vite.ssrLoadModule('/src/features/reader/account.ts')
  const order = quote(8453)
  const network = contract.baseNetworks[8453]
  const summary = { ...contract.unavailableMembership, paymentAvailable: true, wallets: [payer], offers: [order] }
  const storage = new Map()
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  } })
  t.after(() => {
    delete globalThis.checkoutFixture
    delete globalThis.membershipFixture
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  })
  globalThis.membershipFixture = summary
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const calls = []
  t.mock.method(globalThis, 'fetch', async (path, options) => {
    calls.push([options.method, path])
    if (path === '/reader-auth/membership') return Response.json(summary)
    if (path === '/reader-auth/payment-orders') {
      return Response.json([{ ...order, attempts: [{ tx_hash: tx, status: 'pending' }] }])
    }
    if (path === '/reader-auth/payment-orders/' + id + '/transactions') {
      assert.deepEqual(JSON.parse(options.body), { tx_hash: tx })
      return new Response(null, { status: 202 })
    }
    if (path === '/reader-auth/no-content') return new Response(null, { status: 204 })
    if (path === '/reader-auth/accepted-json') return Response.json({ pending: true }, { status: 202 })
    assert.fail(path)
  })
  assert.equal(await request('no-content', {}), null)
  assert.deepEqual(await request('accepted-json', {}), { pending: true })

  function find(node, predicate) {
    if (Array.isArray(node)) {
      for (const child of node) {
        const match = find(child, predicate)
        if (match) return match
      }
    } else if (node?.props) {
      if (predicate(node)) return node
      return find(node.props.children, predicate)
    }
  }
  const drain = () => new Promise(resolve => setImmediate(resolve))
  for (const recovery of [false, true]) {
    let walletCalls = 0
    let transfers = 0
    let effect, cleanup
    let revision = 0
    const provider = { async request({ method }) {
      walletCalls++
      switch (method) {
        case 'eth_requestAccounts':
        case 'eth_accounts': return [payer]
        case 'eth_chainId': return network.hex
        case 'eth_sendTransaction': transfers++; return tx
        default: assert.fail(method)
      }
    } }
    if (recovery) assert.equal(helpers.recoveredTransactions(globalThis.localStorage, id, 8453)[id], tx)
    globalThis.checkoutFixture = {
      order, hash: recovery ? tx : '', picker: { provider },
      orderEffect: callback => { effect = callback },
      revision: [0, update => { revision = update(revision); cleanup = effect() }],
    }
    let tree
    function CaptureCheckout() {
      tree = GlobalMembership({ readerId: id })
      return null
    }
    renderToStaticMarkup(createElement(ReaderProvider, { view: { locale: 'en', localized: true, sitePolicy: 'global' } },
      createElement(CaptureCheckout)))
    calls.length = 0
    try {
      if (recovery) {
        find(tree, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
      } else {
        find(tree, node => node.type === 'button' && node.props.className === 'me-form-submit').props.onClick()
      }
      await drain()
      assert.equal(revision, 1)
      const ordersPath = '/reader-auth/payment-orders'
      assert.deepEqual(calls, [
        ['POST', ordersPath + '/' + id + '/transactions'],
        ['GET', '/reader-auth/membership'],
        ['GET', ordersPath],
      ])
      const submittedWalletCalls = walletCalls
      assert.equal(transfers, recovery ? 0 : 1)
      if (recovery) assert.equal(walletCalls, 0)
      t.mock.timers.tick(5000)
      await drain()
      assert.deepEqual(calls.slice(3), [['GET', ordersPath]])
      assert.equal(walletCalls, submittedWalletCalls)
    } finally {
      cleanup?.()
    }
  }
})

test('global login, library and membership exclude domestic UI across all first-render states and locales', async t => {
  t.after(() => {
    delete globalThis.readerFixture
    delete globalThis.methodsFixture
    delete globalThis.membershipFixture
    delete globalThis.location
  })
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { messagesFor } = await vite.ssrLoadModule('/src/features/i18n/catalog.ts')
  const { ReaderLogin } = await vite.ssrLoadModule('/src/features/reader/login.tsx')
  const { GuestLibrary } = await vite.ssrLoadModule('/src/features/reader/guest.tsx')
  const { GlobalMembership: Membership } = await vite.ssrLoadModule('/src/features/reader/global-membership.tsx')
  globalThis.location = new URL('https://reader.example/ja/me?payment=1')
  const account = {
    id, plan: 'plus', email: 'mail@example.test', wechatLinked: true,
    googleLinked: true, googleVerifiedEmail: 'google@example.test', wallets: [payer], pending: true, bookmarks: [], positions: [],
  }
  for (const locale of ['en', 'zh', 'ja', 'ko']) {
    const { t: copy } = messagesFor(locale)
    const render = (component, props) => renderToStaticMarkup(createElement(ReaderProvider,
      { view: { locale, localized: true, sitePolicy: 'global' } }, createElement(component, props)))
    const login = { returnTo: '/' + locale + '/me', wechat: 'conflict', chapters: [] }
    for (const state of [undefined, null, 'error']) {
      globalThis.readerFixture = state
      globalThis.methodsFixture = undefined
      const inactive = render(ReaderLogin, login)
      assert.match(inactive, /class="login-email-form"/)
      assert.doesNotMatch(inactive, noDomestic)
      assert.ok(!inactive.includes(copy('web3.google.signIn')))
      assert.doesNotMatch(render(GuestLibrary, { catalog: [] }), noDomestic)
    }
    globalThis.readerFixture = null
    globalThis.methodsFixture = { google: false, wallet: true }
    const walletOnly = render(ReaderLogin, login)
    assert.ok(walletOnly.includes(copy('web3.signInWallet')))
    assert.ok(!walletOnly.includes(copy('web3.google.signIn')))
    globalThis.methodsFixture = { google: true, wallet: false }
    const confirmed = render(ReaderLogin, { ...login, google: 'confirm-email' })
    assert.ok(confirmed.includes(copy('web3.google.confirmEmail')))
    assert.match(confirmed, /autocomplete="one-time-code"/i)
    assert.match(confirmed, /href="\/reader-auth\/google\/start\?locale=/)
    assert.doesNotMatch(confirmed, noDomestic)
    assert.ok(render(ReaderLogin, { ...login, google: 'conflict' }).includes(copy('web3.google.conflict')))

    globalThis.readerFixture = account
    globalThis.membershipFixture = contract.unavailableMembership
    const me = render(GuestLibrary, { catalog: [] })
    assert.doesNotMatch(me, noDomestic)
    for (const text of ['google@example.test', 'mail@example.test', payer, copy('billing.paymentsUnavailable')]) assert.ok(me.includes(text))
    assert.doesNotMatch(render(ReaderLogin, login), noDomestic)
    globalThis.membershipFixture = {
      ...contract.unavailableMembership, walletChainId: 8453, wallets: [payer], paymentAvailable: true,
      offers: [quote(8453), { ...quote(84532), plan: 'pro' }],
    }
    const web3 = render(Membership, { readerId: id })
    assert.doesNotMatch(web3, noDomestic)
    for (const text of [copy('web3.mainnet'), copy('web3.sepolia'), '1.230000', 'Plus', 'Pro']) assert.ok(web3.includes(text))
  }
})

test('EIP-6963 discovery accepts late wallets, replaces the fallback and stops listeners on cleanup', () => {
  const host = new EventTarget()
  const provider = { request() {} }
  host.ethereum = provider
  let wallets
  let requests = 0
  host.addEventListener('eip6963:requestProvider', () => { requests++ })
  const stop = helpers.watchWallets(host, next => { wallets = next })
  assert.deepEqual(wallets.map(wallet => wallet.id), ['injected'])
  function announce(uuid, name, provider) {
    host.dispatchEvent(new CustomEvent('eip6963:announceProvider', { detail: { info: { uuid, name }, provider } }))
  }
  announce('metamask', 'MetaMask', provider)
  announce('rabby', 'Rabby', { request() {} })
  announce('coinbase', 'Coinbase Wallet', { request() {} })
  host.dispatchEvent(new Event('focus'))
  assert.deepEqual(wallets.map(wallet => wallet.name), ['MetaMask', 'Rabby', 'Coinbase Wallet'])
  assert.equal(requests, 2)
  stop()
  announce('other', 'Other Wallet', { request() {} })
  assert.equal(wallets.length, 3)
})

test('USDC checkout validates both contracts, guards account and chain changes, and recovers without another transfer', async () => {
  const values = new Map()
  const storage = {
    getItem: key => values.get(key),
    setItem: (key, value) => values.set(key, value),
  }
  for (const chain of [8453, 84532]) {
    const order = quote(chain)
    const network = contract.baseNetworks[chain]
    const calls = []
    let current = '0x1'
    let account = payer
    let failSwitch = 4902
    let allowChange = true
    const provider = { async request({ method, params }) {
      calls.push({ method, params })
      switch (method) {
        case 'eth_requestAccounts': return [payer]
        case 'eth_accounts': return [account]
        case 'eth_chainId': return current
        case 'wallet_switchEthereumChain':
          if (failSwitch) throw { code: failSwitch }
          return
        case 'wallet_addEthereumChain':
          assert.deepEqual(params[0], {
            chainId: network.hex, chainName: network.name, nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
            rpcUrls: [network.rpc], blockExplorerUrls: [network.explorer],
          })
          if (allowChange) current = network.hex
          failSwitch = 0
          return
        case 'eth_sendTransaction':
          assert.deepEqual(params, [{
            from: payer, to: network.token, value: '0x0',
            data: '0xa9059cbb' + treasury.slice(2).padStart(64, '0') + (1230000n).toString(16).padStart(64, '0'),
          }])
          return tx
        default: assert.fail(method)
      }
    } }
    await assert.rejects(helpers.sendUSDC(provider, { ...order, token: treasury }), { code: 'invalidQuote' })
    await assert.rejects(helpers.sendUSDC(provider, { ...order, token_units: '1230001' }), { code: 'invalidQuote' })
    assert.equal(calls.length, 0)
    failSwitch = 4001
    await assert.rejects(helpers.sendUSDC(provider, order), { code: 'walletRejected' })
    failSwitch = 4902
    allowChange = false
    await assert.rejects(helpers.sendUSDC(provider, order), { code: 'walletNetwork' })
    current = network.hex
    account = treasury
    await assert.rejects(helpers.sendUSDC(provider, order), { code: 'walletChanged' })
    assert.equal(calls.filter(call => call.method === 'eth_sendTransaction').length, 0)
    account = payer
    current = '0x1'
    allowChange = true
    failSwitch = 4902
    assert.equal(await helpers.broadcastOnce(storage, id, order, provider), tx)
    // The transaction survives a page reload and can be submitted after an HTTP failure.
    assert.equal(helpers.recoveredTransactions(storage, id, chain)[order.id], tx)
    assert.equal(await helpers.broadcastOnce(storage, id, order, provider), tx)
    assert.equal(calls.filter(call => call.method === 'eth_sendTransaction').length, 1)
    assert.deepEqual(helpers.recoveredTransactions(storage, 'another-reader', chain), {})
  }
})

const plusPass = { plan: 'plus', currency: 'USD', amountMinor: 499, credits: 125, termHours: 720, environment: 'sandbox' }
const proPass = { ...plusPass, plan: 'pro', amountMinor: 1999, credits: 625 }
const start = '2026-12-01T00:00:00Z'
const end = '2026-12-31T00:00:00Z'
const paidPass = { ...plusPass, id, orderId: 'ORDER1', status: 'paid',
  createdAt: start, capturedAt: start, startsAt: start, endsAt: end, refundedAt: null }
const pendingPass = { ...paidPass, status: 'pending', capturedAt: null, startsAt: null, endsAt: null }
const wireMembership = () => ({ ...contract.unavailableMembership, plan: 'plus', periodStart: start, periodEnd: end, credits: 125, walletChainId: undefined })

test('normalizes old, valid, and malformed PayPal projections and bounded order histories', () => {
  const old = wireMembership()
  delete old.paypalAvailable
  delete old.paypalOffers
  assert.deepEqual(contract.globalMembership(old), wireMembership())
  const enabled = { ...old, paypalAvailable: true, paypalOffers: [{ ...plusPass, extra: 'ignored' }, proPass] }
  assert.deepEqual(contract.globalMembership(enabled).paypalOffers, [plusPass, proPass])
  for (const malformed of [
    { paypalAvailable: true }, { paypalAvailable: 'true', paypalOffers: [plusPass, proPass] },
    { paypalAvailable: true, paypalOffers: [plusPass, plusPass] },
    { paypalAvailable: true, paypalOffers: [plusPass, { ...proPass, environment: 'live' }] },
    { paypalAvailable: true, paypalOffers: [plusPass, { ...proPass, amountMinor: Infinity }] },
    { paypalAvailable: false, paypalOffers: [plusPass, proPass] },
  ]) assert.deepEqual(contract.globalMembership({ ...old, ...malformed }), wireMembership())

  const history = Array.from({ length: 20 }, (_, index) => ({
    ...paidPass, id: id.slice(0, -2) + String(index).padStart(2, '0'), orderId: 'ORDER' + index,
  }))
  assert.deepEqual(contract.payPalHistory({ orders: history }), history)
  assert.equal(contract.payPalHistory({ orders: [...history, paidPass] }), undefined)
  assert.deepEqual(contract.payPalCapture({ order: pendingPass }, 'ORDER1'), pendingPass)
  assert.equal(contract.payPalCapture({ order: paidPass }, 'ORDER2'), undefined)
  for (const invalid of [
    { endsAt: start }, { startsAt: null }, { orderId: null }, { amountMinor: 0 },
    { currency: 'EUR' }, { refundedAt: end }, { status: 'cancelled' }, { createdAt: 'not a date' },
  ]) assert.equal(contract.payPalCapture({ order: { ...paidPass, ...invalid } }, 'ORDER1'), undefined)
})

test('checks the complete PayPal approval origin and token before allowing navigation', async () => {
  const origin = 'https://checkout.sandbox.example.test'
  const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(origin))).toString('hex')
  const digests = { sandbox: digest, live: '' }
  const approveUrl = origin + '/checkout?token=ORDER1'
  const verify = (url, environment = 'sandbox') => contract.payPalApproval({ orderId: 'ORDER1', approveUrl: url }, environment, digests)
  assert.equal(await verify(approveUrl), approveUrl)
  assert.equal(await contract.payPalApproval({ orderId: 'ORDER1', approveUrl }, 'sandbox'), undefined)
  assert.equal(await verify(approveUrl, 'live'), undefined)
  for (const invalid of [
    'http://checkout.sandbox.example.test/checkout', '//checkout.sandbox.example.test/checkout',
    'https://user@checkout.sandbox.example.test/checkout', origin + ':443/checkout',
    origin + '.invalid/checkout', origin + '/checkout#', origin + '\\checkout',
    origin + '/checkout?token=ORDER2', approveUrl + '&token=ORDER1', 'javascript:void(0)',
  ]) assert.equal(await verify(invalid), undefined, invalid)
})

test('renders only available payment methods and shows localized PayPal passes and history', async t => {
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { GlobalMembership } = await vite.ssrLoadModule('/src/features/reader/global-membership.tsx')
  const { messagesFor } = await vite.ssrLoadModule('/src/features/i18n/catalog.ts')
  t.after(() => {
    for (const key of ['membershipFixture', 'web3HistoryFixture', 'paypalHistoryFixture']) delete globalThis[key]
  })
  function render(locale = 'en') {
    return renderToStaticMarkup(createElement(ReaderProvider, { view: { locale, localized: true, sitePolicy: 'global' } },
      createElement(GlobalMembership, { readerId: id })))
  }
  globalThis.membershipFixture = wireMembership()
  assert.match(render(), /Payments are temporarily unavailable/)
  globalThis.web3HistoryFixture = [quote(8453)]
  const history = render()
  assert.match(history, /web3-history/)
  assert.doesNotMatch(history, /web3-fields|web3-quote|paypal-membership/)
  delete globalThis.web3HistoryFixture

  globalThis.membershipFixture = { ...wireMembership(), paymentAvailable: true, offers: [quote(8453)], wallets: [payer] }
  assert.match(render(), /web3-fields/)
  assert.doesNotMatch(render(), /paypal-membership|Payments are temporarily unavailable/)

  globalThis.membershipFixture = { ...wireMembership(), paypalAvailable: true, paypalOffers: [plusPass, proPass] }
  globalThis.paypalHistoryFixture = [paidPass]
  for (const locale of ['en', 'zh', 'ja', 'ko']) {
    const { t: copy } = messagesFor(locale)
    const html = render(locale)
    for (const key of ['paypal.title', 'paypal.sandbox', 'paypal.oneTime', 'paypal.pass.plus', 'paypal.pass.pro', 'paypal.pay', 'paypal.history', 'paypal.status.paid']) {
      assert.ok(html.includes(copy(key)), locale + ': ' + key)
    }
    assert.match(html, /4\.99.*USD/)
    assert.match(html, /UTC/)
    assert.doesNotMatch(html, /web3-fields|web3-history/)
    assert.ok(!html.includes(copy('billing.paymentsUnavailable')))
  }
})

test('return controller survives effect replay, retries a pending order and preserves unrelated URL state', async t => {
  const { ReaderProvider } = await vite.ssrLoadModule('/src/features/i18n/provider.tsx')
  const { PayPalMembership } = await vite.ssrLoadModule('/src/features/reader/paypal-membership.tsx')
  const { payPalReturn } = await vite.ssrLoadModule('/src/features/reader/paypal-return.ts')
  const origin = 'https://reader.example.test'
  let current = new URL('/en/me?view=credits&paypal=return&token=ORDER1&PayerID=ignored#usage', origin)
  const historyState = { saved: true }
  globalThis.window = {
    get location() { return current },
    history: { state: historyState, replaceState(state, _, url) {
      assert.equal(state, historyState)
      current = new URL(url)
    } },
  }
  t.after(() => {
    for (const key of ['window', 'paypalNoticeFixture', 'paypalEffectFixture', 'paypalRetryFixture']) delete globalThis[key]
  })
  const captures = []
  let finishCapture
  t.mock.method(globalThis, 'fetch', async (path, init) => {
    if (path === '/reader-auth/state') return Response.json({ id })
    captures.push(path)
    assert.equal(path, '/reader-auth/paypal/orders/ORDER1/capture')
    assert.equal(init.headers['X-Reader-ID'], id)
    assert.deepEqual(JSON.parse(init.body), {})
    return new Promise(resolve => { finishCapture = resolve })
  })
  const notices = []
  let effect
  let reloads = 0
  globalThis.paypalNoticeFixture = [undefined, notice => notices.push(notice)]
  globalThis.paypalEffectFixture = callback => { effect = callback }
  renderToStaticMarkup(createElement(ReaderProvider, { view: { locale: 'en', localized: true, sitePolicy: 'global' } },
    createElement(PayPalMembership, { readerId: id, revision: 0, reload: () => { reloads++ } })))
  const drain = () => new Promise(resolve => setImmediate(resolve))
  const first = effect()
  first()
  const replay = effect()
  assert.equal(captures.length, 1)
  finishCapture(Response.json({ order: pendingPass }, { status: 202 }))
  await drain()
  assert.deepEqual(notices.at(-1), { key: 'paypal.pending', retryToken: 'ORDER1' })
  replay()
  assert.equal(payPalReturn(current).token, 'ORDER1')

  // The explicit retry reuses the order ID and may receive a pass fulfilled by a webhook.
  let tree
  let clean
  let captureEffect
  globalThis.paypalNoticeFixture = [notices.at(-1), notice => notices.push(notice)]
  globalThis.paypalEffectFixture = callback => { captureEffect = callback }
  globalThis.paypalRetryFixture = [0, () => { clean = captureEffect() }]
  function CapturePayPal() {
    tree = PayPalMembership({ readerId: id, revision: 0, reload: () => { reloads++ } })
    return null
  }
  renderToStaticMarkup(createElement(ReaderProvider, { view: { locale: 'en', localized: true, sitePolicy: 'global' } },
    createElement(CapturePayPal)))
  const notice = tree.props.children[1]
  notice.props.children[1].props.onClick()
  assert.equal(captures.length, 2)
  const future = '2099-01-01T00:00:00Z'
  finishCapture(Response.json({ order: { ...paidPass, startsAt: future, endsAt: '2099-01-31T00:00:00Z' } }))
  await drain()
  clean()
  assert.equal(captures.length, 2)
  assert.deepEqual(notices.at(-1), { key: 'paypal.scheduled', startsAt: future })
  assert.equal(current.href, origin + '/en/me?view=credits#usage')
  assert.equal(captureEffect(), undefined)
  assert.equal(reloads, 1)

  current = new URL('/ko/me?paypal=cancel&token=ORDER1', origin)
  captureEffect()
  assert.equal(notices.at(-1).key, 'paypal.cancelled')
  assert.equal(current.href, origin + '/ko/me')
  current = new URL('/ja/me?paypal=return&token=ORDER1&token=ORDER2', origin)
  captureEffect()
  assert.equal(notices.at(-1).key, 'paypal.error.invalidReturn')
  assert.equal(current.href, origin + '/ja/me')
  assert.equal(captures.length, 2)
  assert.equal(payPalReturn(new URL('/en/login?paypal=return&token=ORDER1', origin)), undefined)
})
