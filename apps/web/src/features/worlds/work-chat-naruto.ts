type ChapterReference = { slug: string; episode: number; scene: string }

export type StoryTopic = {
  overview?: boolean
  question: string
  aliases: string[]
  title: string
  paragraphs: string[]
  description: string
  chapters: ChapterReference[]
  characters: string[]
}

type StoryBook = {
  opening: { title: string; text: string; topic: StoryTopic }
  groups: { title: string; topics: StoryTopic[] }[]
}

const graduation = { slug: 'enter-naruto', episode: 1, scene: 'academy-exam' }
const villagePath = { slug: 'konohamaru', episode: 2, scene: 'village-path' }
const teamSeven = { slug: 'team-seven', episode: 3, scene: 'teammates' }
const bells = { slug: 'survival-test', episode: 4, scene: 'two-bells' }
const lunch = { slug: 'kakashis-decision', episode: 5, scene: 'shared-lunch' }

const recognition: StoryTopic = {
  question: '鸣人的第一条护额，是谁给他的？', aliases: ['第一个真正认可鸣人的人是谁？', '谁最先认可鸣人', '谁是第一个认可鸣人的人'],
  title: '伊鲁卡把自己的护额给了他',
  paragraphs: [
    '是伊鲁卡。白天，是他判鸣人的分身术不合格。那天夜里，鸣人受水木哄骗，偷走了封印之书。水木向鸣人掷出手里剑，伊鲁卡扑过去，用后背挡了下来。',
    '鸣人躲在树后，听见伊鲁卡说，鸣人是自己的学生。他冲出来，用刚学会的多重影分身术打倒了水木。伊鲁卡让鸣人闭上眼睛，把自己的护额系在他额前，告诉他毕业了。',
  ],
  description: '伊鲁卡用一条护额，告诉鸣人他已经是一名忍者。',
  chapters: [graduation], characters: ['iruka', 'naruto'],
}

