// Proposed changes to existing buildings: a new colour and a new height.
//
// Long-pressing (or right-clicking) a building opens the edit bar: colour swatches, a colour
// picker and a height slider in meters, previewed live on the building. A change is saved as an
// edit row in public.objects (kind 'edit', see supabase/edits.sql), private at first, so it is
// published, commented on, listed and flown to like a placed object (shared-objects.js). The bar's
// own text box describes a change in words instead ("brick red, 3 floors taller"), which the
// backend turns into a colour and height (POST /api/edit). The building wiggles when it is
// selected, so it's clear which one the bar is changing.
//
// A building shows at most one change at a time: the one being edited on this phone, else the
// user's own, else the latest published one, among the edits the current view shows (Mine /
// Common / Both, hidden, solo, compare).
//
// Recolouring keeps the facade photo's light and dark detail (windows, joints) and takes the hue
// from the new colour. Height stretches the building up from its base, and moves the rooftop
// pieces on it with the roof.

import {api} from './api'
import {toast} from './toast'

export const FLOOR_M = 3.5           // typical floor-to-floor height, for "about N floors"
const SAVE_DELAY_MS = 400            // colour taps and slider moves are saved this long after the last
const MIN_HEIGHT_M = 3
const ROOFTOP_ABOVE_BASE_M = 2       // rooftop pieces start at least this far above the building's base
const HINT = 'Pick a colour, drag the height, or type the change.'

// The selection wiggle: a jelly-like squash and stretch that dies away
const WIGGLE_MS = 900
const WIGGLE_AMOUNT = 0.07           // the first stretch, as a fraction of the height
const WIGGLE_HZ = 3.2
const wiggleAt = (ms) => {
  const t = ms / 1000
  return WIGGLE_AMOUNT * Math.exp(-4.5 * t) * Math.sin(2 * Math.PI * WIGGLE_HZ * t)
}

export const SWATCHES = [
  ['#f4f2ec', 'white'],
  ['#c7cbd1', 'silver'],
  ['#2a2a2a', 'black'],
  ['#a5523a', 'brick red'],
  ['#d64541', 'red'],
  ['#ef8a3c', 'orange'],
  ['#f2c94c', 'yellow'],
  ['#6cbf3c', 'green'],
  ['#2fb3a6', 'teal'],
  ['#4a86d0', 'blue'],
  ['#8e6bbf', 'purple'],
]

const lookOf = row => ({color: row.color, height: row.height_m})

