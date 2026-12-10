import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { ArrowUp, AtSign, ChevronDown, Database, FileText, Globe, Loader2, Sparkles, X } from "lucide-react";
import { cx } from "../../lib/cx";
import { GlideHighlight } from "../../lib/glide/GlideHighlight";
import styles from "./PromptBar.module.css";

export type PromptSource = {
  id: string;
  label: string;
  kind?: "database" | "doc" | "web";
};

export type PromptCommand = {
  id: string;
  label: string;
  hint?: string;
  /** 选中后填充到输入框的模板文本 */
  template?: string;
};

export type PromptModel = {
  id: string;
  label: string;
  tag?: string;
};

export type PromptBarProps = {
  sources?: PromptSource[];
  commands?: PromptCommand[];
  models?: PromptModel[];
  defaultModel?: string;
  placeholder?: string;
  initialValue?: string;
  /** 提交中（发送按钮转 spinner） */
  submitting?: boolean;
  onSubmit?: (text: string, ctx: { model: string; mentions: string[] }) => void;
  className?: string;
};

type MenuState =
  | { type: "@"; query: string; start: number }
  | { type: "/"; query: string; start: number }
  | { type: "model" }
  | null;

const SOURCE_ICONS = { database: Database, doc: FileText, web: Globe } as const;

/**
 * PromptBar —— AI 输入编排器。
 * 对标 Beautiful UI：@ 来源菜单 / 斜杠命令菜单（从 composer 顶部长出 pop-in 180ms、
 * transformOrigin bottom）、菜单内 gliding highlight、完整键盘导航闭环
 * （↑↓/Enter/Esc/Tab）、模型选择、提及 chip、自适应高度与换行。
 */
