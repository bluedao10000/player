import { useEffect, useRef, useState } from 'react'
import { PreviewButton } from './answer-research'

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })
function letters(value: string) {
  return Array.from(graphemes.segment(value), part => part.segment)
}

export function shareExcerpt(answer: string, limit = 150) {
  const first = answer.trim().split(/\r?\n\s*\n/u, 1)[0].replace(/\s+/gu, ' ')
  const chars = letters(first)
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : first
}

type Card = { work: string; chapter: string; title: string; excerpt: string; sources: number }

function ShareCanvas({ card }: { card: Card }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [file, setFile] = useState<File>()
  const [error, setError] = useState('')
  useEffect(() => {
    const surface = canvas.current
    const ctx = surface?.getContext('2d')
    if (!surface || !ctx) { setError('无法生成图片'); return }
    let current = true
    async function draw(surface: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
      await document.fonts.ready
      if (!current) return
      const style = getComputedStyle(surface)
      const color = (token: string) => style.getPropertyValue(token).trim()
      const width = 360, margin = 18, lineWidth = width - margin * 2
      const font = color('--font') || 'sans-serif', display = color('--display') || 'serif'
      const rows: { value: string; font: string; y: number; color: string }[] = []
      let y = 22
      function block(value: string, face: string, height: number, max: number, ink: string) {
        ctx.font = face
        const lines: string[] = []
        let line = ''
        for (const ch of letters(value)) {
          if (line && ctx.measureText(line + ch).width > lineWidth) { lines.push(line); line = '' }
          line += ch
        }
        if (line) lines.push(line)
        for (const [i, value] of lines.slice(0, max).entries()) {
          let text = value
          if (i === max - 1 && lines.length > max) {
            const chars = letters(text)
            while (chars.length && ctx.measureText(chars.join('') + '…').width > lineWidth) chars.pop()
            text = chars.join('') + '…'
          }
          rows.push({ value: text, font: face, color: ink, y })
          y += height
        }
        y += 10
      }
      block([card.work, card.chapter].filter(Boolean).join(' · '), '13px ' + font, 19, 2, color('--muted'))
      block(card.title, '600 21px ' + display, 29, 3, color('--text'))
      block(card.excerpt, '15px ' + font, 24, 12, color('--muted'))
      const footerY = y + 12, height = footerY + 36
      surface.width = width * 3
      surface.height = height * 3
      ctx.scale(3, 3)
      const gradient = ctx.createLinearGradient(0, 0, width, height)
      gradient.addColorStop(0, color('--raised')); gradient.addColorStop(1, color('--page'))
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height)
      ctx.textBaseline = 'top'
      for (const row of rows) { ctx.fillStyle = row.color; ctx.font = row.font; ctx.fillText(row.value, margin, row.y) }
      ctx.fillStyle = color('--dim'); ctx.fillRect(margin, y, lineWidth, .5)
      ctx.font = '12px ' + font
      ctx.fillText('Folio 时光', margin, footerY)
      ctx.textAlign = 'right'; ctx.fillText('回答附 ' + card.sources + ' 处出处', width - margin, footerY)
      surface.toBlob(blob => {
        if (!current) return
        if (blob) setFile(new File([blob], 'Folio-回答.png', { type: 'image/png' }))
        else setError('无法生成图片')
      }, 'image/png')
    }
    void draw(surface, ctx).catch(() => { if (current) setError('无法生成图片') })
    return () => { current = false }
  }, [card])
  function save() {
    if (!file) return
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url; link.download = file.name; link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <><h3>生成分享卡</h3><canvas ref={canvas} className="wc-share-image" role="img"
    aria-label={[card.work, card.chapter, card.title, card.excerpt, '出处 ' + card.sources + ' 处'].join(' · ')}/>
    <div className="wc-share-actions"><button type="button" disabled={!file} onClick={save}>保存图片</button>
      {file && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) && <button type="button" onClick={() =>
        navigator.share({ files: [file] }).catch(err => { if (err.name !== 'AbortError') setError('分享失败，请保存图片') })}>分享</button>}</div>
    {error && <p role="alert">{error}</p>}
  </>
}

export function AnswerShare(card: Card) {
  return <PreviewButton label="分享回答" className="wc-regenerate" dialogLabel="分享卡预览"
    content={() => <ShareCanvas card={card}/>}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M5 13v7h14v-7"/></svg>分享</PreviewButton>
}
