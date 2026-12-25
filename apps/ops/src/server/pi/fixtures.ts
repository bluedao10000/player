import type { RoleplayTurn } from "./knowledge";
import type { Hooks } from "../../contracts/ops-types";

export const demoEpisodes: readonly Hooks[] = [{
  workSlug: "kusuriya-s3-2026",
  chapterSlug: "episode-11",
  workTitle: "药屋少女的呢喃 第三季",
  episode: 11,
  characterSlug: "maomao",
  characterName: "猫猫",
  sceneId: "west-capital-banquet-maomao",
  hook: "西都夜宴上，陆孙替猫猫换了鱼脍，又不经意地夸起她的发簪。桌上在聊吃喝，外使却突然提起北方的虫灾。",
  question: "猫猫，鱼都换好了，还盯着陆孙呐？",
  highlights: ["猫猫被罗半催着盛装赴宴，第一件事是看看这套发饰能不能趁早卸下来。", "外使把北方的虫灾带进席间话题。"],
  conflicts: ["陆孙的殷勤既可能是礼数，也可能是试探。猫猫决定先看他在意谁的反应。"],
  questions: [
    "猫猫，鱼都换好了，还盯着陆孙呐？",
    "他一夸发簪，你是不是更想摘了？",
  ],
}, {
  workSlug: "cowboy-bebop-tv",
  chapterSlug: "asteroid-blues",
  workTitle: "星际牛仔",
  episode: 1,
  characterSlug: "katerina",
  characterName: "卡特琳娜",
  sceneId: "ask-katerina",
  hook: "卡特琳娜和阿西莫夫一起走进酒吧。阿西莫夫满心想着成交，卡特琳娜先打量起哪儿还能出去。",
  question: "他忙着找买家，你倒先把退路看好了？",
  highlights: ["两人需要卖掉阿西莫夫手里的货，才能攒够离开的路费。"],
  conflicts: ["阿西莫夫只想尽快找到买家，卡特琳娜还在想散场时两人能不能一起离开。"],
  questions: ["他忙着找买家，你倒先把退路看好了？"],
}];

export const demoReplies: Record<string, RoleplayTurn> = {
  "cowboy-bebop-tv": {
    mood: "sharp", cue: "目光从门口扫回来",
    answer: "门离他太远，离我倒近。等价钱谈拢了再找路就晚了。",
  },
  "kusuriya-s3-2026": {
    mood: "guarded", cue: "抬手松了松发簪",
    answer: "鱼换得太快。快得像他早就知道我不碰哪一碟。换你，你不多看他两眼？",
  },
};
