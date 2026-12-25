import { z } from "zod";
import { channels, OpsError, parseOps, text, uuid } from "../db/validation";
import { pool, inTransaction } from "../db/postgres";
import { modelSelection } from "../../contracts/model-selection";
import { chatRequest } from "../pi/validation";
import type { Snapshot } from "../../contracts/queue";

const scope = { variant: z.number().int().min(0).max(2), group: text(220) };
const item = z.union([
  z.strictObject({ ...scope, episode: chatRequest.shape.episode.unwrap(), channel: channels }),
  z.strictObject({ ...scope, sourceId: uuid, version: z.number().int().positive() }),
]);
const selection = z.strictObject({ packId: uuid, version: z.number().int().positive() });
const command = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("enqueue"),
    batchId: uuid,
    models: modelSelection,
    jobs: z.array(item).min(1).max(1500),
  }),
  z.strictObject({ action: z.literal("return"), items: z.array(selection).min(1).max(500), reason: text(500) }),
  z.strictObject({ action: z.literal("retry"), id: uuid, models: modelSelection }),
  z.strictObject({ action: z.literal("cancel"), batchId: uuid }),
]);
export async function snapshot(): Promise<Snapshot> {
  const jobs =
    await pool.query(`select id,batch_id "batchId",state,spec->>'group' as "group",(spec->>'variant')::int variant,
 spec#>>'{episode,workTitle}' title,(spec#>>'{episode,episode}')::int episode,material,report,issue,source_id "sourceId",rework
 from batch.jobs order by created desc,ordinal`);
  const returns = await pool.query(
    'select pack_id "packId",reason,created from batch.returns order by created desc',
  );
  return { jobs: jobs.rows, returns: returns.rows };
}
export async function apply(raw: unknown, actor: string) {
  const c = parseOps(command, raw);
  await inTransaction(async (db) => {
    if (c.action === "return") {
      const ids = c.items.map((x) => x.packId);
      const { rows } = await db.query(
        "select id,version,status from growth.packs where id=any($1::uuid[]) order by id for update",
        [ids],
      );
      if (
        rows.length !== ids.length ||
        rows.some((p) => p.status !== "DRAFT" || c.items.find((x) => x.packId === p.id)?.version !== p.version)
      )
        throw new OpsError(409, "草稿已变更，请刷新后重试");
      await db.query("insert into batch.returns(pack_id,reason,reviewer) select unnest($1::uuid[]),$2,$3", [
        ids,
        c.reason,
        actor,
      ]);
      await db.query(
        "update growth.packs set status='RETURNED',version=version+1,updated_at=now() where id=any($1::uuid[])",
        [ids],
      );
      return;
    }
    if (c.action === "cancel") {
      await db.query(
        "update batch.jobs set state='cancelled',updated=now() where batch_id=$1 and state='queued' and not exists(select from growth.packs p where p.id=batch.jobs.id)",
        [c.batchId],
      );
      return;
    }
    if (c.action === "retry") {
      const res = await db.query(
        "update batch.jobs set state='queued',spec=jsonb_set(spec,'{models}',$2::jsonb),issue=null,report=null,attempts=0,updated=now() where id=$1 and state in ('failed','cancelled','flagged') and not exists(select from growth.packs p where p.id=batch.jobs.id and status<>'DRAFT')",
        [c.id, c.models],
      );
      if (!res.rowCount) throw new OpsError(409, "当前任务不可重试");
      return;
    }
    await db.query("select pg_advisory_xact_lock(hashtextextended($1,0))", [c.batchId]);
    if ((await db.query("select 1 from batch.jobs where batch_id=$1", [c.batchId])).rowCount) return;
    const records = [];
    for (const [ordinal, j] of c.jobs.entries()) {
      let spec, sourceId, reason;
      if ("sourceId" in j) {
        const [s] = (
          await db.query(
            "select p.*,l.channel,r.reason from growth.packs p join growth.pack_links l on p.id=l.pack_id left join batch.returns r on r.pack_id=p.id where p.id=$1 and p.version=$2 and p.status in ('RETURNED','DRAFT') for update of p",
            [j.sourceId, j.version],
          )
        ).rows;
        if (!s) throw new OpsError(409, "原稿已变更");
        sourceId = s.id;
        reason = s.reason;
        spec = {
          ...j,
          channel: s.channel,
          reason,
          episode: {
            workSlug: s.work_slug,
            chapterSlug: s.chapter_slug,
            workTitle: s.work_title,
            episode: s.episode,
            characterSlug: s.character_slug,
          },
        };
      } else spec = j;
      records.push({ ordinal, spec: { ...spec, models: c.models }, source: sourceId, rework: !!reason });
    }
    const inserted = await db.query(
      `insert into batch.jobs(batch_id,ordinal,spec,source_id,rework)
    select $1,ordinal,spec,source,rework from jsonb_to_recordset($2::jsonb) x(ordinal int,spec jsonb,source uuid,rework boolean) on conflict do nothing`,
      [c.batchId, JSON.stringify(records)],
    );
    if (inserted.rowCount !== records.length) throw new OpsError(409, "该退回稿已有返工任务，请查看新版或重试");
  });
}
export async function claim() {
  return inTransaction(async (db) => {
    await db.query(
      `update batch.jobs set state='failed',issue='后台多次中断，请人工重试',lease=null,updated=now() where state in ('running','checking') and expires<now() and attempts>=3`,
    );
    const { rows } =
      await db.query(`with candidate as (select id from batch.jobs where state='queued' or (state in ('running','checking') and expires<now()) order by created,ordinal for update skip locked limit 1)
  update batch.jobs j set state='running',lease=gen_random_uuid(),expires=now()+interval '90 seconds',attempts=attempts+1,updated=now() from candidate where j.id=candidate.id returning j.*`);
    return rows[0];
  });
}
