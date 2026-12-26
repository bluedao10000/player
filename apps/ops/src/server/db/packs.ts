import { z } from "zod";
import { copyProse } from "../copy";
import { providers, type Asset, type Pack, type PackChange, type PackFilters } from "../../contracts/ops-types";
import { inTransaction, pool, requireDatabase, type Database } from "./postgres";
import { mediaObjectId } from "./objects";
import { canUpdatePackStatus, channels, httpUrl, mediaUrl, OpsError, packChangesRequest, packDeleteRequest, packFilters, parseOps, slug, text, uuid, visualStyle } from "./validation";

type AssetRow = {
  id: string;
  pack_id: string;
  slot: Asset["slot"];
  channel: Asset["channel"];
  media_url: string | null;
  copy_title: string | null;
  copy_body: string | null;
  prompt_used: string | null;
};

type PackRow = {
  id: string;
  title: string;
  work_slug: string;
  work_title: string;
  chapter_slug: string;
  episode: number;
  character_slug: string;
  character_name: string;
  selected_provider: Pack["selectedProvider"];
  selected_model: string;
  pi_session_id: string;
  hook_prompt: string;
  visual_style: Pack["visualStyle"];
  status: Pack["status"];
  version: number;
  created_at: Date;
  published_at: Date | null;
  assets: AssetRow[];
  channel: Pack["link"]["channel"];
  utm_campaign: string;
  utm_content: string;
  target_url: string;
  external_post_url: string | null;
  clicks: number;
  guest_turn1_users: number;
  guest_turn2_users: number;
  guest_turn3_users: number | null;
  claimed_users: number | null;
  registered_users: number;
  synced_at: Date | null;
};

function assetFromRow(row: AssetRow): Asset {
  return {
    id: row.id,
    packId: row.pack_id,
    slot: row.slot,
    channel: row.channel,
    mediaUrl: row.media_url ?? undefined,
    copyTitle: row.copy_title ?? undefined,
    copyBody: row.copy_body ?? undefined,
    promptUsed: row.prompt_used ?? undefined,
  };
}

function packFromRow(row: PackRow): Pack {
  return {
    id: row.id,
    title: row.title,
    workSlug: row.work_slug,
    workTitle: row.work_title,
    chapterSlug: row.chapter_slug,
    episode: row.episode,
    characterSlug: row.character_slug,
    characterName: row.character_name,
    selectedProvider: row.selected_provider,
    selectedModel: row.selected_model,
    piSessionId: row.pi_session_id,
    hookPrompt: row.hook_prompt,
    visualStyle: row.visual_style,
    status: row.status,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    publishedAt: row.published_at?.toISOString(),
    assets: row.assets.map(assetFromRow),
    link: {
      channel: row.channel,
      utmCampaign: row.utm_campaign,
      utmContent: row.utm_content,
      targetUrl: row.target_url,
      externalPostUrl: row.external_post_url ?? undefined,
      clicks: row.clicks,
      guestTurn1Users: row.guest_turn1_users,
      guestTurn2Users: row.guest_turn2_users,
      guestTurn3Users: row.guest_turn3_users ?? undefined,
      claimedUsers: row.claimed_users ?? undefined,
      registeredUsers: row.registered_users,
      syncedAt: row.synced_at?.toISOString(),
    },
  };
}

export async function listPacks(filters: PackFilters = {}, database: Database = pool): Promise<Pack[]> {
  requireDatabase();
  const filter = parseOps(packFilters, filters);
  const values: unknown[] = [];
  const bind = (value: unknown) => `$${values.push(value)}`;
  const where: string[] = [];
  if (filter.packIds) where.push(`p.id = ANY(${bind(filter.packIds)}::uuid[])`);
  if (filter.status) where.push(`p.status = ${bind(filter.status)}`);
  if (filter.channel) where.push(`l.channel = ${bind(filter.channel)}`);
  if (filter.workSlug) where.push(`p.work_slug = ${bind(filter.workSlug)}`);
  if (filter.visualStyle) where.push(`p.visual_style = ${bind(filter.visualStyle)}`);
  if (filter.minRate !== undefined) {
    where.push(`l.guest_turn1_users::numeric / NULLIF(l.clicks, 0) >= ${bind(filter.minRate)}`);
  }
  if (filter.search) {
    where.push(`strpos(lower(concat_ws(' ', p.title, p.work_slug, p.work_title,
      p.chapter_slug, p.character_name, p.hook_prompt)), lower(${bind(filter.search)})) > 0`);
  }
  const result = await database.query<PackRow>(`
    SELECT p.*, l.channel, l.utm_campaign, l.utm_content, l.target_url, l.external_post_url,
      l.clicks, l.guest_turn1_users, l.guest_turn2_users, l.guest_turn3_users, l.claimed_users, l.registered_users, l.synced_at,
      COALESCE((
        SELECT jsonb_agg(to_jsonb(a) ORDER BY a.slot)
        FROM growth.assets AS a WHERE a.pack_id = p.id
      ), '[]'::jsonb) AS assets
    FROM growth.packs AS p
    JOIN growth.pack_links AS l ON l.pack_id = p.id
    ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
    ORDER BY p.created_at DESC, p.id
  `, values);
  return result.rows.map(packFromRow);
}

