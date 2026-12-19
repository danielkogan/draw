// Turns a model file (.glb) into a signed distance field, so it can be meshed
// with the same surface nets as the procedural dinos and painted the same way.
//
// Models from the web are rarely one clean closed surface: eyes, teeth and
// tongue are separate pieces stuck into the body, and some pieces have holes.
// So inside/outside is decided per piece (inside any piece = inside), and for
// each point by a vote of rays along x, y and z; a ray that crosses a piece an
// odd number of times went through a hole and doesn't vote.

import { readFileSync } from 'node:fs';

// Reads the model of a dino (`model` in dinos.js) with its parts that aren't
// wanted left out: every group that `drop` names (feathers drawn on flat cards,
// other animals in the scene), and then every loose piece that doesn't touch a
// group that `body` names (the claws of those other animals).
export function loadModel({ file, pose, drop, body }) {
  const glb = readGlb(readFileSync(new URL(`../${file}`, import.meta.url)), pose);
  return drop || body ? dropParts(glb, drop, body) : glb;
}

// ---------- GLB reading ----------

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const ARRAYS = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const NORM = { 5120: 127, 5121: 255, 5122: 32767, 5123: 65535 };

// All triangles of the default scene, in world space, posed as the file is
// (skinned meshes are skinned with the pose of their joints). `groups` says
// which triangles came from which primitive: { material, node, first, count, tangents }.
// normals and uvs come along when every primitive has them, tangents (xyz +
// handedness) when any has (zeros elsewhere; see `tangents` of its group), and texture(material, slot) gives the bytes of a
// material's image, e.g. texture('skin', 'normalTexture'); color(material) is
// its base color factor (linear rgb). `pose` ({ animation, time }) puts an
// animated model into the pose it has `time` seconds into that animation.
export function readGlb(bytes, pose) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 0x46546c67) throw new Error('not a .glb file');
  let off = 12, json = null, bin = null;
  while (off < bytes.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    const chunk = bytes.subarray(off + 8, off + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(chunk));
    else if (type === 0x004e4942) bin = chunk;
    off += 8 + len;
  }
  const g = json;
  for (const ext of g.extensionsRequired || [])
    if (ext !== 'KHR_mesh_quantization' && ext !== 'KHR_materials_emissive_strength' && !ext.startsWith('KHR_texture') && !ext.startsWith('KHR_materials'))
      throw new Error(`model needs ${ext}, which isn't supported (re-export it without compression)`);

  const read = (ai) => {
    const a = g.accessors[ai];
    if (a.sparse) throw new Error('sparse accessors are not supported');
    const n = COMPONENTS[a.type], T = ARRAYS[a.componentType];
    const out = new Float32Array(a.count * n);
    if (a.bufferView === undefined) return out;
    const bv = g.bufferViews[a.bufferView];
    const stride = bv.byteStride || n * T.BYTES_PER_ELEMENT;
    const base = bin.byteOffset + (bv.byteOffset || 0) + (a.byteOffset || 0);
    const view = new DataView(bin.buffer);
    const get = {
      5120: (o) => view.getInt8(o), 5121: (o) => view.getUint8(o), 5122: (o) => view.getInt16(o, true),
      5123: (o) => view.getUint16(o, true), 5125: (o) => view.getUint32(o, true), 5126: (o) => view.getFloat32(o, true),
    }[a.componentType];
    const scale = a.normalized ? 1 / NORM[a.componentType] : 1;
    for (let i = 0; i < a.count; i++)
      for (let c = 0; c < n; c++) out[i * n + c] = get(base + i * stride + c * T.BYTES_PER_ELEMENT) * scale;
    return out;
  };

  if (pose) poseNodes(g, read, pose);

  // world matrices (column-major 4x4)
  const world = new Array(g.nodes.length);
  const visit = (ni, parent) => {
    const nd = g.nodes[ni];
    world[ni] = mul(parent, nd.matrix || trs(nd.translation, nd.rotation, nd.scale));
    for (const c of nd.children || []) visit(c, world[ni]);
  };
  const scene = g.scenes[g.scene || 0];
  for (const r of scene.nodes) visit(r, IDENTITY);

  const pos = [], nrm = [], tan = [], uvs = [], idx = [], groups = [];
  let hasN = true, hasT = false, hasUv = true;
  const ownUvs = new Set(); // 'material/n' for uv sets that differ from the first
  world.forEach((W, ni) => {
    if (!W) return;
    const nd = g.nodes[ni];
    if (nd.mesh === undefined) return;
    let joints = null;
    if (nd.skin !== undefined) {
      const skin = g.skins[nd.skin];
      const ibm = skin.inverseBindMatrices !== undefined ? read(skin.inverseBindMatrices) : null;
      joints = skin.joints.map((j, k) => mul(world[j], ibm ? ibm.subarray(16 * k, 16 * k + 16) : IDENTITY));
    }
    for (const p of g.meshes[nd.mesh].primitives) {
      if ((p.mode ?? 4) !== 4) continue; // triangles only
      const P = read(p.attributes.POSITION);
      const J = joints && p.attributes.JOINTS_0 !== undefined ? read(p.attributes.JOINTS_0) : null;
      const Wt = J ? read(p.attributes.WEIGHTS_0) : null;
      const A = p.attributes;
      const N = A.NORMAL !== undefined ? read(A.NORMAL) : null;
      const T = A.TANGENT !== undefined ? read(A.TANGENT) : null;
      const UV = A.TEXCOORD_0 !== undefined ? read(A.TEXCOORD_0) : null;
      hasN &&= !!N; hasT ||= !!T; hasUv &&= !!UV;
      const material = g.materials?.[p.material]?.name || '';
      for (let s = 1; A[`TEXCOORD_${s}`] !== undefined; s++)
        if (read(A[`TEXCOORD_${s}`]).some((x, i) => Math.abs(x - UV[i]) > 1e-6)) ownUvs.add(`${material}/${s}`);
      const first = pos.length / 3;
      for (let v = 0; v < P.length / 3; v++) {
        const x = P[3 * v], y = P[3 * v + 1], z = P[3 * v + 2];
        // the matrix this vertex moves by, for its normal and tangent
        let M = W;
        if (J) {
          M = new Float64Array(16);
          let ws = 0;
          for (let c = 0; c < 4; c++) {
            const w = Wt[4 * v + c];
            if (!w) continue;
            const Mj = joints[J[4 * v + c]];
            for (let e = 0; e < 16; e++) M[e] += w * Mj[e];
            ws += w;
          }
          for (let e = 0; e < 16; e++) M[e] /= ws;
        }
        if (N) nrm.push(...unit(normalMatrix(M), N[3 * v], N[3 * v + 1], N[3 * v + 2]));
        if (T) tan.push(...unit(M, T[4 * v], T[4 * v + 1], T[4 * v + 2]), T[4 * v + 3]);
        else tan.push(0, 0, 0, 1);
        if (UV) uvs.push(UV[2 * v], UV[2 * v + 1]);
        if (J) {
          let ox = 0, oy = 0, oz = 0, ws = 0;
          for (let c = 0; c < 4; c++) {
            const w = Wt[4 * v + c];
            if (!w) continue;
            const M = joints[J[4 * v + c]];
            ox += w * (M[0] * x + M[4] * y + M[8] * z + M[12]);
            oy += w * (M[1] * x + M[5] * y + M[9] * z + M[13]);
            oz += w * (M[2] * x + M[6] * y + M[10] * z + M[14]);
            ws += w;
          }
          pos.push(ox / ws, oy / ws, oz / ws);
        } else {
          pos.push(W[0] * x + W[4] * y + W[8] * z + W[12], W[1] * x + W[5] * y + W[9] * z + W[13], W[2] * x + W[6] * y + W[10] * z + W[14]);
        }
      }
      const I = p.indices !== undefined ? read(p.indices) : Float32Array.from({ length: P.length / 3 }, (_, i) => i);
      groups.push({ material, node: nd.name || '', first: idx.length / 3, count: I.length / 3, tangents: !!T });
      for (let i = 0; i < I.length; i++) idx.push(first + I[i]);
    }
  });

  const materialOf = (name) => (g.materials || []).find((x) => x.name === name);
  const specGloss = (m) => m?.extensions?.KHR_materials_pbrSpecularGlossiness; // the older way to give colors
  const color = (material) => {
    const m = materialOf(material);
    return (specGloss(m)?.diffuseFactor || m?.pbrMetallicRoughness?.baseColorFactor || [1, 1, 1]).slice(0, 3);
  };
  const texture = (material, slot) => {
    const m = materialOf(material);
    const ref = m && (m[slot] || m.pbrMetallicRoughness?.[slot] || (slot === 'baseColorTexture' && specGloss(m)?.diffuseTexture));
    if (!ref) return null;
    if (ref.texCoord && ownUvs.has(`${material}/${ref.texCoord}`)) throw new Error(`${slot} of ${material} uses a second set of uvs, which isn't supported`);
    const img = g.images[g.textures[ref.index].source];
    if (img.bufferView === undefined) throw new Error(`${slot} of ${material} is not inside the .glb`);
    const bv = g.bufferViews[img.bufferView];
    return bin.subarray(bv.byteOffset || 0, (bv.byteOffset || 0) + bv.byteLength);
  };
  return {
    positions: new Float64Array(pos), indices: new Uint32Array(idx), groups, texture, color,
    normals: hasN ? new Float64Array(nrm) : null,
    tangents: hasT ? new Float64Array(tan) : null,
    uvs: hasUv ? new Float64Array(uvs) : null,
  };
}

