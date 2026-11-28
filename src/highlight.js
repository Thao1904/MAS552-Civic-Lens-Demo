// A pulsing ring on the ground around one object, so it's clear which object the info panel or
// the proposals list is talking about. Lives in the site frame, so sizes are in meters.

const COLOR = '#4ea8ff'
const MARGIN_M = 0.15     // ring distance from the object's widest point
const MIN_RADIUS_M = 0.4
const PULSE_MS = 400      // period of the pulse, divided by 2π

export const highlightComponent = {
  init() {
    const geometry = new THREE.RingGeometry(0.92, 1, 64)
    geometry.rotateX(-Math.PI / 2)  // flat on the ground
    this.ring = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
      color: COLOR, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false,
    }))
    this.ring.visible = false
    this.frame = document.getElementById('siteFrame').object3D
    this.frame.add(this.ring)
    this.target = null
    this.radius = 1

    this.el.addEventListener('object-removed', ({detail}) => this.clear(detail.entry))
  },

  // Rings an object, sized to its footprint in site meters
  show(entry) {
    // A circled note's own white loop already marks it
    if (entry.row.kind === 'note') {
      this.clear()
      return
    }
    const box = new THREE.Box3().setFromObject(entry.el.object3D)
    const scale = this.frame.getWorldScale(new THREE.Vector3()).x
    const size = box.isEmpty() ? new THREE.Vector3() : box.getSize(new THREE.Vector3()).divideScalar(scale)
    this.radius = Math.max(MIN_RADIUS_M, Math.max(size.x, size.z) / 2 + MARGIN_M)
    this.target = entry.el
  },

  // Removes the ring, or only if it is on this entry
  clear(entry) {
    if (entry && entry.el !== this.target) return
    this.target = null
    this.ring.visible = false
  },

  tick(time) {
    if (!this.target) return
    const {position, visible} = this.target.object3D
    this.ring.visible = visible
    this.ring.position.set(position.x, position.y + 0.01, position.z)  // just above the ground
    this.ring.scale.setScalar(this.radius * (1 + 0.06 * Math.sin(time / PULSE_MS)))
  },
}
