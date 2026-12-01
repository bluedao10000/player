import { chapterReading } from '../reader/chapter-reading'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { thumbnailWidths } from '../../lib/images'
import { Icon } from '../post/icons'
import { Button, Layout, SectionHeader } from '../post/design'
import type {
  EpisodeIllustration,
  ChapterCard,
  ChapterDetail,
  CharacterCard,
  CharacterDetail,
  ReadingBlock,
  SceneCard,
  SceneDetail,
  WorldCard,
  WorldOverview,
} from '@anime/shared/knowledge'
import { Save } from '../post/storage'
import { ReadingProgress } from '../post/progress'
import { Fragment } from 'react'
import { Exploration } from './exploration'

export function WorldTrail({ work }: { work: WorldCard }) {
  return (
    <nav className="world-trail" aria-label="作品导航">
      <a href="/">发现</a>
      <Icon name="right" size={12} />
      <a href={work.href}>{work.title}</a>
    </nav>
  )
}

function PeopleList({ people }: { people: CharacterCard[] }) {
  return (
    <div className="world-cast">
      {people.map((person) => (
        <a key={person.slug} href={person.href}>
          {person.portrait && (
            <ResponsiveArtwork
              reference={person.portrait}
              sizes="52px"
              widths={[240]}
              width="52"
              height="52"
              alt=""
              loading="lazy"
            />
          )}
          <span>
            <strong>{person.name}</strong>
            <small>{person.role}</small>
          </span>
          <Icon name="forward" size={16} />
        </a>
      ))}
    </div>
  )
}

function ChapterList({ chapters }: { chapters: ChapterCard[] }) {
  return (
    <div className="world-chapters">
      {chapters.map((chapter) => (
        <a key={chapter.slug} href={chapter.href}>
          {chapter.image && (
            <ResponsiveArtwork
              className="chapter-thumb"
              reference={chapter.image}
              sizes="auto, (max-width: 600px) calc(100vw - 32px), clamp(100px, 18vw, 184px)"
              widths={thumbnailWidths}
              alt=""
              loading="lazy"
            />
          )}
          <div>
            <small>{chapter.label}</small>
            <h3>{chapter.title}</h3>
            <p>{chapter.intro}</p>
          </div>
          <Icon name="arrow" size={18} />
        </a>
      ))}
    </div>
  )
}

export function SceneLink({ scene }: { scene: SceneCard }) {
  return (
    <a className="world-scene-link" href={scene.href}>
      {scene.image ? (
        <ResponsiveArtwork
          className="scene-thumb"
          reference={scene.image}
          sizes="clamp(78px, 14vw, 132px)"
          widths={thumbnailWidths}
          alt=""
          loading="lazy"
        />
      ) : (
        <Icon name="compass" />
      )}
      <span>
        <small>阅读这一幕 · {scene.place}</small>
        <strong>{scene.title}</strong>
      </span>
      <Icon name="arrow" />
    </a>
  )
}

export function Hero({
  work,
  title,
  label,
  summary,
  image,
  focus,
}: {
  work: WorldCard
  title: string
  label: string
  summary?: string
  image?: string
  focus?: number
}) {
  return (
    <header
      className={'world-cover ' + (image ? 'world-photo' : 'world-record')}
    >
      {image && (
        <ResponsiveArtwork
          reference={image}
          sizes="min(calc(100vw - 32px), 1280px)"
          alt=""
          fetchPriority="high"
          style={
            focus == null ? undefined : { objectPosition: `50% ${focus}%` }
          }
        />
      )}
      <div className="world-cover-text">
        <small>{label}</small>
        <h1>{title}</h1>
        {summary && <p>{summary}</p>}
      </div>
      {!image && work.slug === 'cowboy-bebop-tv' && (
        <span className="record-wordmark" aria-hidden="true">
          {work.title === title ? 'COWBOY BEBOP' : 'BEBOP'}
        </span>
      )}
    </header>
  )
}

function IllustratedOpening({
  image,
  title,
  label,
  summary,
  caption,
  credit,
}: {
  image: string
  title: string
  label: string
  summary?: string
  caption?: string
  credit?: string
}) {
  return (
    <header className="illustrated-opening">
      <figure>
        <ResponsiveArtwork
          reference={image}
          sizes="(max-width: 680px) calc(100vw - 32px), min(54vw, 728px)"
          alt={caption || title}
          fetchPriority="high"
          width="1440"
          height="960"
        />
        {(credit || caption) && (
          <figcaption>
            {[credit, caption].filter(Boolean).join(' · ')}
          </figcaption>
        )}
      </figure>
      <div>
        <small className="world-kicker">{label}</small>
        <h1>{title}</h1>
        {summary && <p>{summary}</p>}
      </div>
    </header>
  )
}

