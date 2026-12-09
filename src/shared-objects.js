// Placed objects, shared between phones through Supabase (table public.objects, created by
// supabase/schema.sql). Each object is one row with its transform in site meters and one entity
// under #siteFrame. upsert() and remove() are the only code paths that create, change or delete
// those entities; placing, dragging and the object menu write rows and then call them.
//
// Layers: a new object is private (only its owner sees it). Publishing sets layer = 'common' with
// a label and an optional reason (publish-sheet.js), so everyone at the site sees it as a
// proposal, and the owner's later edits go live. Only the owner can move, publish or delete an
// object; row-level security enforces this as well.
//
// A proposed change to an existing building (kind 'edit', building-edits.js) is a row here too, so
// it is published, hidden, soloed and flown to the same way; it has no model of its own. So is a
// proposed replacement for a street item or tree (kind 'edit', street-items.js): its target is
// the item's key ('item:…'), and its model stands in the item's place: a model file, or a tree
// built from a recipe (texture 'tree', the recipe in material; trees/tree-builder.js), or
// nothing (a proposal to remove the item).
//
// Each building or item shows one of its proposals at a time (shownFor): the one picked in the
// proposal bubble, else the user's own, else the latest published, among those the view shows.
//
// What this phone shows: the Mine / Common / Both view, minus proposals the user hid (saved in
// hidden_objects, so it follows their account), unless the proposals list is showing only some
// objects (solo or compare, not saved).

import {account} from './account'
import {SITE} from './config/site'
import {buildTree} from './trees/tree-builder'
import {buildNoteMesh} from './circle-notes'
import {toast} from './toast'

const SAVE_INTERVAL_MS = 150  // while dragging, other phones see the move at most this often
const PRIVATE_OPACITY = 0.55  // private objects are see-through, so it's clear they aren't shared

// What a swipe to each view says
const VIEW_TOASTS = {
  mine: 'Mine: only your own layer',
  common: 'Common: the shared layer everyone sees',
  both: 'Both: your layer over the shared one',
}

// Which objects each view shows
const VIEWS = {
  mine: (row, mine) => mine && row.layer === 'private',
  common: row => row.layer === 'common',
  both: () => true,
}

