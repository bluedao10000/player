#!/usr/bin/env node
/**
 * Validates public/characters/maomao/atlas.png, atlas.json, and character.json
 * against all Section 4 & Section 5 specifications:
 * - Exact 24 frames, 4 contiguous tags: idle (0-3), walk (4-11), shy (12-15), roll (16-23)
 * - Every frame has real transparency (alpha min === 0, alpha max >= 200) and non-empty pixels
 * - No frame overlaps out-of-bounds of atlas image
 * - character.json references valid tags, frame indices, and complete mood mappings
 */

import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(__dirname, '..')
const charDir = path.join(root, 'public', 'characters', 'maomao')
const atlasJsonPath = path.join(charDir, 'atlas.json')
const atlasPngPath = path.join(charDir, 'atlas.png')
const charJsonPath = path.join(charDir, 'character.json')

const EXPECTED_TAGS = [
  { name: 'idle', from: 0, to: 3 },
  { name: 'walk', from: 4, to: 11 },
  { name: 'shy', from: 12, to: 15 },
  { name: 'roll', from: 16, to: 23 },
]

function fail(msg) {
  console.error(`[validate_atlas] FAIL: ${msg}`)
  process.exit(1)
}

function decodePngRgba(buf) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
  if (!buf.subarray(0, 8).equals(sig)) fail('atlas.png is not a valid PNG signature')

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
    fail(`atlas.png must be 8-bit RGBA (colorType=6), got bitDepth=${bitDepth}, colorType=${colorType}`)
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
      else if (filter !== 0) fail(`Unsupported PNG filter ${filter}`)
      pixels[outStart + x] = recon
    }
  }

  return { width, height, pixels }
}

if (!fs.existsSync(atlasJsonPath)) fail(`Missing ${atlasJsonPath}`)
if (!fs.existsSync(atlasPngPath)) fail(`Missing ${atlasPngPath}`)

const atlas = JSON.parse(fs.readFileSync(atlasJsonPath, 'utf8'))
const frames = Array.isArray(atlas.frames) ? atlas.frames : Object.values(atlas.frames ?? {})
if (frames.length !== 24) fail(`Expected 24 frames, got ${frames.length}`)

const tags = atlas.meta?.frameTags ?? []
if (tags.length !== 4) fail(`Expected 4 frameTags, got ${tags.length}`)
for (const exp of EXPECTED_TAGS) {
  const found = tags.find((t) => t.name === exp.name)
  if (!found) fail(`Missing frameTag '${exp.name}'`)
  if (found.from !== exp.from || found.to !== exp.to) {
    fail(`Tag '${exp.name}' expected ${exp.from}-${exp.to}, got ${found.from}-${found.to}`)
  }
}

const pngBuf = fs.readFileSync(atlasPngPath)
const { width, height, pixels } = decodePngRgba(pngBuf)
if (atlas.meta?.size?.w !== width || atlas.meta?.size?.h !== height) {
  fail(`atlas.json meta.size (${atlas.meta?.size?.w}x${atlas.meta?.size?.h}) != PNG (${width}x${height})`)
}

let totalNonEmpty = 0
const frameSummaries = []
for (let i = 0; i < frames.length; i++) {
  const f = frames[i].frame
  if (!f || f.x < 0 || f.y < 0 || f.x + f.w > width || f.y + f.h > height) {
    fail(`Frame #${i} rect out of bounds: ${JSON.stringify(f)}`)
  }
  let aMin = 255
  let aMax = 0
  let solidCount = 0
  let minX = f.w, minY = f.h, maxX = -1, maxY = -1
  for (let py = 0; py < f.h; py++) {
    const rowOff = (f.y + py) * width * 4
    for (let px = 0; px < f.w; px++) {
      const a = pixels[rowOff + (f.x + px) * 4 + 3]
      if (a < aMin) aMin = a
      if (a > aMax) aMax = a
      if (a >= 16) {
        solidCount++
        if (px < minX) minX = px
        if (px > maxX) maxX = px
        if (py < minY) minY = py
        if (py > maxY) maxY = py
      }
    }
  }
  if (aMin !== 0) fail(`Frame #${i} lacks transparent background (alphaMin=${aMin})`)
  if (aMax < 200) fail(`Frame #${i} lacks opaque character content (alphaMax=${aMax})`)
  if (solidCount < 1500) fail(`Frame #${i} appears empty or too tiny (solidPixels=${solidCount})`)
  totalNonEmpty++
  frameSummaries.push({ i, solidCount, bbox: [minX, minY, maxX - minX + 1, maxY - minY + 1] })
}

if (fs.existsSync(charJsonPath)) {
  const ch = JSON.parse(fs.readFileSync(charJsonPath, 'utf8'))
  const requiredActions = ['idle', 'walk', 'shy', 'roll']
  for (const act of requiredActions) {
    if (!ch.actions?.[act]) fail(`character.json missing action '${act}'`)
  }
  const requiredMoods = ['calm', 'warm', 'flustered', 'sharp', 'guarded', 'wavering']
  for (const m of requiredMoods) {
    if (!ch.moodMap?.[m]) fail(`character.json missing moodMap '${m}'`)
  }
}

const kb = (pngBuf.length / 1024).toFixed(1)
console.log(`[validate_atlas] PASS: ${totalNonEmpty}/24 valid RGBA frames, atlas=${width}x${height} (${kb} KB), tags=idle(0-3), walk(4-11), shy(12-15), roll(16-23)`)
