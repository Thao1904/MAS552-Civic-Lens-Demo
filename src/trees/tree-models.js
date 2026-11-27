// Procedural tree models, copied from the Kendall Square Model project (scripts/tree-models.mjs,
// which builds the city's trees) so a tree described in words can be built in the browser
// (tree-builder.js). Changes from the source: the import path, and two options for described
// trees that leave the city's own trees unchanged: opts.blossom (share of leaf clumps that are
// blossom, marked in leaf.B) and opts.density (more or fewer leaf clumps); and opts.detail,
// 'lite' or 'far', lighter versions of the same crown for trees further away
// (city/city-trees.js): fewer, larger and simpler leaf clumps, and fewer or no twigs.
//
// Procedural tree models for build-trees.mjs.
//
// A model is the crown of one tree in unit space: x/z -0.5..0.5 (crown width 1), y 0..1 from crown base to top. build-trees
// scales it to each tree's crown width and crown height; the trunk below the crown is a separate node.
//
// How a crown is made (deciduous):
//   1. scaffold limbs grow from the trunk top (or a central leader) out towards the crown edge;
//   2. 40-70 leaf clumps are scattered over the crown shell (with some inside to fill it), spaced so gaps remain between them;
//   3. each clump is a lumpy, noise-displaced sphere joined to the nearest limb by a twig;
//   4. clump normals are blended with the normal of the whole crown, so it shades as one soft mass;
//   5. vertex colours darken the inside and underside of the crown and lighten the sunny top, and every clump gets a slightly
//      different hue, so a crown is not one flat colour.
// Conifers (spruce, pine) are whorls of flattened, drooping branch sprays on a central leader; weeping trees are a dome with a
// curtain of hanging strands.
//
// buildCrown(shape, variant) -> {leaf: {P, N, C, I}, wood: [triangles]}
//   leaf: indexed mesh, smooth normals, COLOR_0 multipliers (0..1) on the leaf material colour
//   wood: triangles for the bark material (flat shaded)
import {stem, ellipsoid} from './mesh-shapes.js';

export const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
export const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const add = (a, b) => a.map((x, i) => x + b[i]);
const sub = (a, b) => a.map((x, i) => x - b[i]);
const mul = (a, s) => a.map((x) => x * s);
const norm = (a) => { const l = Math.hypot(...a) || 1; return a.map((x) => x / l); };
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const sq = (x) => Math.sqrt(Math.max(0, x));

// unit icospheres as indexed meshes (sub 0: 20 triangles, sub 1: 80)
const SPHERE = [0, 1].map((s) => {
  const V = [], I = [], key = new Map();
  for (const t of ellipsoid(0, 0, 0, 1, 1, 1, s)) for (const p of t) { const k = p.map((x) => x.toFixed(5)).join(); if (!key.has(k)) { key.set(k, V.length); V.push(p); } I.push(key.get(k)); }
  return {V, I};
});

