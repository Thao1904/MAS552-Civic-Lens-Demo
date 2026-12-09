// AI ranking and synthesis of proposals, as plain functions (no scene, no database), so the
// Proposals list's "AI pick" sort and the AI synthesis panel (ai-synthesis.js) score the same way.
//
// This is a rule-based stand-in for a model: it scores each proposal from its likes, how fast it
// is drawing reactions, how new it is and how well it is argued, then groups the proposals for one
// place by theme and merges the strongest themes into one recommended plan. A real model (e.g.
// Claude through the backend) could replace synthesize() later and keep the same output shape.
//
// A proposal here is an "idea": {id, label, reason, author, simulated, theme, likes, dislikes,
// comments: [{who, text}], commentCount, publishedAt (ms), x, z, entry (real ones only)}. In an
// open lot the ideas are plans instead: one person's whole build of the lot, with the same fields
// plus elements: [{id, label, theme, x, z, shape (simulated) or entry (real)}].

const DAY_MS = 864e5

// Score weights: support .40, momentum .25, freshness .10, reasons .25
export const WEIGHTS = {support: 0.4, momentum: 0.25, freshness: 0.1, reasons: 0.25}

export const THEMES = {
  green: {name: 'Green space', color: '#5dffa0',
    words: /\bparks?\b|green|\btrees?\b|garden|lawn|grass|plant|flower|shade|picnic|playground|nature/},
  homes: {name: 'Homes', color: '#ff6ad5',
    words: /\bhomes?\b|housing|apartment|residential|affordable|dorm|flats?\b|live|living/},
  gather: {name: 'Places to gather', color: '#ffe66b',
    words: /market|plaza|stage|seat|bench|caf[eé]|kiosk|food|event|music|art|pavilion|table|square|community/},
  mobility: {name: 'Getting around', color: '#6bd8ff',
    words: /bike|bicycle|parking|\bbus\b|\bcars?\b|scooter|\blane\b|crosswalk|street|traffic|transit|charging/},
  buildings: {name: 'Building changes', color: '#a98bff', words: null},
  other: {name: 'Other ideas', color: '#c9d3e6', words: null},
}

// Which theme a proposal belongs to, from its words; a change to an existing building is its own
export const themeOf = ({label = '', reason = '', prompt = '', kind, target} = {}) => {
  const text = `${label} ${prompt} ${reason}`.toLowerCase()
  for (const [id, theme] of Object.entries(THEMES)) {
    if (theme.words && theme.words.test(text)) return id
  }
  if (kind === 'edit' && target && !target.startsWith('item:')) return 'buildings'
  return 'other'
}

// Words that usually mean a comment argues against an idea
const AGAINST = /\b(no|not|don'?t|won'?t|too (tall|big|high|loud|much|many|close)|worr(y|ied)|concern|loud|noisy|block|blocks|traffic|expensive|unsafe|instead|against|lose|losing|rather)\b/i
export const isObjection = text => AGAINST.test(text)

const clamp01 = v => Math.min(1, Math.max(0, v))

// Scores a list of ideas 0–100 against each other. Returns a Map id → {score, parts, top}, where
// top names the factor that lifted the idea most ("support", "momentum", ...).
export const scoreIdeas = (ideas, now = Date.now()) => {
  const net = idea => idea.likes - 0.5 * idea.dislikes
  const pace = (idea) => {
    const days = Math.max(1, (now - idea.publishedAt) / DAY_MS)
    return (idea.likes + idea.dislikes + idea.commentCount) / days
  }
  const maxNet = Math.max(1, ...ideas.map(net))
  const maxPace = Math.max(0.01, ...ideas.map(pace))
  const scores = new Map()
  for (const idea of ideas) {
    const days = Math.max(0, (now - idea.publishedAt) / DAY_MS)
    const parts = {
      support: clamp01(net(idea) / maxNet),
      momentum: clamp01(pace(idea) / maxPace),
      freshness: Math.exp(-days / 7),
      reasons: (idea.reason ? 0.4 : 0) + 0.6 * Math.min(idea.commentCount, 5) / 5,
    }
    const weighted = Object.entries(WEIGHTS).map(([k, w]) => [k, w * parts[k]])
    const total = weighted.reduce((sum, [, v]) => sum + v, 0)
    const top = weighted.sort((a, b) => b[1] - a[1])[0][0]
    scores.set(idea.id, {score: Math.round(100 * total), parts, top})
  }
  return scores
}

