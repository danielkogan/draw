import { buildDino } from './dinos.js';
import { gridBuffers } from './grid.js';

self.onmessage = (e) => {
  const { id } = e.data;
  const m = buildDino(id);
  const r = m.render;
  self.postMessage({ id, ...m }, [
    m.positions.buffer, m.normals.buffer, m.indices.buffer, m.quads.buffer, ...gridBuffers(m.grid),
    r.positions.buffer, r.normals.buffer, r.uvs.buffer, r.index.buffer,
  ]);
};
