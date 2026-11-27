// Proposed changes to existing buildings: a new colour, facade material and height.
//
// Long-pressing (or right-clicking) a building opens the edit bar: colour swatches, a colour
// picker, facade materials (facade-textures.js) and a height slider in meters, previewed live on
// the building. A change is saved as an
// edit row in public.objects (kind 'edit', see supabase/edits.sql), private at first, so it is
// published, commented on, listed and flown to like a placed object (shared-objects.js). The bar's
// own text box describes a change in words instead ("brick red, 3 floors taller"), which the
// backend turns into a colour and height (POST /api/edit). The building wiggles when it is
// selected, so it's clear which one the bar is changing.
//
// A building shows at most one change at a time: the one being edited on this phone, else the
// one picked in the proposal bubble (proposal-bubble.js), else the user's own, else the latest
// published one, among the edits the current view shows (Mine / Common / Both, hidden, solo,
// compare).
//
// Recolouring keeps the facade photo's light and dark detail (windows, joints) and takes the hue
// from the new colour. A material replaces the photo on the walls (roofs keep theirs); with a
// colour as well, the material takes that colour. Height stretches the building up from its base, and moves the rooftop
// pieces on it with the roof.

import {api} from './api'
import {toast} from './toast'
import {PRESETS, TEXTURES, TILE_M, cleanRecipe, facadePreview, facadeTexture, recipeOf} from './facade-textures'

export const FLOOR_M = 3.5           // typical floor-to-floor height, for "about N floors"
const SAVE_DELAY_MS = 400            // colour taps and slider moves are saved this long after the last
const MIN_HEIGHT_M = 3
const ROOFTOP_ABOVE_BASE_M = 2       // rooftop pieces start at least this far above the building's base
const HINT = 'Pick a colour or material, drag the height, or type.'

