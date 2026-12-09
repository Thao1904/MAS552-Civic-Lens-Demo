// Activity feed (supabase/activity.sql): a strip at the top left with the latest common-layer
// events, "maria proposed a bench". Tapping it expands the last 20; tapping an event there
// flies to that proposal and opens its info panel. Shown once the city has loaded, in the
// Common and Both views only.

import {account} from './account'
import {SITE} from './config/site'
import {timeAgo} from './time-ago'
import {toast} from './toast'

const FEED_SIZE = 20
const COLLAPSED_SIZE = 3
const QUIET_MS = 8000  // collapsed, the feed fades away this long after its latest event

const VERBS = {
  // A circled note's label is "note on the bench": "maria left a note on the bench"
  publish: label => (/^note\b/.test(label) ? `left a ${label}`
    : `proposed ${/^[aeiou]/i.test(label) ? 'an' : 'a'} ${label}`),
  update: label => `updated the ${label}`,
  unpublish: label => `removed the ${label}`,
  comment: label => `commented on the ${label}`,
}

export const activityFeedComponent = {
  init() {
    this.feed = document.getElementById('activityFeed')
    this.list = this.feed.querySelector('ol')
    this.events = []  // oldest first
    this.expanded = false
    this.ready = false
    this.view = 'both'

    // Collapsed, a tap anywhere expands it; expanded, a tap on an event opens it
    this.feed.addEventListener('click', ({target}) => {
      const item = target.closest('li')
      if (!this.expanded) this.setExpanded(true)
      else if (item && item.dataset.objectId) this.openProposal(item.dataset.objectId)
      else this.setExpanded(false)
    })

    this.el.addEventListener('city-ready', () => {
      this.ready = true
      this.updateVisibility()
    }, {once: true})
    this.el.addEventListener('view-changed', ({detail}) => {
      this.view = detail.view
      this.updateVisibility()
    })

    this.load().catch((err) => { this.list.textContent = `Activity unavailable: ${err.message}` })
  },

  async load() {
    const {db} = account
    const site = SITE.siteId
    // Subscribe first, so nothing between the query and the subscription is missed
    db.channel(`activity-${site}`)
      .on('postgres_changes', {
        event: 'INSERT', schema: 'public', table: 'activity', filter: `site_id=eq.${site}`,
      }, ({new: row}) => this.add(row))
      .subscribe()

    const {data, error} = await db.from('activity').select()
      .eq('site_id', site).order('created_at', {ascending: false}).limit(FEED_SIZE)
    if (error) throw error
    data.reverse().forEach(row => this.add(row))
    this.render()  // also when there is nothing yet
  },

  add(row) {
    if (this.events.some(event => event.id === row.id)) return
    this.events = [...this.events, row].slice(-FEED_SIZE)
    this.render()
    this.wake()
  },

  // Shows the collapsed feed for a while, then lets it fade (the bell in the profile menu keeps
  // the history)
  wake() {
    this.feed.classList.remove('quiet')
    clearTimeout(this.quietTimer)
    this.quietTimer = setTimeout(() => {
      if (!this.expanded) this.feed.classList.add('quiet')
    }, QUIET_MS)
  },

  setExpanded(expanded) {
    this.expanded = expanded
    if (!expanded) this.wake()
    this.feed.classList.toggle('expanded', expanded)
    this.render()
  },

  updateVisibility() {
    this.feed.hidden = !(this.ready && this.view !== 'mine')
    if (this.feed.hidden) this.setExpanded(false)
  },

  // "You proposed a bench", or "maria commented on the bench · 5 minutes ago" when expanded.
  // All user text goes in with textContent, never as HTML.
  render() {
    const shown = this.expanded ? this.events : this.events.slice(-COLLAPSED_SIZE)
    if (!shown.length) {
      this.list.textContent = 'No activity yet'
      return
    }
    this.list.replaceChildren(...shown.map((event) => {
      const item = document.createElement('li')
      const actor = event.actor_id === account.userId ? 'You' : (event.actor_name || 'Someone')
      item.textContent = `${actor} ${VERBS[event.kind](event.label || 'object')}`
      if (this.expanded) {
        const time = document.createElement('span')
        time.textContent = ` · ${timeAgo(event.created_at)}`
        item.append(time)
        item.dataset.objectId = event.object_id
      }
      return item
    }))
    if (this.expanded) this.list.scrollTop = this.list.scrollHeight
  },

  // The object may have been removed or unpublished since; only open what still exists here
  openProposal(objectId) {
    const entry = this.el.components['shared-objects'].objects.get(objectId)
    this.setExpanded(false)
    if (!entry) {
      toast('That proposal is no longer shared')
      return
    }
    this.el.components['city-nav'].flyTo(entry)
    this.el.components['object-menu'].open(entry)
  },
}
