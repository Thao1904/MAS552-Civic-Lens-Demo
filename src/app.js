// Copyright (c) 2022 8th Wall, Inc.
//
// app.js is the main entry point for your 8th Wall app. Code here will execute after head.html
// is loaded, and before body.html is loaded.

import './index.css'

// Register custom A-Frame components in app.js before the scene in body.html has loaded.
import {tapPlaceComponent} from './tap-place'
import {promptUiComponent} from './prompt-ui'
import {gumballComponent} from './gumball'
import {sharedObjectsComponent} from './shared-objects'
import {feedbackComponent} from './feedback'
import {objectMenuComponent} from './object-menu'
import {publishSheetComponent} from './publish-sheet'
import {notificationsComponent} from './notifications'
import {activityFeedComponent} from './activity-feed'
import {proposalsListComponent} from './proposals-list'
import {highlightComponent} from './highlight'
import {siteAnchorComponent} from './site-anchor'
import {siteDebugComponent} from './site-debug'
import {SITE} from './config/site'
import {logIn} from './account'
import softmindTarget from '../image-targets/softmind.json'

AFRAME.registerComponent('tap-place', tapPlaceComponent)
AFRAME.registerComponent('prompt-ui', promptUiComponent)
AFRAME.registerComponent('gumball', gumballComponent)
AFRAME.registerComponent('shared-objects', sharedObjectsComponent)
AFRAME.registerComponent('feedback', feedbackComponent)
AFRAME.registerComponent('object-menu', objectMenuComponent)
AFRAME.registerComponent('publish-sheet', publishSheetComponent)
AFRAME.registerComponent('notifications', notificationsComponent)
AFRAME.registerComponent('activity-feed', activityFeedComponent)
AFRAME.registerComponent('proposals-list', proposalsListComponent)
AFRAME.registerComponent('highlight', highlightComponent)
AFRAME.registerComponent('site-anchor', siteAnchorComponent)
AFRAME.registerComponent('site-debug', siteDebugComponent)

// Register the SoftMind logo as an image target once the engine has loaded. World tracking stays
// on alongside it. Phones and tablets only: with an image target registered, 8th Wall replaces
// the desktop 3D view with a "continue on your phone" page.
if (SITE.scansTarget) {
  const onxrloaded = () => {
    XR8.XrController.configure({imageTargetData: [softmindTarget]})
  }
  window.XR8 ? onxrloaded() : window.addEventListener('xrloaded', onxrloaded)
}

// Sign in first (entry screen or saved session), then start the AR scene. The bundle runs before
// the page body is parsed, so wait for it.
const start = async () => {
  try {
    await logIn()
  } catch (err) {
    document.getElementById('entryScreen').hidden = false
    document.getElementById('entryMessage').textContent = `Could not sign in: ${err.message}`
    return
  }
  const template = document.getElementById('sceneTemplate')
  document.body.appendChild(template.content.cloneNode(true))
}
document.readyState === 'loading' ? document.addEventListener('DOMContentLoaded', start) : start()