// Moves the nodes to where the animation named `animation` has them at `time`.
function poseNodes(g, read, { animation, time }) {
  const anim = (g.animations || []).find((a) => a.name === animation);
  if (!anim) throw new Error(`no animation ${animation}; there are ${(g.animations || []).map((a) => a.name).join(', ')}`);
  for (const { sampler, target } of anim.channels) {
    const s = anim.samplers[sampler];
    if (s.interpolation === 'CUBICSPLINE') throw new Error('cubic spline animations are not supported');
    if (target.node === undefined || target.path === 'weights') continue;
    const times = read(s.input), values = read(s.output), n = values.length / times.length;
    let i = 0;
    while (i < times.length - 2 && times[i + 1] <= time) i++;
    const j = Math.min(i + 1, times.length - 1);
    const u = j > i && s.interpolation !== 'STEP' ? Math.min(1, Math.max(0, (time - times[i]) / (times[j] - times[i]))) : 0;
    const a = [...values.subarray(i * n, i * n + n)], b = [...values.subarray(j * n, j * n + n)];
    // rotations take the short way round
    const sign = target.path === 'rotation' && a.reduce((d, x, k) => d + x * b[k], 0) < 0 ? -1 : 1;
    const v = a.map((x, k) => (1 - u) * x + u * sign * b[k]);
    const l = target.path === 'rotation' ? Math.hypot(...v) : 1;
    g.nodes[target.node][target.path] = v.map((x) => x / l);
  }
}

