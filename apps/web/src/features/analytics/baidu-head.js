(function() {
  const key = 'folio.baidu.enabled'
  const publicPath = /^\/(?:works|characters|work\/[a-z0-9-]+(?:\/(?:chapter|character|scene)\/[a-z0-9-]+)?)?$/
  if (window.location.origin !== 'https://www.codeiy.com' || window.folioBaiduSync) return
  function allowed() {
    try { return localStorage.getItem(key) !== '0' } catch { return false }
  }
  try {
    if (localStorage.getItem('folio.analytics.consent') === 'off' && localStorage.getItem(key) === null)
      localStorage.setItem(key, '0')
    for (const name of ['anonymous', 'visit', 'internal', 'consent'])
      localStorage.removeItem('folio.analytics.' + name)
    for (const name of ['session', 'return'])
      sessionStorage.removeItem('folio.analytics.' + name)
  } catch {
    // A browser blocking storage must still be able to read the site.
    return
  }
  // Keep the provider snippet intact. The parameter references the global command queue.
  function install(_hmt) {
    var _hmt = _hmt || [];
    (function() {
      var hm = document.createElement("script");
      hm.src = "https://hm.baidu.com/hm.js?8582b305618ceffc5e58f340e97c4e91";
      var s = document.getElementsByTagName("script")[0];
      s.parentNode.insertBefore(hm, s);
    })();
  }
  let loaded = false
  let previous = ''
  function sync() {
    const active = allowed()
    // The WeChat callback has no access to localStorage. Mirror only refusal, never an identifier.
    if (!active || /(?:^|;\s*)folio_pack_off=1(?:;|$)/.test(document.cookie))
      document.cookie = 'folio_pack_off=1; Path=/; SameSite=Lax; Secure; Max-Age=' + (active ? 0 : 31536000)
    if (!active) {
      // Removing a script element alone does not unload its event listeners.
      if (loaded) window.location.reload()
      return
    }
    const path = window.location.pathname
    if (!publicPath.test(path)) {
      previous = ''
      return
    }
    const params = new URLSearchParams(window.location.search)
    const campaign = new URLSearchParams()
    for (const key of ['utm_source', 'utm_medium', 'utm_campaign']) {
      const values = params.getAll(key)
      if (values.length === 1 && /^[a-z0-9_-]{1,128}$/i.test(values[0]) &&
          !/[a-f0-9]{8}-[a-f0-9]{4}-|[a-f0-9]{24}/i.test(values[0])) campaign.set(key, values[0])
    }
    const page = campaign.size ? path + '?' + campaign : path
    if (page === previous) return
    if (!loaded) {
      loaded = true
      window._hmt = window._hmt || []
      window._hmt.push(['_setAutoPageview', false])
      install(window._hmt)
      const script = document.getElementsByTagName('script')[0]
      script.onerror = () => {
        script.remove()
        loaded = false
        previous = ''
        delete window._hmt
      }
    }
    window._hmt.push(['_trackPageview', page])
    previous = page
  }
  window.addEventListener('folio-baidu-choice', sync)
  window.addEventListener('storage', sync)
  window.addEventListener('pageshow', sync)
  sync()
  window.folioBaiduSync = sync
})();
