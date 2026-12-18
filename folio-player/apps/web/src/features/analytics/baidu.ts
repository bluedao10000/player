const key = 'folio.baidu.enabled'

declare global {
  interface Window {
    folioBaiduSync?: () => void
  }
}

export function mainSite() {
  return typeof window !== 'undefined' && window.location.origin === 'https://www.codeiy.com'
}

export function allowed() {
  try {
    return mainSite() && localStorage.getItem(key) !== '0'
  } catch {
    return false
  }
}

export function chooseBaidu(enabled: boolean) {
  try {
    localStorage.setItem(key, enabled ? '1' : '0')
    window.dispatchEvent(new Event('folio-baidu-choice'))
    return allowed() === enabled
  } catch {
    return false
  }
}
