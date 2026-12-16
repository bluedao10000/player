import privacyPolicy from './privacy-policy.html?raw'

export const associationPaths = new Set([
  '/.well-known/apple-app-site-association',
  '/apple-app-site-association',
])

export function privacyPolicyResponse() {
  return new Response(privacyPolicy, {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

// WeChat appends its callback path to the registered URL. Keep normal browsing
// in Safari when a registration uses the website root.
const webOnlyPaths = [
  '/', '/privacy-policy*', '/apple-app-site-association',
  '/.well-known/*', '/robots.txt', '/sitemap.xml', '/healthz',
  ...['about', 'api', 'assets', 'art', 'character', 'characters', 'i', 'ios-account',
    'ios-data', 'knowledge', 'login', 'me', 'play', 'reader-auth', 'shelf',
    'stories', 'story', 'work', 'works'].flatMap(path => ['/' + path, '/' + path + '/*']),
]

const sharedRoleplay = {
  '/': '/work/?*/chapter/?*',
  '?': { roleplay: '1', latestRevision: '?*', roleScene: '?*', roleCharacter: '?*' },
  '#': 'episode-roleplay',
}

export function appleAppSiteAssociation(requestURL: URL) {
  const link = process.env.WECHAT_IOS_UNIVERSAL_LINK
  const team = process.env.FOLIO_APPLE_TEAM_ID
  const universalLink = link && URL.canParse(link) ? new URL(link) : undefined
  const wechatPath = universalLink?.protocol === 'https:' && universalLink.host === requestURL.host &&
    !universalLink.username && !universalLink.password && !universalLink.search && !universalLink.hash &&
    /^\/(?:[A-Za-z0-9_-]+\/)*$/.test(universalLink.pathname) ? universalLink.pathname : undefined
  const roleplayHost = requestURL.origin === (process.env.READER_PUBLIC_ORIGIN || 'https://www.folio.example')
  if (!team || !/^[A-Z0-9]{10}$/.test(team) || (!wechatPath && !roleplayHost)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  const excluded = (path: string) => ({ '/': path, exclude: true })
  const components = [
    ...(roleplayHost ? [excluded('/work/*/*/chapter/*'), excluded('/work/*/chapter/*/*'), sharedRoleplay] : []),
    ...(wechatPath === '/' ? [...webOnlyPaths.map(excluded), { '/': '/*' }]
      : wechatPath ? [{ '/': wechatPath + '*' }] : []),
  ]
  return Response.json({
    applinks: {
      details: [{ appIDs: [team + '.com.kmszz.starWiki'], components }],
    },
  }, { headers: { 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } })
}
