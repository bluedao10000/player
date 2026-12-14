export const roleplayLandingCopy = {
  zh: {
    heading: '分集对话', aired: '已播出', scheduled: '待播出', episode: (number: number) => `第 ${number} 集`,
    back: '返回首页', unavailable: '这集角色场景暂未开放。', javascript: '启用 JavaScript 后可确认观看进度并进入角色对话。',
    invalid: '这条角色链接不完整。', revised: '这条角色链接指向的版本已更新。',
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
