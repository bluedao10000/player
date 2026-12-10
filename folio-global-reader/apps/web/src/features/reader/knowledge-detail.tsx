import { SourceText, ReaderLink } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
import { imageUrl } from '../../lib/images'
import { readWork } from '../knowledge-api'
import { Layout } from '../post/design'







export function Work({ w }: { w: Awaited<ReturnType<typeof readWork>> }) {
  const { t: copy, format } = useMessages()
  const workTypeLabels: Record<string, string> = {
    TV: copy('knowledge.tvAnime'),
    MOVIE: copy('knowledge.theatricalFilm'),
    OVA: 'OVA',
    ONA: copy('knowledge.webAnime'),
    SPECIAL: copy('knowledge.special'),
  }
  const workStatusLabels: Record<string, string> = {
    FINISHED: copy('knowledge.finished'),
    ONGOING: copy('knowledge.airing'),
    UPCOMING: copy('knowledge.upcoming'),
    UNKNOWN: copy('knowledge.statusUnknown'),
  }
  const langLabels: Record<string, string> = {
    ja: copy('knowledge.japanese'),
    en: copy('knowledge.english'),
    zh: copy('knowledge.chinese'),
    'zh-Hans': copy('knowledge.simplifiedChinese'),
    'zh-Hant': copy('knowledge.traditionalChinese'),
    romaji: copy('knowledge.romanizedJapanese'),
  }

  return (
    <Layout>
      <div className="page-intro">
        <ReaderLink href="/knowledge">{copy('knowledge.workLookup')}</ReaderLink>
        {w.world_href && w.cover_image && (
          <ReaderLink
            href={w.world_href}
            aria-label={copy('knowledge.openWork')}
          >
            <img
              className="catalog-world-cover"
              src={imageUrl(w.cover_image)}
              alt=""
              fetchPriority="high"
            />
          </ReaderLink>
        )}
        <h1><SourceText>{w.canonical_title}</SourceText></h1>
        {w.world_href && (
          <ReaderLink className="button" href={w.world_href}>{copy('knowledge.openWork')}</ReaderLink>
        )}
        <p>
          {[
            w.type ? (workTypeLabels[w.type] ?? w.type) : null,
            w.season_year,
            w.status ? (workStatusLabels[w.status] ?? w.status) : null,
            w.episodes != null && w.episodes > 0 ? copy('labels.episodeCount', { count: w.episodes }) : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <section className="section">
        <h2>{copy('knowledge.titlesAndAliases')}</h2>
        <ul>
          {w.titles.map((t) => (
            <li key={t.lang + '|' + t.title}>
              <SourceText lang={t.lang === 'romaji' ? 'ja-Latn' : t.lang}>{t.title}</SourceText> · {langLabels[t.lang] ?? t.lang}
            </li>
          ))}
        </ul>
      </section>
      {!!w.studios.length && (
        <section className="section">
          <h2>{copy('knowledge.studios')}</h2>
          <p><SourceText>{format.list(w.studios)}</SourceText></p>
        </section>
      )}
      <section className="section">
        <h2>{copy('knowledge.sources')}</h2>
        <ul>
          {w.provenance.map((p, i) => (
            <li key={i}>
              {p.repository.startsWith('https://') ? (
                <ReaderLink href={p.repository}><SourceText>{p.source}</SourceText></ReaderLink>
              ) : (
                <SourceText>{p.source}</SourceText>
              )}{' '}
              ·{' '}
              {typeof p.license === 'string'
                ? p.license
                : (p.license?.name ?? copy('knowledge.licenseUnspecified'))}
              <br />
              <small style={{ overflowWrap: 'anywhere' }}><SourceText>{p.version}</SourceText></small>
            </li>
          ))}
        </ul>
      </section>
    </Layout>
  )
}
