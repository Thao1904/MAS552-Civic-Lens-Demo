// Facade materials a building's walls can be changed to, drawn in code from a small recipe, so
// they need no image files and a material described in words ("terracotta with arched windows")
// can be drawn like the presets. Each tile is one bay of one floor (TILE_M square) and repeats
// over the walls in world space (building-edits.js), so a taller building gets more floors, not
// taller ones. The shader there adds what a repeating tile can't: weathering, window blinds that
// differ from window to window, and light that differs from wall to wall.
//
// A recipe:
//   name        a short name for it, e.g. 'terracotta'
//   pattern     the wall: brick, stone, panels, curtain (a glass curtain wall), boards, ribs
//               (ribbed metal), planted (a green wall) or plain (render, stucco, paint)
//   wall        the wall's main colour, '#rrggbb'
//   accent      mortar, joints, gaps or mullions
//   window      {shape: none | rect | arched | ribbon | full, width and height as a fraction of
//               the bay and the floor, count: windows across a bay, or panes for ribbon and full}
//   glass       the glass colour
//   frame       window frames and mullions
//   weathering  0 (new) to 1 (stained and patchy)

export const TILE_M = 3.5   // one floor, and one window bay across
const SIZE = 512             // pixels per tile
const SILL_Y = 0.88          // window bottoms, as a fraction of the tile from the top

const PATTERNS = ['brick', 'stone', 'panels', 'curtain', 'boards', 'ribs', 'planted', 'plain']
const SHAPES = ['none', 'rect', 'arched', 'ribbon', 'full']
const MASONRY = new Set(['brick', 'stone', 'plain', 'panels'])

export const PRESETS = {
  brick: {name: 'brick', pattern: 'brick', wall: '#94482f', accent: '#b9ad9b',
    window: {shape: 'rect', width: 0.5, height: 0.58, count: 1},
    glass: '#3b4a58', frame: '#ece7dc', weathering: 0.5},
  glass: {name: 'glass', pattern: 'curtain', wall: '#2c3742', accent: '#b9c1c8',
    window: {shape: 'full', width: 1, height: 0.8, count: 3},
    glass: '#55788f', frame: '#b9c1c8', weathering: 0.15},
  concrete: {name: 'concrete', pattern: 'panels', wall: '#a7a49d', accent: '#77746e',
    window: {shape: 'rect', width: 0.62, height: 0.5, count: 1},
    glass: '#34404b', frame: '#55585b', weathering: 0.75},
  stone: {name: 'stone', pattern: 'stone', wall: '#cdbf9f', accent: '#ad9f84',
    window: {shape: 'rect', width: 0.36, height: 0.68, count: 1},
    glass: '#34404b', frame: '#4a4237', weathering: 0.45},
  timber: {name: 'timber', pattern: 'boards', wall: '#94653b', accent: '#3a2919',
    window: {shape: 'rect', width: 0.46, height: 0.64, count: 1},
    glass: '#2f3a42', frame: '#2a2521', weathering: 0.4},
  metal: {name: 'metal panels', pattern: 'ribs', wall: '#a9afb5', accent: '#7c838a',
    window: {shape: 'ribbon', width: 1, height: 0.38, count: 4},
    glass: '#475a6a', frame: '#5a5f65', weathering: 0.2},
  green: {name: 'green wall', pattern: 'planted', wall: '#4d8434', accent: '#2a4a22',
    window: {shape: 'ribbon', width: 1, height: 0.34, count: 3},
    glass: '#384848', frame: '#383d36', weathering: 0},
}

export const TEXTURES = Object.entries(PRESETS).map(([key, {name}]) => [key, name])

const HEX = /^#[0-9a-f]{6}$/
const clamp = (value, min, max, fallback) =>
  Number.isFinite(+value) ? Math.min(max, Math.max(min, +value)) : fallback

// A recipe made safe to draw: anything missing or out of range falls back to plain concrete.
// Recipes come from Claude and from other people's rows, so nothing is trusted.
export const cleanRecipe = (recipe) => {
  if (!recipe || typeof recipe !== 'object') return null
  const base = PRESETS.concrete
  const color = (value, fallback) => (typeof value === 'string' && HEX.test(value.toLowerCase()) ? value.toLowerCase() : fallback)
  const window = recipe.window && typeof recipe.window === 'object' ? recipe.window : {}
  return {
    name: String(recipe.name || 'custom').slice(0, 20),
    pattern: PATTERNS.includes(recipe.pattern) ? recipe.pattern : 'plain',
    wall: color(recipe.wall, base.wall),
    accent: color(recipe.accent, base.accent),
    window: {
      shape: SHAPES.includes(window.shape) ? window.shape : 'rect',
      width: clamp(window.width, 0.1, 1, 0.5),
      height: clamp(window.height, 0.15, 0.8, 0.55),
      count: Math.round(clamp(window.count, 1, 4, 1)),
    },
    glass: color(recipe.glass, base.glass),
    frame: color(recipe.frame, base.frame),
    weathering: clamp(recipe.weathering, 0, 1, 0.4),
  }
}

