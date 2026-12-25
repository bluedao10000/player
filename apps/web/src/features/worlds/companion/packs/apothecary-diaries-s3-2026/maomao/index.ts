import configJson from './character.json'
import atlasJson from './atlas.json'
import atlasUrl from './atlas.png?url'
import fallbackUrl from './fallback.png?url'
import type { AsepriteAtlas, CharacterPackageConfig, LoadedCompanionPack } from '../../../types'

const pack: LoadedCompanionPack = {
  assetKey: 'apothecary-diaries-s3-2026/maomao',
  config: configJson as unknown as CharacterPackageConfig,
  atlas: atlasJson as unknown as AsepriteAtlas,
  atlasUrl,
  fallbackUrl,
}

export default pack
