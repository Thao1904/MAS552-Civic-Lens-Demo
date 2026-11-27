// Proposed replacements for street furniture and trees: long-press (or right-click) a bench,
// streetlight, hydrant, bike rack, bin, pole or tree and describe what should stand there
// instead ("a cherry tree", "a wooden bench with a back"), or propose removing it. The new model
// comes from the library or is generated (prompt-ui.js findModel) and stands in the item's
// place, turned the same way; it can't be moved. The original is hidden wherever a proposal for
// it shows.
//
// A tree described in words is designed rather than looked up: the backend asks Claude for a
// recipe (POST /api/tree) and the app builds it with the same generator as the city's own trees
// (trees/tree-builder.js), so it is always one tree, in the same style, at once. Only what the
// generator can't make (a palm, a planter) falls back to a model. Street furniture always uses a
// model.
//
// A replacement is an edit row in public.objects (kind 'edit') whose target is the item's key,
// 'item:<kind>@<x>,<z>', so it is published, commented on, listed and flown to like any proposal
// (shared-objects.js). Bus shelters and subway headhouses can't be changed.
//
// The city model draws most street furniture as batches (one instanced mesh per model part), so
// an item has no name of its own: it is the parts of one kind standing at one spot (a
// streetlight's pole and head). Trees are built and drawn by city/city-trees.js, which picks,
// hides and wiggles them for this component.

import {toast} from './toast'
import {WIGGLE_MS, wiggleAt} from './building-edits'
import {findModel} from './prompt-ui'
import {api} from './api'
import {cleanTreeRecipe} from './trees/tree-builder'

const WIGGLE_PEAK = 0.06       // furniture and trees are small: a bigger wiggle than buildings
const NEAR_M = 1.5             // a press this close to an item on the ground picks it
const FIXED = new Set(['BusShelter', 'SubwayHeadhouse'])
const HINT = 'Describe what should stand here instead, or remove it.'

const NAMES = {
  Bench: 'bench',
  BigBelly: 'Big Belly bin',
  BikeRack: 'bike rack',
  Hydrant: 'fire hydrant',
  LitterBarrel: 'litter barrel',
  ParkLight: 'park light',
  Streetlight: 'streetlight',
  UtilityPole: 'utility pole',
}

const TREE_NAMES = {
  FloweringSmall: 'small flowering tree',
  MultiStemSmall: 'small multi-stem tree',
  Weeping: 'weeping tree',
  Unknown: 'tree',
}

// "PinOak" → "pin oak tree", "PlaneTree" → "plane tree"
const treeName = (species) => {
  if (!species) return 'tree'
  if (TREE_NAMES[species]) return TREE_NAMES[species]
  const words = species.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase()
  return words.endsWith('tree') ? words : `${words} tree`
}

const capitalized = text => text[0].toUpperCase() + text.slice(1)

// Whether a proposal puts something in the item's place (a model or a built tree), not nothing
const hasBody = row => Boolean(row.model_url) || row.texture === 'tree'

