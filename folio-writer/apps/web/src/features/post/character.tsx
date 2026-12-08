import { ReaderLink, SourceText } from '../global/reader-view'
import { DisplayChapterLabel } from '../reader/chapter-label'
import { useMessages } from '../i18n/provider'
import { ViewportImage } from '../../lib/viewport-image'
import { Exploration } from '../worlds/exploration'
import { imageUrl } from '../../lib/images'
import { artUrl, feature, stories, storyUrl } from './catalog'
import {
  Avatar,
  Button,
  Layout,
  people,
  ScenePreview,
  SectionHeader,
} from './design'
import { Icon } from './icons'

import type { CharacterDetail } from '@anime/shared/knowledge'
import { WorldTrail } from '../worlds/pages'

const [ferry, letter, lighthouse] = stories
const opening = '/play/' + feature.slug
const connections = {
  captain:
    '船长掌着旧渡口的末班船。只要看见阿澪还在栈桥上跑，他总愿意再等一会儿。',
  keeper:
    '守塔人教过阿澪用铜哨回应灯语。即使隔着一片黑漆漆的海，两个人也能认出对方的回音。',
}
const stops = [
  {
    story: letter,
    detail: '夜班从分拣信件开始。有些寄不出去的信，要等窗台上的花先开。',
  },
  {
    story: ferry,
    detail: '到了渡口，她会数一数船上的人，看看还有谁没赶上回家的船。',
  },
  {
    story: lighthouse,
    detail: '九点的灯光扫过邮局二楼，就是北岬向阿澪报平安的时候。',
  },
]

function CharacterHero({ name, role }: { name: string; role: string }) {
  const { t: copy } = useMessages()

  return (
    <header className="mio-arrival" aria-labelledby="mio-name">
      <img
        className="mio-key-art"
        src={imageUrl("/art/mio-invitation.webp")}
        width="1672"
        height="941"
        alt={copy('character.mioOffersYouALetterOutsideTheLitPost')}
        fetchPriority="high"
      />
      <div className="mio-voice">
        <h1 id="mio-name"><SourceText>{name}</SourceText></h1>
        <p className="mio-byline">
          <Icon name="moon" size={15} />
          <SourceText>{role}</SourceText>
        </p>
        <blockquote><SourceText>
          “寄丢的信，<br />总得有人帮它找到收信人。”
        </SourceText></blockquote>
        <Button href={opening}>{copy('character.startTheStory')}</Button>
      </div>
    </header>
  )
}

export function Character({
  work,
  character,
  appearances,
  intro,
  scene_previews,
}: CharacterDetail) {
  const { t: copy } = useMessages()

  return (
    <Layout active="cast">
      <article className="mio-world">
        <WorldTrail work={work} />
        <CharacterHero name={character.name} role={character.role} />
        <div className="mio-trail">
          <Exploration work={work} person={character} chapters={appearances} />
          <section aria-label={copy('character.chapterAppearances')}>
            <h2>{copy('character.chapterAppearances')}</h2>
            {intro && <p id="character-intro" className="mio-intro"><SourceText>{intro}</SourceText></p>}
            <div className="mio-stories">
              {appearances.map((story) => (
                <ReaderLink key={story.slug} href={story.href}>
                  <ViewportImage
                    src={imageUrl(story.image)}
                    alt=""
                    width="766"
                    height="510"
                    loading="lazy"
                  />
                  <div>
                    <small><DisplayChapterLabel work={work} chapter={story} /></small>
                    <h3><SourceText>{story.title}</SourceText></h3>
                  </div>
                  <Icon name="forward" size={15} />
                </ReaderLink>
              ))}
            </div>
          </section>
          <section aria-label={copy('character.relatedScenes')}>
            <SectionHeader>{copy('character.mioSNightShift')}</SectionHeader>
            <div className="mio-scenes">
              <ScenePreview
                story={ferry}
                scene={scene_previews.find(
                  (s) => s.chapter_slug === ferry.slug,
                )}
              />
              <ScenePreview story={lighthouse} />
            </div>
          </section>
          <section id="relationships" aria-label={copy('character.characterRelationships')}>
            <SectionHeader>{copy('character.peopleAlongTheMailRoute')}</SectionHeader>
            <div className="mio-people">
              {people.map((p) =>
                p.id === 'mio' ? null : (
                  <article id={p.id} key={p.id}>
                    <Avatar image={p.image} />
                    <div>
                      <h3><SourceText>{p.name}</SourceText></h3>
                      <p><SourceText>{connections[p.id]}</SourceText></p>
                      <ReaderLink href={'/story/' + p.story}>{copy('character.readAboutMioAnd')}<SourceText>{p.name}</SourceText>{copy('character.punctuation')}{' '}<Icon name="arrow" size={15} />
                      </ReaderLink>
                    </div>
                  </article>
                ),
              )}
            </div>
          </section>
          <section aria-labelledby="mio-port">
            <h2 id="mio-port">{copy('character.nightMailRouteThroughWhiteSailHarbor')}</h2>
            <ol className="mio-stops">
              {stops.map(({ story, detail }) => (
                <li key={story.slug}>
                  <ReaderLink href={storyUrl(story)}>
                    <h3><SourceText>{story.location}</SourceText></h3>
                    <p><SourceText>{detail}</SourceText></p>
                  </ReaderLink>
                </li>
              ))}
            </ol>
          </section>
          <section className="mio-departure" aria-label={copy('character.startTheStoryWithMio')}>
            <ViewportImage src={artUrl(letter)} alt="" loading="lazy" />
            <div>
              <h2>{copy('character.aLetterWithoutAStamp')}</h2>
              <p><SourceText>{feature.scene}</SourceText></p>
              <Button href={opening}>{copy('character.deliverTheMailWithMio')}</Button>
            </div>
          </section>
        </div>
      </article>
    </Layout>
  )
}
