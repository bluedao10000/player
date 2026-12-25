import { SourceText, ReaderLink, useDisplayHref } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { ViewportImage } from '../../lib/viewport-image'
import { imageUrl } from '../../lib/images'
import { findWorks } from '../knowledge-api'
import { Layout } from '../post/design'



export function Knowledge({ page, q }: { page: Awaited<ReturnType<typeof findWorks>>, q?: string }) {
  const display = useDisplayHref()
  const { t: copy } = useMessages()
  const workTypeLabels: Record<string, string> = {
    TV: copy('knowledge.tvAnime'),
    MOVIE: copy('knowledge.theatricalFilm'),
    OVA: 'OVA',
    ONA: copy('knowledge.webAnime'),
    SPECIAL: copy('knowledge.special'),
  }

  return (
    <Layout>
      <div className="page-intro">
        <h1>{copy('page.knowledge.title')}</h1>
        <form method="get" action={display('/knowledge')}>
          <label>{copy('knowledge.workTitle')}{' '}<input name="q" defaultValue={q} maxLength={128} />
          </label>{' '}
          <button>{copy('knowledge.search')}</button>
        </form>
      </div>
      {page.items.length ? (
        <ul>
          {page.items.map((w) => (
            <li key={w.id}>
              <ReaderLink href={w.world_href ?? '/knowledge/' + w.id}>
                {w.cover_image && (
                  <ViewportImage
                    className="catalog-cover"
                    src={imageUrl(w.cover_image)}
                    alt=""
                    width="92"
                    height="60"
                    loading="lazy"
                  />
                )}
                <SourceText>{w.canonical_title}</SourceText>
              </ReaderLink>{' '}
              · {[workTypeLabels[w.type] ?? w.type, w.season_year].filter(Boolean).join(' · ')}
            </li>
          ))}
        </ul>
      ) : (
        <p>{copy('knowledge.noMatchesTryTheOriginalTitleOrAnotherTranslation')}</p>
      )}
      {page.next_cursor && (
        <ReaderLink
          className="button"
          href={
            '/knowledge?' +
            new URLSearchParams({ q: q ?? '', after: page.next_cursor })
          }
        >{copy('knowledge.nextPage')}</ReaderLink>
      )}
      <p>{copy('knowledge.dataFrom')}{' '}
        <ReaderLink href="https://github.com/cedya77/anime-offline-database">
          anime-offline-database（ODbL / DbCL）
        </ReaderLink>{' '}{copy('knowledge.and')}{' '}
        <ReaderLink href="https://github.com/bangumi-data/bangumi-data">
          bangumi-data（CC BY 4.0）
        </ReaderLink>{copy('knowledge.helpsMatchAlternateTitles')}</p>
    </Layout>
  )
}
