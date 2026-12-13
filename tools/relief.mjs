// Carries a model's skin detail over to its remeshed dino. The model's normal
// map holds the wrinkles and folds; its occlusion map darkens the creases.
// Both are sampled for every texel of the relief atlas, at the point of the
// model nearest to that texel, and stored as one RGB image: the texel's normal
// in object space, scaled by its shade (so the vector is shorter in creases).
// skin.js reads it back. A model without a normal map is taken to have its
// folds sculpted into its surface, and the normals of that surface are used.
//
// Some models draw their fine scales into the colors only. With `scales: true`
// those are carried over too: where the model's color is darker than the skin
// around it there is a groove, so it is both shaded and sunk in the normal.
//
// The relief atlas has a patch of R x R texels for every quad of the mesh, in
// the same order as the paint atlas (see paint.js) and like it with the outer
// texels on the quad's edges. R is paint.js's K, or FINE for scales.
//
//   node tools/relief.mjs            every dino with relief: true in its model
//   node tools/relief.mjs trex       only these
//
// It bakes against the mesh already in meshes/<id>.bin, so it never changes the
// mesh (and never loses paintings). tools/bake.mjs calls it too after rebaking
// a mesh, as the relief must match the mesh.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { atlasLayout, quadsFromTris, K } from '../paint.js';
import { decodeMesh } from '../meshfile.js';
import { decodePng, encodePng, toPng } from './png.mjs';
import { readGlb, placeModel, groupIs } from './meshsdf.mjs';

// The darkest a crease may get, so paint never turns black in one.
const MIN_OCCLUSION = 0.35;

// Patch size with scales. A power of 2, so skin.js can use mip levels.
const FINE = 8;
// How far from a texel its color is compared, in units: about a texel of FINE.
export const TAP = 0.003;
// The skin a texel is compared with: this many rounds of averaging over the
// mesh, whose vertices are some 0.025 apart.
const SMOOTH = 6;
// How much lighter than the skin around it a scale has to be to count as fully
// lit, how strongly grooves darken, and how deep they are (in units).
const LIT = 1.12, CONTRAST = 1.7, DEPTH = 0.006;

// Writes meshes/<id>-relief.png for the dino `def`, whose mesh is `mesh`
// ({ positions, normals, indices }).
export function bakeReliefFor(id, def, mesh) {
  const started = performance.now();
  const { file, eyes: eyeMat, scales, pose } = def.model;
  const glb = readGlb(readFileSync(new URL(`../${file}`, import.meta.url)), pose);
  if (!(glb.normals && glb.uvs)) throw new Error(`${file} lacks the normals or uvs a relief needs`);
  placeModel(glb.positions, def.model, [[glb.normals, 3], ...(glb.tangents ? [[glb.tangents, 4]] : [])]);

  // the model's triangles without the eyes (as in takeEyes), and the textures
  // of each one
  const skins = new Map(), tris = [], skinOf = [], colorOf = [];
  for (const gr of glb.groups) {
    if (eyeMat && groupIs(gr, eyeMat)) continue;
    if (!skins.has(gr.material)) {
      const image = (slot) => {
        const bytes = glb.texture(gr.material, slot);
        return bytes ? decodePng(toPng(bytes)) : null;
      };
      const skin = { normal: image('normalTexture'), occlusion: image('occlusionTexture'), color: scales ? image('baseColorTexture') : null };
      if (!skin.normal) console.log(`  ${file}: material ${gr.material} has no normal map, so its relief comes from the surface`);
      if (scales) for (const k of Object.keys(skin)) if (skin[k]) fillAround(skin[k], glb, gr.material);
      skins.set(gr.material, skin);
    }
    const skin = skins.get(gr.material);
    if (skin.normal && !gr.tangents) throw new Error(`${file}: ${gr.material} has no tangents for its normal map`);
    for (let k = 0; k < gr.count; k++) {
      tris.push(...glb.indices.subarray(3 * (gr.first + k), 3 * (gr.first + k) + 3));
      skinOf.push(skin);
      colorOf.push(skin.color);
    }
  }
  const png = bakeRelief(mesh, { ...glb, indices: new Uint32Array(tris) }, skinOf, scales ? colorOf : null);
  writeFileSync(new URL(`../meshes/${id}-relief.png`, import.meta.url), png);
  console.log(`  ${id}-relief.png ${(png.length / 1024).toFixed(0)} KB, baked in ${((performance.now() - started) / 1000).toFixed(1)} s`);
}