const isFeatureFilm = (work: WorldCard) => work.format === 'film'

export function WorkPage({
  work,
  characters,
  storylines,
  reader_intro,
  world_setting,
  completed_scope,
  scenes,
}: WorldOverview) {
  const film = isFeatureFilm(work)
  return (
    <Layout active="works">
      <WorldTrail work={work} />
      <Hero
        work={work}
        title={work.title}
        label={work.edition_label}
        summary={reader_intro ? undefined : work.intro}
        image={work.hero_asset_key ?? undefined}
      />
      <div className="world-body">
        <Exploration work={work} chapters={storylines.flatMap((line) => line.chapters)} scenes={scenes} />
        {completed_scope && (
          <section className="world-section">
            <SectionHeader>
              {film ? '已收录全片' : `已收录第 ${completed_scope.first}–${completed_scope.last} 集`}
            </SectionHeader>
            <div className="episode-illustrations">
              {completed_scope.picks.map((pic) => (
                <a
                  key={pic.anchor}
                  href={
                    work.href +
                    '/chapter/' +
                    pic.chapter +
                    '#illustration-' +
                    pic.anchor
                  }
                >
                  <ResponsiveArtwork
                    reference={pic.image}
                    sizes="auto, (max-width: 407px) calc(100vw - 32px), (max-width: 620px) calc(50vw - 24px), (max-width: 820px) calc(33vw - 24px), 235px"
                    widths={thumbnailWidths}
                    alt=""
                    width="1536"
                    height="1024"
                    loading="lazy"
                  />
                  <strong>{pic.name}</strong>
                </a>
              ))}
            </div>
          </section>
        )}
        {reader_intro && (
          <p className="world-premise">{reader_intro.premise}</p>
        )}
        <section className="world-section">
          <SectionHeader>{work.cast_title}</SectionHeader>
          <PeopleList people={characters} />
        </section>
        {(reader_intro?.setting || world_setting) && (
          <section className="world-section" id="world-setting">
            <SectionHeader>世界观</SectionHeader>
            <p>{reader_intro?.setting || world_setting}</p>
          </section>
        )}
        {storylines.map((line) => (
          <section key={line.slug} className="world-section">
            <small className="world-kicker">
              {film ? '全片导读' : reader_intro ? '分集故事' : '故事线'}
            </small>
            <SectionHeader>{line.title}</SectionHeader>
            <p>{line.intro}</p>
            <ChapterList chapters={line.chapters} />
          </section>
        ))}
        {scenes.length > 0 && (
          <section className="world-section">
            <SectionHeader>故事中的场景</SectionHeader>
            {scenes.map((s) => (
              <SceneLink key={s.slug} scene={s} />
            ))}
          </section>
        )}
      </div>
    </Layout>
  )
}
export function PersonPage({
  work,
  character,
  appearances,
  intro,
}: CharacterDetail) {
  return (
    <Layout active="cast">
      <WorldTrail work={work} />
      <header className="person-opening">
        {character.portrait && (
          <ResponsiveArtwork
            reference={character.portrait}
            sizes="(max-width: 600px) min(calc(100vw - 32px), 430px), min(42vw, 350px)"
            widths={thumbnailWidths}
            alt={character.name}
            fetchPriority="high"
          />
        )}
        <div>
          <small className="world-kicker">{work.title} · 角色</small>
          <h1>{character.name}</h1>
          <p className="person-role">{character.role}</p>
          {intro && <p id="character-intro">{intro}</p>}
        </div>
      </header>
      <div className="world-body">
        <Exploration work={work} person={character} chapters={appearances} />
        <section className="world-section" aria-label="出场章节">
          <SectionHeader>出场章节</SectionHeader>
          <ChapterList chapters={appearances} />
        </section>
      </div>
    </Layout>
  )
}

export function ReadingBlocks({
  blocks,
  illustrations = [],
}: {
  blocks: ReadingBlock[]
  illustrations?: EpisodeIllustration[]
}) {
  return (
    <div id="prose" className="prose">
      {blocks.map((block) => (
        <Fragment key={block.key}>
          {block.anchors.slice(1).map((id) => (
            <span key={id} id={id} aria-hidden="true" />
          ))}
          <p id={block.anchors[0] ?? `reading-${block.key}`} data-block={block.key}>
            {block.text}
          </p>
          {illustrations
            .filter((pic) => pic.block === block.key)
            .map((pic) => (
              <figure
                className="episode-plate"
                id={'illustration-' + pic.anchor}
                key={pic.anchor}
              >
                <ResponsiveArtwork
                  reference={pic.image}
                  sizes="auto, min(calc(100vw - 32px), 690px)"
                  alt={pic.name}
                  width="1536"
                  height="1024"
                  loading="lazy"
                />
                <figcaption>{pic.name} · AI 场景插画</figcaption>
              </figure>
            ))}
        </Fragment>
      ))}
    </div>
  )
}

