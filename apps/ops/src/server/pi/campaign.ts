import { randomUUID } from "node:crypto";
import {
  usesBase, styleLabels, type Artifact, type Asset, type Channel, type ChatRequest, type Emit, type Episode, type Hooks,
  type Pack, type PackLink, type ToolInputs, type VisualStyle,
} from "../../contracts/ops-types";
import { objects, store } from "../db";
import { canUpdatePackStatus, OpsError as DatabaseError } from "../db/validation";
import { externalPostUrl, selectedCopy, type Action } from "./actions";
import { configuredUrl, OpsError } from "./config";
import { baseFor, library, rememberBase, selectReferences } from "./references";
import { directCover } from "./delivery";
import { getHooks, roleplayReply } from "./knowledge";
import { creativePicture, renderChat, typeset } from "./media";
import { copyBody, copyTitle, coverReferenceLimit, uuid } from "./validation";

interface TurnOptions {
  jobId?: string;
  request: ChatRequest;
  action: Action;
  instruction: string;
  source?: Pack;
  availableEpisodes: Episode[];
  knownWorks: Pick<Episode, "workSlug" | "workTitle">[];
  sessionId: string;
  model: string;
  imageModel: string;
  emit: Emit;
  signal: AbortSignal;
}

function makeLink(pack: Pick<Pack, "id" | "workSlug" | "chapterSlug" | "characterSlug" | "hookPrompt">, channel: Channel, scene?: string): PackLink {
  const destination = new URL(`/work/${pack.workSlug}`, configuredUrl(process.env.PLAYER_ORIGIN, "PLAYER_ORIGIN"));
  const utmCampaign = `${pack.workSlug}-${pack.chapterSlug}`;
  destination.search = new URLSearchParams({
    explore: "1", chapter: pack.chapterSlug, prompt: pack.hookPrompt,
    utm_source: channel, utm_campaign: utmCampaign, utm_content: pack.id,
  }).toString();
  if (scene) destination.searchParams.set("roleScene", scene);
  if (pack.characterSlug) destination.searchParams.set("roleCharacter", pack.characterSlug);
  return {
    channel, utmCampaign, utmContent: pack.id, targetUrl: destination.href,
    clicks: 0, guestTurn1Users: 0, guestTurn2Users: 0, registeredUsers: 0,
  };
}

function mediaObjectId(mediaUrl: string | undefined) {
  const id = mediaUrl?.match(/^\/api\/media\/([0-9a-f-]+)$/i)?.[1];
  if (!id || !uuid.safeParse(id).success) throw new OpsError("无法读取这张已归档图片");
  return id;
}

const composition: Record<VisualStyle, string> = {
  original: "以第一张截图为底图，画面宽度铺满，只向上下自然扩边。严格保留原有脸型、眼睛颜色、发型、服饰、表情、视线和姿势。延续原有线条、色块、光线和背景，勿重画脸，勿加动作、道具、人物、特效或写实纹理。",
  scene: "沿用参考图人物相貌、服装和原作画风，描绘一个符合剧情的自然瞬间，不夸张表演。",
  free: "按编辑的自然语言描述创作海报主视觉；如提供参考图，结合参考图中的人物形象、服装或画风进行创作。",
  diagonal_split: "用锐利斜线切开两个镜头。大格用全景交代人群、空间和环境氛围，小格贴近暗处的眼神、指尖或反常道具。让透视沿接缝延伸。",
  micro_expression: "让表情替角色说出心里话。极近景抓住眼神避让、嘴角强忍的笑或按住杯沿的指尖，半张脸吃到侧光，虚焦处留给标题。",
  contrast_comic: "上下两格形成动作反差，保留同一道具或视线接续，分别使用暖硬光和冷柔光。",
  clue_board: "中心放一件关键道具，周围用边缘虚焦的人脸、纸张与细红线串联线索，留白处只放标题。",
};

