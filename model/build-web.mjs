// Builds the web version of the Kendall Square model for the streetscape mode.
//
//   model/source/  full-size model from the Kendall Square Model project (same local frame:
//                  metres, x = east, y = up (above sea level), z = south, origin -71.084, 42.364)
//   src/assets/city/
//     buildings.glb   textures reduced (what you see from afar), Draco geometry
//     textures/       each building's texture at full source size, loaded by the app only for
//                     the buildings near you (city/texture-streamer.js)
//     textures.json   which file is which building's (by material name), and its size
//     ground.glb      the vector ground plan (flat-coloured layers from Rhino), Draco geometry
//     trees.json      where each tree on the site stands, its type, size and colours (the app
//                     builds the trees, src/city/city-trees.js)
//     street.glb      street furniture on the site (lights, benches, ...), GPU-instanced
//     walk.png        walk map, one pixel per CELL m: 0 walkable, 255 building, 128 outside the
//                     boundary (rows go north to south, columns west to east)
//     siteplan.jpg    top-down site plan on the same grid as walk.png, coloured like the ground
//     city.json       grid, boundary, ground heights and the starting point
//
// Usage: node model/build-web.mjs

import fs from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import draco3d from 'draco3dgltf'
import {NodeIO} from '@gltf-transform/core'
import {ALL_EXTENSIONS, KHRMaterialsUnlit} from '@gltf-transform/extensions'
import {dedup, draco, flatten, instance, prune, weld} from '@gltf-transform/functions'

const SRC = 'model/source'
const OUT = 'src/assets/city'

const CELL = 0.5               // walk map and site plan resolution, metres
const BOUNDARY_MARGIN = 40     // walkable margin around the buildings, metres
const HEIGHT_STEP = 5          // ground height grid spacing, metres
const CUT_HEIGHTS = [0.4, 1.0, 1.7]  // section cuts above the ground that make building walls
// Building textures come in two sizes. buildings.glb carries every building's texture at this
// fraction of the source's width and height, always loaded: 0.5 ≈ 20 MP ≈ 110 MB of GPU memory
// (phones keep textures at ~5 bytes per pixel with mipmaps, so this is the main lever on
// crashes). Near you, the app swaps in the full-size source texture from textures/, within a
// budget (city/texture-streamer.js). The app also frees the decoded copies once uploaded
// (city-textures.js). The source photos are ~13 cm per pixel; nothing sharper exists.
const BUILDING_TEXTURE_SCALE = 0.5
const JPEG_QUALITY = 85
// Trees and street furniture: only what stands within this distance of the walk map's edge is
// kept (the rest is never seen up close, and the trees alone are ~2.8 M triangles)
const PROPS_MARGIN = 60
// Starting point: Kendall/MIT station plaza, facing north
const SPAWN = {lon: -71.0863, lat: 42.3624, yawDeg: 0}

// ---------- local frame (same as the Kendall Square Model scripts) ----------
const ORIGIN = {lon: -71.084, lat: 42.364}
const A = 6378137
const E2 = 6.69437999014e-3
const ecef = (lon, lat) => {
  const l = lon * Math.PI / 180
  const p = lat * Math.PI / 180
  const n = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2)
  return [n * Math.cos(p) * Math.cos(l), n * Math.cos(p) * Math.sin(l), n * (1 - E2) * Math.sin(p)]
}
const O = ecef(ORIGIN.lon, ORIGIN.lat)
const sl = Math.sin(ORIGIN.lon * Math.PI / 180)
const cl = Math.cos(ORIGIN.lon * Math.PI / 180)
const sp = Math.sin(ORIGIN.lat * Math.PI / 180)
const cp = Math.cos(ORIGIN.lat * Math.PI / 180)
// lon/lat -> local [x (east), z (south)]
const toLocal = (lon, lat) => {
  const [x, y, z] = ecef(lon, lat)
  const d = [x - O[0], y - O[1], z - O[2]]
  const east = -sl * d[0] + cl * d[1]
  const north = -sp * cl * d[0] - sp * sl * d[1] + cp * d[2]
  return [east, -north]
}

