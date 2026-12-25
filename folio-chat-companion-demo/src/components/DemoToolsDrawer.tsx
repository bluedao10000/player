import { useEffect, useRef, useState } from 'react'
import { SpriteCanvas } from './SpriteCanvas'
import {
  getActionFrameCount,
  getFrameDurationMs,
  getTagRange,
  type CompanionRuntimeState,
  type Facing,
} from '../engine/companionScheduler'
import type { AsepriteAtlas, CharacterPackageConfig, MaomaoActionTag } from '../types/companion'

export interface DemoFaultFlags {
  disconnectReply: boolean
  missingRollAction: boolean
  corruptAtlas: boolean
  injectInvalidMood: boolean
}

export interface DemoToolsDrawerProps {
  open: boolean
  onClose: () => void
  atlasImage: HTMLImageElement | null
  fallbackImage: HTMLImageElement | null
  atlas: AsepriteAtlas | null
  pkg: CharacterPackageConfig
  liveState: CompanionRuntimeState
  delayMs: number
  onDelayChange: (ms: number) => void
  seed: number
  onSeedChange: (seed: number) => void
  faults: DemoFaultFlags
  onFaultsChange: (next: DemoFaultFlags) => void
  activeConfigId: 'maomao' | 'alio-mock'
  onSwitchConfig: (id: 'maomao' | 'alio-mock') => void
  onRunScenario: (scenarioId: string) => void
  onTriggerLiveAction: (action: MaomaoActionTag) => void
  onSimulateMidRollInterrupt: () => void
}

const ACTION_BUTTONS: { id: MaomaoActionTag; label: string }[] = [
  { id: 'idle', label: 'idle 待机 (0–3)' },
  { id: 'walk', label: 'walk 行走 (4–11)' },
  { id: 'shy', label: 'shy 害羞 (12–15)' },
  { id: 'roll', label: 'roll 翻滚 (16–23)' },
]

