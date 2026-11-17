// Notifications for proposers (supabase/notifications.sql): the bell (top right) counts unread
// ones, including those from while the user was away, and a toast announces new ones live.
// Opening the list marks them read; tapping one flies to that proposal and opens its info panel.
// Only comments on proposals at this site count (the AR demo, on the demo1.0 branch, used
// another site in the same database).

import {account, usernameOf} from './account'
import {timeAgo} from './time-ago'
import {toast} from './toast'
import {SITE} from './config/site'

const LIST_SIZE = 20

export const notificationsComponent = {
  init() {
    this.bell = document.getElementById('bellButton')
    this.count = document.getElementById('bellCount')
    this.sheet = document.getElementById('notificationSheet')
    this.list = document.getElementById('notificationList')
    this.items = []  // newest first: notification rows, plus `label` when the query joins it

    this.bell.addEventListener('click', () => this.openList())
    document.getElementById('closeNotifications').addEventListener('click', () => {
      this.sheet.hidden = true
    })

    this.load().catch(err => toast(`Could not load notifications: ${err.message}`))
  },

  async load() {
    const {db, userId} = account
    // Subscribe first, so nothing between the query and the subscription is missed
    db.channel(`notifications-${userId}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'notifications', filter: `recipient_id=eq.${userId}`,
      }, ({new: row}) => this.receive(row))
      .subscribe()

    // The inner join drops notifications whose object is at another site
    const {data, error} = await db.from('notifications')
      .select('*, objects!inner(label, prompt, site_id)')
      .eq('objects.site_id', SITE.siteId)
      .order('created_at', {ascending: false})
      .limit(LIST_SIZE)
    if (error) throw error
    this.items = data.map(({objects, ...row}) => ({...row, label: objects && (objects.label || objects.prompt)}))
    this.bell.hidden = false
    this.render()
  },

  async receive(row) {
    if (this.items.some(item => item.id === row.id)) return
    // Live rows don't say which site their object is at
    const {data} = await account.db.from('objects').select('site_id').eq('id', row.object_id).maybeSingle()
    if (!data || data.site_id !== SITE.siteId) return
    this.items = [row, ...this.items].slice(0, LIST_SIZE)
    this.render()
    toast(await this.describe(row))
  },

  // "maria commented on your bench: “Could it face the…”"
  async describe(row) {
    const actor = row.actor_id ? await usernameOf(row.actor_id) : 'Someone'
    const label = row.label || this.labelOf(row.object_id) || 'proposal'
    return `${actor} commented on your ${label}: “${row.preview}”`
  },

  // Live rows have no joined label; the object is the user's own, so it is loaded in the scene
  labelOf(objectId) {
    const entry = this.el.components['shared-objects'].objects.get(objectId)
    return entry && (entry.row.label || entry.row.prompt)
  },

  // Shows the list and marks everything in it read (unread ones stay highlighted until it closes)
  async openList() {
    this.renderList()
    this.sheet.hidden = false
    const unread = this.items.filter(item => !item.read_at)
    if (!unread.length) return
    const readAt = new Date().toISOString()
    const {error} = await account.db.from('notifications')
      .update({read_at: readAt}).in('id', unread.map(item => item.id))
    if (error) {
      toast(`Could not mark read: ${error.message}`)
      return
    }
    unread.forEach((item) => { item.read_at = readAt })
    this.render()
  },

  render() {
    const unread = this.items.filter(item => !item.read_at).length
    this.count.textContent = unread
    this.count.hidden = !unread
    this.bell.setAttribute('aria-label', `Notifications, ${unread} unread`)
  },

  renderList() {
    if (!this.items.length) {
      const empty = document.createElement('li')
      empty.textContent = 'Nothing yet. Comments on your proposals show up here.'
      this.list.replaceChildren(empty)
      return
    }
    // All user text goes in with textContent, never as HTML
    this.list.replaceChildren(...this.items.map((item) => {
      const li = document.createElement('li')
      li.classList.toggle('unread', !item.read_at)
      const text = document.createElement('p')
      this.describe(item).then((description) => { text.textContent = description })
      const time = document.createElement('span')
      time.textContent = timeAgo(item.created_at)
      li.append(text, time)
      li.addEventListener('click', () => this.openProposal(item.object_id))
      return li
    }))
  },

  openProposal(objectId) {
    // Objects load once the city has loaded
    if (!this.el.components['city-nav'].ready) {
      toast('Kendall Square is still loading')
      return
    }
    const entry = this.el.components['shared-objects'].objects.get(objectId)
    if (!entry) {
      toast('That proposal no longer exists')
      return
    }
    this.sheet.hidden = true
    this.el.components['city-nav'].flyTo(entry)
    this.el.components['object-menu'].open(entry)
  },
}
