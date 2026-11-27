// Low-poly shape helpers, copied from the Kendall Square Model project (scripts/mesh-shapes.mjs).
// Low-poly shape helpers shared by build-street.mjs and build-trees.mjs.
// Shapes are arrays of triangles [[x,y,z] x3] in glTF local metres (y up); normals are made to point away from each part's centre.

export function orient(tris, c) {
  return tris.map((t) => {
    const [a, b, d] = t;
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [d[0] - a[0], d[1] - a[1], d[2] - a[2]];
    const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const m = [(a[0] + b[0] + d[0]) / 3 - c[0], (a[1] + b[1] + d[1]) / 3 - c[1], (a[2] + b[2] + d[2]) / 3 - c[2]];
    return n[0] * m[0] + n[1] * m[1] + n[2] * m[2] < 0 ? [a, d, b] : t;
  });
}
// axis-aligned box, base centre (cx, y0, cz)
export function box(cx, y0, cz, sx, sy, sz) {
  const x0 = cx - sx / 2, x1 = cx + sx / 2, y1 = y0 + sy, z0 = cz - sz / 2, z1 = cz + sz / 2;
  const P = [[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1], [x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]];
  const F = [[0, 1, 2, 3], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
  return orient(F.flatMap(([a, b, c, d]) => [[P[a], P[b], P[c]], [P[a], P[c], P[d]]]), [cx, y0 + sy / 2, cz]);
}
// vertical (tapered) cylinder, base centre (cx, y0, cz)
export function cyl(cx, y0, cz, r, h, seg = 8, rTop = r) {
  const t = [], y1 = y0 + h;
  const p = (i, y, rr) => { const a = (2 * Math.PI * i) / seg; return [cx + rr * Math.cos(a), y, cz + rr * Math.sin(a)]; };
  for (let i = 0; i < seg; i++) {
    t.push([p(i, y0, r), p(i + 1, y0, r), p(i + 1, y1, rTop)], [p(i, y0, r), p(i + 1, y1, rTop), p(i, y1, rTop)]);
    t.push([[cx, y1, cz], p(i, y1, rTop), p(i + 1, y1, rTop)], [[cx, y0, cz], p(i, y0, r), p(i + 1, y0, r)]);
  }
  return orient(t, [cx, y0 + h / 2, cz]);
}
// cylinder between two points (for leaning stems)
export function stem(a, b, r0, r1 = r0, seg = 6) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], L = Math.hypot(...d), w = d.map((x) => x / L);
  const tmp = Math.abs(w[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let u = [w[1] * tmp[2] - w[2] * tmp[1], w[2] * tmp[0] - w[0] * tmp[2], w[0] * tmp[1] - w[1] * tmp[0]];
  const lu = Math.hypot(...u); u = u.map((x) => x / lu);
  const v = [w[1] * u[2] - w[2] * u[1], w[2] * u[0] - w[0] * u[2], w[0] * u[1] - w[1] * u[0]];
  const ring = (c, r, i) => { const t = (2 * Math.PI * i) / seg; return [0, 1, 2].map((k) => c[k] + r * (Math.cos(t) * u[k] + Math.sin(t) * v[k])); };
  const t = [];
  for (let i = 0; i < seg; i++) t.push([ring(a, r0, i), ring(a, r0, i + 1), ring(b, r1, i + 1)], [ring(a, r0, i), ring(b, r1, i + 1), ring(b, r1, i)]);
  // orient each quad away from the axis
  return t.map((tri) => { const m = tri.reduce((s, p) => s.map((x, k) => x + p[k] / 3), [0, 0, 0]); const s = ((m[0] - a[0]) * w[0] + (m[1] - a[1]) * w[1] + (m[2] - a[2]) * w[2]); const c = a.map((x, k) => x + s * w[k]); return orient([tri], c)[0]; });
}
export function cone(cx, y0, cz, r, h, seg = 8) {
  const t = [];
  const p = (i) => { const a = (2 * Math.PI * i) / seg; return [cx + r * Math.cos(a), y0, cz + r * Math.sin(a)]; };
  for (let i = 0; i < seg; i++) t.push([p(i), p(i + 1), [cx, y0 + h, cz]], [p(i), p(i + 1), [cx, y0, cz]]);
  return orient(t, [cx, y0 + h / 3, cz]);
}
// icosphere (subdivided `sub` times) scaled to an ellipsoid with radii rx, ry, rz
const ICO = (() => {
  const g = (1 + Math.sqrt(5)) / 2;
  const V = [[-1, g, 0], [1, g, 0], [-1, -g, 0], [1, -g, 0], [0, -1, g], [0, 1, g], [0, -1, -g], [0, 1, -g], [g, 0, -1], [g, 0, 1], [-g, 0, -1], [-g, 0, 1]].map((p) => { const l = Math.hypot(...p); return p.map((x) => x / l); });
  const F = [[0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8], [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1]];
  const levels = [F.map((f) => f.map((i) => V[i]))];
  for (let s = 1; s <= 2; s++) {
    const out = [];
    const mid = (a, b) => { const m = a.map((x, i) => (x + b[i]) / 2); const l = Math.hypot(...m); return m.map((x) => x / l); };
    for (const [a, b, c] of levels[s - 1]) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); out.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
    levels.push(out);
  }
  return levels;
})();
export function ellipsoid(cx, cy, cz, rx, ry = rx, rz = rx, sub = 1) {
  return orient(ICO[sub].map((t) => t.map((p) => [cx + p[0] * rx, cy + p[1] * ry, cz + p[2] * rz])), [cx, cy, cz]);
}
export const sphere = (cx, cy, cz, r) => ellipsoid(cx, cy, cz, r, r, r, 0);

