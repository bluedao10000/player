import { useEffect, useRef, useState } from 'react'
import { useMessages, useReaderView } from '../i18n/provider'
import { PreviewButton } from './answer-research'

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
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
  const { t } = useMessages()
  const { locale } = useReaderView()
  const canvas = useRef<HTMLCanvasElement>(null)
  const [file, setFile] = useState<File>()
  const [error, setError] = useState('')
  useEffect(() => {
    const surface = canvas.current
    const ctx = surface?.getContext('2d')
    if (!surface || !ctx) { setError(t('workChat.imageError')); return }
    let current = true
    async function draw(surface: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
      await document.fonts.ready
      if (!current) return
      const style = getComputedStyle(surface)
      const color = (token: string) => style.getPropertyValue(token).trim()
      const width = 360, margin = 18, lineWidth = width - margin * 2
      const font = [color('--font'), '"Noto Sans CJK SC"', '"Noto Sans CJK JP"', '"Noto Sans CJK KR"', 'sans-serif'].filter(Boolean).join(', ')
      const display = [color('--display'), '"Noto Serif CJK SC"', '"Noto Serif CJK JP"', '"Noto Serif CJK KR"', 'serif'].filter(Boolean).join(', ')
      const rows: { value: string; font: string; y: number; color: string }[] = []
      let y = 22
      function block(value: string, face: string, height: number, max: number, ink: string) {
        ctx.font = face
        const lines: string[] = []
        let line = ''
        // Keep Latin words together. CJK text and oversized words wrap at grapheme boundaries.
        const tokens = value.match(/[\p{Script=Latin}\p{N}\p{M}’'-]+|\s+|[^\s]/gu) ?? []
        for (const token of tokens) {
          if (line && ctx.measureText(line + token).width > lineWidth) { lines.push(line.trimEnd()); line = '' }
          if (!line && !token.trim()) continue
          if (ctx.measureText(token).width <= lineWidth) line += token
          else for (const ch of letters(token)) {
            if (line && ctx.measureText(line + ch).width > lineWidth) { lines.push(line); line = '' }
            line += ch
          }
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
      ctx.fillText(t('brand.name'), margin, footerY)
      ctx.textAlign = 'right'; ctx.fillText(t('workChat.cited', { count: card.sources }), width - margin, footerY)
      surface.toBlob(blob => {
        if (!current) return
        if (blob) setFile(new File([blob], 'Folio-'+locale+'.png', { type: 'image/png' }))
        else setError(t('workChat.imageError'))
      }, 'image/png')
    }
    void draw(surface, ctx).catch(() => { if (current) setError(t('workChat.imageError')) })
    return () => { current = false }
  }, [card, locale, t])
  function save() {
    if (!file) return
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url; link.download = file.name; link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  return <><h3>{t('workChat.shareCard')}</h3><canvas ref={canvas} className="wc-share-image" role="img"
    aria-label={[card.work, card.chapter, card.title, card.excerpt, t('workChat.cited', { count: card.sources })].join(' · ')}/>
    <div className="wc-share-actions"><button type="button" disabled={!file} onClick={save}>{t('workChat.save')}</button>
      {file && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) && <button type="button" onClick={() =>
        navigator.share({ files: [file] }).catch(err => { if (err.name !== 'AbortError') setError(t('workChat.shareError')) })}>{t('workChat.share')}</button>}</div>
    {error && <p role="alert">{error}</p>}
  </>
}

export function AnswerShare(card: Card) {
  const { t } = useMessages()
  return <PreviewButton label={t('workChat.shareAnswer')} className="wc-regenerate" dialogLabel={t('workChat.shareCard')}
    content={() => <ShareCanvas card={card}/>}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M5 13v7h14v-7"/></svg>{t('workChat.share')}</PreviewButton>
}
