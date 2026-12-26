import { readableChapters } from './work-chat-data'
import { landingPack } from './landing-pack'
import { EpisodeRoleplay } from './episode-roleplay'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { thumbnailWidths } from '../../lib/images'
import { Icon } from '../post/icons'
import { Button, Layout, SectionHeader, SiteHeader } from '../post/design'
import { chapterLabel, getWorld } from '@anime/shared/knowledge'
import type {
  ChapterCard,
  CharacterCard,
  CharacterDetail,
  SceneDetail,
  WorldCard,
  WorldOverview,
} from '@anime/shared/knowledge'
import { useEffect, useState } from 'react'
import { Exploration } from './exploration'
import { explorationSessionId } from '@anime/shared/exploration'
import { WorkChat } from './work-chat'
import { WorkOverview } from './work-overview'
import { workSelection } from './work-selection'
import { roleplaySlug, type EpisodeRoleplayTarget } from './episode-roleplay-links'
import { resolveCharacterRoleplay } from './roleplay-status'

function WorldTrail({ work }: { work: WorldCard }) {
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

export function WorkPage({ search = '', ...world }: WorldOverview & { search?: string }) {
  const params = new URLSearchParams(search)
  const session = explorationSessionId(params.get('session'))
  const selected = workSelection(world, params)
  const roleScene = params.get('roleScene')?.trim()
  const prompt = (params.get('prompt') ?? '').trim().slice(0, 600)
  const character = params.get('roleCharacter') ?? undefined
  const packInvitation = !params.has('mode') && landingPack(search)
  const validTarget = ['chapter', 'roleScene', 'roleCharacter', 'prompt'].every(key => params.getAll(key).length <= 1)
    && (!params.has('roleScene') || roleplaySlug(roleScene)) && (character === undefined || roleplaySlug(character))
  if (!session && selected.chapter && validTarget && (roleScene || character || packInvitation)) {
    return <>
      <SiteHeader active="works" />
      <main id="main" className="episode-roleplay-page conversation-landing">
        <EpisodeRoleplay work={world.work.slug} chapter={selected.chapter.slug} isolated
          invitation={{ title: world.work.title, scene: roleScene || '', character, prompt, cast: world.characters }}/>
      </main>
    </>
  }
  if (session || params.get('explore') === '1' || params.has('prompt')) {
    return <Exploration work={world.work} overview={world} chatView={WorkChat} routeSession={session} {...(session ? {} : selected)}
      workEntry={params.get('contextKind') === 'work'} chapters={world.chapters ?? world.storylines.flatMap(line => line.chapters)} scenes={world.scenes} />
  }
  return <WorkOverview key={world.work.slug} world={world}/>
}
export function PersonPage({
  work,
  character,
  appearances,
  intro,
  characterTopics,
}: CharacterDetail) {
  return (
    <Layout active="cast">
      <div className="person-page">
        <WorldTrail work={work} />
        <header className="person-opening">
          <div className="person-identity">
            {character.portrait && (
              <div className="person-portrait-frame">
                <ResponsiveArtwork
                  reference={character.portrait}
                  sizes="(max-width: 680px) 112px, 224px"
                  widths={thumbnailWidths}
                  alt={character.name}
                  fetchPriority="high"
                />
              </div>
            )}
            <div className="person-title-block">
              <div className="person-meta-row">
                <a className="person-work-link" href={work.href}>{work.title}</a>
                {appearances.length > 0 && <span className="person-meta-dot" aria-hidden="true">·</span>}
                {appearances.length > 0 && <span className="person-meta-count">出场 {appearances.length} 集</span>}
              </div>
              <h1>{character.name}</h1>
              <p className="person-role">{character.role}</p>
            </div>
          </div>
          <div className="person-profile">
            {intro && <p id="character-intro" className="person-bio">{intro}</p>}
            <CharacterConversationLinks work={work} character={character} appearances={appearances} />
          </div>
        </header>
        <div className="world-body">
          <Exploration work={work} person={character} characterTopics={characterTopics} chapters={appearances} />
          {appearances.length > 0 && (
            <section className="world-section" aria-label="出场章节">
              <SectionHeader>出场章节</SectionHeader>
              <ChapterList work={work} chapters={appearances} />
            </section>
          )}
        </div>
      </div>
    </Layout>
  )
}

function CharacterConversationLinks({ work, character, appearances }: Pick<CharacterDetail, 'work' | 'character' | 'appearances'>) {
  const [roleplay, setRoleplay] = useState<{ work: string; character: string; appearances: ChapterCard[]; href: string; episode?: number }>()
  useEffect(() => {
    const controller = new AbortController()
    void resolveCharacterRoleplay(work.slug, character, appearances, controller.signal).then(match => {
      if (!controller.signal.aborted) {
        setRoleplay(match && { work: work.slug, character: character.slug, appearances, href: match.href, episode: match.episode })
      }
    })
    return () => controller.abort()
  }, [work.slug, character.slug, character.name, appearances])
  const match = roleplay?.work === work.slug && roleplay.character === character.slug && roleplay.appearances === appearances ? roleplay : undefined
  return (
    <nav className="world-conversation-actions" aria-label="对话方式">
      {match && (
        <a className="world-action-primary" href={match.href}>
          和{character.name}说话
          {match.episode ? <small>第 {match.episode} 集</small> : null}
          <Icon name="arrow" size={15} />
        </a>
      )}
      <a className={match ? 'world-action-secondary' : 'world-action-primary'} href="#exploration">和 Folio 聊聊{character.name}</a>
      <a className="world-action-ghost" href={`${work.href}?explore=1`}>
        进入作品对话
        <Icon name="forward" size={13} />
      </a>
    </nav>
  )
}

type ChapterContext = { work: WorldCard; chapter: ChapterCard }

export function ChapterPage(props: { discussion: ChapterContext } | {
  work: string; chapter: string; target?: EpisodeRoleplayTarget
}) {
  return <>
    <SiteHeader active="works" />
    <main id="main" className="episode-roleplay-page">
      {'discussion' in props ? <ChapterDiscussion {...props.discussion}/> :
        <EpisodeRoleplay {...props} isolated fallback={<ChapterQuestions work={props.work} chapter={props.chapter}/>}/>}
    </main>
  </>
}

// Older releases may have a published chapter but no roleplay scenes.
function ChapterQuestions({ work, chapter }: { work: string; chapter: string }) {
  const [page, setPage] = useState<ChapterContext | null>()
  useEffect(() => {
    let active = true
    void getWorld(work).then(world => {
      const selected = readableChapters(world).find(item => item.slug === chapter)
      if (active) setPage(selected && world.work.slug === work ? { work: world.work, chapter: selected } : null)
    }).catch(() => { if (active) setPage(null) })
    return () => { active = false }
  }, [work, chapter])
  if (page === undefined) return <p role="status">正在打开本集对话…</p>
  if (!page) return <p role="status">这集暂时打不开。 <a href={'/work/' + work}>返回作品</a></p>
  return <ChapterDiscussion {...page} />
}

function ChapterDiscussion({ work, chapter }: ChapterContext) {
  return <>
    <WorldTrail work={work}/>
    <h1>{chapterLabel(work, chapter)} {chapter.title}</h1>
    <Exploration work={work} chapter={chapter} />
  </>
}

export function ScenePage({ work, chapter, scene, scene_cast }: SceneDetail) {
  return (
    <Layout active="works">
      <WorldTrail work={work} />
      <article className="column world-reading">
        <small className="world-kicker">{chapterLabel(work, chapter)} · {chapter.title}</small>
        <h1>{scene.title}</h1>
        <p>{scene.text}</p>
        <Button href={chapter.href}>聊聊这一集</Button>
        <Exploration work={work} chapter={chapter} scene={scene} />
        {scene_cast.length > 0 && <section className="world-section">
          <SectionHeader>出场角色</SectionHeader>
          <PeopleList people={scene_cast} />
        </section>}
      </article>
    </Layout>
  )
}