// ---------------------------------------------------------------------------------------------------- leaf geometry
class Leaf {
  constructor(prof, r, blossom = 0, seed = 1, detail = 'full') { this.P = []; this.N = []; this.C = []; this.I = []; this.B = []; this.prof = prof; this.r = r; this.blossom = blossom; this.br = rng(seed); this.sub = detail === 'full' ? 1 : 0; }
  // colour: dark inside / underneath, light on the sunny outer top; tint = per-clump hue shift
  colour(p, n, tint) {
    const shell = clamp(Math.hypot(p[0], p[2]) / Math.max(this.prof(clamp(p[1], 0, 1)), 0.06), 0, 1);
    const light = clamp(0.5 + 0.18 * clamp(p[1], 0, 1) + 0.24 * shell + 0.08 * n[1], 0.45, 1);
    return tint.map((t) => clamp(light * t, 0, 1));
  }
  tint(amount = 1) { const j = (this.r() - 0.45) * 0.16 * amount; return [1 + j * 0.9, 1 + j * 0.5, 1 - j * 0.6].map((x) => Math.min(x, 1.08) / 1.08); }
  // lumpy ellipsoid at c with radii [a, b, c] along axes e (default world axes)
  clump(c, rad, {e = [[1, 0, 0], [0, 1, 0], [0, 0, 1]], sub = this.sub, amp = 0.28, crownC = [0, 0.5, 0], crownR = [0.5, 0.5, 0.5], blend = 0.6, tint} = {}) {
    const r = this.r, base = this.P.length / 3, {V, I} = SPHERE[sub];
    const ph = [r() * 6.3, r() * 6.3, r() * 6.3], f = [2.2 + r() * 2, 2.2 + r() * 2, 2.2 + r() * 2];
    const T = tint || this.tint();
    // blossom from its own random sequence, so trees without it are unchanged
    const flower = this.blossom > 0 && this.br() < this.blossom ? 1 : 0;
    for (const u of V) {
      const d = 1 + amp * (0.55 * Math.sin(f[0] * u[0] + f[1] * u[1] + ph[0]) + 0.35 * Math.sin(f[2] * u[2] - f[0] * u[1] + ph[1]) + 0.25 * Math.sin(3 * f[1] * u[0] * u[2] + ph[2]) + 0.22 * (r() - 0.5));
      const l = [u[0] * d * rad[0], u[1] * d * rad[1], u[2] * d * rad[2]];
      const p = add(c, add(add(mul(e[0], l[0]), mul(e[1], l[1])), mul(e[2], l[2])));
      const nc = norm(add(add(mul(e[0], u[0] / rad[0]), mul(e[1], u[1] / rad[1])), mul(e[2], u[2] / rad[2])));
      const nw = norm([(p[0] - crownC[0]) / crownR[0], (p[1] - crownC[1]) / crownR[1], (p[2] - crownC[2]) / crownR[2]]);
      const n = norm(add(mul(nc, 1 - blend), mul(nw, blend)));
      this.P.push(...p); this.N.push(...n); this.C.push(...this.colour(p, n, T)); this.B.push(flower);
    }
    for (const i of I) this.I.push(base + i);
  }
  // leafy tube through points (weeping strands): radii per point, seg sides
  tube(pts, radii, seg = 5, tint) {
    const T = tint || this.tint(), base = this.P.length / 3;
    pts.forEach((p, i) => {
      const dir = norm(sub(pts[Math.min(i + 1, pts.length - 1)], pts[Math.max(i - 1, 0)]));
      const u = norm(cross(dir, Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0])), v = cross(dir, u);
      for (let k = 0; k < seg; k++) {
        const a = (k / seg) * Math.PI * 2, n = norm(add(mul(u, Math.cos(a)), mul(v, Math.sin(a))));
        const q = add(p, mul(n, radii[i] * (0.8 + 0.4 * this.r())));
        const nn = norm(add(n, mul(norm([q[0], 0.3, q[2]]), 0.8)));
        this.P.push(...q); this.N.push(...nn); this.C.push(...this.colour(q, nn, T).map((x) => x * (0.9 + 0.1 * (1 - i / pts.length)))); this.B.push(0);
      }
    });
    for (let i = 0; i < pts.length - 1; i++) for (let k = 0; k < seg; k++) {
      const a = base + i * seg + k, b = base + i * seg + ((k + 1) % seg), c = a + seg, d = b + seg;
      this.I.push(a, c, b, b, c, d);
    }
  }
}

// ---------------------------------------------------------------------------------------------------- crown profiles
// radius of the crown (0..0.5) at height y (0..1)
const ellipse = (y) => 0.5 * sq(1 - (2 * y - 1) ** 2);
const PROFILES = {
  round: (y) => 0.5 * sq(1 - ((y - 0.48) / (y < 0.48 ? 0.48 : 0.52)) ** 2),
  broad: (y) => 0.5 * sq(1 - Math.abs((y - 0.42) / (y < 0.42 ? 0.42 : 0.58)) ** 2.4),
  umbrella: (y) => (y < 0.62 ? 0.5 * sq(1 - ((0.62 - y) / 0.62) ** 1.6) : 0.5 * sq(1 - ((y - 0.62) / 0.38) ** 2)),
  vase: (y) => (y < 0.7 ? 0.2 + 0.3 * (y / 0.7) ** 0.75 : 0.5 * sq(1 - ((y - 0.7) / 0.3) ** 2)),
  ovoid: (y) => 0.5 * Math.sin(Math.PI * clamp(y, 0, 1) ** 0.8) ** 0.85,
  narrow: ellipse,
  pyramid: (y) => 0.5 * Math.min(1, 1.12 * (1 - y)) * sq(Math.min(1, y / 0.1)),
  teardrop: (y) => (y < 0.38 ? 0.5 * sq(1 - ((0.38 - y) / 0.38) ** 2) : 0.5 * (1 - (y - 0.38) / 0.62) ** 0.75),
  spreading: (y) => 0.5 * sq(1 - Math.abs((y - 0.5) / 0.5) ** 3.2),
  cone: (y) => 0.5 * (1 - y) ** 1.05,
  pine: (y) => 0.5 * Math.min(1, (1 - y) * 1.5) * sq(Math.min(1, y / 0.15 + 0.4)),
  weeping: (y) => 0.5 * sq(1 - ((y - 0.6) / (y < 0.6 ? 0.6 : 0.4)) ** 2)
};

