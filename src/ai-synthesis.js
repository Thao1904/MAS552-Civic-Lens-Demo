// AI synthesis: gathers the proposals for each place, ranks them and merges them into one
// recommended plan, shown as a shared layer in the city and in the AI synthesis panel.
//
// - Open lots (config/open-lots.js) are outlined on the ground; every other group of proposals
//   is a place too. Each place gets a floating tag: "AI · Playground park + Weekend market,
//   72% support". Tapping it opens the panel on that place.
// - The panel shows the recommended plan (one idea picked, two combined, or a third option that
//   blends two that pull apart), the objection it has to answer, and the inputs gathered, one row
//   per theme. Tapping a theme dives into each person's idea: their reason, likes and comments,
//   and "Show me" flies there (a real proposal also opens its info panel).
// - In an open lot a proposal is a plan: one person's whole build of the lot, many elements
//   placed together. Everything one person publishes inside a lot is their plan for it; it is
//   ranked and voted on as one. The lot shows one plan at a time (the AI recommended one unless
//   the lot bar, lot-bar.js, picks another): the other plans' elements are hidden there.
// - Simulated voices (simulated-voices.js) add made-up neighbours' plans to the open lots, drawn
//   as neon outlines with tags, and a few likes and comments to real proposals. They are never
//   saved, always marked, and can be switched off in the panel.
//
// The ranking and the merge are rules in ai-ranking.js, standing in for a model.

import {account, usernameOf} from './account'
import {THEMES, themeOf, synthesize, groupIntoPlaces, plansFromIdeas, FACTOR_TEXT} from './ai-ranking'
import {openLots} from './config/open-lots'
import {simulatedOn, setSimulatedOn, simulatedLotPlans, simulatedFeedback} from './simulated-voices'
import {toast} from './toast'
import {buildPlanModel} from './plan-models'
import {placePopup} from './popup'

const LOT_COLOR = '#5ef2ff'
const TAG_MAX_DISTANCE_M = 350
const PLACE_TAG_HEIGHT_M = 9
const REFRESH_MS = 60e3
const LAYER_KEY = 'civicLens.aiLayer'
const NEW_OBJECT_MS = 60e3  // an object this new was just placed, so its lot shows your draft

// Adds simulated likes, dislikes and comments to an idea or plan
const addSim = (idea, sim) => {
  if (!sim) return idea
  idea.likes += sim.likes
  idea.dislikes += sim.dislikes
  idea.simLikes = sim.likes
  idea.comments = [...idea.comments, ...sim.comments]
  return idea
}

// "Playground, Shade tree ×2, Benches": a plan's elements, counted
export const elementSummary = (plan) => {
  const counts = new Map()
  for (const element of plan.elements) counts.set(element.label, (counts.get(element.label) || 0) + 1)
  return [...counts].map(([label, n]) => (n > 1 ? `${label} ×${n}` : label)).join(', ')
}

const MODE_TEXT = {pick: 'Picked the strongest idea', combine: 'Combined two ideas',
  third: 'Third option from two that pull apart', none: ''}

// Builds an element: h('p', {class: 'x', text: 'y'}, children). User text only ever goes in as
// textContent.
const h = (tag, {text, class: className, title, ...attributes} = {}, children = []) => {
  const el = document.createElement(tag)
  if (className) el.className = className
  if (text !== undefined) el.textContent = text
  if (title) el.title = title
  for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, value)
  el.append(...children)
  return el
}

const storedLayerOn = () => {
  try {
    return localStorage.getItem(LAYER_KEY) !== 'off'
  } catch {
    return true
  }
}

// The blue glow that marks what a plan builds: a pulsing footprint and outline (tick pulses
// the shared materials)
let GLOW = null  // made on first use, once three.js is there
const glowMaterials = () => {
  GLOW = GLOW || {
    material: new THREE.MeshBasicMaterial({color: '#4fd8ff', transparent: true, opacity: 0.35,
      depthWrite: false, side: THREE.DoubleSide, toneMapped: false, blending: THREE.AdditiveBlending}),
    lines: new THREE.LineBasicMaterial({color: '#6fe6ff', transparent: true, opacity: 0.8, toneMapped: false}),
  }
  return GLOW
}
const noRaycast = () => {}  // a long press picks the model, not its glow
const glowFor = ({w, h, d}) => {
  const {material, lines} = glowMaterials()
  const group = new THREE.Group()
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(w + 1.6, d + 1.6), material)
  plate.rotation.x = -Math.PI / 2
  plate.position.y = 0.07
  plate.renderOrder = 3
  plate.raycast = noRaycast
  group.add(plate)
  if (h > 0) {
    const outline = new THREE.BoxGeometry(w + 0.5, h + 0.4, d + 0.5)
    outline.translate(0, (h + 0.4) / 2, 0)
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(outline), lines)
    edges.raycast = noRaycast
    group.add(edges)
  }
  return group
}

