// Text prompt overlay: sends the user's description to the backend and makes the returned
// model the current tap-place "brush". It hides while a building's edit bar or a street item's
// replace bar is open, which have their own text boxes (building-edits.js, street-items.js).

import {api} from './api'

const POLL_INTERVAL_MS = 2000
const STATUS_MS = 5000  // a status message shows under the prompt this long, then fades
const JOB_TIMEOUT_MS = 5 * 60 * 1000  // generation usually takes one to two minutes

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// Turns a description into a ready model: from the library, or generated with text-to-3D
// (polled until done, reporting progress through onStatus). Resolves with {modelUrl, upright:
// {x, y, z}, height, label, title, attribution}. Also used to replace street furniture and trees
// (street-items.js).
export const findModel = async (prompt, onStatus = () => {}) => {
  onStatus(`Finding "${prompt}"…`)
  const body = await api('/api/resolve', {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({prompt}),
  })
  const modelUrl = body.modelUrl ?? await waitForJob(body.jobId, body.title, onStatus)
  const [x, y, z] = body.uprightRotation
  return {
    modelUrl,
    upright: {x, y, z},
    height: body.heightM,
    label: body.label,
    title: body.title,
    attribution: body.attribution,
  }
}

// Polls a text-to-3D job and returns the finished model's URL
const waitForJob = async (jobId, title, onStatus) => {
  const deadline = Date.now() + JOB_TIMEOUT_MS
  while (Date.now() < deadline) {
    const job = await api(`/api/jobs/${jobId}`)
    if (job.status === 'success') return job.modelUrl
    if (job.status === 'failed') throw new Error(job.error)
    onStatus(`Generating "${title}"… ${job.progress}%`)
    await sleep(POLL_INTERVAL_MS)
  }
  throw new Error('Generation timed out. Please try again.')
}

export const promptUiComponent = {
  init() {
    const form = document.getElementById('promptForm')
    this.input = document.getElementById('promptInput')
    this.button = form.querySelector('button')
    this.status = document.getElementById('status')
    // Any message put in the status line (from here, tap-place or shared-objects) shows briefly
    // under the prompt; a new one restarts the timer
    let fade = null
    new MutationObserver(() => {
      clearTimeout(fade)
      this.status.classList.toggle('shown', Boolean(this.status.textContent))
      fade = setTimeout(() => this.status.classList.remove('shown'), STATUS_MS)
    }).observe(this.status, {childList: true, characterData: true, subtree: true})
    this.credit = document.getElementById('credit')

    // city-nav walks on WASD/arrow keys on window. Keep typing in the text box from moving the
    // camera.
    for (const type of ['keydown', 'keyup']) {
      this.input.addEventListener(type, event => event.stopPropagation())
    }

    form.addEventListener('submit', (event) => {
      event.preventDefault()
      this.resolve(this.input.value.trim())
    })

    this.el.addEventListener('building-edit', ({detail: {target}}) => {
      form.hidden = Boolean(target)
    })

    // The form starts hidden while the city loads; its placeholder says what to do
    this.el.addEventListener('city-ready', () => {
      form.hidden = false
    }, {once: true})
  },

  async resolve(prompt) {
    if (!prompt) return
    this.button.disabled = true
    try {
      const model = await findModel(prompt, (text) => { this.status.textContent = text })
      this.el.setAttribute('tap-place', {
        modelUrl: model.modelUrl,
        upright: model.upright,
        height: model.height,
        prompt,
        label: model.label,
        attribution: model.attribution,
      })
      this.status.textContent = `${model.title} ready. Tap the ground to place it.`
      // CC-BY models require visible credit
      this.credit.textContent = model.attribution
    } catch (err) {
      this.status.textContent = err.message
    } finally {
      this.button.disabled = false
    }
  },
}
