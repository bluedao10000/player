import { sceneForDraft } from "../../src/contracts/companion-scenes";
import { Plus, Trash } from "iconoir-react";
import type { Task } from "@/src/contracts/discovery";
import type { DraftBody, DraftScene, DraftSuggestion, EditorialCommentary, Evidence } from "@/src/server/editor/schema";

export function emptyScene(chapter: string, source = "", id = "scene-1"): DraftScene {
  return {
    id, character: "", characterName: "", label: "", prompt: "", opening: "", disposition: "", situation: "",
    goal: "", hesitation: "", evidence: [{ label: "", chapter, url: source }], knowledge: [],
  };
}

export function blankDraft(task: Task, needsReading: boolean): DraftBody {
  return {
    episode: task.episode!, regions: { cn: task.airedAt! }, editorial: {},
    scenes: [emptyScene(task.chapter!, task.sourceUrl)],
    ...(needsReading && { reading: { introduction: "", paragraphs: [] } }),
  };
}

export function applySuggestion(draft: DraftBody, suggestion: DraftSuggestion, task: Task): DraftBody {
  const { introduction, paragraphs, commentary, ...sceneChanges } = suggestion;
  const scene = draft.scenes?.[0] ?? emptyScene(task.chapter!, task.sourceUrl);
  const scenes = (draft.scenes ?? []).slice(1);
  const notes = draft.editorial.commentary ?? [];
  return {
    ...draft,
    ...(draft.reading && { reading: {
      ...draft.reading,
      ...(introduction && { introduction }),
      ...(paragraphs?.length && { paragraphs }),
    } }),
    scenes: [{ ...scene, ...sceneChanges }, ...scenes],
    editorial: { ...draft.editorial, ...(commentary && { commentary: [
      { ...(notes[0] ?? { evidence: [{ label: "", chapter: task.chapter!, url: task.sourceUrl ?? "" }] }), text: commentary },
      ...notes.slice(1),
    ] }) },
  };
}

export function ProseField({ label, value, onChange, id, max = 4000, placeholder, lines = 0, required = false }: {
  label: string; value?: string; onChange(value: string): void; id?: string; max?: number;
  placeholder?: string; lines?: number; required?: boolean;
}) {
  const props = {
    value: value ?? "", maxLength: max, placeholder, "data-testid": id, required,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value),
  };
  return <label className="ops-discovery-field"><span>{label}</span>
    {lines ? <textarea {...props} rows={lines} /> : <input {...props} />}
  </label>;
}

function replaceAt<T>(items: T[], index: number, value: T) {
  return items.map((item, at) => at === index ? value : item);
}

function ActionLink({ label, onClick, remove = false }: { label: string; onClick(): void; remove?: boolean }) {
  const Icon = remove ? Trash : Plus;
  return <button type="button" className="ops-discovery-text" onClick={onClick}><Icon width={15} height={15} />{label}</button>;
}

function EvidenceEditor({ items = [], chapter, onChange, name }: {
  items?: Evidence[]; chapter: string; onChange(items: Evidence[]): void; name: string;
}) {
  return (
    <div className="ops-discovery-evidence">
      {items.map((item, index) => (
        <div className="ops-discovery-evidence-row" key={index}>
          <div className="ops-discovery-fields">
            <ProseField label="证据说明" value={item.label} id={`discovery-${name}-evidence-label`} max={200} required
              placeholder="简述这条证据能证明什么" onChange={label => onChange(replaceAt(items, index, { ...item, label }))} />
            <ProseField label="证据链接" value={item.url} id={`discovery-${name}-evidence-url`} max={2000} required
              placeholder="HTTPS 链接或本集站内锚点" onChange={url => onChange(replaceAt(items, index, { ...item, url }))} />
          </div>
          <ProseField label="证据摘录（可选）" value={item.quote} max={1600}
            onChange={quote => onChange(replaceAt(items, index, { ...item, quote }))} />
          {items.length > 1 && <ActionLink label="移除此证据" remove onClick={() => onChange(items.filter((_, at) => at !== index))} />}
        </div>
      ))}
      {items.length < 32 && <ActionLink label="添加证据" onClick={() => onChange([...items, { label: "", chapter, url: "" }])} />}
    </div>
  );
}