// The selection wiggle: a jelly-like squash and stretch that dies away
// (street-items.js uses it too, larger, since furniture and trees are small)
export const WIGGLE_MS = 900
const WIGGLE_PEAK = 0.015            // the first stretch: 1.5% of the height
const WIGGLE_HZ = 3.2
const WIGGLE_DAMPING = 4.5
const WIGGLE_CURVE_PEAK = 0.7213     // the curve's own first peak, so `peak` is what you see
export const wiggleAt = (ms, peak = WIGGLE_PEAK) => {
  const t = ms / 1000
  return (peak / WIGGLE_CURVE_PEAK) * Math.exp(-WIGGLE_DAMPING * t) * Math.sin(2 * Math.PI * WIGGLE_HZ * t)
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

const lookOf = row => ({
  color: row.color,
  height: row.height_m,
  texture: row.texture || null,
  material: row.texture === 'custom' ? cleanRecipe(row.material) : null,
})

// Replaces the texture lookup of three.js's basic (unlit) material.
// - With `useFacade` at 1, walls (not roofs) show a facade material tile instead of the photo,
//   repeated in world space from the building's base, one tile per floor.
// - With `repaint` at 1, the texture's brightness times the material colour; at 0, the texture
//   as it is.
const repaintShader = (shader, material) => {
  const {userData} = material
  Object.assign(shader.uniforms, {
    repaint: userData.repaint,
    useFacade: userData.useFacade,
    facadeMap: userData.facadeMap,
    facadeBase: userData.facadeBase,
    facadeWear: userData.facadeWear,
  })
  shader.vertexShader = shader.vertexShader
    .replace('void main() {', 'varying vec3 vFacadePos;\nvoid main() {')
    .replace('#include <project_vertex>', `#include <project_vertex>
  vFacadePos = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;`)
  shader.fragmentShader = shader.fragmentShader
    .replace('void main() {', `uniform float repaint;
uniform float useFacade;
uniform float facadeBase;
uniform float facadeWear;
uniform sampler2D facadeMap;
varying vec3 vFacadePos;
float facadeHash( vec2 p ) {
  return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
}
float facadeNoise( vec2 p ) {
  vec2 i = floor( p );
  vec2 f = fract( p );
  f = f * f * ( 3.0 - 2.0 * f );
  return mix( mix( facadeHash( i ), facadeHash( i + vec2( 1.0, 0.0 ) ), f.x ),
    mix( facadeHash( i + vec2( 0.0, 1.0 ) ), facadeHash( i + vec2( 1.0, 1.0 ) ), f.x ), f.y );
}
void main() {`)
    .replace('#include <map_fragment>', `
#ifdef USE_MAP
  vec4 sampledDiffuseColor = texture2D( map, vMapUv );
#else
  vec4 sampledDiffuseColor = vec4( 1.0 );
#endif
  // The face's direction, from how the position changes across the screen (the city model has
  // no normals). Along the wall: x for walls facing north or south, z for east or west.
  vec3 facadeNormal = normalize( cross( dFdx( vFacadePos ), dFdy( vFacadePos ) ) );
  vec2 facadeUv = vec2(
    abs( facadeNormal.x ) > abs( facadeNormal.z ) ? vFacadePos.z : vFacadePos.x,
    vFacadePos.y - facadeBase ) / ${TILE_M.toFixed(2)};
  vec4 facadeColor = texture2D( facadeMap, facadeUv );  // outside the branch, for mipmapping
  bool onFacade = useFacade > 0.5 && abs( facadeNormal.y ) < 0.6;
  if ( onFacade ) {
    // The tile's alpha marks its glass. Each window bay of each floor gets its own random
    // brightness and maybe blinds partly down; the wall gets patchy weathering, streaks and a
    // dirtier base; glass reflects more sky higher up; walls facing the sun are lighter.
    float up = vFacadePos.y - facadeBase;
    float along = facadeUv.x * ${TILE_M.toFixed(2)};
    vec2 cell = floor( facadeUv );
    float r1 = facadeHash( cell );
    float r2 = facadeHash( cell + 19.7 );
    float r3 = facadeHash( cell + 41.3 );
    float glassAmount = clamp( ( 1.0 - facadeColor.a ) * 2.0, 0.0, 1.0 );
    float wear = ( facadeNoise( vec2( along, up ) / 7.0 ) - 0.5 ) * 0.2
      + ( facadeNoise( vec2( along * 0.9, up * 0.05 ) ) - 0.5 ) * 0.14
      - 0.1 * ( 1.0 - smoothstep( 0.0, 6.0, up ) );
    vec3 wall = facadeColor.rgb * ( 1.0 + wear * facadeWear + ( r1 - 0.5 ) * 0.03 );
    vec3 glass = facadeColor.rgb * ( 0.78 + 0.44 * r2 );
    float blinds = step( 0.6, r3 ) * step( 0.45 + 0.45 * r1, fract( facadeUv.y ) );
    glass = mix( glass, vec3( 0.82, 0.79, 0.72 ) * ( 0.7 + 0.3 * r2 ), blinds * 0.7 );
    glass += vec3( 0.03, 0.05, 0.07 ) * smoothstep( 0.0, 90.0, up );
    vec3 shaded = mix( wall, glass, glassAmount );
    vec2 facing = normalize( facadeNormal.xz + vec2( 1e-4 ) );
    shaded *= 0.86 + 0.16 * dot( facing, vec2( 0.55, 0.835 ) );
    sampledDiffuseColor = vec4( shaded, 1.0 );
  }
#ifndef USE_MAP
  if ( onFacade )
#endif
  {
    float lum = dot( sampledDiffuseColor.rgb, vec3( 0.2126, 0.7152, 0.0722 ) );
    vec4 tinted = vec4( vec3( clamp( 0.3 + lum * 2.2, 0.0, 1.3 ) ), sampledDiffuseColor.a );
    diffuseColor *= mix( sampledDiffuseColor, tinted, repaint );
  }`)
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

    // Facade materials, each button showing its tile
    // Facade materials, each button showing its tile. The custom button holds the material last
    // described in words for this building, so the presets can be tried and it picked again.
    this.textures = document.getElementById('editTextures')
    const materialButton = (name, label) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'texture'
      button.dataset.texture = name
      button.innerHTML = '<span></span>'
      button.firstChild.textContent = label
      this.textures.append(button)
      return button
    }
    this.customButton = materialButton('custom', '')
    this.customButton.hidden = true
    this.custom = null
    for (const [name, label] of TEXTURES) {
      materialButton(name, label).style.backgroundImage = `url(${facadePreview(PRESETS[name])})`
    }
    this.textures.addEventListener('click', ({target}) => {
      const button = target.closest('button')
      if (!button) return
      const texture = button.dataset.texture || null
      this.change({texture, material: texture === 'custom' ? this.custom : null})
    })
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
      material.userData.useFacade = {value: 0}
      material.userData.facadeMap = {value: null}
      material.userData.facadeBase = {value: node.getWorldPosition(new THREE.Vector3()).y}
      material.userData.facadeWear = {value: 0}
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

  // The edit a building shows (shared-objects.js decides, the same way for street items)
  shownEdit(target) {
    return this.objects().shownFor(target)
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
    const recipe = recipeOf(look)
    const texture = recipe && facadeTexture(recipe, this.el.renderer)
    material.userData.useFacade.value = texture ? 1 : 0
    material.userData.facadeMap.value = texture || null
    material.userData.facadeWear.value = recipe ? recipe.weathering : 0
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

  // The top of a building as it shows now, where the proposal bubble points
  anchor(target) {
    const building = this.building(target)
    if (!building) return null
    return new THREE.Vector3(building.center.x, building.baseY + building.height * (building.scaleY || 1), building.center.z)
  },

  // Starts the selection wiggle, settling any other building still wiggling
  wiggleBuilding(target) {
    if (!this.building(target)) return
    if (this.wiggle && this.wiggle.target !== target) this.setScale(this.building(this.wiggle.target), 0)
    this.wiggle = {target, start: null}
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
    this.setScale(building, wiggleAt(elapsed))  // 1.5%
  },

  // Opens the edit bar for a building, on the user's own edit of it if they have one
  openBar(target) {
    const building = this.building(target)
    if (!building) return
    if (this.draft) this.closeBar(false)
    this.el.components['object-menu'].close()
    this.el.components['proposal-bubble'].close()
    this.el.components['street-items'].closeBar(false)
    this.entry = this.myEdit(target)
    if (this.entry) this.objects().chosen.set(target, this.entry.row.id)  // shown once the bar closes
    this.draft = {
      target,
      look: this.entry ? lookOf(this.entry.row) : {color: null, height: building.height, texture: null, material: null},
    }
    this.custom = this.draft.look.material
    this.title.textContent = `Building ${building.id}`
    const max = Math.min(400, Math.max(building.height * 3, building.height + 60))
    this.slider.min = MIN_HEIGHT_M
    this.slider.max = Math.round(max)
    this.message.textContent = HINT
    this.text.value = ''
    this.render()
    this.refresh(target)
    this.wiggleBuilding(target)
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
    const {color, height, texture} = this.draft.look
    for (const button of this.colors.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', (button.dataset.color || null) === color)
    }
    const custom = this.customButton
    custom.hidden = !this.custom
    if (this.custom && custom.dataset.recipe !== JSON.stringify(this.custom)) {
      custom.dataset.recipe = JSON.stringify(this.custom)
      custom.style.backgroundImage = `url(${facadePreview(this.custom)})`
      custom.firstChild.textContent = this.custom.name
    }
    for (const button of this.textures.querySelectorAll('button')) {
      button.setAttribute('aria-pressed', (button.dataset.texture || null) === texture)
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

  // Turns a change described in words into a colour, material and height (the backend asks
  // Claude; a material can be a preset or a new recipe) and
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
        body: JSON.stringify({
          prompt, heightM: look.height, builtHeightM: building.height, color: look.color,
          material: recipeOf(look),  // so "bigger windows" can change the current material
        }),
      })
      // The bar may have closed or moved to another building meanwhile
      if (!this.draft || this.draft.target !== target) return
      const patch = {}
      if (body.color !== undefined) patch.color = body.color  // null: the building's own colour
      // A preset's name, 'custom' with a recipe, or null for the building's own facade
      if (body.texture !== undefined) {
        patch.texture = body.texture
        patch.material = null
        const recipe = body.texture === 'custom' && cleanRecipe(body.material)
        if (recipe) {
          this.custom = recipe
          patch.material = recipe
        } else if (body.texture === 'custom') {
          delete patch.texture
        }
      }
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
    // The texture and material columns come from supabase/textures.sql and materials.sql; until
    // those have run, only changes that use them send them, so colour and height keep saving
    if (look.texture || (entry && entry.row.texture !== undefined)) fields.texture = look.texture
    const custom = look.texture === 'custom'
    if (custom || (entry && entry.row.material !== undefined)) fields.material = custom ? look.material : null
    try {
      if (!entry) {
        if (!look.color && !look.texture && Math.abs(look.height - building.height) < 0.25) return  // nothing changed
        const created = await objects.createEdit({
          target,
          ...fields,
          label: describe(look, building),
          pos_x: building.center.x,
          pos_y: building.baseY,
          pos_z: building.center.z,
        })
        if (this.draft && this.draft.target === target) this.entry = created
        objects.chosen.set(target, created.row.id)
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
      this.change({color: null, height: building.height, texture: null, material: null}, false)
    } else {
      this.change({color: null, height: building.height, texture: null, material: null}, Boolean(entry))
    }
  },

  async publish() {
    if (!this.draft) return
    await this.flush()
    const {entry} = this
    if (!entry) {
      toast('Change the colour, material or height first')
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
  const recipe = recipeOf(look)
  if (recipe) parts.push(recipe.name)
  return `${parts.join(' ') || 'unchanged'} building`.slice(0, 40)
}
