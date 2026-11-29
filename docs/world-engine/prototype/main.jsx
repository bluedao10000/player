import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  CloudFog,
  Compass,
  ExternalLink,
  Flag,
  Map,
  MapPin,
  Menu,
  Minus,
  Plus,
  RotateCcw,
  RotateCw,
  Scan,
  Sun,
  Users,
  X,
} from "lucide-react";
import b from "../contract/naruto-pilot.json";
import { passages } from "../contract/reader-passages.json";
import { readStory } from "./story.js";
import "./style.css";

const official = "https://www.folio.example",
  work = official + "/work/" + b.metadata.worldSlug;
const covers = new URL("./cover.svg", import.meta.url).href;
const kits = import.meta.glob("../contract/assets/*.json", {
  import: "default",
});
const lists = {
    location: b.locations,
    character: b.characters,
    event: b.events,
  },
  labels = { location: "地点", character: "角色", event: "事件" },
  glyphs = { location: MapPin, character: Users, event: Flag };
const get = (kind, id) =>
  Object.hasOwn(lists, kind) ? lists[kind].find((x) => x.id === id) : null;
const story = readStory(b);
const grade = {
  CANON: "有原作依据",
  DERIVED: "据资料整理",
  INFERRED: "尚属推测",
  CREATIVE: "为探索设计",
};
const url = (page, state, kind, id) =>
  "#/" + [page, state, kind, id].filter(Boolean).join("/");
