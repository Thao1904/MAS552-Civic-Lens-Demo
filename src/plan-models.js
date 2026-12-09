// Simple 3D models for the parts of the simulated plans in the open lots (simulated-voices.js):
// a playground, trees, benches, a kiosk, market stalls and so on, built from a few boxes and
// cylinders so they look like the thing they are, not like a box. Each model stands on its base
// at the origin, is about the size of the element's shape (meters) and faces south (+z).
//
// buildPlanModel(kind, shape, accent) returns a THREE.Group. accent is the plan theme's colour,
// used for awnings, roofs and trim, so a plan's parts read as one build.

const materials = new Map()
const mat = (color) => {
  if (!materials.has(color)) materials.set(color, new THREE.MeshLambertMaterial({color}))
  return materials.get(color)
}

const WOOD = '#9a6b43'
const DARK = '#3b3f46'
const METAL = '#8c939c'
const WALL = '#e8e1d6'
const GLASS = '#9fc3d6'
const GRASS = '#6fa95a'
const LEAF = '#4f8f3e'
const TRUNK = '#6b4a2f'

// A box w × h × d standing on y = y0, centred on x, z
const box = (w, h, d, color, x = 0, y0 = 0, z = 0) => {
  const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat(color))
  mesh.position.set(x, y0 + h / 2, z)
  return mesh
}

// An upright cylinder of this radius and height standing on y = y0
const post = (r, h, color, x = 0, y0 = 0, z = 0, sides = 8) => {
  const mesh = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, sides), mat(color))
  mesh.position.set(x, y0 + h / 2, z)
  return mesh
}

// A tree about h meters tall with a crown about w meters wide
const tree = (w, h, x = 0, z = 0) => {
  const group = new THREE.Group()
  const trunkH = h * 0.4
  group.add(post(Math.max(0.15, w * 0.05), trunkH, TRUNK, 0, 0, 0))
  const crown = new THREE.Mesh(new THREE.IcosahedronGeometry(w / 2, 1), mat(LEAF))
  crown.scale.set(1, (h - trunkH) / w, 1)
  crown.position.y = trunkH + (h - trunkH) / 2
  group.add(crown)
  group.position.set(x, 0, z)
  return group
}

// A bench 1.8 m long facing south
const bench = (x, z, rotY = 0) => {
  const group = new THREE.Group()
  group.add(box(1.8, 0.08, 0.45, WOOD, 0, 0.42, 0))
  group.add(box(1.8, 0.4, 0.06, WOOD, 0, 0.5, -0.22))
  group.add(box(0.08, 0.42, 0.4, DARK, -0.8, 0, 0), box(0.08, 0.42, 0.4, DARK, 0.8, 0, 0))
  group.position.set(x, 0, z)
  group.rotation.y = rotY
  return group
}

// A roof of four posts and a slab
const canopy = (w, h, d, roofColor, postColor = METAL) => {
  const group = new THREE.Group()
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) group.add(post(0.06, h - 0.15, postColor, sx * (w / 2 - 0.1), 0, sz * (d / 2 - 0.1)))
  }
  group.add(box(w, 0.15, d, roofColor, 0, h - 0.15, 0))
  return group
}

