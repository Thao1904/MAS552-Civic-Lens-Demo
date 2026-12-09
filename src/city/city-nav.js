// Moving around the 3D city: walking at eye height, and a bird's-eye view.
//
// Walking
//   phone/tablet  move pad (bottom left): ▲ ▼ walk, ◀ ▶ turn, ⌃ ⌄ look up and down; hold a
//                 button to keep going. Swipe left or right anywhere to change layer (Mine,
//                 Common, Both). The eye in the middle of the pad turns on drag to look instead.
//   laptop        W/S or ↑/↓ walk, A/D step sideways, ←/→ turn, Shift runs, drag to look (the
//                 eye button is on by default with a mouse)
//   Buildings (walk map, see city-data.js) stop you, and so does the site boundary.
// Bird's-eye (the round button next to the move pad, or B)
//   One finger or the mouse drags the map, two fingers pinch to zoom and twist to turn, the
//   mouse wheel zooms, the pad or keys pan (▲ ▼), turn (◀ ▶) and zoom (⌃ ⌄). "Walk here" drops you back at street level in
//   the middle of the view.
// Lens: walking uses a 50 mm-equivalent "normal" lens, the human eye's perspective; bird's-eye a
//   wider 28 mm. Both are matched on the screen's diagonal, so they hold in portrait and landscape.
// Flying: the site plan (goTo) and proposals picked in the list, the bell or the activity feed
//   (flyTo) glide you there, arcing over the buildings on long hops.
//
// A press that moves more than a few pixels, lasts long, or uses two fingers is a drag, not a
// tap: wasDrag tells tap-place and shared-objects to ignore the click A-Frame's cursor sends
// when it ends.

import {loadCity, BUILDING, OUTSIDE} from './city-data'
import {tuneCityTextures} from './city-textures'
import {TextureStreamer} from './texture-streamer'
import {toast} from '../toast'

const EYE_HEIGHT_M = 1.8
const BODY_RADIUS_M = 0.3
const WALK_SPEED = 6        // m/s (keys, or ▲ ▼ on the pad)
const RUN_SPEED = 10        // m/s with Shift
const TURN_SPEED = 1.6      // rad/s (←/→, or ◀ ▶ on the pad)
const LOOK_PER_PX = 0.005   // rad per pixel dragged
const PITCH_LIMIT = 1.35    // rad, up and down
const TILT_SPEED = 0.9      // rad/s (⌃ ⌄ on the pad)
const NUDGE_TURN = 0.26     // rad: one press of ◀ ▶ from the keyboard (Enter or Space)
const NUDGE_TILT = 0.2      // rad: one press of ⌃ ⌄ from the keyboard

// A swipe changes layer: mostly sideways, far enough and quick, with drag to look off
const SWIPE_MIN_PX = 50
const SWIPE_RATIO = 1.4     // sideways distance over up-down distance
const SWIPE_MAX_MS = 700
// The "swipe to change layer" hint shows until the first swipe, or for 10 s, once per device
const HINT_MS = 10000
const HINT_KEY = 'civicLens.swipeHintSeen'
const hintSeen = () => {
  try {
    return localStorage.getItem(HINT_KEY) === 'yes'
  } catch {
    return false
  }
}

const BIRD_PITCH = -0.95         // rad: looking down about 55°
const BIRD_START_DISTANCE = 220  // m from the camera to the point in the middle of the view
const BIRD_MIN_DISTANCE = 30
const BIRD_MAX_DISTANCE = 1100
const BIRD_PAN_SPEED = 0.6       // fraction of the view distance per second (keys, pad)

const TRANSITION_MS = 900
// Long glides at street level (site plan, flying to a proposal) arc up over the buildings
const HOP_MIN_DISTANCE = 30     // m: shorter glides stay low
const HOP_MS_PER_M = 2.5
const HOP_MAX_MS = 2600
const HOP_HEIGHT_PER_M = 0.3
const HOP_MAX_HEIGHT = 150      // m

// Flying to a proposal: where to stand, and how to frame it
const FLY_VIEW_FACTOR = 2       // distance as a multiple of the object's size (+ 2 m)
const FLY_MIN_DISTANCE = 6      // m
const FLY_MAX_DISTANCE = 30     // m
const FLY_LOOK_LOWER = 0.15     // look this fraction of the view lower, so the object sits high
const FLY_BIRD_DISTANCE = 60    // m: bird's-eye zoom on a proposal

