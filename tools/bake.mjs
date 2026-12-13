// Builds the dino meshes on the computer so the iPad only has to load them.
// Run after changing dinos.js:
//
//   node tools/bake.mjs                    all dinos
//   node tools/bake.mjs trex               only these
//   node tools/bake.mjs --keep-old trex    see below
//
// A dino with `model` in dinos.js is made from a .glb file in models/ instead
// of from parts (see tools/meshsdf.mjs). With `relief: true` the model's
// normal and occlusion maps (or its own surface, if it has no normal map) are baked to meshes/<id>-relief.png as well (see
// tools/relief.mjs), and with `colors: true` its own colors to
// meshes/<id>-colors.png (see tools/colors.mjs).
//
// Paintings live in a texture laid out over the mesh, so a dino whose mesh
// changes loses the paintings made on it. Only paintings from before that
// texture (saved per vertex) can be carried over: --keep-old saves the old
// positions to meshes/old/, and the app maps them by nearest vertex.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { DINOS, buildDino, meshSdf } from '../dinos.js';
import { encodeMesh, decodeMesh } from '../meshfile.js';
import { readGlb, placeModel, takeEyes, modelSdf } from './meshsdf.mjs';
import { bakeRelief } from './relief.mjs';
import { bakeColorsFor } from './colors.mjs';

const root = new URL('../meshes/', import.meta.url);
const args = process.argv.slice(2);
const keepOld = args.includes('--keep-old');
const ids = args.filter((a) => !a.startsWith('--'));
for (const id of ids) if (!DINOS[id]) throw new Error(`unknown dino: ${id}`);

mkdirSync(new URL('old/', root), { recursive: true });

for (const id of ids.length ? ids : Object.keys(DINOS)) {
  const t = performance.now();
  const mesh = DINOS[id].model ? buildModel(DINOS[id]) : buildDino(id);
  const nv = mesh.positions.length / 3;
  const file = new URL(`${id}.bin`, root);

  if (existsSync(file)) {
    const prev = readFileSync(file);
    const old = decodeMesh(prev.buffer.slice(prev.byteOffset, prev.byteOffset + prev.byteLength));
    const oldN = old.positions.length / 3;
    if (oldN !== nv) {
      const oldFile = new URL(`old/${id}-${oldN}.bin`, root);
      if (keepOld) {
        writeFileSync(oldFile, encodeMesh({ positions: old.positions }));
        console.log(`  kept old ${id} mesh (${oldN} vertices) for carrying paintings over`);
      } else if (!existsSync(oldFile)) {
        console.warn(`  ${id}: vertex count ${oldN} -> ${nv}; paintings made on the old mesh will be lost`);
      }
    }
  }

  const bytes = encodeMesh(mesh);
  writeFileSync(file, bytes);
  if (mesh.relief) {
    writeFileSync(new URL(`${id}-relief.png`, root), mesh.relief);
    console.log(`  ${id}-relief.png ${(mesh.relief.length / 1024).toFixed(0)} KB`);
  }
  if (DINOS[id].model?.colors) bakeColorsFor(id, DINOS[id], mesh);
  console.log(`${id.padEnd(9)} ${String(nv).padStart(6)} vertices ${String(mesh.indices.length / 3).padStart(7)} triangles ` +
    `${(bytes.length / 1024).toFixed(0).padStart(5)} KB  ${((performance.now() - t) / 1000).toFixed(1)} s`);
}

function buildModel(def) {
  const { file, eyes: eyeMat, eyeBall, relief, colors, inflate = 0, ...place } = def.model;
  const glb = readGlb(readFileSync(new URL(`../${file}`, import.meta.url)));
  const P = glb.positions;
  // without a normal map the relief comes from the model's own surface
  const nmap = relief && glb.texture(glb.groups[0].material, 'normalTexture');
  if (relief && !(glb.normals && glb.uvs && (glb.tangents || !nmap))) throw new Error(`${file} lacks the normals, tangents or uvs a relief needs`);
  const { min, max } = placeModel(P, place, relief ? [[glb.normals, 3], ...(glb.tangents ? [[glb.tangents, 4]] : [])] : []);
  let I = glb.indices, eyes = def.eyes || [];
  if (eyeMat) ({ indices: I, eyes } = takeEyes(P, I, glb.groups, eyeMat, eyeBall || eyeMat));
  // the eyes move out with the skin, or it would cover them
  if (inflate) eyes = eyes.map(([x, y, z, r]) => [x, y, z + Math.sign(z) * inflate, r + inflate]);
  const size = [0, 1, 2].map((a) => (max[a] - min[a]).toFixed(2)).join(' x ');
  console.log(`  ${file}: ${I.length / 3} triangles, placed at ${size} (x forward, y up)`);
  const cell = def.cell || 0.025;
  const { sdf, normal, bounds } = modelSdf(P, I, cell, inflate);
  const mesh = meshSdf(sdf, { ...def, cell, bounds, normal, eyes });
  if (relief) {
    const t = performance.now();
    const material = glb.groups[0].material;
    mesh.relief = bakeRelief(mesh, { ...glb, indices: I }, nmap, glb.texture(material, 'occlusionTexture'));
    console.log(`  relief baked in ${((performance.now() - t) / 1000).toFixed(1)} s`);
  }
  return mesh;
}
