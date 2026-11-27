// The proposal bubble: long-pressing (or right-clicking) a building, street item or tree that
// has proposals opens a speech bubble above it with one card per proposal the current view
// shows. Swiping (or the arrows) moves between them, and the place shows the card in view, so
// ideas for the same spot can be flipped through where they stand. Closing (×) keeps showing the
// one it was on. Under the cards: the reactions and comments of the card in view, and its owner's
// buttons. The last card proposes your own (or changes yours).
//
// Cards: your own first, then the most liked, then the newest.

import {account, usernameOf} from './account'
import {timeAgo} from './time-ago'
import {placePopup} from './popup'

const isItem = target => target.startsWith('item:')

export const proposalBubbleComponent = {
  init() {
    this.bubble = document.getElementById('proposalBubble')
    this.track = this.bubble.querySelector('.cards')
    this.counter = this.bubble.querySelector('.counter')
    this.slot = this.bubble.querySelector('.feedback-slot')
    this.actions = this.bubble.querySelector('.actions')
    this.feedback = document.getElementById('feedback')
    this.target = null
    this.entries = []
    this.index = 0
    this.scrollTimer = null

    this.bubble.querySelector('.close').addEventListener('click', () => this.close())
    this.bubble.querySelector('.prev').addEventListener('click', () => this.go(this.index - 1))
    this.bubble.querySelector('.next').addEventListener('click', () => this.go(this.index + 1))
    // Swiping: pick the card in view once the scroll settles
    this.track.addEventListener('scroll', () => {
      clearTimeout(this.scrollTimer)
      this.scrollTimer = setTimeout(() => this.settle(), 90)
    })

    // A proposal coming, changing or going while the bubble is open: rebuild it
    for (const type of ['object-added', 'object-described', 'object-removed', 'view-changed']) {
      this.el.addEventListener(type, ({detail}) => {
        if (!this.target) return
        if (detail && detail.entry && detail.entry.row.target !== this.target) return
        queueMicrotask(() => this.target && this.open(this.target, {wiggle: false}))
      })
    }
  },

  objects() {
    return this.el.components['shared-objects']
  },

  owner(target) {
    return this.el.components[isItem(target) ? 'street-items' : 'building-edits']
  },

  open(target, {wiggle = true} = {}) {
    const objects = this.objects()
    const owner = this.owner(target)
    if (!this.target || this.target !== target) {
      this.el.components['object-menu'].close()
      this.el.components['building-edits'].closeBar(false)
      this.el.components['street-items'].closeBar(false)
      this.anchor = null  // measured again for the new place
    }
    this.target = target
    const mineFirst = entry => (objects.isMine(entry.row) ? 0 : 1)
    const counts = this.counts || new Map()
    this.entries = objects.proposalsFor(target).sort((a, b) =>
      mineFirst(a) - mineFirst(b) ||
      (counts.get(b.row.id)?.likes || 0) - (counts.get(a.row.id)?.likes || 0) ||
      (b.row.published_at || b.row.created_at).localeCompare(a.row.published_at || a.row.created_at))

    const cards = this.entries.map(entry => this.card(entry))
    const mine = this.entries.find(entry => objects.isMine(entry.row))
    const own = document.createElement('button')
    own.type = 'button'
    own.className = 'card own'
    own.textContent = mine ? 'Change yours' : '+ Propose your own'
    own.addEventListener('click', () => {
      this.close()
      owner.openBar(target)
    })
    this.track.replaceChildren(...cards, own)

    const shown = objects.shownFor(target)
    this.index = Math.max(0, this.entries.indexOf(shown))
    this.bubble.hidden = false
    this.track.scrollLeft = this.index * this.track.clientWidth
    this.renderCounter()
    this.showDetails()
    if (shown) this.el.components.highlight.show(shown)
    if (wiggle) {
      if (isItem(target)) owner.wiggleItem(target)
      else owner.wiggleBuilding(target)
    }
    this.loadCounts()
  },

  // A card: its name, who proposed it and when, and its reactions and comments
  card(entry) {
    const {row} = entry
    const objects = this.objects()
    const card = document.createElement('div')
    card.className = 'card'
    const title = document.createElement('strong')
    title.textContent = row.label || row.prompt  // user text: textContent only
    const byline = document.createElement('span')
    const when = timeAgo(row.published_at || row.created_at)
    if (row.layer === 'private') byline.textContent = 'Private · only you see it'
    else if (objects.isMine(row)) byline.textContent = `by you · ${when}`
    else {
      byline.textContent = when
      usernameOf(row.owner_id).then((name) => { byline.textContent = `by ${name} · ${when}` })
    }
    card.append(title, byline)
    if (row.layer === 'common' && row.reason) {
      const reason = document.createElement('em')
      reason.textContent = `“${row.reason}”`
      card.append(reason)
    }
    return card
  },

  // Likes (like and love) and comments for the published cards, to order them next time
  async loadCounts() {
    const target = this.target
    const ids = this.entries.filter(entry => entry.row.layer === 'common').map(entry => entry.row.id)
    if (!ids.length) return
    const {db} = account
    const [reactions, comments] = await Promise.all([
      db.from('reactions').select('object_id, kind').in('object_id', ids),
      db.from('comments').select('object_id').in('object_id', ids),
    ])
    if (this.target !== target) return
    const counts = new Map(ids.map(id => [id, {likes: 0, comments: 0}]))
    for (const {object_id: id, kind} of reactions.data || []) {
      if (kind === 'like' || kind === 'love') counts.get(id).likes++
    }
    for (const {object_id: id} of comments.data || []) counts.get(id).comments++
    this.counts = counts
  },

  // Scrolls to a card (the arrows)
  go(index) {
    const last = this.entries.length  // the "propose your own" card
    const next = Math.min(last, Math.max(0, index))
    this.track.scrollTo({left: next * this.track.clientWidth, behavior: 'smooth'})
  },

  // The card in view after a swipe: show its proposal in place
  settle() {
    if (!this.target) return
    this.index = Math.round(this.track.scrollLeft / Math.max(1, this.track.clientWidth))
    const entry = this.entries[this.index]
    if (entry) {
      this.objects().choose(this.target, entry)
      this.el.components.highlight.show(entry)
    }
    this.renderCounter()
    this.showDetails()
  },

  // Reactions, comments and the owner's buttons for the card in view; nothing on the last card
  showDetails() {
    const entry = this.entries[this.index]
    const feedback = this.el.components.feedback
    if (!entry) {
      feedback.hide()
      this.actions.replaceChildren()
      return
    }
    this.slot.append(this.feedback)
    feedback.show(entry)
    const buttons = this.el.components['object-menu'].buttons(entry, () => {})
    this.actions.replaceChildren(...buttons)
  },

  renderCounter() {
    const total = this.entries.length
    this.counter.textContent = this.index < total
      ? `${this.index + 1} of ${total} proposal${total === 1 ? '' : 's'}`
      : 'Your idea'
    this.bubble.querySelector('.prev').disabled = this.index === 0
    this.bubble.querySelector('.next').disabled = this.index >= total
  },

  // Closes it; the place keeps showing the proposal it was on
  close() {
    if (!this.target) return
    this.target = null
    this.anchor = null
    this.counts = null
    this.bubble.hidden = true
    this.el.components.feedback.hide()
    this.el.components.highlight.clear()
  },

  // Keeps the bubble over its building or item as the camera moves. The point is measured once
  // when the bubble opens on a place, so swiping to a taller or shorter proposal (or the wiggle)
  // doesn't move the bubble.
  tick() {
    if (!this.target) return
    if (!this.anchor) this.anchor = this.owner(this.target).anchor(this.target)
    if (this.anchor) placePopup(this.bubble, this.anchor, this.el)
  },
}
