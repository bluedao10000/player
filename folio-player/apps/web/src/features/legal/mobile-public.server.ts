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
  'NOT /', 'NOT /privacy-policy*', 'NOT /apple-app-site-association',
  'NOT /.well-known/*', 'NOT /robots.txt', 'NOT /sitemap.xml',
  ...['about', 'api', 'assets', 'art', 'character', 'characters', 'i', 'ios-account',
    'ios-data', 'knowledge', 'login', 'me', 'play', 'reader-auth', 'shelf',
    'stories', 'story', 'work', 'works'].flatMap(path => ['NOT /' + path, 'NOT /' + path + '/*']),
]

export function appleAppSiteAssociation(requestURL: URL) {
  const link = process.env.WECHAT_IOS_UNIVERSAL_LINK
  const team = process.env.FOLIO_APPLE_TEAM_ID
  const universalLink = link && URL.canParse(link) ? new URL(link) : undefined
  if (!team || !/^[A-Z0-9]{10}$/.test(team) || !universalLink ||
    universalLink.protocol !== 'https:' || universalLink.host !== requestURL.host ||
    universalLink.username || universalLink.password || universalLink.search || universalLink.hash ||
    !/^\/(?:[A-Za-z0-9_-]+\/)*$/.test(universalLink.pathname)) {
    return new Response(null, { status: 404, headers: { 'Cache-Control': 'no-store' } })
  }
  const paths = universalLink.pathname === '/'
    ? [...webOnlyPaths, '/*']
    : [universalLink.pathname + '*']
  return Response.json({
    applinks: {
      apps: [],
      details: [{ appID: team + '.com.kmszz.starWiki', paths }],
    },
  }, { headers: { 'Cache-Control': 'public, max-age=300', 'X-Content-Type-Options': 'nosniff' } })
}
