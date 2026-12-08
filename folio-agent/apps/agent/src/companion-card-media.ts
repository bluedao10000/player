import { createHash } from 'node:crypto'
import sharp from 'sharp'

export const companionMediaLabel = 'AI 导读插画'
export const companionXMP = 'http://www.tc260.org.cn/ns/AIGC/1.0/'
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

export type CompanionRendition = {
  kind: 'phone' | 'desktop' | 'thumbnail'
  mime: 'image/webp'
  width: number
  height: number
  sha: string
  body: string
  badge_sha: string
  metadata: Record<string, string>
}

export async function companionRenditions(original: Buffer, originalSHA: string, slot: number, round: number,
  portrait: boolean, providerID: string): Promise<CompanionRendition[]> {
  if (!/^[a-f0-9]{64}$/.test(originalSHA) || hash(original) !== originalSHA) throw Error('原图摘要不一致')
  const sizes = portrait ? { phone: [400,400], desktop: [640,640], thumbnail: [240,240] }
    : { phone: [480,320], desktop: [768,432], thumbnail: [240,160] }
  return Promise.all((Object.entries(sizes) as [CompanionRendition['kind'], number[]][]).map(async ([kind,[width,height]]) => {
    const metadata = {
      Label: '1',
      ContentProducer: '火山引擎方舟 Seedream',
      ProduceID: providerID,
      ReservedCode1: originalSHA,
      ContentPropagator: 'Folio 时光',
      PropagateID: `folio-${slot}-${round}-${kind}`,
      ReservedCode2: '',
    }
    const escaped = JSON.stringify(metadata).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;')
    const xmp = `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:TC260="${companionXMP}"><TC260:AIGC>${escaped}</TC260:AIGC></rdf:Description></rdf:RDF></x:xmpmeta>`
    // Draw the badge after sizing. Every deliverable has its own readable mark.
    const badge = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="132" height="26"><rect width="132" height="26" fill="#121620"/><text x="66" y="18" font-family="Noto Sans CJK SC, PingFang SC, sans-serif" font-size="14" font-weight="bold" fill="#fff" text-anchor="middle">${companionMediaLabel}</text></svg>`)
    const region = {left:width-132,top:height-26,width:132,height:26}
    const reference = await sharp(badge).removeAlpha().raw().toBuffer()
    if (reference.filter(channel => channel >= 220).length < 120) throw Error('显式标识字体未正确渲染')
    const prepared = await sharp(original, {limitInputPixels: 12_000_000})
      .rotate().resize(width,height,{fit:'contain',background:'#121620'}).removeAlpha().toBuffer()
    const data = await sharp(prepared).composite([{input:badge,left:region.left,top:region.top}])
      .withXmp(xmp).webp({lossless:true}).toBuffer()
    const info = await sharp(data).metadata()
    const decoded = await sharp(data).extract(region).removeAlpha().raw().toBuffer()
    if (data.length > 1_200_000 || info.format !== 'webp' || info.width !== width || info.height !== height ||
      !info.xmp?.includes(Buffer.from(escaped)) || !reference.equals(decoded)) throw Error('衍生图回读校验失败')
    return {kind,mime:'image/webp',width,height,sha:hash(data),body:data.toString('base64'),badge_sha:hash(decoded),metadata}
  }))
}