const sceneFields = [
  { key: "label", label: "场景名称", id: "scene-label", max: 300, lines: 0, placeholder: "例如：邮局打烊前的柜台" },
  { key: "prompt", label: "邀请读者问什么", id: "scene-prompt", max: 600, lines: 2, placeholder: "一句贴合当集的具体问题" },
  { key: "opening", label: "角色开场白", id: "scene-opening", max: 4000, lines: 3, placeholder: "从角色此刻的话写起" },
  { key: "situation", label: "角色此刻的处境", id: "scene-situation", max: 4000, lines: 2, placeholder: "发生了什么，角色站在哪里？" },
  { key: "disposition", label: "角色语气与性格", id: "scene-disposition", max: 4000, lines: 2, placeholder: "他怎样说话、怎样回应陌生人？" },
  { key: "goal", label: "角色现在想做到什么", id: "scene-goal", max: 4000, lines: 2, placeholder: "一个当下的目的" },
  { key: "hesitation", label: "角色顾虑什么", id: "scene-hesitation", max: 4000, lines: 2, placeholder: "一件他不愿立刻说出口的事" },
] as const;

interface DraftDifference {
  section: string;
  field: string;
  local: string;
  latest: string;
}

export function draftDifferences(local: DraftBody, latest: DraftBody): DraftDifference[] {
  const differences: DraftDifference[] = [];
  const add = (section: string, field: string, left = "", right = "") => {
    if (left !== right) differences.push({ section, field, local: left, latest: right });
  };
  add("阅读引子", "导语", local.reading?.introduction, latest.reading?.introduction);
  add("阅读引子", "阅读正文", local.reading?.paragraphs?.join("\n\n"), latest.reading?.paragraphs?.join("\n\n"));
  add("编辑文案", "剧情事实", local.editorial.facts?.map(item => item.text).join("\n\n"),
    latest.editorial.facts?.map(item => item.text).join("\n\n"));
  add("编辑文案", "编辑点评", local.editorial.commentary?.map(item => item.text).join("\n\n"),
    latest.editorial.commentary?.map(item => item.text).join("\n\n"));

  const previousScenes = local.scenes ?? [];
  const remaining = [...latest.scenes ?? []];
  const compare = (left?: DraftScene, right?: DraftScene) => {
    const scene = right ?? left;
    const section = `角色场景 · ${scene?.label || scene?.id || "未命名"}`;
    const anchors = (value?: DraftScene) => value?.evidence?.map(({ label, url, quote }) =>
      [label, url, quote].filter(Boolean).join("\n")).join("\n\n");
    if (!left || !right) add(section, "场景", left && "有此场景", right && "有此场景");
    add(section, "角色名字", left?.characterName, right?.characterName);
    add(section, "角色标识", left?.character, right?.character);
    add(section, "读者身份", left?.readerIdentity, right?.readerIdentity);
    for (const { key, label } of sceneFields) add(section, label, left?.[key], right?.[key]);
    add(section, "场景证据", anchors(left), anchors(right));
    add(section, "角色线索", left?.knowledge?.map(({ kind, text }) => `${kind} · ${text}`).join("\n"),
      right?.knowledge?.map(({ kind, text }) => `${kind} · ${text}`).join("\n"));
  };
  for (const scene of previousScenes) {
    const at = remaining.findIndex(candidate => candidate.id === scene.id);
    compare(scene, at >= 0 ? remaining.splice(at, 1)[0] : undefined);
  }
  for (const scene of remaining) compare(undefined, scene);
  return differences;
}

