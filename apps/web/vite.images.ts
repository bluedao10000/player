import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

import { imageBuildConfig } from './sites/cn/config.ts'
export { imageBuildConfig }

export function verifySite(dir: string, { img, media }: ReturnType<typeof imageBuildConfig>) {
  const seen = new Set<string>()
  for (const file of readdirSync(dir, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(js|mjs|html|css|json)$/i.test(file)) continue
    const body = readFileSync(join(dir, file), 'utf8')
    if (/\.example(?![a-z0-9.-])/i.test(body)) throw new Error('Reserved hostname in ' + file)
    for (const [origin] of body.matchAll(/https?:\/\/(?:img|media)\.[\w.:-]+/gi)) {
      if (origin !== img && origin !== media) throw new Error('Unexpected image origin in ' + file)
      seen.add(origin)
    }
  }
  if (!seen.has(img) || !seen.has(media)) throw new Error('Missing production image origins in site output')
}
