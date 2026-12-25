import { EpisodeRoleplayPage } from './episode-roleplay'
import { checkEditorial } from '../translations/editorial'
import { pageCoverage } from '../translations/provenance'
import { RouteCoverage } from '../global/reader-view'
import { notFound, redirect } from '@tanstack/react-router'
import { readerSlug, sameReaderPage } from '../global/paths'
import { domesticView } from '../i18n/registry'
import { useReaderView } from '../i18n/provider'
import { Character } from '../post/character'
import { Reader } from '../post/editorial'
import { character, chapter, scene } from './api'
import { ChapterPage, PersonPage, ScenePage } from './pages'

export async function loadDetail(
  params: { work: string; kind: string; slug: string },
  location: { pathname: string; searchStr: string; hash: string },
  view = domesticView,
) {
    if (!readerSlug.test(params.work) || !readerSlug.test(params.slug)) throw notFound()
  const data = { work: params.work, slug: params.slug }
  function validate(href: string) {
    if (view.localized && !sameReaderPage(href, location.pathname)) throw notFound()
  }
  switch (params.kind) {
    case 'character': {
      const page = await checkEditorial(await character({ data, view }), "character/" + data.slug)
      if (page.character.href.startsWith('/character/') && !view.localized)
        throw redirect({ href: page.character.href + location.searchStr + (location.hash ? "#" + location.hash : "") })
      validate(page.character.href)
      return {
        kind: 'character' as const,
        page,
      }
    }
    case 'chapter': {
      if (new URLSearchParams(location.searchStr).get('roleplay') === '1') {
        const gate = typeof document !== 'undefined' ? document.getElementById('episode-roleplay')?.dataset : undefined
        const title = gate?.path === location.pathname ? gate.title : undefined
        return { kind: 'roleplay' as const, ...data, title }
      }
      const page = await checkEditorial(await chapter({ data, view }), "chapter/" + data.slug)
      if (page.chapter.href.startsWith('/story/') && !view.localized)
        throw redirect({ href: page.chapter.href + location.searchStr + (location.hash ? "#" + location.hash : "") })
      validate(page.chapter.href)
      return {
        kind: 'chapter' as const,
        page,
      }
    }
    case 'scene': {
      const page = await scene({ data, view })
      validate(page.scene.href)
      return {
        kind: 'scene' as const,
        page,
      }
    }
    default:
      throw notFound()
  }
}

export function WorldDetail({ data }: { data: Awaited<ReturnType<typeof loadDetail>> }) {
  const view = useReaderView()
  if (data.kind === 'roleplay') return <EpisodeRoleplayPage title={data.title} work={data.work} chapter={data.slug} locale={view.locale}
    loginPath={view.localized ? '/' + view.locale + '/login' : '/login'} />
  return <RouteCoverage.Provider value={pageCoverage(data.page)}><DetailBody data={data} localized={view.localized} /></RouteCoverage.Provider>
}

function DetailBody({ data, localized }: { data: Exclude<Awaited<ReturnType<typeof loadDetail>>, { kind: 'roleplay' }>; localized: boolean }) {
  switch (data.kind) {
    case 'character':
      return localized && data.page.character.href === '/character/mio'
        ? <Character {...data.page} /> : <PersonPage {...data.page} />
    case 'chapter':
      return localized && data.page.chapter.href.startsWith('/story/')
        ? <Reader page={data.page} /> : <ChapterPage {...data.page} />
    case 'scene':
      return <ScenePage {...data.page} />
  }
}
