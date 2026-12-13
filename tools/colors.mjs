// Bakes a model's own colors onto its remeshed dino, for the "original colors"
// button. Like the relief (see tools/relief.mjs), every texel of the paint atlas
// takes the color of the model's surface nearest to it, so the image is laid out
// like the atlas and the app can copy it straight into the paint.
//
//   node tools/colors.mjs            every dino with colors: true in its model
//   node tools/colors.mjs trex       only these
//
// It bakes against the mesh already in meshes/<id>.bin, so it never changes
// the mesh (and never loses paintings). tools/bake.mjs calls it too after
// rebaking a mesh, as the colors must match the mesh.
//
// JPEG textures are turned into PNG with macOS's sips first.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { atlasLayout, quadsFromTris, K, WT } from '../paint.js';
import { decodeMesh } from '../meshfile.js';
import { decodePng, encodePng, toPng } from './png.mjs';
import { readGlb, placeModel, groupIs } from './meshsdf.mjs';
import { nearestOn, sample, fillAround, colorAt, frame, TAP } from './relief.mjs';

// What texels outside the dino (the padding at the end of the atlas) get.
const PAD = [251, 250, 247];

// Writes meshes/<id>-colors.png for the dino `def`, whose mesh is `mesh`
// ({ positions, normals, indices }).
export function bakeColorsFor(id, def, mesh) {
  const t = performance.now();
  const { file, eyes: eyeMat, pose } = def.model;
  const glb = readGlb(readFileSync(new URL(`../${file}`, import.meta.url)), pose);
  if (!(glb.normals && glb.uvs)) throw new Error(`${file} lacks the normals or uvs the colors need`);
  placeModel(glb.positions, def.model, [[glb.normals, 3]]);

  // the model's triangles without the eyes (as in takeEyes), and which
  // texture each one takes its color from
  const images = new Map(), tris = [], texOf = [];
  const { scales } = def.model;
  for (const gr of glb.groups) {
    if (eyeMat && groupIs(gr, eyeMat)) continue;
    if (!images.has(gr.material)) images.set(gr.material, baseColor(glb, gr.material, scales));
    const img = images.get(gr.material);
    for (let k = 0; k < gr.count; k++) {
      tris.push(...glb.indices.subarray(3 * (gr.first + k), 3 * (gr.first + k) + 3));
      texOf.push(img);
    }
  }
  // scales are already dark in the relief, and must not be so twice
  const relief = scales ? decodePng(readFileSync(new URL(`../meshes/${id}-relief.png`, import.meta.url))) : null;
  const png = bakeColors(mesh, { ...glb, indices: new Uint32Array(tris) }, texOf, relief);
  writeFileSync(new URL(`../meshes/${id}-colors.png`, import.meta.url), png);
  console.log(`  ${id}-colors.png ${(png.length / 1024).toFixed(0)} KB, baked in ${((performance.now() - t) / 1000).toFixed(1)} s`);
}

// The material's base color image; a single pixel if it is one plain color.
function baseColor(glb, material, scales) {
  const bytes = glb.texture(material, 'baseColorTexture');
  if (!bytes) {
    const data = glb.color(material).map((x) => Math.round(255 * (x <= 0.0031308 ? 12.92 * x : 1.055 * x ** (1 / 2.4) - 0.055)));
    return { width: 1, height: 1, channels: 3, data };
  }
  const image = decodePng(toPng(bytes));
  return scales ? fillAround(image, glb, material) : image;
}

// mesh: the dino. model: placed like the dino, with uvs; texOf[t]: the
// base color image of its triangle t. relief: the dino's relief image if its
// shading has to be taken out of the colors. Returns PNG bytes, sRGB like the paint.
export function bakeColors(mesh, model, texOf, relief = null) {
  const tris = mesh.indices instanceof Uint32Array ? mesh.indices : new Uint32Array(mesh.indices);
  const quads = quadsFromTris(tris);
  const { PR, W, H, Q } = atlasLayout(quads.length / 4);
  const near = nearestOn(model);
  const out = new Uint8Array(W * H * 3);
  for (let i = 0; i < out.length; i++) out[i] = PAD[i % 3];
  const MP = mesh.positions, MN = mesh.normals;
  const p = [0, 0, 0], n = [0, 0, 0];

  for (let q = 0; q < Q; q++) {
    const x0 = (q % PR) * K, y0 = Math.floor(q / PR) * K;
    for (let t = 0; t < K * K; t++) {
      p.fill(0); n.fill(0);
      for (let c = 0; c < 4; c++) {
        const w = WT[4 * t + c], v = 3 * quads[4 * q + c];
        for (let a = 0; a < 3; a++) { p[a] += w * MP[v + a]; n[a] += w * MN[v + a]; }
      }
      let rgb;
      if (relief) {
        // the same spots the relief looked at, so that dividing undoes its shade
        const [c, d] = frame(n);
        rgb = [0, 0, 0];
        for (const s of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const at = p.map((x, a) => x + TAP * (s[0] * c[a] + s[1] * d[a]));
          colorAt(near(at, n), model, texOf).forEach((x, a) => { rgb[a] += x / 5; });
        }
        const shade = shadeAt(relief, PR, Q, q, t);
        rgb = rgb.map((x) => 255 * Math.min(1, (x / 255) / shade ** (1 / 2.2)));
      } else rgb = colorAt(near(p, n), model, texOf);
      const o = 3 * ((y0 + Math.floor(t / K)) * W + x0 + (t % K));
      for (let a = 0; a < 3; a++) out[o + a] = Math.round(rgb[a]);
    }
  }
  return encodePng(W, H, out);
}

// How light the relief is (0-1, linear) at texel t of quad q of the paint atlas.
// Both atlases have their outer texels on the quad's edges.
function shadeAt(relief, PR, Q, q, t) {
  const R = relief.width / PR;
  const x = (q % PR) * R + 0.5 + ((t % K) / (K - 1)) * (R - 1);
  const y = Math.floor(q / PR) * R + 0.5 + (Math.floor(t / K) / (K - 1)) * (R - 1);
  const v = sample(relief, [x / relief.width, y / relief.height]);
  return Math.min(1, Math.hypot(...v.map((c) => (c / 255) * 2 - 1)));
}

// ---------- command line ----------

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { DINOS } = await import('../dinos.js');
  const args = process.argv.slice(2);
  for (const id of args) if (!DINOS[id]?.model?.colors) throw new Error(`${id} has no model with colors: true`);
  const ids = args.length ? args : Object.keys(DINOS).filter((id) => DINOS[id].model?.colors);
  for (const id of ids) {
    const bin = readFileSync(new URL(`../meshes/${id}.bin`, import.meta.url));
    const mesh = decodeMesh(bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength));
    console.log(id);
    bakeColorsFor(id, DINOS[id], mesh);
  }
}