// deciduous crown settings:
//   clumps: number of leaf clumps; size: clump radius; flat: clump height/width; fill: share of clumps inside the crown
//   limbs: scaffold limbs; limbY: where they leave the trunk; rise: how far they climb; startR: radius they start at (multi-stem)
//   leader: central stem to the top (excurrent trees); yMin: lowest clump height; limbR: limb radius at the trunk
const SHAPES = {
  round: {prof: 'round', clumps: 58, size: 0.135, flat: 0.85, fill: 0.22, limbs: 5, limbY: [0.08, 0.28], rise: 0.45},
  broad: {prof: 'broad', clumps: 66, size: 0.13, flat: 0.8, fill: 0.2, limbs: 6, limbY: [0.06, 0.25], rise: 0.38, limbR: 0.024},
  airy: {prof: 'umbrella', clumps: 56, size: 0.085, flat: 1.0, fill: 0.08, limbs: 5, limbY: [0.04, 0.2], rise: 0.52, amp: 0.38, yMin: 0.3},
  airyRound: {prof: 'round', clumps: 50, size: 0.105, flat: 0.8, fill: 0.12, limbs: 5, limbY: [0.06, 0.25], rise: 0.45, amp: 0.34},
  vase: {prof: 'vase', clumps: 56, size: 0.12, flat: 0.75, fill: 0.08, limbs: 6, limbY: [0.0, 0.1], rise: 0.62, yMin: 0.32, bow: 0.05},
  ovoid: {prof: 'ovoid', clumps: 62, size: 0.13, flat: 0.95, fill: 0.2, limbs: 7, limbY: [0.05, 0.6], rise: 0.25, leader: true},
  narrow: {prof: 'narrow', clumps: 52, size: 0.15, flat: 1.25, fill: 0.15, limbs: 7, limbY: [0.05, 0.7], rise: 0.2, leader: true, amp: 0.32},
  pyramid: {prof: 'pyramid', clumps: 64, size: 0.115, flat: 0.75, fill: 0.15, limbs: 10, limbY: [0.02, 0.8], rise: (y) => (y < 0.3 ? -0.08 : 0.08), leader: true, limbReach: 0.85},
  teardrop: {prof: 'teardrop', clumps: 60, size: 0.13, flat: 0.95, fill: 0.22, limbs: 8, limbY: [0.04, 0.55], rise: 0.3, leader: true},
  spreading: {prof: 'spreading', clumps: 54, size: 0.13, flat: 0.75, fill: 0.15, limbs: 5, limbY: [0.0, 0.15], rise: 0.4, bow: 0.04, yMin: 0.18}
};

// leaf clump detail: more, smaller clumps read as foliage; fewer, bigger ones as low-poly blobs
const DETAIL_COUNT = 1.8, DETAIL_SIZE = 0.76;
// lighter crowns for trees further away: clump count and size factors (instead of the above)
const LOD = {lite: {count: 0.5, size: 1.2}, far: {count: 0.17, size: 1.85}};