// Why an idea ranks where it does, in a few words
export const FACTOR_TEXT = {
  support: 'most support',
  momentum: 'drawing reactions fast',
  freshness: 'new',
  reasons: 'well argued',
}

// Pairs of themes that sit well side by side on one site, and pairs that need a third option
const pairKey = (a, b) => [a, b].sort().join('|')
const COMBINE = new Set([pairKey('green', 'gather'), pairKey('gather', 'mobility'), pairKey('green', 'mobility')])
const THIRD = {
  'green|homes': (a, b) => `${a.best.label} in the middle, low-rise ${b.best.label.toLowerCase()} on the edge`,
  'gather|homes': (a, b) => `${b.best.label} with a ground-floor ${a.best.label.toLowerCase()}`,
}

// Merges the ideas for one place into one recommended plan.
// Returns {mode: 'pick' | 'combine' | 'third' | 'none', title, why, support, people, themes,
// included: [idea ids], objection: {who, text} | null, ranked: [ideas, best first]}
export const synthesize = (ideas, now = Date.now()) => {
  if (!ideas.length) {
    return {mode: 'none', title: 'No ideas yet', why: 'Be the first to propose something here.',
      support: 0, people: 0, themes: [], included: [], objection: null, ranked: []}
  }
  const scores = scoreIdeas(ideas, now)
  const ranked = [...ideas].sort((a, b) => scores.get(b.id).score - scores.get(a.id).score)
  // An idea's weight: its net likes (at least a little), lifted by its score
  const weight = idea => Math.max(0.2, idea.likes - 0.5 * idea.dislikes + 1) * (0.5 + scores.get(idea.id).score / 200)
  const total = ideas.reduce((sum, idea) => sum + weight(idea), 0)

  const groups = new Map()
  for (const idea of ranked) {
    if (!groups.has(idea.theme)) groups.set(idea.theme, {id: idea.theme, ...THEMES[idea.theme], ideas: [], weight: 0})
    const group = groups.get(idea.theme)
    group.ideas.push(idea)
    group.weight += weight(idea)
  }
  const themes = [...groups.values()]
    .map(group => ({...group, share: group.weight / total, best: group.ideas[0],
      people: new Set(group.ideas.map(idea => idea.author)).size}))
    .sort((a, b) => b.share - a.share)

  const [top, second] = themes
  let mode = 'pick'
  let title = top.best.label
  let included = [top]
  if (second && top.share < 0.6 && second.share >= 0.2) {
    const key = pairKey(top.id, second.id)
    if (COMBINE.has(key)) {
      mode = 'combine'
      title = `${top.best.label} + ${second.best.label}`
      included = [top, second]
    } else if (THIRD[key]) {
      mode = 'third'
      const [a, b] = [top, second].sort((x, y) => x.id.localeCompare(y.id))
      title = THIRD[key](a, b)
      included = [top, second]
    }
  }
  for (const theme of themes) theme.included = included.includes(theme)
  const includedIdeas = included.flatMap(theme => theme.ideas)

  // The strongest objection among the comments on what went in, so the plan can answer it
  let objection = null
  for (const idea of includedIdeas) {
    const against = idea.comments.find(comment => isObjection(comment.text))
    if (against) {
      objection = {...against, on: idea.label}
      break
    }
  }

  const support = Math.round(100 * included.reduce((sum, theme) => sum + theme.share, 0))
  const people = new Set(ideas.flatMap(idea => [idea.author, ...idea.comments.map(c => c.who)])).size
    + ideas.reduce((sum, idea) => sum + idea.likes, 0)
  const why = {
    pick: ideas.length === 1
      ? 'Only one idea here so far.'
      : `${top.name} leads with ${Math.round(100 * top.share)}% of the support.`,
    combine: `${top.name} and ${second && second.name.toLowerCase()} both have real support and fit side by side.`,
    third: `${top.name} and ${second && second.name.toLowerCase()} pull different ways, so this blends them.`,
  }[mode]

  return {mode, title, why, support, people, themes, objection, scores,
    included: includedIdeas.map(idea => idea.id), ranked}
}

