import { editorialValue } from '../translations/editorial'
import { fieldLanguage } from '../translations/provenance'
import { people } from './editorial-source'
import { chapterReading, originalLocators } from '../reader/chapter-reading'
import { FieldText, useFieldAttributes, ReaderLink } from '../global/reader-view'
import { DisplayChapterLabel } from '../reader/chapter-label'
import { useMessages } from '../i18n/provider'
import { Exploration } from '../worlds/exploration'
import { ResponsiveArtwork } from '../../lib/responsive-artwork'
import { catalog, feature, storyUrl } from './catalog'
import {
  Button,
  CharacterChip,
  ContentMeta,
  GlassSurface,
  Layout,
} from './design'
import { Icon } from './icons'
import { Save } from './storage'
import { readingSource, ReadingProgress } from './progress'

import type { ChapterDetail } from '@anime/global-shared/knowledge'
import {
  ChapterPage,
  ReadingBlocks,
  SceneLink,
  Sources,
  WorldTrail,
} from '../worlds/pages'

const nightImage = '/art/night-post.webp'

export function Reader({ page }: { page: ChapterDetail }) {
  const { t: copy } = useMessages()
  const nightAlt = copy('editorial.mioHoldsALanternAndLooksBackAtWhite')

  const { chapter, work, scenes } = page
  const bundled = catalog.find((s) => s.slug === chapter.slug)
  const story = bundled && editorialValue(page._folio_editorial, 'editorial/story/' + bundled.slug, bundled)
  const artAttrs = useFieldAttributes(story, 'alt')
  if (!story) return <ChapterPage {...page} />
  const nextBundled =
    catalog[
      (catalog.findIndex((s) => s.slug === story.slug) + 1) % catalog.length
    ]
  const next = editorialValue(page._folio_editorial, "editorial/story/" + nextBundled.slug, nextBundled)
  const person = editorialValue(page._folio_editorial, "editorial/person/mio", people[0])
  const reading = chapterReading(page)
  const isFeature = story.slug === feature.slug
  return (
    <Layout active="stories">
      <ReadingProgress
        slug={story.slug}
        href={chapter.href}
        title={chapter.title}
        titleLang={fieldLanguage(chapter, 'title')}
        sourceTitle={readingSource(chapter, 'title', chapter.title)}
        work={work.title}
        workLang={fieldLanguage(work, 'title')}
        sourceWork={readingSource(work, 'title', work.title)}
      />
      <WorldTrail work={work} />
      <article className="reading">
        <header className="reading-cover">
          <ResponsiveArtwork
            reference={isFeature ? nightImage : chapter.image}
            sizes="min(calc(100vw - 32px), 1280px)"
            {...(!isFeature ? artAttrs : {})} alt={isFeature ? nightAlt : story.alt}
            fetchPriority="high"
          />
          <div>
            <div className="eyebrow">
              <Icon name="book" size={15} />
              <DisplayChapterLabel work={work} chapter={chapter} />
            </div>
            <h1><FieldText owner={chapter} field="title">{chapter.title}</FieldText></h1>
            <p><FieldText owner={chapter} field="intro">{chapter.intro}</FieldText></p>
          </div>
        </header>
        <div className="column">
          <Exploration work={work} chapter={chapter} />
          <div className="byline">
            <CharacterChip person={person} />
            <ContentMeta story={story} />
            <Save href={chapter.href} title={chapter.title} work={work.title} />
          </div>
          <ReadingBlocks blocks={reading.kind === "research" ? [...reading.paragraphs, ...reading.blocks] : reading.blocks} />
          {originalLocators(page.attribution).length > 0 && <Sources items={page.attribution} />}
          {scenes.map((scene) => (
            <SceneLink key={scene.slug} scene={scene} />
          ))}
          <section id="scene">
            <GlassSurface>
              <div className="eyebrow">
                <Icon name="compass" size={16} />
                <FieldText owner={story} field="location">{story.location}</FieldText>
              </div>
              <h2>{copy('editorial.whatHappensInThisScene')}</h2>
              <p><FieldText owner={story} field="scene">{story.scene}</FieldText></p>
              <Button href={'/play/' + story.slug}>{copy('editorial.startTheStory')}</Button>
            </GlassSurface>
          </section>
          <ReaderLink className="next-read" href={storyUrl(next)}>
            <div>
              <small>{copy('editorial.keepReading')}</small>
              <h3><FieldText owner={next} field="title">{next.title}</FieldText></h3>
            </div>
            <Icon name="arrow" />
          </ReaderLink>
        </div>
      </article>
    </Layout>
  )
}
