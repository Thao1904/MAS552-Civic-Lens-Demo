// The site plan in 3D city mode: a small north-up map (top right) centered on where you are,
// with your heading and the objects you can see (blue: proposals, white: your private ones).
// Tapping it opens the whole plan; tapping a spot there takes you to it (city-nav goTo).
// The plan image (assets/city/siteplan.jpg) is on the same grid as the walk map.

const MINI_SPAN_M = 200        // meters across the small map
const REDRAW_MS = 100
const COLORS = {you: '#ff5a4f', common: '#5ac8fa', private: '#ffffff'}

export const sitePlanComponent = {
  init() {
    this.mini = document.getElementById('miniMap')
    this.sheet = document.getElementById('sitePlanSheet')
    this.full = document.getElementById('sitePlanCanvas')
    this.image = null
    this.city = null
    this.nextDraw = 0
    this.fullView = null  // how the whole plan is laid out on the full canvas

    this.el.addEventListener('city-ready', ({detail}) => {
      this.city = detail.city
      const image = new Image()
      image.onload = () => {
        this.image = image
        this.mini.hidden = false
      }
      image.src = 'assets/city/siteplan.jpg'
    })

    this.mini.addEventListener('click', () => this.open())
    document.getElementById('closeSitePlan').addEventListener('click', () => this.close())
    this.full.addEventListener('click', (event) => {
      if (!this.fullView) return
      const rect = this.full.getBoundingClientRect()
      const {left, top, scale} = this.fullView
      const {x0, z0, cell} = this.city.grid
      const x = x0 + ((event.clientX - rect.left - left) / scale) * cell
      const z = z0 + ((event.clientY - rect.top - top) / scale) * cell
      this.close()
      this.el.components['city-nav'].goTo(x, z)
    })
    window.addEventListener('resize', () => { if (!this.sheet.hidden) this.drawFull() })
  },

  // Sizes a canvas's backing store to its CSS size on this screen
  fit(canvas) {
    const ratio = window.devicePixelRatio || 1
    const width = Math.round(canvas.clientWidth * ratio)
    const height = Math.round(canvas.clientHeight * ratio)
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
    const context = canvas.getContext('2d')
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    return {context, width: canvas.clientWidth, height: canvas.clientHeight}
  },

  tick(time) {
    if (!this.image || this.mini.hidden || time < this.nextDraw) return
    this.nextDraw = time + REDRAW_MS
    this.drawMini()
    if (!this.sheet.hidden) this.drawFull()
  },

  drawMini() {
    const {context, width, height} = this.fit(this.mini)
    const {cell} = this.city.grid
    const state = this.el.components['city-nav'].state()
    // Plan pixels per screen pixel, then the source rectangle centered on you
    const scale = width / (MINI_SPAN_M / cell)
    const [cx, cy] = this.toPlan(state.x, state.z)
    context.fillStyle = '#3a3f44'
    context.fillRect(0, 0, width, height)
    context.drawImage(this.image, cx - width / 2 / scale, cy - height / 2 / scale, width / scale, height / scale,
      0, 0, width, height)
    const place = (x, z) => {
      const [px, py] = this.toPlan(x, z)
      return [(px - cx) * scale + width / 2, (py - cy) * scale + height / 2]
    }
    this.drawObjects(context, place, 3)
    this.drawYou(context, width / 2, height / 2, state.yaw, 7)
  },

  open() {
    this.sheet.hidden = false
    this.drawFull()
  },

  close() {
    this.sheet.hidden = true
  },

  drawFull() {
    const {context, width, height} = this.fit(this.full)
    const {cols, rows} = this.city.grid
    const scale = Math.min(width / cols, height / rows)
    const left = (width - cols * scale) / 2
    const top = (height - rows * scale) / 2
    this.fullView = {left, top, scale}
    context.clearRect(0, 0, width, height)
    context.drawImage(this.image, left, top, cols * scale, rows * scale)
    const place = (x, z) => {
      const [px, py] = this.toPlan(x, z)
      return [left + px * scale, top + py * scale]
    }
    this.drawObjects(context, place, 4)
    const state = this.el.components['city-nav'].state()
    this.drawYou(context, ...place(state.x, state.z), state.yaw, 9)
  },

  // Plan image pixel for a site position
  toPlan(x, z) {
    const {x0, z0, cell} = this.city.grid
    return [(x - x0) / cell, (z - z0) / cell]
  },

  // Dots for the placed objects this user can see
  drawObjects(context, place, radius) {
    const objects = this.el.components['shared-objects'].objects
    for (const {row, el, loaded} of objects.values()) {
      if (!loaded || !el.object3D.visible) continue
      const [px, py] = place(row.pos_x, row.pos_z)
      context.beginPath()
      context.arc(px, py, radius, 0, 2 * Math.PI)
      context.fillStyle = row.layer === 'common' ? COLORS.common : COLORS.private
      context.fill()
      context.lineWidth = 1
      context.strokeStyle = 'rgba(0, 0, 0, 0.6)'
      context.stroke()
    }
  },

  // An arrow pointing where you look. Forward is -z turned by yaw; the plan has north (-z) up.
  drawYou(context, px, py, yaw, size) {
    context.save()
    context.translate(px, py)
    context.rotate(-yaw)
    context.beginPath()
    context.moveTo(0, -size * 1.4)
    context.lineTo(size, size)
    context.lineTo(0, size * 0.4)
    context.lineTo(-size, size)
    context.closePath()
    context.fillStyle = COLORS.you
    context.fill()
    context.lineWidth = 1.5
    context.strokeStyle = 'white'
    context.stroke()
    context.restore()
  },
}
