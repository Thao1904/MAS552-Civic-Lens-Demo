// The city's trees, built in the browser with the Kendall Square Model's tree generator
// (trees/tree-models.js) from where each tree stands (assets/city/trees.json, written by
// model/build-web.mjs). A full crown is ~8,000 triangles, too many for ~4,000 trees on a phone,
// so each tree is drawn at one of three levels of detail by its distance from the camera: full
// near you, 'lite' (~700 triangles) further out and 'far' (~150) beyond. Trees sharing a crown
// form, variant and level are one instanced mesh, coloured per tree.
//
// street-items.js picks, hides and wiggles trees through raycast() and setTree().
//
// Emits 'model-loaded' on its entity once the trees are first built, like gltf-model, so the
// city's loading screen waits for it (city-nav.js).

import {buildCrown, hash, rng} from '../trees/tree-models'
import {cyl, stem} from '../trees/mesh-shapes'

const NEAR_M = 35        // full crowns within this distance
const MID_M = 120        // lite crowns within this one, far ones beyond
const MARGIN_M = 5       // hysteresis, so a tree at the edge doesn't flip back and forth
const UPDATE_MS = 400    // how often levels are reassigned
const FULL_PER_UPDATE = 3  // full crowns built per update at most (~15 ms each); until built, lite

// Triangles [[a, b, c], ...] as a flat-shaded geometry
const triangles = (tris) => {
  const positions = new Float32Array(tris.length * 9)
  tris.forEach((tri, i) => tri.forEach((p, k) => positions.set(p, i * 9 + k * 3)))
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.computeVertexNormals()
  return geometry
}

// The trunks of build-trees.mjs, unit height and diameter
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

