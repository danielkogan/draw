// Builds the dino meshes on the computer so the iPad only has to load them.
// Run after changing dinos.js:
//
//   node tools/bake.mjs                    all dinos
//   node tools/bake.mjs trex               only these
//   node tools/bake.mjs --keep-old trex    see below
//
// Paintings live in a texture laid out over the mesh, so a dino whose mesh
// changes loses the paintings made on it. Only paintings from before that
// texture (saved per vertex) can be carried over: --keep-old saves the old
// positions to meshes/old/, and the app maps them by nearest vertex.

import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { DINOS, buildDino } from '../dinos.js';
import { encodeMesh, decodeMesh } from '../meshfile.js';

const root = new URL('../meshes/', import.meta.url);
const args = process.argv.slice(2);
const keepOld = args.includes('--keep-old');
const ids = args.filter((a) => !a.startsWith('--'));
for (const id of ids) if (!DINOS[id]) throw new Error(`unknown dino: ${id}`);

mkdirSync(new URL('old/', root), { recursive: true });

for (const id of ids.length ? ids : Object.keys(DINOS)) {
  const t = performance.now();
  const mesh = buildDino(id);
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
  console.log(`${id.padEnd(9)} ${String(nv).padStart(6)} vertices ${String(mesh.indices.length / 3).padStart(7)} triangles ` +
    `${(bytes.length / 1024).toFixed(0).padStart(5)} KB  ${((performance.now() - t) / 1000).toFixed(1)} s`);
}