// mesh: the dino. model: placed like the dino (positions, normals, tangents,
// uvs, indices). skinOf[t]: the { normal, occlusion } images of its triangle t;
// colorOf[t]: its color image, or colorOf null for no scales. Returns PNG bytes.
function bakeRelief(mesh, model, skinOf, colorOf) {
  const tris = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices);
  const quads = quadsFromTris(tris);
  const { PR, H: paintH, Q } = atlasLayout(quads.length / 4);
  const R = colorOf ? FINE : K;
  const W = PR * R, H = (paintH / K) * R;
  const near = nearestOn(model);
  const out = new Uint8Array(W * H * 3);
  const MP = mesh.positions, MN = mesh.normals;
  const p = [0, 0, 0], n = [0, 0, 0];
  let far = 0;

  // the weights of a quad's corners at texel t (as WT in paint.js)
  const corners = Array.from({ length: R * R }, (_, t) => {
    const s = (t % R) / (R - 1), u = Math.floor(t / R) / (R - 1);
    return s >= u ? [1 - s, s - u, u, 0] : [1 - u, 0, s, u - s];
  });
  const eachTexel = (fn) => {
    for (let q = 0; q < Q; q++)
      for (let t = 0; t < R * R; t++) {
        p.fill(0); n.fill(0);
        for (let c = 0; c < 4; c++) {
          const w = corners[t][c], v = 3 * quads[4 * q + c];
          for (let a = 0; a < 3; a++) { p[a] += w * MP[v + a]; n[a] += w * MN[v + a]; }
        }
        fn(q, t);
      }
  };

  const normals = new Float32Array(Q * R * R * 3); // scaled by the occlusion
  // lightness at the texel (averaged a little), and how it changes along the
  // two directions of frame(n)
  const light = colorOf && new Float32Array(Q * R * R), slope = colorOf && new Float32Array(Q * R * R * 2);
  eachTexel((q, t) => {
    const i = q * R * R + t;
    const hit = near(p, n);
    if (hit.d2 > 0.05 * 0.05) far++;
    normals.set(modelNormal(model, hit, skinOf[hit.tri]), 3 * i);
    if (!colorOf) return;
    const [c, d] = frame(n);
    const at = (s, dir) => lightness(colorAt(near(p.map((x, a) => x + s * TAP * dir[a]), n), model, colorOf));
    const c1 = at(1, c), c0 = at(-1, c), d1 = at(1, d), d0 = at(-1, d);
    light[i] = (lightness(colorAt(hit, model, colorOf)) + c1 + c0 + d1 + d0) / 5;
    slope[2 * i] = (c1 - c0) / (2 * TAP); slope[2 * i + 1] = (d1 - d0) / (2 * TAP);
  });
  const around = colorOf && smoothLight(light, quads, MP.length / 3, R);

  eachTexel((q, t) => {
    const i = q * R * R + t;
    const r = [normals[3 * i], normals[3 * i + 1], normals[3 * i + 2]];
    if (colorOf) {
      let mean = 0;
      for (let c = 0; c < 4; c++) mean += corners[t][c] * around[quads[4 * q + c]];
      const shade = Math.min(1, light[i] / mean / LIT) ** CONTRAST;
      const occlusion = Math.hypot(...r);
      const [c, d] = frame(n);
      for (let a = 0; a < 3; a++)
        r[a] = r[a] / occlusion - (DEPTH / mean) * (slope[2 * i] * c[a] + slope[2 * i + 1] * d[a]);
      norm(r);
      for (let a = 0; a < 3; a++) r[a] *= Math.max(MIN_OCCLUSION, occlusion * shade);
    }
    const o = 3 * ((Math.floor(q / PR) * R + Math.floor(t / R)) * W + (q % PR) * R + (t % R));
    for (let a = 0; a < 3; a++) out[o + a] = Math.round((r[a] * 0.5 + 0.5) * 255);
  });
  if (far) console.warn(`  relief: ${far} texels are more than 0.05 from the model`);
  return encodePng(W, H, out);
}

// Perceived, 0-1; never 0, as it is divided by.
const lightness = (rgb) => Math.max(0.02, (0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2]) / 255);

// The lightness of the skin around every vertex of the dino. Averaged over the
// mesh and not in the model's texture, where neighbouring skin is cut apart.
function smoothLight(light, quads, nv, R) {
  let v = new Float32Array(nv);
  const count = new Uint16Array(nv);
  for (let q = 0; q < quads.length / 4; q++) {
    let mean = 0;
    for (let t = 0; t < R * R; t++) mean += light[q * R * R + t];
    for (let c = 0; c < 4; c++) { v[quads[4 * q + c]] += mean / (R * R); count[quads[4 * q + c]]++; }
  }
  for (let i = 0; i < nv; i++) v[i] /= count[i] || 1;
  for (let round = 0; round < SMOOTH; round++) {
    const next = new Float32Array(nv);
    for (let q = 0; q < quads.length; q += 4) {
      const mean = (v[quads[q]] + v[quads[q + 1]] + v[quads[q + 2]] + v[quads[q + 3]]) / 4;
      for (let c = 0; c < 4; c++) next[quads[q + c]] += mean;
    }
    for (let i = 0; i < nv; i++) next[i] /= count[i] || 1;
    v = next;
  }
  return v;
}

