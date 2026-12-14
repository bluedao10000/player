import { track } from '../analytics/events'
import { landingPack } from '../analytics/events'
import { EpisodeRoleplay } from './episode-roleplay'
import { chapterReading } from '../reader/chapter-reading'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { thumbnailWidths } from '../../lib/images'
import { Icon } from '../post/icons'
import { Button, Layout, SectionHeader } from '../post/design'
import { chapterLabel } from '@anime/shared/knowledge'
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
import './edition.css'
import { askHref } from './work-selection'
import { Fragment, useEffect, useState } from 'react'
import { Exploration } from './exploration'
import { explorationSessionId } from '@anime/shared/exploration'
import { WorkOverview } from './work-overview'
import { workSelection } from './work-selection'
import { episodeRoleplayHref } from './episode-roleplay-links'
import { characterRoleplayLinks, publicRoleplayStatus } from './roleplay-status'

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

function ChapterList({ work, chapters }: { work: WorldCard; chapters: ChapterCard[] }) {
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
            <small>{chapterLabel(work, chapter)}</small>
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
        <small>看场景 · {scene.place}</small>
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

export function WorkPage({ search = '', initialScene, entryChapter, ...world }: WorldOverview & { entryChapter?: string; search?: string; initialScene?: SceneDetail }) {
  const params = new URLSearchParams(search)
  const session = explorationSessionId(params.get('session'))
  const selected = workSelection(world, params)
  const roleScene = params.get('roleScene')?.trim()
  const prompt = (params.get('prompt') ?? '').trim().slice(0, 600)
  const legacyPack = !roleScene && params.get('mode') !== 'analysis' && landingPack(search) && /^[^，,]{1,16}[，,]/.test(prompt)
  if (!session && selected.chapter && ((roleScene && roleScene.length <= 200) || legacyPack)) {
    return <main className="column conversation-landing">
      <a href={world.work.href}>{world.work.title}</a>
      <EpisodeRoleplay work={world.work.slug} chapter={selected.chapter.slug} isolated
        invitation={{ scene: roleScene || '', prompt }}/>
    </main>
  }
  if (session || params.get('explore') === '1' || params.has('prompt')) {
    return <Exploration work={world.work} overview={world} routeSession={session} {...(session && !entryChapter ? {} : selected)}
      workEntry={params.get('contextKind') === 'work'} chapters={world.chapters ?? world.storylines.flatMap(line => line.chapters)} scenes={world.scenes} />
  }
  return <WorkOverview world={world} selected={selected} initialScene={initialScene}/>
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
          <CharacterConversationLinks work={work} character={character} appearances={appearances} />
        </div>
      </header>
      <div className="world-body">
        <Exploration work={work} person={character} chapters={appearances} />
        <section className="world-section" aria-label="出场章节">
          <SectionHeader>出场章节</SectionHeader>
          <ChapterList work={work} chapters={appearances} />
        </section>
      </div>
    </Layout>
  )
}

export function CharacterConversationLinks({ work, character, appearances }: Pick<CharacterDetail, 'work' | 'character' | 'appearances'>) {
  const [roleplay, setRoleplay] = useState<{ work: string; character: string; appearances: ChapterCard[]; href: string }>()
  useEffect(() => {
    const controller = new AbortController()
    void characterRoleplayLinks(work.slug, character.slug, appearances, controller.signal).then(links => {
      if (!controller.signal.aborted) {
        setRoleplay(links[0] && { work: work.slug, character: character.slug, appearances, href: links[0].href })
      }
    })
    return () => controller.abort()
  }, [work.slug, character.slug, appearances])
  const href = roleplay?.work === work.slug && roleplay.character === character.slug && roleplay.appearances === appearances ? roleplay.href : undefined
  return (
    <nav className="world-conversation-actions" aria-label="对话方式">
      <a href="#exploration">和 Folio 聊聊{character.name}</a>
      {href && <a href={href}>和{character.name}说话</a>}
    </nav>
  )
}

function ChapterRoleplayLink({ work, chapter }: { work: WorldCard; chapter: ChapterCard }) {
  const [target, setTarget] = useState<{ work: string; chapter: ChapterCard; href: string }>()
  useEffect(() => {
    const controller = new AbortController()
    void publicRoleplayStatus(work.slug, chapter.slug, 2500, controller.signal).then(status => {
      if (controller.signal.aborted) return
      if (status?.status !== 'aired' || status.revision === undefined ||
        (chapter.episode !== undefined && chapter.episode !== status.episode)) {
        setTarget(undefined)
        return
      }
      setTarget({ work: work.slug, chapter, href: episodeRoleplayHref(chapter.href, { kind: 'episode', revision: status.revision }) })
    })
    return () => controller.abort()
  }, [work.slug, chapter])
  return target?.work === work.slug && target.chapter === chapter ? <a href={target.href}>找角色</a> : null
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
                <figcaption>{pic.name}</figcaption>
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
          查看出处 · {new URL(url).hostname} ↗
        </a>
      ))}
    </>
  )
}

