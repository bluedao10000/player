import { useEffect, useState } from 'react'
import { useMessages } from '../i18n/provider'
import { identityChanged, ReaderRequestError, request } from './account'
import { isBaseChain, type BaseChain } from './web3-contract'
import { signInWithWallet, WalletError, watchWallets, type WalletOption } from './wallet-browser'

export function useGlobalMethods(enabled: boolean) {
  const [methods, setMethods] = useState<{ google: boolean; wallet: boolean }>()
  useEffect(() => {
    if (!enabled) return
    const abort = new AbortController()
    let revision = 0
    async function load() {
      const current = ++revision
      const data = await request('methods', undefined, undefined, false, abort.signal).catch(() => null)
      if (!abort.signal.aborted && current === revision) setMethods({ google: data?.google === true, wallet: data?.wallet === true })
    }
    void load()
    window.addEventListener('focus', load)
    return () => { abort.abort(); window.removeEventListener('focus', load) }
  }, [enabled])
  return enabled ? methods : undefined
}

export function useWalletPicker(enabled: boolean) {
  const [wallets, setWallets] = useState<WalletOption[]>([])
  const [selected, setSelected] = useState('')
  useEffect(() => enabled ? watchWallets(window, setWallets) : undefined, [enabled])
  return { wallets, selected, setSelected, provider: wallets.find(wallet => wallet.id === selected)?.provider }
}
export type Picker = ReturnType<typeof useWalletPicker>

export function WalletPicker({ picker, disabled }: { picker: Picker; disabled?: boolean }) {
  const { t } = useMessages()
  return <label>
    <span>{t('web3.selectWallet')}</span>
    <select disabled={disabled} value={picker.selected} onChange={event => picker.setSelected(event.target.value)}>
      <option value="">{t(picker.wallets.length ? 'web3.selectWallet' : 'web3.noWallets')}</option>
      {picker.wallets.map(wallet => <option key={wallet.id} value={wallet.id}>{wallet.name || t('web3.injectedWallet')}</option>)}
    </select>
  </label>
}

export function web3Error(error: unknown, t: ReturnType<typeof useMessages>['t']) {
  if (error instanceof WalletError) return t(`web3.${error.code}`)
  if (error instanceof ReaderRequestError) {
    if (error.message === 'payment_unavailable') return t('web3.unavailable')
    if (error.message === 'invalid_request') return t('web3.invalidQuote')
    if (error.status === 429) return t('auth.tryLater')
    if (error.status === 401) return t('billing.authRequired')
    if (error.status === 409) return t('web3.conflict')
    if (error.status === 404) return t('web3.notFound')
  }
  return t('web3.failed')
}

const defaultChain = import.meta.env.FOLIO_WALLET_CHAIN === '84532' ? 84532 : 8453
export function WalletAuth({ readerId, configuredChain }: { readerId?: string; configuredChain?: BaseChain }) {
  const { t } = useMessages()
  const [open, setOpen] = useState(false)
  const [chain, setChain] = useState<BaseChain>(defaultChain)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const picker = useWalletPicker(open)
  const network = configuredChain ?? chain
  const label = readerId ? 'web3.linkWallet' : 'web3.signInWallet'

  async function sign() {
    if (!picker.provider || busy) return
    setBusy(true)
    setError('')
    const path = readerId ? 'wallet/link/' : 'wallet/'
    try {
      await signInWithWallet(picker.provider, network,
        address => request(path + 'challenge', { address, chainId: network }, readerId),
        proof => request(path + 'verify', proof, readerId))
      setOpen(false)
      await identityChanged()
    } catch (error) { setError(web3Error(error, t)) }
    finally { setBusy(false) }
  }
  return <div className="web3-wallet">
    <button type="button" className="me-pill-btn" aria-expanded={open} onClick={() => setOpen(!open)}>{t(label)}</button>
    {open && <div className="web3-fields">
      <WalletPicker picker={picker} disabled={busy} />
      {!configuredChain && <label>
        <span>{t('web3.network')}</span>
        <select value={chain} disabled={busy} onChange={event => {
          const next = Number(event.target.value)
          if (isBaseChain(next)) setChain(next)
        }}>
          <option value={8453}>{t('web3.mainnet')}</option>
          <option value={84532}>{t('web3.sepolia')}</option>
        </select>
      </label>}
      <button type="button" className="me-form-submit" disabled={busy || !picker.provider} onClick={() => void sign()}>
        {t(busy ? 'auth.verifying' : 'web3.signMessage')}
      </button>
    </div>}
    {error && <p className="reader-alert" role="alert">{error}</p>}
  </div>
}
