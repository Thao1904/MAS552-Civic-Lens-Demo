// The walk map and ground heights of the Kendall Square model, baked by model/build-web.mjs:
//   assets/city/city.json  the grid, the boundary, ground heights (5 m grid) and the start point
//   assets/city/walk.png   one pixel per grid cell: black walkable, white building, grey outside
//                          the boundary (rows north to south, columns west to east)
// Positions are in the model's frame: meters, x = east, z = south.

export const WALKABLE = 0
export const BUILDING = 1
export const OUTSIDE = 2

const loadImage = src => new Promise((resolve, reject) => {
  const image = new Image()
  image.onload = () => resolve(image)
  image.onerror = () => reject(new Error(`Could not load ${src}`))
  image.src = src
})

export class City {
  constructor(meta, cells) {
    Object.assign(this, meta)
    this.cells = cells
    this.heightCm = meta.heights.cm
  }

  // WALKABLE, BUILDING or OUTSIDE for the cell under a point
  cellAt(x, z) {
    const {x0, z0, cell, cols, rows} = this.grid
    const c = Math.floor((x - x0) / cell)
    const r = Math.floor((z - z0) / cell)
    if (c < 0 || r < 0 || c >= cols || r >= rows) return OUTSIDE
    return this.cells[r * cols + c]
  }

  // Whether a body of this radius can stand here: its centre and 8 points around it are walkable
  canStand(x, z, radius) {
    if (this.cellAt(x, z) !== WALKABLE) return false
    for (let i = 0; i < 8; i++) {
      const a = i * Math.PI / 4
      if (this.cellAt(x + Math.cos(a) * radius, z + Math.sin(a) * radius) !== WALKABLE) return false
    }
    return true
  }

  // What stops a body of this radius here: BUILDING, OUTSIDE, or WALKABLE if nothing does
  blockerAt(x, z, radius) {
    let blocker = WALKABLE
    for (let i = -1; i < 8; i++) {
      const a = i * Math.PI / 4
      const cell = i < 0 ? this.cellAt(x, z) : this.cellAt(x + Math.cos(a) * radius, z + Math.sin(a) * radius)
      if (cell === OUTSIDE) return OUTSIDE
      if (cell === BUILDING) blocker = BUILDING
    }
    return blocker
  }

  // Ground height (meters above sea level), bilinear on the 5 m grid
  groundY(x, z) {
    const {x0, z0, step, cols, rows} = this.heights
    const fx = Math.min(cols - 1.001, Math.max(0, (x - x0) / step))
    const fz = Math.min(rows - 1.001, Math.max(0, (z - z0) / step))
    const c = Math.floor(fx)
    const r = Math.floor(fz)
    const tx = fx - c
    const tz = fz - r
    const h = (cc, rr) => this.heightCm[rr * cols + cc]
    const top = h(c, r) * (1 - tx) + h(c + 1, r) * tx
    const bottom = h(c, r + 1) * (1 - tx) + h(c + 1, r + 1) * tx
    return (top * (1 - tz) + bottom * tz) / 100
  }

  // The nearest point where a body of this radius can stand, searching outward in rings
  nearestStandable(x, z, radius, maxDistance = 200) {
    if (this.canStand(x, z, radius)) return {x, z}
    const step = this.grid.cell
    for (let d = step; d <= maxDistance; d += step) {
      const count = Math.ceil((2 * Math.PI * d) / step)
      for (let i = 0; i < count; i++) {
        const a = (i / count) * 2 * Math.PI
        const px = x + Math.cos(a) * d
        const pz = z + Math.sin(a) * d
        if (this.canStand(px, pz, radius)) return {x: px, z: pz}
      }
    }
    return null
  }
}

export const loadCity = async (base = 'assets/city/') => {
  const [meta, image] = await Promise.all([
    fetch(`${base}city.json`).then((response) => {
      if (!response.ok) throw new Error(`Could not load ${base}city.json`)
      return response.json()
    }),
    loadImage(`${base}walk.png`),
  ])
  const {cols, rows} = meta.grid
  const canvas = document.createElement('canvas')
  canvas.width = cols
  canvas.height = rows
  const context = canvas.getContext('2d', {willReadFrequently: true})
  context.drawImage(image, 0, 0)
  const pixels = context.getImageData(0, 0, cols, rows).data
  const cells = new Uint8Array(cols * rows)
  for (let i = 0; i < cells.length; i++) {
    const v = pixels[i * 4]
    cells[i] = v < 64 ? WALKABLE : v > 192 ? BUILDING : OUTSIDE
  }
  return new City(meta, cells)
}
