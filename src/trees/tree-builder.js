// Builds a tree described in words from its recipe, the way the Kendall Square Model project
// builds the city's trees (scripts/build-trees.mjs), so a proposed tree matches the trees
// around it. The backend asks Claude for the recipe (POST /api/tree); street-items.js saves it
// in the proposal's row (texture 'tree', the recipe in material).
//
// A recipe:
//   name          a short name, e.g. 'Japanese maple'
//   shape         crown form: round, broad, airy, airyRound, vase, ovoid, narrow, pyramid,
//                 teardrop, spreading, spruce, pine or weeping (tree-models.js)
//   height        metres, ground to top; crownWidth metres
//   trunkShare    share of the height that is bare trunk below the crown
//   trunk         'single' or 'multi' (several stems)
//   leaf, bark    colours, '#rrggbb'
//   blossom       {color, amount}: flowering clumps, amount 0..1
//   density       leaf clump count factor, 0.5 (sparse) to 1.5 (dense)
//   variant       0..3, which of the generator's variants

import {buildCrown, hash, rng} from './tree-models'
import {cyl, stem} from './mesh-shapes'

const SHAPES = ['round', 'broad', 'airy', 'airyRound', 'vase', 'ovoid', 'narrow', 'pyramid', 'teardrop', 'spreading', 'spruce', 'pine', 'weeping']
const LEAF_GAIN = 1.25  // as in build-trees.mjs: the crown colours darken the leaf colour, this brings it back
const HEX = /^#[0-9a-f]{6}$/

const clamp = (value, min, max, fallback) =>
  Number.isFinite(+value) ? Math.min(max, Math.max(min, +value)) : fallback
const color = (value, fallback) =>
  typeof value === 'string' && HEX.test(value.toLowerCase()) ? value.toLowerCase() : fallback

// A recipe made safe to build; recipes come from Claude and from other people's rows
export const cleanTreeRecipe = (recipe) => {
  if (!recipe || typeof recipe !== 'object') return null
  const blossom = recipe.blossom && typeof recipe.blossom === 'object' ? recipe.blossom : {}
  return {
    name: String(recipe.name || 'tree').slice(0, 24),
    shape: SHAPES.includes(recipe.shape) ? recipe.shape : 'round',
    height: clamp(recipe.height, 2, 35, 9),
    crownWidth: clamp(recipe.crownWidth, 1, 30, 7),
    trunkShare: clamp(recipe.trunkShare, 0.05, 0.7, 0.3),
    trunk: recipe.trunk === 'multi' ? 'multi' : 'single',
    leaf: color(recipe.leaf, '#4f8a3c'),
    bark: color(recipe.bark, '#5e4636'),
    blossom: {color: color(blossom.color, '#f2c4d4'), amount: clamp(blossom.amount, 0, 1, 0)},
    density: clamp(recipe.density, 0.5, 1.5, 1),
    variant: Math.round(clamp(recipe.variant, 0, 3, 0)),
  }
}

// Triangles [[a, b, c], ...] as a flat-shaded geometry
const triangles = (tris) => {
  const positions = new Float32Array(tris.length * 9)
  tris.forEach((tri, i) => tri.forEach((p, k) => positions.set(p, i * 9 + k * 3)))
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.computeVertexNormals()  // not indexed: one normal per face
  return geometry
}

// The trunk shapes of build-trees.mjs: unit height and diameter
const trunkSingle = () => [...cyl(0, 0, 0, 0.72, 0.05, 9, 0.52), ...cyl(0, 0.05, 0, 0.52, 0.95, 9, 0.36)]
const trunkMulti = (variant) => {
  const r = rng(hash(`multi${variant}`))
  const t = []
  const n = 3 + Math.floor(r() * 2)
  for (let i = 0; i < n; i++) {
    const a = (i * 6.283) / n + r()
    const m = [0.2 * Math.cos(a), 0.5, 0.2 * Math.sin(a)]
    t.push(...stem([0.05 * Math.cos(a), 0, 0.05 * Math.sin(a)], m, 0.075, 0.06, 6),
      ...stem(m, [0.4 * Math.cos(a + 0.2), 1, 0.4 * Math.sin(a + 0.2)], 0.06, 0.04, 6))
  }
  return t
}

