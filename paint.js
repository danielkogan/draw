// Paint lives in a texture atlas instead of vertex colors, so strokes can be
// much finer than the mesh while the mesh (and its build time) stays the same.
//
// Every quad of the mesh owns a K×K patch. Texel (0,0) sits exactly on corner
// a, (K-1,0) on b, (K-1,K-1) on c and (0,K-1) on d, and the uvs point at texel
// centers. So linear filtering never reads outside a patch, and the border
// texels of two neighbouring patches sit on the same points of the shared
// edge: no seams and no gutters.

import { forTrianglesNear } from './grid.js';

export const K = 5;
const E = K - 1;
const MAX_W = 1024;
const PATCH = K * K * 4; // bytes

// Barycentric weights of the 4 quad corners for every texel, matching how the
// GPU interpolates over the two triangles (a,b,c) and (a,c,d).
const WT = new Float32Array(K * K * 4);
for (let j = 0; j < K; j++)
  for (let i = 0; i < K; i++) {
    const s = i / E, t = j / E, o = 4 * (j * K + i);
    if (s >= t) { WT[o] = 1 - s; WT[o + 1] = s - t; WT[o + 2] = t; }
    else { WT[o] = 1 - t; WT[o + 2] = s; WT[o + 3] = t - s; }
  }

export function atlasLayout(Q) {
  const PR = Math.floor(MAX_W / K);
  return { PR, W: PR * K, H: Math.ceil(Q / PR) * K, Q };
}

// Quad n of the mesh is triangles 2n (a,b,c) and 2n + 1 (a,c,d), each maybe
// flipped to face outward (a stays first); reads a,b,c,d back from them.
export function quadsFromTris(tris) {
  const Q = tris.length / 6, quads = new Uint32Array(Q * 4);
  for (let q = 0; q < Q; q++) {
    const t = 6 * q, a = tris[t], d1 = tris[t + 4], d2 = tris[t + 5];
    // c is on both triangles, b only on the first, d only on the second
    const firstIsC = tris[t + 1] === d1 || tris[t + 1] === d2;
    const c = firstIsC ? tris[t + 1] : tris[t + 2], b = firstIsC ? tris[t + 2] : tris[t + 1];
    quads[4 * q] = a; quads[4 * q + 1] = b; quads[4 * q + 2] = c; quads[4 * q + 3] = d1 === c ? d2 : d1;
  }
  return quads;
}

// Mesh for drawing: every quad gets 4 vertices of its own, for its own uvs.
// quads: a,b,c,d per quad; tris: its two triangles (a,b,c)(a,c,d), possibly flipped.
export function buildRenderMesh(P, N, quads, tris, { PR, W, H, Q }) {
  const pos = new Float32Array(Q * 12), nor = new Float32Array(Q * 12);
  const uv = new Float32Array(Q * 8), index = new Uint32Array(Q * 6);
  const CU = [0, E, E, 0], CV = [0, 0, E, E];
  for (let q = 0; q < Q; q++) {
    const x0 = (q % PR) * K + 0.5, y0 = Math.floor(q / PR) * K + 0.5;
    for (let c = 0; c < 4; c++) {
      const v = 3 * quads[4 * q + c], o = 4 * q + c;
      pos[3 * o] = P[v]; pos[3 * o + 1] = P[v + 1]; pos[3 * o + 2] = P[v + 2];
      nor[3 * o] = N[v]; nor[3 * o + 1] = N[v + 1]; nor[3 * o + 2] = N[v + 2];
      uv[2 * o] = (x0 + CU[c]) / W;
      uv[2 * o + 1] = (y0 + CV[c]) / H;
    }
    for (let k = 0; k < 6; k++) {
      const v = tris[6 * q + k];
      const c = v === quads[4 * q] ? 0 : v === quads[4 * q + 1] ? 1 : v === quads[4 * q + 2] ? 2 : 3;
      index[6 * q + k] = 4 * q + c;
    }
  }
  return { positions: pos, normals: nor, uvs: uv, index };
}

// ---------- painting state ----------

