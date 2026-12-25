import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'

import { chromium } from 'playwright-core'

const repoRoot = fileURLToPath(new URL('../../../../../', import.meta.url))
const reader = 'd42fd41a-90b6-46f0-9a2a-e0e0b24f5def'
const orderID = 'd42fd41a-90b6-46f0-9a2a-e0e0b24f5daa'
const payer = '0x' + '1'.repeat(40)
const treasury = '0x' + '2'.repeat(40)
const transaction = '0x' + '3'.repeat(64)
const token = 'a'.repeat(64)
const offer = { id: orderID, token_units: '50000', payer, treasury, chain_id: 84532,
  token: '0x036cbd53842c5426634e7929541ec2318f3dcf7e',
  created_at: new Date().toISOString(), expires_at: new Date(Date.now() + 300000).toISOString() }
let created = false
let submitted = false
let receiptChecks = 0
const fixture = createServer(async (req, res) => {
  const reply = (data) => res.setHeader('Content-Type', 'application/json').end(JSON.stringify(data))
  const collection = '/api/v1/global-reader/test-payment-orders'
  const session = '/api/v1/global-reader/session'
  if (req.url === session && req.headers.authorization === 'Bearer ' + token)
    return reply({ id: reader, membership: { tier: 'free', credits: '0' } })
  if (req.url === collection + '/offer') return reply({ token_units: offer.token_units, credits: '1' })
  if (req.url === collection && req.method === 'GET') return reply(created ? [offer] : [])
  if (req.url === collection && req.method === 'POST') {
    let body = ''
    for await (const chunk of req) body += chunk
    assert.equal(JSON.parse(body).payer, payer)
    assert.equal(req.headers['x-reader-id'], reader)
    created = true
    return reply(offer)
  }
  if (req.url === collection + '/' + orderID) return reply({
    ...offer, attempts: submitted ? [{ tx_hash: transaction, status: ++receiptChecks === 1 ? 'confirming' : 'verified', evidence: { receipt_block: 100, latest_block: 140, finalized_block: 90 } }] : [],
  })
  if (req.url === collection + '/' + orderID + '/transactions' && req.method === 'POST') {
    let body = ''
    for await (const chunk of req) body += chunk
    assert.equal(JSON.parse(body).tx_hash, transaction)
    submitted = true
    res.statusCode = 202
    return res.end()
  }
  res.statusCode = 404
  return res.end()
})
fixture.listen(0, '127.0.0.1')
await once(fixture, 'listening')
const portProbe = createServer()
portProbe.listen(0, '127.0.0.1')
await once(portProbe, 'listening')
const port = String(portProbe.address().port)
await new Promise(resolve => portProbe.close(resolve))
const listener = 'http://127.0.0.1:' + port
const origin = 'https://folio.example.test'
const processServer = spawn(process.execPath, ['apps/web/sites/global/dist/reader-api/reader-api.js'], {
  cwd: repoRoot, stdio: ['ignore', 'inherit', 'inherit'],
  env: { ...process.env, SITE_URL: origin, READER_API_PORT: port,
    KNOWLEDGE_API_URL: 'http://127.0.0.1:' + fixture.address().port,
    FOLIO_GLOBAL_PUBLIC_ONLY: 'true', FOLIO_GLOBAL_READER: 'true',
    WALLET_CHAIN_ID: '84532', GLOBAL_TEST_PAYMENT_ENABLED: 'true' },
})
let browser
try {
  let ready = false
  for (let attempts = 0; attempts < 30 && !ready; attempts++) {
    ready = await fetch(listener + '/healthz').then(r => r.ok).catch(() => false)
    if (!ready) await delay(100)
  }
  assert.equal(ready, true, 'reader API did not start')
  browser = await chromium.launch({ executablePath: process.env.CHROMIUM_EXECUTABLE })
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  await context.addCookies([{ name: '__Host-folio_global_reader', value: token, url: origin, secure: true, httpOnly: true, sameSite: 'Lax' }])
  await context.addInitScript(({ payer, transaction }) => {
    let chain = '0x1'
    let added = false
    window.walletNetworkCalls = []
    const provider = {
      async request({ method, params }) {
        if (['eth_requestAccounts', 'eth_accounts'].includes(method)) return [payer]
        if (method === 'eth_chainId') return chain
        if (method === 'wallet_switchEthereumChain') {
          window.walletNetworkCalls.push([method, params[0].chainId])
          if (window.rejectSwitch) throw Object.assign(new Error('Rejected'), { code: 4001 })
          if (!added) throw Object.assign(new Error('Unrecognized chain'), { code: 4902 })
          chain = params[0].chainId
          return null
        }
        if (method === 'wallet_addEthereumChain') {
          window.walletNetworkCalls.push([method, params[0].chainId])
          if (params[0].rpcUrls[0] !== 'https://sepolia.base.org') throw new Error('Wrong RPC')
          added = true
          return null
        }
        if (method === 'eth_sendTransaction') {
          window.requestedTestTransfer = params[0]
          return transaction
        }
        throw new Error('Unexpected wallet call: ' + method)
      },
    }
    if (new URL(location.href).searchParams.has('legacy')) {
      window.ethereum = provider
      return
    }
    window.ethereum = {
      request() { throw new Error('The unselected legacy provider must not be called') },
    }
    window.addEventListener('eip6963:requestProvider', () => {
      function announce(name, uuid, injected) {
        window.dispatchEvent(new CustomEvent('eip6963:announceProvider', {
          detail: { info: { name, uuid, rdns: 'test.wallet', icon: '' }, provider: injected },
        }))
      }
      announce('Other Wallet', 'caa553f8-6368-4595-9f80-85ca929f1ed5', window.ethereum)
      setTimeout(() => {
        announce('Preferred Wallet', '75e50bf6-0bd4-4341-9ac5-9d5406a1fdcf', provider)
        announce('Preferred Wallet', '75e50bf6-0bd4-4341-9ac5-9d5406a1fdcf', provider)
      }, 450)
    })
  }, { payer, transaction })
  await context.route(origin + '/**', async route => {
    const request = route.request()
    const url = new URL(request.url())
    const response = await fetch(listener + url.pathname + url.search, {
      method: request.method(), headers: await request.allHeaders(),
      body: request.postDataBuffer() || undefined, redirect: 'manual',
    })
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()) })
  })
  const page = await context.newPage()
  await page.goto(origin + '/en/account')
  await page.getByRole('link', { name: 'Upgrade to Plus' }).tap()
  assert.equal(new URL(page.url()).hash, '#test-payment')
  await page.getByText('0.05 test USDC · 1 test credit included').waitFor()
  await page.getByRole('button', { name: 'Continue to payment' }).tap()
  const picker = page.getByRole('dialog', { name: 'Choose a wallet' })
  await picker.getByRole('button', { name: 'Preferred Wallet' }).waitFor()
  assert.equal(await picker.getByRole('button', { name: 'Preferred Wallet' }).count(), 1)
  assert.equal(await picker.getByRole('button', { name: 'Other Wallet' }).count(), 1)
  assert.equal(await picker.getByRole('button', { name: 'Browser wallet' }).count(), 0)
  await picker.getByRole('button', { name: 'Preferred Wallet' }).tap()
  await page.locator('[data-quote="amount"]').getByText('0.05 test USDC', { exact: true }).waitFor()
  assert.deepEqual(await page.evaluate(() => window.walletNetworkCalls), [
    ['wallet_switchEthereumChain', '0x14a34'],
    ['wallet_addEthereumChain', '0x14a34'],
    ['wallet_switchEthereumChain', '0x14a34'],
  ])
  await page.getByRole('button', { name: 'Confirm testnet transfer' }).tap()
  await picker.getByRole('button', { name: 'Preferred Wallet' }).tap()
  await page.getByText(/41 confirmations/).waitFor()
  assert.equal(await page.getByRole('link', { name: 'View transaction on BaseScan' }).getAttribute('href'),
    'https://sepolia.basescan.org/tx/' + transaction)
  await page.getByText(/Testnet transfer verified/).waitFor()
  await page.getByRole('link', { name: 'View membership' }).waitFor()
  const transfer = await page.evaluate(() => window.requestedTestTransfer)
  assert.equal(transfer.from, payer)
  assert.equal(transfer.to, offer.token)
  assert.equal(transfer.data, '0xa9059cbb' + treasury.slice(2).padStart(64, '0') + 'c350'.padStart(64, '0'))
  await page.reload()
  await page.getByText(/Testnet transfer verified/).waitFor()
  assert.equal(await page.getByRole('button', { name: 'Confirm testnet transfer' }).isVisible(), false)
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth === innerWidth), true)
  await context.clearCookies()
  await page.goto(origin + '/en/account?legacy')
  await page.getByRole('button', { name: 'Connect wallet' }).tap()
  await picker.getByRole('button', { name: 'Browser wallet' }).waitFor()
  await picker.getByRole('button', { name: 'Cancel' }).tap()
  await picker.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: 'Connect wallet' }).and(page.locator(':enabled')).waitFor()
  await page.evaluate(() => { window.rejectSwitch = true })
  await page.getByRole('button', { name: 'Connect wallet' }).tap()
  await picker.getByRole('button', { name: 'Browser wallet' }).tap()
  await page.getByText('Wallet sign-in was cancelled.').waitFor()
  assert.deepEqual(await page.evaluate(() => window.walletNetworkCalls), [
    ['wallet_switchEthereumChain', '0x14a34'],
  ])
  console.log('Passed legacy-wallet fallback and picker cancellation')
  console.log('Passed EIP-6963 wallet selection, delayed announcement deduplication, simulated transfer and order recovery at 390 px')
} finally {
  await browser?.close()
  processServer.kill()
  fixture.close()
}