// ---------- reading ----------
const io = new NodeIO()
  .registerExtensions(ALL_EXTENSIONS)
  .registerDependencies({'draco3d.encoder': await draco3d.createEncoderModule()})
const buildings = await io.read(`${SRC}/KendallSquare_buildings.glb`)
const ground = await io.read(`${SRC}/KendallSquare_ground_vector_draped.glb`)
const trees = await io.read(`${SRC}/KendallSquare_trees.glb`)
const street = await io.read(`${SRC}/KendallSquare_street.glb`)

const applyMatrix = (m, x, y, z) => [
  m[0] * x + m[4] * y + m[8] * z + m[12],
  m[1] * x + m[5] * y + m[9] * z + m[13],
  m[2] * x + m[6] * y + m[10] * z + m[14],
]

// Every triangle of a document in world space: calls fn(a, b, c, i0, i1, i2, primitive)
const forEachTriangle = (doc, fn) => {
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const m = node.getWorldMatrix()
    for (const prim of mesh.listPrimitives()) {
      const pos = prim.getAttribute('POSITION').getArray()
      const world = []
      for (let i = 0; i < pos.length; i += 3) world.push(applyMatrix(m, pos[i], pos[i + 1], pos[i + 2]))
      const idx = prim.getIndices()?.getArray() ?? [...world.keys()]
      for (let i = 0; i < idx.length; i += 3) {
        fn(world[idx[i]], world[idx[i + 1]], world[idx[i + 2]], idx[i], idx[i + 1], idx[i + 2], prim)
      }
    }
  }
}

// ---------- grid ----------
let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
const buildingPoints = []
forEachTriangle(buildings, (...pts) => {
  for (const p of pts.slice(0, 3)) {
    minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0])
    minZ = Math.min(minZ, p[2]); maxZ = Math.max(maxZ, p[2])
    buildingPoints.push([p[0], p[2]])
  }
})

// Convex hull of the buildings in plan (monotone chain), counter-clockwise in x/z
const convexHull = (points) => {
  const pts = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const half = (list) => {
    const out = []
    for (const p of list) {
      while (out.length >= 2 && cross(out[out.length - 2], out[out.length - 1], p) <= 0) out.pop()
      out.push(p)
    }
    out.pop()
    return out
  }
  return [...half(pts), ...half(pts.reverse())]
}
const hull = convexHull(buildingPoints)

// Distance from a point to the hull: 0 inside, else to the nearest edge
const distanceToHull = (x, z) => {
  let inside = true
  let best = Infinity
  for (let i = 0; i < hull.length; i++) {
    const [ax, az] = hull[i], [bx, bz] = hull[(i + 1) % hull.length]
    const ex = bx - ax, ez = bz - az
    if (ex * (z - az) - ez * (x - ax) < 0) inside = false
    const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / (ex * ex + ez * ez)))
    best = Math.min(best, Math.hypot(x - ax - t * ex, z - az - t * ez))
  }
  return inside ? 0 : best
}
// The ground's extent, from its geometry
const GROUND_EXTENT = {xmin: Infinity, xmax: -Infinity, zmin: Infinity, zmax: -Infinity}
forEachTriangle(ground, (...pts) => {
  for (const p of pts.slice(0, 3)) {
    GROUND_EXTENT.xmin = Math.min(GROUND_EXTENT.xmin, p[0]); GROUND_EXTENT.xmax = Math.max(GROUND_EXTENT.xmax, p[0])
    GROUND_EXTENT.zmin = Math.min(GROUND_EXTENT.zmin, p[2]); GROUND_EXTENT.zmax = Math.max(GROUND_EXTENT.zmax, p[2])
  }
})
const X0 = Math.max(GROUND_EXTENT.xmin, Math.floor((minX - BOUNDARY_MARGIN) / 10) * 10)
const X1 = Math.min(GROUND_EXTENT.xmax, Math.ceil((maxX + BOUNDARY_MARGIN) / 10) * 10)
const Z0 = Math.max(GROUND_EXTENT.zmin, Math.floor((minZ - BOUNDARY_MARGIN) / 10) * 10)
const Z1 = Math.min(GROUND_EXTENT.zmax, Math.ceil((maxZ + BOUNDARY_MARGIN) / 10) * 10)
const COLS = Math.round((X1 - X0) / CELL)
const ROWS = Math.round((Z1 - Z0) / CELL)
console.log(`grid ${COLS} x ${ROWS} cells of ${CELL} m, x ${X0}..${X1}, z ${Z0}..${Z1}`)