export function createPaint(entry, base) {
  const { W, H, Q } = entry.layout;
  const data = new Uint8Array(W * H * 4);
  for (let i = 0; i < data.length; i += 4) { data[i] = base[0]; data[i + 1] = base[1]; data[i + 2] = base[2]; data[i + 3] = 255; }
  entry.paint = data;
  entry.quadMark = new Uint32Array(Q);
  entry.recordMark = new Uint32Array(Q); // the last record each quad was saved to
  entry.markId = 0;
  entry.dirtyRows = new Uint8Array(H / K); // one flag per row of patches
  entry.twins = null;
}

const markRows = (entry) => entry.dirtyRows.fill(1);

// ---------- undo records: the patches a stroke touched, before it touched them ----------

export function beginRecord(entry) {
  return { kind: 'patches', id: ++entry.markId, ids: [], bytes: new Uint8Array(PATCH * 64), size: 0 };
}

// Saves patch q as it is before rec's action first touches it. Later stamps
// of the same stroke find it saved already.
function recordPatch(entry, rec, q) {
  if (entry.recordMark[q] === rec.id) return;
  entry.recordMark[q] = rec.id;
  const { W, PR } = entry.layout, data = entry.paint;
  if (rec.ids.length * PATCH === rec.bytes.length) {
    const grown = new Uint8Array(rec.bytes.length * 2);
    grown.set(rec.bytes);
    rec.bytes = grown;
  }
  let off = rec.ids.length * PATCH;
  rec.ids.push(q);
  const x0 = (q % PR) * K, y0 = Math.floor(q / PR) * K;
  for (let j = 0; j < K; j++, off += K * 4) {
    const s = ((y0 + j) * W + x0) * 4;
    rec.bytes.set(data.subarray(s, s + K * 4), off);
  }
}

export function endRecord(rec) {
  if (!rec.ids.length) return null;
  rec.bytes = rec.bytes.slice(0, rec.ids.length * PATCH);
  rec.size = rec.bytes.length;
  return rec;
}

export function fullRecord(entry) {
  const bytes = entry.paint.slice();
  return { kind: 'full', bytes, size: bytes.length };
}

export function restore(entry, rec) {
  const data = entry.paint;
  if (rec.kind === 'full') {
    data.set(rec.bytes);
    markRows(entry);
    return;
  }
  const { W, PR } = entry.layout;
  for (let n = 0; n < rec.ids.length; n++) {
    const q = rec.ids[n];
    const x0 = (q % PR) * K, y0 = Math.floor(q / PR) * K;
    let off = n * PATCH;
    for (let j = 0; j < K; j++, off += K * 4) data.set(rec.bytes.subarray(off, off + K * 4), ((y0 + j) * W + x0) * 4);
    entry.dirtyRows[y0 / K] = 1;
  }
}

// ---------- brush ----------

const dist2 = (P, u, v) => (P[u] - P[v]) ** 2 + (P[u + 1] - P[v + 1]) ** 2 + (P[u + 2] - P[v + 2]) ** 2;

