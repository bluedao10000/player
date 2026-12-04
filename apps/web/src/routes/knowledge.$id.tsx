import { imageUrl } from '../lib/images'
import { siteTitle } from '../site'
import { createFileRoute } from '@tanstack/react-router'
import { readWork } from '../features/knowledge-api'
import { Layout } from '../features/post/design'

export const Route = createFileRoute('/knowledge/$id')({
  loader: ({ params }) => readWork({ data: params.id }),
  head: ({ loaderData }) => ({
    meta: [
      { title: siteTitle((loaderData?.canonical_title ?? '作品') + ' · 查作品') },
      { name: 'robots', content: 'noindex' },
    ],
  }),
  component: Work,
})
const workTypeLabels: Record<string, string> = {
  TV: 'TV 动画',
  MOVIE: '剧场版',
  OVA: 'OVA',
  ONA: '网络动画',
  SPECIAL: '特别篇',
}

const workStatusLabels: Record<string, string> = {
  FINISHED: '已完结',
  ONGOING: '连载中',
  UPCOMING: '即将播出',
  UNKNOWN: '状态待定',
}

const langLabels: Record<string, string> = {
  ja: '日语',
  en: '英语',
  zh: '中文',
  'zh-Hans': '简体中文',
  'zh-Hant': '繁体中文',
  romaji: '罗马音',
}

function Work() {
  const w = Route.useLoaderData()
  return (
    <Layout>
      <div className="page-intro">
        <a href="/knowledge">← 查作品</a>
        {w.world_href && w.cover_image && (
          <a
            href={w.world_href}
            aria-label={'进入作品 · ' + w.canonical_title}
          >
            <img
              className="catalog-world-cover"
              src={imageUrl(w.cover_image)}
              alt=""
              fetchPriority="high"
            />
          </a>
        )}
        <h1>{w.canonical_title}</h1>
        {w.world_href && (
          <a className="button" href={w.world_href}>
            进入作品
          </a>
        )}
        <p>
          {[
            w.type ? (workTypeLabels[w.type] ?? w.type) : null,
            w.season_year,
            w.status ? (workStatusLabels[w.status] ?? w.status) : null,
            w.episodes != null && w.episodes > 0 ? w.episodes + ' 集' : null,
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      </div>
      <section className="section">
        <h2>片名与别名</h2>
        <ul>
          {w.titles.map((t) => (
            <li key={t.lang + '|' + t.title}>
              {t.title} · {langLabels[t.lang] ?? t.lang}
            </li>
          ))}
        </ul>
      </section>
      {!!w.studios.length && (
        <section className="section">
          <h2>制作公司</h2>
          <p>{w.studios.join('、')}</p>
        </section>
      )}
      <section className="section">
        <h2>资料来源</h2>
        <ul>
          {w.provenance.map((p, i) => (
            <li key={i}>
              {p.repository.startsWith('https://') ? (
                <a href={p.repository}>{p.source}</a>
              ) : (
                p.source
              )}{' '}
              ·{' '}
              {typeof p.license === 'string'
                ? p.license
                : (p.license?.name ?? '未注明许可')}
              <br />
              <small style={{ overflowWrap: 'anywhere' }}>{p.version}</small>
            </li>
          ))}
        </ul>
      </section>
    </Layout>
  )
}
