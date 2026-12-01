import type { ChapterCard, WorldOverview } from '@anime/shared/knowledge'

import type { ExplorationPosition } from '@anime/shared/exploration'

export type StoryGuide = {
  opening: { title: string; text: string; question: string | null; characterSlugs: string[] }
  groups: { title: string; questions: string[] }[]
  positions: Map<string, ExplorationPosition>
}

export function readableChapters(world: WorldOverview) {
  const chapters = new Map<string, ChapterCard | null>()
  for (const line of world.storylines) for (const chapter of line.chapters) {
    if (!chapter.slug || !chapter.title?.trim()) continue
    const prior = chapters.get(chapter.slug)
    if (prior === undefined) chapters.set(chapter.slug, chapter)
    else if (prior && (prior.episode !== chapter.episode || prior.title !== chapter.title)) chapters.set(chapter.slug, null)
  }
  return [...chapters.values()].filter((c): c is ChapterCard => c !== null)
}

export function getStoryGuide(world: WorldOverview): StoryGuide {
  const { work } = world
  const chapters = readableChapters(world)
  const first = chapters[0]
  const original = work.origin === 'original', film = work.format === 'film'
  const chapterQuestions = chapters.slice(0, 5).map(c => original ? `读一段《${c.title}》好吗？` : `《${c.title}》开头发生了什么？`)
  if (first && !original) chapterQuestions[0] = film ? '电影开头发生了什么？' : '这一集开头发生了什么？'
  const scenes = world.scenes.filter(s => s.title?.trim()).slice(0, 3)
  const sceneQuestions = scenes.map(s => `「${s.title}」发生在哪里？`)
  const positions = new Map<string, ExplorationPosition>()
  chapterQuestions.forEach((q, i) => positions.set(q, { chapter: chapters[i].slug, scene: '' }))
  sceneQuestions.forEach((q, i) => positions.set(q, { chapter: scenes[i].chapter_slug, scene: scenes[i].slug }))
  const groups = [
    { title: original ? '读原创故事' : film ? '读全片导读' : '跟着分集读', questions: chapterQuestions },
    { title: '认识角色', questions: world.characters.filter(p => p.name?.trim()).slice(0, 5).map(p => `${p.name}是谁？`) },
    { title: '故事中的场景', questions: sceneQuestions },
  ].map(group => ({ ...group, questions: [...new Set(group.questions)] })).filter(group => group.questions.length)
  const text = first?.intro?.trim() || world.reader_intro?.premise?.trim() || work.intro?.trim() || (first ? `从《${first.title}》开始读。` : '这里还没有收录章节。')
  const opening = work.slug === 'naruto-tv-2002' && chapters.some(c => c.slug === 'enter-naruto' && (c.episode == null || c.episode === 1)) ? {
    title: '忍者学校的毕业考试', text: '鸣人结印，使出的分身软绵绵地倒在地上。放学后，同学们戴着新护额去找家人，他一个人坐在秋千上。',
    question: '第一个真正认可鸣人的人是谁？', characterSlugs: ['iruka', 'naruto'],
  } : { title: first?.title || work.title, text, question: groups[0]?.questions[0] ?? null,
    characterSlugs: world.characters.filter(p => p.name && text.includes(p.name)).map(p => p.slug) }
  if (opening.question && first && !positions.has(opening.question) && work.slug === 'naruto-tv-2002') {
    positions.set(opening.question, { chapter: 'enter-naruto', scene: '' })
  }
  return { opening, groups, positions }
}
