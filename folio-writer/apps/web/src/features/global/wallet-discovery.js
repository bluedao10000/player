// EIP-6963 providers are announced asynchronously, including after first paint.
const providers = new Map()
const subscribers = new Set()
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i

window.addEventListener('eip6963:announceProvider', (event) => {
  const { info, provider } = event.detail ?? {}
  if (typeof info?.uuid !== 'string' || !uuid.test(info.uuid) ||
      typeof info.name !== 'string' || !info.name.trim() ||
      typeof provider?.request !== 'function' || providers.has(info.uuid)) return
  const icon = typeof info.icon === 'string' && info.icon.length <= 64_000 &&
    /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/i.test(info.icon) ? info.icon : ''
  const item = { name: info.name.trim().slice(0, 80), icon, provider }
  providers.set(info.uuid, item)
  for (const notify of subscribers) notify(item)
})

export function chooseWallet() {
  const dialog = document.querySelector('#wallet-picker')
  const list = dialog.querySelector('ul')
  const help = dialog.querySelector('[role="status"]')
  if (dialog.open) return Promise.resolve(null)
  list.replaceChildren()
  help.textContent = 'Looking for installed wallets…'
  return new Promise(resolve => {
    let selected = null
    let legacy
    const append = ({ name, icon, provider }) => {
      const row = document.createElement('li')
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'ui-btn wallet-option'
      if (icon) {
        const image = document.createElement('img')
        image.src = icon
        image.alt = ''
        image.width = image.height = 24
        button.append(image)
      }
      button.append(document.createTextNode(name))
      button.addEventListener('click', () => {
        selected = provider
        dialog.close()
      })
      row.append(button)
      list.append(row)
      return row
    }
    const announce = (item) => {
      legacy?.remove()
      append(item)
      help.textContent = ''
    }
    for (const item of providers.values()) announce(item)
    subscribers.add(announce)
    dialog.addEventListener('close', () => {
      clearTimeout(timer)
      subscribers.delete(announce)
      resolve(selected)
    }, { once: true })
    dialog.showModal()
    const timer = setTimeout(() => {
      if (providers.size) return
      if (typeof window.ethereum?.request === 'function') {
        legacy = append({ name: 'Browser wallet', provider: window.ethereum })
        help.textContent = ''
      } else {
        help.textContent = 'No wallet detected. Enable an Ethereum wallet extension in this browser, then reopen the wallet picker.'
      }
    }, 400)
    window.dispatchEvent(new Event('eip6963:requestProvider'))
  })
}

const baseSepolia = {
  chainId: '0x14a34',
  chainName: 'Base Sepolia',
  nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
  rpcUrls: ['https://sepolia.base.org'],
  blockExplorerUrls: ['https://sepolia.basescan.org'],
}

function walletErrorCode(error) {
  return Number(error?.data?.originalError?.code ?? error?.code)
}

async function ensureWalletChain(provider, expectedChain) {
  const readChain = async () => Number(await provider.request({ method: 'eth_chainId' }))
  if (await readChain() === expectedChain) return
  const manual = 'Switch your wallet to Base Sepolia and try again.'
  if (expectedChain !== Number(baseSepolia.chainId)) throw new Error(manual)
  const switchNetwork = () => provider.request({
    method: 'wallet_switchEthereumChain',
    params: [{ chainId: baseSepolia.chainId }],
  })
  try {
    try {
      await switchNetwork()
    } catch (error) {
      if (walletErrorCode(error) !== 4902) throw error
      await provider.request({ method: 'wallet_addEthereumChain', params: [baseSepolia] })
      if (await readChain() !== expectedChain) await switchNetwork()
    }
  } catch (error) {
    if (walletErrorCode(error) === 4001) {
      throw Object.assign(new Error('The network request was cancelled.'), { code: 4001 })
    }
    throw new Error(manual)
  }
  if (await readChain() !== expectedChain) throw new Error(manual)
}

export async function connectedWallet(provider, expectedChain) {
  await provider.request({ method: 'eth_requestAccounts' })
  await ensureWalletChain(provider, expectedChain)
  const [address] = await provider.request({ method: 'eth_accounts' })
  if (typeof address !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new Error('Select a wallet account to continue.')
  }
  return { address, chainId: expectedChain }
}
