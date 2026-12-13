import { explorationContentHref } from '@anime/shared/exploration'
import type { discoverHome } from './discover'
import { latestEpisodeHref, type LatestUpdate } from './latest-updates'

type HomeAgentData = Pick<Awaited<ReturnType<typeof discoverHome>>, 'featured' | 'covers' | 'latest'>

export function latestEpisodeImage(episode: LatestUpdate, page: Pick<HomeAgentData, 'featured' | 'covers'>) {
  return episode.image ?? [...page.featured, ...page.covers].find(work => work.slug === episode.work)?.image
}

export function homeAgentEntry({ latest, featured, covers }: HomeAgentData) {
  const episode = latest?.[0]
  if (episode) {
    return {
      label: '最新可聊',
      heading: episode.workName,
      accent: `第 ${episode.episode} 集`,
      action: '和角色聊这集',
      href: latestEpisodeHref(episode),
      image: latestEpisodeImage(episode, { featured, covers }),
    }
  }

  for (const work of [...featured, ...covers]) {
    if (!/^\/work\/[a-z0-9]+(?:-[a-z0-9]+)*$/.test(work.href)) continue
    const href = explorationContentHref(work.href)
    if (href) {
      return {
        label: '剧情陪聊',
        heading: '哪段剧情，',
        accent: '还想再聊聊？',
        description: '和 Agent 回看剧情，聊聊人物和你在意的细节。',
        context: `《${work.title}》`,
        action: '打开剧情陪聊',
        href: href + '&contextKind=work',
      }
    }
  }

  return {
    label: '追番对话',
    heading: '看完这一集，',
    accent: '找角色聊聊',
    description: '角色对话暂未开放。',
    action: '浏览作品目录',
    href: '/works',
  }
}
