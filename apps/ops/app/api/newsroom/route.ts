import { pool, inTransaction } from "../../../src/server/db/postgres";
import { z } from "zod";
import { editorEmailHeader } from "../../../src/server/access";

export const dynamic = "force-dynamic";
export async function GET() {
  if (process.env.OPS_DISCOVERY_MODE !== "active") return Response.json(null);
  const {
    rows: [policy],
  } = await pool.query(`select rollout,paused,daily_images,daily_calls,
 (select count(*) from discovery.edition_log where action='image' and created>=date_trunc('day',now(),'Asia/Shanghai')) images,
 (select count(*) from discovery.edition_log where action='text' and created>=date_trunc('day',now(),'Asia/Shanghai')) calls
 from discovery.editorial_policy`);
  const { rows } =
    await pool.query(`select work,chapter,episode,source->>'title' as series,stage,version,attempts,issue,
 live->>'title' as title,live->>'image' as image,quality->>'score' as writing,art->>'score' as visual,updated,
 (select coalesce(jsonb_object_agg(event,n),'{}') from (select event,sum(total) n from discovery.interactions i
 where (i.work,i.chapter)=(e.work,e.chapter) and i.day>=current_date-6 group by event)s) metrics
 from discovery.editions e order by stage='decision' desc,updated desc`);
  const {
    rows: [plan],
  } = await pool.query(
    "select detail->>'note' as note from discovery.edition_log where action='plan' and created > now()-interval '7 hours' order by created desc limit 1",
  );
  const { rows: history } = await pool.query(
    "select work,chapter,created,action,left(coalesce(detail->>'why',detail->>'problem',detail->>'note',detail->>'title'),260) note from discovery.edition_log where action not in ('image','text') order by created desc limit 50",
  );
  return Response.json({
    policy,
    rows,
    history,
    plan: plan?.note?.startsWith("重点选题") ? plan.note : undefined,
  });
}
const item = z.strictObject({
  work: z.string().regex(/^[a-z0-9-]+$/),
  chapter: z.string().regex(/^[a-z0-9-]+$/),
  version: z.number().int().positive(),
  stage: z.enum(["verified", "decision", "deferred"]),
});
const decision = z.union([
  item.extend({ action: z.enum(["retry", "defer", "restore"]) }),
  z.strictObject({ action: z.enum(["retry", "defer"]), items: z.array(item).min(1).max(500) }),
]);
export async function POST(req: Request) {
  const actor = req.headers.get(editorEmailHeader);
  if (!actor || process.env.OPS_DISCOVERY_MODE !== "active") return new Response(null, { status: 403 });
  const body = decision.safeParse(await req.json().catch(() => null));
  if (!body.success) return new Response(null, { status: 400 });
  const { action } = body.data;
  const items = "items" in body.data ? body.data.items : [body.data];
  if (
    items.some(
      ({ stage }) =>
        (stage === "verified") !== (action === "restore") || (action === "defer" && stage !== "decision"),
    )
  )
    return new Response(null, { status: 409 });
  const keys = new Set(items.map((x) => x.work + "/" + x.chapter));
  if (keys.size !== items.length) return new Response(null, { status: 400 });
  const ok = await inTransaction(async (db) => {
    // Lock in a consistent order and validate the entire selection before writing.
    const { rows } = await db.query(
      `
      select e.work,e.chapter,e.version,e.copy,e.live
      from discovery.editions e
      join jsonb_to_recordset($1::jsonb) as x(work text,chapter text,version int,stage text)
      using(work,chapter,version,stage)
      order by e.work,e.chapter for update of e`,
      [JSON.stringify(items)],
    );
    if (rows.length !== items.length) return false;
    for (const row of rows) {
      const { work, chapter, version } = row;
      let next = action === "retry" ? (row.copy ? "art" : "queued") : "deferred";
      let live = row.live;
      if (action === "restore") {
        const {
          rows: [previous],
        } = await db.query(
          "select detail from discovery.edition_log where work=$1 and chapter=$2 and action='staged' and (detail #>> '{guide,version}')::int < $3 order by created desc limit 1",
          [work, chapter, version],
        );
        live = previous?.detail ?? null;
        if (live) live.guide.version = version + 1;
        next = live ? "staged" : "deferred";
      }
      await db.query(
        "update discovery.editions set stage=$3,live=$4,version=version+1,attempts=0,next_run=now(),updated=now() where work=$1 and chapter=$2",
        [work, chapter, next, live],
      );
      await db.query("insert into discovery.edition_log(work,chapter,action,detail) values($1,$2,$3,$4)", [
        work,
        chapter,
        action,
        { actor, version },
      ]);
    }
    return true;
  });
  return Response.json({ ok }, { status: ok ? 200 : 409 });
}