export async function getPack(id: string): Promise<Pack | null> {
  const [pack] = await listPacks({ packIds: [id] });
  return pack ?? null;
}

const shortTitle = z.string().refine((value) => !/[\n\r\u000b\u000c\u0085\u2028\u2029]/u.test(value))
  .pipe(text(40)).refine((value) => [...value].length <= 20);
const shortBody = text(400).refine(value => [...value].length <= 90 || Boolean(copyProse(value)));

const draftSchema = z.object({
  id: uuid,
  title: shortTitle,
  workSlug: slug,
  workTitle: text(300),
  chapterSlug: slug,
  episode: z.number().int().min(1).max(2_147_483_647),
  characterSlug: text(160),
  characterName: text(160),
  selectedProvider: z.enum(providers),
  selectedModel: text(240),
  piSessionId: uuid,
  hookPrompt: text(600),
  visualStyle,
  status: z.literal("DRAFT"),
  assets: z.array(z.object({
    id: uuid,
    packId: uuid,
    slot: z.enum(["slide_1_meme", "slide_2_chat", "social_copy"]),
    channel: channels,
    mediaUrl: mediaUrl.optional(),
    copyTitle: shortTitle.optional(),
    copyBody: shortBody.optional(),
    promptUsed: text(20_000).optional(),
  })).length(3),
  link: z.object({
    channel: channels,
    utmCampaign: text(300),
    utmContent: uuid,
    targetUrl: httpUrl,
  }),
});

export function parseDraft(pack: Pack) {
  const draft = parseOps(draftSchema, pack);
  const { assets, link } = draft;
  if (link.utmContent !== draft.id || new Set(assets.map((asset) => asset.slot)).size !== assets.length
    || new Set(assets.map((asset) => asset.id)).size !== assets.length
    || assets.some((asset) => asset.packId !== draft.id || asset.channel !== link.channel)) {
    throw new OpsError(400, "图文包关联信息无效");
  }
  for (const asset of assets) {
    if (asset.slot === "social_copy") {
      if (!asset.copyTitle || !asset.copyBody || asset.mediaUrl) throw new OpsError(400, "配文内容无效");
    } else if (!asset.mediaUrl) {
      throw new OpsError(400, "缺少图文包图片");
    }
  }
  return draft;
}

export async function saveDraft(pack: Pack): Promise<Pack> {
  const draft = parseDraft(pack);
  const { assets, link } = draft;
  return inTransaction(async (client) => {
    const inserted = await client.query(`
      INSERT INTO growth.packs (id, title, work_slug, work_title, chapter_slug, episode, character_slug,
        character_name, selected_provider, selected_model, pi_session_id, hook_prompt, visual_style)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
      ON CONFLICT (id) DO NOTHING
    `, [draft.id, draft.title, draft.workSlug, draft.workTitle, draft.chapterSlug, draft.episode,
      draft.characterSlug, draft.characterName, draft.selectedProvider, draft.selectedModel,
      draft.piSessionId, draft.hookPrompt, draft.visualStyle]);
    if (inserted.rowCount !== 1) throw new OpsError(409, "图文包标识已使用");
    for (const asset of assets) {
      await client.query(`
        INSERT INTO growth.assets (id, pack_id, slot, channel, media_url, copy_title, copy_body, prompt_used)
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      `, [asset.id, draft.id, asset.slot, asset.channel, asset.mediaUrl, asset.copyTitle, asset.copyBody, asset.promptUsed]);
    }
    await client.query(`
      INSERT INTO growth.pack_links (pack_id, channel, utm_campaign, utm_content, target_url)
      VALUES ($1, $2, $3, $4, $5)
    `, [draft.id, link.channel, link.utmCampaign, link.utmContent, link.targetUrl]);
    const [saved] = await listPacks({ packIds: [draft.id] }, client);
    if (!saved) throw new OpsError(500, "图文包保存失败");
    return saved;
  });
}

