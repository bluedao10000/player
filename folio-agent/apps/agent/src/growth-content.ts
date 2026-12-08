// Editorial questions and interpretations from the Phase 2 shortlist. Scene facts are read at run time.
export const topics = {
  'takopi-ona-2025': {
    scene: 'stationery-shop',
    chapter: 'to-all-of-you',
    score: 82.5,
    channel: 'baidu',
    question: '《章鱼哔的原罪》为什么在终章回到文具店？',
    signal: '两篇独立的结局讨论提到时间顺序和两人的关系。',
    demand: 'https://bangumi.tv/blog/359051',
    official:
      'https://www.tbs.co.jp/anime/takopi_project/series/story/index.html',
    analysis:
      '从那支像章鱼的笔读起，它给两个人提供了开口的机会。她们究竟记起多少，仍留给观众判断。',
  },
  'naruto-tv-2002': {
    scene: 'two-bells',
    chapter: 'survival-test',
    score: 80,
    channel: 'xiaohongshu',
    question: '三个学生，两个铃铛：卡卡西把什么难题留给了第七班？',
    signal: '漫画抢铃铛点评提供相邻需求，需单独核对动画集号。',
    demand: 'https://www.bilibili.com/opus/125016692576814010',
    official: 'https://naruto-official.com/en/anime/naruto1/list/01_229',
    analysis:
      '先数铃铛，很容易把同伴看成竞争对手。重看下一集分享午饭的选择，再想想卡卡西观察的是什么。',
  },
  'cowboy-bebop-tv': {
    scene: 'cathedral-window',
    chapter: 'ballad-of-fallen-angels',
    score: 77.5,
    channel: 'zhihu',
    question: '怎样理解《星际牛仔》第五集教堂坠落时的闪回？',
    signal: '已有长文讨论教堂、音乐和闪回，适合补足具体段落定位。',
    demand: 'https://www.gcores.com/articles/147953',
    official: 'https://www.cowboy-bebop.net/story/',
    analysis:
      '在坠落和回忆之间切换，改变了我们看待眼前交锋的方式。仅凭这几帧，很难断定往事的先后顺序。',
  },
} as const
export type Work = keyof typeof topics
export const site = 'https://www.folio.example'

export async function collect(work: Work, signal: AbortSignal) {
  const topic = topics[work]
  const base = site + '/api/v1/knowledge/worlds/' + work
  const sceneURL = base + '/scenes/' + topic.scene
  const chapterURL = base + '/chapters/' + topic.chapter
  async function read(url: string) {
    const res = await fetch(url, {
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
    })
    if (!res.ok) throw Error('公开资料 HTTP ' + res.status)
    return res.json()
  }
  const [scene, chapter] = await Promise.all([read(sceneURL), read(chapterURL)])
  const path = '/work/' + work + '/chapter/' + topic.chapter
  const scenePath = '/work/' + work + '/scene/' + topic.scene
  const anchor = 'passage-' + topic.scene
  if (
    scene.scene?.href !== scenePath ||
    chapter.chapter?.href !== path ||
    scene.return_to?.href !== path + '#' + anchor ||
    !chapter.blocks?.some((b: { anchors?: string[] }) =>
      b.anchors?.includes(anchor),
    ) ||
    !chapter.scenes?.some((s: { href: string }) => s.href === scenePath) ||
    ![
      scene.scene.text,
      chapter.chapter.label,
      chapter.chapter.title,
      scene.work?.title,
    ].every((v) => typeof v === 'string' && v.trim())
  )
    throw Error('章节、场景或回跳原段未通过核对')
  return {
    retrievedAt: new Date().toISOString(),
    sceneURL,
    chapterURL,
    landing: site + path + '#' + anchor,
    work: String(scene.work.title),
    label: String(chapter.chapter.label),
    chapter: String(chapter.chapter.title),
    fact: String(scene.scene.text),
    demand: topic.demand,
    signal: topic.signal,
    official: topic.official,
    searchVolume: null,
  }
}

export function prepare(
  work: Work,
  evidence: Awaited<ReturnType<typeof collect>>,
) {
  const topic = topics[work]
  const intro = evidence.work + ' · ' + evidence.label + '含剧透'
  const body =
    topic.channel === 'xiaohongshu'
      ? [
          '封面｜' + topic.question,
          '第二张｜' + evidence.fact,
          '第三张｜' + topic.analysis,
        ]
      : [topic.question, intro, evidence.fact, topic.analysis]
  const destination = new URL(evidence.landing)
  if (topic.channel !== 'baidu') {
    destination.search = new URLSearchParams({
      utm_source: topic.channel,
      utm_medium: 'social',
      utm_campaign: 'first-readers',
    }).toString()
  }
  return {
    question: topic.question,
    score: topic.score,
    prioritySource: 'docs/growth/priority-works.md',
    plan: '回应选题后引导读者回到原段，观察到达章节后的有效阅读。',
    evidence,
    channel: topic.channel,
    disclosure: intro,
    body,
    destination: destination.href,
    reference: evidence.fact,
    analysis: topic.analysis,
    original: '编辑组织与导读提问；使用自制文字排版。',
    callToAction:
      '打开《' + evidence.chapter + '》的对应段落，读一读这一幕的前后文。',
    rightsReview: '发布前复核版本、来源和文字使用范围；配图仅用自制文字卡。',
    cost: { modelCalls: 0, tokens: 0, modelCostCNY: 0, humanMinutes: null },
  }
}
