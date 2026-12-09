// Circled notes: the lasso button (bottom left, by the move pad) turns a drag into drawing. You
// draw a loop around part of the city, a box asks for your comment, and posting saves a note
// (supabase/notes.sql) that everyone sees in the Common layer.
//
// In the city a note is a mint pin on a thin beam of light over what was circled, which reads
// from any angle. The
// drawn loop itself is never laid into 3D (from anywhere but where it was drawn it would look
// twisted). Instead, opening a note glides the camera to where its author stood and redraws their
// stroke over the view, exactly as drawn. Closing the note glides back to where you were, unless
// you have moved on from the author's view since.
//
// The drawing is on a canvas over the 3D view, so looking around, the move pad and long-presses
// don't see it. On release:
// - what was circled: points on a grid inside the loop are looked up the way a long press is
//   (buildings, street items and trees, placed objects)
// - the stroke is saved as directions from the camera, not screen positions, so it lands on the
//   same spots on any screen size or shape
// - the pin: over the middle of what was circled, a little above the tallest of it; around empty
//   space, over where the stroke touches the city

import {placePopup} from './popup'

const STROKE_POINTS = 64      // points kept along the stroke
const MAX_TARGET_SAMPLES = 90 // grid points looked up inside the loop
const MIN_STROKE_PX = 40      // a smaller scribble is a tap, not a loop
const PIN_M = 0.085           // the pin's radius
const PIN_COLOR = '#34dcc4'   // mint teal, to stand out against the city
const BEAM_M = 0.025          // the beam's radius
const PIN_GROW_M = 22         // farther than this, the pin grows so it stays visible...
const PIN_GROW_MAX = 5        // ...up to this many times its size
const PIN_MIN_M = 2.4         // the pin's height above the ground, at least and at most
const PIN_MAX_M = 30
const MOVED_M = 0.05          // the camera moving more than this hides a redrawn stroke
const MOVED_RAD = 0.01

// A material that setOpacity (shared-objects.js) can fade for the private look
const material = (color, opacity, side = THREE.FrontSide) => {
  const m = new THREE.MeshBasicMaterial({color, transparent: opacity < 1, opacity, side, depthWrite: opacity === 1})
  m.userData.base = {opacity, transparent: opacity < 1}
  return m
}