// Fills cells whose centre lies inside a 2D triangle (x, z), calling fn(col, row, w0, w1, w2)
const rasterTriangle = (a, b, c, cell, x0, z0, cols, rows, fn) => {
  const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1])
  if (Math.abs(area) < 1e-12) return
  const c0 = Math.max(0, Math.floor((Math.min(a[0], b[0], c[0]) - x0) / cell))
  const c1 = Math.min(cols - 1, Math.ceil((Math.max(a[0], b[0], c[0]) - x0) / cell))
  const r0 = Math.max(0, Math.floor((Math.min(a[1], b[1], c[1]) - z0) / cell))
  const r1 = Math.min(rows - 1, Math.ceil((Math.max(a[1], b[1], c[1]) - z0) / cell))
  for (let r = r0; r <= r1; r++) {
    const pz = z0 + (r + 0.5) * cell
    for (let col = c0; col <= c1; col++) {
      const px = x0 + (col + 0.5) * cell
      const w0 = ((b[0] - px) * (c[1] - pz) - (c[0] - px) * (b[1] - pz)) / area
      const w1 = ((c[0] - px) * (a[1] - pz) - (a[0] - px) * (c[1] - pz)) / area
      const w2 = 1 - w0 - w1
      if (w0 >= -1e-9 && w1 >= -1e-9 && w2 >= -1e-9) fn(col, r, w0, w1, w2)
    }
  }
}

// ---------- ground: heights and the site plan image ----------
// The vector ground is stacked layers (base, sidewalk, road, markings, ...) a few cm apart, each
// following the ground surface. Where layers overlap, the highest is the one you see and stand on.
const H_COLS = Math.round((X1 - X0) / HEIGHT_STEP) + 1
const H_ROWS = Math.round((Z1 - Z0) / HEIGHT_STEP) + 1
const heights = new Float32Array(H_COLS * H_ROWS).fill(NaN)
const plan = Buffer.alloc(COLS * ROWS * 3)
const planTop = new Float32Array(COLS * ROWS).fill(-Infinity)

// Layer colours: linear base colour factors, written to the image as sRGB
const toSrgb = v => Math.round(255 * (v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055))
const layerColour = new Map()
for (const material of ground.getRoot().listMaterials()) {
  layerColour.set(material, material.getBaseColorFactor().slice(0, 3).map(toSrgb))
}
forEachTriangle(ground, (a, b, c, i0, i1, i2, prim) => {
  const tri = [[a[0], a[2]], [b[0], b[2]], [c[0], c[2]]]
  const y = (w0, w1, w2) => w0 * a[1] + w1 * b[1] + w2 * c[1]
  // Heights on the coarse grid (sample points are grid nodes, so shift by half a step)
  rasterTriangle(...tri, HEIGHT_STEP, X0 - HEIGHT_STEP / 2, Z0 - HEIGHT_STEP / 2, H_COLS, H_ROWS,
    (col, row, w0, w1, w2) => {
      const i = row * H_COLS + col
      const h = y(w0, w1, w2)
      if (Number.isNaN(heights[i]) || h > heights[i]) heights[i] = h
    })
  // Site plan colours: the top layer at each cell
  const colour = layerColour.get(prim.getMaterial())
  rasterTriangle(...tri, CELL, X0, Z0, COLS, ROWS, (col, row, w0, w1, w2) => {
    const i = row * COLS + col
    const h = y(w0, w1, w2)
    if (h <= planTop[i]) return
    planTop[i] = h
    plan[i * 3] = colour[0]; plan[i * 3 + 1] = colour[1]; plan[i * 3 + 2] = colour[2]
  })
})
const missingHeights = heights.filter(Number.isNaN).length
if (missingHeights) throw new Error(`${missingHeights} ground height samples are off the ground mesh`)

