export const sceneCopy = {
  role: '和{name}聊', ask: '剧情问答', actor: '角色演绎', ai: 'AI 同人演绎', art: '本集插图',
  intro: '选一句再改，或自己写', waiting: '正在等角色回应…', stop: '停止等待', retry: '重试',
  share: '分享场景', copied: '已复制场景链接', link: '仅分享公开场景，不含你的对话。', close: '关闭', latest: '回到最新消息',
  copy: '复制场景链接', expand: '展开场景', collapse: '收起场景', edit: '已保留你的输入，清空后可换一句。',
}

export function sceneReplies(opening: string, prompt: string) {
  const question = /[?？]/.test(opening)
  const options = question
    ? ['我想先听听你的答案。', '让我想想，我们还有别的选择吗？', '你为什么会这么问？']
    : ['我想先听听你的打算。', '如果我也在场，能帮上什么忙？', '等等，你最担心的是什么？']
  if (!prompt.trim() || prompt === opening || (question && /[?？]/.test(prompt))) return options
  return Array.from(new Set([prompt, ...options])).slice(0, 3)
}
