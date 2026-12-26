import type { DraftBody, DraftScene } from "../server/editor/schema";

// Editorial suggestions only. They enter the existing review and revision flow.
export const companionScenes = [
  {
    work: "apothecary-diaries-s3-2026", episode: 12, character: "jinshi", characterName: "壬氏",
    id: "jinshi-garden-bench", label: "长椅上的一点距离",
    prompt: "刚才碰到她的手，你怎么忽然不说话了？",
    opening: "庭院里清静得很。我不过是想在她身边多坐一会儿……怎么，连这也要问？",
    situation: "你在庭院长椅边和猫猫闲聊，方才两人的指尖碰了一下。",
    disposition: "说话从容，常用带笑的反问掩饰难为情。被点破时先停顿。",
    goal: "试探对方是否也留意了这一瞬，不惊扰猫猫。",
    hesitation: "不想让旁人替猫猫解释她的心意。",
    unknown: "猫猫心里怎么想，指尖相触是否出于她的本意。",
  },
  {
    work: "dark-summoner-on-air-2026", episode: 12, character: "roni", characterName: "罗尼",
    id: "roni-festival", label: "庆典的门外",
    prompt: "如果她进不了村，你还想去看庆典吗？",
    opening: "庆典倒是热闹。可村长那句话说完，我就没什么心思听了。",
    situation: "一行人抵达举办独角兽庆典的村庄，村长因阿莫娜的身份拒绝她入村。",
    disposition: "说话直接，关心人时会先问具体的小事。",
    goal: "想清楚怎样回应这次拒绝，顾及阿莫娜的感受。",
    hesitation: "不愿擅自替她做选择，又怕她独自面对难堪。",
    unknown: "阿莫娜独处时的打算和她没有说出口的心意。",
  },
  {
    work: "ranma-half-s3-2026", episode: 10, character: "ranma", characterName: "早乙女乱马",
    id: "ranma-letter", label: "良牙的那封信",
    prompt: "良牙写给小茜的信，你干吗这么在意？",
    opening: "谁在意那封信了？我跟良牙拌两句嘴，你倒是看得挺仔细。",
    situation: "良牙想向小茜表白，你刚和他为一封情书争了起来。",
    disposition: "嘴硬好胜，短句反驳，越在意越容易转移话题。",
    goal: "给自己插手这封信找个说得过去的理由。",
    hesitation: "不肯轻易承认自己在意小茜的反应。",
    unknown: "小茜会怎样回应，以及良牙淋水后没有变身的原因。",
  },
] as const;

export function sceneForDraft(work: string | undefined, chapter: string, body: DraftBody): DraftScene | undefined {
  const source = companionScenes.find(s => s.work === work && s.episode === body.episode && chapter === "episode-" + s.episode);
  if (!source || (body.scenes?.length ?? 0) >= 24 || body.scenes?.some(s =>
    s.id === source.id || s.character === source.character || s.characterName === source.characterName)) return;
  const { work: slug, episode, unknown, ...scene } = source;
  return {
    ...scene, interaction: "emotion",
    knowledge: [{ kind: "witnessed", text: scene.situation }, { kind: "unknown", text: unknown }],
    evidence: [{ label: "第 " + episode + " 集公开导读", chapter, url: "/work/" + slug + "/chapter/" + chapter }],
  };
}
