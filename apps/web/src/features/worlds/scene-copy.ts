export const sceneCopy = {
  role: '和{name}聊', ask: '剧情问答', actor: '角色演绎', ai: 'AI 同人演绎', art: '本集插图',
  intro: '选一句再改，或自己写', waiting: '正在等角色回应…', stop: '停止等待', retry: '重试',
  share: '分享场景', copied: '已复制场景链接', link: '仅分享公开场景，不含你的对话。', close: '关闭', latest: '回到最新消息',
  copy: '复制场景链接', expand: '展开场景', collapse: '收起场景', edit: '已保留你的输入，清空后可换一句。',
  nextTrigger: '怎么接？', nextLoading: '想想怎么接…', nextLabel: '我可以说',
}

function normalizeLine(text: string) {
  return text.normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, '').toLowerCase()
}

export function sceneReplies(
  opening: string,
  prompt: string,
  readerStarters?: readonly string[],
  invitationPrompt?: string,
) {
  const openingKey = normalizeLine(opening)
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string | undefined) => {
    const value = raw?.trim()
    if (!value || out.length >= 3) return
    const key = normalizeLine(value)
    if (!key || (openingKey && key === openingKey) || seen.has(key)) return
    seen.add(key)
    out.push(value)
  }
  push(invitationPrompt)
  const dynamic = (readerStarters ?? []).map(item => item.trim()).filter(Boolean)
  for (const item of dynamic) push(item)
  if (dynamic.length === 0) push(prompt)
  return out
}
