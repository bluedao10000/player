import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { isolateDemo } from "../scripts/demo-env";
import { startPostgres } from "../scripts/postgres";
import type { ChatRequest, OpsEvent } from "../src/contracts/ops-types";

test("private references, episode isolation, clean base and model-free retype", async () => {
  const root = await mkdtemp(join(tmpdir(), "ops-ref-"));
  const pg = await startPostgres(join(root, "postgres"));
  isolateDemo(root, pg.url);
  const db = await import("../src/server/db");
  try {
    await db.migrate();
    await db.migrate();
    const { runChat, getBrief } = await import("../src/server/pi");
    const { POST } = await import("../app/api/references/route");
    const { library, fallbackReference, selectReferences, baseFor } = await import("../src/server/pi/references");
    const episode = (await getBrief()).episodes[0];
    const {workSlug, chapterSlug, characterSlug} = episode;
    const upload = (data: string, kind = "frame") => POST(new Request("https://example.org/api/references", {
      method:"POST", headers:{"Content-Type":"application/json"},
      body:JSON.stringify({workSlug,chapterSlug,characterSlug,kind,label:"参考",data})
    }));
    assert.equal((await upload("not-an-image")).status,400);
    assert.throws(()=>selectReferences([],[],true),/上传截图/);
    const data = (await sharp({create:{width:320,height:240,channels:3,background:"navy"}}).png().toBuffer()).toString("base64");
    const frame = await (await upload(data)).json();
    const standard = await (await upload(data,"standard")).json();
    const choices = await library(episode);
    assert.deepEqual(selectReferences(choices,[],true),[frame.id]);
    assert.deepEqual(selectReferences(choices,[standard.id,frame.id],true),[standard.id,frame.id]);
    assert.throws(()=>selectReferences(choices,["unknown"],true));
    assert.deepEqual(await library({...episode,characterSlug:"other"}),[]);
    assert.deepEqual((await library({...episode,chapterSlug:"other"})).map(i=>i.id),[standard.id]);

    const lookId = crypto.randomUUID();
    const otherLookId = crypto.randomUUID();
    await db.pool.query(
      "INSERT INTO discovery.lookbook(work,digest,object_id,description) VALUES ($1,'d1',$2,'黑发蓝眼主角'), ('other-work','d2',$3,'其他作品')",
      [workSlug, lookId, otherLookId],
    );
    const byName = await fallbackReference({ ...episode, characterSlug: "cast-alias", characterName: "参考" });
    assert.equal(byName?.id, frame.id);
    const byLookbook = await fallbackReference({ ...episode, characterSlug: "cast-alias", characterName: "不存在角色" });
    assert.equal(byLookbook?.id, lookId);
    assert.equal(byLookbook?.description, "黑发蓝眼主角");
    assert.deepEqual((await library({ ...episode, characterSlug: "cast-alias" }, [lookId])).map(i => i.id), [lookId]);
    assert.deepEqual(await library({ ...episode, characterSlug: "cast-alias" }, [otherLookId]), []);
    async function run(input: ChatRequest) {
      const events: OpsEvent[] = [];
      await runChat(input,e=>events.push(e),AbortSignal.timeout(30000));
      assert.deepEqual(events.filter(e=>e.type==="error"),[]);
      const pack = events.flatMap(e=>e.type==="artifact" && e.artifact.kind==="pack" ? [e.artifact.pack] : [])[0];
      assert(pack);
      const cover=pack.assets.find(a=>a.slot==="slide_1_meme")!;
      const base=await baseFor(cover.mediaUrl!.split("/").at(-1)!);
      return {pack,base,cover,events};
    }
    const first=await run({provider:"openai",mode:"studio",message:"/pack 出图",episode,visualStyle:"original"});
    assert.deepEqual(first.base.reference_ids,[frame.id]);
    assert.doesNotMatch(first.cover.promptUsed!,/红线|手写|嫌弃/);
    const next=await run({provider:"openai",mode:"studio",message:"/edit 排版 试试新标题",packId:first.pack.id,
      sessionId:first.pack.piSessionId,layout:"subtitle"});
    assert.equal(next.base.base_id,first.base.base_id);
    assert.equal(next.base.layout,"subtitle");
    assert.equal(next.pack.title,"试试新标题");
    assert.notEqual(next.pack.id,first.pack.id);
    assert(!next.events.some(e=>e.type==="tool"));
    const genericRes = await POST(new Request("https://example.org/api/references", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data }),
    }));
    assert.equal(genericRes.status, 201);
    const generic = await genericRes.json() as { id: string };
    const freeWithAttach = await run({
      provider: "openai", mode: "studio", message: "/pack 暖调光影海报", episode, visualStyle: "free", referenceIds: [generic.id],
    });
    assert.deepEqual(freeWithAttach.base.reference_ids, [generic.id]);
    const freeTextOnly = await run({
      provider: "openai", mode: "studio", message: "/pack 纯文字描述生成海报", episode, visualStyle: "free",
    });
    assert.deepEqual(freeTextOnly.base.reference_ids, []);
  } finally {
    await db.pool.end(); await pg.stop(); await rm(root,{recursive:true,force:true});
  }
});
