// Simulated voices: made-up neighbours who propose whole plans for the open lots, like and
// comment, so the AI ranking and synthesis have something to work with before many real people
// have used the demo.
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

// The plans simulated neighbours propose for an open lot. Each plan is one whole build of the
// lot: several elements placed together. Positions are offsets from the lot's centre, as
// fractions of its radius; themes match ai-ranking.js; shape is the element's size (meters);
// kind picks its 3D model (plan-models.js).
const KINDS = {
  'Playground': 'playground', 'Shade tree': 'tree', 'Benches': 'benches', 'Café kiosk': 'kiosk',
  'Market stall': 'stall', 'Food truck bay': 'foodtruck', 'Picnic tables': 'picnic',
  '4-storey homes': 'homes', 'Corner shop': 'shop', 'Courtyard trees': 'trees', 'Bike racks': 'bikeracks',
  'Covered bike parking': 'bikeshelter', 'Bus shelter': 'busshelter', 'Scooter bay': 'scooters',
  'Planters': 'planters', 'Lawn': 'lawn', 'Small stage': 'stage',
}
const box = (label, theme, w, h, d, at) => ({label, theme, kind: KINDS[label], shape: {w, h, d}, at})
const LOT_PLANS = [
  {author: 'priya', title: 'Family park with a café', theme: 'green', likes: 14, dislikes: 1, hours: 30,
    reason: 'Kids here have nowhere to play within walking distance.',
    comments: [
      {who: 'li', text: 'Yes, and keep the big trees for shade.'},
      {who: 'omar', text: 'Lunch breaks would be so much better with this.'},
    ],
    elements: [
      box('Playground', 'green', 10, 0.6, 8, [-0.3, -0.15]),
      box('Shade tree', 'green', 5, 7, 5, [0.25, -0.5]),
      box('Shade tree', 'green', 5, 7, 5, [-0.55, 0.4]),
      box('Benches', 'gather', 6, 0.9, 1.6, [0.15, 0.12]),
      box('Café kiosk', 'gather', 4, 3, 4, [0.5, 0.35]),
    ]},
  {author: 'sam', title: 'Weekend market square', theme: 'gather', likes: 9, dislikes: 2, hours: 50,
    reason: 'Local makers and food trucks would bring people on weekends.',
    comments: [
      {who: 'rosa', text: 'Only if it is cleaned up after, not every weekend.'},
      {who: 'kenji', text: 'Would go every Saturday.'},
    ],
    elements: [
      box('Market stall', 'gather', 4, 3, 3, [-0.45, -0.3]),
      box('Market stall', 'gather', 4, 3, 3, [-0.1, -0.3]),
      box('Market stall', 'gather', 4, 3, 3, [0.25, -0.3]),
      box('Food truck bay', 'gather', 8, 3.2, 3, [0.35, 0.3]),
      box('Picnic tables', 'gather', 6, 0.8, 4, [-0.3, 0.3]),
    ]},
  {author: 'maya', title: 'Homes over shops', theme: 'homes', likes: 6, dislikes: 5, hours: 72,
    reason: 'We need housing near the station more than anything, not more parking.',
    comments: [
      {who: 'dev', text: 'Too tall, it would block the afternoon sun on the street.'},
      {who: 'noor', text: 'Affordable units, please.'},
    ],
    elements: [
      box('4-storey homes', 'homes', 16, 14, 10, [-0.3, 0.3]),
      box('Corner shop', 'gather', 6, 4, 5, [0.35, 0.35]),
      box('Courtyard trees', 'green', 6, 6, 6, [0.25, -0.35]),
      box('Bike racks', 'mobility', 5, 1.2, 1.5, [-0.4, -0.4]),
    ]},
  {author: 'kenji', title: 'Station mobility hub', theme: 'mobility', likes: 4, dislikes: 1, hours: 12,
    reason: 'Bikes are chained to every railing around the station.',
    comments: [{who: 'tomás', text: 'Put it at the edge, by the street.'}],
    elements: [
      box('Covered bike parking', 'mobility', 10, 2.8, 4, [-0.35, -0.35]),
      box('Bus shelter', 'mobility', 6, 2.8, 2, [0.4, -0.2]),
      box('Scooter bay', 'mobility', 5, 1, 2.5, [0.35, 0.3]),
      box('Planters', 'green', 8, 1, 1.5, [-0.3, 0.35]),
    ]},
  {author: 'jonas', title: 'Shady green with a small stage', theme: 'green', likes: 8, dislikes: 0, hours: 6,
    reason: 'This lot bakes in summer, and there is nowhere for music.',
    comments: [{who: 'ana', text: 'Benches facing the sun for winter too.'}],
    elements: [
      box('Lawn', 'green', 14, 0.3, 10, [0, 0.1]),
      box('Shade tree', 'green', 5, 8, 5, [-0.5, -0.3]),
      box('Shade tree', 'green', 5, 8, 5, [0.5, -0.3]),
      box('Small stage', 'gather', 7, 1.2, 5, [0, -0.5]),
    ]},
]

// The simulated plans for one open lot (with {id, x, z, radius} in the model's frame), as plans
// for ai-ranking.js: each has its elements, placed in the lot
export const simulatedLotPlans = (lot, now = Date.now()) => LOT_PLANS.map((plan, i) => {
  const id = `sim-${lot.id}-${i}`
  return {
    id,
    plan: true,
    label: plan.title,
    reason: plan.reason,
    author: plan.author,
    simulated: true,
    theme: plan.theme,
    likes: plan.likes,
    dislikes: plan.dislikes,
    comments: plan.comments,
    commentCount: plan.comments.length,
    publishedAt: now - plan.hours * HOUR_MS,
    x: lot.x,
    z: lot.z,
    elements: plan.elements.map((element, j) => ({
      id: `${id}-${j}`,
      label: element.label,
      theme: element.theme,
      kind: element.kind,
      shape: element.shape,
      x: lot.x + element.at[0] * lot.radius,
      z: lot.z + element.at[1] * lot.radius,
    })),
  }
})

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
