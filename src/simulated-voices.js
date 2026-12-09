// Simulated voices: made-up neighbours who propose, like and comment, so the AI ranking and
// synthesis have something to work with before many real people have used the demo.
//
// Nothing here is saved to Supabase: each phone builds the same simulated answers from the same
// seeds (an open lot's id, a proposal's id), and they are always marked "simulated". Turning
// them off (the switch in the AI synthesis panel, remembered on this device) leaves only real
// proposals, reactions and comments.

const STORAGE_KEY = 'civicLens.simulatedVoices'
const HOUR_MS = 36e5

export const simulatedOn = () => {
  try {
    return localStorage.getItem(STORAGE_KEY) !== 'off'
  } catch {
    return true
  }
}

export const setSimulatedOn = (on) => {
  try {
    localStorage.setItem(STORAGE_KEY, on ? 'on' : 'off')
  } catch {
    // Private browsing: the switch still works until the page reloads
  }
}

// A small seeded random generator, so every phone makes the same answers
const hash = (text) => {
  let h = 2166136261
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619)
  return h >>> 0
}
const seeded = (seed) => {
  let s = hash(seed) || 1
  return () => {
    s ^= s << 13
    s ^= s >>> 17
    s ^= s << 5
    return (s >>> 0) / 4294967296
  }
}

const PEOPLE = ['maya', 'sam', 'priya', 'jonas', 'li', 'ana', 'omar', 'kenji', 'rosa', 'dev', 'noor', 'tomás']

// The ideas simulated neighbours propose for an open lot. Positions are offsets from the lot's
// centre, as fractions of its radius; theme matches ai-ranking.js; shape draws its outline.
const LOT_IDEAS = [
  {author: 'priya', label: 'Playground park', theme: 'green', likes: 14, dislikes: 1, hours: 30,
    reason: 'Kids here have nowhere to play within walking distance.',
    shape: {w: 12, h: 0.4, d: 10}, at: [-0.35, -0.2],
    comments: [
      {who: 'li', text: 'Yes, and keep the big trees for shade.'},
      {who: 'omar', text: 'Lunch breaks would be so much better with this.'},
    ]},
  {author: 'jonas', label: 'Shade trees and benches', theme: 'green', likes: 8, dislikes: 0, hours: 6,
    reason: 'The plaza bakes in summer.',
    shape: {w: 8, h: 6, d: 8}, at: [0.1, -0.45],
    comments: [{who: 'ana', text: 'Benches facing the sun for winter too.'}]},
  {author: 'sam', label: 'Weekend market', theme: 'gather', likes: 9, dislikes: 2, hours: 50,
    reason: 'Local makers and food trucks would bring people on weekends.',
    shape: {w: 10, h: 3, d: 6}, at: [0.4, 0.15],
    comments: [
      {who: 'rosa', text: 'Only if it is cleaned up after, not every weekend.'},
      {who: 'kenji', text: 'Would go every Saturday.'},
    ]},
  {author: 'maya', label: '4-storey homes', theme: 'homes', likes: 6, dislikes: 5, hours: 72,
    reason: 'We need housing near the station more than anything.',
    shape: {w: 10, h: 14, d: 8}, at: [-0.4, 0.4],
    comments: [
      {who: 'dev', text: 'Too tall, it would block the afternoon sun on the plaza.'},
      {who: 'noor', text: 'Affordable units, please.'},
    ]},
  {author: 'kenji', label: 'Covered bike parking', theme: 'mobility', likes: 4, dislikes: 1, hours: 12,
    reason: 'Bikes are chained to every railing around the station.',
    shape: {w: 6, h: 2.6, d: 3}, at: [0.45, -0.4],
    comments: [{who: 'tomás', text: 'Put it at the edge, not in the middle of the plaza.'}]},
  {author: 'ana', label: 'Café kiosk', theme: 'gather', likes: 5, dislikes: 1, hours: 2,
    reason: 'Somewhere to get a coffee and sit.',
    shape: {w: 4, h: 3, d: 4}, at: [0.05, 0.35],
    comments: []},
]

// The simulated ideas for one open lot (with {x, z, radius} in the model's frame), as ideas for
// ai-ranking.js
export const simulatedLotIdeas = (lot, now = Date.now()) => LOT_IDEAS.map((idea, i) => ({
  id: `sim-${lot.id}-${i}`,
  label: idea.label,
  reason: idea.reason,
  author: idea.author,
  simulated: true,
  theme: idea.theme,
  likes: idea.likes,
  dislikes: idea.dislikes,
  comments: idea.comments,
  commentCount: idea.comments.length,
  publishedAt: now - idea.hours * HOUR_MS,
  x: lot.x + idea.at[0] * lot.radius,
  z: lot.z + idea.at[1] * lot.radius,
  shape: idea.shape,
}))

// What simulated neighbours say about a real proposal, by theme
const SAY = {
  green: ['More green here would help a lot.', 'Love this, the area needs shade.', 'Who would look after it?'],
  homes: ['We need more homes near transit.', 'Too tall for this street, I worry about shadows.', 'Only if some are affordable.'],
  gather: ['This would bring people out at lunch.', 'Nice, somewhere to sit finally.', 'Worried it gets noisy at night.'],
  mobility: ['Yes, safer for bikes.', 'This would block the sidewalk.', 'Good idea near the station.'],
  buildings: ['That colour fits the street.', 'Not sure about the height.', 'Much better than the blank wall.'],
  other: ['Interesting idea.', 'Not sure this fits here.', 'I would use this.'],
}

// Simulated likes, dislikes and comments for a real proposal: a few of each, the same on every
// phone. Added on top of its real ones.
export const simulatedFeedback = (id, theme) => {
  const random = seeded(id)
  const likes = 1 + Math.floor(random() * 8)
  const dislikes = Math.floor(random() * 3)
  const count = Math.floor(random() * 3)
  const lines = SAY[theme] || SAY.other
  const comments = []
  for (let i = 0; i < count; i++) {
    comments.push({
      who: PEOPLE[Math.floor(random() * PEOPLE.length)],
      text: lines[Math.floor(random() * lines.length)],
      simulated: true,
    })
  }
  return {likes, dislikes, comments}
}
