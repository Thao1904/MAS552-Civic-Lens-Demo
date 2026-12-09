// Info box for a placed object, a popup over it opened by a long press on touch screens or a
// right-click with a mouse; a plain tap or click never opens it. A published object shows as a
// proposal: its label, who proposed it and when, their reason, and its reactions and comments
// (feedback.js). Owners can also publish (through the publish sheet), edit, unpublish or delete
// their objects. Proposals for buildings, street items and trees open in the proposal bubble
// instead, which uses the same reactions, comments and buttons.

import {usernameOf} from './account'
import {timeAgo} from './time-ago'
import {placePopup} from './popup'

const LONG_PRESS_MS = 500
const MOVE_TOLERANCE_PX = 10  // a press that moves further is a drag, not a long press

export const objectMenuComponent = {
  init() {
    this.menu = document.getElementById('objectMenu')
    this.title = this.menu.querySelector('h2')
    this.byline = this.menu.querySelector('.byline')
    this.reason = this.menu.querySelector('blockquote')
    this.actions = this.menu.querySelector('.actions')
    this.feedback = document.getElementById('feedback')
    this.box = new THREE.Box3()
    this.point = new THREE.Vector3()
    this.entry = null  // the object the menu is open for
    this.press = null  // where the current touch started
    this.timer = null
    this.menu.querySelector('.close').addEventListener('click', () => this.close())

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
  // handle. On a street item, tree or building (or a replacement standing in for one): the
  // proposal bubble if it has proposals in view, else its replace or edit bar.
  openUnderCursor(x, y) {
    this.timer = null
    if (this.el.components.gumball.drag) return
    const bubble = this.el.components['proposal-bubble']
    const objects = this.el.components['shared-objects']
    const entry = this.objectFor(document.getElementById('camera').components.cursor.intersectedEl)
    if (entry) {
      if (entry.row.kind === 'edit') bubble.open(entry.row.target)
      else this.open(entry)
      return
    }
    // A part of a simulated plan in an open lot: its plan's votes and comments
    const synth = this.el.components['ai-synthesis']
    const part = synth && synth.pickPlanPart(x, y)
    if (part) {
      synth.openPlanPopup(part)
      return
    }
    const items = this.el.components['street-items']
    const edits = this.el.components['building-edits']
    const item = items.pick(x, y)
    if (item) {
      if (objects.proposalsFor(item).length) bubble.open(item)
      else items.openBar(item)
      return
    }
    const target = edits.pick(x, y)
    if (!target) return
    if (objects.proposalsFor(target).length) bubble.open(target)
    else edits.openBar(target)
  },

  cancelPress() {
    clearTimeout(this.timer)
    this.timer = null
  },

  open(entry) {
    this.cancelPress()
    const {row} = entry
    // A proposal for a building or item: show it in that place's bubble
    if (row.kind === 'edit') {
      this.close()
      this.el.components['shared-objects'].choose(row.target, entry)
      this.el.components['proposal-bubble'].open(row.target)
      return
    }
    this.el.components['proposal-bubble'].close()
    // Opening a circled note shows it from where its author drew it (not again when it redraws)
    if (row.kind === 'note' && this.entry !== entry) this.el.components['circle-notes'].replay(entry)
    this.entry = entry
    const objects = this.el.components['shared-objects']
    const mine = objects.isMine(row)
    const common = row.layer === 'common'
    const name = row.label || row.prompt

    // All user text goes in with textContent, never as HTML. A circled note's label already
    // says what it is ("note on the bench"), and its comment is its reason.
    const note = row.kind === 'note'
    const heading = note ? name.charAt(0).toUpperCase() + name.slice(1) : `Proposed: ${name}`
    if (common) {
      this.title.textContent = heading
      const when = timeAgo(row.published_at || row.created_at)
      this.byline.textContent = mine ? `by you · ${when}` : when
      if (!mine) {
        usernameOf(row.owner_id).then((username) => {
          if (this.entry === entry) this.byline.textContent = `by ${username} · ${when}`
        })
      }
    } else {
      this.title.textContent = note ? heading : name
      this.byline.textContent = 'Private · only you see it'
    }
    this.reason.textContent = (common || note) && row.reason ? `“${row.reason}”` : ''
    this.reason.hidden = !this.reason.textContent

    this.actions.replaceChildren(...this.buttons(entry, () => this.close()))
    this.actions.hidden = !this.actions.children.length
    this.actions.before(this.feedback)
    this.el.components.feedback.show(entry)
    this.el.components.highlight.show(entry)
    this.menu.hidden = false
  },

  // The owner's buttons for a proposal: publish, or edit and unpublish; and delete. done() runs
  // after a button acts.
  buttons(entry, done) {
    const objects = this.el.components['shared-objects']
    const {row} = entry
    if (!objects.isMine(row)) return []
    const common = row.layer === 'common'
    const name = row.label || row.prompt
    const sheet = this.el.components['publish-sheet']
    const actions = []
    if (common) {
      actions.push(['Edit', () => sheet.open(entry)])
      actions.push(['Unpublish', () => {
        const comments = this.el.components.feedback.comments.size
        const hidden = comments ? `it and its ${comments} comment${comments === 1 ? '' : 's'}` : 'it'
        if (window.confirm(`Unpublish "${name}"? Others will no longer see ${hidden}.`)) {
          objects.edit(entry, {layer: 'private'})
        }
      }])
    } else {
      actions.push(['Publish', () => sheet.open(entry)])
    }
    const question = common ? `Delete "${name}" for everyone?` : `Delete "${name}"?`
    actions.push(['Delete', () => { if (window.confirm(question)) objects.destroy(entry) }])

    return actions.map(([label, action]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      // Act before closing, so confirmations still see the open feedback
      button.addEventListener('click', () => {
        action()
        done()
      })
      return button
    })
  },

  close() {
    if (this.menu.hidden) return
    this.menu.hidden = true
    this.entry = null
    this.el.components['circle-notes'].leave()
    this.el.components.feedback.hide()
    this.el.components.highlight.clear()
  },

  // Keeps the box over the top of its object as the camera moves
  tick() {
    if (!this.entry) return
    this.box.setFromObject(this.entry.el.object3D)
    if (this.box.isEmpty()) this.entry.el.object3D.getWorldPosition(this.point)
    else this.box.getCenter(this.point).setY(this.box.max.y)
    placePopup(this.menu, this.point, this.el)
  },
}
