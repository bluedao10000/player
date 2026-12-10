import { readBody } from '../../lib/request-body.server'
import { translate as t } from './locale'
import { escape } from './markup'
import { globalHome } from './paths'
import { renderGlobalPage } from './public.server'
import { globalSettings, type GlobalSettings } from './site.server'
import walletDiscovery from './wallet-discovery.js?raw'
import walletScript from './wallet-client.js?raw'
import paymentScript from './test-payment-client.js?raw'

export const accountPath = globalHome + 'account'
const cookieName = '__Host-folio_global_reader'
export const testPaymentPath = accountPath + '/test-payment-orders'
const walletPath = accountPath + '/wallet/'
const challengeCookie = '__Host-folio_global_wallet'
const linkChallengeCookie = '__Host-folio_global_wallet_link'
const baseSepolia = '84532'
const sessionPattern = /^[0-9a-f]{64}$/
const readerPattern = /^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/

export function globalWalletEnabled() {
  return globalSettings().walletEnabled
}

export function globalTestPaymentEnabled() {
  return globalSettings().testPaymentEnabled
}

function testPaymentPanel(settings: GlobalSettings, id: string) {
  if (!settings.testPaymentEnabled) return ''
  return `<section class="account-card" id="test-payment" data-reader="${id}" tabindex="-1" aria-labelledby="test-payment-title">
<h2 id="test-payment-title">Buy Plus on Base Sepolia</h2>
<p>One month of Plus in this test environment. Pay with test USDC from a linked wallet.</p>
<p id="test-payment-offer" role="status">Loading price…</p>
<button class="ui-btn" type="button" data-variant="primary" data-size="md" id="test-payment-create" disabled>Continue to payment</button>
<dl id="test-payment-quote" class="payment-quote" hidden>
<div><dt>Amount due</dt><dd data-quote="amount"></dd></div>
<div><dt>Network</dt><dd>Base Sepolia</dd></div>
<div><dt>Payer</dt><dd data-quote="payer"></dd></div>
<div><dt>Recipient</dt><dd data-quote="treasury"></dd></div>
<div><dt>Quote expires</dt><dd data-quote="expires"></dd></div>
</dl>
<div class="checkout-actions">
<button class="ui-btn" type="button" data-variant="primary" data-size="md" id="test-payment-confirm" hidden>Confirm testnet transfer</button>
<button class="ui-btn" type="button" id="test-payment-check" hidden>Check payment status</button></div>
<details id="test-payment-recovery" hidden><summary>Already sent a transfer?</summary>
<label for="test-payment-hash" hidden>Transaction hash</label>
<input id="test-payment-hash" hidden maxlength="66">
<button class="ui-btn" type="button" id="test-payment-submit" hidden>Submit transaction hash</button>
</details>
<div id="test-payment-progress" class="payment-quote" hidden>
<h3>Payment progress</h3>
<ol class="payment-steps">
<li data-payment-stage="sent">Transaction submitted</li>
<li data-payment-stage="included">Transfer confirmed in a block</li>
<li data-payment-stage="finalized">Network finality</li>
</ol>
<p id="test-payment-blocks"></p>
<a id="test-payment-explorer" target="_blank" rel="noopener noreferrer" hidden>View transaction on BaseScan</a></div>
<p id="test-payment-status" role="status"></p>
<a href="${accountPath}" class="ui-btn" data-variant="secondary" data-size="md" id="test-payment-membership" hidden>View membership</a>
<div id="test-payment-history" hidden><h3>Recent test orders</h3><ul></ul></div>
<script src="${testPaymentPath}/client.js" type="module"></script></section>`
}

function accountPage(settings: GlobalSettings, body: string, status = 200) {
  const picker = settings.walletEnabled ? `<dialog id="wallet-picker" aria-labelledby="wallet-picker-title">
<h2 id="wallet-picker-title">Choose a wallet</h2><p role="status"></p><ul></ul>
<form method="dialog"><button class="ui-btn" autofocus>Cancel</button></form></dialog>` : ''
  const response = renderGlobalPage(settings, accountPath, t('account'), `<div class="account-layout">${body}</div>${picker}`, status, undefined, false)
  response.headers.set('Cache-Control', 'private, no-store')
  response.headers.set('Referrer-Policy', 'no-referrer')
  return response
}

