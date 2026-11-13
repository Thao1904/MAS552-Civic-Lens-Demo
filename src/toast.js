// A short message near the top of the screen that fades out on its own
const SHOW_MS = 3000

let timer = null

export const toast = (text) => {
  const el = document.getElementById('toast')
  el.textContent = text
  el.classList.add('shown')
  clearTimeout(timer)
  timer = setTimeout(() => el.classList.remove('shown'), SHOW_MS)
}