function deciduous(S, r, opts) {
  const detail = opts.detail || 'full', lod = LOD[detail];
  const prof = PROFILES[S.prof], g = new Leaf(prof, r, opts.blossom, opts.seed, detail), wood = [];
  const limbR = S.limbR || 0.02, startR = opts.startR || 0;
  // ---- limbs
  const limbs = [];
  const nL = S.limbs + Math.floor(r() * 2), a0 = r() * 6.283;
  for (let i = 0; i < nL; i++) {
    const a = a0 + (i * 6.283) / nL + (r() - 0.5) * 0.7;
    const y0 = S.leader ? lerp(S.limbY[0], S.limbY[1], (i + r()) / nL) : lerp(S.limbY[0], S.limbY[1], r());
    const rise = typeof S.rise === 'function' ? S.rise(y0) : S.rise;
    const yE = clamp(y0 + rise * (0.75 + 0.5 * r()), 0.05, 0.9);
    const rE = Math.max(0.08, prof(yE)) * (S.limbReach || 0.62) * (0.85 + 0.3 * r());
    const s = [startR * Math.cos(a), y0, startR * Math.sin(a)], e = [rE * Math.cos(a), yE, rE * Math.sin(a)];
    const m = add(mul(add(s, e), 0.5), [(r() - 0.5) * 0.05, (S.bow || 0.02) + (r() - 0.5) * 0.04, (r() - 0.5) * 0.05]);
    const rad0 = limbR * (S.leader ? 0.8 - 0.4 * (y0 / 1) : 1);
    if (detail !== 'far') wood.push(...stem(s, m, rad0, rad0 * 0.7, 6), ...stem(m, e, rad0 * 0.7, rad0 * 0.35, 5));
    limbs.push([s, m, e]);
  }
  if (S.leader) {
    const pts = [[0, 0, 0], [(r() - 0.5) * 0.03, 0.35, (r() - 0.5) * 0.03], [(r() - 0.5) * 0.04, 0.7, (r() - 0.5) * 0.04], [0, 0.93, 0]];
    if (detail !== 'far') for (let i = 0; i < 3; i++) wood.push(...stem(pts[i], pts[i + 1], limbR * (1 - i * 0.3), limbR * (0.7 - i * 0.3) + 0.002, 6));
    limbs.push(pts);
  }
  const limbPoints = limbs.flatMap((L) => { const out = []; for (let i = 0; i < L.length - 1; i++) for (let t = 0.2; t <= 1.001; t += 0.2) out.push(add(L[i], mul(sub(L[i + 1], L[i]), t))); return out; });
  // ---- clumps: spaced points over the crown shell, some inside
  const size = S.size * (lod ? lod.size : DETAIL_SIZE) * (0.92 + 0.16 * r()), nClumps = Math.round(S.clumps * (lod ? lod.count : DETAIL_COUNT) * (opts.density || 1)), yMin = S.yMin ?? size * 0.9;
  const centres = [];
  for (let tries = 0; centres.length < nClumps && tries < nClumps * 60; tries++) {
    const y = lerp(yMin, 1 - size * 0.75, r());
    const R = prof(y);
    if (r() * 0.5 > R + 0.05) continue; // area-weight the heights
    const inner = r() < S.fill;
    const rr = Math.max(0, R - size * 0.8) * (inner ? lerp(0.15, 0.6, r()) : lerp(0.78, 1.0, r()));
    const a = r() * 6.283, c = [rr * Math.cos(a), y, rr * Math.sin(a)];
    const s = size * lerp(0.75, 1.2, r()) * (inner ? 1.15 : 1);
    if (centres.some((o) => Math.hypot(o.c[0] - c[0], (o.c[1] - c[1]) * 0.9, o.c[2] - c[2]) < (o.s + s) * 0.62)) continue;
    centres.push({c, s, inner});
  }
  for (const {c, s, inner} of centres) {
    if (!inner && !lod) {
      let best = limbPoints[0], bd = Infinity;
      for (const p of limbPoints) { const d = Math.hypot(p[0] - c[0], p[1] - c[1], p[2] - c[2]); if (d < bd) { bd = d; best = p; } }
      if (bd > s * 0.5) wood.push(...stem(best, add(best, mul(sub(c, best), 0.85)), limbR * 0.32, limbR * 0.15, 4));
    }
    g.clump(c, [s * lerp(0.9, 1.1, r()), s * S.flat * lerp(0.85, 1.1, r()), s * lerp(0.9, 1.1, r())], {amp: S.amp || 0.28});
  }
  return {leaf: g, wood};
}

