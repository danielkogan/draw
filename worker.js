import { buildDino } from './dinos.js';
import { buildGrid, gridBuffers } from './grid.js';
import { decodeMesh } from './meshfile.js';
import { atlasLayout, buildRenderMesh, quadsFromTris } from './paint.js';

async function fetchMesh(url) {
  try {
    const r = await fetch(url);
    if (r.ok) return decodeMesh(await r.arrayBuffer());
  } catch {}
  return null;
}

// For every new vertex, the index of the nearest old one.
function nearestMap(oldP, newP) {
  const CELL = 0.1, cells = new Map();
  const key = (i, j, k) => (i * 73856093) ^ (j * 19349663) ^ (k * 83492791);
  for (let u = 0; u < oldP.length / 3; u++) {
    const k = key(Math.floor(oldP[3 * u] / CELL), Math.floor(oldP[3 * u + 1] / CELL), Math.floor(oldP[3 * u + 2] / CELL));
    if (!cells.has(k)) cells.set(k, []);
    cells.get(k).push(u);
  }
  const map = new Uint32Array(newP.length / 3);
  for (let v = 0; v < map.length; v++) {
    const x = newP[3 * v], y = newP[3 * v + 1], z = newP[3 * v + 2];
    const ci = Math.floor(x / CELL), cj = Math.floor(y / CELL), ck = Math.floor(z / CELL);
    let best = Infinity;
    // Every vertex within r cells has been seen, so a hit that close is the nearest.
    for (let r = 1; r < 500; r *= 2) {
      for (let k = ck - r; k <= ck + r; k++)
        for (let j = cj - r; j <= cj + r; j++)
          for (let i = ci - r; i <= ci + r; i++)
            for (const u of cells.get(key(i, j, k)) || []) {
              const d = (oldP[3 * u] - x) ** 2 + (oldP[3 * u + 1] - y) ** 2 + (oldP[3 * u + 2] - z) ** 2;
              if (d < best) { best = d; map[v] = u; }
            }
      if (best <= (r * CELL) ** 2) break;
    }
  }
  return map;
}

// { id, oldCount }: oldCount is the vertex count of a painting saved as vertex
// colors, if there is one.
self.onmessage = async (e) => {
  const { id, oldCount } = e.data;
  // Meshes are baked by tools/bake.mjs; build on the spot if one is missing.
  const m = (await fetchMesh(`meshes/${id}.bin`)) || buildDino(id);
  const n = m.positions.length / 3;
  let remap = null;
  if (oldCount && oldCount !== n) {
    const old = await fetchMesh(`meshes/old/${id}-${oldCount}.bin`);
    if (old) remap = nearestMap(old.positions, m.positions);
  }
  const tris = m.indices instanceof Uint32Array ? m.indices : new Uint32Array(m.indices);
  const quads = quadsFromTris(tris);
  const layout = atlasLayout(quads.length / 4);
  const render = buildRenderMesh(m.positions, m.normals, quads, tris, layout);
  const grid = buildGrid(m.positions, m.indices);
  const transfer = [
    m.positions.buffer, m.normals.buffer, m.indices.buffer, quads.buffer, ...gridBuffers(grid),
    render.positions.buffer, render.normals.buffer, render.uvs.buffer, render.index.buffer,
  ];
  if (remap) transfer.push(remap.buffer);
  self.postMessage({ id, ...m, quads, layout, render, grid, remap }, transfer);
};
