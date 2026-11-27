// Places a popup (the proposal bubble or an object's info box) over a point in the scene, with
// its tail pointing down at it. Called every frame while the popup is open.

export const placePopup = (popup, point, scene) => {
  const projected = point.clone().project(scene.camera)
  const rect = scene.canvas.getBoundingClientRect()
  const behind = projected.z > 1
  const x = rect.left + (projected.x + 1) / 2 * rect.width
  const y = rect.top + (1 - projected.y) / 2 * rect.height
  const width = popup.offsetWidth
  const height = popup.offsetHeight
  const left = Math.min(Math.max(8, x - width / 2), window.innerWidth - width - 8)
  const top = Math.min(Math.max(8, y - height - 16), window.innerHeight - height - 8)
  popup.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`
  // The tail points at the place, when it's below the popup and on screen
  const tail = Math.min(Math.max(16, x - left), width - 16)
  popup.style.setProperty('--tail', `${Math.round(tail)}px`)
  popup.classList.toggle('no-tail', behind || y < top + height)
}