// The theme most of a plan's elements share (ties go to the first element's)
export const dominantTheme = (elements) => {
  const counts = new Map()
  for (const element of elements) counts.set(element.theme, (counts.get(element.theme) || 0) + 1)
  let best = elements[0] ? elements[0].theme : 'other'
  for (const [theme, count] of counts) if (count > counts.get(best)) best = theme
  return best
}

// Gathers the real proposals each person published in an open lot into that person's plan for
// it: one whole build of the lot, voted on and ranked as one. The earliest published element is
// the plan's anchor: its label and reason name the plan, and votes on the plan are saved on it.
// Ideas here also carry ownerId and voters (a Map user id → reaction kind); me is the user's id.
export const plansFromIdeas = (lot, ideas, me) => {
  const byOwner = new Map()
  for (const idea of ideas) {
    if (!byOwner.has(idea.ownerId)) byOwner.set(idea.ownerId, [])
    byOwner.get(idea.ownerId).push(idea)
  }
  return [...byOwner.values()].map((list) => {
    list.sort((a, b) => a.publishedAt - b.publishedAt)
    const [anchor] = list
    // Each person counts once on a plan: their vote on the anchor, else on any other element
    const votes = new Map()
    for (const idea of list) {
      for (const [user, kind] of idea.voters || []) if (!votes.has(user)) votes.set(user, kind)
    }
    const kinds = [...votes.values()]
    const likes = kinds.filter(kind => kind === 'like' || kind === 'love').length
    const elements = list.map(idea => ({id: idea.id, label: idea.label, theme: idea.theme,
      x: idea.x, z: idea.z, entry: idea.entry}))
    return {
      id: `plan-${lot.id}-${anchor.ownerId}`,
      plan: true,
      label: anchor.label,
      reason: anchor.reason || (list.find(idea => idea.reason) || {}).reason || '',
      author: anchor.author,
      ownerId: anchor.ownerId,
      simulated: false,
      theme: dominantTheme(elements),
      likes,
      dislikes: kinds.filter(kind => kind === 'dislike').length,
      realLikes: likes,
      comments: list.flatMap(idea => idea.comments),
      publishedAt: Math.max(...list.map(idea => idea.publishedAt)),
      x: lot.x,
      z: lot.z,
      anchorId: anchor.id,
      anchor: anchor.entry,
      myVote: (anchor.voters && anchor.voters.get(me)) || null,
      elements,
    }
  })
}

// Groups ideas into places: first the open lots (ideas within a lot's radius), then the rest in
// clusters of ideas within `gap` meters of each other
export const groupIntoPlaces = (ideas, lots, gap = 35) => {
  const places = lots.map(lot => ({...lot, ideas: []}))
  const loose = []
  for (const idea of ideas) {
    const lot = places.find(place => Math.hypot(idea.x - place.x, idea.z - place.z) <= place.radius)
    if (lot) lot.ideas.push(idea)
    else loose.push(idea)
  }
  const clusters = []
  for (const idea of loose) {
    const near = clusters.find(c => c.ideas.some(other => Math.hypot(idea.x - other.x, idea.z - other.z) <= gap))
    if (near) near.ideas.push(idea)
    else clusters.push({ideas: [idea]})
  }
  for (const cluster of clusters) {
    const n = cluster.ideas.length
    cluster.x = cluster.ideas.reduce((sum, idea) => sum + idea.x, 0) / n
    cluster.z = cluster.ideas.reduce((sum, idea) => sum + idea.z, 0) / n
    cluster.radius = Math.max(8, ...cluster.ideas.map(idea => Math.hypot(idea.x - cluster.x, idea.z - cluster.z) + 4))
    cluster.id = `cluster-${cluster.ideas.map(idea => idea.id).sort()[0]}`
    cluster.name = n === 1 ? `Around the ${cluster.ideas[0].label}` : `Around the ${cluster.ideas[0].label} (${n} ideas)`
    cluster.lot = false
  }
  // Busiest clusters first, after the lots
  clusters.sort((a, b) => b.ideas.length - a.ideas.length)
  return [...places.map(place => ({...place, lot: true})), ...clusters]
}
