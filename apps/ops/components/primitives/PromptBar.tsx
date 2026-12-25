"use client";

import { ArrowUp, AtSign, MediaImage, NavArrowDown, Square, Xmark } from "iconoir-react";
import { useEffect, useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from "react";
import { ModelPicker, type Models } from "./ModelPicker";
import type { Channel, Episode, Mode } from "@/src/contracts/ops-types";
import { channelLabels, commands } from "../site/ops-data";

type Subject = Pick<Episode, "workSlug" | "chapterSlug" | "characterSlug" | "characterName" | "episode">;
const maxAttachments = 4;

async function readBase64(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

export function PromptBar({
  mode, value, episodes, episode, subject, attachments, episodesWarning, episodesLoading, channel, models,
  busy, disabled, focusKey, onChange, onEpisode, onAttachments, onUploading, onChannel, onSend, onStop, onDetach,
}: {
  mode: Mode; value: string; episodes: Episode[]; episode?: Episode; subject?: Subject; attachments: string[];
  episodesWarning?: string; episodesLoading?: boolean; channel: Channel; models: Models;
  busy: boolean; disabled: boolean; focusKey: number;
  onChange(value: string): void; onEpisode(episode: Episode): void; onAttachments(ids: string[]): void;
  onUploading?(uploading: boolean): void; onChannel(channel: Channel): void;
  onSend(value: string): void; onStop(): void; onDetach(): void;
}) {
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const lastFocus = useRef(0);
  const listId = useId();
  const [cursor, setCursor] = useState<number | null>(null);
  const [index, setIndex] = useState(0);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState<string>();
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState("");
  const [dragging, setDragging] = useState(false);

  const fullCursor = cursor ?? value.length;
  const left = value.slice(0, fullCursor);
  const mention = /(?:^|\s)@([^@\n/]*)$/.exec(left);
  const command = /^\/[a-z]*$/i.test(left) ? left.toLowerCase() : null;
  const query = mention?.[1]?.trim().toLowerCase() ?? "";
  const mentionOptions = mention ? episodes.filter((item) => {
    const terms = `${item.workTitle} ${item.workSlug} 第${item.episode}集 ${item.characterName}`.toLowerCase();
    return terms.includes(query);
  }).slice(0, 6) : [];
  const commandOptions = command ? commands.filter(({ token }) => token.startsWith(command)) : [];
  const options = mention ? mentionOptions.length : commandOptions.length;
  const menuOpen = focused && (mention || command) && dismissed !== left;
  const active = Math.min(index, Math.max(0, options - 1));
  const production = mode === "studio" || mode === "morning";
  const locked = busy || disabled || uploading;

  function focus(end?: number) {
    requestAnimationFrame(() => {
      input.current?.focus();
      if (end !== undefined) input.current?.setSelectionRange(end, end);
    });
  }

  useEffect(() => {
    if (lastFocus.current === focusKey) return;
    lastFocus.current = focusKey;
    if (focusKey > 0) {
      const area = input.current;
      area?.focus();
      if (area) area.setSelectionRange(area.value.length, area.value.length);
    }
  }, [focusKey]);

  async function uploadFiles(files: File[]) {
    if (!production || locked || !files.length) return;
    const remaining = maxAttachments - attachments.length;
    if (remaining <= 0) {
      setUploadError(`最多附带 ${maxAttachments} 张参考图`);
      return;
    }
    const candidates = files.filter((file) => /^image\/(png|jpeg|webp)$/i.test(file.type)).slice(0, remaining);
    if (!candidates.length) {
      setUploadError("仅支持 PNG、JPEG 或 WebP 图片");
      return;
    }
    setUploading(true);
    onUploading?.(true);
    setUploadError("");
    const added: string[] = [];
    try {
      for (const file of candidates) {
        if (file.size > 6 * 1024 * 1024) throw new Error("单张图片不能超过 6 MB");
        const data = await readBase64(file);
        const body = subject
          ? {
              workSlug: subject.workSlug, chapterSlug: subject.chapterSlug, characterSlug: subject.characterSlug,
              kind: "frame", label: `${subject.characterName} · 第${subject.episode}集`, data,
            }
          : { data };
        const response = await fetch("/api/references", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        const payload = await response.json().catch(() => ({}));
        if (!response.ok || typeof payload.id !== "string") {
          throw new Error(typeof payload.error === "string" ? payload.error : "图片上传失败");
        }
        added.push(payload.id);
      }
      if (added.length) onAttachments([...attachments, ...added].slice(0, maxAttachments));
    } catch (error) {
      setUploadError(error instanceof Error ? error.message : "图片上传失败");
    } finally {
      setUploading(false);
      onUploading?.(false);
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    if (!production) return;
    const images = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
      .map((item) => item.getAsFile())
      .filter((file): file is File => Boolean(file));
    if (!images.length) return;
    event.preventDefault();
    void uploadFiles(images);
  }

  function handleDrop(event: DragEvent<HTMLDivElement>) {
    event.preventDefault();
    setDragging(false);
    if (!production) return;
    const files = Array.from(event.dataTransfer.files);
    if (files.length) void uploadFiles(files);
  }

  function pick(position: number) {
    if (mention) {
      const item = mentionOptions[position];
      if (!item) return;
      const start = left.lastIndexOf("@");
      const insert = `@${item.workTitle} 第${item.episode}集 `;
      onChange(`${value.slice(0, start)}${insert}${value.slice(fullCursor)}`);
      setCursor(start + insert.length);
      setDismissed(left.slice(0, start) + insert);
      if (production) onEpisode(item);
      focus(start + insert.length);
    } else {
      const selected = commandOptions[position];
      if (!selected) return;
      const insert = `${selected.token} `;
      onChange(`${insert}${value.slice(fullCursor)}`);
      setCursor(insert.length);
      focus(insert.length);
    }
  }

  function keyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (menuOpen && event.key === "Escape") {
      setDismissed(left);
      return;
    }
    if (menuOpen && options && ["ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      setIndex((active + (event.key === "ArrowDown" ? 1 : options - 1)) % options);
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (menuOpen && options && !event.metaKey && !event.ctrlKey) pick(active);
    else if (!locked && models.selection && value.trim()) onSend(value);
  }

  function insertMention() {
    const right = value.slice(fullCursor);
    const prefix = left && !/\s$/.test(left) ? `${left} ` : left;
    const next = `${prefix}@${right}`;
    onChange(next);
    setCursor(prefix.length + 1);
    setDismissed(undefined);
    setIndex(0);
    focus(prefix.length + 1);
  }

  return (
    <div className="ops-prompt-wrap" data-testid="chat-composer"
      onDragOver={(event) => { if (production) { event.preventDefault(); setDragging(true); } }}
      onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); }}
      onDrop={handleDrop}>
      {menuOpen && (options > 0 || mention) && (
        <div id={listId} className="ops-completion" role="listbox" aria-label={mention ? "剧集建议" : "指令建议"}>
          {options === 0 && (
            <p>
              {mention && episodes.length === 0
                ? episodesLoading
                  ? "正在读取可用剧集…"
                  : episodesWarning
                    ? `暂无可选剧集（${episodesWarning}）`
                    : "暂无可选剧集，请检查内容服务或稍后刷新"
                : "没有匹配的剧集"}
            </p>
          )}
          {mention ? mentionOptions.map((item, position) => (
            <button id={`${listId}-${position}`} role="option" aria-selected={position === active} type="button"
              key={`${item.workSlug}:${item.chapterSlug}`} onPointerDown={(event) => event.preventDefault()} onClick={() => pick(position)}>
              <AtSign width={15} height={15} /> <span>{item.workTitle}</span><small>第 {item.episode} 集 · {item.characterName}</small>
            </button>
          )) : commandOptions.map((item, position) => (
            <button id={`${listId}-${position}`} role="option" aria-selected={position === active} type="button"
              key={item.token} onPointerDown={(event) => event.preventDefault()} onClick={() => pick(position)}>
              <code>{item.token}</code><span>{item.label}</span>
            </button>
          ))}
        </div>
      )}
      <div className={`ops-prompt${dragging ? " is-dragging" : ""}`}>
        {production && (episode || attachments.length > 0) && (
          <div className="ops-prompt-chips">
            {episode && (
              <div className="ops-prompt-context">
                <AtSign width={13} height={13} aria-hidden="true" /> <span>{episode.workTitle} · 第 {episode.episode} 集</span>
                <button type="button" aria-label="移除剧集上下文" title="移除剧集上下文" onClick={onDetach}><Xmark width={13} height={13} /></button>
              </div>
            )}
            {attachments.map((id, pos) => (
              <div key={id} className="ops-attachment-chip" data-testid="attached-image">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/media/${id}`} alt={`参考图 ${pos + 1}`} />
                <button type="button" aria-label={`移除参考图 ${pos + 1}`} title="移除图片" disabled={locked}
                  onClick={() => onAttachments(attachments.filter((item) => item !== id))}>
                  <Xmark width={11} height={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {uploadError && <p className="ops-upload-error" role="alert">{uploadError}</p>}
        <textarea ref={input} aria-label="给 Pi 发送指令" data-testid="prompt-input" value={value} rows={2} maxLength={4_000}
          aria-controls={menuOpen && (options > 0 || mention) ? listId : undefined}
          aria-activedescendant={menuOpen && options > 0 ? `${listId}-${active}` : undefined}
          placeholder={mode === "gallery" ? "查找海报、登记发布链接或归档…" : mode === "insights" ? "想复盘哪部作品或哪个渠道？" : "描述想要的海报画面，可粘贴或附上参考图，输入 @ 关联剧集…"}
          onChange={(event) => { onChange(event.target.value); setCursor(event.target.selectionStart); setIndex(0); setDismissed(undefined); }}
          onPaste={handlePaste}
          onFocus={() => setFocused(true)} onBlur={() => setFocused(false)}
          onSelect={(event) => setCursor(event.currentTarget.selectionStart)} onKeyDown={keyDown} />
        <div className="ops-prompt-toolbar">
          <div className="ops-prompt-tools">
            <ModelPicker models={models} busy={locked} />
            <div className="ops-prompt-controls">
              {production && (
                <>
                  <input ref={fileInput} type="file" hidden multiple accept="image/png,image/jpeg,image/webp"
                    data-testid="attach-image-input" aria-label="上传参考图"
                    onChange={(event) => {
                      const list = event.target.files ? Array.from(event.target.files) : [];
                      if (list.length) void uploadFiles(list);
                      event.target.value = "";
                    }} />
                  <button type="button" className="ops-attach-button" data-testid="attach-image"
                    disabled={locked || attachments.length >= maxAttachments}
                    title={attachments.length >= maxAttachments ? `最多附带 ${maxAttachments} 张图片` : "附上参考图（支持粘贴或拖拽）"}
                    onClick={() => fileInput.current?.click()}>
                    <MediaImage width={14} height={14} aria-hidden="true" />
                    <span>{uploading ? "上传中…" : attachments.length ? `图片 ${attachments.length}/${maxAttachments}` : "附图片"}</span>
                  </button>
                  <label className="ops-channel">
                    <select aria-label="投递渠道" value={channel} onChange={(event) => onChannel(event.target.value as Channel)}>
                      {Object.entries(channelLabels).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
                    </select>
                    <NavArrowDown width={12} height={12} aria-hidden="true" />
                  </label>
                </>
              )}
              <button type="button" className="ops-icon-button ops-shortcut" onClick={insertMention} title="关联剧集 (@)" aria-label="选择剧集">
                <AtSign width={15} height={15} />
              </button>
            </div>
          </div>
          {busy ? (
            <button type="button" className="ops-send" aria-label="停止生成" title="停止生成" onClick={onStop}><Square width={16} height={16} /></button>
          ) : (
            <button type="button" className="ops-send" aria-label="发送指令" data-testid="prompt-send" title="发送指令 (Enter)" disabled={locked || !models.selection || !value.trim()}
              onClick={() => onSend(value)}><ArrowUp width={17} height={17} /></button>
          )}
        </div>
      </div>
    </div>
  );
}