// spruce / fir: whorls of drooping flattened sprays on a leader, plus a dark inner core so the crown reads solid
function spruce(r, detail = 'full') {
  const prof = PROFILES.cone, g = new Leaf(prof, r, 0, 1, detail), wood = [];
  if (detail === 'far') {
    // a stack of overlapping cones of foliage
    for (let y = 0; y < 0.85; y += 0.2) g.clump([0, y + 0.12, 0], [prof(y) * 0.95, 0.16, prof(y) * 0.95], {amp: 0.2, blend: 0.7});
    return {leaf: g, wood};
  }
  wood.push(...stem([0, 0, 0], [0, 0.55, 0], 0.022, 0.014, 6), ...stem([0, 0.55, 0], [0, 1, 0], 0.014, 0.002, 5));
  const core = g.tint(0.3).map((x) => x * 0.72);
  for (let y = 0.05; y < 0.8; y += 0.17) g.clump([0, y + 0.08, 0], [prof(y + 0.08) * 0.6, 0.12, prof(y + 0.08) * 0.6], {sub: 1, amp: 0.15, tint: core, blend: 0.8});
  const tiers = detail === 'lite' ? 6 : 11 + Math.floor(r() * 3);
  for (let t = 0; t < tiers; t++) {
    const y = 0.03 + (t / tiers) * 0.86 + (r() - 0.5) * 0.02, R = prof(y) * lerp(0.92, 1.0, r()), n = detail === 'lite' ? 4 : 5 + Math.floor(r() * 2) - (t > tiers * 0.7 ? 1 : 0);
    const a0 = r() * 6.283;
    for (let i = 0; i < n; i++) {
      const a = a0 + (i * 6.283) / n + (r() - 0.5) * 0.4, dir = [Math.cos(a), -0.28 - 0.25 * (1 - y), Math.sin(a)];
      const len = Math.max(0.05, R - 0.03), mid = add([0, y, 0], mul(norm(dir), len * 0.55));
      const e0 = norm(dir), e2 = norm(cross(e0, [0, 1, 0])), e1 = cross(e2, e0);
      if (detail === 'full') wood.push(...stem([0, y + 0.01, 0], add([0, y, 0], mul(e0, len * 0.9)), 0.006, 0.002, 4));
      const thick = detail === 'full' ? 1 : 1.6;
      g.clump(mid, [len * 0.55, (0.035 + 0.03 * (1 - y)) * thick, len * 0.32 * thick], {e: [e0, e1, e2], amp: 0.22, crownC: [0, 0.35, 0], crownR: [0.5, 0.65, 0.5], blend: 0.5});
    }
  }
  g.clump([0, 0.96, 0], [0.025, 0.06, 0.025], {sub: 0, amp: 0.1});
  return {leaf: g, wood};
}

// pine (white pine style): open, irregular tiers of horizontal branches ending in flat tufts
function pine(r, detail = 'full') {
  const prof = PROFILES.pine, g = new Leaf(prof, r, 0, 1, detail), wood = [];
  const lean = [(r() - 0.5) * 0.06, 0, (r() - 0.5) * 0.06];
  if (detail === 'far') {
    // a few flat masses of needles on the upper trunk
    for (const y of [0.35, 0.6, 0.82]) g.clump(add([0, y, 0], mul(lean, y / 0.6)), [prof(y) * 0.95, 0.12, prof(y) * 0.9], {amp: 0.3});
    wood.push(...stem([0, 0, 0], add([0, 0.6, 0], lean), 0.03, 0.018, 4));
    return {leaf: g, wood};
  }
  wood.push(...stem([0, 0, 0], add([0, 0.6, 0], lean), 0.03, 0.018, 6), ...stem(add([0, 0.6, 0], lean), add([0, 0.97, 0], mul(lean, 1.4)), 0.018, 0.004, 5));
  const tiers = detail === 'lite' ? 4 : 6 + Math.floor(r() * 2);
  for (let t = 0; t < tiers; t++) {
    const y = 0.08 + (t / tiers) * 0.8 + (r() - 0.5) * 0.04, R = prof(y), n = detail === 'lite' ? 3 : 3 + Math.floor(r() * 3);
    for (let i = 0; i < n; i++) {
      const a = r() * 6.283, len = R * lerp(0.6, 1.0, r()), o = add([0, y, 0], mul(lean, y / 0.6));
      const e = add(o, [len * Math.cos(a), (r() - 0.3) * 0.06, len * Math.sin(a)]);
      wood.push(...stem(o, e, 0.01, 0.004, 4));
      const e0 = norm(sub(e, o)), e2 = norm(cross(e0, [0, 1, 0])), e1 = cross(e2, e0);
      g.clump(sub(e, mul(e0, 0.05)), [Math.max(0.07, len * 0.36), 0.08, Math.max(0.07, len * 0.32)], {e: [e0, e1, e2], amp: 0.35});
      if (len > 0.2) g.clump(add(o, mul(sub(e, o), 0.45)), [len * 0.24, 0.07, len * 0.22], {e: [e0, e1, e2], amp: 0.35});
    }
  }
  g.clump(add([0, 0.93, 0], mul(lean, 1.4)), [0.09, 0.08, 0.09], {amp: 0.3});
  return {leaf: g, wood};
}