// Inverse transpose of the upper 3x3 of M, as a 4x4 (column-major) for unit().
function normalMatrix(M) {
  const [a, b, c, , d, e, f, , g, h, i] = M;
  const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g;
  const D = c * h - b * i, E = a * i - c * g, F = b * g - a * h;
  const G = b * f - c * e, H = c * d - a * f, I = a * e - b * d;
  // columns of the inverse transpose are the cofactor rows (scale doesn't matter)
  return [A, B, C, 0, D, E, F, 0, G, H, I, 0, 0, 0, 0, 1];
}
function unit(M, x, y, z) {
  const ox = M[0] * x + M[4] * y + M[8] * z, oy = M[1] * x + M[5] * y + M[9] * z, oz = M[2] * x + M[6] * y + M[10] * z;
  const l = Math.hypot(ox, oy, oz) || 1;
  return [ox / l, oy / l, oz / l];
}

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(A, B) {
  const o = new Float64Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++)
      o[c * 4 + r] = A[r] * B[c * 4] + A[4 + r] * B[c * 4 + 1] + A[8 + r] * B[c * 4 + 2] + A[12 + r] * B[c * 4 + 3];
  return o;
}
function trs(t = [0, 0, 0], q = [0, 0, 0, 1], s = [1, 1, 1]) {
  const [x, y, z, w] = q;
  return [
    (1 - 2 * (y * y + z * z)) * s[0], 2 * (x * y + z * w) * s[0], 2 * (x * z - y * w) * s[0], 0,
    2 * (x * y - z * w) * s[1], (1 - 2 * (x * x + z * z)) * s[1], 2 * (y * z + x * w) * s[1], 0,
    2 * (x * z + y * w) * s[2], 2 * (y * z - x * w) * s[2], (1 - 2 * (x * x + y * y)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ];
}

// ---------- placing the model ----------

// Turn the model around y by `turn` degrees (glTF is +y up; our dinos face
// +x), scale it to `length` along x, center it, and stand it on y = -sink.
// Directions (normals, tangents) given in `dirs` as [array, stride] are turned
// along.
export function placeModel(P, { turn = 0, length = 6.8, sink = 0.03 }, dirs = []) {
  const a = (turn * Math.PI) / 180, co = Math.cos(a), si = Math.sin(a);
  for (const [D, stride] of [[P, 3], ...dirs])
    for (let v = 0; v < D.length; v += stride) {
      const x = D[v], z = D[v + 2];
      D[v] = co * x + si * z;
      D[v + 2] = -si * x + co * z;
    }
  const { min, max } = box(P);
  const s = length / (max[0] - min[0]);
  const shift = [-(min[0] + max[0]) / 2, -min[1], -(min[2] + max[2]) / 2];
  for (let v = 0; v < P.length; v++) P[v] = (P[v] + shift[v % 3]) * s - (v % 3 === 1 ? sink : 0);
  return box(P);
}

function box(P) {
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let v = 0; v < P.length; v++) {
    const a = v % 3;
    if (P[v] < min[a]) min[a] = P[v];
    if (P[v] > max[a]) max[a] = P[v];
  }
  return { min, max };
}