function posterPrompt(description: string, style: VisualStyle, editing = false) {
  if (usesBase(style)) return [
    composition[style], style === "original" && !editing ? "" : description,
    "竖版 3:4。保持脸部在中段，底部留出自然背景。只生成无字底图，禁止标题、字幕、标志和水印。",
  ].filter(Boolean).join("\n");
  const headline = description.match(/“([^”\r\n]+)”|"([^"\r\n]+)"/u)?.slice(1).find(Boolean)?.trim();
  if (!headline || Array.from(headline).length > 18) {
    throw new OpsError("封面提示词须用双引号标出不超过 18 字的入图标题");
  }
  return [
    description,
    `按编辑选定的 3:4 构图「${styleLabels[style]}」执行。${composition[style]}`,
    `标题只写“${headline}”，字体符合画面风格，避开人物眼睛。`,
  ].join("\n");
}

function recommendation(packs: Pack[]) {
  const reports = packs.filter(pack => pack.link.syncedAt && pack.link.clicks > 0);
  if (!reports.length) return "当前筛选中暂无已同步的漏斗样本。";
  const eligible = reports.filter(pack => pack.link.clicks >= 20);
  if (!eligible.length) return "当前漏斗样本较少，先累积点击，再比较开聊率。";
  const [best] = eligible.toSorted((a, b) =>
    (b.link.guestTurn1Users / b.link.clicks) - (a.link.guestTurn1Users / a.link.clicks));
  return `「${best.title}」采用${styleLabels[best.visualStyle]}，目前有 ${best.link.clicks} 次点击、${best.link.guestTurn1Users} 人开聊。下一期可沿用这个开场冲突，对比另一种构图的开聊率。`;
}

function usableError(error: unknown, fallback: string) {
  return error instanceof OpsError || (error instanceof DatabaseError && error.status < 500)
    ? error.message : fallback;
}

type CoverReference = {
  assetId: string;
  objectId: string;
  title: string;
  visualStyle: VisualStyle;
};

const referenceCatalogLimit = 6;

export class CampaignTurn {
  readonly packId: string;
  readonly channel: Channel;
  readonly visualStyle: VisualStyle;
  private hooks?: Hooks;
  private creative?: { asset: Asset; bytes?: Uint8Array };
  private completeDelivery?: () => Promise<void>;
  private selectedIds: string[] = [];
  private deliveryScope?: string;
  private creativeAttempted = false;
  private mediaCalls = 0;
  private renderCalls = 0;
  private ready?: Pack;
  private lastFailure?: string;
  private toolFailure?: string;
  private previews = 0;
  private recordsShown = false;
  private insightsShown = false;
  private readonly referencesByWork = new Map<string, Promise<CoverReference[]>>();

  constructor(readonly options: TurnOptions) {
    this.packId = options.jobId ?? randomUUID();
    const { action, request, source } = options;
    this.channel = source && (request.regenerate || ["edit", "polish"].includes(action))
      ? source.link.channel : request.channel ?? "xiaohongshu";
    this.visualStyle = request.visualStyle ?? source?.visualStyle ?? "diagonal_split";
  }

  private artifact(artifact: Artifact) {
    if (!this.options.signal.aborted) this.options.emit({ type: "artifact", artifact });
  }

  clearToolFailure() {
    this.toolFailure = undefined;
  }

  consumeToolFailure() {
    const failure = this.toolFailure;
    this.toolFailure = undefined;
    return failure;
  }

  failed(error: unknown): string {
    this.lastFailure = usableError(error, "运营工具暂不可用");
    this.toolFailure = this.lastFailure;
    return this.lastFailure;
  }

  private signal(toolSignal?: AbortSignal) {
    return toolSignal ? AbortSignal.any([this.options.signal, toolSignal]) : this.options.signal;
  }

  private async loadCoverReferences(workSlug: string) {
    const source = this.options.source;
    const recent = await store.list({ workSlug });
    const selected = new Map<string, CoverReference>();
    for (const pack of source?.workSlug === workSlug ? [source, ...recent] : recent) {
      const cover = pack.assets.find(asset => asset.slot === "slide_1_meme");
      if (!cover?.mediaUrl) continue;
      const objectId = mediaObjectId(cover.mediaUrl);
      if (!selected.has(objectId)) {
        selected.set(objectId, { assetId: cover.id, objectId, title: pack.title, visualStyle: pack.visualStyle });
      }
      if (selected.size === referenceCatalogLimit) break;
    }
    return [...selected.values()];
  }

