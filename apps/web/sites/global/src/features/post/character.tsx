import { mio } from './editorial-source'
import { editorialValue } from '../translations/editorial'
import { ReaderLink, FieldText } from '../global/reader-view'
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

import type { CharacterDetail } from '@anime/global-shared/knowledge'
import { WorldTrail } from '../worlds/pages'

const opening = '/play/' + feature.slug
function CharacterHero({ character, authored }: { character: CharacterDetail['character']; authored: typeof mio }) {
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
        <h1 id="mio-name"><FieldText owner={character} field="name">{character.name}</FieldText></h1>
        <p className="mio-byline">
          <Icon name="moon" size={15} />
          <FieldText owner={character} field="role">{character.role}</FieldText>
        </p>
        <blockquote><FieldText owner={authored} field="quote">{authored.quote}</FieldText></blockquote>
        <Button href={opening}>{copy('character.startTheStory')}</Button>
      </div>
    </header>
  )
}

export function Character(page: CharacterDetail) {
  const { work, character, appearances, intro, scene_previews } = page
  const { t: copy } = useMessages()

  const authored = editorialValue(page._folio_editorial, 'editorial/shared/mio', mio)
  const translate = (story: typeof feature) => editorialValue(page._folio_editorial, 'editorial/story/' + story.slug, story)
  const [ferry, letter, lighthouse] = stories.map(translate)
  const openingStory = translate(feature)
  const stops = authored.stops.flatMap(stop => {
    const story = [ferry, letter, lighthouse].find(item => item.slug === stop.story)
    return story ? [{ story, stop }] : []
  })
  return (
    <Layout active="cast">
      <article className="mio-world">
        <WorldTrail work={work} />
        <CharacterHero character={character} authored={authored} />
        <div className="mio-trail">
          <Exploration work={work} person={character} chapters={appearances} />
          <section aria-label={copy('character.chapterAppearances')}>
            <h2>{copy('character.chapterAppearances')}</h2>
            {intro && <p id="character-intro" className="mio-intro"><FieldText owner={page} field="intro">{intro}</FieldText></p>}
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
                    <h3><FieldText owner={story} field="title">{story.title}</FieldText></h3>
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
              {people.map(person => editorialValue(page._folio_editorial, "editorial/person/" + person.id, person)).map((p) =>
                p.id === 'mio' ? null : (
                  <article id={p.id} key={p.id}>
                    <Avatar image={p.image} />
                    <div>
                      <h3><FieldText owner={p} field="name">{p.name}</FieldText></h3>
                      <p><FieldText owner={authored.connections} field={p.id}>{authored.connections[p.id]}</FieldText></p>
                      <ReaderLink href={'/story/' + p.story}>{copy('character.readAboutMioAnd')}<FieldText owner={p} field="name">{p.name}</FieldText>{copy('character.punctuation')}{' '}<Icon name="arrow" size={15} />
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
              {stops.map(({ story, stop }) => (
                <li key={story.slug}>
                  <ReaderLink href={storyUrl(story)}>
                    <h3><FieldText owner={story} field="location">{story.location}</FieldText></h3>
                    <p><FieldText owner={stop} field="detail">{stop.detail}</FieldText></p>
                  </ReaderLink>
                </li>
              ))}
            </ol>
          </section>
          <section className="mio-departure" aria-label={copy('character.startTheStoryWithMio')}>
            <ViewportImage src={artUrl(letter)} alt="" loading="lazy" />
            <div>
              <h2>{copy('character.aLetterWithoutAStamp')}</h2>
              <p><FieldText owner={openingStory} field="scene">{openingStory.scene}</FieldText></p>
              <Button href={opening}>{copy('character.deliverTheMailWithMio')}</Button>
            </div>
          </section>
        </div>
      </article>
    </Layout>
  )
}