function Edition({page}: {page: ChapterDetail}) {
  const {work,chapter,guide:g}=page
  const [chat,setChat]=useState(false)
  if (!g) return null
  const ask=askHref(work.href,chapter)
  const links=(items:string[],choice=false)=>items.map((q,i)=><a className="edition-prompt" key={i} onClick={()=>{if(!choice)track('edition_prompt',chapter.href,i+1)}}
    href={ask+'&prompt='+encodeURIComponent(choice ? q+' 这样会怎样？' : q)}>{q}<span aria-hidden>↗</span></a>)
  const previous=chapter.episode === 1 ? undefined : g.previous
  const next=g.next || page.next_chapter?.slug
  return <Layout active="works">
    <WorldTrail work={work}/>
    <ReadingProgress slug={chapter.href} href={chapter.href} title={chapter.title} work={work.title} containerId="chapter-body"/>
    <div className="edition">
      <article id="chapter-body">
        {chapter.image && <ResponsiveArtwork className="edition-image" reference={chapter.image} widths={[480,800,1280]} sizes="(max-width: 900px) 100vw, 760px" alt={chapter.title} fetchPriority="high"/>}
        <header><small>{work.title}　/　{chapter.label}</small>
          <h1>{chapter.title}</h1><p>{chapter.intro}</p>
          <div className="edition-actions"><a href={ask}>和 Folio 聊剧情</a>
            <ChapterRoleplayLink work={work} chapter={chapter}/>
            <Save href={chapter.href} title={chapter.title} work={work.title}/>
          </div>
        </header>
        <section className="edition-mobile"><h2>这集聊什么</h2>{links(g.questions)}</section>
        <details className="edition-recap"><summary>剧情回顾　·　含本集剧透</summary>
          {g.recap.map((text,i)=><p key={i} data-block={i+1}>{text}</p>)}
        </details>
        <section><small>人物解读　·　含本集情节</small><h2>{g.motiveTitle}</h2><p>{g.motive}</p></section>
        <section><h2>再看一眼</h2>{g.details.map((text,i)=><p className="edition-note" key={i}>{text}</p>)}
          {g.connection && chapter.episode !== 1 && <><small>回到上一集</small><p>{g.connection}</p></>}
        </section>
        <section><h2>换成你呢？</h2>{links(g.choices,true)}</section>
        <details><summary>资料与原文</summary><a href={g.source} rel="noreferrer" target="_blank">Bangumi 分集资料 ↗</a>
          <p>AI 辅助编辑与配图，人物解读仅供讨论。</p>
          {(page.reader_passages??page.blocks).map(b=><p key={b.key} id={'reading-'+b.key}>{b.text}</p>)}
          <Sources items={page.attribution}/>
        </details>
        <nav>{previous?<a href={work.href+'/chapter/'+previous}>← 上一集</a>:<span/>}<a href={work.href+'#chapters'}>选集</a>{next?<a href={work.href+'/chapter/'+next}>下一集 →</a>:<span/>}</nav>
      </article>
      <aside><div className="edition-panel">
        <small>陪你聊　/　{chapter.label}</small>
        <h2>这集聊什么</h2>{links(g.questions)}
        {chat ? <><button onClick={()=>setChat(false)}>收起对话 ↑</button><Exploration work={work} chapter={chapter}/></> :
         <button onClick={()=>setChat(true)}>想聊点别的？　＋</button>}
      </div></aside>
      <a href={ask} className="edition-mobile edition-dock">✦　关于这集，你想聊什么？　↗</a>
    </div>
  </Layout>
}

export function ChapterPage(page: ChapterDetail) {
  if (page.guide) return <Edition page={page}/>
  const { work, chapter, research, accepted_art, next_chapter, scenes, attribution } = page
  const reading = chapterReading(page)
  const label = chapterLabel(work, chapter)
  const guideLabel = isFeatureFilm(work) ? (label === '全片' ? '全片导读' : label) : label + ' · 本集导读'
  return (
    <Layout active="stories">
      <WorldTrail work={work} />
      <ReadingProgress slug={chapter.href} href={chapter.href} title={chapter.title} work={work.title} containerId="chapter-body" />
      {accepted_art?.length ? (
        <header className="column episode-heading">
          <small className="world-kicker">
            {work.title} · {guideLabel}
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
          label={label}
          summary={chapter.intro}
        />
      ) : (
        <Hero
          work={work}
          title={chapter.title}
          label={label}
          summary={chapter.intro}
          image={chapter.image}
        />
      )}
      <div className="column">
        <nav className="world-conversation-actions" aria-label="对话方式">
          <a href="#exploration">和 Folio 聊剧情</a>
          <ChapterRoleplayLink work={work} chapter={chapter} />
        </nav>
        <Exploration work={work} chapter={chapter} />
      </div>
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
          {chapterLabel(work, chapter)} · {chapter.title}
        </small>
        <div className="prose">
          <p>{scene.text}</p>
        </div>
        <Button href={return_to.href}>回到章节 · {chapter.title}</Button>
        <section className="world-section">
          <SectionHeader>出场角色</SectionHeader>
          <PeopleList people={scene_cast} />
        </section>
        <EpisodeRoleplay work={work.slug} chapter={chapter.slug} />
        <Exploration work={work} chapter={chapter} scene={scene} />
        <Sources items={attribution} />
      </article>
    </Layout>
  )
}