function SceneForm({ scene, onChange, chapter }: { scene: DraftScene; onChange(scene: DraftScene): void; chapter: string }) {
  const knowledge = scene.knowledge ?? [];
  return (
    <div className="ops-discovery-fields">
      <ProseField label="角色名字" value={scene.characterName} id="discovery-character-name" max={120} required
        onChange={characterName => onChange({ ...scene, characterName })} />
      <ProseField label="角色标识" value={scene.character} id="discovery-character" max={160} required
        placeholder="小写字母、数字或连字符" onChange={character => onChange({ ...scene, character })} />
      <div className="ops-discovery-wide ops-discovery-fields">
        {sceneFields.map(({ key, label, id, ...props }) => (
          <div key={key} className={key === "label" || key === "prompt" || key === "opening" ? "ops-discovery-wide" : undefined}>
            <ProseField label={label} value={scene[key]} id={`discovery-${id}`} required
              onChange={value => onChange({ ...scene, [key]: value })} {...props} />
          </div>
        ))}
      </div>
      <div className="ops-discovery-wide"><h4>场景证据</h4>
        <EvidenceEditor items={scene.evidence ?? []} chapter={chapter} name="scene" onChange={evidence => onChange({ ...scene, evidence })} />
      </div>
      <details className="ops-discovery-wide ops-discovery-subsection">
        <summary>读者身份与角色所知</summary>
        <div className="ops-discovery-fields">
          <ProseField label="场景标识" value={scene.id} id="discovery-scene-id" max={160} required
            onChange={id => onChange({ ...scene, id })} />
          <ProseField label="读者身份（可选）" value={scene.readerIdentity} max={400}
            onChange={readerIdentity => onChange({ ...scene, readerIdentity })} />
        </div>
        {knowledge.map((item, index) => (
          <div className="ops-discovery-evidence-row" key={index}>
            <label className="ops-discovery-field"><span>角色获知方式</span>
              <select value={item.kind} onChange={event => onChange({ ...scene, knowledge: replaceAt(knowledge, index, { ...item, kind: event.target.value }) })}>
                <option value="witnessed">亲历</option><option value="heard">听说</option>
                <option value="inferred">推测</option><option value="unknown">未知</option>
              </select>
            </label>
            <ProseField label="线索内容" value={item.text} lines={2}
              onChange={text => onChange({ ...scene, knowledge: replaceAt(knowledge, index, { ...item, text }) })} />
            <ActionLink label="移除此线索" remove onClick={() => onChange({ ...scene, knowledge: knowledge.filter((_, at) => at !== index) })} />
          </div>
        ))}
        {knowledge.length < 32 && <ActionLink label="补充角色线索" onClick={() => onChange({ ...scene, knowledge: [...knowledge, { kind: "witnessed", text: "" }] })} />}
      </details>
    </div>
  );
}

function CommentaryForm({ item, chapter, scenes, onChange }: {
  item: EditorialCommentary; chapter: string; scenes: DraftScene[]; onChange(item: EditorialCommentary): void;
}) {
  return (
    <>
      <ProseField label="编辑点评" value={item.text} lines={3} id="discovery-commentary" onChange={text => onChange({ ...item, text })} />
      <EvidenceEditor items={item.evidence ?? []} chapter={chapter} name="commentary" onChange={evidence => onChange({ ...item, evidence })} />
      <details className="ops-discovery-subsection"><summary>情绪钩子与试聊入口</summary>
        <label className="ops-discovery-field"><span>点评类型</span>
          <select value={item.kind ?? ""} onChange={event => {
            const kind = event.target.value;
            if (kind) onChange({ ...item, kind, sceneId: item.sceneId ?? scenes[0]?.id });
            else {
              const { kind: _kind, hook: _hook, setup: _setup, payoff: _payoff, question: _question, sceneId: _scene,
                setupEvidence: _setupEvidence, payoffEvidence, ...simple } = item;
              onChange({ ...simple, evidence: simple.evidence?.length ? simple.evidence : payoffEvidence ?? [] });
            }
          }}>
            <option value="">普通点评</option><option value="hype">燃点</option><option value="heartbreak">心碎时刻</option>
          </select>
        </label>
        {item.kind && <>
          <div className="ops-discovery-fields">
            <ProseField label="读者钩子" value={item.hook} max={1200} onChange={hook => onChange({ ...item, hook })} />
            <label className="ops-discovery-field"><span>关联角色场景</span><select value={item.sceneId ?? ""}
              onChange={event => onChange({ ...item, sceneId: event.target.value })}>
              <option value="">请选择</option>
              {scenes.map((scene, index) => <option key={index} value={scene.id}>{scene.label || scene.id}</option>)}
            </select></label>
            <ProseField label="冲突铺垫" value={item.setup} lines={2} onChange={setup => onChange({ ...item, setup })} />
            <ProseField label="情节回收" value={item.payoff} lines={2} onChange={payoff => onChange({ ...item, payoff })} />
            <ProseField label="试聊问题" value={item.question} max={1500} lines={2} onChange={question => onChange({ ...item, question })} />
          </div>
          <h4>情节回收证据</h4>
          <EvidenceEditor items={item.payoffEvidence ?? []} chapter={chapter} name="payoff" onChange={payoffEvidence => onChange({ ...item, payoffEvidence })} />
        </>}
      </details>
    </>
  );
}