  private coverReferences(workSlug: string) {
    const cached = this.referencesByWork.get(workSlug);
    if (cached) return cached;
    const references = this.loadCoverReferences(workSlug);
    this.referencesByWork.set(workSlug, references);
    return references;
  }

  async referenceChoices(workSlug: string) {
    if (usesBase(this.visualStyle) || this.options.request.regenerate) return [];
    const references = await this.coverReferences(workSlug);
    return references.map(({ objectId: _objectId, ...choice }) => choice);
  }

  private async referenceObjects(workSlug: string, ids: string[], signal: AbortSignal, original?: Asset) {
    if (this.options.request.regenerate && ids.length) throw new OpsError("重新生成需要重新创作封面，请移除参考图");
    const objectIds = new Set(original ? [mediaObjectId(original.mediaUrl)] : []);
    const allowed = ids.length ? await this.coverReferences(workSlug) : [];
    for (const id of ids) {
      const match = allowed.find(choice => choice.assetId === id);
      if (!match) throw new OpsError("参考图须从本轮可选封面中选择");
      objectIds.add(match.objectId);
    }
    if (objectIds.size > coverReferenceLimit) throw new OpsError("本轮最多使用 4 张参考图");
    signal.throwIfAborted();
    return [...objectIds];
  }

  private async visualSources(subject: Pick<Episode, "workSlug"|"chapterSlug"|"characterSlug">, original?: Asset) {
    const ids = this.options.request.referenceIds ?? [];
    const source = this.options.request.regenerate
      ? this.options.source?.assets.find(a => a.slot === "slide_1_meme") : original;
    const prior = source && await baseFor(mediaObjectId(source.mediaUrl));
    const preferred = ids.length ? ids : prior?.reference_ids ?? [];
    const choices = preferred.length || this.visualStyle !== "free" ? await library(subject, preferred) : [];
    const selected = selectReferences(choices, preferred, this.visualStyle !== "free");
    this.selectedIds = selected;
    if (original && prior && !ids.length && (selected.length === 0 || prior.reference_ids.length)) return [prior.base_id, ...selected.slice(0,3)];
    if (original && ids.length) return [prior?.base_id ?? mediaObjectId(original.mediaUrl), ...selected.slice(0, 3)];
    if (original && !selected.length) return [mediaObjectId(original.mediaUrl)];
    return selected;
  }

  private async compose(asset: Asset, draft: Pack, base: string, signal: AbortSignal, ids = this.selectedIds) {
    const layout = this.options.request.layout ?? "notes";
    const bytes = await typeset(await objects.get(base), draft, draft.title, layout, signal);
    signal.throwIfAborted();
    asset.id = randomUUID();
    asset.mediaUrl = await objects.put(asset.id, bytes);
    await rememberBase(asset.id, base, ids, layout);
  }

  async retype(title: string) {
    const { source, signal } = this.options;
    if (!source || !copyTitle.safeParse(title).success) throw new OpsError("请选中草稿并输入最多20字的单行标题");
    const assets = this.deriveAssets(source);
    const cover = assets.find(a => a.slot === "slide_1_meme")!;
    const prior = await baseFor(mediaObjectId(cover.mediaUrl));
    if (!prior) throw new OpsError("旧海报没有无字底图，请先用新模式出图");
    assets.find(a => a.slot === "social_copy")!.copyTitle = title;
    const draft = this.derivePack(source, title, false, assets);
    draft.selectedModel = source.selectedModel;
    draft.selectedProvider = source.selectedProvider;
    await this.compose(cover, draft, prior.base_id, signal, prior.reference_ids);
    await this.save(draft, signal);
  }

