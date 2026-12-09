// Proposals list: every published object at the site, with its reactions and comment count.
// From here a user can hide a proposal for themselves (saved), show only one (solo), or flip
// between two (compare); solo and compare are temporary and end with "Show all" on the focus
// bar. Tapping a row flies you to its object and rings it; "Info" also opens its panel. Hidden
// proposals can't be tapped in the scene, so this list is also where they come back.

import {account, usernameOf} from './account'
import {themeOf, scoreIdeas, FACTOR_TEXT} from './ai-ranking'
import {simulatedOn, simulatedFeedback} from './simulated-voices'

const REACTION_EMOJI = {like: '👍', dislike: '👎', love: '❤️', question: '🤔'}

const SORTS = {
  newest: (a, b) => (b.entry.row.published_at || '').localeCompare(a.entry.row.published_at || ''),
  liked: (a, b) => b.likes - a.likes,
  discussed: (a, b) => b.comments - a.comments,
  // AI pick (ai-ranking.js): support, momentum, freshness and how well it is argued
  ai: (a, b) => b.ai.score - a.ai.score,
}

export const proposalsListComponent = {
  init() {
    this.button = document.getElementById('proposalsButton')
    this.sheet = document.getElementById('proposalsSheet')
    this.list = document.getElementById('proposalList')
    this.sort = document.getElementById('proposalSort')
    this.filter = document.getElementById('proposalFilter')
    this.bar = document.getElementById('focusBar')
    this.objects = null  // the shared-objects component, once the city has loaded
    this.proposals = []  // the rows shown: {entry, reactions: {kind: n}, likes, comments}
    this.compareFirst = null  // the first proposal picked for comparing
    this.focus = null         // {ids, shown}: what solo or compare is showing

    this.button.addEventListener('click', () => this.open())
    document.getElementById('closeProposals').addEventListener('click', () => this.close())
    for (const select of [this.sort, this.filter]) {
      select.addEventListener('change', () => this.render())
      // city-nav walks on arrow keys on window
      for (const type of ['keydown', 'keyup']) select.addEventListener(type, event => event.stopPropagation())
    }

    // The button appears once the city has loaded, which is when objects load
    this.el.addEventListener('city-ready', () => {
      this.objects = this.el.components['shared-objects']
      this.button.hidden = false
    }, {once: true})
    // Keep an open list current, and end solo or compare if its object is deleted or unpublished
    for (const type of ['object-added', 'object-described', 'object-removed']) {
      this.el.addEventListener(type, ({detail: {entry}}) => {
        const gone = type === 'object-removed' || entry.row.layer !== 'common'
        if (gone && this.focus && this.focus.ids.includes(entry.row.id)) this.showAll()
        // After the current change finishes (a removed object leaves the map just after this)
        if (!this.sheet.hidden) queueMicrotask(() => this.refresh())
      })
    }
  },

  open() {
    this.compareFirst = null
    this.sheet.hidden = false
    this.refresh()
  },

  close() {
    this.sheet.hidden = true
    this.el.components.highlight.clear()
  },

  // Collects the published objects and counts their reactions and comments
  async refresh() {
    const entries = [...this.objects.objects.values()].filter(entry => entry.row.layer === 'common')
    const ids = entries.map(entry => entry.row.id)
    const counts = new Map(ids.map(id => [id, {reactions: {}, likes: 0, dislikes: 0, comments: 0}]))
    if (ids.length) {
      const {db} = account
      const [reactions, comments] = await Promise.all([
        db.from('reactions').select('object_id, kind').in('object_id', ids),
        db.from('comments').select('object_id').in('object_id', ids),
      ])
      for (const {object_id: id, kind} of reactions.data || []) {
        const count = counts.get(id)
        count.reactions[kind] = (count.reactions[kind] || 0) + 1
        if (kind === 'like' || kind === 'love') count.likes++
        if (kind === 'dislike') count.dislikes++
      }
      for (const {object_id: id} of comments.data || []) counts.get(id).comments++
    }
    this.proposals = entries.map(entry => ({entry, ...counts.get(entry.row.id)}))
    this.scoreProposals()
    this.render()
  },

  // The AI pick score of each proposal, from its real reactions and comments plus, while
  // simulated voices are on (ai-synthesis.js), the same simulated ones the synthesis counts
  scoreProposals() {
    const withSim = simulatedOn()
    const ideas = this.proposals.map(({entry: {row}, likes, dislikes, comments}) => {
      const sim = withSim ? simulatedFeedback(row.id, themeOf(row)) : {likes: 0, dislikes: 0, comments: []}
      return {
        id: row.id,
        reason: row.reason,
        likes: likes + sim.likes,
        dislikes: dislikes + sim.dislikes,
        commentCount: comments + sim.comments.length,
        publishedAt: Date.parse(row.published_at || row.created_at) || Date.now(),
      }
    })
    const scores = scoreIdeas(ideas)
    for (const proposal of this.proposals) proposal.ai = scores.get(proposal.entry.row.id)
  },

  // All user text goes in with textContent, never as HTML
  render() {
    const filter = this.filter.value
    const shown = this.proposals
      .filter(({entry}) => filter === 'everyone' || (filter === 'mine') === this.objects.isMine(entry.row))
      .sort(SORTS[this.sort.value])

    if (!shown.length) {
      const empty = document.createElement('li')
      empty.textContent = this.proposals.length ? 'No proposals match.' : 'No proposals yet.'
      this.list.replaceChildren(empty)
      return
    }
    this.list.replaceChildren(...shown.map((proposal) => {
      const {entry} = proposal
      const {row} = entry
      const hidden = this.objects.hiddenIds.has(row.id)
      const item = document.createElement('li')
      item.classList.toggle('hidden', hidden)

      const title = document.createElement('strong')
      title.textContent = row.label || row.prompt
      const meta = document.createElement('span')
      let stats = this.stats(proposal)
      if (this.sort.value === 'ai') stats = `AI ${proposal.ai.score}, ${FACTOR_TEXT[proposal.ai.top]} · ${stats}`
      if (this.objects.isMine(row)) meta.textContent = `by you · ${stats}`
      else usernameOf(row.owner_id).then((name) => { meta.textContent = `by ${name} · ${stats}` })
      item.append(title, meta)

      const actions = document.createElement('div')
      actions.append(
        this.makeButton(hidden ? 'Unhide' : 'Hide', () => {
          // setHidden updates right away, then again if saving fails
          this.objects.setHidden(row.id, !hidden).then(() => this.render())
          this.render()
        }),
        this.makeButton('Solo', () => this.startFocus([row.id])),
        this.makeButton(this.compareFirst === row.id ? 'Comparing…' : 'Compare', () => this.pickCompare(row.id),
          this.compareFirst === row.id),
        this.makeButton('Info', () => {
          this.close()
          this.el.components['city-nav'].flyTo(entry)
          this.el.components['object-menu'].open(entry)
        }),
      )
      item.append(actions)
      // Tapping the row itself flies to the object and rings it
      item.addEventListener('click', ({target}) => {
        if (target.tagName === 'BUTTON') return
        this.close()
        this.el.components['city-nav'].flyTo(entry)
        this.el.components.highlight.show(entry)
      })
      return item
    }))
  },

  // "👍 2 ❤️ 1 · 💬 3"
  stats({reactions, comments}) {
    const parts = Object.entries(REACTION_EMOJI)
      .filter(([kind]) => reactions[kind])
      .map(([kind, emoji]) => `${emoji} ${reactions[kind]}`)
    return `${parts.join(' ') || 'no reactions'} · 💬 ${comments}`
  },

  makeButton(label, action, pressed = false) {
    const button = document.createElement('button')
    button.type = 'button'
    button.textContent = label
    button.setAttribute('aria-pressed', pressed)
    button.addEventListener('click', action)
    return button
  },

  // The first pick waits for a second one; picking it again cancels
  pickCompare(id) {
    if (!this.compareFirst || this.compareFirst === id) {
      this.compareFirst = this.compareFirst === id ? null : id
      this.render()
      return
    }
    this.startFocus([this.compareFirst, id])
  },

  // Solo (one id) or compare (two): shows the first and puts the controls on the focus bar.
  // Flies to the first one; flipping between A and B keeps the view still, so they compare from
  // the same spot.
  startFocus(ids) {
    this.close()
    this.compareFirst = null
    this.focus = {ids, shown: ids[0]}
    this.showFocused()
    this.el.components['city-nav'].flyTo(this.objects.objects.get(ids[0]))
  },

  showFocused() {
    const {ids, shown} = this.focus
    this.objects.setOnly([shown])
    const names = ids.map((id) => {
      const {row} = this.objects.objects.get(id)
      return row.label || row.prompt
    })

    const buttons = ids.length === 1
      ? [this.makeLabel(`Only: ${names[0]}`)]
      : ids.map((id, i) => this.makeButton(`${'AB'[i]}: ${names[i]}`, () => {
        this.focus.shown = id
        this.showFocused()
      }, id === shown))
    buttons.push(this.makeButton('Show all', () => this.showAll()))
    this.bar.replaceChildren(...buttons)
    this.bar.hidden = false
  },

  makeLabel(text) {
    const label = document.createElement('span')
    label.textContent = text
    return label
  },

  showAll() {
    this.focus = null
    this.bar.hidden = true
    this.objects.setOnly(null)
  },
}
