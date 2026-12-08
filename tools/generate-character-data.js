#!/usr/bin/env node
// Generates fox.json, platypus.json and patches panda.json, turtle.json
// from the new AssetRipper export at D:\Desktop\Dev\CompUCH-Ani\a\
// Run: node generate-character-data.js

const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const REPO_ROOT = path.join(__dirname, '..', '..', '..', '..') // resolves to CompUCH-Ani/
const EXPORT_SPRITE_DIR = path.join(REPO_ROOT, 'a', 'Assets', 'Sprite')
const EXPORT_TEXTURE_DIR = path.join(REPO_ROOT, 'a', 'Assets', 'Texture2D')
const OUTPUT_DATA_DIR = path.join(__dirname, '..', 'viewer', 'data', 'animals')
const OUTPUT_ASSET_DIR = path.join(__dirname, '..', 'viewer', 'assets')

// PathID → atlas filename mapping (determined from analysis of new export)
const PATH_ID_TO_ATLAS = {
  16: 'CharacterAnim_P7.png', // Fox main + Panda + Turtle portion (repacked)
  18: 'CharacterAnim_P8.png', // Platypus base + Fox Run/Walk/Victory (new atlas)
  51: 'FoxOutfits_P1.png',
  39: 'PlatypusOutfits_P2.png',
  75: 'PlatypusOutfits_P1.png',
  72: 'CharacterAnim_P6.png', // unchanged, for turtle patch reference
}

// Atlas pixel dimensions — used to clamp m_Rect rounding errors that push r coords 1px outside bounds
const ATLAS_DIMS = {
  'CharacterAnim_P6.png': { w: 4096, h: 4096 },
  'CharacterAnim_P7.png': { w: 4096, h: 4096 },
  'CharacterAnim_P8.png': { w: 2048, h: 2048 },
  'FoxOutfits_P1.png':    { w: 2048, h: 2048 },
  'PlatypusOutfits_P1.png': { w: 2048, h: 2048 },
  'PlatypusOutfits_P2.png': { w: 2048, h: 2048 },
}

// OutfitType assignments from Outfit.cs + game knowledge
const FOX_OUTFIT_TYPES   = { Headband: '2', Scarf: '0', FireTail: '3', DireWolf: '1', Zombie: null }
const PLATYPUS_OUTFIT_TYPES = { Cape: '0', Pan: '2', JesterBoots: '1', Toucan: '3', Zombie: null }

// Color variant definitions per outfit (from FoxArtMatcher/PlatypusArtMatcher GLB nodes)
const FOX_OUTFIT_VARIANTS = {
  Headband: ['', 'red', 'green', 'white'],
  Scarf:    ['', 'blue', 'teal', 'white'],
  FireTail: ['', 'blue', 'pink'],
  DireWolf: ['', 'invert', 'blue', 'pink'],
}
const PLATYPUS_OUTFIT_VARIANTS = {
  Cape:        ['', 'red', 'green', 'black'],
  Pan:         ['', 'gold', 'bronze'],
  JesterBoots: ['', 'pink', 'blue', 'red'],
  Toucan:      ['', 'yellow', 'blue', 'pink'],
}

// Approximate HSV shifts for each color keyword
const COLOR_HSV = {
  red:    { hueShift: -0.05, saturationShift: 0.1,  valueShift: 0,    contrastShift: 1 },
  green:  { hueShift: 0.28,  saturationShift: 0,    valueShift: 0,    contrastShift: 1 },
  blue:   { hueShift: -0.35, saturationShift: 0,    valueShift: 0,    contrastShift: 1 },
  white:  { hueShift: 0,     saturationShift: -0.9, valueShift: 0.3,  contrastShift: 1 },
  black:  { hueShift: 0,     saturationShift: -0.5, valueShift: -0.6, contrastShift: 1 },
  pink:   { hueShift: -0.17, saturationShift: -0.1, valueShift: 0.1,  contrastShift: 1 },
  teal:   { hueShift: 0.45,  saturationShift: 0,    valueShift: 0,    contrastShift: 1 },
  invert: { hueShift: 0.5,   saturationShift: 0,    valueShift: 0,    contrastShift: 1 },
  gold:   { hueShift: 0.1,   saturationShift: 0.25, valueShift: 0.2,  contrastShift: 1 },
  bronze: { hueShift: 0.06,  saturationShift: 0.1,  valueShift: -0.1, contrastShift: 1 },
  yellow: { hueShift: 0.15,  saturationShift: 0.1,  valueShift: 0,    contrastShift: 1 },
}