// Paints a soft-edged disc of `radius` around p; target is [r,g,b] in sRGB bytes.
export function stamp(entry, p, n, target, radius, rec) {
  const { positions: P, normals: N, quads, paint: data, quadMark: mark } = entry;
  const { PR, W } = entry.layout;
  const id = ++entry.markId;
  const band = Math.max(0.018, radius * 0.12), core = radius - band; // soft edge, ~2-4 texels
  const r2 = radius * radius;
  const [tr, tg, tb] = target;
  const px = p.x, py = p.y, pz = p.z, nx = n.x, ny = n.y, nz = n.z;
  let painted = false;
  forTrianglesNear(entry.grid, px, py, pz, radius, (tri) => {
    const q = tri >> 1;
    if (mark[q] === id) return;
    mark[q] = id;
    const a = 3 * quads[4 * q], b = 3 * quads[4 * q + 1], c = 3 * quads[4 * q + 2], d = 3 * quads[4 * q + 3];
    // skip quads that can't reach the disc: no texel is further from corner a
    // than the furthest other corner
    const ax = P[a] - px, ay = P[a + 1] - py, az = P[a + 2] - pz;
    const far = Math.max(dist2(P, a, b), dist2(P, a, c), dist2(P, a, d));
    const reach = radius + Math.sqrt(far);
    if (ax * ax + ay * ay + az * az > reach * reach) return;

    const x0 = (q % PR) * K, y0 = Math.floor(q / PR) * K;
    let touched = false;
    for (let j = 0, o = 0; j < K; j++) {
      let ti = ((y0 + j) * W + x0) * 4;
      for (let i = 0; i < K; i++, o += 4, ti += 4) {
        const wa = WT[o], wb = WT[o + 1], wc = WT[o + 2], wd = WT[o + 3];
        const dx = wa * P[a] + wb * P[b] + wc * P[c] + wd * P[d] - px;
        const dy = wa * P[a + 1] + wb * P[b + 1] + wc * P[c + 1] + wd * P[d + 1] - py;
        const dz = wa * P[a + 2] + wb * P[b + 2] + wc * P[c + 2] + wd * P[d + 2] - pz;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 > r2) continue;
        // don't bleed through to the far side of thin parts
        const dot = (wa * N[a] + wb * N[b] + wc * N[c] + wd * N[d]) * nx
          + (wa * N[a + 1] + wb * N[b + 1] + wc * N[c + 1] + wd * N[d + 1]) * ny
          + (wa * N[a + 2] + wb * N[b + 2] + wc * N[c + 2] + wd * N[d + 2]) * nz;
        if (dot < -0.15) continue;
        const dist = Math.sqrt(d2);
        let w = dist <= core ? 1 : (radius - dist) / band;
        w = w * w * (3 - 2 * w);
        if (!touched) {
          touched = true;
          if (rec) recordPatch(entry, rec, q);
        }
        data[ti] = (data[ti] + (tr - data[ti]) * w + 0.5) | 0;
        data[ti + 1] = (data[ti + 1] + (tg - data[ti + 1]) * w + 0.5) | 0;
        data[ti + 2] = (data[ti + 2] + (tb - data[ti + 2]) * w + 0.5) | 0;
      }
    }
    if (touched) {
      painted = true;
      entry.dirtyRows[y0 / K] = 1;
    }
  });
  return painted;
}

// ---------- flood fill ----------

// Texels that sit on the same point of the mesh (patch borders) are linked
// into circular lists: twins[t] is the next texel on t's point.
function buildTwins(entry) {
  const { quads, layout: { PR, W, H, Q } } = entry;
  const nv = entry.positions.length / 3;
  // quads around each vertex
  const start = new Uint32Array(nv + 1);
  for (let i = 0; i < quads.length; i++) start[quads[i] + 1]++;
  for (let v = 0; v < nv; v++) start[v + 1] += start[v];
  const fill = start.slice(0, nv), around = new Uint32Array(quads.length);
  for (let i = 0; i < quads.length; i++) around[fill[quads[i]]++] = i >> 2;

  const CI = [0, E, E, 0], CJ = [0, 0, E, E];
  const corner = (q, v) => (quads[4 * q] === v ? 0 : quads[4 * q + 1] === v ? 1 : quads[4 * q + 2] === v ? 2 : quads[4 * q + 3] === v ? 3 : -1);
  // texel m/E of the way from corner cu to corner cv of quad q
  const texel = (q, cu, cv, m) => {
    const i = CI[cu] + (m * (CI[cv] - CI[cu])) / E, j = CJ[cu] + (m * (CJ[cv] - CJ[cu])) / E;
    return (Math.floor(q / PR) * K + j) * W + (q % PR) * K + i;
  };

  const next = new Int32Array(W * H);
  for (let i = 0; i < next.length; i++) next[i] = i;
  // t joins f's list (t is still on its own: each texel is added at most once)
  const join = (f, t) => { next[t] = next[f]; next[f] = t; };

  for (let q = 0; q < Q; q++)
    for (let cu = 0; cu < 4; cu++) {
      const u = quads[4 * q + cu];
      // corner: joins the corner texel of the first quad around u
      const q0 = around[start[u]];
      if (q0 !== q) join(texel(q0, corner(q0, u), corner(q0, u), 0), texel(q, cu, cu, 0));
      // edge u-v: its inner texels join those of the first quad sharing the edge
      const cv = (cu + 1) & 3, v = quads[4 * q + cv];
      for (let e = start[u]; e < start[u + 1]; e++) {
        const q2 = around[e];
        if (q2 >= q) break; // only quads before q; q itself ends the search
        const c2v = corner(q2, v);
        if (c2v < 0) continue;
        const c2u = corner(q2, u);
        if (((c2u + 1) & 3) !== c2v && ((c2v + 1) & 3) !== c2u) continue; // v not next to u in q2
        for (let m = 1; m < E; m++) join(texel(q2, c2u, c2v, m), texel(q, cu, cv, m));
        break;
      }
    }
  return next;
}