// A thin beam of light: mint, solid at the pin and fading out towards the ground. Its opacity
// follows material.opacity, which setOpacity changes for the private look.
const beamMaterial = () => {
  const m = new THREE.ShaderMaterial({
    uniforms: {color: {value: new THREE.Color(PIN_COLOR)}, fade: {value: 1}},
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }`,
    fragmentShader: `
      uniform vec3 color;
      uniform float fade;
      varying vec2 vUv;
      void main() {
        gl_FragColor = vec4(color, pow(vUv.y, 1.2) * fade);
        #include <colorspace_fragment>
      }`,
    transparent: true,
    depthWrite: false,
  })
  m.opacity = 1
  m.userData.base = {opacity: 1, transparent: true}
  return m
}

// The glow around a pin: a ring of light just outside the ball (the plane is 2 × GLOW_SIZE ball
// radii across, so the ball's edge is at RIM of its radius), bright mint-white at the edge and
// fading out. Drawn once and shared.
const GLOW_SIZE = 2.6
const RIM = 1 / GLOW_SIZE
let glowTexture = null
const glow = () => {
  if (glowTexture) return glowTexture
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 128
  const c = canvas.getContext('2d')
  const g = c.createRadialGradient(64, 64, 0, 64, 64, 64)
  g.addColorStop(0, 'rgba(230, 255, 250, 1)')
  g.addColorStop(RIM * 0.96, 'rgba(230, 255, 250, 1)')
  g.addColorStop(RIM * 1.12, 'rgba(120, 240, 220, 0.85)')
  g.addColorStop(RIM * 1.7, 'rgba(52, 220, 196, 0.35)')
  g.addColorStop(1, 'rgba(52, 220, 196, 0)')
  c.fillStyle = g
  c.fillRect(0, 0, 128, 128)
  glowTexture = new THREE.CanvasTexture(canvas)
  glowTexture.colorSpace = THREE.SRGBColorSpace
  return glowTexture
}

// Pins in the scene; the component's tick turns each glow to face the camera and grows far pins
// so they stay easy to spot
const pins = new Set()

// The marker for a note, at its entity (on the ground at the middle of what was circled): a thin
// beam of mint light up to a mint pin with a glowing rim, plus invisible shapes that make it easy
// to tap
export const buildNoteMesh = ({pin = PIN_MIN_M}) => {
  const group = new THREE.Group()
  const beam = new THREE.Mesh(new THREE.CylinderGeometry(BEAM_M, BEAM_M, pin, 8, 1, true), beamMaterial())
  beam.position.y = pin / 2
  const hitMaterial = new THREE.MeshBasicMaterial({visible: false})
  hitMaterial.userData.base = {opacity: 1, transparent: false}
  const head = new THREE.Group()
  head.position.y = pin
  const glowMaterial = new THREE.MeshBasicMaterial({map: glow(), transparent: true, depthWrite: false})
  glowMaterial.userData.base = {opacity: 1, transparent: true}
  const halo = new THREE.Mesh(new THREE.PlaneGeometry(PIN_M * GLOW_SIZE * 2, PIN_M * GLOW_SIZE * 2), glowMaterial)
  head.add(
    halo,
    new THREE.Mesh(new THREE.SphereGeometry(PIN_M, 24, 16), material(PIN_COLOR, 1)),
    new THREE.Mesh(new THREE.SphereGeometry(Math.max(PIN_M * 2.5, 0.45), 8, 6), hitMaterial),  // easy to tap
  )
  const hitStem = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, pin, 6), hitMaterial)
  hitStem.position.y = pin / 2
  group.add(beam, head, hitStem)
  group.userData.pin = {beam, head, halo}
  pins.add(group)
  return group
}

// Turns each pin's glow to face the camera, grows far pins (and their beams' width), and keeps
// each beam's fade in step with its opacity, for this frame (called from the component's tick)
const updatePins = (camera) => {
  const cameraPosition = camera.getWorldPosition(new THREE.Vector3())
  const cameraQuaternion = camera.getWorldQuaternion(new THREE.Quaternion())
  const headQuaternion = new THREE.Quaternion()
  const at = new THREE.Vector3()
  for (const group of pins) {
    // Gone from the scene (deleted, or a discarded preview): stop updating it
    let root = group
    while (root.parent) root = root.parent
    if (!root.isScene) {
      if (group.userData.pinAttachedOnce) pins.delete(group)
      continue
    }
    group.userData.pinAttachedOnce = true
    const {beam, head, halo} = group.userData.pin
    const grow = THREE.MathUtils.clamp(head.getWorldPosition(at).distanceTo(cameraPosition) / PIN_GROW_M, 1, PIN_GROW_MAX)
    head.scale.setScalar(grow)
    beam.scale.set(grow, 1, grow)
    head.getWorldQuaternion(headQuaternion)
    halo.quaternion.copy(headQuaternion.invert().multiply(cameraQuaternion))
    beam.material.uniforms.fade.value = beam.material.opacity
  }
}

// Whether a point is inside a polygon of [x, y] points (even-odd rule)
const inside = (x, y, polygon) => {
  let result = false
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const [xi, yi] = polygon[i]
    const [xj, yj] = polygon[j]
    if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi) + xi) result = !result
  }
  return result
}

// `count` points spaced evenly along a stroke (open: it is drawn as it was, ends and all)
const resample = (stroke, count) => {
  const lengths = [0]
  for (let i = 1; i < stroke.length; i++) {
    lengths.push(lengths[i - 1] + Math.hypot(stroke[i][0] - stroke[i - 1][0], stroke[i][1] - stroke[i - 1][1]))
  }
  const total = lengths[lengths.length - 1]
  const points = []
  let k = 1
  for (let n = 0; n < count; n++) {
    const at = (n / (count - 1)) * total
    while (k < stroke.length - 1 && lengths[k] < at) k++
    const span = lengths[k] - lengths[k - 1] || 1
    const t = Math.min(1, (at - lengths[k - 1]) / span)
    points.push([
      stroke[k - 1][0] + (stroke[k][0] - stroke[k - 1][0]) * t,
      stroke[k - 1][1] + (stroke[k][1] - stroke[k - 1][1]) * t,
    ])
  }
  return points
}

// "bench" → "benches", "tree" → "trees", "bike rack" → "bike racks"
const plural = name => (/(s|x|ch|sh)$/.test(name) ? `${name}es`
  : /[^aeiou]y$/.test(name) ? `${name.slice(0, -1)}ies` : `${name}s`)

// "the bench", "the bench and 2 trees", "the bench, 2 trees and Building 573-1"
const joinAnd = parts => (parts.length < 2 ? parts.join('')
  : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`)

const round = (n, digits) => Math.round(n * 10 ** digits) / 10 ** digits

export const circleNotesComponent = {
  init() {
    this.button = document.getElementById('lassoButton')
    this.layer = document.getElementById('lassoLayer')
    this.context = this.layer.getContext('2d')
    this.box = document.getElementById('noteBox')
    this.summary = this.box.querySelector('.summary')
    this.form = document.getElementById('noteForm')
    this.text = document.getElementById('noteText')
    this.raycaster = new THREE.Raycaster()
    this.active = false
    this.stroke = null
    this.draft = null   // a note waiting for its comment: {shape, center, label, preview, anchor}
    this.shown = null   // a stroke redrawn over the view: {stroke, arrived: {position, quaternion}}
    this.returnTo = null  // where you were before opening a note, to glide back to when it closes

    this.button.addEventListener('click', () => this.setActive(!this.active))
    this.el.addEventListener('city-ready', () => { this.button.hidden = false }, {once: true})

    this.layer.addEventListener('pointerdown', event => this.startStroke(event))
    this.layer.addEventListener('pointermove', event => this.extendStroke(event))
    this.layer.addEventListener('pointerup', event => this.endStroke(event))
    this.layer.addEventListener('pointercancel', () => this.clearStroke())
    window.addEventListener('resize', () => this.fitLayer())
    this.fitLayer()

    // city-nav walks on WASD/arrow keys on window; keep typing from moving the camera
    for (const type of ['keydown', 'keyup']) this.text.addEventListener(type, event => event.stopPropagation())
    this.form.addEventListener('submit', (event) => {
      event.preventDefault()
      this.post()
    })
    this.box.querySelector('.close').addEventListener('click', () => this.discard())
    this.box.querySelector('.cancel').addEventListener('click', () => this.discard())
  },

  objects() {
    return this.el.components['shared-objects']
  },

  nav() {
    return this.el.components['city-nav']
  },

  // Turns drawing on or off; turning it on drops a note still waiting for its comment
  setActive(on) {
    if (on) {
      this.discard()
      this.el.components['object-menu'].close()
      this.el.components['proposal-bubble'].close()
      this.hideStroke()
    }
    this.active = on
    this.button.setAttribute('aria-pressed', on)
    this.layer.classList.toggle('active', on)
    if (on) document.getElementById('status').textContent = 'Draw a loop around what you want to talk about'
    else if (this.stroke) this.clearStroke()
  },

  fitLayer() {
    const ratio = window.devicePixelRatio || 1
    this.layer.width = Math.round(window.innerWidth * ratio)
    this.layer.height = Math.round(window.innerHeight * ratio)
    this.context.setTransform(ratio, 0, 0, ratio, 0, 0)
  },

  // ---------- Drawing ----------

  startStroke(event) {
    if (!this.active || this.stroke) return
    event.preventDefault()
    try {
      this.layer.setPointerCapture(event.pointerId)
    } catch {
      // the pointer is already gone; the stroke still works while it stays on the layer
    }
    this.stroke = {pointerId: event.pointerId, points: [[event.clientX, event.clientY]]}
  },

  extendStroke(event) {
    if (!this.stroke || event.pointerId !== this.stroke.pointerId) return
    const {points} = this.stroke
    const [lx, ly] = points[points.length - 1]
    if (Math.hypot(event.clientX - lx, event.clientY - ly) < 3) return
    points.push([event.clientX, event.clientY])
    this.drawStroke(points, 1)
  },

  endStroke(event) {
    if (!this.stroke || event.pointerId !== this.stroke.pointerId) return
    const {points} = this.stroke
    this.stroke = null
    const xs = points.map(p => p[0])
    const ys = points.map(p => p[1])
    const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys))
    if (points.length < 8 || size < MIN_STROKE_PX) {
      this.drawStroke([], 0)
      return
    }
    this.finish(points)
  },

  clearStroke() {
    this.stroke = null
    this.drawStroke([], 0)
  },

  // A stroke: a white line with a soft shadow, closed with a faint fill
  drawStroke(points, alpha) {
    const c = this.context
    c.clearRect(0, 0, window.innerWidth, window.innerHeight)
    if (points.length < 2 || alpha <= 0) return
    c.globalAlpha = alpha
    c.beginPath()
    c.moveTo(points[0][0], points[0][1])
    for (const [x, y] of points) c.lineTo(x, y)
    c.closePath()
    c.fillStyle = 'rgba(255, 255, 255, 0.14)'
    c.fill()
    c.lineWidth = 4
    c.lineJoin = 'round'
    c.lineCap = 'round'
    c.strokeStyle = '#ffffff'
    c.shadowColor = 'rgba(30, 45, 85, 0.45)'
    c.shadowBlur = 6
    c.stroke()
    c.shadowBlur = 0
    c.globalAlpha = 1
  },

  // ---------- Finding what the loop is around and where it touches the city ----------

  rayAt(x, y) {
    const rect = this.el.canvas.getBoundingClientRect()
    const ndc = new THREE.Vector2(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(ndc, this.el.camera)
    return this.raycaster.ray
  },

  // The stroke as directions in the camera's own space, so it can be redrawn from the same view
  // on any screen
  directions(stroke) {
    const inverse = this.el.camera.getWorldQuaternion(new THREE.Quaternion()).invert()
    return resample(stroke, STROKE_POINTS).map(([x, y]) => {
      const d = this.rayAt(x, y).direction.clone().applyQuaternion(inverse)
      return [round(d.x, 4), round(d.y, 4), round(d.z, 4)]
    })
  },

  // Where the pin goes, in site meters: over the middle of what was circled, or of where the
  // stroke touches buildings or the ground, and how high. Null if it was all sky.
  markerSpot(stroke, targets) {
    const meshes = ['cityBuildings', 'ground']
      .map(id => document.getElementById(id).getObject3D('mesh'))
      .filter(Boolean)
    const frame = document.getElementById('siteFrame').object3D
    const hits = []
    for (const [x, y] of resample(stroke, 32)) {
      this.rayAt(x, y)
      const hit = this.raycaster.intersectObjects(meshes, true)[0]
      if (hit) hits.push(frame.worldToLocal(hit.point.clone()))
    }
    if (!hits.length) return null
    const {city} = this.nav()
    const groundAt = (x, z) => (city ? city.groundY(x, z) : Math.min(...hits.map(p => p.y)))

    const things = this.footprints(targets)
    let cx
    let cz
    let top
    if (things.length) {
      cx = things.reduce((sum, t) => sum + t.x, 0) / things.length
      cz = things.reduce((sum, t) => sum + t.z, 0) / things.length
      top = Math.max(...things.map(t => t.height))
    } else {
      cx = hits.reduce((sum, p) => sum + p.x, 0) / hits.length
      cz = hits.reduce((sum, p) => sum + p.z, 0) / hits.length
      top = Math.max(...hits.map(p => p.y)) - groundAt(cx, cz)
    }
    return {
      center: [round(cx, 2), round(groundAt(cx, cz), 2), round(cz, 2)],
      pin: round(THREE.MathUtils.clamp(top + 0.8, PIN_MIN_M, PIN_MAX_M), 2),
    }
  },

  // Where each circled thing stands, in site meters: its middle and height
  footprints(targets) {
    const items = this.el.components['street-items']
    const edits = this.el.components['building-edits']
    const {objects} = this.objects()
    const things = []
    for (const target of targets) {
      if (target.startsWith('item:')) {
        const item = items.item(target)
        if (item) things.push({x: item.x, z: item.z, height: item.height})
      } else if (objects.has(target)) {
        const {row} = objects.get(target)
        things.push({x: row.pos_x, z: row.pos_z, height: row.height_m})
      } else {
        const building = edits.building(target)
        if (building) {
          things.push({x: building.center.x, z: building.center.z, height: building.height})
        }
      }
    }
    return things
  },

  // What was inside the loop: building names, street item keys and placed objects' ids
  circled(stroke) {
    const xs = stroke.map(p => p[0])
    const ys = stroke.map(p => p[1])
    const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
    const step = Math.max(8, Math.sqrt(((x1 - x0) * (y1 - y0)) / MAX_TARGET_SAMPLES))
    const items = this.el.components['street-items']
    const edits = this.el.components['building-edits']
    const objects = this.objects()
    const placed = [...objects.objects.values()].filter(entry => entry.row.kind === 'object' && entry.shown)
    const found = new Set()
    for (let y = y0 + step / 2; y < y1; y += step) {
      for (let x = x0 + step / 2; x < x1; x += step) {
        if (!inside(x, y, stroke)) continue
        const item = items.pick(x, y)
        if (item) found.add(item)
        const building = edits.pick(x, y)
        if (building) found.add(building)
        if (placed.length) {
          this.rayAt(x, y)
          const hit = this.raycaster.intersectObjects(placed.map(entry => entry.el.object3D), true)[0]
          if (hit) {
            const entry = placed.find(({el}) => {
              let node = hit.object
              while (node && node !== el.object3D) node = node.parent
              return node
            })
            if (entry) found.add(entry.row.id)
          }
        }
      }
    }
    return [...found]
  },

  // Names for what was circled, for the note's label and the comment box
  describe(targets) {
    const items = this.el.components['street-items']
    const edits = this.el.components['building-edits']
    const {objects} = this.objects()
    const buildings = []
    const counts = new Map()  // name → how many
    for (const target of targets) {
      if (target.startsWith('item:')) {
        const item = items.item(target)
        if (item) counts.set(item.name, (counts.get(item.name) || 0) + 1)
      } else if (objects.has(target)) {
        const {row} = objects.get(target)
        const name = row.label || row.prompt
        counts.set(name, (counts.get(name) || 0) + 1)
      } else {
        const building = edits.building(target)
        if (building) buildings.push(`Building ${building.id}`)
      }
    }
    const parts = [...counts].sort((a, b) => b[1] - a[1])
      .map(([name, n]) => (n === 1 ? `the ${name}` : `${n} ${plural(name)}`))
    if (buildings.length === 1) parts.push(buildings[0])
    else if (buildings.length) parts.push(`${buildings.length} buildings`)

    let label = 'note'
    for (const candidate of [
      `note on ${joinAnd(parts)}`,
      `note on ${parts[0]} and ${parts.length - 1} more`,
      `note on ${targets.length} things`,
    ]) {
      if (parts.length && candidate.length <= 40) {
        label = candidate
        break
      }
    }
    return {label, list: parts.length ? `Circled ${joinAnd(parts)}` : 'Circled a spot in the street'}
  },

  // ---------- The comment ----------

  // The stroke is done: find what it circles and where its marker goes, and ask for a comment.
  // The stroke stays drawn while the view doesn't move.
  finish(stroke) {
    const targets = this.circled(stroke)
    const spot = this.markerSpot(stroke, targets)
    if (!spot) {
      this.drawStroke([], 0)
      document.getElementById('status').textContent = 'Draw on the street or a building'
      return
    }
    const {label, list} = this.describe(targets)
    const shape = {
      view: this.nav().viewState(),
      stroke: this.directions(stroke),
      targets,
      pin: spot.pin,
    }

    const preview = buildNoteMesh(shape)
    preview.position.set(...spot.center)
    const frame = document.getElementById('siteFrame').object3D
    frame.add(preview)
    const anchor = frame.localToWorld(new THREE.Vector3(spot.center[0], spot.center[1] + spot.pin + PIN_M, spot.center[2]))
    this.draft = {shape, center: spot.center, label, preview, anchor}

    this.setActive(false)
    this.showStroke(shape.stroke)
    this.summary.textContent = list
    this.text.value = ''
    this.box.hidden = false
    this.text.focus({preventScroll: true})
  },

  async post() {
    const comment = this.text.value.trim()
    if (!comment || !this.draft) return
    const submit = this.form.querySelector('[type=submit]')
    submit.disabled = true
    const {shape, center, label} = this.draft
    try {
      await this.objects().createNote({shape, center, label, comment})
      this.discard()
    } catch (err) {
      document.getElementById('status').textContent = `Could not post: ${err.message}`
    } finally {
      submit.disabled = false
    }
  },

  // Drops the note waiting for its comment
  discard() {
    if (!this.draft) return
    this.draft.preview.removeFromParent()
    this.draft.preview.traverse(({geometry, material: m}) => {
      if (geometry) geometry.dispose()
      if (m) m.dispose()
    })
    this.draft = null
    this.box.hidden = true
    this.text.blur()
    this.hideStroke()
  },

  // ---------- Showing a note as its author drew it ----------

  // Opening a note (object-menu.js): glide to its author's view and redraw the stroke there.
  // Where you were is kept (the first place, if you open one note after another).
  replay(entry) {
    const {shape} = entry.row
    if (!shape || !shape.view || !shape.stroke) return
    if (this.active) this.setActive(false)
    const nav = this.nav()
    if (!this.returnTo) this.returnTo = nav.viewState()
    nav.showView(shape.view)
    this.showStroke(shape.stroke)
  },

  // The note closed (object-menu.js): glide back to where you were, unless you moved on from
  // the author's view yourself
  leave() {
    const back = this.shown && this.returnTo
    this.returnTo = null
    this.hideStroke()
    if (back) this.nav().showView(back)
  },

  // Draws a stroke (camera-space directions) once the camera is still, until it moves again
  showStroke(stroke) {
    this.shown = {stroke, arrived: null}
  },

  hideStroke() {
    if (!this.shown) return
    this.shown = null
    if (!this.stroke) this.drawStroke([], 0)
  },

  // The stroke's directions as screen points from the camera as it is now
  strokeOnScreen(stroke) {
    const camera = this.el.camera
    camera.updateMatrixWorld()
    const position = camera.getWorldPosition(new THREE.Vector3())
    const quaternion = camera.getWorldQuaternion(new THREE.Quaternion())
    const rect = this.el.canvas.getBoundingClientRect()
    return stroke.map(([x, y, z]) => {
      const p = new THREE.Vector3(x, y, z).applyQuaternion(quaternion).multiplyScalar(10).add(position).project(camera)
      return [rect.left + (p.x + 1) / 2 * rect.width, rect.top + (1 - p.y) / 2 * rect.height]
    })
  },

  tick() {
    if (pins.size) updatePins(this.el.camera)
    if (this.draft) placePopup(this.box, this.draft.anchor, this.el)
    if (!this.shown) return
    const nav = this.nav()
    if (nav.transition) return  // still gliding there
    const camera = this.el.camera
    const position = camera.getWorldPosition(new THREE.Vector3())
    const quaternion = camera.getWorldQuaternion(new THREE.Quaternion())
    const {shown} = this
    if (!shown.arrived) {
      shown.arrived = {position, quaternion}
      this.drawStroke(this.strokeOnScreen(shown.stroke), 1)
    } else if (position.distanceTo(shown.arrived.position) > MOVED_M ||
        quaternion.angleTo(shown.arrived.quaternion) > MOVED_RAD) {
      // You moved on, so the stroke no longer lines up, and closing the note leaves you here
      this.returnTo = null
      this.hideStroke()
    }
  },
}
