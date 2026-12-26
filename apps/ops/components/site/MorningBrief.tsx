import { Newsroom } from "./Newsroom";
import { HarnessDesk } from "./HarnessDesk";
import type { ReactNode } from "react";
import { ArrowRight, Calendar, GraphUp, MediaImage, ViewGrid } from "iconoir-react";
import type { Brief, Episode, Pack } from "@/src/contracts/ops-types";
import { formatNumber, formatRate, sameDayInShanghai, summarize } from "./ops-data";

export function MorningBrief({ brief, packs, modelLabel, onEpisode, onGallery, onInsights, batch, discovery }: {
  brief?: Brief; packs: Pack[]; modelLabel: string; onEpisode(episode: Episode): void; onGallery(): void; onInsights(): void;
  batch?: ReactNode; discovery?: ReactNode;
}) {
  const today = new Date();
  const yesterday = new Date(today.getTime() - 86_400_000);
  const episodes = brief?.episodes ?? [];
  const released = brief?.newReleases;
  const isNewRelease = (episode: Episode) => Boolean(released?.some((item) => item.workSlug === episode.workSlug && item.chapterSlug === episode.chapterSlug));
  const newEpisodes = released ? episodes.filter(isNewRelease) : episodes.filter(({ airedAt }) => airedAt && sameDayInShanghai(airedAt, today));
  const airedDatesKnown = episodes.length > 0 && episodes.every(({ airedAt }) => Boolean(airedAt));
  const datesKnown = Boolean(released) || newEpisodes.length > 0 || airedDatesKnown;
  const recommended = [...episodes].sort((a, b) => Number(isNewRelease(b)) - Number(isNewRelease(a)) || (Date.parse(b.airedAt ?? "") || 0) - (Date.parse(a.airedAt ?? "") || 0));
  const published = packs.filter((pack) => pack.publishedAt && sameDayInShanghai(pack.publishedAt, yesterday));
  const { totals, reported } = summarize(published);
  const drafts = packs.filter(({ status }) => status === "DRAFT").length;
  const dateLabel = new Intl.DateTimeFormat("zh-CN", { timeZone: "Asia/Shanghai", month: "long", day: "numeric", weekday: "long" }).format(today);


  return (
    <div className="ops-morning">
      <div className="ops-morning-heading">
        <div className="ops-morning-meta">
          <p className="ops-date"><Calendar width={14} height={14} />{dateLabel} <span>·</span> 上海</p>
          <span className="ops-brief-model" title={modelLabel} aria-label={`创作模型 ${modelLabel}`}>
            <span>{modelLabel}</span>
          </span>
        </div>
        <h1>今日运营</h1>
      </div>
      {batch}
      <Newsroom/>
      <HarnessDesk compact />
      <p><a href="/companions">核对伴随角色与最近三集的对话入口 →</a></p>
      <div className="ops-brief-grid">
        <div className="ops-kpi"><span>昨日发布 · 首轮试聊</span><strong>{reported ? formatNumber(totals.guestTurn1Users) : "—"}{reported > 0 && <small> 人</small>}</strong>
          <p>{reported ? `开聊率 ${formatRate(totals.guestTurn1Users, totals.clicks)}` : brief ? "暂无归因回执" : "正在读取简报"}</p></div>
        <div className="ops-kpi"><span>{released ? "今日新入库剧集" : "今日播出剧集"}</span><strong>{brief && datesKnown ? formatNumber(newEpisodes.length) : "—"}{brief && datesKnown && <small> 集</small>}</strong>
          <p>{newEpisodes.length ? newEpisodes.map(({ workTitle }) => workTitle).join(" · ") : datesKnown ? "可从近期周更中选题" : "暂无今日播出数据"}</p></div>
        <div className="ops-kpi"><span>画廊图文包</span><strong>{brief ? formatNumber(packs.length) : "—"}{brief && <small> 套</small>}</strong>
          <p>{drafts ? `${drafts} 套草稿` : "可从画廊继续创作"}</p></div>
      </div>
      {reported > 0 && (
        <div className="ops-brief-funnel" aria-label="昨日发布图文累计转化">
          <span>昨日发布 · {reported}/{published.length} 包已回流</span>
          <div>{[["点击", totals.clicks], ["开聊", totals.guestTurn1Users], ["两轮", totals.guestTurn2Users], ["两轮后认领", totals.registeredUsers]].map(([stage, value], i) =>
            <span key={stage}>{i > 0 && <ArrowRight width={12} height={12} aria-hidden="true" />}{stage} <b>{formatNumber(Number(value))}</b></span>
          )}</div>
        </div>
      )}
      {discovery}
      <section className="ops-brief-list" aria-label="出图文包">
        <h2>{newEpisodes.length ? "今日选题与近期剧集" : "近期剧集"}</h2>
        {recommended.length ? recommended.slice(0, 6).map((episode) => (
          <button type="button" className="ops-suggestion ops-episode" data-testid="brief-episode" onClick={() => onEpisode(episode)}
            key={`${episode.workSlug}:${episode.chapterSlug}`}>
            <span className="ops-suggestion-icon" data-tone="blue"><MediaImage width={17} height={17} /></span>
            <span className="ops-suggestion-text"><strong>{episode.workTitle} · 第 {episode.episode} 集</strong>
              <small>{episode.hook || episode.question || `与${episode.characterName}开启试聊`}</small></span>
            {isNewRelease(episode) && <span className="ops-tag" data-tone="green">新入库</span>}<code className="ops-suggestion-code">/pack</code><ArrowRight width={16} height={16} className="ops-suggestion-arrow" />
          </button>
        )) : <p className="ops-list-empty">{brief ? "内容源暂无近期剧集。" : "正在读取近期剧集…"}</p>}
      </section>
      <div className="ops-brief-commands">
        <button type="button" className="ops-suggestion" onClick={onGallery}>
          <span className="ops-suggestion-icon" data-tone="purple"><ViewGrid width={17} height={17} /></span>
          <span className="ops-suggestion-text"><strong>打开视觉画廊</strong></span>
          <code className="ops-suggestion-code">/gallery</code><ArrowRight width={16} height={16} className="ops-suggestion-arrow" />
        </button>
        <button type="button" className="ops-suggestion" onClick={onInsights}>
          <span className="ops-suggestion-icon" data-tone="orange"><GraphUp width={17} height={17} /></span>
          <span className="ops-suggestion-text"><strong>复盘进站试聊数据</strong></span>
          <code className="ops-suggestion-code">/funnel</code><ArrowRight width={16} height={16} className="ops-suggestion-arrow" />
        </button>
      </div>
    </div>
  );
}
