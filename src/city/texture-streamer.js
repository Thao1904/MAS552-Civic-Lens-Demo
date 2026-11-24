// Sharper buildings near you: every building's texture is loaded at half size with the model
// (buildings.glb); the buildings close to the camera get their full-size source texture
// (assets/city/textures/, listed in textures.json), and give it back when you move away.
//
// - Nearest first, within NEAR_M of the camera (measured to the building's bounding sphere, so a
//   big building counts as near when any part of it is). A loaded texture is kept until the
//   building is beyond FAR_M, so walking along a boundary doesn't flip it back and forth.
// - At most BUDGET_MP megapixels of full-size textures at once (phones keep textures at ~5 bytes
//   per pixel with mipmaps): when a nearer building needs room, the farthest one gives it back.
// - The camera position used is where the camera is going, so flying somewhere starts loading
//   the destination's textures straight away.
// - Decoded images are freed once on the GPU, and full-size textures are disposed when given
//   back, so memory stays within the budget.

const NEAR_M = 160
const FAR_M = 230
const BUDGET_MP = 24
const MAX_LOADING = 3
const CHECK_MS = 400

export class TextureStreamer {
  constructor(buildings, renderer, manifest, base = 'assets/city/') {
    this.anisotropy = renderer.capabilities.getMaxAnisotropy()
    this.base = base
    this.entries = []
    this.loading = 0
    this.loadedMP = 0
    this.nextCheck = 0

    buildings.updateMatrixWorld(true)
    buildings.traverse((node) => {
      const material = node.isMesh && node.material
      const full = material && manifest[material.name]
      // Materials whose texture was a single colour have none (the build made it a plain colour)
      if (!full || !material.map) return
      node.geometry.computeBoundingSphere()
      const sphere = node.geometry.boundingSphere.clone().applyMatrix4(node.matrixWorld)
      this.entries.push({
        material,
        low: material.map,
        high: null,
        state: 'low',  // 'low', 'loading' or 'high'
        url: base + full.file,
        mp: (full.width * full.height) / 1e6,
        sphere,
        distance: Infinity,
      })
    })
  }

  // Called every frame with where the camera is (or is going); checks a few times a second
  update(position, now = performance.now()) {
    if (now < this.nextCheck) return
    this.nextCheck = now + CHECK_MS

    for (const entry of this.entries) {
      entry.distance = Math.max(0, position.distanceTo(entry.sphere.center) - entry.sphere.radius)
    }

    // Give back what is now far away
    for (const entry of this.entries) {
      if (entry.state === 'high' && entry.distance > FAR_M) this.release(entry)
    }

    // Load the nearest buildings that still have their half-size texture, making room by giving
    // back loaded ones that are farther away
    const wanted = this.entries
      .filter(entry => entry.state === 'low' && entry.distance < NEAR_M)
      .sort((a, b) => a.distance - b.distance)
    for (const entry of wanted) {
      if (this.loading >= MAX_LOADING) break
      if (!this.makeRoom(entry)) break
      this.load(entry)
    }
  }

  // Frees budget for an entry by releasing loaded textures farther away than it; false if the
  // budget can't fit it
  makeRoom(entry) {
    const loaded = this.entries
      .filter(other => other.state === 'high' && other.distance > entry.distance)
      .sort((a, b) => b.distance - a.distance)
    while (this.loadedMP + entry.mp > BUDGET_MP && loaded.length) this.release(loaded.shift())
    return this.loadedMP + entry.mp <= BUDGET_MP
  }

  async load(entry) {
    entry.state = 'loading'
    this.loading++
    this.loadedMP += entry.mp  // counted from the start, so parallel loads respect the budget
    try {
      const response = await fetch(entry.url)
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      // glTF textures are not flipped: decode as stored, like three.js's GLTFLoader does
      const bitmap = await createImageBitmap(await response.blob(),
        {imageOrientation: 'none', premultiplyAlpha: 'none', colorSpaceConversion: 'none'})
      // Given back (or the budget changed) while it was loading
      if (entry.state !== 'loading') {
        bitmap.close()
        return
      }
      const texture = new THREE.Texture(bitmap)
      const {low} = entry
      texture.flipY = false
      texture.colorSpace = low.colorSpace
      texture.wrapS = low.wrapS
      texture.wrapT = low.wrapT
      texture.magFilter = low.magFilter
      texture.minFilter = low.minFilter
      texture.anisotropy = this.anisotropy
      texture.channel = low.channel
      texture.onUpdate = () => {
        bitmap.close()  // on the GPU now: free the decoded copy
        texture.onUpdate = null
      }
      texture.needsUpdate = true
      entry.high = texture
      entry.state = 'high'
      entry.material.map = texture
    } catch (err) {
      // Keep the half-size texture; try again on a later pass
      console.warn(`Could not load ${entry.url}: ${err.message}`)
      if (entry.state === 'loading') {
        entry.state = 'low'
        this.loadedMP -= entry.mp
      }
    } finally {
      this.loading--
    }
  }

  release(entry) {
    if (entry.state === 'high') {
      entry.material.map = entry.low
      entry.high.dispose()
      entry.high = null
    }
    if (entry.state !== 'low') this.loadedMP -= entry.mp
    entry.state = 'low'
  }

  // For checking: how many buildings have their full-size texture, and the megapixels in use
  stats() {
    const count = state => this.entries.filter(entry => entry.state === state).length
    return {high: count('high'), loading: count('loading'), low: count('low'), loadedMP: +this.loadedMP.toFixed(1)}
  }
}