export async function updatePacks(input: PackChange[]): Promise<Pack[]> {
  const { changes } = parseOps(packChangesRequest, { changes: input });
  const ids = changes.map((change) => change.packId);
  return inTransaction(async (client) => {
    const locked = await client.query<Pick<PackRow, "id" | "status" | "version">>(`
      SELECT id, status, version FROM growth.packs
      WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE
    `, [ids]);
    if (locked.rows.length !== changes.length) throw new OpsError(404, "指定图文包不存在");
    const byId = new Map(changes.map((change) => [change.packId, change]));
    for (const pack of locked.rows) {
      const change = byId.get(pack.id)!;
      if (pack.version !== change.version) throw new OpsError(409, "记录已变更，请刷新后重试");
      if (!canUpdatePackStatus(pack.status, change.status)) {
        throw new OpsError(409, "图文包当前状态不支持此操作");
      }
    }
    const approval = changes.filter(c=>c.status==="APPROVED" || c.status==="PUBLISHED").map(c=>c.packId);
    if (approval.length && (await client.query("SELECT id FROM batch.jobs WHERE id=ANY($1::uuid[]) AND state <> 'passed' FOR UPDATE",[approval])).rowCount)
      throw new OpsError(409,"批量草稿须通过质检后才能定稿或登记发布");
    await client.query(`
      UPDATE growth.packs AS p SET status = change.status, version = p.version + 1,
        updated_at = clock_timestamp(),
        published_at = CASE WHEN change.status = 'PUBLISHED' THEN clock_timestamp() ELSE p.published_at END
      FROM unnest($1::uuid[], $2::text[]) AS change(id, status)
      WHERE p.id = change.id
    `, [ids, changes.map((change) => change.status)]);
    const published = changes.filter((change) => change.status === "PUBLISHED");
    if (published.length) {
      const publishedIds = published.map((change) => change.packId);
      // Metrics updates lock link rows in the same order.
      await client.query(`
        SELECT pack_id FROM growth.pack_links WHERE pack_id = ANY($1::uuid[]) ORDER BY pack_id FOR UPDATE
      `, [publishedIds]);
      await client.query(`
        UPDATE growth.pack_links AS l SET external_post_url = change.url, updated_at = clock_timestamp()
        FROM unnest($1::uuid[], $2::text[]) AS change(id, url)
        WHERE l.pack_id = change.id
      `, [publishedIds, published.map((change) => change.externalPostUrl)]);
    }
    return listPacks({ packIds: ids }, client);
  });
}

export async function deletePack(packId: string, version: number): Promise<{ id: string; objectIds: string[] }> {
  const target = parseOps(packDeleteRequest, { packId, version });
  return inTransaction(async (client) => {
    const locked = await client.query<Pick<PackRow, "id" | "version">>(`
      SELECT id, version FROM growth.packs WHERE id = $1 FOR UPDATE
    `, [target.packId]);
    const pack = locked.rows[0];
    if (!pack) throw new OpsError(404, "指定图文包不存在");
    if (pack.version !== target.version) throw new OpsError(409, "记录已变更，请刷新后重试");
    const activeJobs = await client.query(`
      SELECT id FROM batch.jobs
      WHERE (id = $1 OR source_id = $1) AND state IN ('queued', 'running', 'checking')
      FOR UPDATE
    `, [target.packId]);
    if (activeJobs.rowCount) throw new OpsError(409, "图文包仍有进行中的批量任务，暂不能删除");

    const assets = await client.query<{ media_url: string; slot: Asset["slot"] }>(`
      SELECT media_url, slot FROM growth.assets
      WHERE pack_id = $1 AND media_url IS NOT NULL
    `, [target.packId]);
    const assetObjectIds = assets.rows.map((row) => mediaObjectId(row.media_url));
    const coverIds = assets.rows
      .filter((row) => row.slot === "slide_1_meme")
      .map((row) => mediaObjectId(row.media_url));

    const baseIds = coverIds.length ? (await client.query<{ base_id: string }>(`
      DELETE FROM growth.poster_bases AS pb
      WHERE pb.cover_id = ANY($1::uuid[])
        AND NOT EXISTS (
          SELECT 1 FROM growth.assets AS a
          WHERE a.pack_id <> $2
            AND lower(a.media_url) = '/api/media/' || pb.cover_id::text
        )
      RETURNING pb.base_id::text AS base_id
    `, [coverIds, target.packId])).rows.map((row) => row.base_id) : [];

    await client.query("DELETE FROM batch.returns WHERE pack_id = $1", [target.packId]);
    await client.query("UPDATE batch.jobs SET source_id = NULL WHERE source_id = $1", [target.packId]);
    await client.query("DELETE FROM growth.packs WHERE id = $1", [target.packId]);

    const candidates = [...new Set([...assetObjectIds, ...baseIds])];
    const objectIds = candidates.length ? (await client.query<{ id: string }>(`
      SELECT candidate::text AS id
      FROM unnest($1::uuid[]) AS candidate
      WHERE NOT EXISTS (
        SELECT 1 FROM growth.assets WHERE lower(media_url) = '/api/media/' || candidate::text
      ) AND NOT EXISTS (
        SELECT 1 FROM growth.poster_bases WHERE base_id = candidate OR cover_id = candidate OR candidate = ANY(reference_ids)
      ) AND NOT EXISTS (
        SELECT 1 FROM growth.visual_references WHERE id = candidate
      ) AND NOT EXISTS (
        SELECT 1 FROM discovery.lookbook WHERE object_id = candidate
      )
      ORDER BY id
    `, [candidates])).rows.map((row) => row.id) : [];

    return { id: target.packId, objectIds };
  });
}