  private async cover(asset: Asset, workSlug: string, prompt: string, references: string[], signal: AbortSignal, editing = false) {
    const { request, sessionId, source } = this.options;
    if (request.provider === "openai") {
      const scope = JSON.stringify([this.options.jobId ?? sessionId, request.message, request.packId, request.regenerate ?? false,
        this.channel, this.visualStyle, workSlug, this.hooks?.chapterSlug ?? source?.chapterSlug,
        this.hooks?.characterSlug ?? source?.characterSlug, this.hooks?.sceneId, editing ? "edit" : "generate", references]);
      if (this.deliveryScope && this.deliveryScope !== scope) throw new OpsError("请在新一轮切换出图任务");
      if (process.env.MAGPIE_R2_IMAGE_BASE_URL) this.deliveryScope = scope;
      const delivered = await directCover(scope, prompt, references, signal);
      if (delivered) {
        asset.id = delivered.id;
        asset.promptUsed = delivered.prompt;
        asset.mediaUrl = delivered.mediaUrl;
        this.completeDelivery = delivered.complete;
        return;
      }
    }
    asset.promptUsed = prompt;
    const images = await Promise.all(references.map(id => objects.get(id)));
    return creativePicture({
      provider: request.provider, model: this.options.imageModel, prompt, images, workSlug,
      visualStyle: this.visualStyle, sourceStyle: editing ? source?.visualStyle : undefined, signal,
    });
  }

  async getHooks(input: ToolInputs["folio_get_episode_hooks"], toolSignal?: AbortSignal) {
    const { request, source } = this.options;
    const requested = request.regenerate ? source : request.episode;
    if (this.creative && this.hooks) {
      if (this.hooks.workSlug !== input.workSlug || this.hooks.chapterSlug !== input.chapterSlug) {
        throw new OpsError("封面已生成，请在下一轮切换剧集");
      }
      return this.hooks;
    }
    if (requested && (requested.workSlug !== input.workSlug || requested.chapterSlug !== input.chapterSlug)) {
      throw new OpsError("当前制作选定了另一集，请先切换剧集");
    }
    this.hooks = await getHooks({
      workSlug: input.workSlug, chapterSlug: input.chapterSlug,
      characterSlug: requested?.characterSlug, sceneId: request.episode?.sceneId,
    }, this.signal(toolSignal));
    this.artifact({ kind: "hooks", hooks: this.hooks });
    return this.hooks;
  }

  async generate(input: ToolInputs["generate_creative_meme"], toolSignal?: AbortSignal): Promise<Asset> {
    this.creativeAttempted = true;
    if (!this.hooks) throw new OpsError("制作双图包前请先读取选定剧集");
    if (this.ready || this.creative || ++this.mediaCalls > 2) throw new OpsError("这一轮已经生成封面");
    const prompt = posterPrompt(input.prompt, this.visualStyle);
    const signal = this.signal(toolSignal);
    const references = usesBase(this.visualStyle) ? await this.visualSources(this.hooks)
      : await this.referenceObjects(this.hooks.workSlug, input.referenceImages ?? [], signal);
    const asset: Asset = {
      id: randomUUID(), packId: this.packId, slot: "slide_1_meme", channel: this.channel, promptUsed: prompt,
    };
    const bytes = await this.cover(asset, this.hooks.workSlug, prompt, references, signal);
    this.creative = { bytes, asset };
    return asset;
  }

  private draft(episode: Pick<Pack, "workSlug" | "chapterSlug" | "workTitle" | "episode" | "characterSlug" | "characterName">,
    title: string, hookPrompt: string, hasNewImage: boolean, assets: Asset[],
    channel = this.channel, visualStyle = this.visualStyle): Pack {
    const { request, sessionId, model, imageModel } = this.options;
    const newPack = { id: this.packId, ...episode, hookPrompt };
    return {
      ...newPack, title, assets, status: "DRAFT", version: 1, createdAt: new Date().toISOString(),
      selectedProvider: request.provider,
      selectedModel: hasNewImage ? `${model} + ${imageModel}` : model,
      piSessionId: sessionId, link: makeLink(newPack, channel, this.hooks?.sceneId ||
        (this.options.source?.link && new URL(this.options.source.link.targetUrl).searchParams.get("roleScene") || undefined)), visualStyle,
    };
  }

  private async save(draft: Pack, signal: AbortSignal) {
    signal.throwIfAborted();
    const saved = await store.saveDraft(draft);
    this.ready = saved;
    await this.completeDelivery?.();
    this.artifact({ kind: "pack", pack: saved });
    return saved;
  }