function emailFields(email: string, verify: boolean, reader?: string) {
  const link = reader !== undefined
  const issue = link ? 'link-code' : 'code'
  const complete = link ? 'link-email' : 'verify'
  const emailField = `<label for="reader-email">${t('email')}</label>
<input id="reader-email" type="email" name="email" maxlength="254" autocomplete="email" value="${escape(email)}" required>`
  const codeField = `<label for="reader-code">${t('code')}</label>
<input id="reader-code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required>`
  return `<form method="post" action="${accountPath}">${emailField}${verify ? codeField : ''}
${link ? `<input type="hidden" name="reader" value="${reader}">` : ''}
<button class="ui-btn" name="action" value="${verify ? complete : issue}">${verify ? (link ? 'Link email' : t('verifyCode')) : t('sendCode')}</button>
${verify ? `<button class="ui-btn" name="action" value="${issue}" formnovalidate>${t('sendCode')}</button>` : ''}</form>`
}

function walletPanel(settings: GlobalSettings, wallets?: unknown, reader?: string) {
  if (!settings.walletEnabled) return ''
  const walletList = Array.isArray(wallets) ? wallets.flatMap(value =>
    typeof value === 'string' && /^0x[0-9a-f]{40}$/.test(value)
      ? [`<li><span>${value}</span> <button class="ui-btn" type="button" data-unlink-wallet="${value}">Unlink</button></li>`] : []) : []
  return `<section class="account-card">
<h2>${reader ? 'Wallets' : t('walletSignIn')}</h2>
${walletList.length ? `<ul>${walletList.join('')}</ul>` : ''}
<p>${reader ? 'Link another wallet on Base Sepolia to this account.' : t('walletNetwork')}</p>
<button class="ui-btn" type="button" data-variant="primary" data-size="md" id="wallet-sign-in" data-chain="${baseSepolia}"${reader ? ` data-reader="${reader}"` : ''}>${reader ? 'Link a wallet' : t('walletConnect')}</button>
<p id="wallet-sign-in-status" role="status"></p>
<script src="${walletPath}client.js" type="module"></script></section>`
}

function form(settings: GlobalSettings, email = '', status = 200, message?: string, verify = false, reader?: string) {
  return accountPage(settings, `${!reader && !verify ? walletPanel(settings) : ''}<section class="account-card"><h2>${reader ? 'Link email' : t('emailSignIn')}</h2>
${message ? `<p role="status">${escape(message)}</p>` : ''}${emailFields(email, verify, reader)}</section>`, status)
}

function secureCookie(name: string, value: string, maxAge: number) {
  return `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; Secure; SameSite=Lax`
}

function redirect(token: string, maxAge: number) {
  return new Response(null, {
    status: 303,
    headers: {
      Location: accountPath,
      'Cache-Control': 'private, no-store',
      'Set-Cookie': secureCookie(cookieName, token, maxAge),
    },
  })
}

function upstream(settings: GlobalSettings, action: string, token?: string, payload?: object, reader?: string) {
  return fetch(new URL('/api/v1/global-reader/' + action, settings.businessOrigin), {
    method: action === 'session' ? 'GET' : 'POST',
    headers: {
      ...(token ? { Authorization: 'Bearer ' + token } : {}),
      ...(reader ? { 'X-Reader-ID': reader } : {}),
      ...(payload ? { 'Content-Type': 'application/json' } : {}),
    },
    body: payload ? JSON.stringify(payload) : undefined,
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  })
}

function readCookie(request: Request, name: string) {
  const entries = request.headers.get('cookie')?.split(';') ?? []
  const entry = entries.find(value => value.trim().startsWith(name + '='))
  const value = entry?.trim().slice(name.length + 1)
  return value && sessionPattern.test(value) ? value : undefined
}

