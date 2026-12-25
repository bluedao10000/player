#!/usr/bin/env node
/**
 * Generic companion pack validator for apps/web/src/features/worlds/companion/packs/<work>/<char>
 * (and optional extra pack directories passed via CLI args).
 *
 * Generic checks applied to EVERY pack:
 * - Required files: character.json, atlas.json, atlas.png, fallback.png
 * - Schema version, workId/characterId matching directory path, assetVersion, baseFacing
 * - Valid defaultAction present in both character.json actions and atlas.json frameTags
 * - Exact PNG RGBA (8-bit colorType=6), atlas.meta.size matches PNG dimensions
 * - Every frame rect stays inside PNG bounds, has real transparent background (alphaMin === 0),
 *   opaque content (alphaMax >= 200), and non-empty pixels
 * - Every configured action references a valid atlas frameTag with matching frame duration lengths
 * - Complete moodMap coverage (calm, warm, flustered, sharp, guarded, wavering) and fallback config
 *
 * Specialized regression for Maomao (apothecary-diaries-s3-2026/maomao):
 * - Preserves exact calibrated 24-frame layout: idle(0-3), walk(4-11), shy(12-15), roll(16-23)
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const webRoot = path.resolve(__dirname, '..')
const defaultPacksRoot = path.join(webRoot, 'src', 'features', 'worlds', 'companion', 'packs')
const REQUIRED_MOODS = ['calm', 'warm', 'flustered', 'sharp', 'guarded', 'wavering']

function fail(packLabel, msg) {
  console.error(`[validate-companion-packs] FAIL (${packLabel}): ${msg}`)
  process.exit(1)
}

function decodePngRgba(buf, label) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (!buf.subarray(0, 8).equals(sig)) fail(label, 'Not a valid PNG signature')

  let offset = 8
  let width = 0
  let height = 0
  let bitDepth = 0
  let colorType = 0
  const idatChunks = []

  while (offset < buf.length) {
    const len = buf.readUInt32BE(offset)
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii')
    const data = buf.subarray(offset + 8, offset + 8 + len)
    offset += 12 + len
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]
      colorType = data[9]
    } else if (type === 'IDAT') {
      idatChunks.push(data)
    } else if (type === 'IEND') {
      break
    }
  }

  if (bitDepth !== 8 || colorType !== 6) {
    fail(label, `PNG must be 8-bit RGBA (colorType=6), got bitDepth=${bitDepth}, colorType=${colorType}`)
  }

  const raw = zlib.inflateSync(Buffer.concat(idatChunks))
  const bpp = 4
  const stride = width * bpp
  const pixels = Buffer.alloc(height * stride)

  const paeth = (a, b, c) => {
    const p = a + b - c
    const pa = Math.abs(p - a)
    const pb = Math.abs(p - b)
    const pc = Math.abs(p - c)
    if (pa <= pb && pa <= pc) return a
    if (pb <= pc) return b
    return c
  }

  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]
    const rowStart = y * (stride + 1) + 1
    const outStart = y * stride
    for (let x = 0; x < stride; x++) {
      const val = raw[rowStart + x]
      const a = x >= bpp ? pixels[outStart + x - bpp] : 0
      const b = y > 0 ? pixels[outStart - stride + x] : 0
      const c = x >= bpp && y > 0 ? pixels[outStart - stride + x - bpp] : 0
      let recon = val
      if (filter === 1) recon = (val + a) & 0xff
      else if (filter === 2) recon = (val + b) & 0xff
      else if (filter === 3) recon = (val + ((a + b) >> 1)) & 0xff
      else if (filter === 4) recon = (val + paeth(a, b, c)) & 0xff
      else if (filter !== 0) fail(label, `Unsupported PNG filter ${filter}`)
      pixels[outStart + x] = recon
    }
  }

  return { width, height, pixels }
}

function validatePackDir(packDir, expectedWorkId, expectedCharId) {
  const label = `${expectedWorkId ?? '?'}/${expectedCharId ?? path.basename(packDir)}`
  const requiredFiles = ['character.json', 'atlas.json', 'atlas.png', 'fallback.png']
  for (const file of requiredFiles) {
    if (!fs.existsSync(path.join(packDir, file))) {
      fail(label, `Missing required file: ${file}`)
    }
  }

  const config = JSON.parse(fs.readFileSync(path.join(packDir, 'character.json'), 'utf8'))
  const atlas = JSON.parse(fs.readFileSync(path.join(packDir, 'atlas.json'), 'utf8'))
  const atlasBuf = fs.readFileSync(path.join(packDir, 'atlas.png'))
  const fallbackBuf = fs.readFileSync(path.join(packDir, 'fallback.png'))

  if (config.schemaVersion !== 1) fail(label, `schemaVersion must be 1, got ${config.schemaVersion}`)
  if (!config.workId || !config.characterId) fail(label, 'Missing workId or characterId')
  if (expectedWorkId && config.workId !== expectedWorkId) {
    fail(label, `workId '${config.workId}' != directory '${expectedWorkId}'`)
  }
  if (expectedCharId && config.characterId !== expectedCharId) {
    fail(label, `characterId '${config.characterId}' != directory '${expectedCharId}'`)
  }
  if (typeof config.assetVersion !== 'string' || !config.assetVersion.trim()) {
    fail(label, 'Missing non-empty assetVersion')
  }
  if (config.baseFacing !== 'right' && config.baseFacing !== 'left') {
    fail(label, `Invalid baseFacing: ${config.baseFacing}`)
  }
  if (!config.defaultAction || !config.actions?.[config.defaultAction]) {
    fail(label, `defaultAction '${config.defaultAction}' missing from actions`)
  }
  if (!config.display || typeof config.display.frameHeightPx !== 'number' || config.display.frameHeightPx <= 0) {
    fail(label, 'Invalid display.frameHeightPx')
  }
  if (!config.fallback?.unknownAction) {
    fail(label, 'Missing fallback.unknownAction')
  }
  for (const mood of REQUIRED_MOODS) {
    if (!config.moodMap?.[mood]) fail(label, `Missing moodMap entry for '${mood}'`)
  }

  const frames = Array.isArray(atlas.frames) ? atlas.frames : Object.values(atlas.frames ?? {})
  if (frames.length === 0) fail(label, 'atlas.json has 0 frames')
  const tags = atlas.meta?.frameTags ?? []
  if (tags.length === 0) fail(label, 'atlas.json has 0 frameTags')

  const tagMap = new Map()
  for (const tag of tags) {
    if (typeof tag.name !== 'string' || !tag.name) fail(label, 'Empty frameTag name')
    if (tag.from < 0 || tag.to < tag.from || tag.to >= frames.length) {
      fail(label, `frameTag '${tag.name}' bounds ${tag.from}-${tag.to} out of range (0-${frames.length - 1})`)
    }
    tagMap.set(tag.name, tag)
  }

  if (!tagMap.has(config.defaultAction)) {
    fail(label, `atlas.json missing frameTag for defaultAction '${config.defaultAction}'`)
  }

  for (const [actName, actCfg] of Object.entries(config.actions)) {
    const tag = tagMap.get(actCfg.tag ?? actName)
    if (!tag) fail(label, `Action '${actName}' references missing atlas tag '${actCfg.tag ?? actName}'`)
    const tagLen = tag.to - tag.from + 1
    if (!Array.isArray(actCfg.frameDurationsMs) || actCfg.frameDurationsMs.length !== tagLen) {
      fail(label, `Action '${actName}' frameDurationsMs length (${actCfg.frameDurationsMs?.length}) != tag frames (${tagLen})`)
    }
    for (const d of actCfg.frameDurationsMs) {
      if (typeof d !== 'number' || d <= 0) fail(label, `Action '${actName}' has invalid duration ${d}`)
    }
    if (actCfg.anchorOffsets && actCfg.anchorOffsets.length !== tagLen) {
      fail(label, `Action '${actName}' anchorOffsets length != tag frames (${tagLen})`)
    }
  }

  const { width, height, pixels } = decodePngRgba(atlasBuf, `${label}/atlas.png`)
  if (atlas.meta?.size?.w !== width || atlas.meta?.size?.h !== height) {
    fail(label, `atlas.json meta.size (${atlas.meta?.size?.w}x${atlas.meta?.size?.h}) != PNG (${width}x${height})`)
  }

  for (let i = 0; i < frames.length; i++) {
    const f = frames[i].frame
    if (!f || f.x < 0 || f.y < 0 || f.w <= 0 || f.h <= 0 || f.x + f.w > width || f.y + f.h > height) {
      fail(label, `Frame #${i} rect out of bounds: ${JSON.stringify(f)}`)
    }
    let aMin = 255
    let aMax = 0
    let solidCount = 0
    for (let py = 0; py < f.h; py++) {
      const rowOff = (f.y + py) * width * 4
      for (let px = 0; px < f.w; px++) {
        const a = pixels[rowOff + (f.x + px) * 4 + 3]
        if (a < aMin) aMin = a
        if (a > aMax) aMax = a
        if (a >= 16) solidCount++
      }
    }
    if (aMin !== 0) fail(label, `Frame #${i} lacks transparent background (alphaMin=${aMin})`)
    if (aMax < 200) fail(label, `Frame #${i} lacks opaque character content (alphaMax=${aMax})`)
    if (solidCount < 64) fail(label, `Frame #${i} appears empty (solidPixels=${solidCount})`)
  }

  const fb = decodePngRgba(fallbackBuf, `${label}/fallback.png`)
  if (fb.width <= 0 || fb.height <= 0) fail(label, 'fallback.png has empty dimensions')

  // Specialized Maomao 24-frame regression (other characters are NOT forced into Maomao's 4 tags)
  if (config.workId === 'apothecary-diaries-s3-2026' && config.characterId === 'maomao') {
    if (frames.length !== 24) fail(label, `Maomao regression: expected 24 frames, got ${frames.length}`)
    const expected = [
      { name: 'idle', from: 0, to: 3 },
      { name: 'walk', from: 4, to: 11 },
      { name: 'shy', from: 12, to: 15 },
      { name: 'roll', from: 16, to: 23 },
    ]
    for (const exp of expected) {
      const found = tagMap.get(exp.name)
      if (!found || found.from !== exp.from || found.to !== exp.to) {
        fail(label, `Maomao regression: tag '${exp.name}' expected ${exp.from}-${exp.to}`)
      }
    }
  }

  const kb = (atlasBuf.length / 1024).toFixed(1)
  const fbKb = (fallbackBuf.length / 1024).toFixed(1)
  console.log(
    `[validate-companion-packs] PASS ${config.workId}/${config.characterId}@${config.assetVersion}: ` +
    `${frames.length} frames, tags=[${tags.map(t => `${t.name}:${t.from}-${t.to}`).join(', ')}], ` +
    `atlas=${width}x${height} (${kb} KB), fallback=${fb.width}x${fb.height} (${fbKb} KB)`,
  )
}

const cliArgs = process.argv.slice(2)
const onlyDirs = []
const extraDirs = []
for (let i = 0; i < cliArgs.length; i++) {
  if (cliArgs[i] === '--only' && cliArgs[i + 1]) {
    onlyDirs.push(cliArgs[++i])
  } else {
    extraDirs.push(cliArgs[i])
  }
}

let validated = 0
if (onlyDirs.length > 0) {
  for (const dir of onlyDirs) {
    validatePackDir(path.resolve(dir), undefined, undefined)
    validated++
  }
} else {
  if (fs.existsSync(defaultPacksRoot)) {
    for (const workDir of fs.readdirSync(defaultPacksRoot, { withFileTypes: true })) {
      if (!workDir.isDirectory()) continue
      const workPath = path.join(defaultPacksRoot, workDir.name)
      for (const charDir of fs.readdirSync(workPath, { withFileTypes: true })) {
        if (!charDir.isDirectory()) continue
        validatePackDir(path.join(workPath, charDir.name), workDir.name, charDir.name)
        validated++
      }
    }
  }

  for (const extra of extraDirs) {
    validatePackDir(path.resolve(extra), undefined, undefined)
    validated++
  }
}

if (validated === 0) {
  console.error('[validate-companion-packs] FAIL: No companion packs found')
  process.exit(1)
}
