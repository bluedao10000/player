import { qrMatrix, drawQr } from '../../lib/qr'
import { cardUrl } from './share-url'
import { track } from '../analytics/events'
import { useEffect, useRef, useState } from 'react'
import { PreviewButton } from './answer-research'
import { isMood, moodLabels } from './roleplay-mood'

const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })
function letters(value: string) {
  return Array.from(graphemes.segment(value), part => part.segment)
}

export function shareExcerpt(answer: string, limit = 150) {
  const first = answer.trim().split(/\r?\n\s*\n/u, 1)[0].replace(/\s+/gu, ' ')
  const chars = letters(first)
  return chars.length > limit ? chars.slice(0, limit - 1).join('') + '…' : first
}

type Quote = { number: number; excerpt: string; cue?: string }
type ShareTurn = { mode: string; answer?: string; cue?: string }

// Resolve only when the preview opens. Earlier questions never enter the card.
export function priorQuotes(turns: ShareTurn[], target: ShareTurn): Quote[] {
  const quotes: Quote[] = []
  for (const turn of turns) {
    if (turn === target) return quotes
    if (turn.mode === 'acting' && turn.answer?.trim()) {
      quotes.push({ number: quotes.length + 1, excerpt: shareExcerpt(turn.answer), cue: turn.cue?.trim() })
    }
  }
  return []
}

type Card = {
  work: string; chapter: string; sharePath: string; excerpt: string
  speaker?: string; question?: string; cue?: string; mood?: string; earlier?: () => Quote[]
}

