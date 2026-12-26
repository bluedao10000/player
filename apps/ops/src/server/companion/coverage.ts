import { createHash } from "node:crypto";
import { configuredUrl } from "../pi/config";
import { OpsError } from "../db/validation";
import { z } from "zod";
import { readJson } from "../db/http";
import { companionSlugSchema, companionAssetKeySchema } from "./schema";

const catalogSchema = z.object({
  schemaVersion: z.literal(1),
  enabled: z.boolean(),
  packs: z.record(companionAssetKeySchema, z.object({
    workId: companionSlugSchema, characterId: companionSlugSchema, displayName: z.string().trim().min(1).max(120),
  })),
});
type Catalog = z.infer<typeof catalogSchema>;

// The public H5 manifest may have been published outside this Ops database.
// Read only the identities required for coverage. Never import release pointers.
export async function publicCatalog() {
  const value = process.env.COMPANION_COVERAGE_MANIFEST_URL;
  if (!value) return;
  const url = configuredUrl(value, "COMPANION_COVERAGE_MANIFEST_URL");
  if (url.protocol !== "https:" || url.search || url.hash || url.pathname !== "/published/v1/companions/manifest.json")
    throw new OpsError(503, "角色清单地址配置有误");
  const response = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(8000) });
  if (!response.ok) throw new OpsError(502, "线上角色清单暂不可用");
  const parsed = catalogSchema.safeParse(await readJson(response, 1024 * 1024));
  if (!parsed.success || Object.entries(parsed.data.packs).some(([key, p]) => key !== p.workId + "/" + p.characterId))
    throw new OpsError(502, "线上角色清单格式异常");
  return parsed.data;
}

const slug = /^[a-z0-9][a-z0-9_-]{0,159}$/;
const alias = (name: string) => "cast-" + createHash("sha256").update(name).digest("hex").slice(0, 12);

export async function coverage(manifest: Pick<Catalog, "packs">, work: string) {
  const packs = Object.values(manifest.packs).filter(pack => pack.workId === work);
  if (!slug.test(work) || !packs.length) throw new OpsError(400, "请选择已发布角色包的作品");
  const origin = configuredUrl(process.env.PLAYER_ORIGIN, "PLAYER_ORIGIN");
  const signal = AbortSignal.timeout(8000);
  const read = async (path: string) => {
    const response = await fetch(new URL(path, origin), { cache: "no-store", redirect: "error", signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new OpsError(502, "读者站暂时无法核对");
    return response.json();
  };
  const world = await read("/api/v1/knowledge/worlds/" + work);
  if (world?.work?.slug !== work || !Array.isArray(world.chapters) || !Array.isArray(world.characters))
    throw new OpsError(502, "作品目录暂不可用");
  const cast: {slug: string; name: string}[] = world.characters;
  const roles = packs.map(({ characterId, displayName }) => {
    const members = cast.filter(person => person.slug === characterId);
    const member = members.length === 1 ? members[0] : undefined;
    const ids = [characterId];
    if (member?.name && cast.filter(person => person.name === member.name).length === 1) ids.push(alias(member.name));
    if (work === "ranma-half-s3-2026" && characterId === "ryoga" && member?.name === "响良牙" &&
        !cast.some(person => person.name === "良牙")) ids.push(alias("良牙"));
    return { characterId, displayName, ids, inCast: Boolean(member) };
  });
  const characters = roles.flatMap(role => role.ids);
  if (characters.length > 100) throw new OpsError(400, "本集角色过多，无法一次核对");
  const query = new URLSearchParams({ characters: characters.join(",") });
  const chapters: {slug: string; episode?: number}[] = world.chapters.slice(-3).reverse();
  const episodes = await Promise.all(chapters.filter(ch => slug.test(ch.slug)).map(async ch => {
    const status = await read("/reader-auth/roleplay/" + work + "/" + ch.slug + "/status?" + query);
    if (!status || status.status !== "aired") return;
    if (!Number.isSafeInteger(status.revision) || status.revision < 1 || !Number.isSafeInteger(status.episode) || status.episode < 1 ||
        (ch.episode && ch.episode !== status.episode) || !Array.isArray(status.characters))
      throw new OpsError(502, "角色场景版本暂时无法核对");
    return { chapter: ch.slug, episode: status.episode, revision: status.revision, available: status.characters as string[] };
  }));
  return roles.map(({ displayName, ids, inCast }) => {
    if (!inCast) return { displayName, inCast };
    for (const ep of episodes) {
      const character = ep && ids.find(id => ep.available.includes(id));
      if (!character || !ep) continue;
      const link = new URL("/work/" + work + "/chapter/" + ep.chapter, origin);
      link.search = new URLSearchParams({ roleplay: "1", latestRevision: String(ep.revision), roleCharacter: character }).toString();
      link.hash = "episode-roleplay";
      return { displayName, inCast, episode: ep.episode, href: link.href };
    }
    return { displayName, inCast };
  });
}
