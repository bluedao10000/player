import { baseNetworks, isAddress, isOrderId, isTxHash, validOrder, type BaseChain, type Order } from './web3-contract'

export interface WalletProvider {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>
}
export type WalletOption = { id: string; name: string; provider: WalletProvider }
type ProviderWindow = Window & { ethereum?: WalletProvider }
export type WalletErrorCode = 'walletMissing' | 'walletRejected' | 'walletChanged' | 'walletNetwork' | 'invalidQuote'
export class WalletError extends Error {
  constructor(readonly code: WalletErrorCode) { super(code) }
}

function rpcCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined
}

export function watchWallets(host: ProviderWindow, update: (wallets: WalletOption[]) => void) {
  const wallets = new Map<string, WalletOption>()
  const emit = () => update([...wallets.values()])
  function announce(event: Event) {
    const detail = (event as CustomEvent).detail
    if (!detail || typeof detail.info?.uuid !== 'string' || typeof detail.info.name !== 'string' ||
      typeof detail.provider?.request !== 'function') return
    if (wallets.has(detail.info.uuid)) return
    for (const wallet of wallets.values()) {
      if (wallet.provider !== detail.provider) continue
      if (wallet.id !== 'injected') return
      wallets.delete(wallet.id)
    }
    wallets.set(detail.info.uuid, { id: detail.info.uuid, name: detail.info.name.slice(0, 100), provider: detail.provider })
    emit()
  }
  function discover() {
    if (host.ethereum && typeof host.ethereum.request === 'function' &&
      ![...wallets.values()].some(wallet => wallet.provider === host.ethereum)) {
      wallets.set('injected', { id: 'injected', name: '', provider: host.ethereum })
    }
    emit()
    host.dispatchEvent(new Event('eip6963:requestProvider'))
  }
  host.addEventListener('eip6963:announceProvider', announce)
  host.addEventListener('focus', discover)
  discover()
  return () => {
    host.removeEventListener('eip6963:announceProvider', announce)
    host.removeEventListener('focus', discover)
  }
}

async function account(provider: WalletProvider, ask: boolean) {
  const accounts = await provider.request({ method: ask ? 'eth_requestAccounts' : 'eth_accounts' })
  if (!Array.isArray(accounts) || !isAddress(accounts[0])) throw new WalletError('walletMissing')
  return accounts[0].toLowerCase()
}
export async function walletAccount(provider: WalletProvider) {
  try { return await account(provider, true) }
  catch (error) { throw rpcCode(error) === 4001 ? new WalletError('walletRejected') : error }
}

async function switchNetwork(provider: WalletProvider, chain: BaseChain) {
  const network = baseNetworks[chain]
  if (await provider.request({ method: 'eth_chainId' }) === network.hex) return
  const switchChain = () => provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: network.hex }] })
  try {
    await switchChain()
  } catch (error) {
    if (rpcCode(error) !== 4902) throw error
    await provider.request({
      method: 'wallet_addEthereumChain',
      params: [{
        chainId: network.hex, chainName: network.name,
        nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
        rpcUrls: [network.rpc], blockExplorerUrls: [network.explorer],
      }],
    })
    if (await provider.request({ method: 'eth_chainId' }) !== network.hex) await switchChain()
  }
}

async function assertWallet(provider: WalletProvider, chain: BaseChain, payer: string) {
  if (await provider.request({ method: 'eth_chainId' }) !== baseNetworks[chain].hex) throw new WalletError('walletNetwork')
  if (await account(provider, false) !== payer.toLowerCase()) throw new WalletError('walletChanged')
}

export async function signInWithWallet(
  provider: WalletProvider, chain: BaseChain,
  challenge: (address: string) => Promise<{ nonce: string; message: string }>,
  verify: (input: { nonce: string; signature: string }) => Promise<void>,
) {
  try {
    const payer = await walletAccount(provider)
    await switchNetwork(provider, chain)
    await assertWallet(provider, chain, payer)
    const proof = await challenge(payer)
    if (!proof || typeof proof.message !== 'string' || !/^[a-f0-9]{64}$/.test(proof.nonce)) throw new Error('Invalid challenge')
    await assertWallet(provider, chain, payer)
    const message = '0x' + Array.from(new TextEncoder().encode(proof.message), byte => byte.toString(16).padStart(2, '0')).join('')
    const signature = await provider.request({ method: 'personal_sign', params: [message, payer] })
    if (typeof signature !== 'string' || !/^0x[0-9a-f]{130}$/i.test(signature)) throw new Error('Invalid signature')
    await verify({ nonce: proof.nonce, signature })
  } catch (error) {
    throw rpcCode(error) === 4001 ? new WalletError('walletRejected') : error
  }
}

export function displayUSDC(units: string) {
  const amount = units.padStart(7, '0')
  return amount.slice(0, -6) + '.' + amount.slice(-6)
}

export async function sendUSDC(provider: WalletProvider, quote: Order, now = Date.now) {
  if (!validOrder(quote) || now() >= Date.parse(quote.expires_at)) throw new WalletError('invalidQuote')
  try {
    if (await walletAccount(provider) !== quote.payer.toLowerCase()) throw new WalletError('walletChanged')
    await switchNetwork(provider, quote.chain_id)
    await assertWallet(provider, quote.chain_id, quote.payer)
    if (now() >= Date.parse(quote.expires_at)) throw new WalletError('invalidQuote')
    const transfer = '0xa9059cbb' + quote.treasury.slice(2).toLowerCase().padStart(64, '0') +
      BigInt(quote.token_units).toString(16).padStart(64, '0')
    const hash = await provider.request({
      method: 'eth_sendTransaction',
      params: [{ from: quote.payer, to: baseNetworks[quote.chain_id].token, data: transfer, value: '0x0' }],
    })
    if (!isTxHash(hash)) throw new Error('Invalid transaction hash')
    return hash.toLowerCase()
  } catch (error) {
    throw rpcCode(error) === 4001 ? new WalletError('walletRejected') : error
  }
}

const recoveryKey = (reader: string, chain: BaseChain) => `folio.usdc.transactions:${reader}:${chain}`
export function recoveredTransactions(storage: Storage, reader: string, chain: BaseChain): Record<string, string> {
  const value: unknown = JSON.parse(storage.getItem(recoveryKey(reader, chain)) ?? '{}')
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).filter(([id, hash]) => isOrderId(id) && isTxHash(hash)))
    : {}
}
export function rememberTransaction(storage: Storage, reader: string, chain: BaseChain, id: string, hash: string) {
  if (!isOrderId(id) || !isTxHash(hash)) throw new Error('Invalid transaction record')
  storage.setItem(recoveryKey(reader, chain), JSON.stringify({ ...recoveredTransactions(storage, reader, chain), [id]: hash }))
}

export async function broadcastOnce(storage: Storage, reader: string, quote: Order, provider: WalletProvider) {
  const broadcast = async () => {
    const existing = recoveredTransactions(storage, reader, quote.chain_id)[quote.id]
    if (existing) return existing
    const hash = await sendUSDC(provider, quote)
    try { rememberTransaction(storage, reader, quote.chain_id, quote.id, hash) } catch {}
    return hash
  }
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  return locks ? locks.request(recoveryKey(reader, quote.chain_id), broadcast) : broadcast()
}