const TAP_TOLERANCE_PX = 8
const TAP_MAX_MS = 450
const EDGE_TOAST_MS = 3000

// Each view's fog and camera lens. Lenses are focal lengths in 35 mm-camera terms: 50 mm is the
// photographers' "normal" lens, whose perspective matches the human eye, so things look the size
// you'd expect standing there. From above, a wider lens takes in more of the site.
const VIEWS = {
  walk: {near: 300, far: 1100, lensMM: 50},
  bird: {near: 900, far: 2600, lensMM: 28},
}
const FULL_FRAME_DIAGONAL_MM = 43.27  // of a 36 x 24 mm film frame

// The vertical field of view (degrees, as the camera takes it) that gives a screen of this
// aspect (width / height) the same diagonal field of view as the lens, in portrait or landscape
const fovForLens = (lensMM, aspect) => {
  const halfDiagonal = Math.atan(FULL_FRAME_DIAGONAL_MM / 2 / lensMM)
  const halfVertical = Math.atan(Math.tan(halfDiagonal) / Math.sqrt(1 + aspect * aspect))
  return THREE.MathUtils.radToDeg(2 * halfVertical)
}

// What taps on the ground hit: the ground-height grid (5 m) as an invisible mesh, ~60,000
// triangles instead of the ground plan's ~430,000. It follows the ground plan's top layer, so a
// tap lands on what you see. (Raycasting ignores visibility; the renderer skips it.)
const buildTapSurface = (city) => {
  const {x0, z0, step, cols, rows} = city.heights
  const positions = new Float32Array(cols * rows * 3)
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = (r * cols + c) * 3
      positions[i] = x0 + c * step
      positions[i + 1] = city.heightCm[r * cols + c] / 100
      positions[i + 2] = z0 + r * step
    }
  }
  const indices = []
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c
      indices.push(a, a + cols, a + 1, a + 1, a + cols, a + cols + 1)
    }
  }
  const geometry = new THREE.BufferGeometry()
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geometry.setIndex(indices)
  geometry.computeBoundingSphere()
  geometry.computeBoundingBox()
  return new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({visible: false}))
}

const isTyping = target => target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName)
const ease = t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2)

// A pin that shows where you are while looking from above
const buildMarker = () => {
  const material = new THREE.MeshBasicMaterial({color: '#4ea8ff'})
  const group = new THREE.Group()
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.15, 0.15, 3, 8), material)
  stem.position.y = 1.5
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.9, 16, 12), material)
  head.position.y = 3.6
  group.add(stem, head)
  group.visible = false
  return group
}

