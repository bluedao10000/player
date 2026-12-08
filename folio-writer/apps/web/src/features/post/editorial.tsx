import { SourceText, ReaderLink } from '../global/reader-view'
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
import { ReadingProgress } from './progress'

import type { ChapterDetail } from '@anime/shared/knowledge'
import {
  ChapterPage,
  ReadingBlocks,
  SceneLink,
  WorldTrail,
} from '../worlds/pages'

const nightImage = '/art/night-post.webp'

export function Reader({ page }: { page: ChapterDetail }) {
  const { t: copy } = useMessages()
  const nightAlt = copy('editorial.mioHoldsALanternAndLooksBackAtWhite')

  const { chapter, work, blocks, scenes } = page
  const story = catalog.find((s) => s.slug === chapter.slug)
  if (!story) return <ChapterPage {...page} />
  const next =
    catalog[
      (catalog.findIndex((s) => s.slug === story.slug) + 1) % catalog.length
    ]
  const isFeature = story.slug === feature.slug
  return (
    <Layout active="stories">
      <ReadingProgress
        slug={story.slug}
        href={chapter.href}
        title={chapter.title}
        work={work.title}
      />
      <WorldTrail work={work} />
      <article className="reading">
        <header className="reading-cover">
          <ResponsiveArtwork
            reference={isFeature ? nightImage : chapter.image}
            sizes="min(calc(100vw - 32px), 1280px)"
            lang={isFeature ? undefined : "zh-CN"} data-source-text={isFeature ? undefined : ""} alt={isFeature ? nightAlt : story.alt}
            fetchPriority="high"
          />
          <div>
            <div className="eyebrow">
              <Icon name="book" size={15} />
              <DisplayChapterLabel work={work} chapter={chapter} />
            </div>
            <h1><SourceText>{chapter.title}</SourceText></h1>
            <p><SourceText>{chapter.intro}</SourceText></p>
          </div>
        </header>
        <div className="column">
          <Exploration work={work} chapter={chapter} />
          <div className="byline">
            <CharacterChip />
            <ContentMeta story={story} />
            <Save href={chapter.href} title={chapter.title} work={work.title} />
          </div>
          <ReadingBlocks blocks={blocks} />
          {scenes.map((scene) => (
            <SceneLink key={scene.slug} scene={scene} />
          ))}
          <section id="scene">
            <GlassSurface>
              <div className="eyebrow">
                <Icon name="compass" size={16} />
                <SourceText>{story.location}</SourceText>
              </div>
              <h2>{copy('editorial.whatHappensInThisScene')}</h2>
              <p><SourceText>{story.scene}</SourceText></p>
              <Button href={'/play/' + story.slug}>{copy('editorial.startTheStory')}</Button>
            </GlassSurface>
          </section>
          <ReaderLink className="next-read" href={storyUrl(next)}>
            <div>
              <small>{copy('editorial.keepReading')}</small>
              <h3><SourceText>{next.title}</SourceText></h3>
            </div>
            <Icon name="arrow" />
          </ReaderLink>
        </div>
      </article>
    </Layout>
  )
}
