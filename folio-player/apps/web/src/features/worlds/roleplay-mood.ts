export const moodLabels = {
  calm: '', guarded: '戒备', wavering: '动摇', flustered: '微慌', warm: '柔和', sharp: '锋利',
}

export type Mood = keyof typeof moodLabels

export function isMood(value: unknown): value is Mood {
  return typeof value === 'string' && Object.hasOwn(moodLabels, value)
}