// The recipe a look shows: a preset's, a custom one, or null for the building's own facade
export const recipeOf = (look) => {
  if (!look || !look.texture) return null
  if (look.texture === 'custom') return cleanRecipe(look.material)
  return PRESETS[look.texture] || null
}

// A small seeded random, so every phone draws the same bricks
const seeded = (text) => {
  let seed = 7
  for (const char of text) seed = (seed * 31 + char.charCodeAt(0)) % 2147483647
  seed = seed || 1
  return () => {
    seed = (seed * 16807) % 2147483647
    return (seed - 1) / 2147483646
  }
}

const shade = (hex, lightness, saturation = 0) => {
  const color = new THREE.Color(hex)
  color.offsetHSL(0, saturation, lightness)
  return `#${color.getHexString()}`
}

// Speckle over the whole tile, so flat areas don't look like plastic
const grain = (ctx, random, strength) => {
  const image = ctx.getImageData(0, 0, SIZE, SIZE)
  const {data} = image
  for (let i = 0; i < data.length; i += 4) {
    const n = (random() - 0.5) * strength
    data[i] += n
    data[i + 1] += n
    data[i + 2] += n
  }
  ctx.putImageData(image, 0, 0)
}

// Units with a recessed joint: lit along the top edge, shadowed along the bottom
const unit = (ctx, x, y, w, h, color) => {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = 'rgba(255,255,255,0.07)'
  ctx.fillRect(x, y, w, Math.max(1, h * 0.12))
  ctx.fillStyle = 'rgba(0,0,0,0.16)'
  ctx.fillRect(x, y + h - Math.max(1, h * 0.14), w, Math.max(1, h * 0.14))
}

const walls = {
  brick(ctx, r, {wall, accent}) {
    ctx.fillStyle = accent
    ctx.fillRect(0, 0, SIZE, SIZE)
    const rows = 44, across = 16
    const h = SIZE / rows, w = SIZE / across
    for (let row = 0; row < rows; row++) {
      const offset = row % 2 ? w / 2 : 0
      for (let i = -1; i < across; i++) {
        const dark = r() < 0.06 ? -0.08 : 0  // the odd overfired brick
        unit(ctx, i * w + offset + 1, row * h + 1, w - 2, h - 2,
          shade(wall, (r() - 0.5) * 0.09 + dark, (r() - 0.5) * 0.08))
      }
    }
    grain(ctx, r, 16)
  },

  stone(ctx, r, {wall, accent}) {
    ctx.fillStyle = accent
    ctx.fillRect(0, 0, SIZE, SIZE)
    const rows = 7, h = SIZE / rows, w = SIZE / 4
    for (let row = 0; row < rows; row++) {
      const offset = row % 2 ? w / 2 : 0
      for (let i = -1; i < 4; i++) unit(ctx, i * w + offset + 2, row * h + 2, w - 4, h - 4, shade(wall, (r() - 0.5) * 0.06))
    }
    grain(ctx, r, 20)
  },

  panels(ctx, r, {wall, accent}) {
    for (let i = 0; i < 2; i++) {
      for (let j = 0; j < 2; j++) {
        ctx.fillStyle = shade(wall, (r() - 0.5) * 0.05)
        ctx.fillRect(i * 256, j * 256, 256, 256)
      }
    }
    grain(ctx, r, 26)
    ctx.fillStyle = accent
    for (const at of [0, 256]) {
      ctx.fillRect(at - 2, 0, 4, SIZE)
      ctx.fillRect(0, at - 2, SIZE, 4)
    }
    ctx.fillRect(SIZE - 2, 0, 2, SIZE)
    ctx.fillRect(0, SIZE - 2, SIZE, 2)
  },

  curtain(ctx, r, {wall}) {
    ctx.fillStyle = wall  // spandrels; the glass covers the rest
    ctx.fillRect(0, 0, SIZE, SIZE)
    grain(ctx, r, 8)
  },

  boards(ctx, r, {wall, accent}) {
    const boards = 14, w = SIZE / boards
    for (let i = 0; i < boards; i++) {
      ctx.fillStyle = shade(wall, (r() - 0.5) * 0.12, (r() - 0.5) * 0.06)
      ctx.fillRect(i * w, 0, w, SIZE)
      for (let line = 0; line < 6; line++) {
        ctx.fillStyle = `rgba(40,25,10,${0.08 + r() * 0.14})`
        ctx.fillRect(i * w + r() * w, 0, 1 + r(), SIZE)
      }
      ctx.fillStyle = accent
      ctx.fillRect(i * w, 0, 3, SIZE)
      ctx.fillStyle = 'rgba(255,255,255,0.06)'
      ctx.fillRect(i * w + 3, 0, 2, SIZE)
    }
    grain(ctx, r, 12)
  },

  ribs(ctx, r, {wall, accent}) {
    for (let x = 0; x < SIZE; x += 32) {
      const rib = ctx.createLinearGradient(x, 0, x + 32, 0)
      rib.addColorStop(0, accent)
      rib.addColorStop(0.35, shade(wall, 0.08))
      rib.addColorStop(0.6, wall)
      rib.addColorStop(1, accent)
      ctx.fillStyle = rib
      ctx.fillRect(x, 0, 32, SIZE)
    }
    grain(ctx, r, 7)
  },

  planted(ctx, r, {wall, accent}) {
    ctx.fillStyle = accent
    ctx.fillRect(0, 0, SIZE, SIZE)
    for (let i = 0; i < 3200; i++) {
      const x = r() * SIZE, y = r() * SIZE, size = 3 + r() * 9
      ctx.fillStyle = shade(wall, (r() - 0.45) * 0.28, (r() - 0.5) * 0.1)
      ctx.beginPath()
      // Drawn again across the edges, so the tile repeats without seams
      for (const dx of [-SIZE, 0, SIZE]) {
        for (const dy of [-SIZE, 0, SIZE]) {
          ctx.moveTo(x + dx + size, y + dy)
          ctx.ellipse(x + dx, y + dy, size, size * 0.55, r() * Math.PI, 0, Math.PI * 2)
        }
      }
      ctx.fill()
    }
  },

  plain(ctx, r, {wall}) {
    ctx.fillStyle = wall
    ctx.fillRect(0, 0, SIZE, SIZE)
    grain(ctx, r, 22)
  },
}