export const naruto: StoryBook = {
  opening: {
    title: '忍者学校的毕业考试',
    text: '鸣人结印，使出的分身软绵绵地倒在地上。放学后，同学们戴着新护额去找家人，他一个人坐在秋千上。',
    topic: recognition,
  },
  groups: [
    { title: '第一次认识火影', topics: [
      {
        overview: true,
        question: '没看过火影，它大概讲了什么？', aliases: ['我没看过火影，它讲的是一个怎样的故事？', '火影忍者讲的是什么故事', '火影讲什么', '鸣人为什么想当火影'],
        title: '那个想当火影的孩子',
        paragraphs: [
          '鸣人想当木叶村的火影。村里人一见他就躲，他却盼着有一天，大家都知道他的名字。为了引人注意，他爬上火影岩，把历代火影的石像涂了个大花脸。',
          '在忍者学校，他连毕业要考的分身术都使不好。毕业那天，老师伊鲁卡为他挡下水木的攻击。鸣人戴上的第一条护额，就是伊鲁卡从自己额头上解下来的。',
        ],
        description: '鸣人想当火影的故事，就是从这场毕业考试开始的。',
        chapters: [graduation], characters: ['naruto', 'iruka'],
      },
      {
        question: '鸣人为什么总是一个人？', aliases: ['鸣人为什么这么孤单', '为什么鸣人总是独来独往'],
        title: '想让人回头看一眼',
        paragraphs: [
          '鸣人从小没有父母陪着。毕业考试那天，别的孩子一出校门就有人上去看他们的新护额。鸣人没考过，一个人坐在校门外的秋千上。',
          '村里的大人平时躲着他，他就去火影岩上涂鸦。伊鲁卡逮住他，盯着他把石像擦干净，收工后带他去吃了一乐拉面。',
        ],
        description: '火影岩上的恶作剧，是鸣人引人注意的办法。',
        chapters: [graduation], characters: ['naruto'],
      },
      {
        question: '忍者平时都在做些什么？', aliases: ['木叶的忍者平时做什么', '忍者平常做什么'],
        title: '练分身，也抢铃铛',
        paragraphs: [
          '在木叶，伊鲁卡在忍者学校教学生练忍术。毕业考试轮到鸣人，他得当着老师的面施展分身术。',
          '毕业后，鸣人和两个队友跟卡卡西到演习场报到。卡卡西把两枚铃铛挂在腰间，让他们在午饭前把铃铛抢走。',
        ],
        description: '教室里的分身术和演习场上的铃铛，都是木叶忍者的功课。',
        chapters: [graduation, bells], characters: ['iruka', 'naruto', 'kakashi'],
      },
      {
        question: '木叶村是个什么样的地方？', aliases: ['木叶村是什么地方', '木叶村是什么样的'],
        title: '火影岩下的忍者村',
        paragraphs: [
          '木叶是鸣人长大的忍者村。村子上方的山岩上刻着历代火影的脸。鸣人在岩壁上涂了颜料，伊鲁卡一路把他追回了忍者学校。',
          '村里许多大人在九尾袭村时失去过亲人。九尾如今封印在鸣人体内，有些人因此疏远了他。伊鲁卡也在那一夜失去了父母，后来成了鸣人的老师。',
        ],
        description: '火影岩下的街巷和忍者学校，都是鸣人长大的地方。',
        chapters: [graduation], characters: ['naruto', 'iruka'],
      },
    ] },
    { title: '先认识鸣人', topics: [
      {
        question: '鸣人小时候经历过什么？', aliases: ['鸣人的童年是怎样的', '鸣人小时候怎么过的'],
        title: '那次没通过的毕业考试',
        paragraphs: [
          '鸣人是个孤儿。他想当火影，让村里的人都承认他。可到了忍者学校的毕业考试，他只变出一个瘫在地上的分身，没能领到护额。',
          '水木骗他说还有一场补考。鸣人照他的话偷走封印之书，练会了多重影分身术。等到水木出手抢卷轴，伊鲁卡替鸣人挡下攻击，鸣人也用刚学会的术救下了老师。',
        ],
        description: '毕业考落榜到戴上第一条护额，鸣人熬过了漫长的一夜。',
        chapters: [graduation], characters: ['naruto', 'iruka'],
      },
      {
        question: '为什么村里的人不太愿意接近鸣人？', aliases: ['村民为什么躲着鸣人', '村里人为什么讨厌鸣人'],
        title: '大人们记得九尾袭村的那一夜',
        paragraphs: [
          '九尾袭击木叶，夺去了许多村民的性命。四代火影把九尾封印在刚出生的鸣人体内。经历过那场灾难的大人知道这件事，有些人把对九尾的怨恨也算在了鸣人头上。',
          '木叶禁止大人向孩子提起这个秘密。鸣人看得见他们躲着自己，却一直不知道缘故，直到水木当着他的面说破。',
        ],
        description: '水木说破的秘密，解释了村民对鸣人的态度。',
        chapters: [graduation], characters: ['naruto'],
      },
      recognition,
    ] },
    { title: '跟着剧情往下看', topics: [
      {
        question: '鸣人是怎么认识木叶丸的？', aliases: ['鸣人和木叶丸是怎么认识的', '木叶丸怎么认识鸣人的'],
        title: '两个都想让人记住名字的孩子',
        paragraphs: [
          '去办忍者登记时，鸣人碰见了三代火影的孙子木叶丸。木叶丸自己绊了一跤，却怪到鸣人头上。旁人搬出他爷爷的名号，鸣人还是揍了他一拳。',
          '木叶丸一路跟着鸣人，要拜他为师。他想学会能打败爷爷的术，好让村里的人叫他的名字，不再只叫他“火影的孙子”。',
        ],
        description: '刚办忍者登记的鸣人遇见了想摆脱祖父名号的木叶丸。',
        chapters: [villagePath], characters: ['naruto', 'konohamaru'],
      },
      {
        question: '第七班是怎么组成的？', aliases: ['第七班怎么分的', '第七班是怎么组队的'],
        title: '分班名单上的三个名字',
        paragraphs: [
          '毕业生分班时，伊鲁卡念出了第七班的名单。鸣人听到小樱的名字，立刻欢呼起来。等老师念到佐助，这回高兴的是小樱。',
          '鸣人不服气，问自己为什么偏要跟佐助一组。伊鲁卡说，佐助的成绩全班第一，鸣人排在最后，分班得顾到各组的实力。三人分到的带队老师是卡卡西。',
        ],
        description: '一张分班名单把鸣人、小樱和佐助凑到了一起。',
        chapters: [teamSeven], characters: ['naruto', 'sakura', 'sasuke'],
      },
      {
        question: '两枚铃铛的考验后来怎么样了？', aliases: ['抢铃铛的考验最后怎么样了', '第七班通过铃铛考验了吗'],
        title: '一枚铃铛也没抢到，三个人却都过了关',
        paragraphs: [
          '到了中午，两枚铃铛都还挂在卡卡西身上。鸣人偷吃午饭，被绑在木桩上。卡卡西给佐助和小樱留下便当，特意交代谁也不许分给鸣人。',
          '卡卡西一走，佐助便把自己的便当递给鸣人。下午还得一起抢铃铛，他不想让队友饿得使不上劲。小樱也递过了饭。卡卡西回来，看见三人肯一起担责，宣布他们都通过了考验。',
        ],
        description: '演习场上的考题，到分午饭时才有了答案。',
        chapters: [bells, lunch], characters: ['kakashi', 'sasuke', 'sakura', 'naruto'],
      },
    ] },
  ],
}