export async function globalAccount(request: Request, settings = globalSettings()) {
  const token = readCookie(request, cookieName)
  if (request.method === 'GET' || request.method === 'HEAD') {
    if (!token) return form(settings)
    try {
      const session = await upstream(settings, 'session', token)
      if (session.status === 401) return redirect('', 0)
      if (!session.ok) return form(settings, '', 503, t('authUnavailable'))
      const { id, membership, has_email: hasEmail, wallets } = await session.json()
      if (typeof id !== 'string' || !readerPattern.test(id)) return form(settings, '', 503, t('authUnavailable'))
      const tier = membership?.tier === 'plus' ? 'Plus (test)' : 'Free'
      const creditUnits = typeof membership?.credits === 'string' && /^-?[0-9]{1,30}$/.test(membership.credits)
        ? new Intl.NumberFormat('en').format(BigInt(membership.credits)) : '0'
      const end = typeof membership?.ends_at === 'string' ? new Date(membership.ends_at) : undefined
      const renews = end && Number.isFinite(end.getTime())
        ? `<p>Access through ${new Intl.DateTimeFormat('en', { dateStyle: 'long', timeZone: 'UTC' }).format(end)} UTC</p>` : ''
      return accountPage(settings, `<section class="account-card"><h2>Membership</h2><dl class="payment-quote">
<div><dt>Current plan</dt><dd>${tier}</dd></div>
<div><dt>Credit balance</dt><dd>${creditUnits}</dd></div>
</dl>${renews}${settings.testPaymentEnabled ? `<a class="ui-btn" data-variant="primary" data-size="md" href="#test-payment">${tier === 'Free' ? 'Upgrade to Plus' : 'Extend Plus'}</a>` : ''}
</section>${walletPanel(settings, wallets, id)}${testPaymentPanel(settings, id)}
${hasEmail === false ? `<section class="account-card"><h2>Add a recovery email</h2>${emailFields('', false, id)}</section>` : ''}
<form method="post" action="${accountPath}"><input type="hidden" name="reader" value="${id}">
<button class="ui-btn" name="action" value="logout">${t('signOut')}</button></form>`)
    } catch {
      return form(settings, '', 503, t('authUnavailable'))
    }
  }
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { Allow: 'GET, HEAD, POST' } })
  if (request.headers.get('origin') !== settings.siteOrigin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded')
    return new Response(null, { status: 403, headers: { 'Cache-Control': 'private, no-store' } })
  let params: URLSearchParams
  try {
    params = new URLSearchParams(await readBody(request, 2048))
  } catch {
    return new Response(null, { status: 413, headers: { 'Cache-Control': 'private, no-store' } })
  }
  const action = params.get('action')
  try {
    if (action === 'logout') {
      if (!token) return redirect('', 0)
      const reader = params.get('reader') ?? ''
      if (!readerPattern.test(reader)) return form(settings, '', 400, t('authUnavailable'))
      const res = await upstream(settings, 'logout', token, undefined, reader)
      return res.ok || res.status === 401 ? redirect('', 0) : form(settings, '', 503, t('authUnavailable'))
    }
    const link = action === 'link-email' || action === 'link-code'
    if (action !== 'code' && action !== 'verify' && !link) return form(settings, '', 400, t('emailInvalid'))
    const reader = link ? params.get('reader') ?? '' : undefined
    const verifying = action === 'verify' || action === 'link-email'
    if (link && (!token || !reader || !readerPattern.test(reader))) return form(settings, '', 403, t('authUnavailable'))
    if (token && !link) return redirect(token, 2592000)
    const email = params.get('email')?.trim().slice(0, 255) ?? ''
    if (!email || email.length > 254) return form(settings, '', 400, t('emailInvalid'), verifying, reader)
    const code = params.get('code') ?? ''
    if (verifying && !/^[0-9]{6}$/.test(code)) return form(settings, email, 400, t('codeInvalid'), true, reader)
    const res = await upstream(settings, verifying ? (link ? 'email/link' : 'verify') : 'code',
      link ? token : undefined, verifying ? { email, code } : { email }, reader)
    if (res.status === 400) return form(settings, email, 400, t(verifying ? 'codeInvalid' : 'emailInvalid'), verifying, reader)
    if (res.status === 409 && link) return form(settings, email, 409, 'This email is already linked to an account.', true, reader)
    if (res.status === 429) {
      const response = form(settings, email, 429, t('tryLater'), true, reader)
      response.headers.set('Retry-After', '60')
      return response
    }
    if (!res.ok) return form(settings, email, 503, t('authUnavailable'), verifying, reader)
    if (!verifying) return form(settings, email, 200, t('codeSent'), true, reader)
    if (link && token) return redirect(token, 2592000)
    const result = await res.json()
    if (typeof result.token !== 'string' || !sessionPattern.test(result.token)) return form(settings, email, 503, t('authUnavailable'), true)
    return redirect(result.token, 2592000)
  } catch {
    return form(settings, '', 503, t('authUnavailable'))
  }
}

