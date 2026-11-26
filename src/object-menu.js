// Info panel and menu for a placed object, opened by a long press on touch screens or a
// right-click with a mouse; a plain tap or click never opens it. A published object shows as a
// proposal: its label, who proposed it and when, their reason, and its reactions and comments
// (feedback.js). Owners can also publish (through the publish sheet), edit, unpublish or delete
// their objects.

import {usernameOf} from './account'
import {timeAgo} from './time-ago'

const LONG_PRESS_MS = 500
const MOVE_TOLERANCE_PX = 10  // a press that moves further is a drag, not a long press

export const objectMenuComponent = {
  init() {
    this.menu = document.getElementById('objectMenu')
    this.title = this.menu.querySelector('h2')
    this.byline = this.menu.querySelector(':scope > p')
    this.reason = this.menu.querySelector(':scope > blockquote')
    this.actions = this.menu.querySelector(':scope > div')
    this.entry = null  // the object the menu is open for
    this.press = null  // where the current touch started
    this.timer = null

    // Long press: only real touches start one (the mouse uses right-click; the cursor's events
    // don't say which it was). Any lift or move cancels it.
    window.addEventListener('pointerdown', ({pointerType, target, clientX, clientY}) => {
      if (pointerType !== 'touch' || target !== this.el.canvas) return
      this.press = {x: clientX, y: clientY}
      this.timer = setTimeout(() => this.openUnderCursor(this.press.x, this.press.y), LONG_PRESS_MS)
    }, true)
    window.addEventListener('pointermove', ({clientX, clientY}) => {
      if (this.timer && Math.hypot(clientX - this.press.x, clientY - this.press.y) > MOVE_TOLERANCE_PX) {
        this.cancelPress()
      }
    }, true)
    for (const type of ['pointerup', 'pointercancel']) {
      window.addEventListener(type, () => this.cancelPress(), true)
    }

    // Right-click (and Android's own long-press menu, which also lands here): show ours instead
    window.addEventListener('contextmenu', (event) => {
      if (event.target !== this.el.canvas) return
      event.preventDefault()
      this.openUnderCursor(event.clientX, event.clientY)
    })

    this.el.addEventListener('object-removed', ({detail}) => {
      if (detail.entry === this.entry) this.close()
    })
    // The owner published, unpublished or edited it (on this phone or another): redraw
    this.el.addEventListener('object-described', ({detail}) => {
      if (detail.entry === this.entry) this.open(detail.entry)
    })
  },

  objectFor(el) {
    const id = el && el.dataset.objectId
    return id && this.el.components['shared-objects'].objects.get(id)
  },

  // Opens the menu for the object under the pointer, unless the press is dragging a gumball
  // handle. On a building: the change it shows, or the edit bar if it shows none.
  openUnderCursor(x, y) {
    this.timer = null
    if (this.el.components.gumball.drag) return
    const entry = this.objectFor(document.getElementById('camera').components.cursor.intersectedEl)
    if (entry) {
      this.open(entry)
      return
    }
    const edits = this.el.components['building-edits']
    const target = edits.pick(x, y)
    if (!target) return
    const shown = edits.shownEdit(target)
    if (shown) this.open(shown)
    else edits.openBar(target)
  },

  cancelPress() {
    clearTimeout(this.timer)
    this.timer = null
  },

  open(entry) {
    this.cancelPress()
    this.entry = entry
    const objects = this.el.components['shared-objects']
    const {row} = entry
    const mine = objects.isMine(row)
    const common = row.layer === 'common'
    const name = row.label || row.prompt

    // All user text goes in with textContent, never as HTML
    if (common) {
      this.title.textContent = `Proposed: ${name}`
      const when = timeAgo(row.published_at || row.created_at)
      this.byline.textContent = mine ? `by you · ${when}` : when
      if (!mine) {
        usernameOf(row.owner_id).then((username) => {
          if (this.entry === entry) this.byline.textContent = `by ${username} · ${when}`
        })
      }
    } else {
      this.title.textContent = name
      this.byline.textContent = 'Private · only you see it'
    }
    this.reason.textContent = common && row.reason ? `“${row.reason}”` : ''
    this.reason.hidden = !this.reason.textContent

    const buttons = []
    const edits = this.el.components['building-edits']
    if (row.kind === 'edit') {
      buttons.push([mine ? 'Change it' : 'Propose a change', () => edits.openBar(row.target)])
    }
    if (mine) {
      const sheet = this.el.components['publish-sheet']
      if (common) {
        buttons.push(['Edit', () => sheet.open(entry)])
        buttons.push(['Unpublish', () => {
          const comments = this.el.components.feedback.comments.size
          const hidden = comments ? `it and its ${comments} comment${comments === 1 ? '' : 's'}` : 'it'
          if (window.confirm(`Unpublish "${name}"? Others will no longer see ${hidden}.`)) {
            objects.edit(entry, {layer: 'private'})
          }
        }])
      } else {
        buttons.push(['Publish', () => sheet.open(entry)])
      }
      const question = common ? `Delete "${name}" for everyone?` : `Delete "${name}"?`
      buttons.push(['Delete', () => { if (window.confirm(question)) objects.destroy(entry) }])
    }
    buttons.push(['Close', () => {}])

    this.actions.replaceChildren(...buttons.map(([label, action]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      // Act before closing, so confirmations still see the open panel's feedback
      button.addEventListener('click', () => {
        action()
        this.close()
      })
      return button
    }))
    this.el.components.feedback.show(entry)
    this.el.components.highlight.show(entry)
    this.menu.hidden = false
  },

  close() {
    this.menu.hidden = true
    this.entry = null
    this.el.components.feedback.hide()
    this.el.components.highlight.clear()
  },
}