export const cityNavComponent = {
  init() {
    this.city = null
    this.ready = false
    this.mode = 'walk'
    this.walk = {x: 0, z: 0, yaw: 0, pitch: 0, eyeY: null}
    this.bird = {x: 0, z: 0, yaw: 0, distance: BIRD_START_DISTANCE}
    this.transition = null
    this.keys = new Set()
    this.pad = {forward: 0, turn: 0, tilt: 0}  // move pad buttons held: -1, 0 or 1 each
    // Drag to look: on with a mouse, off on touch screens, where a sideways swipe changes layer
    this.dragLook = !window.matchMedia('(pointer: coarse)').matches
    this.pointers = new Map()  // pointers down on the canvas: id → {x, y}
    this.gesture = null        // where and when the current press began
    this.wasDrag = false       // the last press was a drag (not a tap)
    this.lastEdgeToast = 0

    this.camera = document.getElementById('camera').object3D
    this.camera.rotation.order = 'YXZ'  // yaw, then pitch
    this.marker = buildMarker()
    document.getElementById('siteFrame').object3D.add(this.marker)

    this.birdButton = document.getElementById('birdButton')
    this.birdButton.addEventListener('click', () => this.toggleBird())

    this.load()
    this.listenToKeys()
    this.listenToPointers()
    this.setUpPad()
  },

  // Loads the walk map and the model files, showing progress
  async load() {
    const screen = document.getElementById('cityLoading')
    const bar = screen.querySelector('progress')
    screen.hidden = false
    const ids = ['cityGround', 'cityBuildings', 'cityTrees', 'cityStreet']
    const parts = ids.map(id => new Promise((resolve, reject) => {
      const el = document.getElementById(id)
      const loaded = () => {
        tuneCityTextures(el.getObject3D('mesh'), this.el.renderer)
        resolve()
      }
      if (el.getObject3D('mesh')) loaded()
      el.addEventListener('model-loaded', loaded, {once: true})
      el.addEventListener('model-error', () => reject(new Error('Could not load the 3D model')), {once: true})
    }))
    const textures = fetch('assets/city/textures.json').then((response) => {
      if (!response.ok) throw new Error('Could not load the texture list')
      return response.json()
    })
    const all = [loadCity(), textures, ...parts]
    let done = 0
    all.forEach(p => p.then(() => { bar.value = ++done / all.length }, () => {}))

    try {
      const [city, manifest] = await Promise.all(all)
      this.city = city
      const buildings = document.getElementById('cityBuildings').getObject3D('mesh')
      this.streamer = new TextureStreamer(buildings, this.el.renderer, manifest.textures)
    } catch (err) {
      screen.querySelector('p').textContent = err.message
      bar.hidden = true
      return
    }

    document.getElementById('ground').setObject3D('mesh', buildTapSurface(this.city))
    const {spawn} = this.city
    this.walk.x = spawn.x
    this.walk.z = spawn.z
    this.walk.yaw = THREE.MathUtils.degToRad(spawn.yawDeg)
    this.setLens(VIEWS.walk.lensMM)
    this.ready = true
    screen.hidden = true
    document.getElementById('movePad').hidden = false
    this.birdButton.hidden = false
    this.updateSwipeHint()
    this.el.emit('city-ready', {city: this.city})
  },

  listenToKeys() {
    window.addEventListener('keydown', (event) => {
      if (isTyping(event.target) || event.metaKey || event.ctrlKey) return
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      if (key === 'b' && !event.repeat) {
        this.toggleBird()
        return
      }
      this.keys.add(key)
      if (key.startsWith('Arrow')) event.preventDefault()
    })
    window.addEventListener('keyup', (event) => {
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key
      this.keys.delete(key)
      if (key === 'Shift') this.keys.delete('Shift')
    })
    // Keys held while the window loses focus never send keyup
    window.addEventListener('blur', () => this.keys.clear())
  },

  // Drag to look (walking) or to move the map (bird's-eye), pinch and twist with two fingers.
  // These listen on window without capture, so a press the gumball claims (it stops the event
  // in the capture phase) never gets here.
  listenToPointers() {
    window.addEventListener('pointerdown', (event) => {
      if (event.target !== this.el.canvas || event.button > 0) return
      this.pointers.set(event.pointerId, {x: event.clientX, y: event.clientY})
      if (this.pointers.size === 1) {
        this.gesture = {x: event.clientX, y: event.clientY, time: performance.now()}
        this.wasDrag = false
      } else {
        this.wasDrag = true  // a second finger: pinch or twist, never a tap or a swipe
        if (this.gesture) this.gesture.multi = true
      }
    })

    window.addEventListener('pointermove', (event) => {
      const last = this.pointers.get(event.pointerId)
      if (!last) return
      const twoFingers = this.pointers.size === 2 ? this.fingerSpan() : null
      const dx = event.clientX - last.x
      const dy = event.clientY - last.y
      last.x = event.clientX
      last.y = event.clientY

      if (!this.wasDrag && this.gesture &&
        Math.hypot(event.clientX - this.gesture.x, event.clientY - this.gesture.y) > TAP_TOLERANCE_PX) {
        this.wasDrag = true
      }
      if (!this.wasDrag || this.transition || !this.ready) return

      if (twoFingers) {
        const now = this.fingerSpan()
        if (this.mode === 'bird') {
          this.zoomBird(twoFingers.length / now.length)
          this.bird.yaw += now.angle - twoFingers.angle
        }
      } else if (this.pointers.size === 1) {
        if (this.mode === 'walk') {
          // With drag to look off, a one-finger drag is a swipe, judged when it ends
          if (!this.dragLook) return
          // Drag the view: dragging right turns left, dragging down looks up
          this.walk.yaw += dx * LOOK_PER_PX
          this.walk.pitch = THREE.MathUtils.clamp(this.walk.pitch + dy * LOOK_PER_PX, -PITCH_LIMIT, PITCH_LIMIT)
        } else {
          this.panBirdByPixels(dx, dy)
        }
      }
    })

    const release = (event) => {
      if (!this.pointers.delete(event.pointerId)) return
      const g = this.gesture
      if (g && performance.now() - g.time > TAP_MAX_MS) this.wasDrag = true
      if (event.type === 'pointerup' && this.pointers.size === 0 && g && !g.multi) {
        const dir = this.swipeDirection(g, event)
        if (dir) {
          this.el.emit('layer-swipe', {dir})
          this.retireSwipeHint()
        }
      }
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)

    window.addEventListener('wheel', (event) => {
      if (event.target !== this.el.canvas || this.mode !== 'bird' || this.transition) return
      event.preventDefault()
      this.zoomBird(Math.exp(event.deltaY * 0.001))
    }, {passive: false})
  },

  // Length and angle of the line between the two fingers on the canvas
  fingerSpan() {
    const [a, b] = [...this.pointers.values()]
    return {length: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)), angle: Math.atan2(b.y - a.y, b.x - a.x)}
  },

  // Which way a one-finger press that just ended swiped: 1 (to the left: next layer), -1 (to the
  // right: previous layer) or 0 (not a swipe). Only when walking with drag to look off.
  swipeDirection(g, event) {
    if (this.dragLook || this.mode !== 'walk' || !this.ready || this.transition) return 0
    const dx = event.clientX - g.x
    const dy = event.clientY - g.y
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < SWIPE_RATIO * Math.abs(dy)) return 0
    if (performance.now() - g.time > SWIPE_MAX_MS) return 0
    return dx < 0 ? 1 : -1
  },

  // The move pad: hold ▲ ▼ to walk, ◀ ▶ to turn, ⌃ ⌄ to look up and down (from above: pan,
  // turn and zoom). From the keyboard (Enter or Space on a focused button) each press nudges
  // once. The eye in the middle turns drag to look on and off.
  setUpPad() {
    const hold = (id, key, value, nudge) => {
      const button = document.getElementById(id)
      let held = null
      button.addEventListener('pointerdown', (event) => {
        event.preventDefault()
        held = event.pointerId
        button.setPointerCapture(event.pointerId)
        button.classList.add('held')
        this.pad[key] = value
      })
      const end = (event) => {
        if (event.pointerId !== held) return
        held = null
        button.classList.remove('held')
        if (this.pad[key] === value) this.pad[key] = 0
      }
      ;['pointerup', 'pointercancel', 'lostpointercapture'].forEach(type => button.addEventListener(type, end))
      // A click with no pointer behind it (detail 0) comes from the keyboard
      button.addEventListener('click', (event) => {
        if (event.detail === 0 && this.ready && !this.transition) nudge()
      })
    }
    const step = sign => () => {
      if (this.mode !== 'walk') return
      const w = this.walk
      this.tryMove(-Math.sin(w.yaw) * sign, -Math.cos(w.yaw) * sign)
    }
    const turn = sign => () => {
      if (this.mode === 'walk') this.walk.yaw += sign * NUDGE_TURN
      else this.bird.yaw += sign * NUDGE_TURN
    }
    const tilt = sign => () => {
      if (this.mode === 'walk') {
        this.walk.pitch = THREE.MathUtils.clamp(this.walk.pitch + sign * NUDGE_TILT, -PITCH_LIMIT, PITCH_LIMIT)
      } else {
        this.zoomBird(sign > 0 ? 0.85 : 1 / 0.85)
      }
    }
    hold('padForward', 'forward', 1, step(1))
    hold('padBack', 'forward', -1, step(-1))
    hold('padLeft', 'turn', 1, turn(1))
    hold('padRight', 'turn', -1, turn(-1))
    hold('padUp', 'tilt', 1, tilt(1))
    hold('padDown', 'tilt', -1, tilt(-1))

    this.lookButton = document.getElementById('padLook')
    this.lookButton.addEventListener('click', () => {
      this.setDragLook(!this.dragLook)
      toast(this.dragLook
        ? 'Drag to look is on. Tap the eye again to swipe between layers.'
        : 'Drag to look is off. Swipe left or right anywhere to change layer.')
    })
    this.setDragLook(this.dragLook)
  },

  setDragLook(on) {
    this.dragLook = on
    this.lookButton.setAttribute('aria-pressed', String(on))
    this.updateSwipeHint()
  },

  // The "swipe to change layer" hint over the pad: walking with drag to look off
  updateSwipeHint() {
    const hint = document.getElementById('swipeHint')
    if (!hint) return
    if (this.hintRetired === undefined) this.hintRetired = hintSeen()
    hint.hidden = this.hintRetired || !(this.ready && this.mode === 'walk' && !this.dragLook)
    if (!hint.hidden && !this.hintTimer) this.hintTimer = setTimeout(() => this.retireSwipeHint(), HINT_MS)
  },

  retireSwipeHint() {
    if (this.hintRetired) return
    this.hintRetired = true
    try {
      localStorage.setItem(HINT_KEY, 'yes')
    } catch {
      // gone until the page reloads
    }
    this.updateSwipeHint()
  },

  // Movement asked for this frame: forward and right (-1..1, more with Shift) and turn (rad/s)
  input() {
    const k = this.keys
    let forward = 0
    let right = 0
    let turn = 0
    if (k.has('w') || k.has('ArrowUp')) forward += 1
    if (k.has('s') || k.has('ArrowDown')) forward -= 1
    if (k.has('d')) right += 1
    if (k.has('a')) right -= 1
    if (k.has('ArrowRight') || k.has('e')) turn -= TURN_SPEED
    if (k.has('ArrowLeft') || k.has('q')) turn += TURN_SPEED

    forward += this.pad.forward
    turn += this.pad.turn * TURN_SPEED
    return {forward, right, turn, tilt: this.pad.tilt, run: k.has('Shift')}
  },

  tick(time, delta) {
    if (!this.ready) return
    const dt = Math.min(delta || 16, 100) / 1000
    // Turning the phone or resizing the window changes the aspect: keep the same lens
    if (this.el.camera.aspect !== this.lensAspect) this.setLens(this.lensMM)
    // Full-size textures for the buildings near where the camera is, or is flying to
    this.streamer.update(this.transition ? this.transition.to.position : this.camera.position)

    if (this.transition) {
      this.stepTransition()
      return
    }

    const {forward, right, turn, tilt, run} = this.input()
    if (this.mode === 'walk') {
      const w = this.walk
      w.yaw += turn * dt
      if (tilt) w.pitch = THREE.MathUtils.clamp(w.pitch + tilt * TILT_SPEED * dt, -PITCH_LIMIT, PITCH_LIMIT)
      const speed = (run ? RUN_SPEED : WALK_SPEED) * dt
      // Camera forward is -z turned by yaw
      const dx = (-Math.sin(w.yaw) * forward + Math.cos(w.yaw) * right) * speed
      const dz = (-Math.cos(w.yaw) * forward - Math.sin(w.yaw) * right) * speed
      if (dx || dz) this.tryMove(dx, dz)
      this.applyWalkPose(dt)
    } else {
      const b = this.bird
      b.yaw += turn * dt
      const step = b.distance * BIRD_PAN_SPEED * dt * (run ? 2.5 : 1)
      this.panBird((Math.cos(b.yaw) * right - Math.sin(b.yaw) * forward) * step,
        (-Math.sin(b.yaw) * right - Math.cos(b.yaw) * forward) * step)
      if (this.keys.has('=') || this.keys.has('+')) this.zoomBird(1 - dt)
      if (this.keys.has('-')) this.zoomBird(1 + dt)
      if (tilt) this.zoomBird(1 - tilt * dt)
      this.applyBirdPose()
    }
  },

  // Walks by (dx, dz), sliding along walls; buildings and the boundary stop you
  tryMove(dx, dz) {
    const w = this.walk
    // Straight on, else slide along the wall (only along an axis the step actually moves on)
    const options = [[w.x + dx, w.z + dz]]
    if (Math.abs(dx) > 1e-4) options.push([w.x + dx, w.z])
    if (Math.abs(dz) > 1e-4) options.push([w.x, w.z + dz])
    for (const [x, z] of options) {
      if (this.city.canStand(x, z, BODY_RADIUS_M)) {
        w.x = x
        w.z = z
        return
      }
    }
    if (this.city.blockerAt(w.x + dx, w.z + dz, BODY_RADIUS_M) === OUTSIDE) {
      const now = performance.now()
      if (now - this.lastEdgeToast > EDGE_TOAST_MS) {
        this.lastEdgeToast = now
        toast('This is the edge of the site')
      }
    }
  },

  walkPose() {
    const w = this.walk
    const y = this.city.groundY(w.x, w.z) + EYE_HEIGHT_M
    return {position: new THREE.Vector3(w.x, y, w.z), pitch: w.pitch, yaw: w.yaw}
  },

  applyWalkPose(dt) {
    const pose = this.walkPose()
    // Ease the eye height over small steps in the ground
    const w = this.walk
    w.eyeY = w.eyeY === null ? pose.position.y : w.eyeY + (pose.position.y - w.eyeY) * Math.min(1, dt * 8)
    pose.position.y = w.eyeY
    this.setCamera(pose)
  },

  birdPose() {
    const b = this.bird
    const cos = Math.cos(BIRD_PITCH)
    const target = new THREE.Vector3(b.x, this.city.groundY(b.x, b.z), b.z)
    // The camera looks along (-sin yaw · cos pitch, sin pitch, -cos yaw · cos pitch)
    const back = new THREE.Vector3(Math.sin(b.yaw) * cos, -Math.sin(BIRD_PITCH), Math.cos(b.yaw) * cos)
    return {position: target.addScaledVector(back, b.distance), pitch: BIRD_PITCH, yaw: b.yaw}
  },

  applyBirdPose() {
    this.setCamera(this.birdPose())
    // Keep the "you are here" pin readable from any height
    this.marker.scale.setScalar(Math.max(1, this.bird.distance / 120))
  },

  setCamera({position, pitch, yaw}) {
    this.camera.position.copy(position)
    this.camera.rotation.set(pitch, yaw, 0)
  },

  // Moves the bird's-eye view so the ground follows a drag of (dx, dy) pixels
  panBirdByPixels(dx, dy) {
    const b = this.bird
    const fov = THREE.MathUtils.degToRad(this.el.camera.fov)
    const metersPerPx = (2 * b.distance * Math.tan(fov / 2)) / this.el.canvas.clientHeight
    const right = -dx * metersPerPx
    // The view is tilted, so ground distances along the view are stretched
    const forward = (dy * metersPerPx) / Math.sin(-BIRD_PITCH)
    this.panBird(Math.cos(b.yaw) * right - Math.sin(b.yaw) * forward,
      -Math.sin(b.yaw) * right - Math.cos(b.yaw) * forward)
  },

  // Moves the middle of the bird's-eye view, kept over the site
  panBird(dx, dz) {
    const {x0, z0, cell, cols, rows} = this.city.grid
    const b = this.bird
    b.x = THREE.MathUtils.clamp(b.x + dx, x0, x0 + cols * cell)
    b.z = THREE.MathUtils.clamp(b.z + dz, z0, z0 + rows * cell)
  },

  zoomBird(factor) {
    const b = this.bird
    b.distance = THREE.MathUtils.clamp(b.distance * factor, BIRD_MIN_DISTANCE, BIRD_MAX_DISTANCE)
  },

  // Switches between walking and bird's-eye, gliding the camera between the two
  toggleBird() {
    if (!this.ready || this.transition) return
    if (this.mode === 'walk') {
      const w = this.walk
      Object.assign(this.bird, {x: w.x, z: w.z, yaw: w.yaw})
      this.setMode('bird')
      this.marker.position.set(w.x, this.city.groundY(w.x, w.z), w.z)
      this.marker.visible = true
      this.startTransition(this.birdPose(), VIEWS.bird)
    } else {
      // Land in the middle of the view, or the nearest place you can stand
      const b = this.bird
      const spot = this.city.nearestStandable(b.x, b.z, BODY_RADIUS_M) || this.walk
      Object.assign(this.walk, {x: spot.x, z: spot.z, yaw: b.yaw, pitch: 0, eyeY: null})
      this.setMode('walk')
      this.marker.visible = false
      this.startTransition(this.walkPose(), VIEWS.walk)
    }
  },

  // Goes to a spot on the site (from the site plan): walking, to the nearest place you can stand;
  // from above, centers the view there
  goTo(x, z) {
    if (!this.ready) return
    if (this.mode === 'bird') {
      this.panBird(x - this.bird.x, z - this.bird.z)
      this.startTransition(this.birdPose(), VIEWS.bird)
      return
    }
    const spot = this.city.nearestStandable(x, z, BODY_RADIUS_M)
    if (!spot) {
      toast('You can’t stand there')
      return
    }
    Object.assign(this.walk, {x: spot.x, z: spot.z, eyeY: null})
    this.startTransition(this.walkPose(), VIEWS.walk, {hop: true})
  },

  // Flies to a placed object (a proposal picked in the list, the bell or the activity feed).
  // Walking, you land a few meters from it, facing it with no building in between, and it sits
  // in the upper half of the view so the info panel doesn't cover it. From above, the view
  // centers on it and zooms in.
  flyTo(entry) {
    // A circled note shows itself from its author's view when it opens (circle-notes.js)
    if (!this.ready || entry.row.kind === 'note') return
    const {x, z, radius, height} = this.measure(entry)
    if (this.mode === 'bird') {
      this.panBird(x - this.bird.x, z - this.bird.z)
      this.bird.distance = THREE.MathUtils.clamp(Math.max(FLY_BIRD_DISTANCE, height * 8), BIRD_MIN_DISTANCE, BIRD_MAX_DISTANCE)
      this.startTransition(this.birdPose(), VIEWS.bird)
      return
    }
    const spot = this.viewpoint(x, z, radius, height)
    if (!spot) {
      toast('Can’t find a place to see it from')
      return
    }
    const eye = this.city.groundY(spot.x, spot.z) + EYE_HEIGHT_M
    const middle = this.city.groundY(x, z) + height / 2
    const fov = THREE.MathUtils.degToRad(this.el.camera.fov)
    const pitch = Math.atan2(middle - eye, Math.hypot(x - spot.x, z - spot.z)) - fov * FLY_LOOK_LOWER
    Object.assign(this.walk, {x: spot.x, z: spot.z, yaw: spot.yaw, pitch, eyeY: null})
    this.startTransition(this.walkPose(), VIEWS.walk, {hop: true})
  },

  // An object's position, footprint radius and height, in meters. The height is the saved
  // real-world one; the footprint comes from the model's proportions, so it doesn't matter
  // whether its pop-in scale animation has finished.
  measure({row, el}) {
    const height = row.height_m
    const box = new THREE.Box3().setFromObject(el.object3D)
    const size = box.isEmpty() ? null : box.getSize(new THREE.Vector3())
    const radius = size && size.y > 0 ? (Math.max(size.x, size.z) / 2) * (height / size.y) : height / 2
    return {x: row.pos_x, z: row.pos_z, radius, height}
  },

  // A place to stand that sees the object: about FLY_VIEW_FACTOR times its size away, on the side
  // you are coming from if possible, else around it; nearer or farther if nothing fits
  viewpoint(x, z, radius, height) {
    // Placed objects are seen from at most FLY_MAX_DISTANCE; a building (a proposed change to
    // one) from far enough to see it whole
    const distance = THREE.MathUtils.clamp(FLY_VIEW_FACTOR * Math.max(radius * 2, height) + 2,
      FLY_MIN_DISTANCE, Math.max(FLY_MAX_DISTANCE, radius + height))
    const from = Math.atan2(this.walk.x - x, this.walk.z - z)
    for (const d of [distance, distance * 0.6, distance * 1.6, 3]) {
      for (let k = 0; k <= 6; k++) {
        for (const side of k === 0 || k === 6 ? [1] : [1, -1]) {
          const a = from + side * k * Math.PI / 6
          const px = x + Math.sin(a) * d
          const pz = z + Math.cos(a) * d
          // Facing the object: forward (-sin yaw, -cos yaw) points from (px, pz) to (x, z)
          if (this.city.canStand(px, pz, BODY_RADIUS_M) && this.clearView(px, pz, x, z, radius)) {
            return {x: px, z: pz, yaw: a}
          }
        }
      }
    }
    const near = this.city.nearestStandable(x, z, BODY_RADIUS_M)
    return near && {...near, yaw: Math.atan2(near.x - x, near.z - z)}
  },

  // Whether the walk map has no building between a spot and an object of this radius
  clearView(px, pz, x, z, radius) {
    const length = Math.hypot(x - px, z - pz) - radius
    const step = this.city.grid.cell / 2
    for (let s = 0; s < length; s += step) {
      const t = s / (length + radius)
      if (this.city.cellAt(px + (x - px) * t, pz + (z - pz) * t) === BUILDING) return false
    }
    return true
  },

  // Glides the camera to a pose. A long hop at street level arcs up over the buildings and takes
  // longer, so it reads as flying across the site rather than through it.
  // The lens blends along with the move.
  startTransition(to, view, {hop = false} = {}) {
    const from = {
      position: this.camera.position.clone(),
      quaternion: this.camera.quaternion.clone(),
      lensMM: this.lensMM,
    }
    const toQuaternion = new THREE.Quaternion().setFromEuler(new THREE.Euler(to.pitch, to.yaw, 0, 'YXZ'))
    const distance = Math.hypot(to.position.x - from.position.x, to.position.z - from.position.z)
    const long = hop && distance > HOP_MIN_DISTANCE
    this.transition = {
      from,
      to: {position: to.position, quaternion: toQuaternion, lensMM: view.lensMM},
      start: performance.now(),
      duration: long ? Math.min(HOP_MAX_MS, TRANSITION_MS + distance * HOP_MS_PER_M) : TRANSITION_MS,
      arc: long ? Math.min(HOP_MAX_HEIGHT, distance * HOP_HEIGHT_PER_M) : 0,
    }
    const sceneFog = this.el.object3D.fog
    if (sceneFog) {
      sceneFog.near = view.near
      sceneFog.far = view.far
    }
  },

  stepTransition() {
    const {from, to, start, duration, arc} = this.transition
    const t = ease(Math.min(1, (performance.now() - start) / duration))
    this.camera.position.lerpVectors(from.position, to.position, t)
    this.camera.position.y += Math.sin(Math.PI * t) * arc
    this.camera.quaternion.slerpQuaternions(from.quaternion, to.quaternion, t)
    this.setLens(from.lensMM + (to.lensMM - from.lensMM) * t)
    if (t === 1) {
      this.transition = null
      this.camera.rotation.order = 'YXZ'
    }
  },

  // Sets the camera's field of view to match a lens on this screen (A-Frame keeps the camera's
  // aspect up to date)
  setLens(lensMM) {
    const camera = this.el.camera
    this.lensMM = lensMM
    this.lensAspect = camera.aspect
    camera.fov = fovForLens(lensMM, camera.aspect)
    camera.updateProjectionMatrix()
  },

  // The view as it is now, to come back to later (a circled note saves its author's view)
  viewState() {
    const r = n => Math.round(n * 1000) / 1000
    if (this.mode === 'walk') {
      const w = this.walk
      return {mode: 'walk', x: r(w.x), z: r(w.z), yaw: r(w.yaw), pitch: r(w.pitch)}
    }
    const b = this.bird
    return {mode: 'bird', x: r(b.x), z: r(b.z), yaw: r(b.yaw), distance: r(b.distance)}
  },

  // Glides back to a view saved by viewState, switching between walking and bird's-eye if needed
  showView(view) {
    if (!this.ready) return
    if (view.mode === 'bird') {
      Object.assign(this.bird, {x: view.x, z: view.z, yaw: view.yaw, distance: view.distance})
      if (this.mode !== 'bird') {
        this.marker.position.set(this.walk.x, this.city.groundY(this.walk.x, this.walk.z), this.walk.z)
        this.marker.visible = true
      }
      this.setMode('bird')
      this.startTransition(this.birdPose(), VIEWS.bird, {hop: true})
    } else {
      Object.assign(this.walk, {x: view.x, z: view.z, yaw: view.yaw, pitch: view.pitch, eyeY: null})
      this.marker.visible = false
      this.setMode('walk')
      this.startTransition(this.walkPose(), VIEWS.walk, {hop: true})
    }
  },

  setMode(mode) {
    if (this.mode === mode) return
    this.mode = mode
    this.birdButton.dataset.mode = mode
    this.birdButton.setAttribute('aria-label', mode === 'bird' ? 'Walk here' : "Bird's-eye view")
    this.birdButton.title = this.birdButton.getAttribute('aria-label')
    this.updateSwipeHint()
    this.el.emit('nav-mode-changed', {mode})
  },

  // Where you are (walking) or the middle of the view (bird's-eye), for the site plan
  state() {
    const source = this.mode === 'walk' ? this.walk : this.bird
    return {mode: this.mode, x: source.x, z: source.z, yaw: source.yaw, walker: this.walk}
  },
}
