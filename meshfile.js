// Compact binary format for baked dino meshes (see tools/bake.mjs).
//
//   u32 x4    version, vertex count, index count, eye count
//   f32 x6    bounding box min xyz, max xyz
//   f32 x4n   eyes: x, y, z, radius
//   u16 x3v   positions, quantized to the bounding box (padded to 4 bytes)
//   i8  x3v   normals (padded to 4 bytes)         - only if index count > 0
//   u16/u32   indices (u32 above 65535 vertices)  - only if index count > 0
//
// A file with no indices holds only positions: an old version of a mesh,
// kept so paintings made on it can be carried over to the new one.

const VERSION = 1;
const pad4 = (n) => (n + 3) & ~3;

export function encodeMesh({ positions, normals, indices, eyes = [] }) {
  const nv = positions.length / 3;
  const ni = indices ? indices.length : 0;
  const eyeList = eyes.flat();
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i++) {
    const a = i % 3;
    if (positions[i] < min[a]) min[a] = positions[i];
    if (positions[i] > max[a]) max[a] = positions[i];
  }

  const posOff = 40 + eyeList.length * 4;
  const nrmOff = pad4(posOff + nv * 6);
  const idxOff = pad4(nrmOff + (ni ? nv * 3 : 0));
  const wide = nv > 65535;
  const buf = new ArrayBuffer(idxOff + ni * (wide ? 4 : 2));

  new Uint32Array(buf, 0, 4).set([VERSION, nv, ni, eyeList.length / 4]);
  new Float32Array(buf, 16, 6).set([...min, ...max]);
  new Float32Array(buf, 40, eyeList.length).set(eyeList);
  const q = new Uint16Array(buf, posOff, nv * 3);
  for (let i = 0; i < q.length; i++) {
    const a = i % 3, range = max[a] - min[a] || 1;
    q[i] = Math.round(((positions[i] - min[a]) / range) * 65535);
  }
  if (ni) {
    const n8 = new Int8Array(buf, nrmOff, nv * 3);
    for (let i = 0; i < n8.length; i++) n8[i] = Math.round(normals[i] * 127);
    (wide ? new Uint32Array(buf, idxOff, ni) : new Uint16Array(buf, idxOff, ni)).set(indices);
  }
  return new Uint8Array(buf);
}

export function decodeMesh(buf) {
  const [version, nv, ni, ne] = new Uint32Array(buf, 0, 4);
  if (version !== VERSION) throw new Error(`mesh file version ${version}`);
  const box = new Float32Array(buf, 16, 6);
  const e = new Float32Array(buf, 40, ne * 4);
  const eyes = [];
  for (let i = 0; i < ne; i++) eyes.push(Array.from(e.subarray(i * 4, i * 4 + 4)));

  const posOff = 40 + ne * 16;
  const q = new Uint16Array(buf, posOff, nv * 3);
  const positions = new Float32Array(nv * 3);
  for (let i = 0; i < q.length; i++) {
    const a = i % 3;
    positions[i] = box[a] + (q[i] / 65535) * (box[a + 3] - box[a]);
  }
  if (!ni) return { positions, eyes };

  const nrmOff = pad4(posOff + nv * 6);
  const n8 = new Int8Array(buf, nrmOff, nv * 3);
  const normals = new Float32Array(nv * 3);
  for (let i = 0; i < n8.length; i += 3) {
    const x = n8[i], y = n8[i + 1], z = n8[i + 2];
    const l = Math.sqrt(x * x + y * y + z * z) || 1;
    normals[i] = x / l; normals[i + 1] = y / l; normals[i + 2] = z / l;
  }
  const idxOff = pad4(nrmOff + nv * 3);
  const indices = nv > 65535 ? new Uint32Array(buf, idxOff, ni).slice() : new Uint16Array(buf, idxOff, ni).slice();
  return { positions, normals, indices, eyes };
}
