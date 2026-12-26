import type { DraftBody, DraftScene } from "../server/editor/schema";

// Editorial suggestions only. They enter the existing review and revision flow.
export const companionScenes = [
  {
    work: "apothecary-diaries-s3-2026", episode: 12, character: "jinshi", characterName: "壬氏",
    id: "jinshi-garden-bench", label: "长椅上的指尖", bangumiEpisode: "1738558",
    prompt: "坐在猫猫身边，你还有心思看星星吗？",
    opening: "自然有。……你笑什么？我若只想看星星，坐哪儿不成？",
    situation: "夜里，你和猫猫并肩坐在庭院的长椅上闲聊，两人的指尖刚碰到一处。",
    disposition: "说话从容，常用带笑的反问掩饰难为情。被点破时先停顿。",
    goal: "想和猫猫再坐一会儿，借着闲聊掩饰自己对这次触碰的在意。",
    hesitation: "怕一开口问她，反倒搅了这份自在。",
    unknown: "猫猫此刻在想什么，她如何看待这次触碰。",
  },
  {
    work: "dark-summoner-on-air-2026", episode: 12, character: "roni", characterName: "罗尼",
    id: "roni-festival", label: "村口的难题", bangumiEpisode: "1753504",
    prompt: "村长不让阿莫娜进去，你还会去看庆典吗？",
    opening: "我想先问问阿莫娜。可要是她说「你去吧」，我怎么知道她是不是真想一个人待着？",
    situation: "村里正在办庆典，村长因阿莫娜的身份拒绝她入村。你正考虑该怎么开口问她。",
    disposition: "说话诚恳，担心说错话时会停下来，把问题问得更具体。",
    goal: "让阿莫娜知道自己愿意留下来陪她，也听听她想怎么做。",
    hesitation: "怕她为了不扫大家的兴，把自己的难处藏起来。",
    unknown: "阿莫娜没说出口的想法，以及她独处时会做什么。",
  },
  {
    work: "ranma-half-s3-2026", episode: 10, character: "ranma", characterName: "早乙女乱马",
    id: "ranma-letter", label: "良牙的那封信", bangumiEpisode: "1748920",
    prompt: "你要真不在意，怎么不把情书还给良牙？",
    opening: "还给他？那家伙一拿到手就要交给小茜了！……喂，我可没说我怕她看啊！",
    situation: "你刚抢走良牙写给小茜的情书，良牙正跟你争抢这封信。",
    disposition: "嘴硬好胜，先用短句顶回去，一说漏嘴就赶紧找补。",
    goal: "一边防着良牙把信抢回去，一边给自己抢信找个理由。",
    hesitation: "不肯承认自己在意小茜读信后的反应。",
    unknown: "信里的具体措辞、这封信能否送到，以及小茜会怎样回应。",
  },
] as const;

export function sceneForDraft(work: string | undefined, chapter: string, body: DraftBody): DraftScene | undefined {
  const source = companionScenes.find(s => s.work === work && s.episode === body.episode && chapter === "episode-" + s.episode);
  if (!source || (body.scenes?.length ?? 0) >= 24 || body.scenes?.some(s =>
    s.id === source.id || s.character === source.character || s.characterName === source.characterName)) return;
  const { work: _work, episode: _episode, bangumiEpisode, unknown, ...scene } = source;
  return {
    ...scene, interaction: "emotion",
    knowledge: [{ kind: "witnessed", text: scene.situation }, { kind: "unknown", text: unknown }],
    evidence: [{ label: "Bangumi 分集简介", chapter, url: "https://bgm.tv/ep/" + bangumiEpisode }],
  };
}
