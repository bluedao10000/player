import { routeReview } from "../../contracts/triage";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Task } from "../../contracts/discovery";
import type {
  Candidate, Delivery, DiscoveryMode, DiscoveryStore, Job, OperatorAction, Ranking, Snapshot,
} from "../discovery/persistence";
import { inTransaction, pool, type Database } from "./postgres";
import { OpsError } from "./validation";

const minute = 60_000;
const day = 24 * 60 * minute;
const period = (now: string, ms: number) => new Date(Date.parse(now) + ms).toISOString();
const shanghaiDay = (now: string) => period(now, 8 * 60 * minute).slice(0, 10);
const unresolved = new Set<Task["status"]>(["pending", "review", "claimed"]);

function nextDigest(now: string, nextDay: boolean) {
  const morning = Date.parse(`${shanghaiDay(now)}T09:00:00+08:00`);
  return new Date(morning + (nextDay || morning < Date.parse(now) ? day : 0)).toISOString();
}
const stale = () => new OpsError(409, "待办已更新，请刷新后重试");

async function assertRun(db: Database, mode: DiscoveryMode, lease: string): Promise<void> {
  const current = await db.query(
    "SELECT 1 FROM discovery.runs WHERE mode=$1 AND lease=$2 AND lease_until>clock_timestamp() FOR UPDATE",
    [mode, lease],
  );
  if (!current.rowCount) throw new OpsError(409, "发现任务租约已失效");
}

type MailKind = "episode" | "hot" | "initial";
interface MailEvent {
  key: string;
  task_id: string;
  batch_key: string;
  kind: MailKind;
  ready_at: string;
}