// ear clipping for a simple polygon [[x,z],...] (no closing duplicate); returns index triples
export function triangulate(poly) {
  let area = 0;
  for (let i = 0; i < poly.length; i++) { const [a, b] = poly[i], [c, d] = poly[(i + 1) % poly.length]; area += a * d - c * b; }
  const idx = poly.map((_, i) => i); if (area < 0) idx.reverse();
  const out = []; let guard = 0;
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  while (idx.length > 3 && guard++ < 10000) {
    let clipped = false;
    for (let i = 0; i < idx.length; i++) {
      const a = poly[idx[(i + idx.length - 1) % idx.length]], b = poly[idx[i]], c = poly[idx[(i + 1) % idx.length]];
      if (cross(a, b, c) <= 1e-12) continue;
      let inside = false;
      for (const j of idx) { const p = poly[j]; if (p === a || p === b || p === c) continue; if (cross(a, b, p) >= 0 && cross(b, c, p) >= 0 && cross(c, a, p) >= 0) { inside = true; break; } }
      if (inside) continue;
      out.push([idx[(i + idx.length - 1) % idx.length], idx[i], idx[(i + 1) % idx.length]]); idx.splice(i, 1); clipped = true; break;
    }
    if (!clipped) break;
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]]);
  return out;
}

// glTF mesh from [{m: material, t: triangles}] (flat normals, one primitive per material)
export function makeBaker(doc, buffer) {
  return (name, parts) => {
    const mesh = doc.createMesh(name);
    for (const {m, t} of parts) {
      if (!t.length) continue;
      const P = new Float32Array(t.length * 9), N = new Float32Array(t.length * 9);
      t.forEach(([a, b, c], i) => {
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const l = Math.hypot(...n) || 1; n = n.map((x) => x / l);
        [a, b, c].forEach((p, k) => { P.set(p, i * 9 + k * 3); N.set(n, i * 9 + k * 3); });
      });
      mesh.addPrimitive(doc.createPrimitive().setMaterial(m)
        .setAttribute('POSITION', doc.createAccessor().setType('VEC3').setArray(P).setBuffer(buffer))
        .setAttribute('NORMAL', doc.createAccessor().setType('VEC3').setArray(N).setBuffer(buffer)));
    }
    return mesh;
  };
}
export const srgb = (hex) => [0, 2, 4].map((i) => { const c = parseInt(hex.slice(i + 1, i + 3), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; });