  async render(input: ToolInputs["render_slide2_chat"], toolSignal?: AbortSignal): Promise<Pack> {
    this.creativeAttempted = true;
    if (this.ready || !this.creative || !this.hooks) {
      throw new OpsError("请在当前轮先读取剧情并生成封面");
    }
    const hooks = this.hooks;
    if (input.workSlug !== hooks.workSlug || input.chapterSlug !== hooks.chapterSlug || input.characterSlug !== hooks.characterSlug) {
      throw new OpsError("角色试聊需要使用已读取的剧集场景");
    }
    if (++this.renderCalls > 2) throw new OpsError("角色试演已达本轮尝试次数");
    const signal = this.signal(toolSignal);
    const { asset, bytes } = this.creative;
    const original = this.options.request.regenerate ? this.options.source : undefined;
    const hookPrompt = original?.hookPrompt ?? input.hookPrompt;
    const chatAssetId = randomUUID();
    const copy: Asset = {
      id: randomUUID(), packId: this.packId, slot: "social_copy", channel: this.channel,
      copyTitle: input.title, copyBody: input.copyBody,
    };
    const chat: Asset = {
      id: chatAssetId, packId: this.packId, slot: "slide_2_chat", channel: this.channel, promptUsed: hookPrompt,
    };
    const { workSlug, chapterSlug, workTitle, episode, characterSlug, characterName } = original ?? hooks;
    const draft = this.draft({ workSlug, chapterSlug, workTitle, episode, characterSlug, characterName },
      input.title, hookPrompt, true, [asset, chat, copy]);
    const turn = await roleplayReply(hooks, hookPrompt, signal);
    const cover = bytes ?? await objects.get(mediaObjectId(asset.mediaUrl));
    const screenshot = await renderChat(hooks, hookPrompt, turn, signal, input.followUp);
    signal.throwIfAborted();
    if (usesBase(this.visualStyle)) {
      if (!asset.mediaUrl) asset.mediaUrl = await objects.put(asset.id, cover);
      await this.compose(asset, draft, mediaObjectId(asset.mediaUrl), signal);
      chat.mediaUrl = await objects.put(chatAssetId, screenshot);
    } else [asset.mediaUrl, chat.mediaUrl] = await Promise.all([
      bytes ? objects.put(asset.id, bytes) : asset.mediaUrl, objects.put(chatAssetId, screenshot),
    ]);
    return this.save(draft, signal);
  }

  private deriveAssets(source: Pack) {
    return source.assets.map(asset => ({
      ...asset, id: randomUUID(), packId: this.packId,
    }));
  }

  private derivePack(source: Pack, title: string, hasNewImage: boolean, assets: Asset[]) {
    const { workSlug, chapterSlug, workTitle, episode, characterSlug, characterName } = source;
    return this.draft({ workSlug, chapterSlug, workTitle, episode, characterSlug, characterName }, title,
      source.hookPrompt, hasNewImage, assets, source.link.channel, hasNewImage ? this.visualStyle : source.visualStyle);
  }

  async edit(input: ToolInputs["edit_creative_meme"], toolSignal?: AbortSignal): Promise<Asset> {
    this.creativeAttempted = true;
    const source = this.options.source;
    const original = source?.assets.find(asset => asset.slot === "slide_1_meme" && asset.id === input.assetId);
    if (!source || !original) {
      throw new OpsError("只能编辑当前选定图文包的封面");
    }
    if (this.ready || this.creative || ++this.mediaCalls > 2) throw new OpsError("这一轮已经生成或修订封面");
    const signal = this.signal(toolSignal);
    const references = usesBase(this.visualStyle) ? await this.visualSources(source, original)
      : await this.referenceObjects(source.workSlug, input.referenceImages ?? [], signal, original);
    const prompt = usesBase(this.visualStyle) ? posterPrompt(input.editInstruction, this.visualStyle, true) : [
      input.editInstruction,
      ...(references.length > 1 ? ["编辑第一张原图。后续图片按编辑要求提供材质、用色或角色外观参考。"] : []),
      `按编辑选定的构图「${styleLabels[this.visualStyle]}」执行。${composition[this.visualStyle]}`,
      "延续角色特征和场景，标题至多18字。",
    ].join("\n");
    const assets = this.deriveAssets(source);
    const revised = assets.find(asset => asset.slot === "slide_1_meme")!;
    const draft = this.derivePack(source, source.title, true, assets);
    signal.throwIfAborted();
    const bytes = await this.cover(revised, source.workSlug, prompt, references, signal, true);
    if (bytes) revised.mediaUrl = await objects.put(revised.id, bytes);
    if (usesBase(this.visualStyle)) await this.compose(revised, draft, mediaObjectId(revised.mediaUrl), signal);
    await this.save(draft, signal);
    return revised;
  }