const BUILDERS = {
  playground({w, d}, accent) {
    const group = new THREE.Group()
    group.add(box(w, 0.05, d, '#c9a46b'))                          // sand
    // Climbing frame with a slide
    group.add(canopy(2.4, 2.6, 2.4, accent, accent))
    group.children.at(-1).position.set(-w / 4, 0, 0)
    group.add(box(2.4, 0.1, 2.4, WOOD, -w / 4, 1.2, 0))
    const slide = box(0.8, 0.08, 3.2, '#e0b040', -w / 4 + 1.7, 0.6, 0)
    slide.rotation.x = 0
    slide.rotation.z = 0.45
    group.add(slide)
    // Swings
    const swing = new THREE.Group()
    swing.add(post(0.06, 2.4, METAL, -1.2, 0, 0), post(0.06, 2.4, METAL, 1.2, 0, 0), box(2.6, 0.1, 0.1, METAL, 0, 2.35, 0))
    swing.add(box(0.5, 0.05, 0.25, DARK, -0.5, 0.5, 0), box(0.5, 0.05, 0.25, DARK, 0.5, 0.5, 0))
    swing.position.set(w / 4, 0, -d / 5)
    group.add(swing)
    // Seesaw
    group.add(box(3, 0.1, 0.3, accent, w / 4, 0.4, d / 4), post(0.12, 0.35, DARK, w / 4, 0, d / 4))
    return group
  },
  tree: ({w, h}) => tree(w, h),
  trees({w, h, d}) {
    const group = new THREE.Group()
    group.add(tree(w * 0.55, h, -w / 4, -d / 4), tree(w * 0.5, h * 0.85, w / 4, -d / 6), tree(w * 0.5, h * 0.9, 0, d / 4))
    return group
  },
  benches({w}) {
    const group = new THREE.Group()
    const n = Math.max(2, Math.round(w / 2.4))
    for (let i = 0; i < n; i++) group.add(bench(-w / 2 + 1 + i * ((w - 2) / Math.max(1, n - 1)), 0))
    return group
  },
  kiosk({w, h, d}, accent) {
    const group = new THREE.Group()
    group.add(box(w * 0.85, h * 0.75, d * 0.85, WALL))
    group.add(box(w * 0.6, h * 0.3, 0.05, GLASS, 0, h * 0.3, d * 0.43))          // window
    group.add(box(w, 0.2, d, accent, 0, h * 0.75, 0))                              // roof
    const awning = box(w * 0.9, 0.06, 1.2, accent, 0, h * 0.62, d / 2 + 0.4)
    awning.rotation.x = 0.25
    group.add(awning)
    group.add(bench(-w * 0.2, d / 2 + 1.6), bench(w * 0.35, d / 2 + 1.6))
    return group
  },
  stall({w, h, d}, accent) {
    const group = new THREE.Group()
    group.add(box(w * 0.9, 0.9, d * 0.5, WOOD, 0, 0, d * 0.15))                    // counter
    group.add(canopy(w, h, d, accent, WOOD))
    // Goods on the counter
    for (const x of [-w * 0.3, 0, w * 0.3]) group.add(box(0.5, 0.3, 0.4, ['#d9534f', '#f0ad4e', '#5cb85c'][Math.round((x / w + 0.3) / 0.3)], x, 0.9, d * 0.15))
    return group
  },
  foodtruck({w, h, d}, accent) {
    const group = new THREE.Group()
    const truckW = Math.min(w * 0.6, 6)
    group.add(box(truckW, h * 0.75, d * 0.75, '#f2f2f2', 0, 0.5, 0))
    group.add(box(truckW * 0.25, h * 0.45, d * 0.7, accent, truckW / 2 + truckW * 0.12, 0.5, 0))  // cab
    group.add(box(truckW * 0.5, h * 0.25, 0.05, DARK, -truckW * 0.1, 0.5 + h * 0.3, d * 0.38))   // hatch
    for (const x of [-truckW * 0.32, truckW * 0.38]) {
      for (const z of [-d * 0.3, d * 0.3]) {
        const wheel = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.3, 12), mat(DARK))
        wheel.rotation.x = Math.PI / 2
        wheel.position.set(x, 0.4, z)
        group.add(wheel)
      }
    }
    return group
  },
  picnic({w, d}) {
    const group = new THREE.Group()
    for (const [x, z] of [[-w / 4, -d / 4], [w / 4, -d / 4], [-w / 4, d / 4], [w / 4, d / 4]]) {
      group.add(box(1.8, 0.06, 0.8, WOOD, x, 0.74, z), box(1.8, 0.05, 0.3, WOOD, x, 0.44, z - 0.6),
        box(1.8, 0.05, 0.3, WOOD, x, 0.44, z + 0.6), box(0.1, 0.74, 0.6, DARK, x - 0.7, 0, z), box(0.1, 0.74, 0.6, DARK, x + 0.7, 0, z))
    }
    return group
  },
  homes({w, h, d}, accent) {
    const group = new THREE.Group()
    const floors = Math.max(2, Math.round(h / 3.4))
    const floorH = h / floors
    group.add(box(w, floorH, d, '#d8cbb8'))                                       // shops below
    group.add(box(w * 0.9, floorH * 0.6, 0.05, GLASS, 0, 0.3, d / 2 + 0.01))
    group.add(box(w, h - floorH, d, '#c97b5a', 0, floorH, 0))                    // homes above
    for (let f = 1; f < floors; f++) {
      for (let i = 0; i < Math.floor(w / 2.6); i++) {
        const x = -w / 2 + 1.3 + i * 2.6
        group.add(box(1.2, floorH * 0.5, 0.05, GLASS, x, f * floorH + floorH * 0.25, d / 2 + 0.01))
        group.add(box(1.2, floorH * 0.5, 0.05, GLASS, x, f * floorH + floorH * 0.25, -d / 2 - 0.01))
      }
      group.add(box(w + 0.3, 0.12, d + 0.3, '#efe8dc', 0, f * floorH - 0.06, 0))  // floor lines
    }
    group.add(box(w + 0.4, 0.4, d + 0.4, accent, 0, h, 0))                        // roof edge
    return group
  },
  shop({w, h, d}, accent) {
    const group = new THREE.Group()
    group.add(box(w, h, d, WALL))
    group.add(box(w * 0.8, h * 0.5, 0.05, GLASS, 0, 0.3, d / 2 + 0.01))
    const awning = box(w * 0.9, 0.06, 1.4, accent, 0, h * 0.75, d / 2 + 0.6)
    awning.rotation.x = 0.3
    group.add(awning, box(w + 0.2, 0.3, d + 0.2, accent, 0, h, 0))
    return group
  },
  bikeracks({w, d}) {
    const group = new THREE.Group()
    const n = Math.max(2, Math.round(w / 0.9))
    for (let i = 0; i < n; i++) {
      const hoop = new THREE.Mesh(new THREE.TorusGeometry(0.4, 0.04, 6, 12, Math.PI), mat(METAL))
      hoop.position.set(-w / 2 + 0.5 + i * ((w - 1) / Math.max(1, n - 1)), 0, 0)
      group.add(hoop)
    }
    group.add(box(w, 0.05, d, '#b9b2a6'))
    return group
  },
  bikeshelter({w, h, d}, accent) {
    const group = BUILDERS.bikeracks({w: w * 0.9, d: d * 0.6})
    group.add(canopy(w, h, d, accent))
    return group
  },
  busshelter({w, h, d}, accent) {
    const group = new THREE.Group()
    group.add(canopy(w, h, d, accent))
    group.add(box(w, h * 0.75, 0.05, GLASS, 0, 0.1, -d / 2 + 0.1))                // glass back
    group.add(bench(0, -d / 2 + 0.6))
    group.add(post(0.05, h + 0.4, METAL, w / 2 + 0.4, 0, d / 2), box(0.6, 0.6, 0.05, accent, w / 2 + 0.4, h, d / 2))  // sign
    return group
  },
  scooters({w, d}, accent) {
    const group = new THREE.Group()
    group.add(box(w, 0.05, d, '#b9b2a6'))
    const n = Math.max(3, Math.round(w / 0.8))
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + 0.5 + i * ((w - 1) / Math.max(1, n - 1))
      group.add(box(0.15, 0.1, 1, DARK, x, 0.08, 0), post(0.03, 1, accent, x, 0.1, -0.45))
    }
    return group
  },
  planters({w, d}) {
    const group = new THREE.Group()
    const n = Math.max(2, Math.round(w / 2.5))
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + 1 + i * ((w - 2) / Math.max(1, n - 1))
      group.add(box(1.8, 0.6, d, '#a89f92', x, 0, 0), box(1.6, 0.4, d * 0.8, LEAF, x, 0.55, 0))
    }
    return group
  },
  lawn({w, d}) {
    const group = new THREE.Group()
    group.add(box(w, 0.08, d, GRASS))
    group.add(bench(-w / 3, d / 2 + 0.6), bench(w / 3, d / 2 + 0.6))
    return group
  },
  stage({w, h, d}, accent) {
    const group = new THREE.Group()
    group.add(box(w, h * 0.7, d, WOOD))
    group.add(canopy(w, h * 0.7 + 3.2, d, accent))
    group.add(box(1, 1.4, 0.8, DARK, -w / 2 + 0.6, h * 0.7, -d / 2 + 0.5), box(1, 1.4, 0.8, DARK, w / 2 - 0.6, h * 0.7, -d / 2 + 0.5))  // speakers
    return group
  },
}

export const buildPlanModel = (kind, shape, accent) => {
  const builder = BUILDERS[kind]
  if (builder) return builder(shape, accent)
  // Unknown kind: a plain block of the right size, in the plan's colour
  const group = new THREE.Group()
  group.add(box(shape.w, shape.h, shape.d, accent))
  return group
}
