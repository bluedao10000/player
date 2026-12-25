import { styleLabels, visualStyles, type ChatRequest, type Episode, type Pack, type PackChange, type PackFilters } from "../../contracts/ops-types";
import { httpUrl, OpsError } from "./config";
import { uuid } from "./validation";

export type Action = "pack" | "edit" | "polish" | "records" | "insights" | "publish" | "chat";
export const requestsPublication = (instruction: string) => /(?:标记|登记).{0,10}已发布|登记发布/u.test(instruction);

export function operation(request: ChatRequest): { action: Action; instruction: string } {
  const { message, selection } = request;
  const match = /^\/(pack|edit|assets|gallery|funnel|publish)(?:\s+|$)/u.exec(message);
  const instruction = match ? message.slice(match[0].length).trim() : message;
  switch (match?.[1]) {
    case "pack": return { action: "pack", instruction };
    case "edit": return { action: selection ? "polish" : "edit", instruction };
    case "assets":
    case "gallery": return { action: requestsPublication(instruction) ? "publish" : "records", instruction };
    case "funnel": return { action: "insights", instruction };
    case "publish": return { action: "publish", instruction };
  }
  if (selection) return { action: "polish", instruction };
  if (request.mode !== "studio" && requestsPublication(instruction)) {
    return { action: "publish", instruction };
  }
  if (request.mode === "gallery") return { action: "records", instruction };
  if (request.mode === "insights") return { action: "insights", instruction };
  return { action: "chat", instruction };
}

export function externalPostUrl(instruction: string) {
  const candidate = instruction.match(/https?:\/\/[^\s<>"“”）。，、]+/u)?.[0];
  if (!candidate) return;
  const url = httpUrl(candidate);
  if (url && url.href.length <= 2000) return url.href;
}

export function selectedCopy(source: Pack | undefined, selection: string | undefined) {
  const copy = source?.assets.find(asset => asset.slot === "social_copy");
  if (!copy || !selection) throw new OpsError("请先选中要润色的文案");
  const matches = (["copyBody", "copyTitle"] as const).flatMap(field => {
    const text = copy[field] ?? "";
    const start = text.indexOf(selection);
    if (start === -1) return [];
    const repeated = text.indexOf(selection, start + 1) !== -1;
    return [{ field, text, start, repeated }];
  });
  if (matches.length !== 1 || matches[0].repeated) {
    throw new OpsError("选中文案已变化或有多处相同内容，请重新划选");
  }
  return matches[0];
}

export function demoLedger(instruction: string, works: Pick<Episode, "workSlug" | "workTitle">[], source?: Pack) {
  const filters: PackFilters = {};
  const text = instruction.trim();
  const explicitId = text.split(/[\s,，]+/).find(part => uuid.safeParse(part).success);
  const target = text.match(/(?:改为|设为|标为|更新为|调整为|改成|设成)\s*(.+)/u);
  const imperative = text.match(/(?:全部|批量|所有)?(?:归档|定稿)(?=这个|这套|这些|此包|当期|包括|\s|$)/u)?.[0];
  const scope = target ? text.slice(0, target.index) : imperative ? text.replace(imperative.slice(-2), "") : text;
  const namedWork = works.find(work => scope.includes(work.workSlug) || scope.includes(work.workTitle));
  const work = namedWork?.workSlug ?? (/星际牛仔|cowboy-bebop-tv/i.test(scope) ? "cowboy-bebop-tv"
    : /药屋|西都夜宴|kusuriya-s3-2026/i.test(scope) ? "kusuriya-s3-2026" : undefined);
  if (work) filters.workSlug = work;
  if (explicitId) filters.packIds = [explicitId];
  else if (source && !work && !/全部|所有|批量/u.test(scope)) filters.packIds = [source.id];

  if (/小红书|xiaohongshu/i.test(scope)) filters.channel = "xiaohongshu";
  if (/哔哩哔哩|B站|bilibili/i.test(scope)) filters.channel = "bilibili";
  if (/社群|community/i.test(scope)) filters.channel = "community";
  if (/贴吧|tieba/i.test(scope)) filters.channel = "tieba";

  if (/已定稿|APPROVED/i.test(scope)) filters.status = "APPROVED";
  if (/已发布|PUBLISHED/i.test(scope)) filters.status = "PUBLISHED";
  if (/已归档|ARCHIVED/i.test(scope)) filters.status = "ARCHIVED";
  if (/草稿|DRAFT/i.test(scope)) filters.status = "DRAFT";

  const style = visualStyles.find(value => scope.includes(value) || scope.includes(styleLabels[value]));
  if (style) filters.visualStyle = style;

  const rate = scope.match(/(?:开聊率|转化率)\s*(?:大于|至少|超过|不低于|>=|>)\s*(\d+(?:\.\d+)?)\s*%/u);
  if (rate) filters.minRate = Math.min(Number(rate[1]) / 100, 1);

  const destination = target?.[1] ?? imperative ?? "";
  let status: PackChange["status"] | undefined;
  if (/归档|ARCHIVED/i.test(destination)) status = "ARCHIVED";
  if (/定稿|APPROVED/i.test(destination)) status = "APPROVED";
  if (!status && !Object.keys(filters).length && scope
    && !/^(?:查看|查询|打开|复盘)?\s*(?:全部|所有)?\s*(?:图文包|图库|画廊|资产|台账|漏斗)?$/u.test(scope)) {
    filters.search = scope.slice(0, 200);
  }
  return { filters, status };
}
