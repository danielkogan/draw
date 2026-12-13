// Carries a model's skin detail over to its remeshed dino. The model's normal
// map holds the wrinkles and folds; its occlusion map darkens the creases. A
// model sculpted finely enough to do without a normal map has them in its own
// surface, so there the normals of that surface are used as they are.
// Both are sampled for every texel of the paint atlas (see paint.js), at the
// point of the model nearest to that texel, and stored as one RGB image laid
// out like the atlas: the texel's normal in object space, scaled by its
// occlusion (so the vector is shorter in creases). skin.js reads it back.

import { atlasLayout, quadsFromTris, K, WT } from '../paint.js';
import { decodePng, encodePng } from './png.mjs';

// The darkest a crease may get, so paint never turns black in one.
const MIN_OCCLUSION = 0.35;

// mesh: { positions, normals, indices } of the dino. model: from readGlb, placed
// like the dino (positions, normals, tangents, uvs, indices without the eyes).
// Returns PNG bytes.
export function bakeRelief(mesh, model, normalPng, occlusionPng) {
  const nmap = normalPng ? decodePng(normalPng) : null, omap = occlusionPng ? decodePng(occlusionPng) : null;
  const tris = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices);
  const quads = quadsFromTris(tris);
  const { PR, W, H, Q } = atlasLayout(quads.length / 4);
  const near = nearestOn(model);
  const out = new Uint8Array(W * H * 3);
  const MP = mesh.positions, MN = mesh.normals;
  const p = [0, 0, 0], n = [0, 0, 0];
  let far = 0;

  for (let q = 0; q < Q; q++) {
    const x0 = (q % PR) * K, y0 = Math.floor(q / PR) * K;
    for (let t = 0; t < K * K; t++) {
      // the texel's point and normal on the dino
      p.fill(0); n.fill(0);
      for (let c = 0; c < 4; c++) {
        const w = WT[4 * t + c], v = 3 * quads[4 * q + c];
        for (let a = 0; a < 3; a++) { p[a] += w * MP[v + a]; n[a] += w * MN[v + a]; }
      }
      const hit = near(p, n);
      if (hit.d2 > 0.05 * 0.05) far++;
      const r = shade(model, hit, nmap, omap);
      const o = 3 * ((y0 + Math.floor(t / K)) * W + x0 + (t % K));
      for (let a = 0; a < 3; a++) out[o + a] = Math.round((r[a] * 0.5 + 0.5) * 255);
    }
  }
  if (far) console.warn(`  relief: ${far} texels are more than 0.05 from the model`);
  return encodePng(W, H, out);
}

// The model's normal (with its normal map) times its occlusion at a hit.
function shade({ normals: N, tangents: T, uvs: UV, indices: I }, { tri, b }, nmap, omap) {
  const vs = [I[3 * tri], I[3 * tri + 1], I[3 * tri + 2]];
  const n = [0, 0, 0], t = [0, 0, 0], uv = [0, 0];
  if (!nmap) {
    for (let k = 0; k < 3; k++) for (let a = 0; a < 3; a++) n[a] += b[k] * N[3 * vs[k] + a];
    if (omap) for (let k = 0; k < 3; k++) { uv[0] += b[k] * UV[2 * vs[k]]; uv[1] += b[k] * UV[2 * vs[k] + 1]; }
    norm(n);
    return occlude(n, omap, uv);
  }
  for (let k = 0; k < 3; k++) {
    const v = vs[k];
    for (let a = 0; a < 3; a++) { n[a] += b[k] * N[3 * v + a]; t[a] += b[k] * T[4 * v + a]; }
    uv[0] += b[k] * UV[2 * v]; uv[1] += b[k] * UV[2 * v + 1];
  }
  norm(n);
  // tangent made perpendicular to the normal; bitangent from glTF's handedness
  const tn = dot(t, n);
  for (let a = 0; a < 3; a++) t[a] -= tn * n[a];
  norm(t);
  const s = T[4 * vs[0] + 3] < 0 ? -1 : 1;
  const bt = [s * (n[1] * t[2] - n[2] * t[1]), s * (n[2] * t[0] - n[0] * t[2]), s * (n[0] * t[1] - n[1] * t[0])];

  const m = sample(nmap, uv);
  const mx = (m[0] / 255) * 2 - 1, my = (m[1] / 255) * 2 - 1, mz = (m[2] / 255) * 2 - 1;
  const r = [0, 1, 2].map((a) => mx * t[a] + my * bt[a] + mz * n[a]);
  norm(r);
  return occlude(r, omap, uv);
}

function occlude(r, omap, uv) {
  const ao = omap ? Math.max(MIN_OCCLUSION, sample(omap, uv)[0] / 255) : 1;
  return r.map((x) => x * ao);
}

// Bilinear, wrapping like glTF's default sampler. uv (0,0) is the image's top left.
export function sample({ width: w, height: h, channels: ch, data }, [u, v]) {
  const fx = u * w - 0.5, fy = v * h - 0.5;
  const x = Math.floor(fx), y = Math.floor(fy), ax = fx - x, ay = fy - y;
  const wrap = (i, n) => ((i % n) + n) % n;
  const x0 = wrap(x, w), x1 = wrap(x + 1, w), y0 = wrap(y, h), y1 = wrap(y + 1, h);
  const out = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const at = (xx, yy) => data[(yy * w + xx) * ch + Math.min(c, ch - 1)];
    out[c] = (1 - ay) * ((1 - ax) * at(x0, y0) + ax * at(x1, y0)) + ay * ((1 - ax) * at(x0, y1) + ax * at(x1, y1));
  }
  return out;
}