const groundHeight = (x, z) => {
  const fx = Math.min(H_COLS - 1.001, Math.max(0, (x - X0) / HEIGHT_STEP))
  const fz = Math.min(H_ROWS - 1.001, Math.max(0, (z - Z0) / HEIGHT_STEP))
  const c = Math.floor(fx), r = Math.floor(fz), tx = fx - c, tz = fz - r
  const h = (cc, rr) => heights[rr * H_COLS + cc]
  return (h(c, r) * (1 - tx) + h(c + 1, r) * tx) * (1 - tz) + (h(c, r + 1) * (1 - tx) + h(c + 1, r + 1) * tx) * tz
}

// ---------- walk map ----------
const FREE = 0, OUTSIDE = 128, BLOCKED = 255
const walk = new Uint8Array(COLS * ROWS)
const cellOf = (x, z) => [Math.floor((x - X0) / CELL), Math.floor((z - Z0) / CELL)]
const block = (x, z) => {
  const [c, r] = cellOf(x, z)
  if (c >= 0 && r >= 0 && c < COLS && r < ROWS) walk[r * COLS + c] = BLOCKED
}

// 1. Footprints of the modelled buildings
const modelled = new Set(buildings.getRoot().listNodes().map(n => n.getExtras()?.BldgID).filter(Boolean))
const footprints = JSON.parse(fs.readFileSync(`${SRC}/footprints_kendall.geojson`, 'utf8')).features
  .filter(f => modelled.has(f.properties.BldgID))
let footprintCells = 0
for (const f of footprints) {
  const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates
  for (const rings of polygons) {
    const local = rings.map(ring => ring.map(([lon, lat]) => toLocal(lon, lat)))
    const xs = local[0].map(p => p[0]), zs = local[0].map(p => p[1])
    const [c0, r0] = cellOf(Math.min(...xs), Math.min(...zs))
    const [c1, r1] = cellOf(Math.max(...xs), Math.max(...zs))
    for (let r = Math.max(0, r0); r <= Math.min(ROWS - 1, r1); r++) {
      const pz = Z0 + (r + 0.5) * CELL
      for (let c = Math.max(0, c0); c <= Math.min(COLS - 1, c1); c++) {
        const px = X0 + (c + 0.5) * CELL
        let inside = false  // even-odd over all rings, so courtyards (holes) stay open
        for (const ring of local) {
          for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
            const [xi, zi] = ring[i], [xj, zj] = ring[j]
            if ((zi > pz) !== (zj > pz) && px < (xj - xi) * (pz - zi) / (zj - zi) + xi) inside = !inside
          }
        }
        if (inside) { walk[r * COLS + c] = BLOCKED; footprintCells++ }
      }
    }
  }
}
console.log(`footprints: ${footprints.length} of ${modelled.size} modelled buildings, ${footprintCells} cells`)

// 2. Section cuts through every building mesh, for pieces without a footprint (kiosks, canopy
//    columns, walls) and for walls that stand outside their footprint
let cutSegments = 0
forEachTriangle(buildings, (a, b, c) => {
  const g = groundHeight((a[0] + b[0] + c[0]) / 3, (a[2] + b[2] + c[2]) / 3)
  for (const cut of CUT_HEIGHTS) {
    const y = g + cut
    const pts = []
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      if ((p[1] - y) * (q[1] - y) < 0) {
        const t = (y - p[1]) / (q[1] - p[1])
        pts.push([p[0] + (q[0] - p[0]) * t, p[2] + (q[2] - p[2]) * t])
      }
    }
    if (pts.length < 2) continue
    cutSegments++
    const [p, q] = pts
    const steps = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) / (CELL / 5)) + 1
    for (let i = 0; i <= steps; i++) block(p[0] + (q[0] - p[0]) * i / steps, p[1] + (q[1] - p[1]) * i / steps)
  }
})
console.log(`section cuts: ${cutSegments} wall segments`)

