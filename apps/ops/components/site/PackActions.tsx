"use client";

import { Archive, Check, Download, Link as LinkIcon, OpenNewWindow } from "iconoir-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Pack, PackChange } from "@/src/contracts/ops-types";
import { exportPack } from "./export-pack";
import { imageAssets, mediaPath, packLabels, packTones, postLink } from "./ops-data";

export function PackBadge({ status }: { status: Pack["status"] }) {
  return <span className="ops-tag" data-tone={packTones[status]}>{packLabels[status]}</span>;
}

export function PackActions({ pack, busy = false, archive = false, onSave }: {
  pack: Pack; busy?: boolean; archive?: boolean; onSave?(changes: PackChange[]): Promise<boolean>;
}) {
  const [url, setUrl] = useState("");
  const [issue, setIssue] = useState("");
  const [notice, setNotice] = useState("");
  const [exporting, setExporting] = useState(false);
  const exportRequest = useRef<AbortController | null>(null);
  const readyToExport = imageAssets(pack).every((asset) => Boolean(mediaPath(asset?.mediaUrl)));
  const canPublish = pack.status === "DRAFT" || pack.status === "APPROVED";
  const publishedLink = postLink(pack.link.externalPostUrl);

  useEffect(() => () => exportRequest.current?.abort(), []);

  async function save(status: PackChange["status"], externalPostUrl?: string) {
    if (!onSave || busy) return;
    setIssue("");
    setNotice("");
    try {
      if (await onSave([{ packId: pack.id, version: pack.version, status, externalPostUrl }])) {
        setNotice(status === "PUBLISHED" ? "发布链接已登记" : packLabels[status]);
        if (status === "PUBLISHED") setUrl("");
      }
    } catch (error) {
      setIssue(error instanceof Error ? error.message : "无法保存图文包");
    }
  }

  function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const link = postLink(url.trim());
    if (!link) {
      setIssue("请输入有效的帖子链接");
      return;
    }
    void save("PUBLISHED", link);
  }

  async function download() {
    if (exportRequest.current) return;
    const request = new AbortController();
    exportRequest.current = request;
    setExporting(true);
    setIssue("");
    setNotice("");
    try {
      await exportPack(pack, request.signal);
      if (!request.signal.aborted) setNotice("图文包已下载");
    } catch (error) {
      if (!request.signal.aborted) setIssue(error instanceof Error ? error.message : "导出失败，请重试");
    } finally {
      exportRequest.current = null;
      if (!request.signal.aborted) setExporting(false);
    }
  }

  return (
    <div className="ops-pack-actions">
      <div className="ops-canvas-actions">
        <button type="button" className="ops-button ops-primary" data-testid="draft-export" disabled={!readyToExport || exporting} onClick={download}>
          <Download width={15} height={15} /><span>{exporting ? "正在导出…" : "导出双图 ZIP"}</span>
        </button>
        {onSave && pack.status === "DRAFT" && (
          <button type="button" className="ops-button ops-secondary" data-testid="finalize-pack" disabled={busy} onClick={() => void save("APPROVED")}>
            <Check width={15} height={15} />定稿
          </button>
        )}
        {onSave && archive && pack.status !== "RETURNED" && pack.status !== "ARCHIVED" && (
          <button type="button" className="ops-button ops-secondary" disabled={busy} onClick={() => void save("ARCHIVED")}>
            <Archive width={15} height={15} />归档
          </button>
        )}
      </div>
      {onSave && canPublish && (
        <form className="ops-publish" onSubmit={publish}>
          <label>
            <LinkIcon width={15} height={15} aria-hidden="true" />
            <input type="url" aria-label="帖子链接" data-testid="publish-url" placeholder="粘贴已发布的帖子链接"
              maxLength={2000} value={url} onChange={(event) => { setUrl(event.target.value); setIssue(""); }} required />
          </label>
          <button type="submit" className="ops-button ops-secondary" data-testid="publish-pack" disabled={busy || !url.trim()}>登记发布</button>
        </form>
      )}
      {publishedLink && (
        <a className="ops-published-link" href={publishedLink} target="_blank" rel="noreferrer">
          <OpenNewWindow width={14} height={14} />打开已发布帖子
        </a>
      )}
      {issue && <p className="ops-canvas-notice" role="alert">{issue}</p>}
      {notice && <p className="ops-canvas-notice" role="status">{notice}</p>}
    </div>
  );
}
