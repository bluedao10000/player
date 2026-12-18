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
    if (!allowed()) {
      // Removing a script element alone does not unload its event listeners.
      if (loaded) window.location.reload()
      return
    }
    const path = window.location.pathname
    if (!publicPath.test(path)) {
      previous = ''
      return
    }
    if (path === previous) return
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
    window._hmt.push(['_trackPageview', path])
    previous = path
  }
  window.addEventListener('folio-baidu-choice', sync)
  window.addEventListener('storage', sync)
  window.addEventListener('pageshow', sync)
  sync()
  window.folioBaiduSync = sync
})();