function Sources({ items }: { items: ChapterDetail['attribution'] }) {
  const links = [
    ...new Set(
      items.map((p) => p.uri).filter((uri) => uri.startsWith('https://')),
    ),
  ]
  return (
    <>
      {links.map((url) => (
        <a key={url} className="world-source" href={url}>
          资料来源 · {new URL(url).hostname} ↗
        </a>
      ))}
    </>
  )
}

export function ChapterPage(page: ChapterDetail) {
  const { work, chapter, research, accepted_art, next_chapter, scenes, attribution } = page
  const reading = chapterReading(page)
  return (
    <Layout active="stories">
      <WorldTrail work={work} />
      <ReadingProgress slug={chapter.href} href={chapter.href} title={chapter.title} work={work.title} containerId="chapter-body" />
      {accepted_art?.length ? (
        <header className="column episode-heading">
          <small className="world-kicker">
            {work.title} · {isFeatureFilm(work) ? '全片导读' : `${chapter.label} · 本集导读`}
          </small>
          <h1>{chapter.title}</h1>
          <p>{chapter.intro}</p>
        </header>
      ) : chapter.image && work.origin === 'external' ? (
        <IllustratedOpening
          image={chapter.image}
          caption={chapter.image_caption}
          credit={chapter.image_credit}
          title={chapter.title}
          label={chapter.label}
          summary={chapter.intro}
        />
      ) : (
        <Hero
          work={work}
          title={chapter.title}
          label={chapter.label}
          summary={chapter.intro}
          image={chapter.image}
        />
      )}
      <div className="column"><Exploration work={work} chapter={chapter} /></div>
      <article className="column world-reading" id="chapter-body">
        <Save href={chapter.href} title={chapter.title} work={work.title} />
        {reading.kind === 'research' ? (
          <>
            <section className="episode-guide" aria-label="本集剧情">
              <div className="prose">
                {reading.paragraphs.map((p, i) => (
                  <p key={p.key} id={`reading-${p.key}`} data-block={i + 1}>{p.text}</p>
                ))}
              </div>
            </section>
            {reading.blocks.map((b) => (
              <aside className="scene-passage" key={b.key}>
                <small>{scenes.find((s) => b.anchors.includes('passage-' + s.slug))?.title}</small>
                <ReadingBlocks blocks={[b]} />
              </aside>
            ))}
          </>
        ) : (
          <ReadingBlocks
            blocks={reading.blocks}
            illustrations={reading.kind === 'published' ? accepted_art ?? [] : undefined}
          />
        )}
        <Save href={chapter.href} title={chapter.title} work={work.title} />
        {scenes.map((s) => (
          <SceneLink key={s.slug} scene={s} />
        ))}
        {next_chapter && research && (
          <Button href={next_chapter.href}>
            下一集 · {next_chapter.title}
          </Button>
        )}
        {!research && <Sources items={attribution} />}
      </article>
    </Layout>
  )
}
export function ScenePage({
  work,
  chapter,
  scene,
  scene_cast,
  return_to,
  attribution,
}: SceneDetail) {
  return (
    <Layout active="stories">
      <WorldTrail work={work} />
      {scene.image ? (
        <IllustratedOpening
          image={scene.image}
          title={scene.title}
          label={'场景 · ' + scene.place}
          caption={scene.image_caption}
          credit={scene.image_credit}
        />
      ) : (
        <Hero
          work={work}
          title={scene.title}
          label={'场景 · ' + scene.place}
          image={chapter.image}
        />
      )}
      <article className="column world-reading">
        <small className="world-kicker">
          {chapter.label} · {chapter.title}
        </small>
        <div className="prose">
          <p>{scene.text}</p>
        </div>
        <Button href={return_to.href}>回到章节 · {chapter.title}</Button>
        <section className="world-section">
          <SectionHeader>本幕角色</SectionHeader>
          <PeopleList people={scene_cast} />
        </section>
        <Exploration work={work} chapter={chapter} scene={scene} />
        <Sources items={attribution} />
      </article>
    </Layout>
  )
}