// ── Helpers ───────────────────────────────────────────────────────────────────

function makeGuid(name) {
  return crypto.createHash('md5').update(name).digest('hex')
}

// Handles both Fox_Idle_000 (underscore) and Panda_Couch.000 (dot) frame formats
function parseSpriteName(baseName) {
  let m = baseName.match(/^(.+)_(\d{3})$/)
  if (m) return { clipName: m[1], frameIndex: parseInt(m[2], 10), sep: '_' }
  m = baseName.match(/^(.+)\.(\d{3})$/)
  if (m) return { clipName: m[1], frameIndex: parseInt(m[2], 10), sep: '.' }
  return null
}

// Same as above, but for outfit sprites: {Prefix}_{CharKey}_{ClipSuffix}_{003} or .{003}
function parseOutfitSpriteName(baseName, charKey, prefix) {
  const tag = `${prefix}_${charKey}_`
  if (!baseName.startsWith(tag)) return null
  const rest = baseName.slice(tag.length)
  const parsed = parseSpriteName(rest)
  if (!parsed) return null
  return { clipName: `${charKey}_${parsed.clipName}`, frameIndex: parsed.frameIndex }
}

function processSprite(data) {
  const pathId = data.m_RD.m_Texture.m_PathID
  const atlas = PATH_ID_TO_ATLAS[pathId]
  if (!atlas) return null

  let rx = Math.round(data.m_Rect.m_X)
  let ry = Math.round(data.m_Rect.m_Y)
  let rw = Math.round(data.m_Rect.m_Width)
  let rh = Math.round(data.m_Rect.m_Height)
  // Clamp to atlas bounds — floating-point rounding in m_Rect can push the right/top edge 1px outside
  const atlasDim = ATLAS_DIMS[atlas]
  if (atlasDim) {
    rw = Math.min(rw, atlasDim.w - rx)
    rh = Math.min(rh, atlasDim.h - ry)
  }

  const physicsShape = data.m_PhysicsShape || []
  const verts = [], idx = []
  let offset = 0
  for (const polygon of physicsShape) {
    if (polygon.length < 3) { offset += polygon.length; continue }
    for (let i = 1; i < polygon.length - 1; i++) idx.push(offset, offset + i, offset + i + 1)
    for (const p of polygon) verts.push(p.m_X, p.m_Y)
    offset += polygon.length
  }

  if (verts.length === 0) {
    const ptu = data.m_PixelsToUnits || 100
    const w = rw / ptu, h = rh / ptu
    const px = data.m_Pivot?.m_X ?? 0.5, py = data.m_Pivot?.m_Y ?? 0
    verts.push(-px * w, -py * h, (1 - px) * w, -py * h, (1 - px) * w, (1 - py) * h, -px * w, (1 - py) * h)
    idx.push(0, 1, 2, 0, 2, 3)
  }

  const ptu = data.m_PixelsToUnits || 100
  const px = data.m_Pivot?.m_X ?? 0.5, py = data.m_Pivot?.m_Y ?? 0
  const dMinX = -px * rw / ptu
  const dMaxX = (1 - px) * rw / ptu
  const dMinY = -py * rh / ptu
  const dMaxY = (1 - py) * rh / ptu

  return { a: atlas, r: [rx, ry, rw, rh], d: [dMinX, dMaxX, dMinY, dMaxY], b: [dMinX, dMaxX, dMinY, dMaxY], v: verts, i: idx }
}

function loadSpriteFile(fileName) {
  const p = path.join(EXPORT_SPRITE_DIR, fileName + '.json')
  if (!fs.existsSync(p)) return null
  return JSON.parse(fs.readFileSync(p, 'utf8'))
}

// ── New character builder (Fox, Platypus) ─────────────────────────────────────