// Whether a group is named by `re`: by its material, or by its node when the
// whole model shares one material.
export const groupIs = (gr, re) => re.test(gr.material) || re.test(gr.node);

// Takes the eyes out of the model: the triangles of every group that `eyes`
// names are dropped from the shape, and each `ball` group among them becomes an
// eye [x, y, z, radius] for the app to draw, or two if it holds both eyeballs.
export function takeEyes(P, I, groups, eyes, ball) {
  const keep = [], out = [];
  for (const gr of groups) {
    const tri = I.subarray(3 * gr.first, 3 * (gr.first + gr.count));
    if (!groupIs(gr, eyes)) { for (const v of tri) keep.push(v); continue; }
    if (!groupIs(gr, ball)) continue;
    const all = [...new Set(tri)];
    const right = all.filter((v) => P[3 * v + 2] > 0), left = all.filter((v) => P[3 * v + 2] <= 0);
    // an eyeball never reaches the middle of the head, so a group on both sides is a pair
    for (const side of right.length && left.length ? [right, left] : [all]) {
      const { min, max } = box(side.flatMap((v) => [P[3 * v], P[3 * v + 1], P[3 * v + 2]]));
      out.push([0, 1, 2].map((a) => (min[a] + max[a]) / 2).concat(Math.max(...[0, 1, 2].map((a) => max[a] - min[a])) / 2));
    }
  }
  return { indices: new Uint32Array(keep), eyes: out };
}

// The model without the parts that `drop` and `body` rule out (see loadModel),
// and without their vertices, as those would count for its size.
function dropParts(glb, drop, body) {
  const P = glb.positions, tris = [], groups = [];
  const kept = glb.groups.filter((gr) => !(drop && groupIs(gr, drop)));
  let touches = () => true;
  if (body) {
    const { min, max } = box(P), reach = (max[0] - min[0] + max[1] - min[1] + max[2] - min[2]) * 0.004;
    const key = (x, y, z) => `${x},${y},${z}`, cell = (v, a) => Math.floor(P[3 * v + a] / reach);
    const near = new Set();
    for (const gr of kept) {
      if (!groupIs(gr, body)) continue;
      for (const v of glb.indices.subarray(3 * gr.first, 3 * (gr.first + gr.count)))
        near.add(key(cell(v, 0), cell(v, 1), cell(v, 2)));
    }
    touches = (v) => {
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++)
        if (near.has(key(cell(v, 0) + i, cell(v, 1) + j, cell(v, 2) + k))) return true;
      return false;
    };
  }
  for (const gr of kept) {
    const I = glb.indices.subarray(3 * gr.first, 3 * (gr.first + gr.count)), first = tris.length / 3;
    if (body && !groupIs(gr, body)) {
      for (const piece of pieces(P, I))
        if (piece.some((t) => touches(I[3 * t]))) for (const t of piece) tris.push(I[3 * t], I[3 * t + 1], I[3 * t + 2]);
    } else for (const v of I) tris.push(v);
    groups.push({ ...gr, first, count: tris.length / 3 - first });
  }
  const used = [...new Set(tris)], at = new Map(used.map((v, i) => [v, i]));
  const take = (A, n) => A && Float64Array.from({ length: used.length * n }, (_, i) => A[n * used[Math.floor(i / n)] + (i % n)]);
  return {
    ...glb, groups, indices: Uint32Array.from(tris, (v) => at.get(v)), positions: take(P, 3),
    normals: take(glb.normals, 3), tangents: take(glb.tangents, 4), uvs: take(glb.uvs, 2),
  };
}

