export const weeklyLabels = {
  en: {
    title: 'This week', episode: (n: number) => `Episode ${n}`,
    aired: 'Aired internationally', scheduled: 'Scheduled internationally', watched: 'Watched', unwatched: 'To watch',
  },
  zh: {
    title: '本周更新', episode: (n: number) => `第 ${n} 集`,
    aired: '海外已播', scheduled: '海外待播', watched: '已看完', unwatched: '待看',
  },
  ja: {
    title: '今週の更新', episode: (n: number) => `第 ${n} 話`,
    aired: '海外配信済み', scheduled: '海外配信予定', watched: '視聴済み', unwatched: '未視聴',
  },
  ko: {
    title: '이번 주 공개', episode: (n: number) => `${n}화`,
    aired: '해외 공개', scheduled: '해외 공개 예정', watched: '시청 완료', unwatched: '미시청',
  },
}