// Writes t's neighbours into out (texels next to it in its patch, and its
// twins in other patches); returns how many.
function neighbours(t, W, twins, out) {
  let n = 0;
  const x = t % W, i = x % K, j = ((t - x) / W) % K;
  if (i > 0) out[n++] = t - 1;
  if (i < E) out[n++] = t + 1;
  if (j > 0) out[n++] = t - W;
  if (j < E) out[n++] = t + W;
  for (let u = twins[t]; u !== t && n < out.length; u = twins[u]) out[n++] = u;
  return n;
}

// Nearest texel of quad q to point p.
export function nearestTexel(entry, q, p) {
  const { positions: P, quads, layout: { PR, W } } = entry;
  const a = 3 * quads[4 * q], b = 3 * quads[4 * q + 1], c = 3 * quads[4 * q + 2], d = 3 * quads[4 * q + 3];
  const at = (w, k) => WT[w] * P[a + k] + WT[w + 1] * P[b + k] + WT[w + 2] * P[c + k] + WT[w + 3] * P[d + k];
  let best = Infinity, bi = 0;
  for (let o = 0; o < K * K; o++) {
    const w = 4 * o;
    const d2 = (at(w, 0) - p.x) ** 2 + (at(w, 1) - p.y) ** 2 + (at(w, 2) - p.z) ** 2;
    if (d2 < best) { best = d2; bi = o; }
  }
  return (Math.floor(q / PR) * K + Math.floor(bi / K)) * W + (q % PR) * K + (bi % K);
}

