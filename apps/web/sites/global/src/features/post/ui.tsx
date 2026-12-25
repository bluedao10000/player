import { KnowledgeError, worldChapter } from '@anime/global-shared/knowledge'
import type { Localized } from '@anime/global-shared/translation-types'
import { domesticView, type AppLocale, type ReaderView } from '../i18n/registry'
import { checkEditorial, editorialValue } from '../translations/editorial'
import { entityCoverage, knowledgeView } from '../translations/provenance'
import { FieldText, ReaderLink, useFieldAttributes } from '../global/reader-view'
import { useMessages, useReaderView } from '../i18n/provider'
import { notFound } from '@tanstack/react-router'
import { readerPlaySlug } from '../global/paths'
import { catalog } from './catalog'
import { Dialogue, Narration, RoleplayComposer } from './roleplay-controls'
import { useEffect, useState } from 'react'
import { Icon } from './icons'
import { artUrl, storyUrl } from './catalog'
import type { Story } from './catalog'
import { Layout } from './design'
import { readLocal, writeLocal } from '../reader/bookmarks'
export function Play({ story }: { story: Story & Localized }) {
  const { t: copy } = useMessages()
  const { locale } = useReaderView()

  const artAttrs = useFieldAttributes(story, "alt")
  const key = 'tidepost.turn.v1.' + story.slug
  const [choice, setChoice] = useState<number | null>(null),
    [ready, setReady] = useState(false)
  useEffect(() => {
    const [n] = readLocal(key)
    setChoice(n === '0' || n === '1' ? Number(n) : null)
    setReady(true)
  }, [key])
  function choose(n: number | null) {
    writeLocal(key, n === null ? [] : [String(n)])
    setChoice(n)
  }
  return (
    <Layout coverage={playCoverage(story, locale)}>
      <div className="crumb">
        <ReaderLink href={storyUrl(story)}><FieldText owner={story} field="title">{story.title}</FieldText></ReaderLink>{' '}{copy('play.interactiveStory')}</div>
      <section className="play reader">
        <img className="reader-art" src={artUrl(story)} {...artAttrs} alt={story.alt} />
        <div className="reader-body">
          <div className="kicker">
            <Icon name="compass" />{copy('page.play.title')}</div>
          <h1><FieldText owner={story} field="location">{story.location}</FieldText>{copy('play.sLetter')}</h1>
          <Dialogue owner={story} text={story.scene} />
          {choice === null ? (
            <RoleplayComposer
              owner={story}
              options={story.options}
              ready={ready}
              onChoose={choose}
            />
          ) : (
            <div aria-live="polite">
              <div className="chosen">{copy('play.youChose')}{' '}<FieldText owner={story} field={"options/" + choice}>{story.options[choice]}</FieldText></div>
              <Narration owner={story} index={choice}>{story.replies[choice]}</Narration>
              <div className="ending">
                <span>{copy('play.endOfScene')}</span>
                <button className="save" onClick={() => choose(null)}>{copy('play.tryAnotherChoice')}</button>
              </div>
            </div>
          )}
          <ReaderLink className="return" href={storyUrl(story)}>
            <Icon name="back" />{copy('play.backToChapter')}</ReaderLink>
        </div>
      </section>
    </Layout>
  )
}

export async function loadPlay(slug: string, view: ReaderView = domesticView) {
  const story = readerPlaySlug.test(slug) && catalog.find(item => item.slug === slug)
  if (!story) throw notFound()
  if (view.localized && view.overlay) {
    try {
      const page = await checkEditorial(await worldChapter('tidepost', slug, knowledgeView(view)), 'chapter/' + slug)
      return editorialValue(page._folio_editorial, 'editorial/story/' + slug, story)
    } catch (error) {
      if (error instanceof KnowledgeError && error.status === 404) throw notFound()
    }
  }
  return story as Story & Localized
}

export function playCoverage(story?: Story & Localized, locale?: AppLocale) {
  return entityCoverage(story, locale)
}