export async function globalWallet(request: Request, action: string, settings = globalSettings()) {
  const headers = new Headers({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' })
  const reply = (status: number) => new Response(null, { status, headers })
  if (['client.js', 'discovery.js'].includes(action) && ['GET', 'HEAD'].includes(request.method)) {
    headers.set('Content-Type', 'text/javascript; charset=utf-8')
    return new Response(action === 'discovery.js' ? walletDiscovery : walletScript, { headers })
  }
  const link = action === 'link/challenge' || action === 'link/verify'
  const unlink = action === 'unlink'
  const verify = action === 'verify' || action === 'link/verify'
  if (action !== 'challenge' && action !== 'verify' && !link && !unlink) return reply(404)
  if (request.method !== 'POST') return reply(405)
  if (request.headers.get('origin') !== settings.siteOrigin ||
      request.headers.get('content-type')?.split(';')[0] !== 'application/json') return reply(403)
  const token = readCookie(request, cookieName)
  const reader = request.headers.get('x-reader-id') ?? ''
  if (link || unlink) {
    if (!token || !readerPattern.test(reader)) return reply(401)
  } else if (token) return reply(409)
  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(await readBody(request, 2048))
    if (!payload || Array.isArray(payload) || typeof payload !== 'object') return reply(400)
  } catch {
    return reply(400)
  }
  const challengeName = link ? linkChallengeCookie : challengeCookie
  const nonce = readCookie(request, challengeName)
  if (verify && !nonce) return reply(400)
  try {
    const input = unlink ? { address: payload.address } :
      verify ? { nonce, signature: payload.signature } : { address: payload.address, chainId: payload.chainId }
    const res = await upstream(settings, 'wallet/' + action, token, input, (link || unlink) ? reader : undefined)
    if (res.status === 429) headers.set('Retry-After', '60')
    if (!res.ok) return reply([400, 401, 409, 429].includes(res.status) ? res.status : 503)
    if (unlink || (verify && link)) {
      if (link) headers.set('Set-Cookie', secureCookie(challengeName, '', 0))
      return reply(204)
    }
    const data = await res.json()
    if (!verify) {
      if (typeof data.nonce !== 'string' || !sessionPattern.test(data.nonce) || typeof data.message !== 'string') return reply(503)
      headers.set('Set-Cookie', secureCookie(challengeName, data.nonce, 300))
      headers.set('Content-Type', 'application/json')
      return new Response(JSON.stringify({ message: data.message }), { status: 201, headers })
    }
    if (typeof data.token !== 'string' || !sessionPattern.test(data.token)) return reply(503)
    headers.append('Set-Cookie', secureCookie(challengeCookie, '', 0))
    headers.append('Set-Cookie', secureCookie(cookieName, data.token, 2592000))
    return reply(204)
  } catch {
    return reply(503)
  }
}

export async function globalTestPayment(request: Request, path: string, settings = globalSettings()) {
  const headers = new Headers({
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Robots-Tag': 'noindex',
  })
  const reply = (status: number) => new Response(null, { status, headers })
  if (path === '/client.js' && ['GET', 'HEAD'].includes(request.method)) {
    headers.set('Content-Type', 'text/javascript; charset=utf-8')
    return new Response(paymentScript, { headers })
  }
  const token = readCookie(request, cookieName)
  if (!token) return reply(401)
  const post = request.method === 'POST'
  const method = request.method === 'HEAD' ? 'GET' : request.method
  const id = path.split('/')[1]
  const allowed = post ? path === '' || (readerPattern.test(id) && path === '/' + id + '/transactions')
    : method === 'GET' && (path === '' || path === '/offer' || (readerPattern.test(id) && path === '/' + id))
  if (!allowed) return reply(404)
  const reader = request.headers.get('x-reader-id') ?? ''
  if (post && (request.headers.get('origin') !== settings.siteOrigin ||
    request.headers.get('content-type')?.split(';')[0] !== 'application/json' || !readerPattern.test(reader))) return reply(403)
  let body: string | undefined
  if (post) {
    try {
      body = await readBody(request, 2048)
    } catch {
      return reply(413)
    }
  }
  try {
    const upstream = await fetch(new URL('/api/v1/global-reader/test-payment-orders' + path, settings.businessOrigin), {
      method,
      headers: {
        Authorization: 'Bearer ' + token,
        ...(post ? { 'X-Reader-ID': reader, 'Content-Type': 'application/json' } : {}),
      },
      body,
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    })
    headers.set('Content-Type', 'application/json')
    return new Response(upstream.body, { status: upstream.status, headers })
  } catch {
    return reply(503)
  }
}