export const cityTreesComponent = {
  schema: {type: 'string'},  // trees.json

  init() {
    this.trees = []
    this.ready = false
    this.group = new THREE.Group()
    this.batches = new Map()    // key → {mesh, capacity}
    this.geometries = new Map() // crown key → {leaf, wood} geometries
    this.lastUpdate = -Infinity
    this.dirty = false
    this.leafMaterial = new THREE.MeshStandardMaterial({vertexColors: true, roughness: 0.9, side: THREE.DoubleSide})
    this.barkMaterial = new THREE.MeshStandardMaterial({roughness: 0.9, flatShading: true})
    this.matrix = new THREE.Matrix4()
    this.load().catch((err) => this.el.emit('model-error', {message: err.message}))
  },

  async load() {
    const response = await fetch(this.data)
    if (!response.ok) throw new Error('Could not load the trees')
    const {types, shapes, colors, trees} = await response.json()
    const color = i => new THREE.Color().setRGB(...colors[i])
    this.trees = trees.map(([x, y, z, yaw, type, shape, variant, multi, crownBase, crownH, wx, wz, trunkW, trunkH, leaf, bark], index) => ({
      index, x, y, z, yaw,
      type: types[type],
      shape: shapes[shape],
      variant,
      multi: Boolean(multi),
      crownBase, crownH, wx, wz, trunkW, trunkH,
      leaf: color(leaf),
      bark: color(bark),
      tier: null,
      hidden: false,
      wiggle: 0,
      base: new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), yaw), new THREE.Vector3(1, 1, 1)),
    }))
    // How many trees could use each crown, so its instanced meshes are big enough
    this.counts = new Map()
    for (const tree of this.trees) {
      const key = this.crownKey(tree)
      this.counts.set(key, (this.counts.get(key) || 0) + 1)
      const trunk = this.trunkKey(tree)
      this.counts.set(trunk, (this.counts.get(trunk) || 0) + 1)
    }
    this.el.setObject3D('mesh', this.group)
    this.update(true)
    this.ready = true
    this.el.emit('model-loaded', {format: 'trees', model: this.group})
  },

  crownKey(tree) {
    return `${tree.shape}|${tree.variant}|${tree.multi ? 1 : 0}`
  },

  trunkKey(tree) {
    return tree.multi ? `trunk|multi|${tree.variant}` : 'trunk|single'
  },

  // A crown's leaf and limb geometry at one level of detail, built once
  crown(key, tier) {
    const id = `${key}|${tier}`
    if (!this.geometries.has(id)) {
      const [shape, variant, multi] = key.split('|')
      const {leaf, wood} = buildCrown(shape, +variant, {startR: multi === '1' ? 0.2 : 0, detail: tier})
      const geometry = new THREE.BufferGeometry()
      geometry.setAttribute('position', new THREE.Float32BufferAttribute(leaf.P, 3))
      geometry.setAttribute('normal', new THREE.Float32BufferAttribute(leaf.N, 3))
      geometry.setAttribute('color', new THREE.Float32BufferAttribute(leaf.C, 3))
      geometry.setIndex(leaf.I)
      this.geometries.set(id, {leaf: geometry, wood: wood.length ? triangles(wood) : null})
    }
    return this.geometries.get(id)
  },

  trunk(key) {
    if (!this.geometries.has(key)) {
      const variant = +key.split('|')[2]
      this.geometries.set(key, triangles(key.includes('multi') ? trunkMulti(variant) : trunkSingle()))
    }
    return this.geometries.get(key)
  },

  // The instanced mesh for one batch, made the first time it's needed
  batch(key, geometry, material, capacity) {
    let batch = this.batches.get(key)
    if (!batch) {
      const mesh = new THREE.InstancedMesh(geometry, material, capacity)
      mesh.count = 0
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
      mesh.setColorAt(0, new THREE.Color())  // creates the colour buffer
      this.group.add(mesh)
      batch = {mesh, members: []}
      this.batches.set(key, batch)
    }
    return batch
  },

  // Reassigns levels of detail by distance and refills the instanced meshes
  update(force = false) {
    const camera = this.el.sceneEl.camera
    if (!camera) return
    const eye = this.el.object3D.worldToLocal(camera.getWorldPosition(new THREE.Vector3()))
    let built = 0
    let changed = force || this.dirty
    for (const tree of this.trees) {
      const d = Math.hypot(tree.x - eye.x, tree.y + tree.crownBase - eye.y, tree.z - eye.z)
      const was = tree.tier
      let tier = d < NEAR_M + (was === 'full' ? MARGIN_M : 0) ? 'full'
        : d < MID_M + (was === 'far' ? -MARGIN_M : MARGIN_M) ? 'lite' : 'far'
      // Full crowns take a moment to build: a few per update, lite until then
      if (tier === 'full' && !this.geometries.has(`${this.crownKey(tree)}|full`)) {
        if (built < FULL_PER_UPDATE) built++
        else tier = 'lite'
      }
      if (tier !== was) {
        tree.tier = tier
        changed = true
      }
    }
    if (!changed) return
    this.dirty = false

    for (const batch of this.batches.values()) batch.members.length = 0
    for (const tree of this.trees) {
      tree.slots = []
      if (tree.hidden) continue
      const key = this.crownKey(tree)
      const crown = this.crown(key, tree.tier)
      const capacity = this.counts.get(key)
      tree.slots.push(this.join(this.batch(`${key}|${tree.tier}|leaf`, crown.leaf, this.leafMaterial, capacity), tree, 'leaf'))
      if (crown.wood) tree.slots.push(this.join(this.batch(`${key}|${tree.tier}|wood`, crown.wood, this.barkMaterial, capacity), tree, 'wood'))
      const trunk = this.trunkKey(tree)
      tree.slots.push(this.join(this.batch(trunk, this.trunk(trunk), this.barkMaterial, this.counts.get(trunk)), tree, 'trunk'))
    }
    for (const {mesh, members} of this.batches.values()) {
      mesh.count = members.length
      members.forEach(({tree, part}, i) => {
        mesh.setMatrixAt(i, this.partMatrix(tree, part))
        mesh.setColorAt(i, part === 'leaf' ? tree.leaf : tree.bark)
      })
      mesh.instanceMatrix.needsUpdate = true
      if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
      mesh.boundingSphere = null  // recomputed for frustum culling
    }
  },

  join(batch, tree, part) {
    batch.members.push({tree, part})
    return {batch, index: batch.members.length - 1, part}
  },

  // Where one part of a tree is drawn: its placement, stretched by a wiggle about its base
  partMatrix(tree, part) {
    const w = tree.wiggle
    const m = this.matrix.copy(tree.base)
    if (w) m.multiply(new THREE.Matrix4().makeScale(1 - w / 2, 1 + w, 1 - w / 2))
    if (part === 'trunk') {
      return m.multiply(new THREE.Matrix4().makeScale(tree.trunkW, tree.trunkH, tree.trunkW))
    }
    return m.multiply(new THREE.Matrix4().compose(new THREE.Vector3(0, tree.crownBase, 0),
      new THREE.Quaternion(), new THREE.Vector3(tree.wx, tree.crownH, tree.wz)))
  },

  // Hides a tree (a proposal stands in its place) or wiggles it; street-items.js
  setTree(tree, {hidden = false, wiggle = 0}) {
    if (tree.hidden !== hidden) {
      tree.hidden = hidden
      tree.wiggle = wiggle
      this.dirty = true
      this.update()
      return
    }
    tree.wiggle = wiggle
    for (const {batch, index, part} of tree.slots || []) {
      batch.mesh.setMatrixAt(index, this.partMatrix(tree, part))
      batch.mesh.instanceMatrix.needsUpdate = true
    }
  },

  // The tree a ray hits first, measured against each tree's crown (an ellipsoid) and trunk:
  // {tree, distance} or null. The ray is in world space.
  raycast(worldRay) {
    const ray = worldRay.clone().applyMatrix4(this.el.object3D.matrixWorld.clone().invert())
    let best = null
    const o = ray.origin
    const d = ray.direction
    for (const tree of this.trees) {
      if (tree.hidden) continue
      // crown: an ellipsoid, made a unit sphere by scaling
      const rx = Math.max(tree.wx, tree.wz) / 2 * 0.9
      const ry = tree.crownH / 2
      const cy = tree.y + tree.crownBase + ry
      const ox = (o.x - tree.x) / rx
      const oy = (o.y - cy) / ry
      const oz = (o.z - tree.z) / rx
      const dx = d.x / rx
      const dy = d.y / ry
      const dz = d.z / rx
      const a = dx * dx + dy * dy + dz * dz
      const b = 2 * (ox * dx + oy * dy + oz * dz)
      const c = ox * ox + oy * oy + oz * oz - 1
      const disc = b * b - 4 * a * c
      let hit = Infinity
      if (disc >= 0) {
        const t = (-b - Math.sqrt(disc)) / (2 * a)
        if (t > 0) hit = t
      }
      // trunk: a vertical cylinder below the crown
      const r = Math.max(0.2, tree.trunkW / 2)
      const px = o.x - tree.x
      const pz = o.z - tree.z
      const qa = d.x * d.x + d.z * d.z
      const qb = 2 * (px * d.x + pz * d.z)
      const qc = px * px + pz * pz - r * r
      const qd = qb * qb - 4 * qa * qc
      if (qa > 1e-9 && qd >= 0) {
        const t = (-qb - Math.sqrt(qd)) / (2 * qa)
        const y = o.y + d.y * t
        if (t > 0 && t < hit && y >= tree.y && y <= tree.y + tree.crownBase + ry) hit = t
      }
      if (hit < Infinity && (!best || hit < best.distance)) best = {tree, distance: hit}
    }
    return best
  },

  tick(time) {
    if (!this.ready || time - this.lastUpdate < UPDATE_MS) return
    this.lastUpdate = time
    this.update()
  },
}

