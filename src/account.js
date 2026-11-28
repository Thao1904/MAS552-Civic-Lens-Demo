// Accounts: a username with no password (a prototype decision), or a guest.
//
// Supabase needs an email and a password, so both are derived from the username: anyone who
// types a username signs in as that user. Each username is still its own Supabase user, so
// row-level security (owner-only edits, private objects) works as before. Guests are anonymous
// Supabase users with a random name; choosing a username later keeps the same user id, so their
// objects stay theirs. Sessions are kept in the browser, so a returning phone skips the entry
// screen. Profiles (supabase/accounts.sql) hold the names shown to others.

import {createClient} from '@supabase/supabase-js'

import {api, setTokenSource} from './api'
import {toast} from './toast'

const USERNAME = /^[A-Za-z0-9_-]{3,24}$/
const USERNAME_RULE = 'Usernames are 3–24 letters, numbers, _ or -'
const EMAIL_DOMAIN = 'users.civic-lens.example.com'
const GUEST_ANIMALS = ['Heron', 'Otter', 'Fox', 'Lynx', 'Wren', 'Badger', 'Finch', 'Hare', 'Owl', 'Seal']
const NAME_TAKEN = '23505'  // Postgres unique violation

// Usernames are case-insensitive, so the derived email and password are lowercase. The password
// is not a secret: it only satisfies Supabase.
const credentials = username => ({
  email: `${username.toLowerCase()}@${EMAIL_DOMAIN}`,
  password: `civiclens-proto::${username.toLowerCase()}`,
})

const randomGuestName = () => {
  const animal = GUEST_ANIMALS[Math.floor(Math.random() * GUEST_ANIMALS.length)]
  return `Guest-${animal}-${Math.floor(Math.random() * 90) + 10}`
}

// Filled in by logIn(): the Supabase client, the user's id and profile ({username, is_guest})
export const account = {db: null, userId: null, profile: null}

const PROFILE_FIELDS = 'username, is_guest'

const insertProfile = async (username, isGuest) => {
  const {data, error} = await account.db.from('profiles')
    .insert({id: account.userId, username, is_guest: isGuest})
    .select(PROFILE_FIELDS).single()
  if (error) throw error
  return data
}

const insertGuestProfile = async () => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await insertProfile(randomGuestName(), true)
    } catch (err) {
      if (err.code !== NAME_TAKEN || attempt === 5) throw err  // name taken: draw another
    }
  }
}

// Loads the signed-in user's profile, creating one if it is missing: for sessions from before
// accounts existed, or a sign-up whose profile insert failed
const loadProfile = async (user) => {
  account.userId = user.id
  const {data, error} = await account.db.from('profiles')
    .select(PROFILE_FIELDS).eq('id', user.id).maybeSingle()
  if (error) throw error
  account.profile = data ??
    (user.is_anonymous ? await insertGuestProfile() : await insertProfile(user.email.split('@')[0], false))
}

// Whether a profile already uses this name, in any letter case
const isTaken = async (name) => {
  const pattern = name.replace(/[\\%_]/g, '\\$&')  // match _ literally, not as a wildcard
  const {data, error} = await account.db.from('profiles').select('id').ilike('username', pattern).limit(1)
  if (error) throw error
  return data.length > 0
}

// Signs in with a username, creating the user if the name is new. Returns the welcome text, or
// null if the user backed out of creating a new name.
const enterWithUsername = async (name) => {
  if (!USERNAME.test(name)) throw new Error(USERNAME_RULE)
  const {data, error} = await account.db.auth.signInWithPassword(credentials(name))
  if (!error) {
    await loadProfile(data.user)
    return `Welcome back, ${account.profile.username}`
  }
  if (error.code !== 'invalid_credentials') throw error

  // No such user. A guest may still hold the name (guests can't sign in by name).
  if (await isTaken(name)) throw new Error(`"${name}" is taken. Choose another name.`)
  // Catch typos that would quietly create a second account
  if (!window.confirm(`"${name}" is a new username. Create it?`)) return null
  const signUp = await account.db.auth.signUp(credentials(name))
  if (signUp.error) throw signUp.error
  if (!signUp.data.session) throw new Error('Sign-up needs "Confirm email" turned off in Supabase')
  account.userId = signUp.data.user.id
  account.profile = await insertProfile(name, false)
  return `Welcome, ${name}`
}

const enterAsGuest = async () => {
  const {data, error} = await account.db.auth.signInAnonymously()
  if (error) throw error
  await loadProfile(data.user)
  return `Welcome, ${account.profile.username}`
}

