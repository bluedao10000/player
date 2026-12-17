export const weeklyLabels = {
  en: {
    chat: (n: number) => `Discuss episode ${n}`, more: 'Show all episodes', less: 'Show fewer',
    title: 'This week', episode: (n: number) => `Episode ${n}`,
    aired: 'Aired internationally', scheduled: 'Scheduled internationally', watched: 'Watched', unwatched: 'To watch',
    resume: 'Continue chatting', follow: 'Follow', unfollow: 'Unfollow', followError: 'Couldn’t update your follows. Try again.',
    watchesError: 'Couldn’t load your watch progress.', followsError: 'Couldn’t load your follows.',
    failed: 'This week’s schedule is temporarily unavailable.', empty: 'No episodes this week.',
  },
  zh: {
    chat: (n: number) => `聊第 ${n} 集`, more: '展开全部剧集', less: '收起',
    title: '本周更新', episode: (n: number) => `第 ${n} 集`,
    aired: '海外已播', scheduled: '海外待播', watched: '已看完', unwatched: '待看',
    resume: '接着聊', follow: '追番', unfollow: '取消追番', followError: '追番状态没改成功，再试一次？',
    watchesError: '观看进度没加载出来。', followsError: '追番列表没加载出来。',
    failed: '本周的更新列表没加载出来。', empty: '这周没有新集。',
  },
  ja: {
    chat: (n: number) => `第${n}話について話す`, more: 'すべてのエピソードを表示', less: '折りたたむ',
    title: '今週の更新', episode: (n: number) => `第 ${n} 話`,
    aired: '海外配信済み', scheduled: '海外配信予定', watched: '視聴済み', unwatched: '未視聴',
    resume: '会話を続ける', follow: 'フォロー', unfollow: 'フォローを解除', followError: 'フォローを更新できませんでした。もう一度お試しください。',
    watchesError: '視聴状況を読み込めませんでした。', followsError: 'フォロー中の作品を読み込めませんでした。',
    failed: '今週の配信予定を読み込めません。', empty: '今週の更新はありません。',
  },
  ko: {
    chat: (n: number) => `${n}화 이야기하기`, more: '모든 회차 보기', less: '접기',
    title: '이번 주 공개', episode: (n: number) => `${n}화`,
    aired: '해외 공개', scheduled: '해외 공개 예정', watched: '시청 완료', unwatched: '미시청',
    resume: '이어서 대화', follow: '팔로우', unfollow: '팔로우 취소', followError: '팔로우를 변경하지 못했어요. 다시 시도해 주세요.',
    watchesError: '시청 기록을 불러오지 못했어요.', followsError: '팔로우 목록을 불러오지 못했어요.',
    failed: '이번 주 공개 일정을 불러올 수 없어요.', empty: '이번 주에 공개되는 회차가 없어요.',
  },
}