function buildNewCharacter(charKey, label, outfitTypes, outfitVariants) {
  console.log(`Building ${charKey}...`)
  const files = fs.readdirSync(EXPORT_SPRITE_DIR)
  const outfitPrefixes = Object.keys(outfitTypes).filter(k => outfitTypes[k])

  const spriteMap = {}
  const clipFrames = {}   // clipName → Map<frameIdx, guid>
  const outfitFrames = {} // prefix → clipName → Map<frameIdx, guid>
  for (const p of outfitPrefixes) outfitFrames[p] = {}

  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const base = file.slice(0, -5)

    const charPrefix = charKey + '_'
    if (base.startsWith(charPrefix)) {
      const parsed = parseSpriteName(base)
      if (!parsed) continue
      const raw = loadSpriteFile(base)
      if (!raw) continue
      const def = processSprite(raw)
      if (!def) continue
      const g = makeGuid(base)
      spriteMap[g] = def
      if (!clipFrames[parsed.clipName]) clipFrames[parsed.clipName] = new Map()
      clipFrames[parsed.clipName].set(parsed.frameIndex, g)
      continue
    }

    for (const prefix of outfitPrefixes) {
      const parsed = parseOutfitSpriteName(base, charKey, prefix)
      if (!parsed) continue
      const raw = loadSpriteFile(base)
      if (!raw) continue
      const def = processSprite(raw)
      if (!def) continue
      const g = makeGuid(base)
      spriteMap[g] = def
      if (!outfitFrames[prefix][parsed.clipName]) outfitFrames[prefix][parsed.clipName] = new Map()
      outfitFrames[prefix][parsed.clipName].set(parsed.frameIndex, g)
      break
    }
  }

  const SKIP = new Set([`${charKey}_Portrait`, `${charKey}_Cursor`, `${charKey}_Icon`])
  const clipNames = Object.keys(clipFrames).filter(c => !SKIP.has(c)).sort()

  const clips = {}
  const indexByGuid = {}
  let frameIdx = 0
  for (const clipName of clipNames) {
    const fm = clipFrames[clipName]
    const frames = [...fm.keys()].sort((a, b) => a - b).map(k => fm.get(k))
    clips[clipName] = { sampleRate: 12, loop: true, frames }
    for (const g of frames) { if (indexByGuid[g] == null) indexByGuid[g] = frameIdx++ }
  }

  const outfits = {}
  for (const [prefix, typeId] of Object.entries(outfitTypes)) {
    if (!typeId) continue
    if (!outfits[typeId]) outfits[typeId] = []

    outfits[typeId].push({
      label: 'default', outputSprites: Array(frameIdx).fill(null),
      hueShift: 0, saturationShift: 0, valueShift: 0, contrastShift: 1, layerNumber: 1,
    })

    for (const colorKey of (outfitVariants[prefix] || [''])) {
      const varLabel = colorKey ? `${prefix.toLowerCase()}-${colorKey}` : prefix.toLowerCase()
      const hsv = colorKey ? (COLOR_HSV[colorKey] || {}) : {}
      const outputSprites = Array(frameIdx).fill(null)

      for (const clipName of clipNames) {
        const baseFrameMap = clipFrames[clipName] || new Map()
        const outfitClipFrames = (outfitFrames[prefix] || {})[clipName] || new Map()
        for (const [fi, baseGuid] of baseFrameMap) {
          const si = indexByGuid[baseGuid]
          if (si == null) continue
          outputSprites[si] = outfitClipFrames.get(fi) ?? null
        }
      }

      outfits[typeId].push({
        label: varLabel, outputSprites,
        hueShift: hsv.hueShift ?? 0, saturationShift: hsv.saturationShift ?? 0,
        valueShift: hsv.valueShift ?? 0, contrastShift: hsv.contrastShift ?? 1,
        layerNumber: 1,
      })
    }
  }

  const sortedOutfits = {}
  for (const k of Object.keys(outfits).sort((a, b) => +a - +b)) sortedOutfits[k] = outfits[k]

  const atlases = {}
  for (const def of Object.values(spriteMap)) {
    if (!atlases[def.a]) atlases[def.a] = `./viewer/assets/${def.a}`
  }

  const defaultClip =
    clipNames.find(n => /victory/i.test(n) && !/flip/i.test(n)) ||
    clipNames.find(n => /idle/i.test(n)) || clipNames[0] || ''

  return { key: charKey.toLowerCase(), label, defaultClip, clipNames, clips, outfits: sortedOutfits, sprites: spriteMap, atlases, indexByGuid }
}

// ── Panda patch (preserve GUIDs, update P7 sprite coords) ────────────────────

