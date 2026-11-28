// Calls to the Python backend (server/app.py).

// Backend origin, set when the site is built (BACKEND_URL, e.g. the Cloud Run address; see
// config/webpack.config.js). Empty means same origin: in development the webpack dev server
// proxies /api to the Python server on your computer.
export const API_BASE = (process.env.BACKEND_URL || '').replace(/\/$/, '')

// Where the signed-in user's access token comes from (account.js sets it once Supabase is
// connected). The backend needs it for the calls that cost money (server/auth.py).
let tokenSource = async () => null
export const setTokenSource = (source) => { tokenSource = source }

// Calls the backend and returns its JSON body, throwing the server's error message on failure
export const api = async (path, options = {}) => {
  const token = await tokenSource()
  const headers = {...(options.headers || {})}
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${API_BASE}${path}`, {...options, headers})
  // A non-JSON body means the backend is down or unreachable (the dev server's proxy answers
  // 502/504), or crashed (500); the status tells which
  const body = await res.json().catch(() => ({detail: `Could not reach the server (HTTP ${res.status})`}))
  if (!res.ok) throw new Error(body.detail)
  return body
}