// Glass: darker inside, reflecting the sky towards the top, with a soft diagonal sheen. Also
// marked on the mask, which tells the shader where the glass is.
const glass = (ctx, mask, path, {x, y, w, h}, color) => {
  const fill = ctx.createLinearGradient(0, y, 0, y + h)
  fill.addColorStop(0, shade(color, 0.16))
  fill.addColorStop(0.45, color)
  fill.addColorStop(1, shade(color, -0.06))
  ctx.save()
  path(ctx)
  ctx.clip()
  ctx.fillStyle = fill
  ctx.fillRect(x, y, w, h)
  const sheen = ctx.createLinearGradient(x, y, x + w, y + h)
  sheen.addColorStop(0.3, 'rgba(255,255,255,0)')
  sheen.addColorStop(0.42, 'rgba(255,255,255,0.10)')
  sheen.addColorStop(0.55, 'rgba(255,255,255,0)')
  ctx.fillStyle = sheen
  ctx.fillRect(x, y, w, h)
  ctx.restore()
  mask.fillStyle = 'white'
  path(mask)
  mask.fill()
}

// The shadow the lintel and one side of the reveal cast into a recessed window
const recess = (ctx, {x, y, w, h}, side = true) => {
  const top = ctx.createLinearGradient(0, y, 0, y + 26)
  top.addColorStop(0, 'rgba(0,0,0,0.45)')
  top.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = top
  ctx.fillRect(x, y, w, 26)
  if (!side) return
  const left = ctx.createLinearGradient(x, 0, x + 16, 0)
  left.addColorStop(0, 'rgba(0,0,0,0.3)')
  left.addColorStop(1, 'rgba(0,0,0,0)')
  ctx.fillStyle = left
  ctx.fillRect(x, y, 16, h)
}

// Frame bars: drawn on the tile, and taken off the glass on the mask
const bar = (ctx, mask, color, x, y, w, h) => {
  ctx.fillStyle = color
  ctx.fillRect(x, y, w, h)
  ctx.fillStyle = 'rgba(255,255,255,0.12)'
  ctx.fillRect(x, y, Math.max(1, w * 0.3), h)
  mask.fillStyle = 'black'
  mask.fillRect(x, y, w, h)
}