// ---------- distance field ----------

// Signed distance on a grid of step h around the model, with the feet cut flat
// at y = 0 like the procedural dinos. Returns the grid's bounds (in the form
// meshSdf in dinos.js expects, so both walk the same grid points) and
// trilinear sdf and normal functions over it. `inflate` moves the surface out
// by that much, so parts thinner than a grid step (jaws, cheeks) don't tear.
export function modelSdf(P, I, h, inflate = 0) {
  const band = 3.5 * h, B = 4;
  const { min, max } = box(P);
  const bmin = [min[0] - B * h, -2 * h, min[2] - B * h];
  const n = [0, 1, 2].map((a) => Math.ceil((max[a] + B * h - bmin[a]) / h) + 1);
  const bounds = [bmin, bmin.map((m, a) => m + (n[a] - 1.5) * h)];
  const [nx, ny, nz] = n, sxy = nx * ny, N = nx * ny * nz;
  const at = (i, j, k) => i + j * nx + k * sxy;

  // unsigned distance, near the surface only
  const d2 = new Float32Array(N).fill(Infinity);
  const T = I.length / 3;
  for (let t = 0; t < T; t++) {
    const a = 3 * I[3 * t], b = 3 * I[3 * t + 1], c = 3 * I[3 * t + 2];
    const lo = [0, 1, 2].map((x) => Math.max(0, Math.ceil((Math.min(P[a + x], P[b + x], P[c + x]) - band - bmin[x]) / h)));
    const hi = [0, 1, 2].map((x) => Math.min(n[x] - 1, Math.floor((Math.max(P[a + x], P[b + x], P[c + x]) + band - bmin[x]) / h)));
    for (let k = lo[2]; k <= hi[2]; k++)
      for (let j = lo[1]; j <= hi[1]; j++)
        for (let i = lo[0]; i <= hi[0]; i++) {
          const o = at(i, j, k);
          const q = pointTri2(bmin[0] + i * h, bmin[1] + j * h, bmin[2] + k * h, P, a, b, c);
          if (q < d2[o]) d2[o] = q;
        }
  }

  // inside/outside, piece by piece
  const inside = new Uint8Array(N);
  for (const tris of pieces(P, I)) markInside(P, I, tris, bmin, n, h, inside);

  const vals = new Float32Array(N);
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++) {
      const y = bmin[1] + j * h;
      for (let i = 0; i < nx; i++) {
        const o = at(i, j, k);
        const d = Math.min(Math.sqrt(d2[o]), band);
        vals[o] = Math.max((inside[o] ? -d : d) - inflate, -y);
      }
    }

  const val = (i, j, k) =>
    i < 0 || j < 0 || k < 0 || i >= nx || j >= ny || k >= nz ? band : vals[at(i, j, k)];
  const lerp3 = (x, y, z, f) => {
    const fx = (x - bmin[0]) / h, fy = (y - bmin[1]) / h, fz = (z - bmin[2]) / h;
    const i = Math.floor(fx), j = Math.floor(fy), k = Math.floor(fz);
    const u = fx - i, v = fy - j, w = fz - k;
    let s = 0;
    for (let c = 0; c < 8; c++) {
      const di = c & 1, dj = (c >> 1) & 1, dk = (c >> 2) & 1;
      const wt = (di ? u : 1 - u) * (dj ? v : 1 - v) * (dk ? w : 1 - w);
      if (wt) s += wt * f(i + di, j + dj, k + dk);
    }
    return s;
  };
  const sdf = (x, y, z) => lerp3(x, y, z, val);
  // gradient at grid points by central differences, then blended like the values
  const normal = (x, y, z) => {
    const g = [0, 1, 2].map((a) => lerp3(x, y, z, (i, j, k) =>
      a === 0 ? val(i + 1, j, k) - val(i - 1, j, k) : a === 1 ? val(i, j + 1, k) - val(i, j - 1, k) : val(i, j, k + 1) - val(i, j, k - 1)));
    const l = Math.hypot(g[0], g[1], g[2]) || 1;
    return [g[0] / l, g[1] / l, g[2] / l];
  };
  return { sdf, normal, bounds };
}

