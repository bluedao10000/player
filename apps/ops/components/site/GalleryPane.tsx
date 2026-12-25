"use client";

import { ArrowUpRight, MediaImage, TableRows, ViewGrid } from "iconoir-react";
import { useState } from "react";
import { styleLabels, type Channel, type Pack } from "@/src/contracts/ops-types";
import { RecordsTable } from "@/components/primitives/RecordsTable";
import { channelLabels, formatNumber, formatRate, imageAssets, mediaPath, packName, galleryModelLabel } from "./ops-data";
import { PackBadge } from "./PackActions";

function PosterCard({ pack, selected, onSelect }: { pack: Pack; selected: boolean; onSelect(): void }) {
  const url = mediaPath(imageAssets(pack)[0]?.mediaUrl);
  const [failed, setFailed] = useState<string>();
  return (
    <button type="button" className="ops-poster-card" data-testid="gallery-card" aria-pressed={selected} onClick={onSelect}>
      <div className="ops-poster-image">
        {url && failed !== url ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={url} alt="" loading="lazy" decoding="async" onError={() => setFailed(url)} />
        ) : <MediaImage width={27} height={27} />}
        <div className="ops-poster-badges">
          <span className="ops-poster-model" title={pack.selectedModel}><i className={`ops-model-dot ${pack.selectedProvider}`} />{galleryModelLabel(pack)}</span>
          <PackBadge status={pack.status} />
        </div>
      </div>
      <div className="ops-poster-meta">
        <p>{packName(pack)}</p>
        <strong>{pack.title}<ArrowUpRight width={14} height={14} aria-hidden="true" /></strong>
        <small title={pack.selectedModel}>{styleLabels[pack.visualStyle]} · {channelLabels[pack.link.channel]}</small>
        <span className="ops-poster-rate" data-reported={Boolean(pack.link.syncedAt)}>
          开聊率 <b>{pack.link.syncedAt ? formatRate(pack.link.guestTurn1Users, pack.link.clicks) : "—"}</b>
          {pack.link.syncedAt && <small>{formatNumber(pack.link.clicks)} 次进站</small>}
        </span>
      </div>
    </button>
  );
}

export function GalleryPane({ packs, selected, searched, pending, onSelect, onReset }: {
  packs: Pack[]; selected?: string; searched: boolean; pending: boolean;
  onSelect(pack: Pack): void; onReset(): void;
}) {
  const [view, setView] = useState<"grid" | "table">("grid");
  const [channel, setChannel] = useState<Channel>();
  const visible = channel ? packs.filter((item) => item.link.channel === channel) : packs;
  return (
    <div className="ops-gallery">
      <div className="ops-gallery-toolbar">
        <div className="ops-gallery-heading"><h1>{searched ? "查询结果" : "海报合集"}</h1><span>{visible.length} 套</span>
          {searched && <button type="button" className="ops-text-button" onClick={() => { setChannel(undefined); onReset(); }}>查看全部</button>}
        </div>
        <div className="ops-view-toggle" role="group" aria-label="画廊视图">
          <button type="button" data-testid="gallery-view-grid" aria-pressed={view === "grid"} aria-label="海报视图" title="海报视图" onClick={() => setView("grid")}><ViewGrid width={16} height={16} /></button>
          <button type="button" data-testid="gallery-view-table" aria-pressed={view === "table"} aria-label="紧凑列表" title="紧凑列表" onClick={() => setView("table")}><TableRows width={16} height={16} /></button>
        </div>
      </div>
      <div className="ops-gallery-filters" role="group" aria-label="渠道筛选">
        <button type="button" aria-pressed={!channel} onClick={() => setChannel(undefined)}>全部渠道</button>
        {(Object.keys(channelLabels) as Channel[]).map((id) => <button type="button" key={id} aria-pressed={channel === id}
          onClick={() => setChannel(id)}>{channelLabels[id]}</button>)}
      </div>
      {view === "grid" && (
        <div className="ops-gallery-scroll" data-testid="gallery-grid">
          {visible.length > 0 && <div className="ops-gallery-grid">
            {visible.map((pack) => <PosterCard key={pack.id} pack={pack} selected={selected === pack.id} onSelect={() => onSelect(pack)} />)}
          </div>}
          {!visible.length && <GalleryEmpty pending={pending} filtered={searched || Boolean(channel)} />}
        </div>
      )}
      {view === "table" && (visible.length > 0
        ? <RecordsTable packs={visible} selected={selected} onSelect={onSelect} />
        : <div className="ops-gallery-scroll" data-testid="gallery-table"><GalleryEmpty pending={pending} filtered={searched || Boolean(channel)} /></div>)}
    </div>
  );
}

function GalleryEmpty({ pending, filtered }: { pending: boolean; filtered: boolean }) {
  return (
    <div className="ops-empty" role="status"><MediaImage width={26} height={26} />
      <h2>{pending ? "正在读取画廊…" : filtered ? "没有匹配的图文包" : "画廊暂无作品"}</h2>
      {!pending && <p>{filtered ? "可以调整渠道或让 Pi 重新查询。" : "创建第一套海报后，即可在这里查看。"}</p>}
    </div>
  );
}