function useRoute() {
  const [hash, set] = useState(location.hash);
  useEffect(() => {
    const f = () => set(location.hash);
    window.addEventListener("hashchange", f);
    return () => window.removeEventListener("hashchange", f);
  }, []);
  const [p, s, k, id] = hash.slice(2).split("/");
  const snapshot = story(s);
  const category = Object.hasOwn(lists, k) ? k : "location";
  const item = Object.hasOwn(lists, k)
    ? (snapshot.visible[k].find((entry) => entry.id === id) ?? null)
    : null;
  return {
    page: ["discover", "world", "landing"].includes(p) ? p : "landing",
    snapshot,
    category,
    item,
  };
}
function Grade({ kind }) {
  return <span className={"grade " + kind}>{grade[kind]}</span>;
}
function Sources({ item }) {
  return (
    <details key={item.id} className="sources">
      <summary>查看依据与布景说明</summary>
      {item.claims.map((c, i) => (
        <section key={i}>
          <Grade kind={c.kind} />
          <p>{c.text}</p>
          {c.evidenceIds.map((id) => {
            const e = b.evidence.find((a) => a.id === id);
            return (
              e && (
                <small key={id}>
                  {e.url && e.kind === "official" ? (
                    <a href={e.url} target="_blank" rel="noreferrer">
                      官方分集介绍 <ExternalLink size={12} />
                    </a>
                  ) : (
                    e.locator
                  )}
                </small>
              )
            );
          })}
        </section>
      ))}
    </details>
  );
}
function ItemLink({ kind, id, snapshot, children }) {
  const x = snapshot.visible[kind].find((entry) => entry.id === id);
  return x ? (
    <a className="inlineLink" href={url("world", snapshot.state.id, kind, id)}>
      {children || x.label}
      <ChevronRight size={14} />
    </a>
  ) : null;
}
function ReadLink({ href, children }) {
  return (
    <a className="readlink" href={href} target="_blank" rel="noreferrer">
      <BookOpen size={16} />
      {children}
      <ExternalLink size={13} />
    </a>
  );
}
function Detail({ kind, item, snapshot, close }) {
  const { state, visible } = snapshot;
  const loc =
    kind === "location"
      ? item.id
      : kind === "event"
        ? item.locationId
        : state.placements.find((p) => p.characterId === item.id)?.locationId;
  const { event: allowed } = visible;
  const followUps = allowed.filter((event) =>
    event.requiresEventIds.includes(item.id),
  );
  const events = allowed.filter((e) =>
      kind === "character"
        ? e.characterIds.includes(item.id)
        : e.locationId === item.id,
    ),
    relations = b.relationships.filter(
      (r) =>
        (r.from === item.id || r.to === item.id) &&
        r.firstEpisode <= state.episode,
    );
  const link = (type, id) => (
      <ItemLink key={id} kind={type} id={id} snapshot={snapshot} />
    ),
    eplinks = b.episodes.filter((episode) => {
      if (episode.place !== item.sourcePlace || episode.episode > state.episode)
        return false;
      return (
        !episode.anchor ||
        allowed.some(
          (event) =>
            event.episode === episode.episode &&
            event.storyLink.anchor === episode.anchor,
        )
      );
    });
  const row = (title, content) => (
    <div className="infoRow">
      <h3>{title}</h3>
      <div>{content}</div>
    </div>
  );
  const heading = useRef(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
    heading.current?.closest(".detail")?.scrollTo(0, 0);
  }, [item.id, kind]);
  return (
    <aside className="detail" aria-labelledby="detail-title">
      <div className="sheetTop">
        <span>木叶手帖 ／ {labels[kind]}</span>
        <button className="icon" onClick={close} aria-label="关闭手帖">
          <X />
        </button>
      </div>
      <h2 ref={heading} tabIndex="-1" id="detail-title">
        {item.label}
      </h2>
      <p className="intro">{item.summary}</p>
      {kind === "location" && (
        <>
          {row(
            "所属区域",
            item.parentId ? link("location", item.parentId) : "木叶村探索区",
          )}
          {row(
            "此刻可见",
            state.placements.filter((p) => p.locationId === loc).length
              ? state.placements
                  .filter((p) => p.locationId === loc)
                  .map((p) => link("character", p.characterId))
              : "本幕没有角色位置记录。",
          )}
          {row(
            "相关事件",
            events.length
              ? events.map((e) => link("event", e.id))
              : "本地点没有已解锁的事件。",
          )}
          {eplinks.map((e) => (
            <ReadLink
              key={e.episode}
              href={
                work +
                "/chapter/" +
                e.chapterSlug +
                (e.anchor ? "#" + e.anchor : "")
              }
            >
              回到章节 · 第 {e.episode} 集
            </ReadLink>
          ))}
          {row(
            "可前往",
            b.routes
              .filter(
                (r) => r.from === loc || (r.bidirectional && r.to === loc),
              )
              .map((r) => (r.from === loc ? r.to : r.from))
              .filter(
                (id) => get("location", id)?.firstEpisode <= state.episode,
              )
              .map((id) => link("location", id)),
          )}
        </>
      )}
      {kind === "character" && (
        <>
          {row(
            "本幕位置",
            loc ? link("location", loc) : "只收录前情档案，本幕没有位置记录。",
          )}
          {row("故事阶段", state.label)}
          {row(
            "出场事件",
            events.length
              ? events.map((e) => link("event", e.id))
              : "本次演习无出场事件。",
          )}
          {row(
            "角色关系",
            relations.length
              ? relations.map((r) => (
                  <div key={r.id}>
                    {r.claims[0].text}{" "}
                    {link("character", r.from === item.id ? r.to : r.from)}
                  </div>
                ))
              : "此样板未收录关系断言。",
          )}
          <ReadLink href={work + "/character/" + item.sourceSlug}>
            阅读角色档案
          </ReadLink>
        </>
      )}
      {kind === "event" && (
        <>
          {row(
            "故事位置",
            <>
              第 {item.episode} 集 ／ {link("location", loc)}
            </>,
          )}
          {row(
            "参与角色",
            item.characterIds.map((id) => link("character", id)),
          )}
          <ReadLink href={official + item.storyLink.href}>
            {item.storyLink.anchor
              ? "回到章节 · 对应原段"
              : "回到章节 · 无独立段落锚点"}
          </ReadLink>
          {row(
            "前一事件",
            item.requiresEventIds.length
              ? item.requiresEventIds.map((id) => link("event", id))
              : "本次手帖的起点。",
          )}
          {row(
            "后续变化",
            followUps.length
              ? followUps.map((event) => link("event", event.id))
              : "当前故事阶段没有后续事件。",
          )}
          {[...new Set(item.claims.flatMap((c) => c.evidenceIds))].map((id) => {
            const source = b.evidence.find(
              (e) => e.id === id && e.kind === "reader",
            );
            const p =
              source && passages[Number(source.pointer.split("/").pop())];
            return (
              p && (
                <blockquote key={id}>
                  「{p.quote}」
                  <cite>
                    Folio 分集导读，第 {p.episode} 集 · 第{" "}
                    {p.blockKey.split("-").pop()} 段
                  </cite>
                </blockquote>
              )
            );
          })}
        </>
      )}
      <Sources item={item} />
      {loc && (
        <small className="fine">地图、路线和人偶站位均为创作示意。</small>
      )}
    </aside>
  );
}
function Landing() {
  return (
    <>
      <section className="plate">
        <img className="cover" src={covers} alt="原创木叶村风景插画" />
        <div className="plateText">
          <p className="seriestag">
            <span className="seal">木</span>火影忍者 <i /> 2002 TV 版
          </p>
          <h1>木叶村手帖</h1>
          <p className="subtitle">Konohagakure</p>
          <p className="deck">
            沿着村中的小路，去演习场见第七班。
            <br />
            从两枚铃铛开始，读一段同伴的故事。
          </p>
          <div className="actions">
            <a className="primary" href={url("world", b.initialStateId)}>
              <Compass size={18} />
              进入村落
              <ArrowRight size={16} />
            </a>
            <a className="secondary" href={work}>
              浏览作品图文 <ExternalLink size={14} />
            </a>
          </div>
        </div>
        <span className="printnote">木叶风景图　／　原创示意</span>
      </section>
      <section className="under">
        <div className="ledgerTitle">
          <span className="lineicon">
            <Map />
          </span>
          <div>
            <h2>这次去哪里</h2>
            <p>两幕故事，同一处演习场。</p>
          </div>
        </div>
        {["two-bells", "shared-lunch"].map((id) => {
          const event = get("event", id);
          return (
            <a key={id} href={url("world", event.stateId, "event", id)}>
              <span>
                第 {event.episode} 集
                {event.stateId !== b.initialStateId && "　含剧透"}
              </span>
              <strong>{event.label}</strong>
              <ChevronRight />
            </a>
          );
        })}
      </section>
      <footer>
        Folio 时光　/　作品世界手帖{" "}
        <span>地点布局为探索设计，并非官方地图。</span>
      </footer>
    </>
  );
}
function Discover() {
  return (
    <main className="directory">
      <p className="seriestag">
        <Compass size={17} />
        Folio 时光
      </p>
      <h1>发现作品世界</h1>
      <p>选一部作品，走进它的地点，或从一段图文开始。</p>
      <a className="discoveryHero" href={url("landing")}>
        <img src={covers} alt="" />
        <span>可探索的村落</span>
        <strong>火影忍者</strong>
        <small>2002 TV 版 ／ 木叶村手帖</small>
        <b>
          翻开手帖 <ArrowRight size={16} />
        </b>
      </a>
      <h2>也可以从图文读起</h2>
      <div className="otherWorks">
        {[
          ["cowboy-bebop-tv", "星际牛仔", "跟随 Bebop 号的赏金委托。"],
          ["tidepost", "潮汐邮局", "在白帆港，跟着阿澪走到末班渡船。"],
        ].map(([slug, name, desc]) => (
          <a key={slug} href={official + "/work/" + slug}>
            <BookOpen />
            <strong>{name}</strong>
            <span>{desc}</span>
            <ChevronRight />
          </a>
        ))}
      </div>
    </main>
  );
}
function Explore({ snapshot, category, item }) {
  const { state, visible: all, eventIds } = snapshot;
  const places = all.location;
  const host = useRef(null),
    layer = useRef(null),
    engine = useRef(null),
    latest = useRef(),
    returnFocus = useRef(null),
    restoreFocus = useRef(false),
    directoryButton = useRef(null),
    [status, statusSet] = useState("loading"),
    [weather, setWeather] = useState("sun"),
    [refresh, retry] = useState(0),
    [showDir, directory] = useState(false);
  const eventId = category === "event" ? item?.id : undefined;
  const nextEventId = state.eventIds[state.eventIds.indexOf(eventId) + 1];
  const nextEvent = all.event.find((event) => event.id === nextEventId);
  const loc = item
    ? category === "location"
      ? item.id
      : category === "event"
        ? item.locationId
        : state.placements.find((p) => p.characterId === item.id)?.locationId
    : null;
  const close = () => {
    restoreFocus.current = true;
    location.hash = url(
      "world",
      state.id,
      returnFocus.current?.category ?? category,
    );
  };
  useLayoutEffect(() => {
    if (item || !restoreFocus.current) return;
    restoreFocus.current = false;
    const previous = returnFocus.current;
    returnFocus.current = null;
    const trigger = previous?.element.isConnected
      ? previous.element
      : Array.from(document.querySelectorAll(".chips a, .storyAction")).find(
          (link) => link.getAttribute("href") === previous?.href,
        );
    trigger?.focus({ preventScroll: true });
    if (document.activeElement !== trigger) {
      directoryButton.current?.focus({ preventScroll: true });
    }
  }, [item]);
  const open = (kind, id) => {
    if (all[kind]?.some((entry) => entry.id === id)) {
      location.hash = url("world", state.id, kind, id);
      directory(false);
    }
  };
  const shot = eventId ? "story" : loc ? "place" : "overview";
  latest.current = { state, weather, loc, shot, eventId, open };
  useEffect(() => {
    let active = true,
      view;
    statusSet("loading");
    (async () => {
      const [mod, kit] = await Promise.all([
        import("./village.js"),
        kits["../contract/" + b.assets[0].path](),
      ]);
      if (!active) return;
      view = mod.createVillage(host.current, b, kit, {
        onProject(points) {
          for (const p of points) {
            const el = layer.current?.querySelector(`[data-id="${p.id}"]`);
            if (el) {
              el.style.left = p.x + "px";
              el.style.top = p.y + "px";
              el.style.visibility = p.visible ? "visible" : "hidden";
            }
          }
        },
        onPick(p) {
          latest.current.open(p.kind, p.id);
        },
        onLost() {
          view?.dispose();
          engine.current = null;
          statusSet("lost");
        },
      });
      engine.current = view;
      view.time(latest.current.state.id);
      view.weather(latest.current.weather);
      const { loc, shot, eventId } = latest.current;
      view.focus(loc || null, { shot, eventId });
      statusSet("ready");
    })().catch((err) => {
      if (active) {
        console.warn("Village view unavailable:", err.message);
        statusSet("lost");
      }
    });
    return () => {
      active = false;
      view?.dispose();
      engine.current = null;
    };
  }, [refresh]);
  useLayoutEffect(() => {
    engine.current?.time(state.id);
    engine.current?.focus(loc || null, { shot, eventId });
  }, [state.id, loc, shot, eventId]);
  useEffect(() => {
    engine.current?.weather(weather);
  }, [weather]);
  useEffect(() => {
    const esc = (e) => {
      if (e.key === "Escape") {
        if (showDir) directory(false);
        else if (item) close();
      }
    };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [showDir, item, state.id, category]);
  const selectState = (s) => {
    returnFocus.current = null;
    directory(false);
    location.hash = url("world", s, category);
  };
  return (
    <main
      className={"explorer " + (item ? "withDetail" : "")}
      onClickCapture={(event) => {
        if (item) return;
        const trigger = event.target.closest(
          ".pin button, .chips a, .storyAction, .fallback [role=button]",
        );
        returnFocus.current = trigger
          ? { element: trigger, href: trigger.getAttribute("href"), category }
          : null;
      }}
    >
      <div className="worldbar">
        <a href={url("landing")}>
          <ArrowLeft size={16} />
          木叶村手帖
        </a>
        <div className="timeTabs" aria-label="故事阶段">
          {b.timeStates.map((s) => (
            <button
              key={s.id}
              aria-pressed={s.id === state.id}
              onClick={() => selectState(s.id)}
            >
              {s.label}
            </button>
          ))}
        </div>
        <button
          className="weather"
          onClick={() => setWeather(weather === "sun" ? "mist" : "sun")}
          aria-label={"切换天气，当前" + (weather === "sun" ? "晴日" : "薄雾")}
        >
          {weather === "sun" ? <Sun /> : <CloudFog />}
          <span>{weather === "sun" ? "晴日" : "薄雾"}</span>
        </button>
      </div>
      <div className="viewbox">
        <div className="sceneFrame">
          <div
            className="viewport"
            ref={host}
            aria-label="可拖动和缩放的木叶村立体场景"
          />
          <div className="tags" ref={layer} hidden={status !== "ready"}>
            {places
              .filter((place) => !loc || place.id === loc)
              .map((l) => (
                <div className="pin" key={l.id} data-id={l.id}>
                  <button
                    className={l.id === loc ? "chosen" : ""}
                    onClick={() => open("location", l.id)}
                  >
                    <span />
                    {l.label}
                  </button>
                  {b.hotspots
                    .filter(
                      (h) =>
                        h.locationId === l.id &&
                        h.action === "open-event" &&
                        h.stateIds.includes(state.id) &&
                        eventIds.has(h.eventId),
                    )
                    .map((h) => (
                      <button
                        className="storyPin"
                        key={h.id}
                        aria-label={h.label}
                        title={h.label}
                        onClick={() => open("event", h.eventId)}
                      >
                        <BookOpen size={13} />
                      </button>
                    ))}
                </div>
              ))}
          </div>
          {status === "lost" && (
            <div className="fallback">
              <div>
                <Map />
                <h2>用地图继续逛</h2>
                <p>立体画面未能显示，故事与出处仍可阅读。</p>
                <button onClick={() => retry((v) => v + 1)}>
                  重试立体画面
                </button>
              </div>
              <svg viewBox="-50 -40 100 80" aria-label="示意路线">
                {b.routes
                  .filter(
                    (r) =>
                      places.some((x) => x.id === r.from) &&
                      places.some((x) => x.id === r.to),
                  )
                  .map((r) => {
                    const a = get("location", r.from).position,
                      c = get("location", r.to).position;
                    return (
                      <line
                        key={r.id}
                        x1={a[0]}
                        y1={a[2]}
                        x2={c[0]}
                        y2={c[2]}
                      />
                    );
                  })}
                {places.map((l) => (
                  <g
                    key={l.id}
                    role="button"
                    tabIndex="0"
                    aria-label={l.label}
                    onClick={() => open("location", l.id)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        open("location", l.id);
                      }
                    }}
                  >
                    <circle cx={l.position[0]} cy={l.position[2]} r="2" />
                    <text x={l.position[0]} y={l.position[2] - 3}>
                      {l.label}
                    </text>
                  </g>
                ))}
              </svg>
            </div>
          )}
          {status === "loading" && (
            <div className="loading" role="status">
              正在打开村落…
            </div>
          )}
          <div className="viewstamp">
            <span className="seal">葉</span>
            <span>
              木叶村
              <br />
              <small>示意布局</small>
            </span>
          </div>
          {status === "ready" && (
            <div className="camera">
              <details className="cameraControls">
                <summary aria-label="镜头控制" title="镜头控制">
                  <Compass size={18} />
                </summary>
                <div className="cameraActions">
                  {[
                    [RotateCcw, "向左绕看", () => engine.current.turn(-1)],
                    [RotateCw, "向右绕看", () => engine.current.turn(1)],
                    [Minus, "拉远", () => engine.current.zoom(0.85)],
                    [Plus, "拉近", () => engine.current.zoom(1.18)],
                  ].map(([I, t, fn]) => (
                    <button key={t} title={t} aria-label={t} onClick={fn}>
                      <I size={17} />
                    </button>
                  ))}
                </div>
              </details>
              <button
                title="回到全景"
                aria-label="回到全景"
                onClick={() => engine.current.focus(null, { shot: "overview" })}
              >
                <Scan size={17} />
              </button>
            </div>
          )}
          {nextEvent && (
            <a
              className="storyAction"
              href={url("world", state.id, "event", nextEvent.id)}
            >
              <BookOpen size={16} /> {nextEvent.label}{" "}
              <ChevronRight size={15} />
            </a>
          )}
        </div>
        {item && (
          <Detail
            kind={category}
            item={item}
            snapshot={snapshot}
            close={close}
          />
        )}
      </div>
      <section className="shelf">
        <div className="shelfhead">
          <button
            className="directoryToggle"
            ref={directoryButton}
            aria-expanded={showDir}
            onClick={() => directory(!showDir)}
          >
            <Menu size={17} />
            村落目录
          </button>
          <p aria-live="polite">{state.summary}</p>
        </div>
        <div className="shelflinks">
          <div className="categories">
            {Object.entries(labels).map(([k, v]) => {
              const I = glyphs[k];
              return (
                <a
                  key={k}
                  aria-current={category === k ? "page" : undefined}
                  href={url("world", state.id, k)}
                  onClick={() => directory(true)}
                >
                  <I size={16} />
                  {v}
                </a>
              );
            })}
          </div>
          <div className={"chips " + (showDir ? "expand" : "")}>
            {all[category].map((x) => (
              <a
                key={x.id}
                href={url("world", state.id, category, x.id)}
                aria-current={item?.id === x.id ? "true" : undefined}
                onClick={() => directory(false)}
              >
                {x.label}
                {showDir && <small>{x.summary}</small>}
              </a>
            ))}
          </div>
        </div>
      </section>
    </main>
  );
}
function App() {
  const route = useRoute();
  useEffect(() => {
    document.title =
      (route.item?.label ||
        {
          landing: "木叶村手帖",
          discover: "发现作品世界",
          world: "探索木叶村",
        }[route.page]) + "｜Folio 时光";
  }, [route.page, route.item]);
  return (
    <>
      <header className="sitehead">
        <a
          className="brand"
          href={url("discover")}
          aria-label="Folio 时光，发现作品世界"
        >
          <span className="brandmark">f</span>
          <b>Folio</b>
          <span>时光</span>
        </a>
        <nav>
          <a
            href={url("discover")}
            aria-current={route.page === "discover" ? "page" : undefined}
          >
            发现世界
          </a>
          <i>/</i>
          <a href={url("landing")}>木叶村手帖</a>
        </nav>
        <a className="textentry" href={work}>
          <BookOpen size={15} />
          图文阅读
        </a>
      </header>
      {route.page === "world" ? (
        <Explore {...route} />
      ) : route.page === "discover" ? (
        <Discover />
      ) : (
        <main>
          <Landing />
        </main>
      )}
    </>
  );
}
createRoot(document.getElementById("root")).render(<App />);
