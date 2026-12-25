export const analyticsDomain = 'codeiy.com'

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