async function saveCandidates(
  db: Database, mode: DiscoveryMode, run: string, now: string, candidates: Candidate[], baseline: boolean,
): Promise<void> {
  if (!candidates.length) return;
  const today = shanghaiDay(now);
  const result = await db.query<{ id: string; value: Task; manual_cn: boolean; locked: boolean }>(`
    SELECT id, value, manual_cn, coalesce(lease_until>clock_timestamp(),false) AS locked
    FROM discovery.tasks WHERE mode=$1 AND id=ANY($2::text[]) ORDER BY id FOR UPDATE`,
  [mode, candidates.map(({ id }) => id)]);
  const previous = new Map(result.rows.map((row) => [row.id, row]));
  const values: { id: string; value: Task; hot_qualified_at?: string }[] = [];
  const events: MailEvent[] = [];
  let hotLimit: number | undefined;
  for (const { existingOnly, preserveDomestic, ...candidate } of candidates) {
    const row = previous.get(candidate.id);
    const old = row?.value;
    const reconsider = old?.kind === "hot" && old.status === "ignored" && now >= period(old.updatedAt, 14 * day);
    const observedRelease = candidate.kind === "episode" && ["published", "withdrawn"].includes(candidate.status);
    const publishedExisting = candidate.status === "published" && !!candidate.chapter && !!candidate.episode &&
      !!candidate.airedAt && Number.isFinite(Date.parse(candidate.airedAt)) &&
      Date.parse(candidate.airedAt) <= Date.parse(now) && (candidate.releaseRevision ?? 0) > 0;
    if (row?.locked || (!old && (existingOnly || observedRelease && !publishedExisting)) ||
        old?.status === "ignored" && !reconsider) continue;
    if (old && !unresolved.has(old.status) && !reconsider && !observedRelease) continue;
    let status = candidate.status;
    let changes = candidate;
    if (old?.airedAt && (row?.manual_cn || preserveDomestic && status === "review" || observedRelease)) {
      changes = { ...candidate, airedAt: observedRelease ? candidate.airedAt ?? old.airedAt : old.airedAt,
        sourceUrl: old.sourceUrl, source: old.source, reason: undefined };
      if (!observedRelease) status = old.assignee ? "claimed" : "pending";
    } else if (status === "pending" && old?.assignee && !reconsider) {
      status = "claimed";
    }
    const newlyHot = candidate.kind === "hot" && (!old || reconsider);
    if (newlyHot) {
      if (hotLimit === undefined) {
        const quota = await db.query<{ count: number }>(`
          SELECT count(*)::int AS count FROM discovery.tasks
          WHERE mode=$1 AND hot_qualified_at >= ($2::date::timestamp AT TIME ZONE 'Asia/Shanghai')`, [mode, today]);
        hotLimit = 5 - quota.rows[0].count;
      }
      if (hotLimit <= 0) continue;
      hotLimit--;
    }
    const next: Task = JSON.parse(JSON.stringify({
      ...changes,
      status,
      assignee: reconsider ? undefined : old?.assignee,
      version: old?.version ?? 1,
      updatedAt: old?.updatedAt ?? now,
    }));
    if (old?.automationFailures && old.summary === next.summary && old.japanDate === next.japanDate && next.japanReady && !next.assignee) {
      next.automationFailures = old.automationFailures;
      if (old.automationError) next.automationError = old.automationError;
    }
    const lane = routeReview(next);
    if (lane) next.autoLane = lane;
    else delete next.autoLane;
    if (old) {
      if (isDeepStrictEqual(old, next)) continue;
      next.version++;
      next.updatedAt = now;
    }
    values.push({ id: candidate.id, value: next, hot_qualified_at: newlyHot ? now : undefined });
    if (mode !== "active" || !unresolved.has(status)) continue;
    if (candidate.kind === "episode" && !lane && (!old || routeReview(old))) {
      events.push(baseline ? {
        key: `initial:${candidate.id}`, batch_key: "initial", kind: "initial", task_id: candidate.id, ready_at: "infinity",
      } : {
        key: `episode:${candidate.id}:${next.version}`, batch_key: `episodes:${run}`, kind: "episode", task_id: candidate.id, ready_at: now,
      });
    } else if (newlyHot) {
      events.push({
        key: `hot:${today}:${candidate.id}`, batch_key: `hot:${today}`, kind: "hot", task_id: candidate.id, ready_at: nextDigest(now, true),
      });
    }
  }
  if (values.length) {
    await db.query(`
      INSERT INTO discovery.tasks(mode,id,value,hot_qualified_at)
      SELECT $1,id,value,hot_qualified_at FROM jsonb_to_recordset($2::jsonb) AS v(id text,value jsonb,hot_qualified_at timestamptz)
      ON CONFLICT (mode,id) DO UPDATE SET value=excluded.value,
        hot_qualified_at=coalesce(excluded.hot_qualified_at,discovery.tasks.hot_qualified_at)`, [mode, JSON.stringify(values)]);
  }
  if (events.length) {
    const payload = JSON.stringify(events);
    await db.query(`
      INSERT INTO discovery.mail_batches(key,kind,ready_at)
      SELECT DISTINCT batch_key,kind,ready_at FROM jsonb_to_recordset($1::jsonb) AS b(batch_key text,kind text,ready_at timestamptz)
      ON CONFLICT (key) DO NOTHING`, [payload]);
    await db.query(`
      INSERT INTO discovery.mail_events(key,batch_key,task_id)
      SELECT key,batch_key,task_id FROM jsonb_to_recordset($1::jsonb) AS e(key text,batch_key text,task_id text)
      ON CONFLICT (key) DO NOTHING`, [payload]);
  }
}

function deliveryRetry(now: string, failures: number): string {
  return period(now, Math.min(2 ** failures * 5 * minute, 4 * 60 * minute));
}

async function lockTask(db: Database, action: OperatorAction) {
  const { rows: [row] } = await db.query<{ value: Task; locked: boolean }>(`
    SELECT value,coalesce(lease_until>clock_timestamp(),false) AS locked
    FROM discovery.tasks WHERE mode='active' AND id=$1 FOR UPDATE`, [action.id]);
  if (!row) throw new OpsError(404, "未找到待办");
  return row;
}