export function EpisodeDraftEditor({ body, work, chapter, onChange, needsReading }: {
  work?: string;
  body: DraftBody; chapter: string; onChange(body: DraftBody): void; needsReading: boolean;
}) {
  const scenes = body.scenes ?? [];
  const suggestion = sceneForDraft(work, chapter, body);
  const facts = body.editorial.facts ?? [];
  const notes = body.editorial.commentary ?? [];
  return (
    <div className="ops-discovery-draft">
      <section>
        <h3>阅读引子</h3>
        {body.reading ? <>
          <ProseField label="导语" lines={3} max={5000} value={body.reading.introduction}
            id="discovery-reading-intro" placeholder="给还没读过这一集的人一段无剧透的开场" required
            onChange={introduction => onChange({ ...body, reading: { ...body.reading!, introduction } })} />
          <ProseField label="阅读正文" lines={5} max={24000} value={(body.reading.paragraphs ?? []).join("\n\n")}
            id="discovery-reading-prose" placeholder="段落之间留一行空白" required
            onChange={value => onChange({ ...body, reading: { ...body.reading!, paragraphs: value.split(/\r?\n[\t ]*\r?\n/) } })} />
        </> : needsReading
          ? <ActionLink label="撰写本集阅读引子" onClick={() => onChange({ ...body, reading: { introduction: "", paragraphs: [] } })} />
          : <p className="ops-discovery-muted">此集已有目录阅读稿，预览沿用已发布的引子。</p>}
      </section>
      <section>
        <h3>角色试聊</h3>
        {suggestion && <div className="ops-discovery-subsection">
          <strong>补充角色 · {suggestion.characterName}</strong>
          <p>{suggestion.label} · {suggestion.opening}</p>
          <ActionLink label="加入草稿并核对本集出处" onClick={() => onChange({ ...body, scenes: [...scenes, suggestion] })} />
        </div>}
        {scenes.map((scene, index) => (
          <details key={index} className="ops-discovery-scene" open={index === 0 ? true : undefined}>
            <summary><strong>{scene.label || `场景 ${index + 1}`}</strong>{scene.characterName && <span>{scene.characterName}</span>}</summary>
            <SceneForm scene={scene} chapter={chapter} onChange={value => onChange({ ...body, scenes: replaceAt(scenes, index, value) })} />
            {scenes.length > 1 && <ActionLink label="移除此场景" remove onClick={() => onChange({ ...body, scenes: scenes.filter((_, at) => at !== index) })} />}
          </details>
        ))}
        {scenes.length < 24 && <ActionLink label="添加角色场景" onClick={() => {
          let index = scenes.length + 1;
          while (scenes.some(scene => scene.id === `scene-${index}`)) index++;
          onChange({ ...body, scenes: [...scenes, emptyScene(chapter, "", `scene-${index}`)] });
        }} />}
      </section>
      <details className="ops-discovery-subsection">
        <summary><strong>剧情事实与编辑点评</strong></summary>
        {facts.map((item, index) => <div className="ops-discovery-evidence-row" key={index}>
          <ProseField label="剧情事实" id="discovery-fact" lines={3} value={item.text}
            onChange={text => onChange({ ...body, editorial: { ...body.editorial, facts: replaceAt(facts, index, { ...item, text }) } })} />
          <EvidenceEditor items={item.evidence ?? []} chapter={chapter} name="fact"
            onChange={evidence => onChange({ ...body, editorial: { ...body.editorial, facts: replaceAt(facts, index, { ...item, evidence }) } })} />
          <ActionLink label="移除此事实" remove onClick={() => onChange({ ...body, editorial: { ...body.editorial, facts: facts.filter((_, at) => at !== index) } })} />
        </div>)}
        {notes.map((item, index) => <div className="ops-discovery-evidence-row" key={index}>
          <CommentaryForm item={item} chapter={chapter} scenes={scenes}
            onChange={value => onChange({ ...body, editorial: { ...body.editorial, commentary: replaceAt(notes, index, value) } })} />
          <ActionLink label="移除此点评" remove onClick={() => onChange({ ...body, editorial: { ...body.editorial, commentary: notes.filter((_, at) => at !== index) } })} />
        </div>)}
        <div className="ops-discovery-actions">
          {facts.length < 32 && <ActionLink label="添加剧情事实"
            onClick={() => onChange({ ...body, editorial: { ...body.editorial, facts: [...facts, { text: "", evidence: [] }] } })} />}
          {notes.length < 32 && <ActionLink label="添加编辑点评"
            onClick={() => onChange({ ...body, editorial: { ...body.editorial, commentary: [...notes, { text: "", evidence: [] }] } })} />}
        </div>
      </details>
    </div>
  );
}