export const sharedObjectsComponent = {
  init() {
    this.frame = document.getElementById('siteFrame')
    this.status = document.getElementById('status')
    this.objects = new Map()        // row id → {row, el, loaded}
    this.view = 'both'
    this.hiddenIds = new Set()  // proposals this user hid
    this.only = null            // ids shown while soloing or comparing, else null
    // Open lots that show one plan at a time (ai-synthesis.js): lot id → {x, z, radius, ids,
    // draft}. Inside such a lot only the objects in ids show, and your unpublished ones when
    // draft is set. The Mine view ignores it.
    this.lotFilters = new Map()
    this.chosen = new Map()     // building or item → the proposal id picked to show there
    this.lastSave = 0
    this.saves = Promise.resolve()  // updates run one at a time, so the last position wins
    // The scene starts only after sign-in (app.js), so the client and user are ready
    this.db = account.db
    this.userId = account.userId

    this.el.addEventListener('city-ready', () => {
      this.load().catch((err) => {
        this.status.textContent = `Shared space unavailable: ${err.message}`
      })
    }, {once: true})

    this.viewToggle = document.getElementById('viewToggle')
    this.setUpViewSwitch()
    // A sideways swipe over the city (city-nav.js) steps through Mine, Common and Both
    this.el.addEventListener('layer-swipe', event => this.stepView(event.detail.dir))
  },

  // Moves the view one step along the switch (1: right, -1: left), going round at the ends, and
  // says which layer is showing now
  stepView(dir) {
    if (this.viewToggle.hidden) return
    // Standing at an open lot, a swipe steps through its plans instead (lot-bar.js)
    const lotBar = this.el.components['lot-bar']
    if (lotBar && lotBar.handleSwipe(dir)) return
    if (this.only) {
      toast('Tap Show all to swipe between layers again')
      return
    }
    const views = [...this.viewToggle.querySelectorAll('button')].map(button => button.dataset.view)
    const next = views[(views.indexOf(this.view) + dir + views.length) % views.length]
    this.setView(next)
    if (navigator.vibrate) navigator.vibrate(8)
    toast(VIEW_TOASTS[next])
  },

  // The Mine / Common / Both switch: tap a side, or hold the thumb and slide it, like a phone's
  // segmented control. It snaps to the nearest one on release.
  setUpViewSwitch() {
    const toggle = this.viewToggle
    const thumb = toggle.querySelector('.thumb')
    const buttons = [...toggle.querySelectorAll('button')]
    let drag = null
    const indexAt = (clientX) => {
      const rect = toggle.getBoundingClientRect()
      const t = (clientX - rect.left) / rect.width
      return Math.min(buttons.length - 1, Math.max(0, Math.floor(t * buttons.length)))
    }
    toggle.addEventListener('pointerdown', (event) => {
      event.preventDefault()
      toggle.setPointerCapture(event.pointerId)
      const start = buttons.findIndex(button => button.dataset.view === this.view)
      drag = {pointerId: event.pointerId, x: event.clientX, start, moved: false}
    })
    toggle.addEventListener('pointermove', (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return
      const dx = event.clientX - drag.x
      if (!drag.moved && Math.abs(dx) < 6) return
      drag.moved = true
      // The thumb follows the finger, kept inside the switch
      const width = thumb.offsetWidth
      const max = width * (buttons.length - 1)
      const x = Math.min(max, Math.max(0, drag.start * width + dx))
      toggle.classList.add('dragging')
      drag.pos = x
      thumb.style.transform = `translateX(${x}px)`
      const near = Math.round(x / width)
      buttons.forEach((button, i) => button.classList.toggle('near', i === near))
    })
    const end = (event) => {
      if (!drag || event.pointerId !== drag.pointerId) return
      const index = drag.moved ? Math.round(drag.pos / thumb.offsetWidth) : indexAt(event.clientX)
      drag = null
      toggle.classList.remove('dragging')
      thumb.style.transform = ''
      buttons.forEach(button => button.classList.remove('near'))
      if (event.type === 'pointerup') this.setView(buttons[index].dataset.view)
    }
    toggle.addEventListener('pointerup', end)
    toggle.addEventListener('pointercancel', end)
  },

  // Loads this site's objects (row-level security returns common ones plus this user's private
  // ones) and follows changes from other phones
  async load() {
    // Subscribe first, so a change between the query and the subscription isn't missed
    this.channel = this.db.channel(`objects-${SITE.siteId}`)
      .on('postgres_changes', {event: '*', schema: 'public', table: 'objects'},
        ({eventType, new: row, old}) => {
          // Deletes can't be filtered by site, but removing an unknown id does nothing
          if (eventType === 'DELETE') this.remove(old.id)
          else if (row.site_id === SITE.siteId) this.upsert(row)
        })
      // Row-level security hides an unpublished object's update from everyone but its owner,
      // so the owner announces it instead (see setLayer)
      .on('broadcast', {event: 'unpublished'}, ({payload}) => this.remove(payload.id))
      .subscribe()

    const [objects, hidden] = await Promise.all([
      this.db.from('objects').select().eq('site_id', SITE.siteId),
      this.db.from('hidden_objects').select('object_id'),
    ])
    if (objects.error) throw objects.error
    if (hidden.error) throw hidden.error
    hidden.data.forEach(({object_id: id}) => this.hiddenIds.add(id))
    objects.data.forEach(row => this.upsert(row))
    this.viewToggle.hidden = false
  },

  isMine(row) {
    return row.owner_id === this.userId
  },

  // The ground height at a point, once the city has loaded (objects load after that)
  groundY() {
    const nav = this.el.components['city-nav']
    return nav && nav.city ? (x, z) => nav.city.groundY(x, z) : null
  },

  // Saves a new private object at a position in site meters, then shows it
  async create(position, {modelUrl, upright, height, prompt, label, attribution}) {
    const {data, error} = await this.db.from('objects').insert({
      site_id: SITE.siteId,
      layer: 'private',
      prompt,
      label: label || null,
      model_url: modelUrl,
      attribution,
      upright: [upright.x, upright.y, upright.z],
      height_m: height,
      pos_x: position.x,
      pos_y: position.y,
      pos_z: position.z,
    }).select().single()
    if (error) throw error
    this.upsert(data)
  },

  // Saves a circled note (circle-notes.js) and publishes it, so it appears in the activity feed
  // like any proposal; returns its entry
  async createNote({shape, center, label, comment}) {
    const {data, error} = await this.db.from('objects').insert({
      site_id: SITE.siteId,
      layer: 'private',
      kind: 'note',
      label,
      reason: comment,
      height_m: 0,
      pos_x: center[0],
      pos_y: center[1],
      pos_z: center[2],
      shape,
    }).select().single()
    if (error) throw error
    this.upsert(data)
    const entry = this.objects.get(data.id)
    await this.edit(entry, {layer: 'common'})
    return entry
  },

  // Saves a new private change to a building (building-edits.js) and returns its entry
  async createEdit(fields) {
    const {data, error} = await this.db.from('objects').insert({
      site_id: SITE.siteId,
      layer: 'private',
      kind: 'edit',
      ...fields,
    }).select().single()
    if (error) throw error
    this.upsert(data)
    return this.objects.get(data.id)
  },

  // Saves a dragged object's position and rotation: during the drag at most every
  // SAVE_INTERVAL_MS, and always once when it ends
  save(el, final) {
    const now = performance.now()
    if (!final && now - this.lastSave < SAVE_INTERVAL_MS) return
    this.lastSave = now
    const {position, rotation} = el.object3D
    this.write(el.dataset.objectId, {
      pos_x: position.x,
      pos_y: position.y,
      pos_z: position.z,
      rotation_y: THREE.MathUtils.radToDeg(rotation.y),
    })
  },

  // Updates a row after any earlier writes; resolves with the saved row, or null if it failed
  write(id, fields) {
    this.saves = this.saves.then(async () => {
      const {data, error} = await this.db.from('objects').update(fields).eq('id', id).select().single()
      if (!error) return data
      this.status.textContent = `Could not save: ${error.message}`
      return null
    })
    return this.saves
  },

  // Changes one of this user's objects: publishing or unpublishing (layer), or its label and
  // reason. Resolves with whether it was saved.
  async edit(entry, fields) {
    const row = await this.write(entry.row.id, fields)
    if (!row) return false
    if (fields.layer === 'private') {
      this.channel.send({type: 'broadcast', event: 'unpublished', payload: {id: row.id}})
    }
    this.upsert(row)
    return true
  },

  // Hides a proposal for this user only, or shows it again; saved to their account
  async setHidden(id, hide) {
    const {db} = this
    const change = hidden => (hidden ? this.hiddenIds.add(id) : this.hiddenIds.delete(id))
    change(hide)  // show it right away; undone below if saving fails
    this.showAll()
    const {error} = hide
      ? await db.from('hidden_objects').insert({object_id: id})
      : await db.from('hidden_objects').delete().eq('object_id', id).eq('user_id', this.userId)
    if (error) {
      change(!hide)
      this.showAll()
      this.status.textContent = `Could not ${hide ? 'hide' : 'show'} it: ${error.message}`
    }
  },

  // Sets which objects an open lot shows (see lotFilters)
  setLotFilter(lotId, filter) {
    this.lotFilters.set(lotId, filter)
    this.showAll()
  },

  // Whether an open lot's plan hides this object
  hiddenByLot(row) {
    if (this.view === 'mine' || row.kind !== 'object') return false
    for (const lot of this.lotFilters.values()) {
      if (Math.hypot(row.pos_x - lot.x, row.pos_z - lot.z) > lot.radius) continue
      if (lot.ids.has(row.id)) return false
      return !(lot.draft && row.layer === 'private' && this.isMine(row))
    }
    return false
  },

  // Shows only these object ids (solo or compare), or everything again when passed null
  setOnly(ids) {
    this.only = ids && new Set(ids)
    this.showAll()
  },

  // Deletes one of this user's objects, for everyone
  async destroy(entry) {
    const {error} = await this.db.from('objects').delete().eq('id', entry.row.id)
    if (error) {
      this.status.textContent = `Could not delete: ${error.message}`
      return
    }
    this.remove(entry.row.id)
  },

  // The proposals for a building or street item that the current view shows
  proposalsFor(target) {
    return [...this.objects.values()].filter(({row, shown}) => row.kind === 'edit' && row.target === target && shown)
  },

  // The one proposal a building or item shows: the one picked in the bubble, else the user's own
  // (latest), else the latest published
  shownFor(target) {
    const proposals = this.proposalsFor(target)
    const picked = proposals.find(entry => entry.row.id === this.chosen.get(target))
    if (picked) return picked
    const rank = entry => [this.isMine(entry.row) ? 1 : 0, entry.row.published_at || entry.row.created_at]
    let best = null
    for (const entry of proposals) {
      const [mine, time] = rank(entry)
      const [bestMine, bestTime] = best ? rank(best) : [-1, '']
      if (mine > bestMine || (mine === bestMine && time > bestTime)) best = entry
    }
    return best
  },

  // Shows this proposal at its building or item
  choose(target, entry) {
    this.chosen.set(target, entry.row.id)
    this.refreshTarget(target)
  },

  // Redraws a building or street item for its proposals
  refreshTarget(target) {
    if (isItem(target)) this.el.components['street-items'].refresh(target)
    else this.el.components['building-edits'].refresh(target)
  },

  // Creates or updates the entity for a row
  upsert(row) {
    if (row.kind === 'note') {
      this.upsertNote(row)
      return
    }
    if (row.kind === 'edit') {
      if (isItem(row.target)) this.upsertReplacement(row)
      else this.upsertEdit(row)
      return
    }
    const known = this.objects.get(row.id)
    if (known) {
      // Let an open info panel show a new label, reason or layer (not every drag)
      const described = ['layer', 'label', 'reason'].some(key => known.row[key] !== row[key])
      known.row = row
      if (described) this.el.emit('object-described', {entry: known})
      // Leave an object this phone is dragging under the finger, not where an older save put it
      const {gumball} = this.el.components
      if (!(gumball.drag && gumball.target === known.el)) setTransform(known.el, row, this.groundY())
      this.show(known)
      return
    }

    const el = document.createElement('a-entity')
    const entry = {row, el, loaded: false}
    this.objects.set(row.id, entry)
    el.dataset.objectId = row.id
    el.object3D.visible = false  // until the model is loaded and measured
    setTransform(el, row, this.groundY())
    el.setAttribute('shadow', {receive: false})
    el.setAttribute('gltf-model', row.model_url)

    el.addEventListener('model-loaded', () => {
      const scale = normalize(el, row.upright, row.height_m)
      ownMaterials(el)
      entry.loaded = true
      this.show(entry)

      // Pop the model in with an elastic scale animation
      el.setAttribute('scale', '0.0001 0.0001 0.0001')
      el.setAttribute('animation', {
        property: 'scale',
        to: `${scale} ${scale} ${scale}`,
        easing: 'easeOutElastic',
        dur: 800,
      })

      // Tapping your own object selects it for the gumball (the menu is a long press/right-click)
      el.addEventListener('click', () => {
        const nav = this.el.components['city-nav']
        if (nav && nav.wasDrag) return  // looking around in the 3D city, not a tap
        if (this.isMine(entry.row)) this.el.components.gumball.select(el)
      })
    })
    el.addEventListener('model-error', () => {
      this.status.textContent = `Could not load the model for "${row.prompt}"`
    })

    this.frame.appendChild(el)
    this.el.emit('object-added', {entry})
  },

  // A change to a building has no model of its own: the building itself changes
  // (building-edits.js). Its entity sits at the building's center on the ground and holds an
  // invisible box the building's new size, so the highlight ring and flying to it work.
  upsertEdit(row) {
    const edits = this.el.components['building-edits']
    const known = this.objects.get(row.id)
    const entry = known || {row, el: document.createElement('a-entity'), loaded: true, shown: false}
    const described = known && ['layer', 'label', 'reason'].some(key => known.row[key] !== row[key])
    entry.row = row
    const {el} = entry
    const groundY = this.groundY()
    el.object3D.position.set(row.pos_x, groundY ? groundY(row.pos_x, row.pos_z) : row.pos_y, row.pos_z)
    el.setObject3D('proxy', edits.proxy(row.target, row.height_m))
    if (known) {
      if (described) this.el.emit('object-described', {entry})
      this.show(entry)
      return
    }
    el.dataset.objectId = row.id
    el.object3D.visible = false
    this.objects.set(row.id, entry)
    this.frame.appendChild(el)
    this.show(entry)
    this.el.emit('object-added', {entry})
  },

  // A circled note is a pin and a ring on the ground at what was circled (circle-notes.js).
  // Tapping it opens the note.
  upsertNote(row) {
    const known = this.objects.get(row.id)
    const entry = known || {row, el: document.createElement('a-entity'), loaded: true, shown: false}
    const described = known && ['layer', 'label', 'reason'].some(key => known.row[key] !== row[key])
    const newShape = !known || JSON.stringify(known.row.shape) !== JSON.stringify(row.shape)
    entry.row = row
    const {el} = entry
    el.object3D.position.set(row.pos_x, row.pos_y, row.pos_z)
    if (newShape) el.setObject3D('mesh', buildNoteMesh(row.shape))
    if (known) {
      if (described) this.el.emit('object-described', {entry})
      this.show(entry)
      return
    }
    el.dataset.objectId = row.id
    el.object3D.visible = false
    el.addEventListener('click', () => {
      const nav = this.el.components['city-nav']
      if (nav && nav.wasDrag) return  // looking around, not a tap
      this.el.components['object-menu'].open(entry)
    })
    this.objects.set(row.id, entry)
    this.frame.appendChild(el)
    this.show(entry)
    this.el.emit('object-added', {entry})
  },

  // A replacement for a street item or tree stands where the item stands, turned the same way,
  // and can't be moved. Without a model (a proposal to remove the item) it holds an invisible box
  // the item's size, so the highlight ring and flying to it work.
  upsertReplacement(row) {
    const known = this.objects.get(row.id)
    const entry = known || {row, el: document.createElement('a-entity'), loaded: false, shown: false}
    const described = known && ['layer', 'label', 'reason'].some(key => known.row[key] !== row[key])
    const newModel = !known || known.row.model_url !== row.model_url ||
      JSON.stringify(known.row.material) !== JSON.stringify(row.material)
    entry.row = row
    const {el} = entry
    setTransform(el, row, this.groundY())
    if (newModel) {
      entry.loaded = false
      entry.scale = 1
      el.removeAttribute('gltf-model')
      el.removeObject3D('proxy')
      el.removeObject3D('mesh')
      el.object3D.scale.set(1, 1, 1)
      if (row.model_url) {
        el.setAttribute('gltf-model', row.model_url)
      } else if (row.texture === 'tree') {
        el.setObject3D('mesh', buildTree(row.material))
        entry.loaded = true
      } else {
        el.setObject3D('proxy', this.el.components['street-items'].proxy(row.target))
        entry.loaded = true
      }
    }
    if (known) {
      if (described) this.el.emit('object-described', {entry})
      this.show(entry)
      return
    }
    el.dataset.objectId = row.id
    el.object3D.visible = false
    el.addEventListener('model-loaded', () => {
      entry.scale = normalize(el, entry.row.upright, entry.row.height_m)
      ownMaterials(el)
      el.object3D.scale.setScalar(entry.scale)
      entry.loaded = true
      this.show(entry)
    })
    el.addEventListener('model-error', () => {
      this.status.textContent = `Could not load the model for "${entry.row.prompt}"`
    })
    this.objects.set(row.id, entry)
    this.frame.appendChild(el)
    this.show(entry)
    this.el.emit('object-added', {entry})
  },

  remove(id) {
    const entry = this.objects.get(id)
    if (!entry) return
    const {gumball} = this.el.components
    if (gumball.target === entry.el) gumball.select(null)
    this.el.emit('object-removed', {entry})
    entry.el.remove()
    this.objects.delete(id)
    if (entry.row.kind === 'edit') this.refreshTarget(entry.row.target)
  },

  // Applies the current view and the private look to a loaded object
  show(entry) {
    const {row, el, loaded} = entry
    if (!loaded) return
    const visible = this.only
      ? this.only.has(row.id)
      : VIEWS[this.view](row, this.isMine(row)) && !this.hiddenIds.has(row.id) && !this.hiddenByLot(row)
    entry.shown = visible
    el.object3D.visible = visible
    if (row.kind === 'edit') {
      // The building or item shows one of its proposals; street-items also decides which
      // replacement models are visible and tappable
      if (isItem(row.target) && el.getObject3D('mesh')) {
        setOpacity(el, row.layer === 'private' ? PRIVATE_OPACITY : 1)
      }
      this.refreshTarget(row.target)
      return
    }
    // The camera's raycaster only targets .cantap, so hidden objects can't be tapped
    el.classList.toggle('cantap', visible)
    setOpacity(el, row.layer === 'private' ? PRIVATE_OPACITY : 1)

    const {gumball} = this.el.components
    if (gumball.target === el && !visible) gumball.select(null)
  },

  setView(view) {
    this.view = view
    const buttons = [...this.viewToggle.querySelectorAll('button')]
    buttons.forEach(button => button.setAttribute('aria-pressed', button.dataset.view === view))
    this.viewToggle.style.setProperty('--index', buttons.findIndex(button => button.dataset.view === view))
    this.showAll()
    this.el.emit('view-changed', {view})
  },

  showAll() {
    this.objects.forEach(entry => this.show(entry))
  },
}