function patchPanda() {
  console.log('Patching panda.json (P7 atlas coordinates)...')
  const panda = JSON.parse(fs.readFileSync(path.join(OUTPUT_DATA_DIR, 'panda.json'), 'utf8'))
  const newSprites = { ...panda.sprites }
  let newClipNames = []
  const newClips = { ...panda.clips }
  const newIndexByGuid = { ...panda.indexByGuid }
  let patched = 0, removed = 0

  for (const clipName of panda.clipNames) {
    const clip = panda.clips[clipName]
    const cleanName = clipName.replace(/\.anim$/, '')

    // Check if any sprite in this clip references the old P7
    const hasP7Sprite = clip.frames.some(g => panda.sprites[g]?.a === 'CharacterAnim_P7.png')
    if (!hasP7Sprite) { newClipNames.push(clipName); continue }

    // Try to find matching sprites in new export
    const testFile = `${cleanName}.000`
    if (!loadSpriteFile(testFile)) {
      // Clip removed from new export — drop it
      console.log(`  Removing obsolete clip: ${clipName}`)
      delete newClips[clipName]
      removed++
      continue
    }

    // Patch sprite coords
    for (let fi = 0; fi < clip.frames.length; fi++) {
      const oldGuid = clip.frames[fi]
      const oldSprite = panda.sprites[oldGuid]
      if (!oldSprite || oldSprite.a !== 'CharacterAnim_P7.png') continue
      const spriteFile = `${cleanName}.${String(fi).padStart(3, '0')}`
      const raw = loadSpriteFile(spriteFile)
      if (!raw) continue
      const newDef = processSprite(raw)
      if (!newDef) continue
      newSprites[oldGuid] = newDef
      patched++
    }
    newClipNames.push(clipName)
  }

  // Add new clips from new export that didn't exist in old panda.json
  const NEW_CLIPS = ['Panda_TransCrouch', 'Panda_TransLookUp', 'Panda_Walk']
  for (const newClipName of NEW_CLIPS) {
    if (panda.clipNames.some(c => c.replace(/\.anim$/, '') === newClipName)) continue
    const frames = []
    let fi = 0
    while (true) {
      const spriteFile = `${newClipName}.${String(fi).padStart(3, '0')}`
      const raw = loadSpriteFile(spriteFile)
      if (!raw) break
      const def = processSprite(raw)
      if (!def) break
      const g = makeGuid(spriteFile)
      newSprites[g] = def
      if (newIndexByGuid[g] == null) newIndexByGuid[g] = Object.keys(newIndexByGuid).length
      frames.push(g)
      fi++
    }
    if (frames.length > 0) {
      console.log(`  Adding new clip ${newClipName} (${frames.length} frames)`)
      newClips[newClipName] = { sampleRate: 12, loop: true, frames }
      newClipNames.push(newClipName)
    }
  }

  console.log(`  Patched ${patched} sprites, removed ${removed} obsolete clips`)
  return { ...panda, clipNames: newClipNames, clips: newClips, sprites: newSprites, indexByGuid: newIndexByGuid }
}

// ── Turtle patch (preserve GUIDs, update P7 clips, remove obsolete ones) ──────