export const localDiscovery: DiscoveryStore = {
  async start(mode, now) {
    return inTransaction(async (db) => {
      await db.query("INSERT INTO discovery.runs(mode) VALUES ($1) ON CONFLICT DO NOTHING", [mode]);
      const lease = randomUUID();
      const claimed = await db.query(`
        UPDATE discovery.runs SET lease=$2, lease_until=clock_timestamp()+interval '100 seconds'
        WHERE mode=$1 AND (lease_until IS NULL OR lease_until<=clock_timestamp())`, [mode, lease]);
      if (!claimed.rowCount) return null;
      await db.query(`
        INSERT INTO discovery.jobs(mode,key,kind,due_at)
        VALUES ($1,'calendar','calendar',$2), ($1,'regions','regions',$2)
        ON CONFLICT DO NOTHING`, [mode, now]);
      return lease;
    });
  },
  async seed(mode, run, now, works, fast, tasks) {
    await inTransaction(async (db) => {
      await assertRun(db, mode, run);
      await db.query(`
        UPDATE discovery.jobs SET enabled=false
        WHERE mode=$1 AND kind='episodes' AND enabled AND NOT (key=ANY($2::text[]))`,
      [mode, works.map((work) => `episodes:${work.externalWorkId}`)]);
      await db.query(`
        INSERT INTO discovery.jobs(mode,key,kind,due_at,work,fast,baseline)
        SELECT $1,'episodes:'|| (w->>'externalWorkId'),'episodes',$2,w,(w->>'externalWorkId')=ANY($4::text[]),
          (SELECT baseline_at IS NULL FROM discovery.runs WHERE mode=$1)
        FROM jsonb_array_elements($3::jsonb) AS w
        ON CONFLICT (mode,key) DO UPDATE SET
          enabled=true, work=excluded.work, fast=excluded.fast,
          due_at=CASE WHEN NOT discovery.jobs.enabled THEN LEAST(discovery.jobs.due_at,excluded.due_at)
            WHEN NOT discovery.jobs.fast AND excluded.fast AND discovery.jobs.failures=0
            THEN LEAST(discovery.jobs.due_at,excluded.due_at) ELSE discovery.jobs.due_at END`,
      [mode, now, JSON.stringify(works), fast]);
      // A catalogue administrator can resolve a mapping outside Ops.
      await db.query(`
        UPDATE discovery.tasks SET value=value||jsonb_build_object(
          'status','published','version',(value->>'version')::int+1,'updatedAt',$3::text)
        WHERE mode=$1 AND value->>'kind'='mapping' AND value->>'work'=ANY($2::text[])
          AND value->>'status'='review' AND (lease_until IS NULL OR lease_until<=clock_timestamp())`,
      [mode, works.map(({ work }) => work), now]);
      await saveCandidates(db, mode, run, now, tasks, false);
    });
  },
  async claim(mode, run, now, kind, limit) {
    return inTransaction(async (db) => {
      await assertRun(db, mode, run);
      const { rows } = await db.query<Job>(`
        WITH due AS (
          SELECT key FROM discovery.jobs WHERE mode=$1 AND kind=$2 AND enabled AND due_at<=$3
            AND (lease_until IS NULL OR lease_until<=clock_timestamp())
          ORDER BY due_at,key LIMIT $4 FOR UPDATE SKIP LOCKED
        )
        UPDATE discovery.jobs AS j SET lease=$5, lease_until=clock_timestamp()+interval '90 seconds'
        FROM due WHERE mode=$1 AND j.key=due.key
        RETURNING j.key,j.kind,j.lease,j.work,j.fast,j.baseline,j.failures,
          to_jsonb(j.last_success_at) #>> '{}' AS "lastSuccessAt"`, [mode, kind, now, limit, randomUUID()]);
      return rows;
    });
  },
  async snapshots(mode, now) {
    const [sources, history] = await Promise.all([
      pool.query<{ kind: "calendar" | "regions"; snapshot: Snapshot }>(`
        SELECT kind, jsonb_build_object('at',last_success_at,'data',snapshot) AS snapshot FROM discovery.jobs
        WHERE mode=$1 AND kind IN ('calendar','regions') AND snapshot IS NOT NULL`, [mode]),
      pool.query<{ observed_at: Date; items: Ranking["items"] }>(`
        SELECT observed_at,items FROM discovery.rankings
        WHERE mode=$1 AND observed_at >= $2::timestamptz-interval '24 hours' AND observed_at<$2
        ORDER BY observed_at DESC`, [mode, now]),
    ]);
    const result: Awaited<ReturnType<DiscoveryStore["snapshots"]>> = {
      rankings: history.rows.map((row) => ({ at: row.observed_at.toISOString(), items: row.items })),
    };
    for (const row of sources.rows) result[row.kind] = row.snapshot;
    return result;
  },
  async complete(mode, run, job, output) {
    await inTransaction(async (db) => {
      await assertRun(db, mode, run);
      const update = await db.query(`
        UPDATE discovery.jobs SET lease=NULL,lease_until=NULL,failures=0,last_error=NULL,last_success_at=$4,
          due_at=$5,snapshot=$6,baseline=false
        WHERE mode=$1 AND key=$2 AND lease=$3 AND lease_until>clock_timestamp()`,
      [mode, job.key, job.lease, output.now, output.nextAt, output.snapshot === undefined ? null : JSON.stringify(output.snapshot)]);
      if (!update.rowCount) throw new OpsError(409, "来源任务租约已失效");
      if (output.ranking) {
        await db.query(`
          INSERT INTO discovery.rankings(mode,observed_at,items) VALUES ($1,$2,$3)
          ON CONFLICT (mode,observed_at) DO NOTHING`, [mode, output.ranking.at, JSON.stringify(output.ranking.items)]);
        await db.query("DELETE FROM discovery.rankings WHERE mode=$1 AND observed_at<$2::timestamptz-interval '48 hours'",
          [mode, output.now]);
      }
      await saveCandidates(db, mode, run, output.now, output.tasks, output.baseline ?? false);
      await db.query("UPDATE discovery.runs SET last_success_at=$2 WHERE mode=$1", [mode, output.now]);
    });
  },
  async fail(mode, run, job, _now, nextAt, reason) {
    await inTransaction(async (db) => {
      await assertRun(db, mode, run);
      await db.query(`
        UPDATE discovery.jobs SET lease=NULL,lease_until=NULL,failures=failures+1,last_error=$4,due_at=$5
        WHERE mode=$1 AND key=$2 AND lease=$3 AND lease_until>clock_timestamp()`,
      [mode, job.key, job.lease, reason, nextAt]);
    });
  },
  async finish(mode, run, now, inventoryError) {
    return inTransaction(async (db) => {
      await assertRun(db, mode, run);
      const result = await db.query<{ more_due: boolean; backfilling: boolean }>(`
        SELECT coalesce(bool_or(enabled AND due_at<=$2::timestamptz),false) AS more_due,
          coalesce(bool_or(enabled AND kind='episodes' AND baseline),false) AS backfilling
        FROM discovery.jobs WHERE mode=$1`, [mode, now]);
      const { more_due: moreDue, backfilling } = result.rows[0];
      if (!inventoryError && !backfilling) {
        const initialized = await db.query(`
          UPDATE discovery.runs SET baseline_at=$2 WHERE mode=$1 AND baseline_at IS NULL`, [mode, now]);
        if (mode === "active" && initialized.rowCount) {
          await db.query("UPDATE discovery.mail_batches SET ready_at=$1 WHERE key='initial' AND ready_at='infinity'", [nextDigest(now, false)]);
        }
      }
      // A bounded run may leave reserved work over. It was never started and can be reclaimed next time.
      await db.query("UPDATE discovery.jobs SET lease=NULL,lease_until=NULL WHERE mode=$1 AND lease IS NOT NULL", [mode]);
      await db.query(`
        UPDATE discovery.runs SET lease=NULL,lease_until=NULL,
          inventory_failures=CASE WHEN $2::text IS NULL THEN 0 ELSE inventory_failures+1 END,inventory_error=$2
        WHERE mode=$1`, [mode, inventoryError ?? null]);
      return { moreDue };
    });
  },
  async board(mode) {
    const [run, tasks, jobs, mail] = await Promise.all([
      pool.query<{ last_success_at: Date | null; inventory_failures: number; inventory_error: string; mail_warning: string }>(
        "SELECT last_success_at,inventory_failures,inventory_error,mail_warning FROM discovery.runs WHERE mode=$1", [mode]),
      pool.query<{ value: Task }>(`
        SELECT value FROM discovery.tasks WHERE mode=$1
        ORDER BY CASE WHEN value->>'status'='review' AND value ? 'autoLane' THEN 1
          WHEN value->>'status' IN ('pending','review','claimed') THEN 0 ELSE 2 END,
          value->>'updatedAt' DESC,id LIMIT 1000`, [mode]),
      pool.query<{ kind: string; last_error: string; title: string | null }>(`
        SELECT kind,last_error,work->>'title' AS title FROM discovery.jobs
        WHERE mode=$1 AND enabled AND failures>=2 ORDER BY kind,due_at LIMIT 30`, [mode]),
      mode === "active" ? pool.query<{ status: string; count: number }>(`
        SELECT status,count(*)::int AS count FROM discovery.mail_deliveries
        WHERE status IN ('failed','unknown','bounced') AND due_at>clock_timestamp()-interval '30 days' GROUP BY status`)
        : Promise.resolve({ rows: [] }),
    ]);
    const warnings = jobs.rows.map(({ kind, last_error: error, title }) =>
      `${title ?? (kind === "calendar" ? "Bangumi 日历" : "bangumi-data 排期")}：${error}`);
    const info = run.rows[0];
    if (info?.inventory_failures >= 2 && info.inventory_error) warnings.push(info.inventory_error);
    if (info?.mail_warning) warnings.push(info.mail_warning);
    const labels: Record<string, string> = {failed: "发送失败", unknown: "投递待核对", bounced: "退信"};
    for (const { status, count } of mail.rows) warnings.push(`邮件${labels[status]}（${count} 封）`);
    return { mode, tasks: tasks.rows.map(({ value }) => value), warnings, lastSuccessAt: info?.last_success_at?.toISOString() };
  },
  async task(mode, id) {
    const { rows: [row] } = await pool.query<{ value: Task }>(
      "SELECT value FROM discovery.tasks WHERE mode=$1 AND id=$2", [mode, id]);
    return row?.value ?? null;
  },
  async reserve(action) {
    return inTransaction(async (db) => {
      const { value, locked } = await lockTask(db, action);
      const { rows: [receipt] } = await db.query<{ action_key: string; result: Task }>(
        "SELECT action_key,result FROM discovery.actions WHERE task_id=$1 AND version=$2",
        [action.id, action.version]);
      if (receipt?.action_key === action.key) return { task: receipt.result };
      if (locked || value.version !== action.version || receipt) throw stale();
      const lease = randomUUID();
      await db.query(`
        UPDATE discovery.tasks SET lease=$2,lease_until=clock_timestamp()+interval '90 seconds',lease_key=$3
        WHERE mode='active' AND id=$1`, [action.id, lease, action.key]);
      return { task: value, lease };
    });
  },
  async finalize(action, lease, task) {
    return inTransaction(async (db) => {
      const updated = await db.query(`
        UPDATE discovery.tasks SET value=$5,lease=NULL,lease_until=NULL,lease_key=NULL,
          manual_cn=(manual_cn OR $6)
        WHERE mode='active' AND id=$1 AND lease=$2 AND lease_until>clock_timestamp()
          AND (value->>'version')::int=$3 AND lease_key=$4`,
      [action.id, lease, action.version, action.key, task, action.action === "confirm"]);
      if (!updated.rowCount) throw stale();
      await db.query("INSERT INTO discovery.actions(task_id,version,action_key,result) VALUES ($1,$2,$3,$4)",
        [action.id, action.version, action.key, task]);
      return task;
    });
  },
  async unlock(action, lease) {
    await pool.query(`
      UPDATE discovery.tasks SET lease=NULL,lease_until=NULL,lease_key=NULL
      WHERE mode='active' AND id=$1 AND lease=$2 AND lease_key=$3`, [action.id, lease, action.key]);
  },
  async mailReady(now) {
    const result = await pool.query(`
      SELECT 1 FROM discovery.mail_batches WHERE sealed_at IS NULL AND ready_at<=$1
      UNION ALL SELECT 1 FROM discovery.mail_deliveries WHERE status IN ('queued','sent') AND due_at<=$1 LIMIT 1`, [now]);
    return !!result.rowCount;
  },
  async deliveries(now, recipients, limit) {
    return inTransaction(async (db) => {
      const { rows: batches } = await db.query<{ key: string; kind: Delivery["kind"] }>(`
        SELECT key,kind FROM discovery.mail_batches WHERE sealed_at IS NULL AND ready_at<=$1
        ORDER BY ready_at,key LIMIT 20 FOR UPDATE SKIP LOCKED`, [now]);
      for (const batch of batches) {
        await db.query(`
          INSERT INTO discovery.mail_deliveries(id,batch_key,recipient,tasks,status,due_at)
          SELECT gen_random_uuid(),$1,email,'[]'::jsonb,'queued',$2 FROM unnest($3::text[]) AS email
          WHERE EXISTS (
            SELECT 1 FROM discovery.mail_events e JOIN discovery.tasks t ON t.mode='active' AND t.id=e.task_id
            WHERE e.batch_key=$1 AND NOT (t.value ? 'autoLane') AND t.value->>'status'=ANY($4::text[])
          )
          ON CONFLICT (batch_key,recipient) DO NOTHING`,
        [batch.key, now, recipients, batch.kind === "initial" ? ["pending", "review", "claimed"] : ["pending", "review"]]);
        await db.query("UPDATE discovery.mail_batches SET sealed_at=$2 WHERE key=$1", [batch.key, now]);
      }

      // Removal from Access takes effect before any new attempt, including an old queued retry.
      await db.query(`
        UPDATE discovery.mail_deliveries SET status='canceled',lease=NULL,lease_until=NULL
        WHERE status='queued' AND NOT (recipient=ANY($1::text[]))
          AND (lease_until IS NULL OR lease_until<=clock_timestamp())`, [recipients]);
      const { rows } = await db.query<Delivery>(`
        WITH due AS (
          SELECT id FROM discovery.mail_deliveries WHERE status IN ('queued','sent') AND due_at<=$1
            AND (lease_until IS NULL OR lease_until<=clock_timestamp())
          ORDER BY CASE status WHEN 'queued' THEN 0 ELSE 1 END,due_at,id LIMIT $2 FOR UPDATE SKIP LOCKED
        ), leased AS (
          UPDATE discovery.mail_deliveries AS d SET lease=$3,lease_until=clock_timestamp()+interval '90 seconds'
          FROM due WHERE d.id=due.id
          RETURNING d.id,d.batch_key,d.recipient,d.failures,d.lease,d.payload,d.provider_id,d.first_attempt_at
        ), ranked_tasks AS (
          SELECT e.batch_key,
            jsonb_strip_nulls(jsonb_build_object('id',t.id,'title',t.value->'title',
              'episode',t.value->'episode','status',t.value->'status')) AS item,
            count(*) OVER (PARTITION BY e.batch_key) AS total,
            row_number() OVER (PARTITION BY e.batch_key ORDER BY t.value->>'updatedAt' DESC,t.id) AS position
          FROM discovery.mail_events e JOIN discovery.tasks t ON t.mode='active' AND t.id=e.task_id
          JOIN discovery.mail_batches b ON b.key=e.batch_key
          WHERE e.batch_key IN (SELECT batch_key FROM leased WHERE provider_id IS NULL)
            AND NOT (t.value ? 'autoLane') AND (t.value->>'status' IN ('pending','review') OR b.kind='initial' AND t.value->>'status'='claimed')
        ), previews AS (
          SELECT batch_key,max(total)::int AS total,jsonb_agg(item ORDER BY position) AS tasks
          FROM ranked_tasks WHERE position<=35 GROUP BY batch_key
        )
        SELECT d.id,d.recipient,b.kind,d.failures,d.lease,d.payload,d.provider_id AS "providerId",
          to_jsonb(d.first_attempt_at) #>> '{}' AS "firstAttemptAt",
          coalesce(p.tasks,'[]'::jsonb) AS tasks, coalesce(p.total,0) AS "taskCount"
        FROM leased d JOIN discovery.mail_batches b ON b.key=d.batch_key LEFT JOIN previews p ON p.batch_key=d.batch_key`,
      [now, limit, randomUUID()]);
      return rows;
    });
  },
  async beginDelivery(id, lease, now, payload) {
    const updated = await pool.query(`
      UPDATE discovery.mail_deliveries SET first_attempt_at=coalesce(first_attempt_at,$3),
        payload=coalesce(payload,$4)
      WHERE id=$1 AND lease=$2 AND status='queued' AND lease_until>clock_timestamp()`, [id, lease, now, payload]);
    if (!updated.rowCount) throw new OpsError(409, "通知租约已失效");
  },
  async finishDelivery(id, lease, now, status, reason, providerId) {
    const current = await pool.query<{ failures: number; first_attempt_at: Date }>(`
      SELECT failures,first_attempt_at FROM discovery.mail_deliveries WHERE id=$1 AND lease=$2`, [id, lease]);
    if (!current.rowCount) return;
    const { failures, first_attempt_at: firstAttempt } = current.rows[0];
    const retryAt = deliveryRetry(now, failures);
    const expired = status === "queued" && !!firstAttempt && Date.parse(retryAt) - firstAttempt.getTime() >= day - 10 * minute;
    const nextStatus = expired ? "unknown" : status;
    const dueAt = (() => {
      if (nextStatus === "queued") return retryAt;
      if (nextStatus === "sent" && firstAttempt && Date.parse(now) - firstAttempt.getTime() < 3 * day) {
        return period(now, 6 * 60 * minute);
      }
      return now;
    })();
    await pool.query(`
      UPDATE discovery.mail_deliveries SET status=$3,due_at=CASE WHEN $3='sent' AND $4::timestamptz=$5::timestamptz
        THEN 'infinity'::timestamptz ELSE $4 END, lease=NULL,lease_until=NULL,
        last_error=$6,provider_id=coalesce($7,provider_id),failures=failures+CASE WHEN $3='queued' THEN 1 ELSE 0 END
      WHERE id=$1 AND lease=$2 AND lease_until>clock_timestamp()`,
    [id, lease, nextStatus, dueAt, now, expired ? "提交结果未知，需核对服务商回执" : reason ?? null, providerId ?? null]);
  },
  async mailWarning(_now, reason) {
    await pool.query("UPDATE discovery.runs SET mail_warning=$1 WHERE mode='active'", [reason ?? null]);
  },
};