// Squared distance from point p to triangle abc (Ericson, Real-Time Collision Detection 5.1.5)
function pointTri2(px, py, pz, P, a, b, c) {
  const ax = P[a], ay = P[a + 1], az = P[a + 2];
  const abx = P[b] - ax, aby = P[b + 1] - ay, abz = P[b + 2] - az;
  const acx = P[c] - ax, acy = P[c + 1] - ay, acz = P[c + 2] - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;
  const d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  let qx, qy, qz;
  if (d1 <= 0 && d2 <= 0) { qx = ax; qy = ay; qz = az; }
  else {
    const bpx = px - P[b], bpy = py - P[b + 1], bpz = pz - P[b + 2];
    const d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
    const cpx = px - P[c], cpy = py - P[c + 1], cpz = pz - P[c + 2];
    const d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
    const vc = d1 * d4 - d3 * d2, vb = d5 * d2 - d1 * d6, va = d3 * d6 - d5 * d4;
    if (d3 >= 0 && d4 <= d3) { qx = P[b]; qy = P[b + 1]; qz = P[b + 2]; }
    else if (d6 >= 0 && d5 <= d6) { qx = P[c]; qy = P[c + 1]; qz = P[c + 2]; }
    else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
      const v = d1 / (d1 - d3); qx = ax + v * abx; qy = ay + v * aby; qz = az + v * abz;
    } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
      const w = d2 / (d2 - d6); qx = ax + w * acx; qy = ay + w * acy; qz = az + w * acz;
    } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
      const w = (d4 - d3) / (d4 - d3 + (d5 - d6));
      qx = P[b] + w * (P[c] - P[b]); qy = P[b + 1] + w * (P[c + 1] - P[b + 1]); qz = P[b + 2] + w * (P[c + 2] - P[b + 2]);
    } else {
      const den = 1 / (va + vb + vc), v = vb * den, w = vc * den;
      qx = ax + abx * v + acx * w; qy = ay + aby * v + acy * w; qz = az + abz * v + acz * w;
    }
  }
  return (px - qx) ** 2 + (py - qy) ** 2 + (pz - qz) ** 2;
}

// Triangles grouped into connected pieces. Vertices at the same spot are
// merged first: files split vertices along texture seams.
function pieces(P, I) {
  const { min, max } = box(P);
  const q = Math.max(max[0] - min[0], max[1] - min[1], max[2] - min[2]) * 1e-6;
  const ids = new Map(), weld = new Uint32Array(P.length / 3);
  for (let v = 0; v < weld.length; v++) {
    const key = `${Math.round(P[3 * v] / q)},${Math.round(P[3 * v + 1] / q)},${Math.round(P[3 * v + 2] / q)}`;
    if (!ids.has(key)) ids.set(key, ids.size);
    weld[v] = ids.get(key);
  }
  const up = Uint32Array.from({ length: ids.size }, (_, i) => i);
  const find = (x) => { while (up[x] !== x) x = up[x] = up[up[x]]; return x; };
  for (let t = 0; t < I.length; t += 3) {
    const a = find(weld[I[t]]);
    for (const v of [I[t + 1], I[t + 2]]) { const b = find(weld[v]); if (a !== b) up[b] = a; }
  }
  const groups = new Map();
  for (let t = 0; t < I.length / 3; t++) {
    const r = find(weld[I[3 * t]]);
    if (!groups.has(r)) groups.set(r, []);
    groups.get(r).push(t);
  }
  return [...groups.values()];
}

