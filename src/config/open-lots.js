// Open lots: vacant or underused places the city asks people about ("What should go here?").
// Each one is outlined on the ground, gathers the proposals placed inside it, and gets its own
// AI synthesis (ai-synthesis.js). Proposals elsewhere are still synthesized, grouped by place.
//
// Positions are longitude / latitude (copy them from any map), turned into the model's frame
// (meters, x = east, z = south) the same way model/build-web.mjs does. The first lot sits on
// the station plaza where everyone starts, so it is easy to find in the demo; swap in the real
// vacant lots you want to ask about.

export const OPEN_LOTS = [
  {
    id: 'station-plaza',
    name: 'Kendall/MIT station plaza',
    question: 'What should this open space become?',
    lon: -71.0863,
    lat: 42.3624,
    radius: 24,  // meters
  },
]

// ---------- lon/lat → model frame (same as model/build-web.mjs) ----------
const ORIGIN = {lon: -71.084, lat: 42.364}
const A = 6378137
const E2 = 6.69437999014e-3
const ecef = (lon, lat) => {
  const l = lon * Math.PI / 180
  const p = lat * Math.PI / 180
  const n = A / Math.sqrt(1 - E2 * Math.sin(p) ** 2)
  return [n * Math.cos(p) * Math.cos(l), n * Math.cos(p) * Math.sin(l), n * (1 - E2) * Math.sin(p)]
}
const O = ecef(ORIGIN.lon, ORIGIN.lat)
const sl = Math.sin(ORIGIN.lon * Math.PI / 180)
const cl = Math.cos(ORIGIN.lon * Math.PI / 180)
const sp = Math.sin(ORIGIN.lat * Math.PI / 180)
const cp = Math.cos(ORIGIN.lat * Math.PI / 180)

export const toLocal = (lon, lat) => {
  const [x, y, z] = ecef(lon, lat)
  const d = [x - O[0], y - O[1], z - O[2]]
  const east = -sl * d[0] + cl * d[1]
  const north = -sp * cl * d[0] - sp * sl * d[1] + cp * d[2]
  return {x: east, z: -north}
}

// The lots with their positions in the model's frame
export const openLots = () => OPEN_LOTS.map((lot) => ({...lot, ...toLocal(lot.lon, lot.lat)}))
