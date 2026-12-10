export function modelEndpoint(value: string, setting: string, gateway = false) {
  const url = new URL(value)
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || (gateway && url.hostname === 'host.docker.internal')
  if (url.username || url.password || url.hash || url.search ||
    (url.protocol !== 'https:' && !(local && url.protocol === 'http:'))) throw Error(setting + ' 无效')
  return { base: url.href.replace(/\/$/, ''), local, origin: url.origin }
}