// Replaces the texture lookup of three.js's basic (unlit) material: with `repaint` at 1, the
// texture's brightness times the material colour; at 0, the texture as it is
const repaintShader = (shader, material) => {
  shader.uniforms.repaint = material.userData.repaint
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', 'uniform float repaint;\nvoid main() {')
    .replace('#include <map_fragment>', `
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
  float lum = dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
  vec4 tinted = vec4( vec3( clamp( 0.3 + lum * 2.2, 0.0, 1.3 ) ), sampledDiffuseColor.a );
  diffuseColor *= mix( sampledDiffuseColor, tinted, repaint );
#endif`)
}

export const buildingEditsComponent = {
  init() {
    this.buildings = null  // node name → building, once the city has loaded
    this.draft = null      // {target, look: {color, height}} while the edit bar is open
    this.entry = null      // the user's edit row the bar is changing, or null until saved
    this.saveTimer = null
    this.saving = Promise.resolve()
    this.raycaster = new THREE.Raycaster()

    this.bar = document.getElementById('editBar')
    this.title = this.bar.querySelector('h2')
    this.colors = document.getElementById('editColors')
    this.picker = document.getElementById('editColorPicker')
    this.slider = document.getElementById('editHeight')
    this.heightValue = document.getElementById('editHeightValue')
    this.message = document.getElementById('editMessage')
    this.textForm = document.getElementById('editTextForm')
    this.text = document.getElementById('editText')
    this.wiggle = null  // {target, start} while a building wiggles

    for (const [hex, name] of SWATCHES) {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'swatch'
      button.style.background = hex
      button.dataset.color = hex
      button.title = name
      button.setAttribute('aria-label', name)
      this.colors.insertBefore(button, this.picker.parentNode)
    }
    this.colors.addEventListener('click', ({target}) => {
      const button = target.closest('button')
      if (button) this.change({color: button.dataset.color || null})
    })
    this.picker.addEventListener('input', () => this.change({color: this.picker.value}))
    // Preview while sliding, save when let go
    this.slider.addEventListener('input', () => this.change({height: +this.slider.value}, false))
    this.slider.addEventListener('change', () => this.change({height: +this.slider.value}))
    // Keep the arrow keys and WASD on the slider and the text box from walking
    for (const field of [this.slider, this.text]) {
      for (const type of ['keydown', 'keyup']) field.addEventListener(type, event => event.stopPropagation())
    }
    this.textForm.addEventListener('submit', (event) => {
      event.preventDefault()
      this.describe(this.text.value.trim())
    })

    document.getElementById('editReset').addEventListener('click', () => this.reset())
    document.getElementById('editPublish').addEventListener('click', () => this.publish())
    document.getElementById('editDone').addEventListener('click', () => this.closeBar())

    this.el.addEventListener('object-removed', ({detail: {entry}}) => {
      if (entry === this.entry) this.entry = null
    })
  },

  objects() {
    return this.el.components['shared-objects']
  },

  // Finds the buildings in the city model and prepares their materials for recolouring. Each
  // building has its own material (model/build-web.mjs keeps them apart for this).
  index() {
    if (this.buildings) return this.buildings
    const root = document.getElementById('cityBuildings').getObject3D('mesh')
    if (!root) return null
    this.buildings = new Map()
    const pieces = []
    root.updateMatrixWorld(true)
    root.traverse((node) => {
      if (!node.isMesh) return
      node.geometry.computeBoundingBox()
      if (!node.name.startsWith('Bldg_')) {
        pieces.push(node)
        return
      }
      // Each building's origin is the middle of its base, on the ground
      const box = node.geometry.boundingBox
      const {material} = node
      material.userData.repaint = {value: 0}
      material.userData.color = material.color.clone()
      material.onBeforeCompile = shader => repaintShader(shader, material)
      material.customProgramCacheKey = () => 'building-repaint'
      material.needsUpdate = true
      this.buildings.set(node.name, {
        name: node.name,
        id: node.userData.BldgID || node.name.slice(5),
        node,
        material,
        baseY: node.position.y,
        origin: {x: node.position.x, z: node.position.z},
        height: box.max.y,
        center: {
          x: node.position.x + (box.min.x + box.max.x) / 2,
          z: node.position.z + (box.min.z + box.max.z) / 2,
        },
        size: {x: box.max.x - box.min.x, z: box.max.z - box.min.z},
        bounds: {
          minX: node.position.x + box.min.x, maxX: node.position.x + box.max.x,
          minZ: node.position.z + box.min.z, maxZ: node.position.z + box.max.z,
        },
        rooftop: [],
      })
    })
    // Rooftop pieces (Object_ nodes) stand inside a building's footprint, above its base
    for (const node of pieces) {
      const {x, y, z} = node.position
      for (const building of this.buildings.values()) {
        const {bounds} = building
        if (x >= bounds.minX && x <= bounds.maxX && z >= bounds.minZ && z <= bounds.maxZ &&
          y > building.baseY + ROOFTOP_ABOVE_BASE_M && y < building.baseY + building.height + 1) {
          building.rooftop.push({node, y})
          break
        }
      }
    }
    return this.buildings
  },

  building(name) {
    const buildings = this.index()
    return buildings && buildings.get(name)
  },

  // The building under a point on the screen, or null if the ground or nothing is nearer
  pick(clientX, clientY) {
    const buildings = this.index()
    if (!buildings) return null
    const rect = this.el.canvas.getBoundingClientRect()
    const ndc = new THREE.Vector2(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.el.camera)
    const root = document.getElementById('cityBuildings').getObject3D('mesh')
    const hit = this.raycaster.intersectObject(root, true)[0]
    if (!hit || !buildings.has(hit.object.name)) return null
    const ground = this.raycaster.intersectObject(document.getElementById('ground').getObject3D('mesh'), true)[0]
    if (ground && ground.distance < hit.distance - 1) return null
    return hit.object.name
  },

  // An invisible box the size of the building as changed, so the highlight ring, flying to it and
  // the proposals list measure an edit like a placed object. Placed at the building's center on
  // the ground.
  proxy(target, height) {
    const building = this.building(target)
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({visible: false}))
    if (building) {
      mesh.scale.set(building.size.x, height, building.size.z)
      mesh.position.y = height / 2
    }
    return mesh
  },

  // The edit a building shows: the user's own, else the latest published, among those shown
  shownEdit(target) {
    const objects = this.objects()
    const rank = entry => [objects.isMine(entry.row) ? 1 : 0, entry.row.published_at || entry.row.created_at]
    let best = null
    for (const entry of objects.objects.values()) {
      if (entry.row.kind !== 'edit' || entry.row.target !== target || !entry.shown) continue
      if (!best) {
        best = entry
        continue
      }
      const [mine, time] = rank(entry)
      const [bestMine, bestTime] = rank(best)
      if (mine > bestMine || (mine === bestMine && time > bestTime)) best = entry
    }
    return best
  },

  // The user's latest edit of a building, in either layer
  myEdit(target) {
    const objects = this.objects()
    let mine = null
    for (const entry of objects.objects.values()) {
      const {row} = entry
      if (row.kind === 'edit' && row.target === target && objects.isMine(row) &&
        (!mine || row.created_at > mine.row.created_at)) mine = entry
    }
    return mine
  },

  // Shows a building as its current edit (or as built)
  refresh(target) {
    const building = this.building(target)
    if (!building) return
    let look = null
    if (this.draft && this.draft.target === target) look = this.draft.look
    else {
      const entry = this.shownEdit(target)
      if (entry) look = lookOf(entry.row)
    }
    const {material} = building
    material.userData.repaint.value = look && look.color ? 1 : 0
    material.color.copy(look && look.color ? new THREE.Color(look.color) : material.userData.color)
    building.scaleY = look && look.height ? look.height / building.height : 1
    this.setScale(building, 0)
  },

  // Stretches a building to its current height, plus a wiggle: taller and thinner, then shorter
  // and wider, around the middle of its footprint (its origin can be well off to one side).
  // Rooftop pieces ride on the roof.
  setScale(building, wiggle) {
    const {node, origin, center} = building
    const scaleY = (building.scaleY || 1) * (1 + wiggle)
    const across = 1 - wiggle / 2
    node.scale.set(across, scaleY, across)
    node.position.x = center.x + (origin.x - center.x) * across
    node.position.z = center.z + (origin.z - center.z) * across
    for (const {node: piece, y} of building.rooftop) {
      piece.position.y = building.baseY + (y - building.baseY) * scaleY
    }
  },

  tick(time) {
    if (!this.wiggle) return
    const building = this.building(this.wiggle.target)
    const elapsed = time - (this.wiggle.start ??= time)
    if (elapsed >= WIGGLE_MS) {
      this.wiggle = null
      this.setScale(building, 0)
      return
    }
    this.setScale(building, wiggleAt(elapsed))
  },

  // Opens the edit bar for a building, on the user's own edit of it if they have one
  openBar(target) {
    const building = this.building(target)
    if (!building) return
    if (this.draft) this.closeBar(false)
    this.el.components['object-menu'].close()
    this.entry = this.myEdit(target)
    this.draft = {
      target,
      look: this.entry ? lookOf(this.entry.row) : {color: null, height: building.height},
    }
    this.title.textContent = `Building ${building.id}`
    const max = Math.min(400, Math.max(building.height * 3, building.height + 60))
    this.slider.min = MIN_HEIGHT_M
    this.slider.max = Math.round(max)
    this.message.textContent = HINT
    this.text.value = ''
    this.render()
    this.refresh(target)
    this.wiggle = {target, start: null}
    this.bar.hidden = false
    this.el.emit('building-edit', {target})
  },

  // Closes the bar, saving any change still waiting
  closeBar(announce = true) {
    if (!this.draft) return
    const {target} = this.draft
    this.flush().then(() => {
      const mine = this.myEdit(target)
      if (announce && mine && mine.row.layer === 'private') {
        toast('Saved privately. Long-press the building to publish it')
      }
    })
    this.draft = null
    this.text.blur()
    this.bar.hidden = true
    if (this.wiggle && this.wiggle.target === target) this.wiggle = null
    this.refresh(target)
    this.el.emit('building-edit', {target: null})
  },

  render() {
    const building = this.building(this.draft.target)
    const {color, height} = this.draft.look
    for (const button of this.colors.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', (button.dataset.color || null) === color)
    }
    if (color) this.picker.value = color
    this.slider.value = height
    const floors = Math.max(1, Math.round(height / FLOOR_M))
    const was = Math.abs(height - building.height) > 0.25 ? ` · built ${Math.round(building.height)} m` : ''
    this.heightValue.textContent = `${height.toFixed(height < 10 ? 1 : 0)} m · about ${floors} floor${floors === 1 ? '' : 's'}${was}`
  },

  // Changes the look being edited; saves it shortly unless `save` is false (sliding)
  change(patch, save = true, extra = {}) {
    if (!this.draft) return
    Object.assign(this.draft.look, patch)
    this.render()
    this.refresh(this.draft.target)
    if (save) this.scheduleSave(extra)
  },

  // Turns a change described in words into a colour and height (the backend asks Claude) and
  // applies it like a colour tap or a slider move. The label still comes from describe(), which
  // compares with the building as built.
  async describe(prompt) {
    if (!prompt || !this.draft) return
    const {target, look} = this.draft
    const building = this.building(target)
    const button = this.textForm.querySelector('button')
    button.disabled = true
    this.message.textContent = `Working out "${prompt}"…`
    try {
      const body = await api('/api/edit', {
        method: 'POST',
        headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({prompt, heightM: look.height, builtHeightM: building.height, color: look.color}),
      })
      // The bar may have closed or moved to another building meanwhile
      if (!this.draft || this.draft.target !== target) return
      const patch = {}
      if (body.color !== undefined) patch.color = body.color  // null: the building's own colour
      if (body.heightM) patch.height = THREE.MathUtils.clamp(body.heightM, MIN_HEIGHT_M, +this.slider.max)
      this.change(patch, true, {prompt})
      this.text.value = ''
      this.message.textContent = body.summary || HINT
    } catch (err) {
      if (this.draft && this.draft.target === target) this.message.textContent = err.message
    } finally {
      button.disabled = false
    }
  },

  scheduleSave(extra = {}) {
    clearTimeout(this.saveTimer)
    this.pending = {...this.pending, ...extra}
    this.saveTimer = setTimeout(() => this.flush(), SAVE_DELAY_MS)
  },

  // Saves now if a save is waiting
  flush() {
    if (!this.saveTimer) return this.saving
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    const {target, look} = this.draft
    const extra = this.pending || {}
    this.pending = null
    this.saving = this.saving.then(() => this.save(target, {...look}, extra))
    return this.saving
  },

  async save(target, look, {prompt}) {
    const building = this.building(target)
    const objects = this.objects()
    const fields = {color: look.color, height_m: Math.round(look.height * 10) / 10}
    if (prompt) fields.prompt = prompt
    const entry = this.draft && this.draft.target === target ? this.entry : this.myEdit(target)
    try {
      if (!entry) {
        if (!look.color && Math.abs(look.height - building.height) < 0.25) return  // nothing changed
        const created = await objects.createEdit({
          target,
          ...fields,
          label: describe(look, building),
          pos_x: building.center.x,
          pos_y: building.baseY,
          pos_z: building.center.z,
        })
        if (this.draft && this.draft.target === target) this.entry = created
        return
      }
      // The label keeps saying what changed, unless its owner wrote their own when publishing
      const automatic = entry.row.label === describe(lookOf(entry.row), building)
      if (entry.row.layer === 'private' || automatic) fields.label = describe(look, building)
      await objects.edit(entry, fields)
    } catch (err) {
      toast(`Could not save the change: ${err.message}`)
    }
  },

  // Back to the building as built: a private draft is deleted, a published change is saved as
  // "no change" (its owner can delete it from its menu)
  async reset() {
    if (!this.draft) return
    const building = this.building(this.draft.target)
    clearTimeout(this.saveTimer)
    this.saveTimer = null
    await this.saving
    const {entry} = this
    if (entry && entry.row.layer === 'private') {
      this.entry = null
      this.objects().destroy(entry)
      this.change({color: null, height: building.height}, false)
    } else {
      this.change({color: null, height: building.height}, Boolean(entry))
    }
  },

  async publish() {
    if (!this.draft) return
    await this.flush()
    const {entry} = this
    if (!entry) {
      toast('Change the colour or height first')
      return
    }
    this.closeBar(false)
    this.el.components['publish-sheet'].open(entry)
  },
}

// A short name for a change, e.g. "taller brick red building"
const describe = (look, building) => {
  const parts = []
  const delta = look.height - building.height
  if (delta > 0.25) parts.push('taller')
  if (delta < -0.25) parts.push('shorter')
  if (look.color) {
    const swatch = SWATCHES.find(([hex]) => hex === look.color)
    parts.push(swatch ? swatch[1] : 'recoloured')
  }
  return `${parts.join(' ') || 'unchanged'} building`.slice(0, 40)
}
