"use client";

import { Expand, Link as LinkIcon, MediaImage, OpenNewWindow, RefreshDouble, Sparks, SunLight, Text, TextSize, Xmark, ZoomIn, ZoomOut } from "iconoir-react";
import { useEffect, useRef, useState } from "react";
import { usesBase, styleLabels, type Asset, type Pack, type PackChange } from "@/src/contracts/ops-types";
import { channelLabels, imageAssets, mediaPath, packName, safeLink } from "./ops-data";
import { PackActions, PackBadge } from "./PackActions";

interface Picture { src: string; label: string }

const refinements = [
  { id: "title", icon: TextSize, label: "放大标题与红线", instruction: "放大海报手写标题，加粗标题下方的朱红线，保留人物、构图及标题原文。" },
  { id: "lighting", icon: SunLight, label: "增强电影光影", instruction: "增强海报的电影光影，拉开主光和背景层次，保留原有色调、人物和标题。" },
  { id: "copy", icon: Text, label: "精简画面文字", instruction: "精简海报上的文字，保留主标题和最有张力的一句，移除冗余小字，保持构图不变。" },
];

function PosterLightbox({ picture, onClose }: { picture: Picture; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(1);
  const [dimensions, setDimensions] = useState<{ width: number; height: number }>();

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  useEffect(() => {
    const area = viewport.current;
    if (area) area.scrollTo({ left: (area.scrollWidth - area.clientWidth) / 2, top: (area.scrollHeight - area.clientHeight) / 2 });
  }, [zoom, dimensions]);

  function close() {
    dialog.current?.close();
    onClose();
  }

  function adjust(delta: number) { setZoom((value) => Math.min(4, Math.max(1, value + delta))); }

  return (
    <dialog ref={dialog} className="ops-lightbox" data-testid="poster-lightbox" aria-label={picture.label}
      onCancel={(event) => { event.preventDefault(); close(); }}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}
      onKeyDown={(event) => {
        if (event.key === "+" || event.key === "=") adjust(0.5);
        if (event.key === "-") adjust(-0.5);
      }}>
      <div className="ops-lightbox-content">
        <header>
          <div><strong>{picture.label}</strong>{dimensions && <small>{dimensions.width} × {dimensions.height} px</small>}</div>
          <div className="ops-lightbox-tools">
            <button type="button" className="ops-icon-button" aria-label="缩小" title="缩小" disabled={zoom === 1} onClick={() => adjust(-0.5)}><ZoomOut width={18} /></button>
            <button type="button" className="ops-lightbox-reset" aria-label="恢复适屏" onClick={() => setZoom(1)}>{Math.round(zoom * 100)}%</button>
            <button type="button" className="ops-icon-button" data-testid="lightbox-zoom-in" aria-label="放大" title="放大" disabled={zoom === 4} onClick={() => adjust(0.5)}><ZoomIn width={18} /></button>
            <button type="button" className="ops-icon-button" data-testid="lightbox-close" aria-label="关闭图片" title="关闭图片" onClick={close} autoFocus><Xmark width={20} /></button>
          </div>
        </header>
        <div ref={viewport} className="ops-lightbox-viewport" tabIndex={0} aria-label="原图">
          <div className="ops-lightbox-picture" style={{ width: `calc(var(--ops-fit-width) * ${zoom})` }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={picture.src} alt={picture.label} onLoad={(event) => {
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget;
              setDimensions({ width, height });
            }} />
          </div>
        </div>
      </div>
    </dialog>
  );
}

function Slide({ asset, position, onOpen }: { asset?: Asset; position: 1 | 2; onOpen(picture: Picture): void }) {
  const src = mediaPath(asset?.mediaUrl);
  const [failed, setFailed] = useState<string>();
  const label = position === 1 ? "主视觉海报" : "角色试聊截图";
  return (
    <figure className="ops-slide">
      <figcaption><strong>{label}</strong><span>{position === 1 ? "3:4 · 高清" : "1080 × 1440"}</span></figcaption>
      {src && failed !== src ? (
        <button type="button" className="ops-slide-frame" data-testid={position === 1 ? "poster-primary" : "poster-alternate"}
          aria-label={`查看${label}原图`} title={`查看${label}原图`} onClick={() => onOpen({ src, label })}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={src} alt={label} data-testid={`slide-${position}`} onError={() => setFailed(src)} />
          <span className="ops-slide-zoom" aria-hidden="true"><Expand width={16} height={16} /></span>
        </button>
      ) : <div className="ops-slide-frame ops-slide-placeholder"><MediaImage width={26} height={26} /><span>{failed ? "图片暂不可用" : "待生成"}</span></div>}
    </figure>
  );
}

export function StudioPane({ pack, running, working, snapshot, onEdit, onPolish, onRegenerate, onSave }: {
  pack?: Pack; running: boolean; working?: boolean; snapshot?: boolean;
  onEdit?(instruction: string): void; onPolish?(selection: string): void; onRegenerate?(): void;
  onSave?(changes: PackChange[]): Promise<boolean>;
}) {
  const copy = pack?.assets.find(({ slot }) => slot === "social_copy");
  const title = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLParagraphElement>(null);
  const [selected, setSelected] = useState<{ packId: string; text: string }>();
  const [picture, setPicture] = useState<Picture>();
  const [notice, setNotice] = useState("");
  const link = safeLink(pack?.link.targetUrl);

  useEffect(() => {
    if (snapshot || !pack?.id) return;
    const trackSelection = () => {
      const selection = window.getSelection();
      const text = selection?.toString();
      const within = (element: HTMLElement | null) => element?.contains(selection?.anchorNode ?? null) && element.contains(selection?.focusNode ?? null);
      if (text?.trim() && (within(title.current) && copy?.copyTitle?.includes(text) || within(body.current) && copy?.copyBody?.includes(text))) {
        setSelected({ packId: pack.id, text });
      } else setSelected(undefined);
    };
    document.addEventListener("selectionchange", trackSelection);
    return () => document.removeEventListener("selectionchange", trackSelection);
  }, [copy?.copyBody, copy?.copyTitle, pack?.id, snapshot]);

  async function copyLink() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setNotice("试聊链接已复制");
    } catch {
      setNotice("剪贴板不可用，可打开链接后复制地址");
    }
  }

  if (!pack) return (
    <div className="ops-canvas ops-canvas-empty" data-testid="pack-canvas" aria-busy={running}>
      <div className="ops-slides"><Slide position={1} onOpen={setPicture} /><Slide position={2} onOpen={setPicture} /></div>
      <p className="ops-canvas-hint">{running ? "Pi 正在制作双图…" : "选一集，制作海报和角色试聊截图。"}</p>
    </div>
  );

  const [meme, dialogue] = imageAssets(pack);
  const selection = selected?.packId === pack.id ? selected.text : undefined;
  const busy = running || Boolean(working);

  return (
    <div className="ops-studio-workspace">
      <div className="ops-canvas" data-testid="pack-canvas">
        <div className="ops-pack-heading">
          <div><p>{packName(pack)} · {channelLabels[pack.link.channel]} · {styleLabels[pack.visualStyle]}</p><h2>{pack.title}</h2></div>
          <PackBadge status={pack.status} />
        </div>
        <div className="ops-slides"><Slide asset={meme} position={1} onOpen={setPicture} /><Slide asset={dialogue} position={2} onOpen={setPicture} /></div>
        {picture && <PosterLightbox picture={picture} onClose={() => setPicture(undefined)} />}
        {!snapshot && (
          <section className="ops-refine" aria-label="海报精修">
            <h3 className="ops-section-label">局部精修</h3>
            <div>
              {usesBase(pack.visualStyle) ? <form key={pack.id} onSubmit={event=>{
                event.preventDefault();
                const title = String(new FormData(event.currentTarget).get("title")).trim();
                if (title) onEdit?.("排版 " + title);
              }}>
                <input name="title" aria-label="海报标题" defaultValue={pack.title} maxLength={20} required disabled={busy}/>
                <button className="ops-button ops-secondary" disabled={busy}>仅重新排版 · 不生图</button>
              </form> : refinements.map(({ id, icon: Icon, label, instruction }) => (
                <button key={id} type="button" className="ops-button ops-secondary" data-testid={`edit-${id}`} disabled={busy || !meme}
                  onClick={() => onEdit?.(instruction)}><Icon width={14} height={14} />{label}</button>
              ))}
              <button type="button" className="ops-button ops-alt-button" data-testid="regenerate-current"
                disabled={busy} onClick={() => onRegenerate?.()}>
                <RefreshDouble width={14} height={14} />用当前模型重出
              </button>
            </div>
          </section>
        )}
        {(copy || link) && (
          <section className="ops-copy">
            {copy && <>
              <h3 className="ops-section-label">发布文案</h3>
              <strong ref={title}>{copy.copyTitle}</strong>
              <p className="ops-copy-text" ref={body}>{copy.copyBody}</p>
            </>}
            {selection && (
              <button className="ops-selection-action" type="button" onPointerDown={(event) => event.preventDefault()}
                onClick={() => onPolish?.(selection)} disabled={busy}>
                <Sparks width={14} height={14} />润色所选文案
              </button>
            )}
            {link && (
              <div className="ops-link-row">
                <LinkIcon width={15} height={15} aria-hidden="true" />
                <a href={link} title={link} target="_blank" rel="noreferrer">打开角色试聊 <OpenNewWindow width={12} height={12} /></a>
                <button type="button" className="ops-button ops-secondary ops-small-button" data-testid="copy-link" onClick={copyLink}>复制链接</button>
              </div>
            )}
            {notice && <p className="ops-canvas-notice" role="status">{notice}</p>}
          </section>
        )}
      </div>
      <div className="ops-studio-footer"><PackActions pack={pack} busy={busy} onSave={snapshot ? undefined : onSave} /></div>
    </div>
  );
}
