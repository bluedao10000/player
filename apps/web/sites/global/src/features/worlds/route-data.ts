import { knowledgeView, narrowCoverage, sameRelease } from '../translations/provenance'
import { matchesWorkScene } from './work-selection'

import { explorationSessionId } from '@anime/global-shared/exploration'
import { worldScene } from '@anime/global-shared/knowledge'
import { domesticView, type ReaderView } from '../i18n/registry'
import { overview } from './api'
import { discoverHome } from './discover'
import { workSelection } from './work-selection'

export async function loadHome(view: ReaderView = domesticView, pathname = '/') {
  const element = typeof document === 'undefined' ? null : document.getElementById('folio-home-data')
  const payload = element?.textContent
  if (payload) {
    try {
      const parsed = JSON.parse(payload)
      if (!view.localized && parsed && !('locale' in parsed)) return parsed as Awaited<ReturnType<typeof discoverHome>>
      if (view.localized && parsed?.locale === view.locale && parsed.pathname === pathname && parsed.data &&
          (!view.overlay || (parsed.page === 'home' && parsed.release === parsed.data._i18n?.release && (parsed.release ?? '') === document.documentElement.dataset.folioRelease))) {
        element?.remove()
        return parsed.data as Awaited<ReturnType<typeof discoverHome>>
      }
    } catch {}
  }
  return discoverHome(knowledgeView(view), view.localized ? view.locale : undefined)
}

export async function loadWork(work: string, deps: Record<string, unknown>, view = domesticView) {
  const world = await overview({ data: work, view })
  const search = new URLSearchParams(Object.entries(deps).flatMap(([key, value]) =>
      typeof value === 'string' || typeof value === 'number' ? [[key, String(value)]] : []))
  const { scene, chapter } = workSelection(world, search)
  const session = explorationSessionId(search.get('session'))
  if (search.get('explore') === '1' || session) {
    return { world, headWorld: session || scene ? narrowCoverage(world) : world }
  }
  // Scene detail owns the cast and the canonical paragraph anchor. Keep the
  // public overview usable when that independent read is temporarily unavailable.
  if (!scene) return { world }
  const read = () => worldScene(world.work.slug, scene.slug, knowledgeView(view)).catch(() => undefined)
  let detail = await read()
  if (detail && !sameRelease(world, detail)) detail = await read()
  const initialScene = detail && sameRelease(world, detail) && matchesWorkScene(world.work, chapter, scene, detail) ? detail : undefined
  return { world: narrowCoverage(world, initialScene), initialScene }
}
