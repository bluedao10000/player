import { useEffect, useState } from "react";
import { PromptBar } from "@/components/ai/PromptBar";
import { SLASH_COMMANDS } from "../agent/scripts";
import { fetchWorks } from "../data/api";
import { isMockApi } from "../data/client";
import { WORKS } from "../data/fixtures";
import { useWorkbench } from "../context/WorkbenchContext";
import type { WorkKnowledgeSummary } from "../types";

/** 全局 PromptBar（规格书 §2.3）：@ 引用作品、/ 快捷命令、模型信息。 */
export function GlobalPromptBar() {
  const { sendIntent, playingId, stopPlaying } = useWorkbench();
  const [works, setWorks] = useState<WorkKnowledgeSummary[]>(isMockApi ? WORKS : []);

  // real 模式：@ 引用源取自真实作品库（最近更新的前 12 条）
  useEffect(() => {
    if (!isMockApi) {
      fetchWorks({ pageSize: 12, sort: "updated", processed: true })
        .then((r) => setWorks(r.rows))
        .catch(() => undefined);
    }
  }, []);

  return (
    <div className="wb-prompt">
      <div className="wb-prompt-inner">
        <PromptBar
          sources={works.slice(0, 12).map((w) => ({
            id: w.work_id,
            label: w.title,
            kind: "doc" as const,
          }))}
          commands={SLASH_COMMANDS.map((c) => ({
            id: c.name,
            label: `/${c.name}`,
            hint: c.description,
            template: c.intent,
          }))}
          models={[{ id: "folio-agent", label: "Folio Agent", tag: "K3" }]}
          defaultModel="folio-agent"
          placeholder="询问全库数据、分析知识覆盖、制定补全计划…  @ 引用作品，/ 快捷命令"
          submitting={playingId != null}
          onSubmit={(text) => {
            if (playingId) {
              stopPlaying();
              return;
            }
            sendIntent(text);
          }}
        />
      </div>
    </div>
  );
}
