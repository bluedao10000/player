import sharp from 'sharp'

// These are presentation uses. Published scenes and characters keep their existing IDs.
export const artPlacements = {
  hero: { size: '1536x1024', brief: '作品入口横幅：用环境远景建立这个版本的氛围，识别主体置于中右，左侧留连续低细节区。', desktop: [720,300], phone: [358,202] },
  cover: { size: '1024x1536', brief: '作品封面：纵向组织环境和主体，缩为小封面时仍有辨识度。', desktop: [256,384], phone: [112,168] },
  chapter: { size: '1536x1024', brief: '章节主视觉：用环境和可见行动交代本话开局，主体与地点在小图中仍清楚。', desktop: [640,360], phone: [358,225] },
  scene: { size: '1536x1024', brief: '场景切片：只取段落中的一个瞬间，让读者从人物视线、动作和相对位置读懂正在发生什么。', desktop: [550,344], phone: [358,225] },
  detail: { size: '1536x1024', brief: '世界观或道具细节：近距离表现原段确认的形状、持有者或地点。金额、标志和文字由页面排版。', desktop: [400,300], phone: [240,240] },
  environment: { size: '1536x1024', brief: '世界观环境：用广角远景交代地貌、建筑或室内动线与尺度，让空间本身成为主体。', desktop: [640,360], phone: [358,225] },
  portrait: { size: '1024x1024', brief: '出场头像：清楚呈现人物轮廓，面部、发型和可辨配饰置于圆形头像安全区。', desktop: [358,358], phone: [52,52] },
  reference: { size: '1024x1536', brief: '角色基准：用中性光呈现全身或半身，轮廓与衣装结构完整可辨，背景素净。', desktop: [300,450], phone: [180,270] },
  expression: { size: '1024x1024', brief: '角色表情：头肩近景，让眉眼和嘴角的变化清晰可辨，背景保持简洁。', desktop: [358,358], phone: [240,240] },
  action: { size: '1536x1024', brief: '角色动作：用中景或全身构图交代发力和运动方向，保留手、脚和关键道具的活动空间。', desktop: [500,350], phone: [260,210] },
  interaction: { size: '1536x1024', brief: '双人互动：同一镜头容纳两人，交代双方的视线、距离和动作的相互影响，让两张脸与关键手势分别可辨。', desktop: [550,344], phone: [358,225] },
} as const

export type ArtPlacement = keyof typeof artPlacements

export const identityConstraint = '角色身份以对应参考为准，核对脸部特征、发型与发色、眼睛、体态、标志性服装及角色专属道具。'
export const narrativeConstraint = '镜头远近与角度、动作与表情、人物相对位置、视线和互动关系由本段剧情与图片用途决定。场景环境和情绪以本段依据为准。不照抄参考图站姿。'

export function referenceBinding(left?: string, right?: string) {
  return right
    ? `参考图左侧为${left}，右侧为${right}。分别比对两人的身份特征；成品使用一幅完整镜头。`
    : left ? `角色参考对应${left}。` : ''
}

export type ArtAnchor = {
  chapter: string
  scene: string
  place: string
  source: string
  quote: string
  cast: string[]
}

export function anchorInstructions(anchor: ArtAnchor) {
  return [
    '本图对应' + [anchor.chapter, anchor.scene, anchor.place].join(' · ') + '。',
    '以下引文只作事实核对。不得将文字写入原画。引文：' + anchor.quote,
    anchor.cast.length ? '本段有据出场：' + anchor.cast.join('、') + '。' : '',
    '只绘制引文能够支持的行为。未发生的动作、后续情节和无依据的物件均不入画。',
  ].filter(Boolean).join('\n')
}

export async function layoutArtifacts(input: string | Buffer, use: ArtPlacement, focus: number, title: string) {
  const { desktop, phone } = artPlacements[use]
  const layouts = [desktop, phone]
  const subject = title.replace(/[<>&]/g, '')
  const image = sharp(input)
  const { width, height } = await image.metadata()
  const panels = await Promise.all(layouts.map(async ([w, h]) => {
    const scale = Math.max(w / width!, h / height!)
    const resizedW = Math.max(w, Math.ceil(width! * scale)), resizedH = Math.max(h, Math.ceil(height! * scale))
    const cut = image.clone().resize(resizedW, resizedH, { fit: 'fill' }).extract({
      left: Math.round((resizedW - w) / 2), top: Math.round((resizedH - h) * focus / 100), width: w, height: h,
    })
    return cut.jpeg({ quality: 90 }).toBuffer()
  }))
  const examples = await Promise.all(panels.map(async (panel, i) => {
    const [w, h] = layouts[i]
    if (use === 'hero' || use === 'chapter' || use === 'scene') {
      const title = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><defs><linearGradient id="shade"><stop stop-color="#111" stop-opacity=".64"/><stop offset=".78" stop-color="#111" stop-opacity="0"/></linearGradient></defs><rect width="${w}" height="${h}" fill="url(#shade)"/><text x="16" y="${h - 22}" fill="white" font-family="sans-serif" font-weight="bold" font-size="${w > 400 ? 29 : 22}">${subject}</text></svg>`)
      return sharp(panel).composite([{ input: title }]).png().toBuffer()
    }
    return panel
  }))
  const preview = await sharp({ create: { width: desktop[0], height: desktop[1] + 12 + phone[1], channels: 3, background: '#17181f' } })
    .composite([{ input: examples[0], left: 0, top: 0 }, { input: examples[1], left: 0, top: desktop[1] + 12 }]).jpeg({ quality: 90 }).toBuffer()
  return { desktop: panels[0], phone: panels[1], reviewPreview: preview }
}
