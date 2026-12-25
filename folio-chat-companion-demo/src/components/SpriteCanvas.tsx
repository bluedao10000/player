import { useEffect, useRef } from 'react'
import type { AsepriteAtlas, CharacterPackageConfig } from '../types/companion'
import type { Facing } from '../engine/companionScheduler'

export interface SpriteCanvasProps {
  atlasImage: HTMLImageElement | null
  fallbackImage?: HTMLImageElement | null
  atlas: AsepriteAtlas | null
  pkg: CharacterPackageConfig
  action: string
  localFrameIndex: number
  globalFrameIndex: number
  facing: Facing
  displayHeightPx: number
  showGuides?: boolean
  forceFallback?: boolean
  className?: string
  ariaLabel?: string
}

/**
 * Lightweight shared Canvas 2D sprite renderer driven directly by Aseprite atlas JSON frame rects.
 * Used identically by BOTH the live chat companion and the Demo Tools frame inspector.
 */
export function SpriteCanvas({
  atlasImage,
  fallbackImage,
  atlas,
  pkg,
  action,
  localFrameIndex,
  globalFrameIndex,
  facing,
  displayHeightPx,
  showGuides = false,
  forceFallback = false,
  className,
  ariaLabel,
}: SpriteCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null)

  // Character occupies ~224px out of 256px frame height (with 8px bottom pad),
  // so to make the visible character height match `displayHeightPx` (e.g. 84px),
  // scale the 256x256 square frame proportionally.
  const frameSizePx = Math.round((displayHeightPx / 224) * pkg.display.frameHeightPx)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const ctx = canvas.getContext('2d')
    if (!ctx) return

    const dpr = Math.max(1, Math.min(window.devicePixelRatio || 1, 3))
    const pxW = Math.round(frameSizePx * dpr)
    const pxH = Math.round(frameSizePx * dpr)
    if (canvas.width !== pxW || canvas.height !== pxH) {
      canvas.width = pxW
      canvas.height = pxH
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    ctx.clearRect(0, 0, frameSizePx, frameSizePx)
    ctx.imageSmoothingEnabled = true
    ctx.imageSmoothingQuality = 'high'

    const drawGuides = () => {
      if (!showGuides) return
      const padScaled = (pkg.display.footPadPx / pkg.display.frameHeightPx) * frameSizePx
      const baselineY = frameSizePx - padScaled
      const cx = frameSizePx / 2

      ctx.save()
      ctx.strokeStyle = 'rgba(255, 143, 184, 0.85)'
      ctx.lineWidth = 1
      ctx.beginPath()
      ctx.moveTo(0, baselineY)
      ctx.lineTo(frameSizePx, baselineY)
      ctx.stroke()

      ctx.strokeStyle = 'rgba(92, 224, 168, 0.7)'
      ctx.setLineDash([3, 3])
      ctx.beginPath()
      ctx.moveTo(cx, 0)
      ctx.lineTo(cx, frameSizePx)
      ctx.stroke()

      ctx.fillStyle = '#5ce0a8'
      ctx.beginPath()
      ctx.arc(cx, baselineY, 3, 0, Math.PI * 2)
      ctx.fill()
      ctx.restore()
    }

    if (forceFallback || !atlasImage || !atlas) {
      if (fallbackImage && fallbackImage.complete && fallbackImage.naturalWidth > 0) {
        ctx.save()
        if (facing !== pkg.baseFacing) {
          ctx.translate(frameSizePx, 0)
          ctx.scale(-1, 1)
        }
        ctx.drawImage(fallbackImage, 0, 0, frameSizePx, frameSizePx)
        ctx.restore()
      }
      drawGuides()
      return
    }

    const frameEntry = atlas.frames[globalFrameIndex] ?? atlas.frames[0]
    if (!frameEntry) {
      drawGuides()
      return
    }

    const { x, y, w, h } = frameEntry.frame
    const offset = pkg.actions[action]?.anchorOffsets?.[localFrameIndex] ?? [0, 0]
    const scaleToCss = frameSizePx / pkg.display.frameHeightPx
    const dx = offset[0] * scaleToCss
    const dy = offset[1] * scaleToCss

    ctx.save()
    if (facing !== pkg.baseFacing) {
      ctx.translate(frameSizePx, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(atlasImage, x, y, w, h, dx, dy, frameSizePx, frameSizePx)
    ctx.restore()

    drawGuides()
  }, [atlasImage, fallbackImage, atlas, pkg, action, localFrameIndex, globalFrameIndex, facing, frameSizePx, showGuides, forceFallback])

  return (
    <canvas
      ref={canvasRef}
      width={frameSizePx}
      height={frameSizePx}
      style={{ width: `${frameSizePx}px`, height: `${frameSizePx}px`, display: 'block' }}
      className={className}
      role="img"
      aria-label={ariaLabel ?? `${pkg.displayName}当前动作：${action}`}
    />
  )
}
