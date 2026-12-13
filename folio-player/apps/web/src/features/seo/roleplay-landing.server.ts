import { latestRevision } from '../worlds/latest-updates'

export type ReadRoleplayStatus = (work: string, chapter: string) => Promise<Response>

type Status = { title?: string; episode: number; status: 'aired' | 'scheduled'; revision?: number }

export async function readRoleplayStatus(read: ReadRoleplayStatus, work: string, chapter: string): Promise<Status | undefined> {
  try {
    const response = await read(work, chapter)
    if (!response.ok) {
      await response.body?.cancel()
      return
    }
    const value: unknown = await response.json()
    if (typeof value !== 'object' || value === null || !('episode' in value) || !('status' in value) ||
      typeof value.episode !== 'number' || !Number.isSafeInteger(value.episode) || value.episode < 1 ||
      (value.status !== 'aired' && value.status !== 'scheduled')) return
    const title = 'title' in value && typeof value.title === 'string' ? value.title : undefined
    const revision = 'revision' in value ? latestRevision(value.revision) : undefined
    return { title, episode: value.episode, status: value.status, revision }
  } catch {
    return
  }
}

export const roleplayLandingCopy = {
  zh: {
    heading: '分集对话', aired: '已播出', scheduled: '待播出', episode: (number: number) => `第 ${number} 集`,
    back: '返回本周更新', unavailable: '这集角色场景暂未开放。', javascript: '启用 JavaScript 后可确认观看进度并进入角色对话。',
  },
  en: {
    heading: 'Episode conversation', aired: 'Aired', scheduled: 'Upcoming', episode: (number: number) => `Episode ${number}`,
    back: 'Back to this week’s episodes', unavailable: 'This episode’s character scenes are unavailable.',
    javascript: 'Enable JavaScript to confirm you’ve watched and open the conversation.',
  },
  ja: {
    heading: 'エピソードの会話', aired: '配信済み', scheduled: '配信予定', episode: (number: number) => `第${number}話`,
    back: '今週の更新に戻る', unavailable: 'この話の場面はまだ公開されていません。',
    javascript: '視聴確認と会話には JavaScript を有効にしてください。',
  },
  ko: {
    heading: '회차 대화', aired: '공개됨', scheduled: '공개 예정', episode: (number: number) => `제${number}화`,
    back: '이번 주 회차로 돌아가기', unavailable: '이 회차의 대화 장면을 이용할 수 없습니다.',
    javascript: '시청을 확인하고 대화하려면 JavaScript를 켜 주세요.',
  },
}