export function DemoToolsDrawer({
  open,
  onClose,
  atlasImage,
  fallbackImage,
  atlas,
  pkg,
  liveState,
  delayMs,
  onDelayChange,
  seed,
  onSeedChange,
  faults,
  onFaultsChange,
  activeConfigId,
  onSwitchConfig,
  onRunScenario,
  onTriggerLiveAction,
  onSimulateMidRollInterrupt,
}: DemoToolsDrawerProps) {
  const [tab, setTab] = useState<'inspector' | 'scenarios' | 'faults'>('inspector')
  const [previewAction, setPreviewAction] = useState<MaomaoActionTag>('idle')
  const [previewLocalIdx, setPreviewLocalIdx] = useState(0)
  const [previewPaused, setPreviewPaused] = useState(false)
  const [speed, setSpeed] = useState<1 | 0.5 | 0.25>(1)
  const [zoomHeight, setZoomHeight] = useState<84 | 132 | 196>(132)
  const [bgMode, setBgMode] = useState<'dark' | 'light' | 'checker'>('dark')
  const [showGuides, setShowGuides] = useState(true)
  const [previewFacing, setPreviewFacing] = useState<Facing>('right')

  const elapsedRef = useRef(0)
  const lastTsRef = useRef<number | null>(null)
  const localIdxRef = useRef(previewLocalIdx)
  localIdxRef.current = previewLocalIdx

  const range = getTagRange(atlas, previewAction)
  const frameCount = getActionFrameCount(atlas, pkg, previewAction)
  const safeLocalIdx = Math.min(previewLocalIdx, frameCount - 1)
  const globalIdx = range.from + safeLocalIdx
  const activeFrameEntry = atlas?.frames?.[globalIdx]
  const activeDur = getFrameDurationMs(pkg, atlas, previewAction, safeLocalIdx, 'manual_preview')

  useEffect(() => {
    setPreviewLocalIdx(0)
    elapsedRef.current = 0
  }, [previewAction])

  useEffect(() => {
    if (!open || previewPaused || tab !== 'inspector') {
      lastTsRef.current = null
      return
    }
    let rafId = 0
    const tick = (ts: number) => {
      if (lastTsRef.current === null) {
        lastTsRef.current = ts
      }
      const dt = Math.min(100, Math.max(0, ts - lastTsRef.current)) * speed
      lastTsRef.current = ts
      elapsedRef.current += dt

      const dur = getFrameDurationMs(pkg, atlas, previewAction, localIdxRef.current, 'manual_preview')
      if (elapsedRef.current >= dur) {
        elapsedRef.current -= dur
        const nextIdx = (localIdxRef.current + 1) % frameCount
        localIdxRef.current = nextIdx
        setPreviewLocalIdx(nextIdx)
      }
      rafId = requestAnimationFrame(tick)
    }
    rafId = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(rafId)
  }, [open, previewPaused, tab, speed, previewAction, frameCount, pkg, atlas])

  if (!open) return null

  const stepBy = (delta: number) => {
    setPreviewPaused(true)
    elapsedRef.current = 0
    setPreviewLocalIdx((prev) => (prev + delta + frameCount) % frameCount)
  }

  return (
    <section className="demo-drawer" aria-label="演示工具" data-testid="demo-tools-drawer">
      <header className="demo-drawer-head">
        <div className="demo-drawer-title">
          <strong>演示工具</strong>
          <span className="demo-mode-badge" data-testid="service-mode-badge">
            离线本地模拟模式
          </span>
        </div>
        <button type="button" className="demo-icon-btn" onClick={onClose} aria-label="关闭演示工具">
          收起 ✕
        </button>
      </header>

      <div className="demo-live-status" data-testid="live-status-bar">
        <span>
          实时小人：<code>{liveState.action}</code> · 帧 <code>#{liveState.globalFrameIndex}</code> (
          <code>{liveState.frameIndex + 1}</code>) · 朝向 <code>{liveState.facing}</code> · X=
          <code>{Math.round(liveState.x)}px</code>
          {liveState.quietMode ? ' · 安静陪伴中' : ''}
        </span>
        <small className="demo-trigger-reason" data-testid="live-trigger-reason">
          触发原因：{liveState.triggerReason}
        </small>
      </div>

      <div className="demo-tabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'inspector'}
          className={tab === 'inspector' ? 'is-active' : ''}
          onClick={() => setTab('inspector')}
        >
          动作试播 & 逐帧
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'scenarios'}
          className={tab === 'scenarios' ? 'is-active' : ''}
          onClick={() => setTab('scenarios')}
        >
          上下文验收场景
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'faults'}
          className={tab === 'faults' ? 'is-active' : ''}
          onClick={() => setTab('faults')}
        >
          延迟与异常测试
        </button>
      </div>

      {tab === 'inspector' && (
        <div className="demo-panel" data-testid="sprite-inspector">
          <div className="demo-chip-row">
            {ACTION_BUTTONS.map((btn) => (
              <button
                key={btn.id}
                type="button"
                className={`demo-chip ${previewAction === btn.id ? 'is-active' : ''}`}
                data-testid={`preview-action-${btn.id}`}
                onClick={() => {
                  setPreviewAction(btn.id)
                  setPreviewPaused(false)
                }}
              >
                {btn.label}
              </button>
            ))}
          </div>

          <div className="demo-inspector-stage-wrap">
            <div className={`demo-inspector-stage bg-${bgMode}`} data-testid="inspector-canvas-stage">
              <SpriteCanvas
                atlasImage={atlasImage}
                fallbackImage={fallbackImage}
                atlas={atlas}
                pkg={pkg}
                action={previewAction}
                localFrameIndex={safeLocalIdx}
                globalFrameIndex={globalIdx}
                facing={previewFacing}
                displayHeightPx={zoomHeight}
                showGuides={showGuides}
                forceFallback={faults.corruptAtlas}
                ariaLabel={`试播预览：${previewAction} 第 ${safeLocalIdx + 1} 帧`}
              />
            </div>

            <div className="demo-inspector-meta" data-testid="inspector-frame-meta">
              <div>
                <span>动作标签</span>
                <code>{previewAction}</code>
              </div>
              <div>
                <span>图集帧号</span>
                <code>
                  #{globalIdx} ({safeLocalIdx + 1}/{frameCount})
                </code>
              </div>
              <div>
                <span>帧矩形</span>
                <code>
                  {activeFrameEntry
                    ? `${activeFrameEntry.frame.x},${activeFrameEntry.frame.y} ${activeFrameEntry.frame.w}×${activeFrameEntry.frame.h}`
                    : 'N/A'}
                </code>
              </div>
              <div>
                <span>当前帧时长</span>
                <code>{activeDur}ms</code>
              </div>
            </div>
          </div>

          <div className="demo-controls-grid">
            <div className="demo-control-group">
              <span className="demo-label">播放控制</span>
              <div className="demo-btn-row">
                <button
                  type="button"
                  className="demo-btn"
                  data-testid="preview-toggle-pause"
                  onClick={() => setPreviewPaused((p) => !p)}
                >
                  {previewPaused ? '▶ 继续' : '⏸ 暂停'}
                </button>
                <button type="button" className="demo-btn" data-testid="preview-prev-frame" onClick={() => stepBy(-1)}>
                  ⏮ 上一帧
                </button>
                <button type="button" className="demo-btn" data-testid="preview-next-frame" onClick={() => stepBy(1)}>
                  ⏭ 下一帧
                </button>
              </div>
            </div>

            <div className="demo-control-group">
              <span className="demo-label">速度</span>
              <div className="demo-btn-row">
                {([1, 0.5, 0.25] as const).map((s) => (
                  <button
                    key={s}
                    type="button"
                    className={`demo-btn ${speed === s ? 'is-active' : ''}`}
                    data-testid={`preview-speed-${s}`}
                    onClick={() => setSpeed(s)}
                  >
                    {s === 1 ? '原速 1×' : s === 0.5 ? '半速 0.5×' : '慢放 0.25×'}
                  </button>
                ))}
              </div>
            </div>

            <div className="demo-control-group">
              <span className="demo-label">预览尺寸 & 底色</span>
              <div className="demo-btn-row">
                {([84, 132, 196] as const).map((h) => (
                  <button
                    key={h}
                    type="button"
                    className={`demo-btn ${zoomHeight === h ? 'is-active' : ''}`}
                    onClick={() => setZoomHeight(h)}
                  >
                    {h === 84 ? '真实 84px' : h === 132 ? '1.6× 放大' : '大图 196px'}
                  </button>
                ))}
                <button
                  type="button"
                  className={`demo-btn ${bgMode === 'dark' ? 'is-active' : ''}`}
                  data-testid="preview-bg-dark"
                  onClick={() => setBgMode('dark')}
                >
                  深色底
                </button>
                <button
                  type="button"
                  className={`demo-btn ${bgMode === 'light' ? 'is-active' : ''}`}
                  data-testid="preview-bg-light"
                  onClick={() => setBgMode('light')}
                >
                  浅色底
                </button>
                <button
                  type="button"
                  className={`demo-btn ${bgMode === 'checker' ? 'is-active' : ''}`}
                  onClick={() => setBgMode('checker')}
                >
                  透明格
                </button>
              </div>
            </div>

            <div className="demo-control-group">
              <span className="demo-label">辅助与实景试播（不写入聊天记录）</span>
              <div className="demo-btn-row">
                <button
                  type="button"
                  className={`demo-btn ${showGuides ? 'is-active' : ''}`}
                  onClick={() => setShowGuides((g) => !g)}
                >
                  {showGuides ? '隐藏锚点线' : '显示锚点线'}
                </button>
                <button
                  type="button"
                  className="demo-btn"
                  onClick={() => setPreviewFacing((f) => (f === 'right' ? 'left' : 'right'))}
                >
                  水平镜像 ({previewFacing === 'right' ? '朝右' : '朝左'})
                </button>
                <button
                  type="button"
                  className="demo-btn accent"
                  data-testid="live-try-action"
                  onClick={() => onTriggerLiveAction(previewAction)}
                >
                  在聊天条实景试播「{previewAction}」
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'scenarios' && (
        <div className="demo-panel" data-testid="scenario-runner">
          <p className="demo-hint">
            以下场景均走与自由输入完全相同的对话引擎和动作调度链路，随机种子可固定以便前后对比。
          </p>
          <div className="demo-seed-row">
            <label>
              随机种子
              <input
                type="number"
                value={seed}
                onChange={(e) => onSeedChange(Number(e.target.value) || 0)}
                style={{ width: 84 }}
              />
            </label>
          </div>
          <div className="demo-scenario-list">
            <button type="button" className="demo-scenario-btn" onClick={() => onRunScenario('seed-curious')}>
              <strong>前情 A · 稀有种子</strong>
              <span>「上次你找的稀有种子，我拿到了」→「你想看看吗？」（好奇靠近）</span>
            </button>
            <button type="button" className="demo-scenario-btn" onClick={() => onRunScenario('hurtful-note')}>
              <strong>前情 B · 嘲笑纸条</strong>
              <span>「有人把嘲笑我的话写在纸上，我很难受」→「你想看看吗？」（收住陪伴）</span>
            </button>
            <button type="button" className="demo-scenario-btn" onClick={() => onRunScenario('shy-vs-run')}>
              <strong>害羞 vs 跑步自述</strong>
              <span>对比「你刚才是不是脸红了？」与「我脸红是因为跑步，和你没关系」</span>
            </button>
            <button type="button" className="demo-scenario-btn" onClick={() => onRunScenario('roll-light')}>
              <strong>轻松语境翻滚</strong>
              <span>新会话邀请「这儿有块软垫，你能打个滚吗？」（完整翻滚落地）</span>
            </button>
            <button type="button" className="demo-scenario-btn" onClick={() => onRunScenario('roll-sad')}>
              <strong>难过语境收住翻滚</strong>
              <span>先说「今天我很难过，先安静陪我吧」，再邀软垫打滚（克制收住）</span>
            </button>
            <button type="button" className="demo-scenario-btn" onClick={onSimulateMidRollInterrupt}>
              <strong>翻滚中严肃打断</strong>
              <span>触发翻滚并在倒立帧附近收到严肃回复，检验快速落稳而不卡倒立帧</span>
            </button>
          </div>
        </div>
      )}

      {tab === 'faults' && (
        <div className="demo-panel" data-testid="fault-controls">
          <div className="demo-control-group">
            <span className="demo-label">模拟回复延迟 ({delayMs}ms)</span>
            <div className="demo-btn-row">
              {[0, 350, 1200, 3000].map((ms) => (
                <button
                  key={ms}
                  type="button"
                  className={`demo-btn ${delayMs === ms ? 'is-active' : ''}`}
                  data-testid={`delay-${ms}`}
                  onClick={() => onDelayChange(ms)}
                >
                  {ms}ms
                </button>
              ))}
            </div>
          </div>

          <div className="demo-fault-toggles">
            <label>
              <input
                type="checkbox"
                checked={faults.disconnectReply}
                onChange={(e) => onFaultsChange({ ...faults, disconnectReply: e.target.checked })}
              />
              断开模拟回复（检验报错、停止与重试）
            </label>
            <label>
              <input
                type="checkbox"
                checked={faults.missingRollAction}
                onChange={(e) => onFaultsChange({ ...faults, missingRollAction: e.target.checked })}
              />
              缺一项动作资源（模拟缺失 roll，验证安全回退 idle）
            </label>
            <label>
              <input
                type="checkbox"
                checked={faults.corruptAtlas}
                onChange={(e) => onFaultsChange({ ...faults, corruptAtlas: e.target.checked })}
              />
              整张图集损坏/不可用（验证静态备用图回退，聊天不受阻）
            </label>
            <label>
              <input
                type="checkbox"
                checked={faults.injectInvalidMood}
                onChange={(e) => onFaultsChange({ ...faults, injectInvalidMood: e.target.checked })}
              />
              注入非法情绪字段（mood="unknown_glitch"，验证回退 calm/idle）
            </label>
          </div>

          <div className="demo-control-group">
            <span className="demo-label">角色包配置切换验证（仅配置层，阿澪无美术帧）</span>
            <div className="demo-btn-row">
              <button
                type="button"
                className={`demo-btn ${activeConfigId === 'maomao' ? 'is-active' : ''}`}
                onClick={() => onSwitchConfig('maomao')}
              >
                猫猫（完整 24 帧图集）
              </button>
              <button
                type="button"
                className={`demo-btn ${activeConfigId === 'alio-mock' ? 'is-active' : ''}`}
                onClick={() => onSwitchConfig('alio-mock')}
              >
                阿澪（仅配置测试包）
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  )
}