// One window opening: reveal, frame, glass, a mullion or transom, and a sill on masonry
const opening = (ctx, mask, recipe, x, y, w, h) => {
  const {frame, wall, pattern} = recipe
  const arched = recipe.window.shape === 'arched'
  const rise = arched ? w / 2 : 0
  const outline = (inset) => (c) => {
    c.beginPath()
    if (arched) {
      c.moveTo(x + inset, y + h - inset)
      c.lineTo(x + inset, y + rise)
      c.arc(x + w / 2, y + rise, w / 2 - inset, Math.PI, 0)
      c.lineTo(x + w - inset, y + h - inset)
      c.closePath()
    } else {
      c.rect(x + inset, y + inset, w - inset * 2, h - inset * 2)
    }
  }
  // Reveal: the wall's depth around the opening, darker than the face
  ctx.fillStyle = shade(wall, -0.22)
  outline(-6)(ctx)
  ctx.fill()
  ctx.fillStyle = frame
  outline(0)(ctx)
  ctx.fill()
  const box = {x: x + 7, y: y + 7, w: w - 14, h: h - 14}
  glass(ctx, mask, outline(7), box, recipe.glass)
  if (w > 110) bar(ctx, mask, frame, x + w / 2 - 3, y + rise + 4, 6, h - rise - 8)
  if (h > 220) bar(ctx, mask, frame, x + 4, y + rise + (h - rise) * 0.3, w - 8, 6)
  ctx.save()
  outline(7)(ctx)
  ctx.clip()
  recess(ctx, box)
  ctx.restore()
  if (MASONRY.has(pattern)) {
    ctx.fillStyle = shade(wall, 0.12, -0.1)
    ctx.fillRect(x - 14, y + h + 4, w + 28, 14)
    ctx.fillStyle = 'rgba(0,0,0,0.25)'
    ctx.fillRect(x - 14, y + h + 18, w + 28, 6)
  }
}

const windows = (ctx, mask, recipe) => {
  const {shape, width, height, count} = recipe.window
  if (shape === 'none') return
  const {frame, glass: color} = recipe
  if (shape === 'ribbon' || shape === 'full') {
    // A band of glass across the whole bay (and so the whole wall), or the whole wall above a
    // spandrel at each floor
    const top = shape === 'full' ? 0 : SIZE * (SILL_Y - height)
    const bottom = shape === 'full' ? SIZE * (1 - Math.max(0.12, 1 - height)) : SIZE * SILL_Y
    const box = {x: 0, y: top, w: SIZE, h: bottom - top}
    glass(ctx, mask, (c) => {
      c.beginPath()
      c.rect(box.x, box.y, box.w, box.h)
    }, box, color)
    if (shape === 'ribbon') recess(ctx, box, false)  // no side shadow: the band runs on
    for (let i = 0; i <= count; i++) bar(ctx, mask, frame, i * SIZE / count - 4, top, 8, bottom - top)
    bar(ctx, mask, frame, 0, top, SIZE, 6)
    bar(ctx, mask, frame, 0, bottom - 6, SIZE, 6)
    return
  }
  const total = SIZE * width
  const pier = Math.min(SIZE * 0.06, total * 0.15)
  const w = (total - (count - 1) * pier) / count
  const h = SIZE * height
  const y = SIZE * SILL_Y - h
  for (let i = 0; i < count; i++) opening(ctx, mask, recipe, (SIZE - total) / 2 + i * (w + pier), y, w, h)
}

const canvases = new Map()  // recipe → {preview, tile}
const textures = new Map()

const keyOf = recipe => JSON.stringify(recipe)

// The tile, drawn once per recipe: `preview` is opaque, for buttons; `tile` carries the glass in
// its alpha (half for glass, whole for wall), for the shader
const drawn = (recipe) => {
  const key = keyOf(recipe)
  if (!canvases.has(key)) {
    const canvas = () => Object.assign(document.createElement('canvas'), {width: SIZE, height: SIZE})
    const preview = canvas()
    const maskCanvas = canvas()
    const ctx = preview.getContext('2d', {willReadFrequently: true})
    const mask = maskCanvas.getContext('2d', {willReadFrequently: true})
    mask.fillStyle = 'black'
    mask.fillRect(0, 0, SIZE, SIZE)
    walls[recipe.pattern](ctx, seeded(key), recipe)
    windows(ctx, mask, recipe)

    const tile = canvas()
    const colors = ctx.getImageData(0, 0, SIZE, SIZE)
    const marks = mask.getImageData(0, 0, SIZE, SIZE).data
    for (let i = 3; i < colors.data.length; i += 4) colors.data[i] = marks[i - 1] > 127 ? 128 : 255
    tile.getContext('2d').putImageData(colors, 0, 0)
    canvases.set(key, {preview, tile})
  }
  return canvases.get(key)
}

// A small picture of the material, for its button
export const facadePreview = recipe => drawn(recipe).preview.toDataURL('image/jpeg', 0.8)

// The tile as a repeating three.js texture, made once per recipe
export const facadeTexture = (recipe, renderer) => {
  const key = keyOf(recipe)
  if (!textures.has(key)) {
    const texture = new THREE.CanvasTexture(drawn(recipe).tile)
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping
    texture.colorSpace = THREE.SRGBColorSpace
    texture.anisotropy = renderer ? renderer.capabilities.getMaxAnisotropy() : 4
    textures.set(key, texture)
  }
  return textures.get(key)
}