// Ray votes for one piece; points it holds are set in `inside`.
function markInside(P, I, tris, bmin, n, h, inside) {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (const t of tris)
    for (let c = 0; c < 3; c++)
      for (let a = 0; a < 3; a++) {
        const v = P[3 * I[3 * t + c] + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
  const g0 = lo.map((v, a) => Math.max(0, Math.floor((v - bmin[a]) / h)));
  const g1 = hi.map((v, a) => Math.min(n[a] - 1, Math.ceil((v - bmin[a]) / h)));
  const m = g0.map((v, a) => g1[a] - v + 1);
  if (m.some((v) => v < 2)) return; // flat piece, holds nothing
  const L = m[0] * m[1] * m[2];
  const votes = new Uint8Array(L), abstain = new Uint8Array(L);
  const li = (i, j, k) => i + j * m[0] + k * m[0] * m[1];
  // rows are nudged off the grid lines so they never pass exactly through an edge
  const JIT = [0.000123, 0.000317, 0.000271];

  for (let a = 0; a < 3; a++) {
    const b = (a + 1) % 3, c = (a + 2) % 3;
    const rows = new Map();
    for (const t of tris) {
      const A = 3 * I[3 * t], Bv = 3 * I[3 * t + 1], C = 3 * I[3 * t + 2];
      const ab = P[A + b], ac = P[A + c], bb = P[Bv + b], bc = P[Bv + c], cb = P[C + b], cc = P[C + c];
      const area = (bb - ab) * (cc - ac) - (bc - ac) * (cb - ab);
      if (area === 0) continue;
      const jb0 = Math.max(g0[b], Math.ceil((Math.min(ab, bb, cb) - bmin[b]) / h - JIT[b]));
      const jb1 = Math.min(g1[b], Math.floor((Math.max(ab, bb, cb) - bmin[b]) / h - JIT[b]));
      const jc0 = Math.max(g0[c], Math.ceil((Math.min(ac, bc, cc) - bmin[c]) / h - JIT[c]));
      const jc1 = Math.min(g1[c], Math.floor((Math.max(ac, bc, cc) - bmin[c]) / h - JIT[c]));
      for (let jc = jc0; jc <= jc1; jc++)
        for (let jb = jb0; jb <= jb1; jb++) {
          const pb = bmin[b] + (jb + JIT[b]) * h, pc = bmin[c] + (jc + JIT[c]) * h;
          const w0 = ((bb - pb) * (cc - pc) - (bc - pc) * (cb - pb)) / area;
          const w1 = ((cb - pb) * (ac - pc) - (cc - pc) * (ab - pb)) / area;
          const w2 = 1 - w0 - w1;
          if (w0 < 0 || w1 < 0 || w2 < 0) continue;
          const key = jb + jc * n[b];
          if (!rows.has(key)) rows.set(key, []);
          rows.get(key).push(w0 * P[A + a] + w1 * P[Bv + a] + w2 * P[C + a]);
        }
    }
    for (const [key, hits] of rows) {
      const jb = key % n[b], jc = (key - jb) / n[b];
      const cell = (ja) => {
        const g = [0, 0, 0];
        g[a] = ja - g0[a]; g[b] = jb - g0[b]; g[c] = jc - g0[c];
        return li(g[0], g[1], g[2]);
      };
      if (hits.length % 2) {
        for (let ja = g0[a]; ja <= g1[a]; ja++) abstain[cell(ja)]++;
        continue;
      }
      hits.sort((x, y) => x - y);
      for (let s = 0; s < hits.length; s += 2) {
        const ja0 = Math.max(g0[a], Math.ceil((hits[s] - bmin[a]) / h));
        const ja1 = Math.min(g1[a], Math.floor((hits[s + 1] - bmin[a]) / h));
        for (let ja = ja0; ja <= ja1; ja++) votes[cell(ja)]++;
      }
    }
  }

  for (let k = 0; k < m[2]; k++)
    for (let j = 0; j < m[1]; j++)
      for (let i = 0; i < m[0]; i++) {
        const o = li(i, j, k), valid = 3 - abstain[o];
        if (2 * votes[o] > valid) inside[(g0[0] + i) + (g0[1] + j) * n[0] + (g0[2] + k) * n[0] * n[1]] = 1;
      }
}