export const aiSynthesisComponent = {
  init() {
    this.button = document.getElementById('synthButton')
    this.sheet = document.getElementById('synthSheet')
    this.placeNav = document.getElementById('synthPlaces')
    this.body = document.getElementById('synthBody')
    this.simToggle = document.getElementById('simToggle')
    this.layerToggle = document.getElementById('aiLayerToggle')
    this.tagLayer = document.getElementById('aiTags')
    this.frame = document.getElementById('siteFrame').object3D

    this.lots = openLots()
    this.places = []        // {id, name, lot, x, z, radius, ideas, synth}
    this.current = null     // the place shown in the panel
    this.dive = null        // the theme being read in depth, or null
    this.tags = []          // {el, point (site frame), place, idea}
    this.layerOn = storedLayerOn()
    this.focus = new Map()     // open lot id → what it shows: 'ai', a plan id, or 'draft'
    this.simVotes = new Map()  // simulated plan id → your vote on it (this visit only)
    this.simComments = new Map()  // simulated plan id → your comments on it (this visit only)
    this.popupFor = null          // {planId, element} the plan popup is open for
    this.view = 'both'
    this.city = null
    this.refreshing = null

    this.group = new THREE.Group()
    this.ghosts = new THREE.Group()  // simulated plans' models
    this.glows = new THREE.Group()   // the blue glow on real objects of the plan on view
    this.group.add(this.ghosts, this.glows)
    this.setUpPlanPopup()
    this.frame.add(this.group)

    this.button.addEventListener('click', () => this.open())
    document.getElementById('closeSynth').addEventListener('click', () => this.close())
    this.simToggle.checked = simulatedOn()
    this.simToggle.addEventListener('change', () => {
      setSimulatedOn(this.simToggle.checked)
      this.refresh()
    })
    this.layerToggle.checked = this.layerOn
    this.layerToggle.addEventListener('change', () => {
      this.layerOn = this.layerToggle.checked
      try {
        localStorage.setItem(LAYER_KEY, this.layerOn ? 'on' : 'off')
      } catch {
        // remembered until the page reloads
      }
      this.updateVisibility()
    })

    this.el.addEventListener('city-ready', ({detail}) => {
      this.city = detail.city
      this.objects = this.el.components['shared-objects']
      this.nav = this.el.components['city-nav']
      this.buildLotOutlines()
      this.button.hidden = false
      this.refresh()
      setInterval(() => this.refresh(), REFRESH_MS)
    }, {once: true})
    // New, changed or removed proposals change the synthesis (after this change has landed)
    for (const type of ['object-added', 'object-described', 'object-removed']) {
      this.el.addEventListener(type, () => this.scheduleRefresh())
    }
    // An object you just placed in an open lot is part of your draft plan there: show it
    this.el.addEventListener('object-added', ({detail}) => {
      const {row} = detail.entry
      if (!this.objects || !this.objects.isMine(row) || row.layer !== 'private' || row.kind !== 'object') return
      if (Date.now() - Date.parse(row.created_at) > NEW_OBJECT_MS) return
      const lot = this.lots.find(l => Math.hypot(row.pos_x - l.x, row.pos_z - l.z) <= l.radius)
      if (lot) this.setFocus(lot.id, 'draft')
    })
    this.el.addEventListener('view-changed', ({detail}) => {
      this.view = detail.view
      this.updateVisibility()
    })
  },

  scheduleRefresh() {
    clearTimeout(this.refreshTimer)
    this.refreshTimer = setTimeout(() => this.refresh(), 800)
  },

  // ---------- data ----------

  // The published proposals as ideas, with their real reactions and comments, plus simulated
  // ones when simulated voices are on
  async realIdeas() {
    if (!this.objects) return []
    const entries = [...this.objects.objects.values()]
      .filter(entry => entry.row.layer === 'common' && entry.row.kind !== 'note')
    const ids = entries.map(entry => entry.row.id)
    const counts = new Map(ids.map(id => [id, {likes: 0, dislikes: 0, comments: [], voters: new Map()}]))
    if (ids.length) {
      const [reactions, comments] = await Promise.all([
        account.db.from('reactions').select('object_id, user_id, kind').in('object_id', ids),
        account.db.from('comments').select('object_id, author_id, body').in('object_id', ids),
      ])
      for (const {object_id: id, user_id: user, kind} of reactions.data || []) {
        const count = counts.get(id)
        count.voters.set(user, kind)
        if (kind === 'like' || kind === 'love') count.likes++
        if (kind === 'dislike') count.dislikes++
      }
      for (const {object_id: id, author_id: author, body} of comments.data || []) {
        counts.get(id).comments.push({authorId: author, text: body})
      }
    }
    const withSim = simulatedOn()
    return Promise.all(entries.map(async (entry) => {
      const {row} = entry
      const count = counts.get(row.id)
      const theme = themeOf(row)
      const comments = await Promise.all(count.comments.map(async ({authorId, text}) => ({
        who: authorId === account.userId ? 'you' : await usernameOf(authorId), text,
      })))
      const idea = {
        id: row.id,
        label: row.label || row.prompt || 'proposal',
        reason: row.reason || '',
        author: this.objects.isMine(row) ? 'you' : await usernameOf(row.owner_id),
        simulated: false,
        theme,
        likes: count.likes,
        dislikes: count.dislikes,
        realLikes: count.likes,
        voters: count.voters,
        ownerId: row.owner_id,
        comments,
        publishedAt: Date.parse(row.published_at || row.created_at) || Date.now(),
        x: row.pos_x,
        z: row.pos_z,
        entry,
      }
      // Simulated feedback goes on single proposals; in an open lot it goes on the whole plan
      idea.sim = withSim ? simulatedFeedback(row.id, theme) : null
      return idea
    }))
  },

  async refresh() {
    if (!this.city) return
    // One refresh at a time; a request during one runs once it ends
    if (this.refreshing) {
      this.again = true
      return
    }
    this.refreshing = (async () => {
      try {
        const now = Date.now()
        const real = await this.realIdeas()
        const withSim = simulatedOn()
        this.places = groupIntoPlaces(real, this.lots)
        for (const place of this.places) {
          if (place.lot) {
            // Each person's elements in the lot make one plan, next to the simulated plans
            const plans = plansFromIdeas(place, place.ideas, account.userId)
            if (withSim) plans.forEach(plan => addSim(plan, simulatedFeedback(plan.anchorId, plan.theme)))
            const sims = withSim ? simulatedLotPlans(place, now) : []
            sims.forEach(plan => this.addSimVote(plan))
            place.ideas = [...plans, ...sims]
            place.draft = this.draftIn(place)
          } else {
            place.ideas.forEach(idea => addSim(idea, idea.sim))
          }
          place.ideas.forEach((idea) => {
            idea.commentCount = idea.comments.length
          })
          place.synth = synthesize(place.ideas, now)
          place.recommended = place.synth.themes.filter(theme => theme.included).map(theme => theme.best)
        }
        if (!this.current || !this.places.some(place => place.id === this.current)) {
          this.current = this.places[0] && this.places[0].id
          this.dive = null
        }
        this.buildGhosts()
        this.applyFocus()
        if (!this.sheet.hidden) this.render()
        this.el.emit('synthesis-updated')
      } catch (err) {
        console.warn('AI synthesis', err)
      }
    })()
    await this.refreshing
    this.refreshing = null
    if (this.again) {
      this.again = false
      this.refresh()
    }
  },

  place(id = this.current) {
    return this.places.find(place => place.id === id)
  },

  // Your vote on a simulated plan counts on this phone until the page reloads
  addSimVote(plan) {
    const vote = this.simVotes.get(plan.id)
    plan.myVote = vote || null
    if (vote === 'like') plan.likes++
    if (vote === 'dislike') plan.dislikes++
  },

  // Your unpublished objects in an open lot: your draft plan for it, or null
  draftIn(lot) {
    if (!this.objects) return null
    const entries = [...this.objects.objects.values()].filter(({row}) => row.kind === 'object' &&
      row.layer === 'private' && this.objects.isMine(row) &&
      Math.hypot(row.pos_x - lot.x, row.pos_z - lot.z) <= lot.radius)
    return entries.length ? {entries} : null
  },

  // ---------- plans in the open lots ----------

  // What an open lot can show, in swipe order: the AI recommended plan, every plan best first,
  // and your draft if you have one. Each is {key, plan, title}.
  choicesFor(place) {
    const choices = place.synth.mode === 'none' ? [] : [{key: 'ai', title: `AI recommended: ${place.synth.title}`}]
    for (const plan of place.synth.ranked) choices.push({key: plan.id, plan, title: plan.label})
    if (place.draft) choices.push({key: 'draft', title: 'Your draft plan'})
    return choices
  },

  focusOf(placeId) {
    const place = this.place(placeId)
    const key = this.focus.get(placeId) || 'ai'
    if (!place) return key
    // A plan that went away (unpublished, simulated voices off) falls back to the first choice
    const choices = this.choicesFor(place)
    if (choices.some(choice => choice.key === key)) return key
    return choices.length ? choices[0].key : 'ai'
  },

  // Shows one plan in an open lot: 'ai', a plan id, or 'draft'
  setFocus(placeId, key) {
    this.focus.set(placeId, key)
    this.applyFocus()
    this.el.emit('synthesis-updated')
  },

  // The plans an open lot shows now
  shownPlans(place) {
    const key = this.focusOf(place.id)
    if (key === 'ai') return place.recommended
    if (key === 'draft') return []
    return place.synth.ranked.filter(plan => plan.id === key)
  },

  // The elements an open lot shows now. A plan shows whole. The AI recommended plan shows its
  // lead plan whole, plus the parts of the other plans it combines that fit beside them, so two
  // plans never stand in each other.
  shownElements(place) {
    const [lead, ...others] = this.shownPlans(place)
    if (!lead) return []
    const footprint = e => (e.shape ? {w: e.shape.w, d: e.shape.d} : {w: 3, d: 3})
    const clash = (a, b) => {
      const fa = footprint(a)
      const fb = footprint(b)
      return Math.abs(a.x - b.x) < (fa.w + fb.w) / 2 + 1 && Math.abs(a.z - b.z) < (fa.d + fb.d) / 2 + 1
    }
    const shown = lead.elements.map(element => ({...element, plan: lead}))
    for (const plan of others) {
      for (const element of plan.elements) {
        if (!shown.some(other => clash(element, other))) shown.push({...element, plan})
      }
    }
    return shown
  },

  // Hides every element in each open lot but those of the plans it shows (simulated outlines
  // here, real objects through shared-objects), then redraws the tags
  applyFocus() {
    for (const place of this.places.filter(p => p.lot)) {
      const shown = this.shownElements(place)
      const shownIds = new Set(shown.map(element => element.id))
      for (const [id, model] of this.ghostOf || []) {
        if (model.userData.lot === place.id) model.visible = shownIds.has(id)
      }
      this.glowReal(place, shown.filter(element => !element.plan.simulated))
      if (this.objects) {
        this.objects.setLotFilter(place.id, {x: place.x, z: place.z, radius: place.radius,
          ids: new Set(shown.filter(element => !element.plan.simulated).map(element => element.id)),
          draft: this.focusOf(place.id) === 'draft'})
      }
    }
    this.buildTags()
  },

  // Votes 👍 or 👎 on a whole plan; voting the same again takes the vote back. A real plan's vote
  // is saved on its anchor (its first element); a simulated plan's stays on this phone.
  async vote(plan, kind) {
    const next = plan.myVote === kind ? null : kind
    // Show it right away
    if (plan.myVote === 'like') plan.likes--
    if (plan.myVote === 'dislike') plan.dislikes--
    if (next === 'like') plan.likes++
    if (next === 'dislike') plan.dislikes++
    plan.myVote = next
    this.el.emit('synthesis-updated')
    if (this.popupFor && this.popupFor.planId === plan.id) this.renderPlanPopup()
    if (!this.sheet.hidden) this.render()
    if (plan.simulated) {
      if (next) this.simVotes.set(plan.id, next)
      else this.simVotes.delete(plan.id)
    } else {
      const {db, userId} = account
      const {error} = next
        ? await db.from('reactions').upsert({object_id: plan.anchorId, user_id: userId, kind: next})
        : await db.from('reactions').delete().eq('object_id', plan.anchorId).eq('user_id', userId)
      if (error) toast(`Could not vote: ${error.message}`)
    }
    this.refresh()
  },

  // ---------- the shared layer in the city ----------

  // Each open lot: a band on the ground that follows its slopes
  buildLotOutlines() {
    const material = new THREE.MeshBasicMaterial({
      color: LOT_COLOR, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false,
      toneMapped: false,
    })
    this.outlines = new THREE.Group()
    for (const lot of this.lots) {
      const geometry = new THREE.RingGeometry(lot.radius - 0.35, lot.radius, 128, 1)
      geometry.rotateX(-Math.PI / 2)
      const position = geometry.attributes.position
      for (let i = 0; i < position.count; i++) {
        const x = lot.x + position.getX(i)
        const z = lot.z + position.getZ(i)
        position.setY(i, this.city.groundY(x, z) + 0.08)
      }
      position.needsUpdate = true
      const ring = new THREE.Mesh(geometry, material)
      ring.position.set(lot.x, 0, lot.z)
      ring.renderOrder = 2
      this.outlines.add(ring)
    }
    this.group.add(this.outlines)
  },

  // Each part of each simulated plan stands on its lot as a simple 3D model (plan-models.js),
  // in the plan theme's colour; applyFocus shows those of the plan on view. The models are
  // built once: the plans and their parts never change, only their votes and comments.
  buildGhosts() {
    this.ghostOf = this.ghostOf || new Map()
    const wanted = new Set()
    for (const place of this.places.filter(p => p.lot)) {
      for (const plan of place.ideas.filter(idea => idea.simulated)) {
        for (const element of plan.elements) {
          wanted.add(element.id)
          if (this.ghostOf.has(element.id)) continue
          const model = buildPlanModel(element.kind, element.shape, THEMES[plan.theme].color)
          model.add(glowFor(element.shape))
          model.position.set(element.x, this.city.groundY(element.x, element.z), element.z)
          model.userData.lot = place.id
          model.userData.planId = plan.id
          model.userData.element = element
          model.visible = false
          this.ghosts.add(model)
          this.ghostOf.set(element.id, model)
        }
      }
    }
    // Simulated voices turned off: take their models away
    for (const [id, model] of this.ghostOf) {
      if (wanted.has(id)) continue
      this.ghosts.remove(model)
      this.ghostOf.delete(id)
    }
  },

  // A tag over each place: its recommended plan and support. In an open lot the lot bar names
  // the parts of the plan on view, so the parts carry no tags of their own (they would crowd it).
  buildTags() {
    this.tagLayer.replaceChildren()
    this.tags = []
    for (const place of this.places) {
      const {synth} = place
      if (synth.mode === 'none') continue
      const count = place.ideas.length
      const noun = place.lot ? 'plan' : 'idea'
      const el = h('button', {type: 'button', class: 'ai-tag place'}, [
        h('b', {text: `AI · ${synth.title}`}),
        h('span', {text: `${synth.support}% support · ${count} ${noun}${count === 1 ? '' : 's'}`}),
      ])
      el.addEventListener('click', () => this.open(place.id))
      const y = this.city.groundY(place.x, place.z) + PLACE_TAG_HEIGHT_M
      this.addTag(el, new THREE.Vector3(place.x, y, place.z))
    }
    this.updateVisibility()
  },

  addTag(el, point) {
    this.tagLayer.append(el)
    this.tags.push({el, point})
  },

  updateVisibility() {
    const on = this.layerOn && this.view !== 'mine'
    this.group.visible = on
    this.tagLayer.hidden = !on
  },

  // Keeps the tags over their points as the camera moves, the glow pulsing and the plan popup
  // over its part
  tick(time) {
    if (GLOW) {
      GLOW.material.opacity = 0.25 + 0.2 * Math.sin(time / 350)
      GLOW.lines.opacity = 0.55 + 0.35 * Math.sin(time / 350)
    }
    if (this.popupFor) {
      const {element} = this.popupFor
      const point = new THREE.Vector3(element.x, this.city.groundY(element.x, element.z) + (element.shape ? element.shape.h : 2), element.z)
      this.frame.localToWorld(point)
      placePopup(this.popup, point, this.el)
    }
    if (this.tagLayer.hidden || !this.tags.length) return
    const camera = this.el.camera
    const rect = this.el.canvas.getBoundingClientRect()
    const cameraPos = camera.getWorldPosition(new THREE.Vector3())
    const scale = this.frame.getWorldScale(new THREE.Vector3()).x || 1
    const world = new THREE.Vector3()
    for (const {el, point} of this.tags) {
      world.copy(point)
      this.frame.localToWorld(world)
      const far = world.distanceTo(cameraPos) / scale > TAG_MAX_DISTANCE_M
      world.project(camera)
      const off = far || world.z > 1 || Math.abs(world.x) > 1.2 || Math.abs(world.y) > 1.2
      el.style.display = off ? 'none' : ''
      if (off) continue
      const x = rect.left + (world.x + 1) / 2 * rect.width
      const y = rect.top + (1 - world.y) / 2 * rect.height
      // The tag's line (CSS ::after, 14px) ends on the point
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y) - 14}px) translate(-50%, -100%)`
    }
  },

  // ---------- the blue glow, and the popup on a long press ----------

  // A pulsing blue footprint under each real object of the plan on view in a lot
  glowReal(place, elements) {
    if (!this.glows || !this.city) return
    for (const old of this.glows.children.filter(glow => glow.userData.lot === place.id)) this.glows.remove(old)
    for (const element of elements) {
      const glow = glowFor({w: 3, h: 0, d: 3})
      glow.position.set(element.x, this.city.groundY(element.x, element.z), element.z)
      glow.userData.lot = place.id
      this.glows.add(glow)
    }
  },

  // The simulated plan part under a screen point (a long press, object-menu.js), or null
  pickPlanPart(x, y) {
    if (!this.group.visible || !this.ghostOf) return null
    const rect = this.el.canvas.getBoundingClientRect()
    const ndc = new THREE.Vector2((x - rect.left) / rect.width * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1)
    const raycaster = new THREE.Raycaster()
    raycaster.setFromCamera(ndc, this.el.camera)
    const shown = this.ghosts.children.filter(model => model.visible)
    const hit = raycaster.intersectObjects(shown, true)[0]
    if (!hit) return null
    let model = hit.object
    while (model && model.parent !== this.ghosts) model = model.parent
    return model ? {planId: model.userData.planId, element: model.userData.element} : null
  },

  planById(planId) {
    for (const place of this.places) {
      const plan = place.ideas && place.ideas.find(idea => idea.id === planId)
      if (plan) return {place, plan}
    }
    return null
  },

  setUpPlanPopup() {
    this.popup = document.getElementById('planPopup')
    this.popup.querySelector('.close').addEventListener('click', () => this.closePlanPopup())
    this.popup.querySelector('.up').addEventListener('click', () => this.votePopup('like'))
    this.popup.querySelector('.down').addEventListener('click', () => this.votePopup('dislike'))
    this.popup.querySelector('.all').addEventListener('click', () => {
      const found = this.planById(this.popupFor.planId)
      this.closePlanPopup()
      if (found) this.open(found.place.id, found.plan.theme)
    })
    this.popup.querySelector('form').addEventListener('submit', (event) => {
      event.preventDefault()
      const input = this.popup.querySelector('input')
      const text = input.value.trim()
      if (!text || !this.popupFor) return
      const list = this.simComments.get(this.popupFor.planId) || []
      list.push(text)
      this.simComments.set(this.popupFor.planId, list)
      input.value = ''
      this.renderPlanPopup()
    })
  },

  openPlanPopup(part) {
    this.popupFor = part
    this.popup.hidden = false
    this.renderPlanPopup()
    if (navigator.vibrate) navigator.vibrate(10)
  },

  closePlanPopup() {
    this.popupFor = null
    this.popup.hidden = true
  },

  votePopup(kind) {
    const found = this.popupFor && this.planById(this.popupFor.planId)
    if (found) this.vote(found.plan, kind)
  },

  // All text goes in with textContent, never as HTML
  renderPlanPopup() {
    const found = this.popupFor && this.planById(this.popupFor.planId)
    if (!found) {
      this.closePlanPopup()
      return
    }
    const {plan} = found
    this.popup.querySelector('h2').textContent = this.popupFor.element.label
    this.popup.querySelector('.byline').textContent = `Part of ${plan.author}'s plan "${plan.label}" · simulated`
    const up = this.popup.querySelector('.up')
    const down = this.popup.querySelector('.down')
    up.textContent = `👍 ${plan.likes}`
    down.textContent = `👎 ${plan.dislikes}`
    up.setAttribute('aria-pressed', String(plan.myVote === 'like'))
    down.setAttribute('aria-pressed', String(plan.myVote === 'dislike'))
    const comments = [...plan.comments.map(c => [c.who, c.text]), ...(this.simComments.get(plan.id) || []).map(text => ['you', text])]
    this.popup.querySelector('ol').replaceChildren(...comments.map(([who, text]) => h('li', {}, [h('b', {text: `${who} `}), h('span', {text})])))
  },

  // ---------- the panel ----------

  open(placeId, theme = null) {
    if (placeId) this.current = placeId
    this.dive = theme
    this.sheet.hidden = false
    this.render()
    // Data may be a minute old; refresh while it is open
    this.refresh()
  },

  close() {
    this.sheet.hidden = true
    this.dive = null
  },

  render() {
    const place = this.place()
    this.placeNav.replaceChildren(...this.places.map((p) => {
      const button = h('button', {type: 'button', text: p.lot ? `✦ ${p.name}` : p.name,
        'aria-pressed': String(p.id === this.current)})
      button.addEventListener('click', () => {
        this.current = p.id
        this.dive = null
        this.render()
      })
      return button
    }))
    if (!place) {
      this.body.replaceChildren(h('p', {text: 'No proposals yet. Publish one, or switch on simulated voices.'}))
      return
    }
    this.body.replaceChildren(...(this.dive ? this.renderDive(place) : this.renderOverview(place)))
    this.body.scrollTop = 0
  },

  renderOverview(place) {
    const {synth} = place
    const parts = []
    if (place.question) parts.push(h('p', {class: 'question', text: place.question}))

    const rec = h('section', {class: 'ai-rec'}, [
      h('small', {text: 'AI recommended · shared layer'}),
      h('h3', {text: synth.title}),
      h('p', {text: synth.why}),
    ])
    if (synth.mode !== 'none') {
      rec.append(h('p', {class: 'stats',
        text: `${synth.support}% support · ${synth.people} people · ${place.ideas.length} ${place.lot ? 'plans' : 'ideas'} · ${MODE_TEXT[synth.mode]}`}))
    }
    if (synth.objection) {
      rec.append(h('p', {class: 'warn',
        text: `Has to answer ${synth.objection.who}: “${synth.objection.text}”`}))
    }
    const go = h('button', {type: 'button', text: 'Show me'})
    go.addEventListener('click', () => {
      if (place.lot) this.setFocus(place.id, 'ai')
      this.flyToPlace(place)
    })
    rec.append(h('nav', {}, [go]))
    if (place.lot && place.recommended.length) {
      rec.append(h('p', {class: 'stats', text: `Builds on ${place.recommended.map(plan => `${plan.author}'s plan`).join(' and ')}`}))
    }
    parts.push(rec)

    if (synth.themes.length) {
      parts.push(h('h4', {text: place.lot ? 'Inputs gathered · tap to read each plan' : 'Inputs gathered · tap to read each idea'}))
      parts.push(h('ul', {class: 'ai-themes'}, synth.themes.map((theme) => {
        const row = h('li', {tabindex: '0', role: 'button'}, [
          h('i', {style: `--c: ${theme.color}`}),
          h('b', {text: theme.name}),
          h('span', {text: `${Math.round(100 * theme.share)}% · ${theme.ideas.length} ${place.lot ? 'plan' : 'idea'}${theme.ideas.length === 1 ? '' : 's'} · ${theme.people} ${theme.people === 1 ? 'person' : 'people'}`}),
          h('em', {text: theme.included ? 'in the plan' : 'considered'}),
        ])
        const dive = () => {
          this.dive = theme.id
          this.render()
        }
        row.addEventListener('click', dive)
        row.addEventListener('keydown', event => event.key === 'Enter' && dive())
        return row
      })))

      parts.push(h('h4', {text: 'AI ranking'}))
      parts.push(h('ol', {class: 'ai-ranked'}, synth.ranked.slice(0, place.lot ? 10 : 5).map((idea) => {
        const score = synth.scores.get(idea.id)
        const row = h('li', {tabindex: '0', role: 'button'}, [
          h('b', {text: idea.label}),
          h('span', {text: `AI ${score.score} · ${FACTOR_TEXT[score.top]} · 👍 ${idea.likes} 👎 ${idea.dislikes} · by ${idea.author}${idea.simulated ? ' (simulated)' : ''}`}),
        ])
        if (idea.plan) row.append(h('small', {text: elementSummary(idea)}))
        const dive = () => {
          this.dive = idea.theme
          this.render()
        }
        row.addEventListener('click', dive)
        row.addEventListener('keydown', event => event.key === 'Enter' && dive())
        return row
      })))
    }
    return parts
  },

  renderDive(place) {
    const theme = place.synth.themes.find(t => t.id === this.dive)
    const back = h('button', {type: 'button', class: 'back', text: '‹ All inputs'})
    back.addEventListener('click', () => {
      this.dive = null
      this.render()
    })
    if (!theme) return [back]
    const parts = [
      h('nav', {}, [back]),
      h('h3', {class: 'dive-title', style: `--c: ${theme.color}`,
        text: `${theme.name} · ${Math.round(100 * theme.share)}% of the support`}),
    ]
    for (const idea of theme.ideas) {
      const score = place.synth.scores.get(idea.id)
      const card = h('article', {class: `ai-card${idea.simulated ? ' simulated' : ''}`}, [
        h('b', {text: idea.label}),
        h('small', {text: `by ${idea.author}${idea.simulated ? ' · simulated' : ''} · AI ${score.score}, ${FACTOR_TEXT[score.top]}`}),
        h('span', {class: 'votes', text: this.voteText(idea)}),
      ])
      if (idea.plan) card.append(h('p', {class: 'elements', text: `${idea.elements.length} elements: ${elementSummary(idea)}`}))
      if (idea.reason) card.append(h('blockquote', {text: idea.reason}))
      if (idea.comments.length) {
        card.append(h('ul', {class: 'comments'}, idea.comments.slice(0, 4).map(comment => h('li', {}, [
          h('b', {text: `${comment.who}${comment.simulated ? ' (sim)' : ''}: `}),
          document.createTextNode(comment.text),
        ]))))
      }
      const nav = h('nav')
      if (idea.plan) {
        for (const [kind, emoji] of [['like', '👍'], ['dislike', '👎']]) {
          const vote = h('button', {type: 'button', class: 'vote', text: emoji,
            'aria-pressed': String(idea.myVote === kind), 'aria-label': kind === 'like' ? 'Like this plan' : 'Dislike this plan'})
          vote.addEventListener('click', () => this.vote(idea, kind))
          nav.append(vote)
        }
        const show = h('button', {type: 'button', text: 'Show this plan'})
        show.addEventListener('click', () => {
          this.setFocus(place.id, idea.id)
          this.flyToPlace(place)
        })
        nav.append(show)
      } else {
        const show = h('button', {type: 'button', text: idea.simulated ? 'Show me' : 'Show me and comment'})
        show.addEventListener('click', () => this.flyToIdea(idea))
        nav.append(show)
      }
      card.append(nav)
      parts.push(card)
    }
    return parts
  },

  voteText(idea) {
    const sim = idea.simLikes ? ` (${idea.realLikes} real)` : ''
    return `👍 ${idea.likes}${sim} · 👎 ${idea.dislikes} · 💬 ${idea.commentCount}`
  },

  flyToIdea(idea) {
    if (!idea.entry) return
    this.close()
    this.nav.flyTo(idea.entry)
    this.el.components['object-menu'].open(idea.entry)
  },

  flyToPlace(place) {
    this.close()
    // A stand-in entry the size of the place, so city-nav finds a spot that sees all of it
    const box = new THREE.Mesh(new THREE.BoxGeometry(place.radius * 1.4, 8, place.radius * 1.4))
    box.position.set(place.x, this.city.groundY(place.x, place.z) + 4, place.z)
    box.visible = false
    this.frame.add(box)
    this.nav.flyTo({row: {kind: 'object', pos_x: place.x, pos_z: place.z, height_m: 8}, el: {object3D: box}})
    this.frame.remove(box)
    if (this.view === 'mine') toast('Switch to Common or Both to see the shared layer')
  },
}
