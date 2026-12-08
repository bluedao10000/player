import type { CheerioAPI } from 'cheerio'
import {
  readEpisodeDocuments,
  episodeOutline,
  type EpisodePlan,
} from './episode-plan.ts'

type EpisodeEvidence = Pick<EpisodePlan, 'number' | 'official' | 'guide' | 'sourceRules' | 'officialTitle' | 'guideTitle'>

export type Template = EpisodePlan & {
  people: { slug: string; name: string }[]
  portraitReferences?: Record<string, { sourceSHA: string; referenceURL: string }>
  art: { sourceSHA: string; referenceURL: string }
  sourceBundle?: EpisodeEvidence
}
export async function locateEpisode(
  previous: Template,
  number: number,
  official: CheerioAPI,
  guide: CheerioAPI,
) {
  const rules = previous.sourceRules
  if (rules?.guide !== 'wiki-episode') throw Error('缺少可复用的分集来源规则')
  const labels = official(rules.entry)
    .toArray()
    .map((el) => {
      const node = official(el).find(rules.heading)
      return rules.attribute ? node.attr(rules.attribute) : node.text()
    })
    .map((s) => s?.normalize('NFKC').match(/^#\s*(\d+)\s+(.+)$/))
    .filter((m) => m && Number(m[1]) === number)
  const row = guide('#ep' + number).closest('tr')
  const guideTitle = row
    .find('.summary')
    .first()
    .text()
    .match(/"([^"]+)"/)?.[1]
  if (labels.length !== 1 || !guideTitle)
    throw Error('分集编号或标题无法唯一定位')
  const source = {
    number,
    official: previous.official,
    guide: previous.guide.split('#')[0] + '#ep' + number,
    sourceRules: rules,
    officialTitle: labels[0]![2].trim(),
    guideTitle,
  }
  const docs = await readEpisodeDocuments(source, async (url) =>
    url === source.official ? official : guide,
  )
  return { source, docs }
}
export function compileEpisode(
  previous: Template,
  located: { source: EpisodeEvidence; docs: Awaited<ReturnType<typeof readEpisodeDocuments>> },
  draft: {
    slug: string
    title: string
    intro: string
    place: string
    sceneSlug: string
    sceneName: string
    sceneBeat: number
    artBrief: string
    artCharacter?: string
    setting: [string, number]
    people: { slug: string; beat: number; evidence: string }[]
    beats: EpisodePlan['beats']
  },
) {
  const {
    beats,
    slug,
    title,
    intro,
    place,
    sceneSlug,
    sceneName,
    sceneBeat,
    setting,
    artBrief,
  } = draft
  if (
    ![slug, sceneSlug].every(
      (s) => typeof s === 'string' && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(s),
    ) ||
    ![title, intro, place, sceneName, artBrief].every(
      (s) => typeof s === 'string' && s.trim(),
    ) ||
    !Array.isArray(beats) ||
    beats.length < 4 ||
    beats.length > 6
  )
    throw Error('分集配置字段不完整')
  const validBeat = (n: number) =>
    Number.isInteger(n) && n > 0 && n <= beats.length
  if (
    !validBeat(sceneBeat) ||
    !Array.isArray(setting) ||
    !setting[0] ||
    !validBeat(setting[1]) ||
    !Array.isArray(draft.people) ||
    !draft.people.length ||
    !beats.some((b) => b.officialSentence) ||
    !['cause', 'turn', 'motive'].every((kind) =>
      beats.some((b) => b.kind === kind),
    )
  )
    throw Error('缺少五维验收所需定位')
  if (
    typeof setting[0] !== 'string' || Array.from(setting[0]).length > 24 || /[、,，;；]/.test(setting[0]) ||
    ['世界观', '设定', '人物', '剧情', '时间线', '图片'].includes(
      setting[0].trim(),
    )
  )
    throw Error('世界设定必须是本集具体概念')
  const outline = episodeOutline({ ...located.source, beats, people: draft.people }, located.docs)
  const people = draft.people.map(({ slug, beat, evidence }) => {
    const existing = previous.people.find((p) => p.slug === slug)
    if (!existing || !validBeat(beat)) throw Error('角色或段落未登记')
    if (typeof evidence !== 'string' || evidence.trim().length < 3 ||
        !outline[beat - 1].evidence.some(source => source.text.includes(evidence))) {
      throw Error('人物出场必须引用所在段落的原文')
    }
    return { slug, name: existing.name, beat, evidence }
  })
  const references = previous.portraitReferences ?? {}
  const reference = draft.artCharacter ? references[draft.artCharacter] : previous.art
  if (!reference || (Object.keys(references).length > 0 && !draft.artCharacter))
    throw Error('场景缺少可复用且与人物匹配的肖像')
  if (draft.artCharacter && !people.some(p => p.slug === draft.artCharacter && p.beat === sceneBeat && artBrief.includes(p.name)))
    throw Error('场景人物须在对应段落出现并和肖像匹配')
  const onStage = people.filter(p => p.beat === sceneBeat)
  const lead = onStage.find(p => p.slug === draft.artCharacter)
  const second = lead && onStage.find(p => p.slug !== lead.slug && references[p.slug] && artBrief.includes(p.name))
  const passages = outline[sceneBeat - 1].evidence
  const fact = lead
    ? passages.find(p => p.text.includes(lead.evidence) && (!second || p.text.includes(second.evidence)))
    : passages[0]
  if (!fact) throw Error('同一画面的两个人物需要同一处可核对的出场原文')
  const spec = {
    ...located.source,
    beats,
    slug,
    title,
    intro,
    place,
    sceneSlug,
    sceneName,
    sceneBeat,
    people,
    setting,
    art: {
      brief: artBrief,
      placement: 'scene',
      anchor: {
        chapter: slug, scene: sceneSlug, place,
        source: fact.id + '#' + fact.sentence, quote: fact.text,
        cast: onStage.map(p => p.name),
      },
      ...(lead ? { referenceName: lead.name } : {}),
      ...(second ? { companion: { ...references[second.slug], character: second.slug, name: second.name } } : {}),
      referenceURL: reference.referenceURL,
      sourceSHA: reference.sourceSHA,
      ...(draft.artCharacter ? { character: draft.artCharacter } : {}),
    },
    publishToReader: false,
  }
  return spec
}
