import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { z } from "zod";
import { objects, pool } from "@/src/server/db";
import { errorResponse, readJson } from "@/src/server/db/http";
import { OpsError, parseOps, slug, text } from "@/src/server/db/validation";
import { sceneSlug } from "@/src/server/pi/validation";
import { library } from "@/src/server/pi/references";

const subject = z.strictObject({ workSlug: slug, characterSlug: sceneSlug, chapterSlug: slug });
const upload = z.strictObject({
  workSlug: slug.optional(),
  characterSlug: sceneSlug.optional(),
  chapterSlug: slug.optional(),
  kind: z.enum(["frame", "costume", "standard"]).optional(),
  label: text(64).optional(),
  data: z.string().min(8).max(8 * 1024 * 1024),
});

export async function GET(request: Request) {
  try {
    const target = parseOps(subject, Object.fromEntries(new URL(request.url).searchParams));
    return Response.json(await library(target));
  } catch (error) { return errorResponse(error); }
}

async function normalize(data: string) {
  try {
    const image = sharp(Buffer.from(data, "base64"), { limitInputPixels: 24_000_000 });
    const info = await image.metadata();
    if (!["png", "jpeg", "webp"].includes(info.format) || (info.pages ?? 1) > 1 || Math.min(info.width,info.height) < 128)
      throw new Error();
    return await image.rotate().resize(2048, 2048, { fit: "inside", withoutEnlargement: true }).png().toBuffer();
  } catch { throw new OpsError(400, "请上传有效的 PNG、JPEG 或 WebP 静态截图，短边至少 128 像素"); }
}

export async function POST(request: Request) {
  try {
    const parsed = parseOps(upload, await readJson(request, 9 * 1024 * 1024));
    const hasSubject = Boolean(parsed.workSlug || parsed.characterSlug || parsed.chapterSlug);
    if (hasSubject && (!parsed.workSlug || !parsed.characterSlug || !parsed.chapterSlug)) {
      throw new OpsError(400, "剧集参考图缺少完整的作品、章节或角色标识");
    }
    const workSlug = parsed.workSlug ?? "uploaded";
    const characterSlug = parsed.characterSlug ?? "upload";
    const chapterSlug = parsed.chapterSlug ?? "upload";
    const kind = parsed.kind ?? "frame";
    const label = parsed.label ?? "附带图片";
    const id = randomUUID();
    await objects.put(id, await normalize(parsed.data));
    await pool.query(`INSERT INTO growth.visual_references(id,work_slug,character_slug,chapter_slug,kind,label)
      VALUES ($1,$2,$3,$4,$5,$6)`, [id, workSlug, characterSlug, chapterSlug, kind, label]);
    return Response.json({id, kind, label, chapterSlug}, {status:201});
  } catch (error) { return errorResponse(error); }
}