  async polish(replacement: string) {
    const { source, request, signal } = this.options;
    if (!source || !request.selection) throw new OpsError("请先选中要润色的文案");
    const { field, text, start } = selectedCopy(source, request.selection);
    const clean = replacement.trim();
    if (!clean || clean.startsWith("```") || clean === request.selection.trim()) {
      throw new OpsError("润色结果没有生成可用的替换文字");
    }
    const assets = this.deriveAssets(source);
    const copy = assets.find(asset => asset.slot === "social_copy")!;
    copy[field] = text.slice(0, start) + clean + text.slice(start + request.selection.length);
    const valid = field === "copyTitle" ? copyTitle.safeParse(copy.copyTitle) : copyBody.safeParse(copy.copyBody);
    if (!valid.success) throw new OpsError(field === "copyTitle"
      ? "润色后的标题须为一行且最多 20 字" : "润色后的正文最多 90 字且不超过 4 句");
    await this.save(this.derivePack(source, field === "copyTitle" ? copy.copyTitle! : source.title, false, assets), signal);
  }

  async manage(input: ToolInputs["manage_packs"], toolSignal?: AbortSignal): Promise<Artifact> {
    const { action, source, instruction } = this.options;
    this.signal(toolSignal).throwIfAborted();
    if (input.action === "preview") {
      if (!input.status || !["records", "publish", "chat"].includes(action) || this.previews >= 2) {
        throw new OpsError("请在台账中明确本次变更的范围和目标");
      }
      const status = input.status;
      let { filters } = input;
      let url: string | undefined;
      if (status === "PUBLISHED") {
        url = externalPostUrl(instruction);
        if (!["publish", "chat"].includes(action) || !source || !url) throw new OpsError("请选定图文包，输入已发布帖子的链接");
        filters = { packIds: [source.id] };
      } else if (action === "publish") {
        throw new OpsError("当前操作需要生成标记已发布的预览");
      } else if (!Object.keys(filters).length && !/所有|全部|\ball\b/i.test(instruction)) {
        throw new OpsError("请说明要变更的作品、图文包或当前状态");
      }
      const packs = await store.list(filters);
      const changes = packs.filter(pack => canUpdatePackStatus(pack.status, status))
        .map(pack => ({ packId: pack.id, version: pack.version, status, ...(url && { externalPostUrl: url }) }));
      if (!changes.length) throw new OpsError("筛选范围内没有需要变更的图文包");
      if (changes.length > 500) throw new OpsError("每次最多变更 500 个图文包，请缩小筛选范围");
      const preview = { kind: "pack_action", changes } as const;
      ++this.previews;
      this.artifact(preview);
      return preview;
    }
    const packs = await store.list(input.filters);
    const result: Artifact = input.action === "insights"
      ? { kind: "insights", packs, recommendation: recommendation(packs) } : { kind: "records", packs };
    this.recordsShown ||= result.kind === "records";
    this.insightsShown ||= result.kind === "insights";
    this.artifact(result);
    return result;
  }

  finish() {
    const { action } = this.options;
    if ((this.creativeAttempted || ["pack", "edit", "polish"].includes(action)) && !this.ready) {
      throw new OpsError(this.lastFailure ?? "当前对话尚未生成图文草稿");
    }
    if (action === "publish" && !this.previews) {
      throw new OpsError(this.lastFailure ?? "未生成发布登记预览");
    }
    if (action === "insights" && !this.insightsShown) {
      throw new OpsError(this.lastFailure ?? "未找到可用于复盘的记录");
    }
    if (action === "records" && !this.recordsShown && !this.previews) {
      throw new OpsError(this.lastFailure ?? "未生成台账或变更预览");
    }
  }
}