export function PromptBar({
  sources = [],
  commands = [],
  models = [],
  defaultModel,
  placeholder = "描述你的目标，@ 引用数据源，/ 使用命令…",
  initialValue = "",
  submitting,
  onSubmit,
  className,
}: PromptBarProps) {
  const [value, setValue] = useState(initialValue);
  const [mentions, setMentions] = useState<PromptSource[]>([]);
  const [model, setModel] = useState(defaultModel ?? models[0]?.id ?? "");
  const [menu, setMenu] = useState<MenuState>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  // 自适应高度：按内容撑开，封顶 6 行
  const autoresize = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = `${Math.min(el.scrollHeight, 132)}px`;
  }, []);
  useLayoutEffect(autoresize, [value, autoresize]);

  // 解析 caret 前的 @/ token
  const parseToken = useCallback(
    (text: string, caret: number): MenuState => {
      const before = text.slice(0, caret);
      const m = /(?:^|\s)([@/])([^\s@/]*)$/.exec(before);
      if (!m) return null;
      const type = m[1] as "@" | "/";
      if (type === "@" && sources.length === 0) return null;
      if (type === "/" && commands.length === 0) return null;
      if (type === "/" && before.trimStart().length > m[0].length) {
        // / 命令只在行首生效
        const idx = before.lastIndexOf("/");
        if (before.slice(0, idx).trim() !== "") return null;
      }
      return { type, query: m[2], start: caret - m[2].length - 1 };
    },
    [sources.length, commands.length],
  );

  const syncMenu = useCallback(
    (text: string, caret: number) => {
      setMenu((prev) => {
        const next = parseToken(text, caret);
        // 模型菜单打开时输入不干扰
        if (prev?.type === "model" && !next) return prev;
        return next;
      });
      setActiveIndex(0);
    },
    [parseToken],
  );

  const menuItems = useMemo(() => {
    if (!menu) return [];
    if (menu.type === "@") {
      return sources.filter((s) =>
        s.label.toLowerCase().includes(menu.query.toLowerCase()),
      );
    }
    if (menu.type === "/") {
      return commands.filter((c) =>
        c.label.toLowerCase().includes(menu.query.toLowerCase()),
      );
    }
    return models;
  }, [menu, sources, commands, models]);

  const removeTokenText = (state: Extract<MenuState, { start: number }>) => {
    const el = textareaRef.current;
    const caret = el?.selectionStart ?? value.length;
    const next = value.slice(0, state.start) + value.slice(caret);
    setValue(next);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(state.start, state.start);
    });
  };

  const selectItem = (index: number) => {
    if (!menu) return;
    if (menu.type === "@") {
      const item = menuItems[index] as PromptSource | undefined;
      if (!item) return;
      setMentions((m) => (m.some((x) => x.id === item.id) ? m : [...m, item]));
      removeTokenText(menu);
    } else if (menu.type === "/") {
      const item = menuItems[index] as PromptCommand | undefined;
      if (!item) return;
      removeTokenText(menu);
      if (item.template) {
        setValue((v) => v + item.template);
      }
    } else {
      const item = menuItems[index] as PromptModel | undefined;
      if (!item) return;
      setModel(item.id);
    }
    setMenu(null);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (menu && menuItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => (i + 1) % menuItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => (i - 1 + menuItems.length) % menuItems.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        selectItem(activeIndex);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setMenu(null);
        return;
      }
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      submit();
    }
  };

  const submit = () => {
    const text = value.trim();
    if (!text || submitting) return;
    onSubmit?.(text, { model, mentions: mentions.map((m) => m.id) });
  };

  useEffect(() => {
    // initialValue 以 @/ 结尾时直接打开菜单（确定性截图场景）
    const el = textareaRef.current;
    if (el) syncMenu(initialValue, initialValue.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeModel = models.find((m) => m.id === model);

  return (
    <div className={cx(styles.root, className)}>
      {/* 菜单：从 composer 顶部长出 */}
      {menu && menuItems.length > 0 && (
        <div
          role="listbox"
          aria-label={menu.type === "model" ? "选择模型" : "建议"}
          className={`folio-anim-pop-in ${styles.menu}`}
        >
          <GlideHighlight>
            {menuItems.map((item, i) => {
              const isActive = i === activeIndex;
              if (menu.type === "model") {
                const m = item as PromptModel;
                return (
                  <button
                    key={m.id}
                    role="option"
                    aria-selected={isActive}
                    data-glide-item
                    data-active={isActive || undefined}
                    className={styles.menuItem}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => selectItem(i)}
                  >
                    <Sparkles size={13} aria-hidden className={styles.menuIcon} />
                    <span className={styles.menuLabel}>{m.label}</span>
                    {m.tag && <span className={styles.menuTag}>{m.tag}</span>}
                  </button>
                );
              }
              if (menu.type === "@") {
                const s = item as PromptSource;
                const Icon = SOURCE_ICONS[s.kind ?? "doc"];
                return (
                  <button
                    key={s.id}
                    role="option"
                    aria-selected={isActive}
                    data-glide-item
                    data-active={isActive || undefined}
                    className={styles.menuItem}
                    onMouseEnter={() => setActiveIndex(i)}
                    onClick={() => selectItem(i)}
                  >
                    <Icon size={13} aria-hidden className={styles.menuIcon} />
                    <span className={styles.menuLabel}>{s.label}</span>
                    <span className={styles.menuHint}>{s.kind}</span>
                  </button>
                );
              }
              const c = item as PromptCommand;
              return (
                <button
                  key={c.id}
                  role="option"
                  aria-selected={isActive}
                  data-glide-item
                  data-active={isActive || undefined}
                  className={styles.menuItem}
                  onMouseEnter={() => setActiveIndex(i)}
                  onClick={() => selectItem(i)}
                >
                  <span className={styles.menuSlash}>/</span>
                  <span className={styles.menuLabel}>{c.label}</span>
                  {c.hint && <span className={styles.menuHint}>{c.hint}</span>}
                </button>
              );
            })}
          </GlideHighlight>
        </div>
      )}

      {/* 提及 chips */}
      {mentions.length > 0 && (
        <div className={styles.mentions}>
          {mentions.map((m) => (
            <span key={m.id} className={styles.mentionChip}>
              <AtSign size={11} aria-hidden />
              {m.label}
              <button
                type="button"
                aria-label={`移除 ${m.label}`}
                className={styles.mentionRemove}
                onClick={() =>
                  setMentions((ms) => ms.filter((x) => x.id !== m.id))
                }
              >
                <X size={11} aria-hidden />
              </button>
            </span>
          ))}
        </div>
      )}

      <textarea
        ref={textareaRef}
        className={styles.input}
        rows={1}
        value={value}
        placeholder={placeholder}
        aria-label="输入你的目标"
        onChange={(e) => {
          setValue(e.target.value);
          syncMenu(e.target.value, e.target.selectionStart);
        }}
        onKeyDown={onKeyDown}
      />

      <div className={styles.bar}>
        {models.length > 0 && (
          <button
            type="button"
            className={styles.modelBtn}
            onClick={() => {
              setMenu((m) => (m?.type === "model" ? null : { type: "model" }));
              setActiveIndex(Math.max(0, models.findIndex((x) => x.id === model)));
            }}
          >
            <Sparkles size={12} aria-hidden />
            {activeModel?.label ?? "选择模型"}
            <ChevronDown size={12} aria-hidden />
          </button>
        )}
        <span className={styles.barHint}>
          <kbd>@</kbd> 来源 · <kbd>/</kbd> 命令
        </span>
        <button
          type="button"
          className={styles.sendBtn}
          aria-label="发送"
          disabled={!value.trim() || submitting}
          data-loading={submitting || undefined}
          onClick={submit}
        >
          {submitting ? (
            <Loader2 size={14} className="folio-anim-spin" aria-hidden />
          ) : (
            <ArrowUp size={14} aria-hidden />
          )}
        </button>
      </div>
    </div>
  );
}
