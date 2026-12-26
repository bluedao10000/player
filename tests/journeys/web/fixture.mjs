import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'

const site = new URL('../../../apps/web/dist/site/', import.meta.url)
export const episode = { work: 'night-station', chapter: 'episode-four', episode: 4, revision: 7, workName: '末班站台' }
export const chapterPath = `/work/${episode.work}/chapter/${episode.chapter}`
export const chatPath = `${chapterPath}?roleplay=1&latestRevision=7#episode-roleplay`
export const character = '小雪'
export const answer = '先坐一会儿，我陪你等到灯亮。'
export const uuid4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const entry = { id: 'platform', character: 'xiaoxue', characterName: character, label: '末班车站', prompt: '还在等谁？', opening: '站台的灯还亮着。' }
const guest = { id: '70000000-0000-4000-a000-000000000001' }
const contentType = path => path.endsWith('.js') ? 'text/javascript' : path.endsWith('.css') ? 'text/css' : 'application/octet-stream'

// Only the HTTP boundary is simulated. The browser receives the real production
// bundle; React, routing, account handling and forms are never replaced.
export async function createFixture(options = {}) {
  const shell = await readFile(new URL('index.html', site)).catch(error => {
    throw new Error('Build the domestic site first: npm run build:web', { cause: error })
  })
  const state = { watched: false, guest: false, revision: 7, statusFailures: 0, turnFailures: 0, ...options }
  const writes = [], unexpected = [], sessions = new Map()
  const committed = new Map()
  const status = () => ({ episode: episode.episode, title: '第四集', workTitle: episode.workName,
    status: 'aired', revision: state.revision, characters: [entry.character] })
  const record = () => ({ ...status(), watched: state.watched, entries: state.watched ? [entry] : [],
    sessions: [...sessions.values()].map(({ id, scene }) => ({ id, scene, resumable: true })) })
  const work = { slug: episode.work, href: `/work/${episode.work}`, title: episode.workName, edition_label: '2026 · 原创',
    intro: '小雪留在车站，等一位迟到的朋友。', origin: 'original', hero_asset_key: null,
    chapters: [{ slug: episode.chapter, href: chapterPath, episode: 4, title: '第四集', label: '第 4 集', intro: '站台的灯还亮着。' }],
    characters: [], scene: null }
  const server = createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url, 'http://fixture.local')
      const method = request.method
      const json = (value, status = 200) => response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify(value))
      if (method === 'GET' && pathname.startsWith('/assets/') && !pathname.includes('..')) {
        const asset = await readFile(new URL('.' + pathname, site))
        return response.writeHead(200, { 'Content-Type': contentType(pathname) }).end(asset)
      }
      if (method === 'GET' && ['/', '/works', work.href, chapterPath].includes(pathname))
        return response.writeHead(200, { 'Content-Type': 'text/html', 'Cache-Control': 'no-store' }).end(shell)
      if (pathname === '/favicon.ico') return response.writeHead(204).end()
      if (method === 'GET' && pathname === '/api/v1/knowledge/discovery') return json({ items: [work] })
      if (method === 'GET' && pathname === `/api/v1/knowledge/worlds/${episode.work}`)
        return json({ work, chapters: work.chapters, characters: [], scenes: [], storylines: [], reader_intro: null, completed_scope: null })
      if (method === 'GET' && pathname === '/api/v1/knowledge/latest-updates') return json({ items: [{ ...episode,
        status: 'aired', href: chapterPath, airedAt: '2026-12-01T10:00:00Z', availableAt: '2026-12-01T11:00:00Z' }] })
      if (method === 'GET' && pathname === '/api/v1/knowledge/weekly-updates') return json({ items: [] })
      if (method === 'GET' && pathname === '/reader-auth/state') return json(null)
      if (method === 'GET' && pathname === '/reader-auth/weekly-follows') return json({ works: [] })
      if (method === 'GET' && pathname === '/reader-auth/weekly-watches') return json({ watched: [] })
      let body
      if (method === 'POST') {
        const chunks = []
        for await (const chunk of request) chunks.push(chunk)
        body = JSON.parse(Buffer.concat(chunks).toString())
        writes.push({ path: pathname, body })
      }
      if (method === 'POST' && pathname === '/reader-auth/guest/session') {
        state.guest = true
        return json(guest)
      }
      const base = `/reader-auth/roleplay/${episode.work}/${episode.chapter}`
      if (method === 'GET' && pathname === base + '/status')
        return state.statusFailures-- > 0 ? json({ error: 'temporarily unavailable' }, 503) : json(status())
      const readerRoute = pathname === base || pathname === base + '/confirm' || pathname === base + '/sessions' || pathname.startsWith(base + '/sessions/')
      if (readerRoute && !state.guest) return json({}, 401)
      if (method === 'GET' && pathname === base) return json(record())
      if (method === 'POST' && pathname === base + '/confirm') {
        if (body.expectedRevision !== state.revision || body.expectedEpisode !== episode.episode || body.watched !== true)
          return json({ code: 'revision_changed' }, 409)
        state.watched = true
        return json(record())
      }
      if (method === 'POST' && pathname === base + '/sessions') {
        if (!uuid4.test(body.id) || !state.watched || body.scene !== entry.id || body.expectedRevision !== state.revision || body.expectedCharacter !== entry.character)
          return json({ error: 'Invalid scene contract' }, 422)
        if (!sessions.has(body.id)) sessions.set(body.id, { id: body.id, scene: entry.id, revision: state.revision,
          entry, opening: entry.opening, revisionChanged: false, state: { mode: 'acting', turns: [] } })
        return json(sessions.get(body.id))
      }
      if (pathname.startsWith(base + '/sessions/')) {
        const session = sessions.get(pathname.slice((base + '/sessions/').length))
        if (!session) return json({}, 404)
        if (method === 'POST') {
          if (!uuid4.test(body.id) || body.action !== 'speak' || !body.text?.trim()) return json({}, 422)
          const key = session.id + '/' + body.id
          if (committed.has(key)) return isDeepStrictEqual(committed.get(key), body) ? json(session) : json({}, 409)
          if (state.turnFailures-- > 0) return json({ error: 'temporary inference failure' }, 503)
          committed.set(key, body)
          session.state.turns.push({ id: body.id, text: body.text, answer, mode: 'acting' })
          if (state.loseFirstResponse) {
            state.loseFirstResponse = false
            // A gateway lost the committed reply. A TCP reset can trigger an
            // automatic browser retry before the reader sees the retry button.
            return json({ error: 'upstream response timed out' }, 504)
          }
        }
        return json(session)
      }
      unexpected.push(`${method} ${pathname}`)
      return json({ error: 'Unexpected fixture request' }, 501)
    } catch (error) {
      unexpected.push(error.message)
      response.writeHead(500).end('Fixture failure')
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${server.address().port}`, state, writes, unexpected, sessions,
    async close() { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)) } }
}
