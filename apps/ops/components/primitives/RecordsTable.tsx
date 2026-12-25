import { ArrowUpRight, MediaImage } from "iconoir-react";
import { styleLabels, type Pack } from "@/src/contracts/ops-types";
import { channelLabels, formatRate, imageAssets, mediaPath, packName } from "../site/ops-data";
import { PackBadge } from "../site/PackActions";

export function RecordsTable({ packs, selected, onSelect }: {
  packs: Pack[]; selected?: string; onSelect(pack: Pack): void;
}) {
  return (
    <div className="ops-records" data-testid="gallery-table">
      <div className="ops-records-scroll" tabIndex={0} aria-label="滚动查看图文包">
        <table>
          <thead><tr><th>图文包</th><th>创作模型</th><th>渠道</th><th>首轮开聊率</th><th>状态</th></tr></thead>
          <tbody>
            {packs.map((pack) => {
              const poster = mediaPath(imageAssets(pack)[0]?.mediaUrl);
              return (
                <tr key={pack.id} data-selected={selected === pack.id}>
                  <th scope="row">
                    <button type="button" className="ops-record-title" onClick={() => onSelect(pack)} title={pack.title}>
                      <span className="ops-record-image">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        {poster ? <img src={poster} alt="" loading="lazy" /> : <MediaImage width={16} height={16} />}
                      </span>
                      <span>{pack.title}<small className="ops-cell-note">{packName(pack)}</small></span><ArrowUpRight width={13} height={13} aria-hidden="true" />
                    </button>
                  </th>
                  <td>{pack.selectedModel}<small className="ops-cell-note">{styleLabels[pack.visualStyle]}</small></td>
                  <td>{channelLabels[pack.link.channel]}</td>
                  <td>{pack.link.syncedAt ? formatRate(pack.link.guestTurn1Users, pack.link.clicks) : "—"}</td>
                  <td><PackBadge status={pack.status} /></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
