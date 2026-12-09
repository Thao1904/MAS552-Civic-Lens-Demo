// app.js is the main entry point. It registers the A-Frame components before the scene in
// index.html starts, signs the user in, then adds the scene.

import './index.css'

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
import {aiSynthesisComponent} from './ai-synthesis'
import {lotBarComponent} from './lot-bar'
import {highlightComponent} from './highlight'
import {buildingEditsComponent} from './building-edits'
import {streetItemsComponent} from './street-items'
import {proposalBubbleComponent} from './proposal-bubble'
import {circleNotesComponent} from './circle-notes'
import {cityNavComponent} from './city/city-nav'
import {cityTreesComponent} from './city/city-trees'
import {sitePlanComponent} from './city/site-plan'
import {logIn} from './account'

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
AFRAME.registerComponent('ai-synthesis', aiSynthesisComponent)
AFRAME.registerComponent('lot-bar', lotBarComponent)
AFRAME.registerComponent('highlight', highlightComponent)
AFRAME.registerComponent('building-edits', buildingEditsComponent)
AFRAME.registerComponent('street-items', streetItemsComponent)
AFRAME.registerComponent('proposal-bubble', proposalBubbleComponent)
AFRAME.registerComponent('circle-notes', circleNotesComponent)
AFRAME.registerComponent('city-nav', cityNavComponent)
AFRAME.registerComponent('city-trees', cityTreesComponent)
AFRAME.registerComponent('site-plan', sitePlanComponent)

// Sign in first (entry screen or saved session), then start the scene. The bundle runs before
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
