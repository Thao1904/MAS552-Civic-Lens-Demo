// Sheet for publishing one of your objects as a proposal, or editing a published one: a short
// label (prefilled from the router's label, else the prompt) and an optional reason. Opened
// from the object menu. In an open lot the lot bar opens it for your whole draft plan instead
// (openPlan): every object you placed there is published together, and the label and reason
// name the plan (they go on its first object, the plan's anchor).

// The plan's first object anchors it: its label and reason name the plan (ai-ranking.js)
const byCreated = (a, b) => Date.parse(a.row.created_at) - Date.parse(b.row.created_at)

import {toast} from './toast'

export const publishSheetComponent = {
  init() {
    this.sheet = document.getElementById('publishSheet')
    this.heading = this.sheet.querySelector('p')
    this.label = document.getElementById('publishLabel')
    this.reason = document.getElementById('publishReason')
    this.submit = this.sheet.querySelector('button[type=submit]')
    this.entry = null  // the object the sheet is open for
    this.plan = null   // or {place, entries}: a whole draft plan

    // city-nav walks on WASD/arrow keys on window; keep typing from moving the camera
    for (const field of [this.label, this.reason]) {
      for (const type of ['keydown', 'keyup']) field.addEventListener(type, event => event.stopPropagation())
    }
    this.sheet.addEventListener('submit', (event) => {
      event.preventDefault()
      this.save()
    })
    document.getElementById('cancelPublish').addEventListener('click', () => this.close())
    this.el.addEventListener('object-removed', ({detail}) => {
      if (detail.entry === this.entry) this.close()
      if (this.plan && this.plan.entries.includes(detail.entry)) this.close()
    })
  },

  // Publishing your draft plan for an open lot: all your unpublished objects in it at once
  openPlan(place, entries) {
    this.entry = null
    this.plan = {place, entries: [...entries].sort(byCreated)}
    const n = entries.length
    this.heading.textContent = `Publish your plan for ${place.name}: all ${n} object${n === 1 ? '' : 's'} ` +
      'you placed there go public together, as one plan people vote on.'
    this.label.value = 'My plan'
    this.reason.value = ''
    this.submit.textContent = 'Publish plan'
    this.sheet.hidden = false
  },

  open(entry) {
    this.plan = null
    this.entry = entry
    const {row} = entry
    const publishing = row.layer === 'private'
    this.heading.textContent = publishing
      ? 'Publish this object so everyone at the site can see it.'
      : 'Edit your proposal.'
    this.label.value = (row.label || row.prompt || '').slice(0, this.label.maxLength)
    this.reason.value = row.reason || ''
    this.submit.textContent = publishing ? 'Publish' : 'Save'
    this.sheet.hidden = false
  },

  async save() {
    if (this.plan) {
      await this.savePlan()
      return
    }
    const {entry} = this
    const publishing = entry.row.layer === 'private'
    const label = this.label.value.trim()
    if (!label) return
    const fields = {label, reason: this.reason.value.trim() || null}
    if (publishing) fields.layer = 'common'

    this.submit.disabled = true
    const saved = await this.el.components['shared-objects'].edit(entry, fields)
    this.submit.disabled = false
    if (!saved) return  // shared-objects shows the error
    this.close()
    toast(publishing ? `Published "${label}"` : 'Saved')
  },

  async savePlan() {
    const label = this.label.value.trim()
    if (!label) return
    const reason = this.reason.value.trim() || null
    const objects = this.el.components['shared-objects']
    const [anchor, ...rest] = this.plan.entries
    this.submit.disabled = true
    // The anchor first, so the plan has its name before the others join it
    let saved = await objects.edit(anchor, {label, reason, layer: 'common'})
    for (const entry of rest) {
      if (!saved) break
      const own = (entry.row.label || entry.row.prompt || '').trim().slice(0, 40) || null
      saved = await objects.edit(entry, {label: own, layer: 'common'})
    }
    this.submit.disabled = false
    if (!saved) return  // shared-objects shows the error
    const {place} = this.plan
    this.close()
    this.el.components['ai-synthesis'].setFocus(place.id, 'ai')
    toast(`Published your plan "${label}"`)
  },

  close() {
    this.sheet.hidden = true
    this.entry = null
    this.plan = null
  },
}
