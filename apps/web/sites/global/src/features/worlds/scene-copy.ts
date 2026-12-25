export const sceneCopy = {
  zh: {
    role: '和{name}聊', ask: '问 Folio', actor: '和角色聊', ai: 'AI 同人演绎', recap: '本集回顾', art: '本集插图',
    intro: '选一句再改，或自己写', waiting: '正在等角色回应…', stop: '停止等待', retry: '重试', back: '返回作品',
    share: '分享场景', copied: '已复制场景链接', link: '仅分享公开场景，不含你的对话。', close: '关闭', latest: '回到最新消息',
    copy: '复制场景链接', review: '回顾与更多', original: '原文', expand: '展开场景', collapse: '收起场景', edit: '已保留你的输入，清空后可换一句。',
    generic: ['我想先听听你的打算。', '如果我也在场，能帮上什么忙？', '等等，你最担心的是什么？'],
    question: ['我想先听听你的答案。', '让我想想，我们还有别的选择吗？', '你为什么会这么问？'],
    casino: ['先猜大小吧，我陪你玩一局。', '先别急，我们看看谁最会玩。', '刚到王都，怎么就惦记上赌场了？'],
    casinoTitle: '王都赌场', casinoLine: '我刚到韦布恩海姆，正打算去赌场看看！你觉得我该先去玩哪一种？',
  },
  en: {
    role: 'Talk to {name}', ask: 'Ask Folio', actor: 'Talk to a character', ai: 'AI fan roleplay', recap: 'Episode recap', art: 'Episode art',
    intro: 'Pick a reply to edit, or write your own', waiting: 'Waiting for a reply…', stop: 'Stop waiting', retry: 'Retry', back: 'Back to work',
    share: 'Share scene', copied: 'Scene link copied', link: 'Only the public scene is shared. Your chat stays private.', close: 'Close', latest: 'Latest message',
    copy: 'Copy scene link', review: 'Recap and more', original: 'Original', expand: 'Show scene', collapse: 'Hide scene', edit: 'Your draft is safe. Clear it to choose another reply.',
    generic: ['What’s your plan?', 'What could I do to help?', 'Wait, what worries you most?'],
    question: ['I’d love to hear your answer first.', 'Let me think. Are there other options?', 'What made you ask?'],
    casino: ['Let’s try high or low. I’ll play a round with you.', 'Let’s watch the best players first.', 'Why head straight to the casino?'],
    casinoTitle: 'The royal capital’s casino', casinoLine: 'I just got to the royal capital and I’m heading to the casino! What do you think I should play first?',
  },
  ja: {
    role: '{name}と話す', ask: 'Folio に聞く', actor: 'キャラと話す', ai: 'AI による二次創作', recap: '今回のあらすじ', art: '今回のイラスト',
    intro: '返事を選んで編集するか、自由に書いてみよう', waiting: '返事を待っています…', stop: '待機をやめる', retry: '再試行', back: '作品に戻る',
    share: '場面を共有', copied: 'リンクをコピーしました', link: '公開中の場面だけを共有します。会話は含まれません。', close: '閉じる', latest: '最新のメッセージへ',
    copy: '場面のリンクをコピー', review: '振り返り・その他', original: '原文', expand: '場面を表示', collapse: '場面をたたむ', edit: '下書きは残っています。消すと別の返事を選べます。',
    generic: ['まずは君の考えを聞かせて。', '私にも手伝えることはある？', '待って、何が一番心配なの？'],
    question: ['先に君の答えを聞いてみたいな。', 'ちょっと考えさせて。他にも選択肢はある？', 'どうしてそう聞くの？'],
    casino: ['まずはハイ・アンド・ロー。一緒に一回やってみよう。', 'まずは上手な人の様子を見ようよ。', '王都に着いて真っ先にカジノに行くのはどうして？'],
    casinoTitle: '王都のカジノ', casinoLine: '王都に着いたばかりなんだけど、さっそくカジノに行ってみようと思って！ 何から遊ぶのがいいかな？',
  },
  ko: {
    role: '{name}와 대화', ask: 'Folio에 질문', actor: '캐릭터와 대화', ai: 'AI 팬 창작 대화', recap: '이번 화 줄거리', art: '이번 화 삽화',
    intro: '답변을 골라 수정하거나 직접 써 보세요', waiting: '답변을 기다리는 중…', stop: '대기 중지', retry: '다시 시도', back: '작품으로 돌아가기',
    share: '장면 공유', copied: '장면 링크를 복사했어요', link: '공개 장면만 공유하며 내 대화는 포함되지 않아요.', close: '닫기', latest: '최신 메시지로',
    copy: '장면 링크 복사', review: '돌아보기 및 더 보기', original: '원문', expand: '장면 펼치기', collapse: '장면 접기', edit: '작성 중인 내용은 그대로예요. 지우면 다른 답변을 고를 수 있어요.',
    generic: ['먼저 네 계획을 듣고 싶어.', '내가 도울 일이 있을까?', '잠깐, 뭐가 제일 걱정돼?'],
    question: ['네 답부터 들어 보고 싶어.', '잠시만, 다른 방법은 없을까?', '왜 그렇게 물어봐?'],
    casino: ['먼저 하이로우 어때? 한 판 같이 하자.', '일단 누가 제일 잘하는지 지켜보자.', '왕도에 도착하자마자 왜 카지노부터 가는 거야?'],
    casinoTitle: '왕도의 카지노', casinoLine: '방금 왕도에 도착해서 카지노에 가 보려고 해! 뭐부터 해 보는 게 좋을까?',
  },
}
export type SceneLocale = keyof typeof sceneCopy

export function sceneReplies(locale: SceneLocale, opening: string, casino: boolean, prompt: string) {
  const copy = sceneCopy[locale]
  if (casino) return copy.casino
  const question = /[?？]/.test(opening)
  const options = question ? copy.question : copy.generic
  // An editorial suggestion is useful unless it just returns the character's question.
  if (!prompt.trim() || prompt === opening || (question && /[?？]/.test(prompt)) || locale !== 'zh') return options
  return Array.from(new Set([prompt, ...options])).slice(0, 3)
}

export function sceneActor(work: string, name: string, locale: SceneLocale) {
  if (work !== 'sekamajo-tv-2026' || name !== '罗娜') return name
  return { zh: '罗娜', en: 'Lorna', ja: 'ローナ', ko: '로나' }[locale]
}