// 3. Boundary: BOUNDARY_MARGIN m around the buildings' convex hull, and the grid's edge
for (let r = 0; r < ROWS; r++) {
  for (let c = 0; c < COLS; c++) {
    const edge = r === 0 || c === 0 || r === ROWS - 1 || c === COLS - 1
    if (edge || distanceToHull(X0 + (c + 0.5) * CELL, Z0 + (r + 0.5) * CELL) > BOUNDARY_MARGIN) {
      walk[r * COLS + c] = OUTSIDE
    }
  }
}

// 4. Spawn, then everything not reachable from it on foot (enclosed interiors) is blocked
let [spawnX, spawnZ] = toLocal(SPAWN.lon, SPAWN.lat)
{
  let [sc, sr] = cellOf(spawnX, spawnZ)
  if (walk[sr * COLS + sc] !== FREE) {
    let best = null
    for (let r = 0; r < ROWS; r++) for (let c = 0; c < COLS; c++) {
      if (walk[r * COLS + c] !== FREE) continue
      const d = (c - sc) ** 2 + (r - sr) ** 2
      if (!best || d < best.d) best = {c, r, d}
    }
    ;[sc, sr] = [best.c, best.r]
  }
  spawnX = X0 + (sc + 0.5) * CELL
  spawnZ = Z0 + (sr + 0.5) * CELL
  const reached = new Uint8Array(COLS * ROWS)
  const stack = [sr * COLS + sc]
  reached[stack[0]] = 1
  while (stack.length) {
    const i = stack.pop()
    const c = i % COLS
    for (const j of [i - COLS, i + COLS, c > 0 ? i - 1 : -1, c < COLS - 1 ? i + 1 : -1]) {
      if (j >= 0 && j < walk.length && !reached[j] && walk[j] === FREE) { reached[j] = 1; stack.push(j) }
    }
  }
  let enclosed = 0
  for (let i = 0; i < walk.length; i++) if (walk[i] === FREE && !reached[i]) { walk[i] = BLOCKED; enclosed++ }
  console.log(`spawn ${spawnX.toFixed(1)}, ${spawnZ.toFixed(1)}; ${enclosed} enclosed cells blocked`)
}

// ---------- writing ----------
fs.mkdirSync(OUT, {recursive: true})
await sharp(Buffer.from(walk), {raw: {width: COLS, height: ROWS, channels: 1}}).png({compressionLevel: 9}).toFile(`${OUT}/walk.png`)

// Site plan: buildings drawn as a dark figure-ground over the ground plan, outside the boundary
// faded out
for (let i = 0; i < walk.length; i++) {
  for (let k = 0; k < 3; k++) {
    if (walk[i] === BLOCKED) plan[i * 3 + k] = Math.round(plan[i * 3 + k] * 0.25 + 40)
    else if (walk[i] === OUTSIDE) plan[i * 3 + k] = Math.round(plan[i * 3 + k] * 0.35 + 20)
  }
}
await sharp(plan, {raw: {width: COLS, height: ROWS, channels: 3}}).jpeg({quality: 78}).toFile(`${OUT}/siteplan.jpg`)