// Finds the model's triangle nearest to a point, preferring triangles that face
// the same way as the dino there (so a texel on one side of a thin frill
// doesn't take the other side's skin). Returns { tri, b: barycentrics, d2 }.
export function nearestOn({ positions: P, normals: N, indices: I }) {
  // small enough for a cell to hold few triangles, however fine the model is
  let area = 0;
  for (let t = 0; t < I.length; t += 3) {
    const a = 3 * I[t], b = 3 * I[t + 1], c = 3 * I[t + 2];
    const u = [0, 1, 2].map((k) => P[b + k] - P[a + k]), v = [0, 1, 2].map((k) => P[c + k] - P[a + k]);
    area += Math.hypot(u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]) / 2;
  }
  const CELL = Math.min(0.05, 4 * Math.sqrt(area / (I.length / 3)));
  const cells = new Map();
  const key = (i, j, k) => `${i},${j},${k}`;
  const T = I.length / 3;
  for (let t = 0; t < T; t++) {
    const lo = [0, 0, 0], hi = [0, 0, 0];
    for (let a = 0; a < 3; a++) {
      const xs = [P[3 * I[3 * t] + a], P[3 * I[3 * t + 1] + a], P[3 * I[3 * t + 2] + a]];
      lo[a] = Math.floor(Math.min(...xs) / CELL); hi[a] = Math.floor(Math.max(...xs) / CELL);
    }
    for (let k = lo[2]; k <= hi[2]; k++)
      for (let j = lo[1]; j <= hi[1]; j++)
        for (let i = lo[0]; i <= hi[0]; i++) {
          const kk = key(i, j, k);
          if (!cells.has(kk)) cells.set(kk, []);
          cells.get(kk).push(t);
        }
  }
  const b = [0, 0, 0];
  const seen = new Int32Array(T).fill(-1);
  let query = 0;
  return (p, n) => {
    query++;
    const ci = Math.floor(p[0] / CELL), cj = Math.floor(p[1] / CELL), ck = Math.floor(p[2] / CELL);
    let best = { tri: -1, b: [1, 0, 0], d2: Infinity }, bestScore = Infinity;
    // every triangle within r cells has been seen, so a hit that close is the nearest
    for (let r = 1; r < 64; r *= 2) {
      for (let k = ck - r; k <= ck + r; k++)
        for (let j = cj - r; j <= cj + r; j++)
          for (let i = ci - r; i <= ci + r; i++)
            for (const t of cells.get(key(i, j, k)) || []) {
              if (seen[t] === query) continue;
              seen[t] = query;
              const d2 = closest(p, P, I, t, b);
              let fn = 0;
              for (let c = 0; c < 3; c++) {
                const v = 3 * I[3 * t + c];
                fn += b[c] * (N[v] * n[0] + N[v + 1] * n[1] + N[v + 2] * n[2]);
              }
              // facing away costs as much as being 0.1 further off
              const score = fn < 0 ? (Math.sqrt(d2) + 0.1) ** 2 : d2;
              if (score >= bestScore) continue;
              bestScore = score; best = { tri: t, b: [...b], d2 };
            }
      if (bestScore <= (r * CELL) ** 2) break;
    }
    return best;
  };
}

// Squared distance from p to triangle t, and the barycentrics of the closest
// point in b (Ericson, Real-Time Collision Detection 5.1.5).
function closest(p, P, I, t, b) {
  const a = 3 * I[3 * t], bb = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
  const ab = [P[bb] - P[a], P[bb + 1] - P[a + 1], P[bb + 2] - P[a + 2]];
  const ac = [P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]];
  const ap = [p[0] - P[a], p[1] - P[a + 1], p[2] - P[a + 2]];
  const d1 = dot(ab, ap), d2 = dot(ac, ap);
  let v = 0, w = 0;
  if (d1 <= 0 && d2 <= 0) { /* a */ }
  else {
    const bp = [p[0] - P[bb], p[1] - P[bb + 1], p[2] - P[bb + 2]];
    const d3 = dot(ab, bp), d4 = dot(ac, bp);
    const cp = [p[0] - P[c], p[1] - P[c + 1], p[2] - P[c + 2]];
    const d5 = dot(ab, cp), d6 = dot(ac, cp);
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) v = 1;
    else if (d6 >= 0 && d5 <= d6) w = 1;
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) v = d1 / (d1 - d3);
    else if (vb <= 0 && d2 >= 0 && d6 <= 0) w = d2 / (d2 - d6);
    else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { w = (d4 - d3) / (d4 - d3 + (d5 - d6)); v = 1 - w; }
    else { const den = 1 / (va + vb + vc); v = vb * den; w = vc * den; }
  }
  b[0] = 1 - v - w; b[1] = v; b[2] = w;
  let d = 0;
  for (let k = 0; k < 3; k++) {
    const q = P[a + k] + v * ab[k] + w * ac[k] - p[k];
    d += q * q;
  }
  return d;
}

const dot = (x, y) => x[0] * y[0] + x[1] * y[1] + x[2] * y[2];
function norm(x) {
  const l = Math.hypot(x[0], x[1], x[2]) || 1;
  x[0] /= l; x[1] /= l; x[2] /= l;
}