// Two directions along the surface with normal n, at right angles. They only
// depend on n, so quads agree on them along a shared edge.
export function frame(n) {
  const u = [...n];
  norm(u);
  const c = Math.abs(u[1]) < 0.9 ? [u[2], 0, -u[0]] : [0, -u[2], u[1]];
  norm(c);
  return [c, [u[1] * c[2] - u[2] * c[1], u[2] * c[0] - u[0] * c[2], u[0] * c[1] - u[1] * c[0]]];
}

// The model's color at a hit of nearestOn; white where it has no texture.
export function colorAt({ tri, b }, { uvs: UV, indices: I }, texOf) {
  if (!texOf[tri]) return [255, 255, 255];
  const uv = [0, 0];
  for (let k = 0; k < 3; k++) {
    const v = I[3 * tri + k];
    uv[0] += b[k] * UV[2 * v]; uv[1] += b[k] * UV[2 * v + 1];
  }
  return sample(texOf[tri], uv);
}

// Spreads the colors of a material's texture a few pixels past the edges of its
// uv islands, in place. Textures are often plain black right next to them, and
// that would show on the dino as dark seams.
export function fillAround(image, { uvs, indices, groups }, material) {
  const { width: w, height: h, channels: ch, data } = image;
  let known = new Uint8Array(w * h);
  for (const gr of groups) {
    if (gr.material !== material) continue;
    for (let t = gr.first; t < gr.first + gr.count; t++) {
      const [ax, ay, bx, by, cx, cy] = [0, 1, 2].flatMap((k) => {
        const v = indices[3 * t + k];
        return [uvs[2 * v] * w - 0.5, uvs[2 * v + 1] * h - 0.5];
      });
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (!area) continue;
      for (let y = Math.max(0, Math.ceil(Math.min(ay, by, cy))); y <= Math.min(h - 1, Math.max(ay, by, cy)); y++)
        for (let x = Math.max(0, Math.ceil(Math.min(ax, bx, cx))); x <= Math.min(w - 1, Math.max(ax, bx, cx)); x++) {
          const wb = ((x - ax) * (cy - ay) - (y - ay) * (cx - ax)) / area;
          const wc = ((bx - ax) * (y - ay) - (by - ay) * (x - ax)) / area;
          if (wb >= 0 && wc >= 0 && wb + wc <= 1) known[y * w + x] = 1;
        }
    }
  }
  const beside = (o) => {
    const x = o % w;
    return [x ? o - 1 : o, x < w - 1 ? o + 1 : o, o >= w ? o - w : o, o < w * (h - 1) ? o + w : o];
  };
  // the outermost pixels are already mixed with what is next to the island
  const inner = known.slice();
  for (let o = 0; o < known.length; o++) if (known[o] && beside(o).some((k) => !known[k])) inner[o] = 0;
  known = inner;
  for (let pass = 0; pass < 5; pass++) {
    const next = known.slice();
    for (let o = 0; o < known.length; o++) {
      if (known[o]) continue;
      const from = beside(o).filter((k) => known[k]);
      if (!from.length) continue;
      for (let c = 0; c < ch; c++) data[o * ch + c] = from.reduce((s, k) => s + data[k * ch + c], 0) / from.length;
      next[o] = 1;
    }
    known = next;
  }
  return image;
}

// The model's normal (with its normal map, if any) times its occlusion at a hit.
function modelNormal({ normals: N, tangents: T, uvs: UV, indices: I }, { tri, b }, { normal: nmap, occlusion: omap }) {
  const vs = [I[3 * tri], I[3 * tri + 1], I[3 * tri + 2]];
  const n = [0, 0, 0], t = [0, 0, 0], uv = [0, 0];
  for (let k = 0; k < 3; k++) {
    const v = vs[k];
    for (let a = 0; a < 3; a++) { n[a] += b[k] * N[3 * v + a]; if (nmap) t[a] += b[k] * T[4 * v + a]; }
    uv[0] += b[k] * UV[2 * v]; uv[1] += b[k] * UV[2 * v + 1];
  }
  norm(n);
  const ao = omap ? Math.max(MIN_OCCLUSION, sample(omap, uv)[0] / 255) : 1;
  if (!nmap) return n.map((x) => x * ao);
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

// ---------- command line ----------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { DINOS } = await import('../dinos.js');
  const args = process.argv.slice(2);
  for (const id of args) if (!DINOS[id]?.model?.relief) throw new Error(`${id} has no model with relief: true`);
  for (const id of args.length ? args : Object.keys(DINOS).filter((x) => DINOS[x].model?.relief)) {
    const bin = readFileSync(new URL(`../meshes/${id}.bin`, import.meta.url));
    console.log(id);
    bakeReliefFor(id, DINOS[id], decodeMesh(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength)));
  }
}