// Shows the entry screen until the user is signed in; resolves with the welcome text
const showEntryScreen = () => new Promise((resolve) => {
  const screen = document.getElementById('entryScreen')
  const form = document.getElementById('entryForm')
  const input = document.getElementById('entryUsername')
  const buttons = screen.querySelectorAll('button')
  const message = document.getElementById('entryMessage')
  screen.hidden = false

  const run = async (enter) => {
    buttons.forEach((b) => { b.disabled = true })
    message.textContent = ''
    try {
      const welcome = await enter()
      if (welcome) {
        screen.hidden = true
        resolve(welcome)
      }
    } catch (err) {
      message.textContent = err.message
    }
    buttons.forEach((b) => { b.disabled = false })
  }
  form.addEventListener('submit', (event) => {
    event.preventDefault()
    run(() => enterWithUsername(input.value.trim()))
  })
  document.getElementById('guestButton').addEventListener('click', () => run(enterAsGuest))
})

// Connects to Supabase and signs in from the saved session or through the entry screen.
// Resolves once the user is signed in and has a profile.
export const logIn = async () => {
  const {url, publishableKey} = await api('/api/supabase-config')
  account.db = createClient(url, publishableKey)
  // The backend's paid calls need the signed-in user's token (server/auth.py)
  setTokenSource(async () => {
    const {data: {session}} = await account.db.auth.getSession()
    return session && session.access_token
  })

  // A saved session can outlive its user (e.g. deleted in the dashboard), so ask the server
  const {data: {session}} = await account.db.auth.getSession()
  const user = session && (await account.db.auth.getUser()).data.user
  let welcome
  if (user) {
    await loadProfile(user)
    welcome = `Welcome back, ${account.profile.username}`
  } else {
    if (session) await account.db.auth.signOut({scope: 'local'})  // forget the stale session
    welcome = await showEntryScreen()
  }
  toast(welcome)
  initAccountSheet()
}

// Usernames of other users, for labeling their objects; cached per user id
const names = new Map()
export const usernameOf = (id) => {
  if (!names.has(id)) {
    names.set(id, account.db.from('profiles').select('username').eq('id', id).maybeSingle()
      .then(({data}) => (data ? data.username : 'someone')))
  }
  return names.get(id)
}

// Gives a guest a username, keeping the same user id (and so their objects)
const claimUsername = async (name) => {
  if (!USERNAME.test(name)) throw new Error(USERNAME_RULE)
  if (await isTaken(name)) throw new Error(`"${name}" is taken. Choose another name.`)
  const {error} = await account.db.auth.updateUser(credentials(name))
  if (error) throw error
  const {data, error: profileError} = await account.db.from('profiles')
    .update({username: name, is_guest: false}).eq('id', account.userId)
    .select(PROFILE_FIELDS).single()
  if (profileError) throw profileError
  account.profile = data
}

const logOut = async () => {
  if (account.profile.is_guest &&
      !window.confirm('Guests lose their objects when they log out. Log out anyway?')) return
  await account.db.auth.signOut()
  window.location.reload()  // back to the entry screen with a fresh scene
}

// The profile chip (top left) and its menu: who you are, log out, and for guests, keep their
// objects under a username. notifications.js puts the notifications in the same menu.
const initAccountSheet = () => {
  const button = document.getElementById('profileButton')
  const menu = document.getElementById('profileMenu')
  const info = document.getElementById('accountInfo')
  const claimForm = document.getElementById('claimForm')
  const claimInput = document.getElementById('claimUsername')

  const render = () => {
    const {username, is_guest: isGuest} = account.profile
    button.querySelector('.name').textContent = username
    button.querySelector('.avatar').textContent = username.replace(/^guest-/i, '').charAt(0).toUpperCase()
    info.textContent = isGuest
      ? `You're ${username}, a guest. Pick a username to keep your objects and use them on other devices.`
      : `Signed in as ${username}. Type this username on another device to use your objects there.`
    claimForm.hidden = !isGuest
  }
  render()
  button.hidden = false

  button.addEventListener('click', () => {
    menu.hidden = !menu.hidden
    button.setAttribute('aria-expanded', !menu.hidden)
  })
  // A tap anywhere else closes it
  window.addEventListener('pointerdown', ({target}) => {
    if (!menu.hidden && !menu.contains(target) && !button.contains(target)) {
      menu.hidden = true
      button.setAttribute('aria-expanded', false)
    }
  }, true)
  document.getElementById('logOut').addEventListener('click', logOut)
  // city-nav walks on WASD/arrow keys on window; keep typing from moving the camera
  for (const type of ['keydown', 'keyup']) {
    claimInput.addEventListener(type, event => event.stopPropagation())
  }
  claimForm.addEventListener('submit', async (event) => {
    event.preventDefault()
    try {
      await claimUsername(claimInput.value.trim())
      render()
      toast(`Your objects are now under ${account.profile.username}`)
    } catch (err) {
      toast(err.message)
    }
  })
}
