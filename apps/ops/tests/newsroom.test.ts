import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import {
  feature,
  passes,
  pilotWork,
  rolloutAllowed,
} from "../src/server/newsroom/policy";
import { frame } from "../src/server/newsroom/frame";

test("release requires the three distinct verified pilot episodes in this work", () => {
  const rows = [9, 10, 11].map((episode) => ({
    episode,
    stage: "verified",
    work: pilotWork,
  }));
  assert.ok(rolloutAllowed(rows));
  assert.ok(!rolloutAllowed([...rows.slice(1), rows[1]]));
  assert.ok(
    !rolloutAllowed([{ ...rows[0], stage: "staged" }, ...rows.slice(1)]),
  );
  assert.ok(!rolloutAllowed([{ ...rows[0], work: "other" }, ...rows.slice(1)]));
});
test("editorial and visual scores never override rejection", () => {
  assert.equal(passes({ approved: true, score: 79, why: "口吻有偏差" }), false);
  assert.equal(passes({ approved: false, score: 99, why: "事实不符" }), false);
  assert.ok(passes({ approved: true, score: 80, why: "通过复核" }));
});
test("editions require distinct questions, no links and a usable title", () => {
  const draft = {
    title: "银簪与晚宴",
    alternative: "猫猫为何赴宴",
    intro: "是什么让猫猫答应赴宴？",
    questions: ["她想见谁？", "谁来邀请她？", "她留意到了什么？"],
    recap: ["猫猫抵达西都。", "她受邀参加晚宴。"],
    motiveTitle: "意外的邀约",
    motive: "宴会上的交易品让她起了好奇心。",
    details: ["留意银簪。"],
    choices: ["先看看", "先问问"],
    scenes: ["抵达西都", "收到邀请", "参加晚宴"],
    pick: 0,
    subject: "主人公",
  };
  assert.ok(feature.safeParse(draft).success);
  for (const override of [
    { title: "第 10 集" },
    { questions: Array(3).fill("想知道？") },
    { title: "<a>" },
    { intro: "https://example.com" },
    { pick: 3 },
  ]) {
    assert.equal(feature.safeParse({ ...draft, ...override }).success, false);
  }
});
test("letterboxed masters yield a nonblank 16:9 thumbnail and black frames fail", async () => {
  const img = await sharp({
    create: { width: 960, height: 540, channels: 3, background: "orange" },
  })
    .extend({ top: 370, bottom: 370, background: "black" })
    .png()
    .toBuffer();
  const out = sharp(await frame(img));
  const meta = await out.metadata();
  assert.equal(meta.width * 9, meta.height * 16);
  assert.ok((await out.stats()).channels[0].min > 200);
  const blank = await sharp({
    create: { width: 960, height: 1280, channels: 3, background: "black" },
  })
    .png()
    .toBuffer();
  await assert.rejects(frame(blank), /bad frame/);
});