function ShareCanvas({ card }: { card: Card }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [earlier] = useState(() => card.earlier?.() ?? [])
  const [format, setFormat] = useState<'single' | 'dialogue' | 'pair'>('single')
  const [index, setIndex] = useState(earlier.length - 1)
  const prior = format === 'pair' ? earlier[index] : undefined
  const include = format === 'dialogue'
  const [question, setQuestion] = useState(() => shareExcerpt(card.question || '', 64))
  const [excerpt, setExcerpt] = useState(card.excerpt)
  const title = include && question.trim() ? question.trim() : card.speaker || '和 Folio 聊剧情'
  const context = [card.work, card.chapter, include && card.speaker].filter(Boolean).join(' · ')
  const mood = isMood(card.mood) ? moodLabels[card.mood] : ''
  const credit = card.speaker ? ['AI 同人演绎', prior ? '' : mood].filter(Boolean).join(' · ') : ''
  const cue = card.cue?.trim() ? '— ' + card.cue.trim() : ''
  const href = cardUrl(window.location.origin, card.sharePath, Boolean(card.speaker))
  const previewed = useRef(false)
  useEffect(() => {
    if (!previewed.current) track('share_card_preview')
    previewed.current = true
  }, [])
  const [file, setFile] = useState<File>()
  const [error, setError] = useState('')
  useEffect(() => {
    setFile(undefined)
    setError('')
    const surface = canvas.current
    const ctx = surface?.getContext('2d')
    if (!surface || !ctx) { setError('无法生成图片'); return }
    let current = true
    async function draw(surface: HTMLCanvasElement, ctx: CanvasRenderingContext2D) {
      if (!href) throw Error('Missing public link')
      const [qr] = await Promise.all([qrMatrix(href), document.fonts.ready])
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
      if (credit) block(credit, '600 13px ' + font, 18, 1, color('--sky'))
      block(context, '13px ' + font, 19, 2, color('--muted'))
      block(title, '600 21px ' + display, 29, 3, color('--text'))
      if (prior) {
        block('第 ' + prior.number + ' 轮', '600 13px ' + font, 19, 1, color('--sky'))
        if (prior.cue) block('— ' + prior.cue, '13px ' + font, 20, 2, color('--muted'))
        block(prior.excerpt, '15px ' + font, 24, 12, color('--muted'))
        y += 8
        block('第 ' + (earlier.length + 1) + ' 轮', '600 13px ' + font, 19, 1, color('--sky'))
      }
      if (cue) block(cue, '13px ' + font, 20, 2, color('--muted'))
      block(excerpt, '15px ' + font, 24, 12, color('--muted'))
      const footerY = y + 12, height = footerY + 128
      surface.width = width * 3
      surface.height = height * 3
      ctx.scale(3, 3)
      const gradient = ctx.createLinearGradient(0, 0, width, height)
      gradient.addColorStop(0, color('--raised')); gradient.addColorStop(1, color('--page'))
      ctx.fillStyle = gradient; ctx.fillRect(0, 0, width, height)
      ctx.textBaseline = 'top'
      for (const row of rows) { ctx.fillStyle = row.color; ctx.font = row.font; ctx.fillText(row.value, margin, row.y) }
      ctx.fillStyle = color('--dim'); ctx.fillRect(margin, y, lineWidth, .5)
      ctx.fillStyle = color('--text')
      ctx.font = '600 21px ' + display
      ctx.fillText('Folio 时光', margin, footerY + 14)
      ctx.font = '14px ' + font
      ctx.fillText(card.speaker ? '扫码进入这一幕，和角色聊聊' : '扫码打开作品，聊聊剧情', margin, footerY + 50)
      ctx.fillStyle = color('--muted')
      ctx.font = '12px ' + font
      ctx.fillText(new URL(href).hostname.replace(/^www\./, ''), margin, footerY + 78, 190)
      drawQr(ctx, qr, width - margin, footerY + 56)
      surface.toBlob(blob => {
        if (!current) return
        if (blob) setFile(new File([blob], 'Folio-回答.png', { type: 'image/png' }))
        else setError('无法生成图片')
      }, 'image/png')
    }
    void draw(surface, ctx).catch(() => { if (current) setError('无法生成图片') })
    return () => { current = false }
  }, [credit, context, title, cue, excerpt, href, card.speaker, prior, earlier.length, format, question])
  function save() {
    if (!file) return
    const url = URL.createObjectURL(file)
    const link = document.createElement('a')
    link.href = url; link.download = file.name; link.click()
    track('share_card_save')
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
  if (!href) return <p role="status">请从公开站点打开分享卡。</p>
  return <><h3>分享卡预览</h3>
    <div className="wc-share-edit">
      {earlier.length > 0 ? <>
        <label>分享内容<select value={format} onChange={e => {
          setFile(undefined)
          setFormat(e.target.value === 'pair' ? 'pair' : e.target.value === 'dialogue' ? 'dialogue' : 'single')
        }}>
          <option value="single">角色单句</option>
          {card.question && <option value="dialogue">问答 · 附上我的话</option>}
          <option value="pair">前后呼应 · 两句角色台词</option>
        </select></label>
        {prior && <label>选择前一句<select value={index} onChange={e => {
          setFile(undefined)
          setIndex(Number(e.target.value))
        }}>{earlier.map((item, i) => <option key={item.number} value={i}>第 {item.number} 轮　{shareExcerpt(item.excerpt, 18)}</option>)}</select></label>}
      </> : card.question && <label><input type="checkbox" checked={include} onChange={e => {
        setFile(undefined)
        setFormat(e.target.checked ? 'dialogue' : 'single')
      }}/> 附上我的话</label>}
      {include && <input aria-label="我的话" value={question} maxLength={100} onChange={e => {
        setFile(undefined)
        setQuestion(e.target.value)
      }}/>}
      <label>回复摘录<textarea rows={2} maxLength={220} value={excerpt} onChange={e => { setFile(undefined); setExcerpt(e.target.value) }}/></label>
      <small>请先检查图片中的私人信息。扫码只打开公开内容。</small>
    </div>
    <canvas ref={canvas} className="wc-share-image" role="img"
    aria-label={[credit, context, title, prior?.cue, prior?.excerpt, cue, excerpt].filter(Boolean).join(' · ')}/>
    <div className="wc-share-actions"><button type="button" disabled={!file || !excerpt.trim()} onClick={save}>保存图片</button>
      {file && excerpt.trim() && typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) && <button type="button" onClick={() =>
        navigator.share({ files: [file] }).then(() => track('share_card_share')).catch(err => { if (err.name !== 'AbortError') setError('分享失败，请保存图片') })}>分享</button>}</div>
    {error && <p role="alert">{error}</p>}
  </>
}

export function AnswerShare(card: Card) {
  return <PreviewButton label={card.speaker ? "分享角色回复" : "分享回答"} className="wc-regenerate" dialogLabel="分享卡预览"
    content={() => <ShareCanvas card={card}/>}><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M12 15V3m-5 5 5-5 5 5M5 13v7h14v-7"/></svg>分享</PreviewButton>
}
