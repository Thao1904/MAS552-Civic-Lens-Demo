// Reactions and comments for the proposal open in the info panel (supabase/feedback.sql).
// object-menu calls show() when the panel opens on a published object and hide() when it
// closes. While it is open, other people's reactions and comments arrive live.

import {account, usernameOf} from './account'
import {timeAgo} from './time-ago'
import {toast} from './toast'

const REACTIONS = [
  ['like', '👍', 'Like'],
  ['dislike', '👎', 'Dislike'],
  ['love', '❤️', 'Love'],
  ['question', '🤔', 'Question'],
]
const COMMENT_INTERVAL_MS = 5000  // simple rate limit: one comment per 5 s

export const feedbackComponent = {
  init() {
    this.section = document.getElementById('feedback')
    this.bar = document.getElementById('reactionBar')
    this.summary = document.getElementById('reactionSummary')
    this.list = document.getElementById('commentList')
    this.form = document.getElementById('commentForm')
    this.input = document.getElementById('commentInput')
    this.entry = null
    this.channel = null
    this.reactions = new Map()  // user id → kind
    this.comments = new Map()   // comment id → row
    this.lastComment = 0

    this.buttons = new Map(REACTIONS.map(([kind, emoji, name]) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.title = name
      button.dataset.emoji = emoji
      button.addEventListener('click', () => this.react(kind))
      this.bar.append(button)
      return [kind, button]
    }))

    // 8th Wall's desktop controls listen for WASD on window; keep typing from moving the camera
    for (const type of ['keydown', 'keyup']) this.input.addEventListener(type, event => event.stopPropagation())
    this.form.addEventListener('submit', (event) => {
      event.preventDefault()
      this.sendComment()
    })
  },

  // Shows the feedback of a published object, or hides the section for a private one
  show(entry) {
    if (entry.row.layer !== 'common') {
      this.hide()
      return
    }
    // Reopening the same object (e.g. after its owner edits it) keeps what is loaded
    if (!this.entry || this.entry.row.id !== entry.row.id) {
      this.hide()
      this.entry = entry
      this.load(entry.row.id).catch(err => toast(`Could not load feedback: ${err.message}`))
    }
    this.section.hidden = false
  },

  hide() {
    this.section.hidden = true
    this.entry = null
    if (this.channel) account.db.removeChannel(this.channel)
    this.channel = null
    this.reactions.clear()
    this.comments.clear()
    this.render()
  },

  async load(objectId) {
    const {db} = account
    const forObject = {schema: 'public', filter: `object_id=eq.${objectId}`}
    // Subscribe first, so nothing between the query and the subscription is missed. Delete
    // events can't be filtered, so those are checked here: reactions carry their object id,
    // comments are matched by id.
    const channel = db.channel(`feedback-${objectId}`)
      .on('postgres_changes', {...forObject, event: 'INSERT', table: 'reactions'}, ({new: row}) => this.setReaction(row.user_id, row.kind))
      .on('postgres_changes', {...forObject, event: 'UPDATE', table: 'reactions'}, ({new: row}) => this.setReaction(row.user_id, row.kind))
      .on('postgres_changes', {schema: 'public', event: 'DELETE', table: 'reactions'}, ({old}) => {
        if (old.object_id === objectId) this.setReaction(old.user_id, null)
      })
      .on('postgres_changes', {...forObject, event: 'INSERT', table: 'comments'}, ({new: row}) => this.addComment(row))
      .on('postgres_changes', {schema: 'public', event: 'DELETE', table: 'comments'}, ({old}) => this.removeComment(old.id))
      .subscribe()
    this.channel = channel

    const [reactions, comments] = await Promise.all([
      db.from('reactions').select('user_id, kind').eq('object_id', objectId),
      db.from('comments').select().eq('object_id', objectId).order('created_at'),
    ])
    if (this.channel !== channel) return  // the panel moved on while loading
    if (reactions.error) throw reactions.error
    if (comments.error) throw comments.error
    reactions.data.forEach(({user_id: userId, kind}) => this.reactions.set(userId, kind))
    comments.data.forEach(row => this.comments.set(row.id, row))
    this.render()
  },

  // Tapping your reaction again removes it; tapping another one switches to it
  async react(kind) {
    const {db, userId} = account
    const objectId = this.entry.row.id
    const previous = this.reactions.get(userId) ?? null
    const next = previous === kind ? null : kind
    this.setReaction(userId, next)  // show it right away; undone below if saving fails

    const {error} = next
      ? await db.from('reactions').upsert({object_id: objectId, user_id: userId, kind: next})
      : await db.from('reactions').delete().eq('object_id', objectId).eq('user_id', userId)
    if (error) {
      if (this.entry && this.entry.row.id === objectId) this.setReaction(userId, previous)
      toast(`Could not react: ${error.message}`)
    }
  },

  setReaction(userId, kind) {
    if (kind) this.reactions.set(userId, kind)
    else this.reactions.delete(userId)
    this.renderReactions()
  },

  async sendComment() {
    const body = this.input.value.trim()
    if (!body) return
    const now = Date.now()
    if (now - this.lastComment < COMMENT_INTERVAL_MS) {
      toast('Wait a few seconds before commenting again')
      return
    }
    this.lastComment = now
    const {data, error} = await account.db.from('comments')
      .insert({object_id: this.entry.row.id, body}).select().single()
    if (error) {
      toast(`Could not comment: ${error.message}`)
      return
    }
    this.input.value = ''
    this.addComment(data)
  },

  async deleteComment(id) {
    const {error} = await account.db.from('comments').delete().eq('id', id)
    if (error) toast(`Could not delete: ${error.message}`)
    else this.removeComment(id)
  },

  // Our own comment arrives both from the insert and from the live update; the map keeps one
  addComment(row) {
    this.comments.set(row.id, row)
    this.renderComments()
    this.list.scrollTop = this.list.scrollHeight
  },

  removeComment(id) {
    if (this.comments.delete(id)) this.renderComments()
  },

  render() {
    this.renderReactions()
    this.renderComments()
  },

  renderReactions() {
    const counts = Object.fromEntries(REACTIONS.map(([kind]) => [kind, 0]))
    this.reactions.forEach((kind) => { counts[kind]++ })
    const mine = this.reactions.get(account.userId)
    this.buttons.forEach((button, kind) => {
      button.textContent = `${button.dataset.emoji} ${counts[kind]}`
      button.setAttribute('aria-pressed', kind === mine)
    })

    // "12 people reacted · 75% positive": like and love against dislike
    const total = this.reactions.size
    const rated = counts.like + counts.love + counts.dislike
    const people = total === 1 ? '1 person reacted' : `${total} people reacted`
    this.summary.textContent = !total ? 'No reactions yet'
      : rated ? `${people} · ${Math.round(100 * (counts.like + counts.love) / rated)}% positive`
        : people
  },

  // Oldest first. All user text goes in with textContent, never as HTML.
  renderComments() {
    const ownsProposal = this.entry && this.entry.row.owner_id === account.userId
    const rows = [...this.comments.values()].sort((a, b) => a.created_at.localeCompare(b.created_at))
    this.list.replaceChildren(...rows.map((row) => {
      const item = document.createElement('li')
      const author = document.createElement('strong')
      const mine = row.author_id === account.userId
      author.textContent = mine ? 'You' : '…'
      if (!mine) usernameOf(row.author_id).then((name) => { author.textContent = name })
      const time = document.createElement('span')
      time.textContent = ` · ${timeAgo(row.created_at)}`
      const body = document.createElement('p')
      body.textContent = row.body
      item.append(author, time, body)

      if (mine || ownsProposal) {
        const remove = document.createElement('button')
        remove.type = 'button'
        remove.textContent = 'Delete'
        remove.addEventListener('click', () => this.deleteComment(row.id))
        item.append(remove)
      }
      return item
    }))
  },
}