function patchTurtle() {
  console.log('Patching turtle.json (P7 clips)...')
  const turtle = JSON.parse(fs.readFileSync(path.join(OUTPUT_DATA_DIR, 'turtle.json'), 'utf8'))
  const newSprites = { ...turtle.sprites }
  const newClips = { ...turtle.clips }
  let newClipNames = [...turtle.clipNames]
  const newIndexByGuid = { ...turtle.indexByGuid }
  let patched = 0

  // Clips that were on old P7 (now replaced by new P7)
  const OLD_P7_CLIPS = ['Turtle_Crouch_Down.anim', 'Turtle_Crouch_Up.anim', 'Turtle_Crouch.anim',
    'Turtle_Victory_Flip.anim', 'Turtle_Victory.anim', 'Turtle_Walk.anim']

  for (const clipName of OLD_P7_CLIPS) {
    const clip = turtle.clips[clipName]
    if (!clip) continue
    const cleanName = clipName.replace(/\.anim$/, '')
    // Check if new export has this clip
    const testFile = `${cleanName}.000`
    const testRaw = loadSpriteFile(testFile)

    if (!testRaw) {
      // Clip was removed from game; remove from turtle.json
      console.log(`  Removing obsolete clip: ${clipName}`)
      newClipNames = newClipNames.filter(n => n !== clipName)
      delete newClips[clipName]
      continue
    }

    // Update sprite coords for this clip
    for (let fi = 0; fi < clip.frames.length; fi++) {
      const oldGuid = clip.frames[fi]
      const spriteFile = `${cleanName}.${String(fi).padStart(3, '0')}`
      const raw = loadSpriteFile(spriteFile)
      if (!raw) continue
      const newDef = processSprite(raw)
      if (!newDef) continue
      newSprites[oldGuid] = newDef
      patched++
    }
  }

  // Add new clip Turtle_TransCrouch (exists in new P7, not in old turtle.json)
  if (!turtle.clips['Turtle_TransCrouch']) {
    const frames = []
    let fi = 0
    while (true) {
      const spriteFile = `Turtle_TransCrouch.${String(fi).padStart(3, '0')}`
      const raw = loadSpriteFile(spriteFile)
      if (!raw) break
      const def = processSprite(raw)
      if (!def) break
      const g = makeGuid(spriteFile)
      newSprites[g] = def
      if (newIndexByGuid[g] == null) newIndexByGuid[g] = Object.keys(newIndexByGuid).length
      frames.push(g)
      fi++
    }
    if (frames.length > 0) {
      console.log(`  Adding new clip Turtle_TransCrouch (${frames.length} frames)`)
      newClips['Turtle_TransCrouch'] = { sampleRate: 12, loop: false, frames }
      newClipNames.push('Turtle_TransCrouch')
      // Extend outfit outputSprites arrays
      for (const typeVariants of Object.values(turtle.outfits || {})) {
        for (const variant of typeVariants) {
          const needed = Math.max(...Object.values(newIndexByGuid)) + 1
          while (variant.outputSprites.length < needed) variant.outputSprites.push(null)
        }
      }
    }
  }

  console.log(`  Patched ${patched} turtle P7 sprites`)
  return { ...turtle, clipNames: newClipNames, clips: newClips, sprites: newSprites, indexByGuid: newIndexByGuid }
}

// ── Copy PNG atlases ──────────────────────────────────────────────────────────

function copyAtlases() {
  const toCopy = ['CharacterAnim_P7.png', 'CharacterAnim_P8.png', 'FoxOutfits_P1.png', 'PlatypusOutfits_P1.png', 'PlatypusOutfits_P2.png']
  for (const name of toCopy) {
    const src = path.join(EXPORT_TEXTURE_DIR, name)
    const dst = path.join(OUTPUT_ASSET_DIR, name)
    if (fs.existsSync(src)) { fs.copyFileSync(src, dst); console.log(`Copied ${name}`) }
    else console.warn(`Missing atlas: ${src}`)
  }
}

// ── Main ──────────────────────────────────────────────────────────────────────

function main() {
  // Generate Fox (new character)
  const fox = buildNewCharacter('Fox', 'Fox', FOX_OUTFIT_TYPES, FOX_OUTFIT_VARIANTS)
  fox.key = 'fox'
  fs.writeFileSync(path.join(OUTPUT_DATA_DIR, 'fox.json'), JSON.stringify(fox, null, 2))
  console.log(`fox.json: ${fox.clipNames.length} clips, ${Object.keys(fox.sprites).length} sprites`)

  // Generate Platypus (new character)
  const platypus = buildNewCharacter('Platypus', 'Platypus', PLATYPUS_OUTFIT_TYPES, PLATYPUS_OUTFIT_VARIANTS)
  platypus.key = 'platypus'
  fs.writeFileSync(path.join(OUTPUT_DATA_DIR, 'platypus.json'), JSON.stringify(platypus, null, 2))
  console.log(`platypus.json: ${platypus.clipNames.length} clips, ${Object.keys(platypus.sprites).length} sprites`)

  // Patch Panda (P7 atlas changed)
  const panda = patchPanda()
  fs.writeFileSync(path.join(OUTPUT_DATA_DIR, 'panda.json'), JSON.stringify(panda, null, 2))
  console.log(`panda.json saved`)

  // Patch Turtle (P7 clips updated)
  const turtle = patchTurtle()
  fs.writeFileSync(path.join(OUTPUT_DATA_DIR, 'turtle.json'), JSON.stringify(turtle, null, 2))
  console.log(`turtle.json: ${turtle.clipNames.length} clips`)

  // Copy new PNG atlases to viewer assets
  copyAtlases()

  console.log('\nDone! Add fox and platypus to index.json manually.')
}

main()