// ref: the paint just before the fill (also kept as the undo record).
export function floodFill(entry, seed, target, ref) {
  entry.twins ||= buildTwins(entry);
  const { twins, layout: { W, H } } = entry;
  const C = entry.paint;
  const tr = target[0], tg = target[1], tb = target[2];
  const nb = new Int32Array(32);
  const s4 = 4 * seed;
  const sr = ref[s4], sg = ref[s4 + 1], sb = ref[s4 + 2];
  const tol = 0.035 * 255 * 255;
  const seen = new Uint8Array(W * H);
  // breadth first: the queue ends up holding every filled texel
  const queue = new Int32Array(W * H);
  let head = 0, tail = 0;
  let ring = []; // texels just outside the region
  queue[tail++] = seed;
  seen[seed] = 1;
  while (head < tail) {
    const v = queue[head++];
    C[4 * v] = tr; C[4 * v + 1] = tg; C[4 * v + 2] = tb;
    const n = neighbours(v, W, twins, nb);
    for (let e = 0; e < n; e++) {
      const u = nb[e];
      if (seen[u]) continue;
      const dr = ref[4 * u] - sr, dg = ref[4 * u + 1] - sg, db = ref[4 * u + 2] - sb;
      if (dr * dr + dg * dg + db * db < tol) { seen[u] = 1; queue[tail++] = u; }
      else { seen[u] = 3; ring.push(u); }
    }
    seen[v] = 2; // filled
  }

  // Soft brush edges are blends of the seed color and some other color `o`.
  // Re-blend the rings around the region with the fill color instead.
  const PASSES = 6; // a soft edge is up to ~6 texels wide
  for (let pass = 0; pass < PASSES && ring.length; pass++) {
    const next = [];
    for (const u of ring) {
      const n = neighbours(u, W, twins, nb);
      let o = u, od = -1;
      for (let e = -1; e < n; e++) {
        const q = e < 0 ? u : nb[e];
        const d = (ref[4 * q] - sr) ** 2 + (ref[4 * q + 1] - sg) ** 2 + (ref[4 * q + 2] - sb) ** 2;
        if (d > od) { od = d; o = q; }
        if (pass < PASSES - 1 && !seen[q]) { seen[q] = 3; next.push(q); }
      }
      if (od < 1e-4 * 255 * 255) continue;
      const or = ref[4 * o] - sr, og = ref[4 * o + 1] - sg, ob = ref[4 * o + 2] - sb;
      let w = ((ref[4 * u] - sr) * or + (ref[4 * u + 1] - sg) * og + (ref[4 * u + 2] - sb) * ob) / od;
      if (w >= 0.97) continue;
      w = Math.max(0, w);
      C[4 * u] = (tr + w * (ref[4 * o] - tr) + 0.5) | 0;
      C[4 * u + 1] = (tg + w * (ref[4 * o + 1] - tg) + 0.5) | 0;
      C[4 * u + 2] = (tb + w * (ref[4 * o + 2] - tb) + 0.5) | 0;
    }
    ring = next;
  }
  markRows(entry);
}

export function fillAll(entry, color) {
  const C = entry.paint;
  for (let i = 0; i < C.length; i += 4) { C[i] = color[0]; C[i + 1] = color[1]; C[i + 2] = color[2]; }
  markRows(entry);
}

// ---------- saving ----------

export function packRGB(entry) {
  const C = entry.paint, out = new Uint8Array((C.length / 4) * 3);
  for (let i = 0, o = 0; i < C.length; i += 4, o += 3) { out[o] = C[i]; out[o + 1] = C[i + 1]; out[o + 2] = C[i + 2]; }
  return out;
}

export function unpackRGB(entry, rgb) {
  const C = entry.paint;
  if (rgb.length * 4 !== C.length * 3) return false;
  for (let i = 0, o = 0; i < C.length; i += 4, o += 3) { C[i] = rgb[o]; C[i + 1] = rgb[o + 1]; C[i + 2] = rgb[o + 2]; }
  markRows(entry);
  return true;
}

const toSRGB = (l) => (l <= 0.0031308 ? 12.92 * l : 1.055 * Math.pow(l, 1 / 2.4) - 0.055);

// Paintings saved before the atlas: linear vertex colors as bytes, one rgb per
// vertex. Interpolated over each quad exactly like the GPU used to draw them.
export function bakeVertexColors(entry, bytes) {
  const { quads, layout: { PR, W, Q } } = entry;
  const C = entry.paint;
  const fine = new Uint8Array(4096); // linear -> sRGB bytes
  for (let i = 0; i < 4096; i++) fine[i] = Math.round(toSRGB(i / 4095) * 255);
  for (let q = 0; q < Q; q++) {
    const a = 3 * quads[4 * q], b = 3 * quads[4 * q + 1], c = 3 * quads[4 * q + 2], d = 3 * quads[4 * q + 3];
    const x0 = (q % PR) * K, y0 = Math.floor(q / PR) * K;
    for (let o = 0; o < K * K; o++) {
      const w = 4 * o, ti = ((y0 + Math.floor(o / K)) * W + x0 + (o % K)) * 4;
      for (let k = 0; k < 3; k++) {
        const l = (WT[w] * bytes[a + k] + WT[w + 1] * bytes[b + k] + WT[w + 2] * bytes[c + k] + WT[w + 3] * bytes[d + k]) / 255;
        C[ti + k] = fine[Math.round(Math.min(1, Math.max(0, l)) * 4095)];
      }
    }
  }
  markRows(entry);
}