// weeping (willow, weeping cherry): arching limbs, a dome of clumps and a curtain of hanging leafy strands
function weeping(r, opts = {}) {
  const detail = opts.detail || 'full';
  const prof = PROFILES.weeping, g = new Leaf(prof, r, opts.blossom, opts.seed, detail), wood = [];
  if (detail === 'far') {
    // a dome over a curtain
    g.clump([0, 0.72, 0], [0.42, 0.22, 0.42], {amp: 0.25});
    g.clump([0, 0.42, 0], [0.47, 0.34, 0.47], {amp: 0.2, blend: 0.8});
    return {leaf: g, wood};
  }
  const nL = 5 + Math.floor(r() * 2), a0 = r() * 6.283;
  for (let i = 0; i < nL; i++) {
    const a = a0 + (i * 6.283) / nL + (r() - 0.5) * 0.5, s = [0, 0.05, 0], m = [0.18 * Math.cos(a), 0.72, 0.18 * Math.sin(a)], e = [0.36 * Math.cos(a), 0.78, 0.36 * Math.sin(a)];
    wood.push(...stem(s, m, 0.024, 0.016, 6), ...stem(m, e, 0.016, 0.007, 5));
  }
  for (let i = 0; i < 18; i++) {
    const y = lerp(0.65, 0.92, r()), R = Math.max(0, prof(y) - 0.08) * lerp(0.6, 1, r()), a = r() * 6.283;
    g.clump([R * Math.cos(a), y, R * Math.sin(a)], [0.13, 0.09, 0.13], {amp: 0.3});
  }
  const strands = detail === 'lite' ? 40 : 110 + Math.floor(r() * 20);
  for (let i = 0; i < strands; i++) {
    const a = (i * 6.283) / strands + (r() - 0.5) * 0.15, y0 = lerp(0.6, 0.85, r()), R0 = prof(y0) * lerp(0.7, 0.98, r());
    const y1 = lerp(0.04, 0.3, r()), flare = lerp(0.0, 0.05, r()), pts = [];
    for (let k = 0; k <= 4; k++) { const t = k / 4, R = R0 + flare * t * t; pts.push([R * Math.cos(a) + (r() - 0.5) * 0.02, lerp(y0, y1, t), R * Math.sin(a) + (r() - 0.5) * 0.02]); }
    g.tube(pts, detail === 'lite' ? [0.03, 0.035, 0.032, 0.025, 0.01] : [0.016, 0.02, 0.018, 0.014, 0.006], detail === 'lite' ? 3 : 4);
  }
  return {leaf: g, wood};
}

export const SHAPE_NAMES = [...Object.keys(SHAPES), 'spruce', 'pine', 'weeping'];

// opts.startR: limbs start this far out (multi-stem trees, where the stems reach into the crown)
// opts.blossom: share of leaf clumps (0..1) that flower, marked 1 in leaf.B (deciduous and weeping)
// opts.density: leaf clump count factor (deciduous); 1 is the city's own trees
// opts.detail: 'full' (default), 'lite' or 'far'
export function buildCrown(shape, variant, opts = {}) {
  const r = rng(hash(`${shape}|${variant}|${opts.startR || 0}`));
  const o = {...opts, seed: hash(`blossom|${shape}|${variant}`)};
  const {leaf, wood} = shape === 'spruce' ? spruce(r, opts.detail) : shape === 'pine' ? pine(r, opts.detail) : shape === 'weeping' ? weeping(r, o) : deciduous(SHAPES[shape], r, o);
  return {leaf: {P: leaf.P, N: leaf.N, C: leaf.C, I: leaf.I, B: leaf.B}, wood};
}
