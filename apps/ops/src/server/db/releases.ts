import { Pool } from "pg";
import { z } from "zod";
import type { EpisodeRef } from "../../contracts/ops-types";
import { knowledge, useOperationsApi } from "../discovery/http";
import { OpsError, parseOps, slug } from "./validation";

const releaseRefs = z.array(z.strictObject({ workSlug: slug, chapterSlug: slug }));
let releasesPool: Pool | undefined;

function releaseDatabase(connectionString: string): Pool {
  if (!releasesPool) {
    releasesPool = new Pool({
      connectionString,
      max: 2,
      allowExitOnIdle: true,
      connectionTimeoutMillis: 3_000,
      statement_timeout: 5_000,
      options: "-c default_transaction_read_only=on",
    });
    releasesPool.on("error", () => {
      // A later brief can reconnect if the release database restarts.
    });
  }
  return releasesPool;
}

/** Read first published episode revisions that are still live in the Shanghai day. */
export async function todayReleases(): Promise<EpisodeRef[] | undefined> {
  if (process.env.OPS_DEMO === "1") {
    return [{ workSlug: "kusuriya-s3-2026", chapterSlug: "episode-11" }];
  }
  if (useOperationsApi()) {
    return parseOps(releaseRefs, await knowledge("today-releases", {}));
  }
  const address = process.env.CONTENT_RELEASE_DATABASE_URL;
  if (!address) return undefined;
  try {
    const result = await releaseDatabase(address).query<EpisodeRef>(`
      WITH day AS (
        SELECT date_trunc('day', statement_timestamp() AT TIME ZONE 'Asia/Shanghai') AS local_start
      ),
      candidate AS (
        SELECT DISTINCT ON (r.work, r.chapter) r.work, r.chapter, r.revision, r.released_at
        FROM public.knowledge_episode_revisions AS r CROSS JOIN day
        WHERE r.publication IS NOT NULL
          AND r.released_at >= day.local_start AT TIME ZONE 'Asia/Shanghai'
          AND r.released_at < (day.local_start + interval '1 day') AT TIME ZONE 'Asia/Shanghai'
          AND r.released_at <= statement_timestamp()
        ORDER BY r.work, r.chapter, r.revision
      )
      SELECT c.work AS "workSlug", c.chapter AS "chapterSlug"
      FROM candidate AS c
      WHERE NOT EXISTS (
        SELECT 1 FROM public.knowledge_episode_revisions AS previous
        WHERE previous.work = c.work AND previous.chapter = c.chapter
          AND previous.revision < c.revision AND previous.publication IS NOT NULL
      )
        AND (
          SELECT latest.publication IS NOT NULL
          FROM public.knowledge_episode_revisions AS latest
          WHERE latest.work = c.work AND latest.chapter = c.chapter
          ORDER BY latest.revision DESC
          LIMIT 1
        )
      ORDER BY c.released_at DESC, c.work, c.chapter
    `);
    return parseOps(releaseRefs, result.rows);
  } catch {
    throw new OpsError(503, "暂时无法读取知识发布记录");
  }
}