const round2 = v => Math.round(v * 100) / 100
fs.writeFileSync(`${OUT}/city.json`, JSON.stringify({
  note: 'Generated by model/build-web.mjs. Local frame: metres, x = east, y = up (above sea level), z = south.',
  origin: ORIGIN,
  grid: {x0: X0, z0: Z0, cell: CELL, cols: COLS, rows: ROWS},
  // The walkable area is everything within boundary.margin m of this hull (walk.png has it baked)
  boundary: {hull: hull.map(([x, z]) => [round2(x), round2(z)]), margin: BOUNDARY_MARGIN},
  spawn: {x: round2(spawnX), z: round2(spawnZ), yawDeg: SPAWN.yawDeg},
  heights: {x0: X0, z0: Z0, step: HEIGHT_STEP, cols: H_COLS, rows: H_ROWS, cm: [...heights].map(h => Math.round(h * 100))},
}))

// Textures: shrink and re-encode as JPEG (at full size, keep the source JPEG as it is)
const shrink = async (doc, scale) => {
  if (scale >= 1) return
  for (const tex of doc.getRoot().listTextures()) {
    const [w, h] = tex.getSize()
    const image = await sharp(Buffer.from(tex.getImage()))
      .resize(Math.max(16, Math.round(w * scale)), Math.max(16, Math.round(h * scale)))
      .jpeg({quality: JPEG_QUALITY, mozjpeg: true}).toBuffer()
    tex.setImage(new Uint8Array(image)).setMimeType('image/jpeg')
  }
}

// Photo textures already carry their light and shade, and the ground plan is flat colour: draw
// them unlit (also cheaper on phones)
const makeUnlit = (doc) => {
  const unlit = doc.createExtension(KHRMaterialsUnlit)
  for (const material of doc.getRoot().listMaterials()) material.setExtension('KHR_materials_unlit', unlit.createUnlit())
}

// Full-size building textures, one file per building, before they are shrunk for the GLB. The
// source JPEGs are copied as they are (no re-encoding).
fs.rmSync(`${OUT}/textures`, {recursive: true, force: true})
fs.mkdirSync(`${OUT}/textures`)
const fullTextures = {}
buildings.getRoot().listMaterials().forEach((material, i) => {
  const texture = material.getBaseColorTexture()
  if (!texture || texture.getMimeType() !== 'image/jpeg') return
  const file = `textures/${String(i).padStart(3, '0')}.jpg`
  fs.writeFileSync(`${OUT}/${file}`, texture.getImage())
  const [width, height] = texture.getSize()
  fullTextures[material.getName()] = {file, width, height}
})
fs.writeFileSync(`${OUT}/textures.json`, JSON.stringify({
  note: 'Generated by model/build-web.mjs: full-size building textures by material name.',
  textures: fullTextures,
}))
console.log(`full-size building textures: ${Object.keys(fullTextures).length}`)

makeUnlit(buildings)
await shrink(buildings, BUILDING_TEXTURE_SCALE)
// No dedup: each building keeps its own material and texture, for later edits to existing buildings
await buildings.transform(weld(), prune(), draco())
await io.write(`${OUT}/buildings.glb`, buildings)

makeUnlit(ground)
await ground.transform(weld(), prune(), draco())
await io.write(`${OUT}/ground.glb`, ground)

// Drops the meshes (after flatten(), every mesh node sits at the scene root with its world
// transform) whose position is more than PROPS_MARGIN m outside the walk map
const cropToSite = (doc) => {
  let kept = 0, dropped = 0
  for (const node of doc.getRoot().listNodes()) {
    if (!node.getMesh()) continue
    const [x, , z] = node.getWorldTranslation()
    if (x < X0 - PROPS_MARGIN || x > X1 + PROPS_MARGIN || z < Z0 - PROPS_MARGIN || z > Z1 + PROPS_MARGIN) {
      node.dispose()
      dropped++
    } else kept++
  }
  return {kept, dropped}
}

// Triangles a document draws per frame, counting every instance
const trianglesDrawn = (doc) => {
  let total = 0
  for (const node of doc.getRoot().listNodes()) {
    const mesh = node.getMesh()
    if (!mesh) continue
    const instancing = node.getExtension('EXT_mesh_gpu_instancing')
    const copies = instancing ? instancing.getAttribute('TRANSLATION').getCount() : 1
    for (const prim of mesh.listPrimitives()) {
      const idx = prim.getIndices()
      total += copies * (idx ? idx.getCount() : prim.getAttribute('POSITION').getCount()) / 3
    }
  }
  return Math.round(total)
}

