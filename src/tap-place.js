// Places a new object with the current "brush" model wherever the ground is tapped. While an
// object is selected, tapping the ground deselects it instead. Placement waits until the city
// has loaded; the object is saved and shown by the shared-objects component.
// The brush (model URL, upright rotation, real-world height, prompt, label, credit) is set by
// prompt-ui.
//
// A drag (looking around) is not a tap, the ground behind a building can't be tapped through
// it, and nothing goes outside the site boundary.

import {OUTSIDE} from './city/city-data'

export const tapPlaceComponent = {
  schema: {
    modelUrl: {default: ''},
    upright: {type: 'vec3'},  // rotation in degrees that stands the model upright
    height: {default: 1},     // target height of the placed model, in meters
    prompt: {default: ''},
    label: {default: ''},     // short name shown to others once published, e.g. "bench"
    attribution: {default: ''},
  },

  init() {
    const status = document.getElementById('status')
    const frame = document.getElementById('siteFrame').object3D

    document.getElementById('ground').addEventListener('click', (event) => {
      const {gumball, 'shared-objects': objects, 'city-nav': nav} = this.el.components
      if (nav.wasDrag || !nav.ready) return
      if (gumball.target) {
        gumball.select(null)
        return
      }
      if (!this.data.modelUrl) {
        status.textContent = 'Describe an object first'
        return
      }
      const {point} = event.detail.intersection
      if (this.behindBuilding(point)) {
        status.textContent = 'Tap the ground in front of the buildings'
        return
      }
      if (nav.city.cellAt(point.x, point.z) === OUTSIDE) {
        status.textContent = 'That spot is outside the site'
        return
      }
      // The raycaster gives the tap's location in world space; convert it to site meters
      const position = frame.worldToLocal(point.clone())
      objects.create(position, this.data).catch((err) => {
        status.textContent = `Could not place it: ${err.message}`
      })
    })
  },

  // Whether a building stands between the camera and a tapped ground point. The cursor only
  // tests the ground and placed objects (testing every building on each pointer move is slow),
  // so check the buildings once, on the tap.
  behindBuilding(point) {
    const buildings = document.getElementById('cityBuildings').object3D
    const origin = this.el.camera.getWorldPosition(new THREE.Vector3())
    const direction = point.clone().sub(origin)
    const distance = direction.length()
    const raycaster = new THREE.Raycaster(origin, direction.normalize(), 0, distance - 0.05)
    return raycaster.intersectObject(buildings, true).length > 0
  },
}