// Crown geometry depends only on the form, variant, stems, blossom share and density, so trees
// that differ only in size or colour share it
const crowns = new Map()
const crownGeometry = (recipe) => {
  const startR = recipe.trunk === 'multi' ? 0.2 : 0
  const key = [recipe.shape, recipe.variant, startR, recipe.blossom.amount.toFixed(2), recipe.density.toFixed(2)].join('|')
  if (!crowns.has(key)) {
    const {leaf, wood} = buildCrown(recipe.shape, recipe.variant, {startR, blossom: recipe.blossom.amount, density: recipe.density})
    const geometry = new THREE.BufferGeometry()
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(leaf.P, 3))
    geometry.setAttribute('normal', new THREE.Float32BufferAttribute(leaf.N, 3))
    geometry.setIndex(leaf.I)
    crowns.set(key, {geometry, shade: leaf.C, blossom: leaf.B, wood: wood.length ? triangles(wood) : null})
  }
  return crowns.get(key)
}

// The tree as a three.js group standing on its origin. Each tree gets its own materials (and leaf
// colours), so a private one can turn see-through on its own (shared-objects.js).
export const buildTree = (input) => {
  const recipe = cleanTreeRecipe(input)
  const {height: H, crownWidth: W} = recipe
  const trunkH = H * recipe.trunkShare
  const crownH = H - trunkH
  const crown = crownGeometry(recipe)

  const bark = new THREE.MeshStandardMaterial({color: recipe.bark, roughness: 0.9, flatShading: true})
  const leaves = new THREE.MeshStandardMaterial({vertexColors: true, roughness: 0.9, side: THREE.DoubleSide})
  for (const material of [bark, leaves]) material.userData.base = {opacity: 1, transparent: false}

  // Leaf colours: the crown's shading times the leaf (or blossom) colour, in linear space
  const leaf = new THREE.Color(recipe.leaf).multiplyScalar(LEAF_GAIN)
  const flower = new THREE.Color(recipe.blossom.color).multiplyScalar(1.1)
  const colors = new Float32Array(crown.shade.length)
  for (let i = 0; i < crown.blossom.length; i++) {
    const base = crown.blossom[i] ? flower : leaf
    colors[i * 3] = crown.shade[i * 3] * base.r
    colors[i * 3 + 1] = crown.shade[i * 3 + 1] * base.g
    colors[i * 3 + 2] = crown.shade[i * 3 + 2] * base.b
  }
  const leafGeometry = crown.geometry.clone()
  leafGeometry.setAttribute('color', new THREE.BufferAttribute(colors, 3))

  const group = new THREE.Group()
  const crownMesh = new THREE.Mesh(leafGeometry, leaves)
  crownMesh.position.y = trunkH
  crownMesh.scale.set(W, crownH, W)
  group.add(crownMesh)
  if (crown.wood) {
    const limbs = new THREE.Mesh(crown.wood, bark)
    limbs.position.y = trunkH
    limbs.scale.set(W, crownH, W)
    group.add(limbs)
  }
  const trunk = new THREE.Mesh(triangles(recipe.trunk === 'multi' ? trunkMulti(recipe.variant) : trunkSingle()), bark)
  if (recipe.trunk === 'multi') {
    trunk.scale.set(W * 0.55, trunkH + crownH * 0.35, W * 0.55)
  } else {
    const diameter = Math.min(1.2, Math.max(0.1, H * 0.026))
    trunk.scale.set(diameter, trunkH + crownH * 0.3, diameter)
  }
  group.add(trunk)
  return group
}
