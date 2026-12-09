// The lot bar: while you stand in or near an open lot, a card at the bottom of the screen shows
// the plan the lot shows now (one whole build of the lot) with its rank, 👍 and 👎 to vote on it,
// and ‹ › to step through the others. A sideways swipe over the city steps too (city-nav.js
// sends it here first). The plans, votes and ranking come from ai-synthesis.js.
//
// The steps: the AI recommended plan, then every plan best first, then your draft plan if you
// have unpublished objects in the lot. Your draft has a Publish button that publishes all its
// objects together as one plan (publish-sheet.js).
//
// ⌄ folds the bar to one slim line (the plan's name, ‹ ›), and tapping that line opens it
// again. The choice is remembered on this device.

import {elementSummary} from './ai-synthesis'
import {toast} from './toast'

const NEAR_M = 25          // the bar shows within this distance of a lot's edge
const CHECK_MS = 400
const FOLD_KEY = 'civicLens.lotBarFolded'

const storedFolded = () => {
  try {
    return localStorage.getItem(FOLD_KEY) === 'yes'
  } catch {
    return false
  }
}

export const lotBarComponent = {
  init() {
    this.bar = document.getElementById('lotBar')
    this.where = document.getElementById('lotWhere')
    this.title = document.getElementById('lotTitle')
    this.meta = document.getElementById('lotMeta')
    this.up = document.getElementById('lotUp')
    this.down = document.getElementById('lotDown')
    this.details = document.getElementById('lotDetails')
    this.publish = document.getElementById('lotPublish')
    this.fold = document.getElementById('lotFold')
    this.dots = document.getElementById('lotDots')
    this.shownKey = null
    this.folded = storedFolded()
    this.placeId = null
    this.view = 'both'
    this.lastCheck = 0

    document.getElementById('lotPrev').addEventListener('click', () => this.step(-1))
    document.getElementById('lotNext').addEventListener('click', () => this.step(1))
    this.up.addEventListener('click', () => this.vote('like'))
    this.down.addEventListener('click', () => this.vote('dislike'))
    this.details.addEventListener('click', () => this.openDetails())
    this.publish.addEventListener('click', () => this.publishDraft())
    this.fold.addEventListener('click', () => this.setFolded(!this.folded))
    this.title.addEventListener('click', () => {
      if (this.folded) this.setFolded(false)
    })

    this.el.addEventListener('city-ready', () => {
      this.synth = this.el.components['ai-synthesis']
      this.nav = this.el.components['city-nav']
    }, {once: true})
    this.el.addEventListener('synthesis-updated', () => this.render())
    this.el.addEventListener('view-changed', ({detail}) => {
      this.view = detail.view
      this.render()
    })
  },

  tick(time) {
    if (!this.synth || !this.nav || !this.nav.ready || time - this.lastCheck < CHECK_MS) return
    this.lastCheck = time
    const {x, z} = this.nav.mode === 'walk' ? this.nav.walk : this.nav.bird
    const near = this.synth.places.find(place => place.lot &&
      Math.hypot(x - place.x, z - place.z) <= place.radius + NEAR_M)
    const id = near ? near.id : null
    if (id !== this.placeId) {
      this.placeId = id
      this.render()
    }
  },

  place() {
    return this.placeId && this.synth ? this.synth.place(this.placeId) : null
  },

  // The bar is up: near a lot that has something to show, outside the Mine view
  active() {
    const place = this.place()
    return Boolean(place && this.view !== 'mine' && (place.synth.mode !== 'none' || place.draft))
  },

  // What the lot shows now, and where that is in the steps
  current() {
    const place = this.place()
    const choices = this.synth.choicesFor(place)
    const key = this.synth.focusOf(place.id)
    const index = Math.max(0, choices.findIndex(choice => choice.key === key))
    return {place, choices, index, choice: choices[index]}
  },

  // Steps to the next (1) or previous (-1) plan, going round. Returns false when the bar isn't
  // up, so a swipe changes the layer instead.
  step(dir) {
    if (!this.active()) return false
    const {place, choices, index} = this.current()
    const next = choices[(index + dir + choices.length) % choices.length]
    this.synth.setFocus(place.id, next.key)
    if (navigator.vibrate) navigator.vibrate(8)
    return true
  },

  // Folds the bar to one line, or opens it again
  setFolded(folded) {
    this.folded = folded
    try {
      localStorage.setItem(FOLD_KEY, folded ? 'yes' : 'no')
    } catch {
      // remembered until the page reloads
    }
    this.render()
  },

  handleSwipe(dir) {
    return this.step(dir)
  },

  vote(kind) {
    if (!this.active()) return
    const {choice} = this.current()
    if (!choice.plan) return
    this.synth.vote(choice.plan, kind)
  },

  openDetails() {
    const {place, choice} = this.current()
    if (choice.plan && !choice.plan.simulated && choice.plan.anchor) {
      // A real plan's comments and reactions are on its first element
      this.el.components['object-menu'].open(choice.plan.anchor)
      return
    }
    this.synth.open(place.id, choice.plan ? choice.plan.theme : null)
  },

  publishDraft() {
    const {place} = this.current()
    if (!place.draft) return
    this.el.components['publish-sheet'].openPlan(place, place.draft.entries)
  },

  render() {
    if (!this.synth || !this.active()) {
      this.bar.hidden = true
      return
    }
    const {place, choices, index, choice} = this.current()
    const {synth} = place
    this.bar.hidden = false
    this.bar.classList.toggle('folded', this.folded)
    this.fold.textContent = this.folded ? '⌃' : '⌄'
    this.fold.setAttribute('aria-expanded', String(!this.folded))
    this.fold.setAttribute('aria-label', this.folded ? 'Show the plan details' : 'Minimize')
    this.where.textContent = `✦ ${place.name} · ${index + 1} of ${choices.length}`
    this.title.textContent = this.folded ? `${index + 1}/${choices.length} · ${choice.title}` : choice.title
    // One dot per step, the one on view lit, between swipe arrows
    this.dots.replaceChildren(...choices.map((c, i) => {
      const dot = document.createElement('i')
      if (i === index) dot.className = 'on'
      return dot
    }))
    // A flash when the lot swaps to another plan
    const key = `${place.id}:${choice.key}`
    if (this.shownKey && this.shownKey !== key) {
      this.bar.classList.remove('flash')
      void this.bar.offsetWidth  // restart the animation
      this.bar.classList.add('flash')
    }
    this.shownKey = key
    this.publish.hidden = choice.key !== 'draft'
    this.details.hidden = choice.key === 'draft'
    const plan = choice.plan
    this.up.disabled = this.down.disabled = !plan
    this.up.hidden = this.down.hidden = !plan
    if (plan) {
      const rank = synth.ranked.indexOf(plan) + 1
      const score = synth.scores.get(plan.id)
      this.meta.textContent = `#${rank} of ${synth.ranked.length} · AI ${score.score} · by ${plan.author}` +
        `${plan.simulated ? ' (simulated)' : ''} · ${elementSummary(plan)}`
      this.up.textContent = `👍 ${plan.likes}`
      this.down.textContent = `👎 ${plan.dislikes}`
      this.up.setAttribute('aria-pressed', String(plan.myVote === 'like'))
      this.down.setAttribute('aria-pressed', String(plan.myVote === 'dislike'))
    } else if (choice.key === 'ai') {
      const from = place.recommended.map(p => `${p.author}'s`).join(' + ')
      this.meta.textContent = `${synth.support}% support · built from ${from} plan${place.recommended.length > 1 ? 's' : ''} · swipe for the ${synth.ranked.length} plans`
    } else {
      const n = place.draft.entries.length
      this.meta.textContent = `${n} unpublished object${n === 1 ? '' : 's'}, only you see them · publish to add your plan to the ranking`
    }
  },
}