export const streetItemsComponent = {
  init() {
    this.items = null       // key → item, once the city has loaded
    this.parts = new Map()  // "<mesh uuid>:<instance>" → street item
    this.treeItems = new Map()  // city-trees tree → item key
    this.raycaster = new THREE.Raycaster()
    this.target = null      // the item whose bar is open
    this.wiggle = null      // {target, start} while an item wiggles

    this.bar = document.getElementById('itemBar')
    this.title = this.bar.querySelector('h2')
    this.message = document.getElementById('itemMessage')
    this.form = document.getElementById('itemForm')
    this.text = document.getElementById('itemText')
    for (const type of ['keydown', 'keyup']) this.text.addEventListener(type, event => event.stopPropagation())
    this.form.addEventListener('submit', (event) => {
      event.preventDefault()
      this.replace(this.text.value.trim())
    })
    document.getElementById('itemRemove').addEventListener('click', () => this.removeItem())
    document.getElementById('itemPublish').addEventListener('click', () => this.publish())
    document.getElementById('itemReset').addEventListener('click', () => this.reset())
    document.getElementById('itemDone').addEventListener('click', () => this.closeBar())
  },

  objects() {
    return this.el.components['shared-objects']
  },

  // Finds every item in the trees and street furniture models, grouping the parts of one kind
  // that stand at the same spot
  index() {
    if (this.items) return this.items
    const trees = document.getElementById('cityTrees').components['city-trees']
    const street = document.getElementById('cityStreet').getObject3D('mesh')
    if (!street || !trees || !trees.ready) return null
    const frame = document.getElementById('siteFrame').object3D
    frame.updateMatrixWorld(true)
    const toFrame = frame.matrixWorld.clone().invert()
    this.items = new Map()
    const matrix = new THREE.Matrix4()
    const position = new THREE.Vector3()
    const rotation = new THREE.Quaternion()
    const scale = new THREE.Vector3()
    const euler = new THREE.Euler()
    const box = new THREE.Box3()

    const keyAt = (kind, x, z) => `item:${kind}@${(Math.round(x * 2) / 2).toFixed(1)},${(Math.round(z * 2) / 2).toFixed(1)}`
    for (const tree of trees.trees) {
      const key = keyAt('tree', tree.x, tree.z)
      const half = Math.max(tree.wx, tree.wz) / 2
      this.items.set(key, {
        key,
        kind: 'tree',
        name: treeName(tree.type.replace(/^Tree_/, '')),
        x: tree.x,
        y: tree.y,
        z: tree.z,
        yaw: tree.yaw,
        box: new THREE.Box3(
          new THREE.Vector3(tree.x - half, tree.y, tree.z - half),
          new THREE.Vector3(tree.x + half, tree.y + tree.crownBase + tree.crownH, tree.z + half)),
        tree,
        parts: [],
      })
      this.treeItems.set(tree, key)
    }

    {
      const root = street
      root.traverse((mesh) => {
        if (!mesh.isMesh) return
        const kind = mesh.name.split('_')[0]
        if (FIXED.has(kind)) return
        mesh.geometry.computeBoundingBox()
        const count = mesh.isInstancedMesh ? mesh.count : 1
        for (let i = 0; i < count; i++) {
          // The part's placement in site meters
          if (mesh.isInstancedMesh) {
            mesh.getMatrixAt(i, matrix)
            matrix.premultiply(mesh.matrixWorld)
          } else {
            matrix.copy(mesh.matrixWorld)
          }
          matrix.premultiply(toFrame)
          matrix.decompose(position, rotation, scale)
          const key = keyAt(kind, position.x, position.z)
          let item = this.items.get(key)
          if (!item) {
            euler.setFromQuaternion(rotation, 'YXZ')
            item = {
              key,
              kind,
              name: NAMES[kind] || kind.toLowerCase(),
              x: position.x,
              y: position.y,
              z: position.z,
              yaw: euler.y,
              box: new THREE.Box3(),
              parts: [],
            }
            this.items.set(key, item)
          }
          box.copy(mesh.geometry.boundingBox).applyMatrix4(matrix)
          item.box.union(box)
          item.parts.push(mesh.isInstancedMesh
            ? {mesh, index: i, base: (() => { const m = new THREE.Matrix4(); mesh.getMatrixAt(i, m); return m })()}
            : {mesh, index: -1, base: mesh.scale.clone()})
          this.parts.set(`${mesh.uuid}:${mesh.isInstancedMesh ? i : -1}`, item)
        }
      })
    }
    for (const item of this.items.values()) {
      const size = item.box.getSize(new THREE.Vector3())
      item.height = Math.max(0.3, item.box.max.y - item.y)
      item.radius = Math.max(size.x, size.z) / 2
    }
    this.roots = [street]
    this.trees = trees
    return this.items
  },

  item(key) {
    const items = this.index()
    return items && items.get(key)
  },

  // The item under a point on the screen: the one the ray hits first, unless a building is in
  // front of it, else the nearest one standing within NEAR_M of the ground there (small things
  // are hard to hit on a phone). Null if none.
  pick(clientX, clientY) {
    if (!this.index()) return null
    const rect = this.el.canvas.getBoundingClientRect()
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.el.camera)
    const first = el => this.raycaster.intersectObject(el.getObject3D('mesh') || el.object3D, true)[0]
    const building = first(document.getElementById('cityBuildings'))
    const ground = first(document.getElementById('ground'))
    let limit = building ? building.distance : Infinity

    // The first thing hit, unless it's a bus shelter or headhouse, which hides what's behind it
    const hit = this.raycaster.intersectObjects(this.roots, true)[0]
    const tree = this.trees.raycast(this.raycaster.ray)
    if (tree && tree.distance < limit && (!hit || tree.distance < hit.distance)) {
      return this.treeItems.get(tree.tree)
    }
    if (hit && hit.distance < limit) {
      const item = this.parts.get(`${hit.object.uuid}:${hit.object.isInstancedMesh ? hit.instanceId : -1}`)
      if (item) return item.key
      limit = hit.distance
    }
    if (!ground || ground.distance > limit) return null
    const frame = document.getElementById('siteFrame').object3D
    const point = frame.worldToLocal(ground.point.clone())
    let nearest = null
    let best = NEAR_M
    for (const item of this.items.values()) {
      const d = Math.hypot(item.x - point.x, item.z - point.z) - item.radius * 0.5
      if (d < best) {
        best = d
        nearest = item
      }
    }
    return nearest && nearest.key
  },

  // An invisible box the item's size, for a proposal to remove it (see shared-objects.js)
  proxy(key) {
    const item = this.item(key)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({visible: false}))
    if (item) {
      const size = item.box.getSize(new THREE.Vector3())
      mesh.scale.set(Math.max(size.x, 0.3), item.height, Math.max(size.z, 0.3))
      mesh.position.y = item.height / 2
    }
    return mesh
  },

  // The top of an item as it shows now, where the proposal bubble points
  anchor(key) {
    const item = this.item(key)
    if (!item) return null
    const shown = this.objects().shownFor(key)
    const height = shown && hasBody(shown.row) ? shown.row.height_m : item.height
    const frame = document.getElementById('siteFrame').object3D
    return frame.localToWorld(new THREE.Vector3(item.x, item.y + height, item.z))
  },

  // Shows an item as its current proposal: the replacement model in its place, nothing (a
  // proposal to remove it), or the item itself
  refresh(key) {
    const item = this.item(key)
    if (!item) return
    const objects = this.objects()
    const shown = objects.shownFor(key)
    for (const entry of objects.objects.values()) {
      if (entry.row.kind !== 'edit' || entry.row.target !== key) continue
      const visible = entry === shown
      entry.el.object3D.visible = visible
      // Only the replacement shown can be tapped (it opens the item's proposals)
      entry.el.classList.toggle('cantap', visible && hasBody(entry.row))
    }
    this.setParts(item, {hidden: Boolean(shown)})
  },

  // Hides an item's own parts, or shows them stretched by a wiggle
  setParts(item, {hidden = false, wiggle = 0}) {
    if (item.tree) {
      this.trees.setTree(item.tree, {hidden, wiggle})
      return
    }
    const stretch = new THREE.Matrix4().makeScale(1 - wiggle / 2, 1 + wiggle, 1 - wiggle / 2)
    const zero = new THREE.Matrix4().makeScale(0, 0, 0)
    const matrix = new THREE.Matrix4()
    for (const part of item.parts) {
      if (part.index < 0) {
        part.mesh.visible = !hidden
        part.mesh.scale.set(part.base.x * (1 - wiggle / 2), part.base.y * (1 + wiggle), part.base.z * (1 - wiggle / 2))
        continue
      }
      matrix.copy(part.base)
      if (hidden) matrix.multiply(zero)
      else matrix.multiply(stretch)  // in the part's own space, about its base
      part.mesh.setMatrixAt(part.index, matrix)
      part.mesh.instanceMatrix.needsUpdate = true
    }
  },

  wiggleItem(key) {
    if (!this.item(key)) return
    if (this.wiggle && this.wiggle.target !== key) this.stopWiggle()
    this.wiggle = {target: key, start: null}
  },

  stopWiggle() {
    const {target} = this.wiggle
    this.wiggle = null
    this.applyWiggle(target, 0)
  },

  // Wiggles whatever stands there: the replacement shown, or the item itself
  applyWiggle(key, wiggle) {
    const item = this.item(key)
    const shown = this.objects().shownFor(key)
    if (shown) {
      if (!hasBody(shown.row) || !shown.loaded) return
      const s = shown.scale || 1
      shown.el.object3D.scale.set(s * (1 - wiggle / 2), s * (1 + wiggle), s * (1 - wiggle / 2))
      return
    }
    this.setParts(item, {wiggle})
  },

  tick(time) {
    if (!this.wiggle) return
    const elapsed = time - (this.wiggle.start ??= time)
    if (elapsed >= WIGGLE_MS) {
      this.stopWiggle()
      return
    }
    this.applyWiggle(this.wiggle.target, wiggleAt(elapsed, WIGGLE_PEAK))
  },

  // The user's latest proposal for an item, in either layer
  myEdit(key) {
    const objects = this.objects()
    let mine = null
    for (const entry of objects.objects.values()) {
      const {row} = entry
      if (row.kind === 'edit' && row.target === key && objects.isMine(row) &&
        (!mine || row.created_at > mine.row.created_at)) mine = entry
    }
    return mine
  },

  // Opens the replace bar for an item, on the user's own proposal for it if they have one
  openBar(key) {
    const item = this.item(key)
    if (!item) return
    this.closeBar(false)
    this.el.components['building-edits'].closeBar(false)
    this.el.components['object-menu'].close()
    this.el.components['proposal-bubble'].close()
    this.target = key
    const mine = this.myEdit(key)
    if (mine) this.objects().choose(key, mine)
    this.title.textContent = capitalized(item.name)
    this.message.textContent = mine ? `Your proposal: ${mine.row.label || mine.row.prompt}` : HINT
    this.text.value = ''
    this.wiggleItem(key)
    this.bar.hidden = false
    this.el.emit('building-edit', {target: key})  // hides the create box (prompt-ui.js)
  },

  closeBar(announce = true) {
    if (!this.target) return
    const key = this.target
    this.target = null
    this.text.blur()
    this.bar.hidden = true
    const mine = this.myEdit(key)
    if (announce && mine && mine.row.layer === 'private') toast('Saved privately. Long-press it to publish it')
    this.el.emit('building-edit', {target: null})
  },

  // Saves the user's proposal for the open item: a new row, or their existing one changed
  async propose(fields, done) {
    const key = this.target
    const item = this.item(key)
    const objects = this.objects()
    const mine = this.myEdit(key)
    // A model or a removal replaces a designed tree: clear its recipe (texture and material
    // columns: supabase/textures.sql and materials.sql)
    if (!fields.texture && mine && mine.row.texture === 'tree') Object.assign(fields, {texture: null, material: null})
    const placed = {
      pos_x: item.x,
      pos_y: item.y,
      pos_z: item.z,
      rotation_y: THREE.MathUtils.radToDeg(item.yaw),
      ...fields,
    }
    try {
      let entry = mine
      if (mine) {
        // An owner-written label on a published proposal stays
        if (mine.row.layer !== 'private') delete placed.label
        if (!await objects.edit(mine, placed)) throw new Error('see the status line')
      } else {
        entry = await objects.createEdit({target: key, ...placed})
      }
      objects.choose(key, entry)
      if (this.target === key) this.message.textContent = done
    } catch (err) {
      if (this.target === key) this.message.textContent = `Could not save: ${err.message}`
    }
  },

  async replace(prompt) {
    const key = this.target
    if (!prompt || !key) return
    const item = this.item(key)
    const button = this.form.querySelector('button')
    button.disabled = true
    try {
      if (item.kind === 'tree' && await this.designTree(key, prompt)) return
      const model = await findModel(prompt, (text) => { if (this.target === key) this.message.textContent = text })
      if (this.target !== key) return
      this.text.value = ''
      const label = model.label || model.title || prompt
      await this.propose({
        model_url: model.modelUrl,
        upright: [model.upright.x, model.upright.y, model.upright.z],
        height_m: model.height,
        prompt,
        label: `${label} for the ${item.name}`.slice(0, 40),
        attribution: model.attribution || null,
      }, `Replaced with ${label}. Done keeps it private; Publish… shares it.`)
      this.wiggleItem(key)
    } catch (err) {
      if (this.target === key) this.message.textContent = err.message
    } finally {
      button.disabled = false
    }
  },

  // Designs a tree from a description and proposes it; resolves false if the description isn't
  // a tree the generator can make (the caller then looks for a model)
  async designTree(key, prompt) {
    const item = this.item(key)
    const size = item.box.getSize(new THREE.Vector3())
    const mine = this.myEdit(key)
    const current = mine && mine.row.texture === 'tree' ? mine.row.material : null
    this.message.textContent = `Designing "${prompt}"…`
    const body = await api('/api/tree', {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({
        prompt,
        replacing: item.name,
        heightM: Math.max(1, item.height),
        crownWidthM: Math.max(1, Math.max(size.x, size.z)),
        current,
      }),
    })
    if (this.target !== key) return true
    const recipe = body.tree && cleanTreeRecipe(body.tree)
    if (!recipe) return false
    this.text.value = ''
    await this.propose({
      model_url: null,
      texture: 'tree',
      material: recipe,
      upright: [0, 0, 0],
      height_m: recipe.height,
      prompt,
      label: `${recipe.name} for the ${item.name}`.slice(0, 40),
      attribution: null,
    }, `${body.summary || `Replaced with ${recipe.name}.`} Done keeps it private; Publish… shares it.`)
    this.wiggleItem(key)
    return true
  },

  async removeItem() {
    const key = this.target
    if (!key) return
    const item = this.item(key)
    await this.propose({
      model_url: null,
      upright: [0, 0, 0],
      height_m: item.height,
      prompt: `remove the ${item.name}`,
      label: `remove the ${item.name}`.slice(0, 40),
      attribution: null,
    }, `Removed. Done keeps it private; Publish… shares it.`)
  },

  // Withdraws the user's proposal: a private one is deleted, a published one after asking
  async reset() {
    const key = this.target
    const mine = key && this.myEdit(key)
    if (!mine) return
    if (mine.row.layer !== 'private' && !window.confirm('Withdraw your proposal for everyone?')) return
    await this.objects().destroy(mine)
    if (this.target === key) this.message.textContent = HINT
  },

  publish() {
    const mine = this.target && this.myEdit(this.target)
    if (!mine) {
      toast('Replace or remove it first')
      return
    }
    this.closeBar(false)
    this.el.components['publish-sheet'].open(mine)
  },
}
