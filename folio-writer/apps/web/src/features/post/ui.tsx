import { SourceText, ReaderLink } from '../global/reader-view'
import { useMessages } from '../i18n/provider'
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
export function Play({ story }: { story: Story }) {
  const { t: copy } = useMessages()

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
    <Layout>
      <div className="crumb">
        <ReaderLink href={storyUrl(story)}><SourceText>{story.title}</SourceText></ReaderLink>{' '}{copy('play.interactiveStory')}</div>
      <section className="play reader">
        <img className="reader-art" src={artUrl(story)} lang="zh-CN" data-source-text="" alt={story.alt} />
        <div className="reader-body">
          <div className="kicker">
            <Icon name="compass" />{copy('page.play.title')}</div>
          <h1><SourceText>{story.location}</SourceText>{copy('play.sLetter')}</h1>
          <Dialogue text={story.scene} />
          {choice === null ? (
            <RoleplayComposer
              options={story.options}
              ready={ready}
              onChoose={choose}
            />
          ) : (
            <div aria-live="polite">
              <div className="chosen">{copy('play.youChose')}{' '}<SourceText>{story.options[choice]}</SourceText></div>
              <Narration>{story.replies[choice]}</Narration>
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

export function loadPlay(slug: string) {
  const story = readerPlaySlug.test(slug) && catalog.find(item => item.slug === slug)
  if (!story) throw notFound()
  return story
}
