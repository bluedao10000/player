
import { explorationSessionId } from '@anime/shared/exploration'
import { worldScene } from '@anime/shared/knowledge'
import { domesticView, type ReaderView } from '../i18n/registry'
import { overview } from './api'
import { discoverHome } from './discover'
import { workSelection } from './work-selection'

export async function loadHome(view: ReaderView = domesticView, pathname = '/') {
  const payload = typeof document === 'undefined' ? null : document.getElementById('folio-home-data')?.textContent
  if (payload) {
    try {
      const parsed = JSON.parse(payload)
      if (!view.localized && parsed && !('locale' in parsed)) return parsed as Awaited<ReturnType<typeof discoverHome>>
      if (view.localized && parsed?.locale === view.locale && parsed.pathname === pathname && parsed.data)
        return parsed.data as Awaited<ReturnType<typeof discoverHome>>
    } catch {}
  }
  return discoverHome(undefined, view.localized ? view.locale : undefined)
}

export async function loadWork(work: string, deps: Record<string, unknown>) {
  const world = await overview({ data: work })
  const search = new URLSearchParams(Object.entries(deps).flatMap(([key, value]) =>
      typeof value === 'string' || typeof value === 'number' ? [[key, String(value)]] : []))
  if (search.get('explore') === '1' || explorationSessionId(search.get('session'))) return { world }
  const { scene } = workSelection(world, search)
  // Scene detail owns the cast and the canonical paragraph anchor. Keep the
  // public overview usable when that independent read is temporarily unavailable.
  const initialScene = scene ? await worldScene(world.work.slug, scene.slug).catch(() => undefined) : undefined
  return { world, initialScene }
}