const isItem = target => target.startsWith('item:')

// Objects stand on the ground as it is now: placing only ever puts them on the ground, and the
// saved height goes stale whenever the city model's ground changes (as when it was moved up to
// the buildings' base level)
const setTransform = (el, row, groundY) => {
  const y = groundY ? groundY(row.pos_x, row.pos_z) : row.pos_y
  el.object3D.position.set(row.pos_x, y, row.pos_z)
  el.object3D.rotation.y = THREE.MathUtils.degToRad(row.rotation_y)
}

// Models from different sources use arbitrary units, origins and up axes. This stands the mesh
// upright, centers it on its entity, rests its base on the entity's origin, and returns the
// uniform scale that makes it `height` meters tall. The bounding box is measured in the entity's
// own space, so the entity's current position and rotation don't matter.
const normalize = (el, [x, y, z], height) => {
  const mesh = el.getObject3D('mesh')
  const toRad = THREE.MathUtils.degToRad
  mesh.rotation.set(toRad(x), toRad(y), toRad(z))

  el.object3D.updateMatrixWorld(true)
  const toEntity = el.object3D.matrixWorld.clone().invert()
  const box = new THREE.Box3()
  mesh.traverse((child) => {
    if (!child.geometry) return
    child.geometry.computeBoundingBox()
    const matrix = toEntity.clone().multiply(child.matrixWorld)
    box.union(child.geometry.boundingBox.clone().applyMatrix4(matrix))
  })
  const center = box.getCenter(new THREE.Vector3())

  mesh.position.x -= center.x
  mesh.position.z -= center.z
  mesh.position.y -= box.min.y

  return height / (box.max.y - box.min.y)
}

// gltf-model shares materials between copies of the same model. Give each object its own,
// remembering the original look, so one object can turn see-through on its own.
const ownMaterials = (el) => {
  el.getObject3D('mesh').traverse((node) => {
    if (!node.material) return
    node.material = node.material.clone()
    node.material.userData.base = {opacity: node.material.opacity, transparent: node.material.transparent}
  })
}

const setOpacity = (el, factor) => {
  el.getObject3D('mesh').traverse(({material}) => {
    if (!material) return
    const {base} = material.userData
    const transparent = base.transparent || factor < 1
    material.opacity = base.opacity * factor
    if (material.transparent !== transparent) {
      material.transparent = transparent
      material.needsUpdate = true
    }
  })
}
