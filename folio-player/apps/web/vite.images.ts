import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

export function imageBuildConfig(env: NodeJS.ProcessEnv) {
  const domain = env.FOLIO_SITE_DOMAIN ?? ''
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(domain) ||
      /\.(example|localhost|invalid|test)$/.test(domain))
    throw new Error('Set FOLIO_SITE_DOMAIN to the approved production domain')
  const img = 'https://img.' + domain
  const media = 'https://media.' + domain
  if (env.VITE_IMAGE_PUBLIC_ORIGIN !== img || env.VITE_MEDIA_PUBLIC_ORIGIN !== media)
    throw new Error('Both VITE_IMAGE_PUBLIC_ORIGIN and VITE_MEDIA_PUBLIC_ORIGIN must match FOLIO_SITE_DOMAIN')
  return { img, media }
}

export function verifySite(dir: string, { img, media }: ReturnType<typeof imageBuildConfig>) {
  const seen = new Set<string>()
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(js|mjs|html|css|json)$/i.test(file)) continue
    const body = readFileSync(join(dir, file), 'utf8')
    if (/\.example(?![a-z0-9.-])/i.test(body)) throw new Error('Reserved hostname in ' + file)
    for (const [origin] of body.matchAll(/https?:\/\/(?:img|media)\.[\w.:-]+/gi)) {
      if (origin !== img && origin !== media) throw new Error('Unexpected image origin in ' + file)
      seen.add(origin)
    }
  }
  if (!seen.has(img) || !seen.has(media)) throw new Error('Missing production image origins in site output')
}
