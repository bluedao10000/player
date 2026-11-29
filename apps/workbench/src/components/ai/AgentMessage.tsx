import { useMemo } from "react";
import type { ReactNode } from "react";
import type { ThinkingStep } from "./ThinkingState";
import type { StreamToken } from "./StreamingText";
import {
  ArtifactSequence,
  type SequenceSegment,
} from "../compose/ArtifactSequence";

export type AgentMessagePhase = "thinking" | "streaming" | "revealing" | "done";

export type AgentMessageProps = {
  /** 思考过程（可省略，省略则直接 streaming） */
  thinkingSteps?: ThinkingStep[];
  thinkingDurations?: number[];
  /** 流式回答 tokens */
  tokens?: StreamToken[];
  /** 文字落定后依次揭示的 artifact（fade-up 450ms，逐项 stagger 160ms） */
  artifacts?: ReactNode[];
  followUps?: string[];
  onFollowUp?: (text: string) => void;
  /** 思考结束到开始说话之间的节拍（Reply 模式） */
  beat?: number;
  active?: boolean;
  /** 完整编排结束（含 artifact 揭示）后触发一次 */
  onDone?: () => void;
  /** 测试用：强制阶段 */
  forcePhase?: AgentMessagePhase;
  /** 测试用：streaming 阶段直接揭示的 token 数 */
  revealCount?: number;
  className?: string;
};

/**
 * AgentMessage —— AI 消息编排容器，ArtifactSequence 的消费者。
 * 把 thinking/streaming/artifact/follow-up 映射为段落序列，
 * 由 ArtifactSequence 统一执行 Beautiful UI 的 Reply 节奏。
 */
export function AgentMessage({
  thinkingSteps,
  thinkingDurations,
  tokens = [],
  artifacts = [],
  followUps,
  onFollowUp,
  beat = 500,
  active = true,
  onDone,
  forcePhase,
  revealCount,
  className,
}: AgentMessageProps) {
  const segments = useMemo<SequenceSegment[]>(() => {
    const list: SequenceSegment[] = [];
    if (thinkingSteps?.length) {
      list.push({
        kind: "thinking",
        steps: thinkingSteps,
        durations: thinkingDurations,
        settledTitle: "思考完成",
      });
    }
    if (tokens.length > 0) list.push({ kind: "text", tokens });
    for (const node of artifacts) list.push({ kind: "artifact", node });
    if (followUps?.length) {
      list.push({ kind: "followUps", items: followUps, onPick: onFollowUp });
    }
    return list;
  }, [thinkingSteps, thinkingDurations, tokens, artifacts, followUps, onFollowUp]);

  const forceProgress = useMemo(() => {
    if (!forcePhase) return undefined;
    const kinds = segments.map((s) => s.kind);
    switch (forcePhase) {
      case "thinking":
        return kinds.indexOf("thinking");
      case "streaming":
        return kinds.indexOf("text");
      case "revealing": {
        const lastArtifact = kinds.lastIndexOf("artifact");
        return lastArtifact >= 0 ? lastArtifact : kinds.indexOf("text");
      }
      case "done":
        return segments.length - 1;
    }
  }, [forcePhase, segments]);

  return (
    <ArtifactSequence
      segments={segments}
      beat={beat}
      active={active}
      onDone={onDone}
      forceProgress={forceProgress}
      revealCount={revealCount}
      className={className}
    />
  );
}
