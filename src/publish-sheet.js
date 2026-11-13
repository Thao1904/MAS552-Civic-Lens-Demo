// Sheet for publishing one of your objects as a proposal, or editing a published one: a short
// label (prefilled from the router's label, else the prompt) and an optional reason. Opened
// from the object menu.

import {toast} from './toast'

export const publishSheetComponent = {
  init() {
    this.sheet = document.getElementById('publishSheet')
    this.heading = this.sheet.querySelector('p')
    this.label = document.getElementById('publishLabel')
    this.reason = document.getElementById('publishReason')
    this.submit = this.sheet.querySelector('button[type=submit]')
    this.entry = null  // the object the sheet is open for

    // 8th Wall's desktop controls listen for WASD on window; keep typing from moving the camera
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
    })
  },

  open(entry) {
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

  close() {
    this.sheet.hidden = true
    this.entry = null
  },
}