// Trees: the source's crowns are procedural (Kendall Square Model scripts/tree-models.mjs), about
// 8,000 triangles each, far too many to draw ~4,000 of on a phone. So the app builds them itself
// with a copy of that generator (src/trees/), in three levels of detail by distance
// (src/city/city-trees.js), and only each tree's placement goes here: trees.json, one row per
// tree [x, y, z, yaw, type, crown form, variant, multi-stem, crown base, crown height, crown
// width x, crown width z, trunk width, trunk height, leaf colour, bark colour], with the types,
// forms and colours (linear RGB, as in the source materials) listed once.
const treeData = {types: [], shapes: [], colors: [], trees: []}
const indexOf = (list, value) => {
  const key = JSON.stringify(value)
  let i = list.findIndex(v => JSON.stringify(v) === key)
  if (i < 0) i = list.push(value) - 1
  return i
}
const round = (v, digits = 2) => Math.round(v * 10 ** digits) / 10 ** digits
let treesDropped = 0
for (const node of trees.getRoot().listNodes()) {
  const crown = node.listChildren().find(child => child.getName().endsWith('_crown'))
  const trunk = node.listChildren().find(child => child.getName().endsWith('_trunk'))
  if (!crown || !trunk) continue
  const [x, y, z] = node.getWorldTranslation()
  if (x < X0 - PROPS_MARGIN || x > X1 + PROPS_MARGIN || z < Z0 - PROPS_MARGIN || z > Z1 + PROPS_MARGIN) {
    treesDropped++
    continue
  }
  // Crown mesh "<type>_<form>_v<variant>_s<shade>", trunk mesh "<type>_trunk[_multi_v<n>]"
  const [, type, shape, variant] = crown.getMesh().getName().match(/^(Tree_[A-Za-z]+)_([A-Za-z]+)_v(\d+)_s\d+$/)
  const multi = trunk.getMesh().getName().includes('multi') ? 1 : 0
  const colorOf = (mesh, leaves) => {
    const prim = mesh.listPrimitives().find(p => Boolean(p.getAttribute('COLOR_0')) === leaves)
    return prim.getMaterial().getBaseColorFactor().slice(0, 3).map(v => round(v, 3))
  }
  const q = node.getRotation()
  const crownScale = crown.getScale()
  const trunkScale = trunk.getScale()
  treeData.trees.push([
    round(x), round(y), round(z), round(2 * Math.atan2(q[1], q[3]), 3),
    indexOf(treeData.types, type), indexOf(treeData.shapes, shape), +variant - 1, multi,
    round(crown.getTranslation()[1]), round(crownScale[1]), round(crownScale[0]), round(crownScale[2]),
    round(trunkScale[0]), round(trunkScale[1]),
    indexOf(treeData.colors, colorOf(crown.getMesh(), true)), indexOf(treeData.colors, colorOf(trunk.getMesh(), false)),
  ])
}
fs.writeFileSync(`${OUT}/trees.json`, JSON.stringify(treeData))
if (fs.existsSync(`${OUT}/trees.glb`)) fs.rmSync(`${OUT}/trees.glb`)
console.log(`trees: ${treeData.trees.length} kept, ${treesDropped} off the site`)

// Street furniture: ~1,900 elements share 168 meshes
await street.transform(dedup(), flatten())
const streetCrop = cropToSite(street)
await street.transform(weld(), instance({min: 2}), prune())
console.log(`street: ${streetCrop.kept} kept, ${streetCrop.dropped} off the site; ${trianglesDrawn(street)} triangles drawn`)
await io.write(`${OUT}/street.glb`, street)

for (const f of fs.readdirSync(OUT)) console.log(`${f}: ${(fs.statSync(path.join(OUT, f)).size / 1e6).toFixed(2)} MB`)
