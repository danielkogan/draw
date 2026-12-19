// Procedural dinosaurs: each one is a signed distance field built from
// smoothly blended primitives, meshed with surface nets.
// Axes: +x = forward (head), +y = up, z = sideways. Ground at y = 0.

// ---------- SDF primitives ----------

// Parts are [sdf, blend] or [sdf, blend, CUT, depth]; a cut carves its shape
// out of everything listed before it, at most `depth` below the surface, so
// mouth lines and nostrils stay grooves and never go through the head.
const CUT = 1;

function smin(a, b, k) {
  if (k <= 0) return a < b ? a : b;
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

// Mirror across the z = 0 plane (left/right legs, eyes, horns...)
function sym(f) {
  return (x, y, z) => f(x, y, z < 0 ? -z : z);
}

// Ellipsoid centered at c with radii r, rotated by `rot` radians around z
// (positive rot lifts the +x end).
function ellipsoid(c, r, rot = 0) {
  const [cx, cy, cz] = c;
  const [rx, ry, rz] = r;
  const co = Math.cos(rot), si = Math.sin(rot);
  const rmin = Math.min(rx, ry, rz);
  return (x, y, z) => {
    let px = x - cx, py = y - cy;
    const pz = z - cz;
    if (rot) {
      const tx = co * px + si * py;
      py = -si * px + co * py;
      px = tx;
    }
    const ax = px / rx, ay = py / ry, az = pz / rz;
    const k0 = Math.sqrt(ax * ax + ay * ay + az * az);
    const bx = ax / rx, by = ay / ry, bz = az / rz;
    const k1 = Math.sqrt(bx * bx + by * by + bz * bz);
    if (k1 < 1e-9) return -rmin;
    return (k0 * (k0 - 1)) / k1;
  };
}

// Round cone between a=[x,y,z,r1] and b=[x,y,z,r2] (exact, by Inigo Quilez)
function cone(a, b) {
  const [ax, ay, az, r1] = a;
  const [bx2, by2, bz2, r2] = b;
  const bax = bx2 - ax, bay = by2 - ay, baz = bz2 - az;
  const l2 = bax * bax + bay * bay + baz * baz;
  const rr = r1 - r2;
  const a2 = l2 - rr * rr;
  const il2 = 1 / l2;
  const srr = Math.sign(rr) * rr * rr;
  return (x, y, z) => {
    const pax = x - ax, pay = y - ay, paz = z - az;
    const yy = pax * bax + pay * bay + paz * baz;
    const zz = yy - l2;
    const qx = pax * l2 - bax * yy, qy = pay * l2 - bay * yy, qz = paz * l2 - baz * yy;
    const x2 = qx * qx + qy * qy + qz * qz;
    const y2 = yy * yy * l2;
    const z2 = zz * zz * l2;
    const k = srr * x2;
    if (Math.sign(zz) * a2 * z2 > k) return Math.sqrt(x2 + z2) * il2 - r2;
    if (Math.sign(yy) * a2 * y2 < k) return Math.sqrt(x2 + y2) * il2 - r1;
    return (Math.sqrt(x2 * a2 * il2) + yy * rr) * il2 - r1;
  };
}

// Chain of round cones through points [x,y,z,r]. Only the first segment is
// blended with k; the rest join almost sharply so joints don't bulge.
function chain(pts, k, kNext = 0.01) {
  const out = [];
  for (let i = 0; i < pts.length - 1; i++) out.push([cone(pts[i], pts[i + 1]), i === 0 ? k : kNext]);
  return out;
}

function leg(pts, kHip, kJoint) {
  return chain(pts, kHip, kJoint).map(([f, k]) => [sym(f), k]);
}

// ---------- Dinosaurs ----------

// `hidden: true` keeps a dino out of the app's list; its mesh and saved paintings stay.
export const DINOS = {
  // "Tyrannosaurus rex – Animated" by Animal Animator, CC BY 4.0 (see README)
  trex: {
    name: 'T-rex',
    credit: { title: 'Tyrannosaurus rex – Animated', url: 'https://sketchfab.com/3d-models/tyrannosaurus-rex-animated-3f39bdd3b5ee4e9494700c6addf51c23', author: 'Animal Animator', authorUrl: 'https://animalanimator.com/free-3d-animated-t-rex-reference/' },
    model: { file: 'models/trex-aa.glb', turn: 90, length: 6.8, eyes: /^Eye_/, eyeBall: /^Eye_Baked/, relief: true, scales: true, colors: true },
  },
  // "Brachiosaurus realistic" by Nazar Striletskyj, CC BY 4.0 (see README)
  brachio: {
    name: 'Brachiosaurus',
    credit: { title: 'Brachiosaurus realistic', url: 'https://sketchfab.com/3d-models/brachiosaurus-realistic-0846c18d1b0e4fdfba4e9c528ae5ecac', author: 'Nazar Striletskyj', authorUrl: 'https://sketchfab.com/Nazarstr' },
    model: { file: 'models/brachiosaurus-ns.glb', turn: 90, length: 7.6, inflate: 0.01, eyes: /^Object_50$/, relief: true, colors: true },
    cell: 0.021, // the head is small
  },

  // "Triceratops dinosaur" by wojciechmiedziocha, CC BY 4.0 (see README)
  trike: {
    name: 'Triceratops',
    credit: { title: 'Triceratops dinosaur', url: 'https://sketchfab.com/3d-models/triceratops-dinosaur-87527079bad44917ab1b98a456b46c7e', author: 'wojciechmiedziocha', authorUrl: 'https://sketchfab.com/wojciechmiedziocha' },
    model: { file: 'models/triceratops-wm.glb', turn: 90, length: 5.6, relief: true, colors: true },
    eyes: [[2.048, 1.336, 0.04]],
  },

  // "Stegosaur dinosaur" by wojciechmiedziocha, CC BY 4.0 (see README)
  stego: {
    name: 'Stegosaurus',
    credit: { title: 'Stegosaur dinosaur', url: 'https://sketchfab.com/3d-models/stegosaur-dinosaur-34e641dcf62c437c844156d7ad2e68b8', author: 'wojciechmiedziocha', authorUrl: 'https://sketchfab.com/wojciechmiedziocha' },
    model: { file: 'models/stegosaurus-wm.glb', turn: 180, length: 5.5, inflate: 0.012, relief: true, colors: true },
    eyes: [[2.4227, 1.1463, -0.207, 0.046], [2.4687, 1.134, -0.073, 0.046]], // over its eyeballs
  },

  // "Ankylosaurus" by InaLaAtzu, CC BY 4.0 (see README)
  ankylo: {
    name: 'Ankylosaurus',
    credit: { title: 'Ankylosaurus', url: 'https://sketchfab.com/3d-models/ankylosaurus-163daf7cc0664671b017ea874766e809', author: 'InaLaAtzu', authorUrl: 'https://sketchfab.com/InaLaAtzu' },
    model: { file: 'models/ankylosaurus-ila.glb', turn: 90, length: 6.4, eyes: /^material$/, relief: true, colors: true },
  },

  // "Male Pteranodon - Natural Locomotion Rig" by Animal Animator, CC BY 4.0 (see README)
  ptera: {
    name: 'Pteranodon',
    credit: { title: 'Male Pteranodon - Natural Locomotion Rig', url: 'https://sketchfab.com/3d-models/male-pteranodon-natural-locomotion-rig-cfc9ae11a807447dbcaece3753ded59f', author: 'Animal Animator', authorUrl: 'https://animalanimator.com/free-3d-animated-male-pteradon/' },
    model: { file: 'models/pteranodon-aa.glb', pose: { animation: '03_Takeoff_QuadLaunch', time: 1.5 }, turn: 68, length: 5.6, inflate: 0.018, eyes: /^Pteranodon_Eye$/, relief: true, colors: true },
  },

  // "Pachycephalosaurus" by seirogan, CC BY 4.0 (see README)
  pachy: {
    name: 'Pachycephalosaurus',
    credit: { title: 'Pachycephalosaurus', url: 'https://sketchfab.com/3d-models/pachycephalosaurus-e26e52b6194b499fa86361245919eb4a', author: 'seirogan', authorUrl: 'https://sketchfab.com/seirogan' },
    model: { file: 'models/pachycephalosaurus-sg.glb', turn: 90, length: 5.8, relief: true, colors: true },
    eyes: [[2.5043, 2.4279, 0.1546, 0.058], [2.5043, 2.4279, -0.1546, 0.058]], // over its eyeballs
    cell: 0.021,
  },

  // "Carnotaurus" by PAndras, CC BY 4.0 (see README)
  carno: {
    name: 'Carnotaurus',
    credit: { title: 'Carnotaurus', url: 'https://sketchfab.com/3d-models/carnotaurus-1e9631d0fa534b049b64e6e97f7d307b', author: 'PAndras', authorUrl: 'https://sketchfab.com/PusztaiAndras' },
    model: { file: 'models/carnotaurus-pa.glb', pose: { animation: 'Carno_rig|Allosaur_default.001', time: 0.4 }, turn: 90, length: 6.4, inflate: 0.011, relief: true, colors: true },
    eyes: [[2.8475, 2.1547, 0.145, 0.046], [2.8198, 2.1563, -0.189, 0.046]], // its head is turned
    cell: 0.02,
  },

  // "Velociraptor" by Tomas Ibar, CC BY 4.0 (see README)
  velociraptor: {
    name: 'Velociraptor',
    credit: { title: 'Velociraptor', url: 'https://sketchfab.com/3d-models/velociraptor-b227da6c817043ab9a249dbbd127db67', author: 'Tomas Ibar', authorUrl: 'https://sketchfab.com/tomasibar' },
    model: { file: 'models/velociraptor-ti.glb', turn: 90, length: 6, inflate: 0.01, eyes: /^cornea$|^velo_eye/, eyeBall: /^velo_eye/, relief: true, colors: true },
    cell: 0.021,
  },

  // "Spinosaurus" by Julian Johnson-Mortimer, CC BY 4.0 (see README)
  spinosaurus: {
    name: 'Spinosaurus',
    credit: { title: 'Spinosaurus', url: 'https://sketchfab.com/3d-models/spinosaurus-4f2332ee93874d59a55fb60ed2873ec2', author: 'Julian Johnson-Mortimer', authorUrl: 'https://sketchfab.com/FreddyFoxFreddy' },
    model: { file: 'models/spinosaurus-jjm.glb', turn: 90, length: 6.4, inflate: 0.01, relief: true, colors: true },
    eyes: [[2.643, 1.666, 0.655, 0.048], [2.611, 1.667, 0.868, 0.048]], // over its eyeballs
    cell: 0.0245,
  },

  // "Dilophosaurus" by Marcel Schanz, CC BY 4.0 (see README)
  dilo: {
    name: 'Dilophosaurus',
    credit: { title: 'Dilophosaurus', url: 'https://sketchfab.com/3d-models/dilophosaurus-d09b3aa874db4e1cbf29a14797ca351f', author: 'Marcel Schanz', authorUrl: 'https://sketchfab.com/mschanz' },
    model: { file: 'models/dilophosaurus-ms.glb', turn: -90, length: 7.6, inflate: 0.01, eyes: /^eye/, eyeBall: /^eyeball$/, relief: true, colors: true },
    cell: 0.0165,
  },

  // "Therizinosaurus" by Julian Johnson-Mortimer, CC BY 4.0 (see README)
  therizino: {
    name: 'Therizinosaurus',
    credit: { title: 'Therizinosaurus', url: 'https://sketchfab.com/3d-models/therizinosaurus-1fa8b9e2dd4b40c9b8ffcaead0bd8e66', author: 'Julian Johnson-Mortimer', authorUrl: 'https://sketchfab.com/FreddyFoxFreddy' },
    model: { file: 'models/therizinosaurus-jjm.glb', drop: /^feathers$|^babys|^eyelash/, body: /^meshBase1/, turn: -90, length: 5.6, inflate: 0.01, relief: true, colors: true },
    eyes: [[2.421, 3.928, -0.008, 0.036], [2.394, 3.93, 0.152, 0.036]], // over its eyeballs
    cell: 0.0225,
  },

  // "Dimetrodon" by Jazz Vincent, CC BY 4.0 (see README)
  dimetrodon: {
    name: 'Dimetrodon',
    credit: { title: 'Dimetrodon', url: 'https://sketchfab.com/3d-models/dimetrodon-22bd8154e3c54d1887fec7d275fa4d1f', author: 'Jazz Vincent', authorUrl: 'https://sketchfab.com/JazzVincent' },
    model: { file: 'models/dimetrodon-jv.glb', turn: 90, length: 5.4, inflate: 0.01, eyes: /_eye$/, relief: true, colors: true },
    cell: 0.0222,
  },

  // "styxosaurus snowii" by Julian Johnson-Mortimer, CC BY 4.0 (see README)
  styxo: {
    name: 'Styxosaurus',
    credit: { title: 'styxosaurus snowii', url: 'https://sketchfab.com/3d-models/styxosaurus-snowii-c0ee838a9345458b91ef2cca3ba94542', author: 'Julian Johnson-Mortimer', authorUrl: 'https://sketchfab.com/FreddyFoxFreddy' },
    model: { file: 'models/styxosaurus-jjm.glb', turn: 90, length: 7.4, sink: -0.05, inflate: 0.01, relief: true, colors: true }, // swims, so it stays off the ground
    eyes: [[3.528, 1.281, -0.026, 0.034], [3.523, 1.28, 0.067, 0.034]], // over its eyeballs
    cell: 0.0185,
  },

  parasaur: {
    name: 'Parasaurolophus',
    hidden: true,
    bounds: [[-3.6, -0.1, -1.0], [2.6, 3.6, 1.0]],
    eyes: [[1.72, 2.82, 0.05]],
    parts: () => [
      [ellipsoid([0, 1.75, 0], [1.15, 0.68, 0.58], 0.15), 0],
      ...chain([[-0.8, 1.7, 0, 0.48], [-1.9, 1.55, 0, 0.3], [-2.8, 1.3, 0, 0.14], [-3.45, 1.1, 0, 0.04]], 0.2),
      ...chain([[0.85, 2.05, 0, 0.36], [1.35, 2.6, 0, 0.24]], 0.2),
      [ellipsoid([1.75, 2.72, 0], [0.42, 0.22, 0.22], -0.25), 0.12],
      [ellipsoid([2.15, 2.52, 0], [0.25, 0.08, 0.17], -0.3), 0.08],
      [cone([1.65, 2.9, 0, 0.1], [0.75, 3.35, 0, 0.07]), 0.06],
      ...leg([[0.0, 1.6, 0.4, 0.4], [0.25, 0.95, 0.48, 0.24], [-0.05, 0.3, 0.48, 0.14]], 0.15, 0.08),
      [sym(cone([-0.1, 0.2, 0.48, 0.15], [0.4, 0.09, 0.48, 0.1])), 0.08],
      [sym(cone([1.0, 1.85, 0.35, 0.11], [1.2, 1.3, 0.42, 0.07])), 0.06],
      [sym(cone([1.2, 1.3, 0.42, 0.065], [1.38, 1.05, 0.42, 0.045])), 0.03],
    ],
  },

  spino: {
    name: 'Spinosaurus',
    hidden: true,
    bounds: [[-4.2, -0.1, -1.0], [3.1, 3.8, 1.0]],
    eyes: [[1.95, 2.25, 0.05]],
    parts: () => [
      [ellipsoid([0, 1.55, 0], [1.3, 0.62, 0.55], 0.08), 0],
      ...chain([[-0.9, 1.6, 0, 0.45], [-2.0, 1.45, 0, 0.3], [-3.1, 1.2, 0, 0.15], [-4.0, 1.0, 0, 0.04]], 0.2),
      ...chain([[0.9, 1.75, 0, 0.36], [1.5, 2.1, 0, 0.26]], 0.2),
      [ellipsoid([1.85, 2.15, 0], [0.4, 0.2, 0.22]), 0.12],
      [cone([2.0, 2.08, 0, 0.17], [2.95, 1.95, 0, 0.08]), 0.08],
      [ellipsoid([-0.15, 2.45, 0], [1.35, 1.05, 0.06], 0.05), 0.15],
      ...leg([[-0.2, 1.4, 0.38, 0.36], [0.0, 0.85, 0.45, 0.2], [-0.25, 0.28, 0.45, 0.11]], 0.15, 0.08),
      [sym(cone([-0.3, 0.18, 0.45, 0.12], [0.2, 0.08, 0.45, 0.08])), 0.08],
      [sym(cone([1.0, 1.55, 0.35, 0.1], [1.35, 1.15, 0.45, 0.07])), 0.06],
      [sym(cone([1.35, 1.15, 0.45, 0.065], [1.6, 1.05, 0.42, 0.035])), 0.03],
    ],
  },

  raptor: {
    name: 'Velociraptor',
    hidden: true,
    bounds: [[-3.2, -0.1, -0.7], [2.0, 2.0, 0.7]],
    eyes: [[1.35, 1.6, 0.04]],
    parts: () => [
      [ellipsoid([0, 1.05, 0], [0.75, 0.33, 0.3], 0.12), 0],
      ...chain([[-0.55, 1.05, 0, 0.27], [-1.5, 1.08, 0, 0.14], [-2.4, 1.1, 0, 0.07], [-3.05, 1.12, 0, 0.02]], 0.15),
      ...chain([[0.55, 1.2, 0, 0.18], [0.85, 1.55, 0, 0.12]], 0.12),
      [ellipsoid([1.2, 1.58, 0], [0.4, 0.13, 0.13], -0.08), 0.08],
      ...leg([[-0.05, 0.98, 0.22, 0.24], [0.15, 0.6, 0.26, 0.11], [-0.1, 0.2, 0.26, 0.06]], 0.12, 0.05),
      [sym(cone([-0.12, 0.12, 0.26, 0.07], [0.22, 0.05, 0.26, 0.045])), 0.04],
      [sym(cone([0.02, 0.1, 0.26, 0.04], [0.08, 0.25, 0.26, 0.012])), 0.02],
      [sym(cone([0.6, 1.05, 0.2, 0.06], [0.8, 0.8, 0.28, 0.04])), 0.05],
      [sym(cone([0.8, 0.8, 0.28, 0.04], [1.05, 0.72, 0.26, 0.015])), 0.02],
    ],
  },
};

function compose(parts) {
  const n = parts.length;
  const fs = parts.map((p) => p[0]);
  const ks = parts.map((p) => p[1]);
  const cuts = parts.map((p) => p[2] === CUT);
  const depths = parts.map((p) => p[3]);
  return (x, y, z) => {
    let d = fs[0](x, y, z);
    for (let i = 1; i < n; i++) {
      const f = fs[i](x, y, z);
      if (!cuts[i]) d = smin(d, f, ks[i]);
      else d = -smin(-d, Math.max(f, -(d + depths[i])), ks[i]); // the cut, limited to a shell of `depth`
    }
    return Math.max(d, -y); // flatten feet on the ground
  };
}

// ---------- Surface nets mesher ----------

const CORNERS = [];
for (let c = 0; c < 8; c++) CORNERS.push([c & 1, (c >> 1) & 1, (c >> 2) & 1]);
const EDGES = [];
for (let c = 0; c < 8; c++) for (const bit of [1, 2, 4]) if (!(c & bit)) EDGES.push([c, c | bit]);

// Grid step; a dino can set its own `cell` (smaller = more detail and more
// vertices to paint, so keep each dino under ~50k vertices).
const CELL = 0.035;

export function buildDino(id) {
  const def = DINOS[id];
  if (!def.parts) throw new Error(`${id} is made from a model file; bake it with tools/bake.mjs`);
  return meshSdf(compose(def.parts()), def);
}

// Surface nets over any signed distance function. def: { bounds, eyes, cell,
// normal }; `normal(x, y, z)` replaces the gradient of `sdf` if given.
export function meshSdf(sdf, def) {
  const cell = def.cell || CELL;
  const [bmin, bmax] = def.bounds;
  const h = cell;
  const nx = Math.ceil((bmax[0] - bmin[0]) / h) + 1;
  const ny = Math.ceil((bmax[1] - bmin[1]) / h) + 1;
  const nz = Math.ceil((bmax[2] - bmin[2]) / h) + 1;
  const sxy = nx * ny;

  // Narrow band: sample block centers first; blocks far from the surface
  // just take the coarse value (only the sign matters there).
  const B = 4;
  const bx = Math.ceil(nx / B), by = Math.ceil(ny / B), bz = Math.ceil(nz / B);
  const coarse = new Float32Array(bx * by * bz);
  for (let k = 0; k < bz; k++)
    for (let j = 0; j < by; j++)
      for (let i = 0; i < bx; i++)
        coarse[i + j * bx + k * bx * by] = sdf(
          bmin[0] + (i * B + 1.5) * h, bmin[1] + (j * B + 1.5) * h, bmin[2] + (k * B + 1.5) * h);
  const far = 4.5 * h;

  const vals = new Float32Array(nx * ny * nz);
  for (let k = 0; k < nz; k++) {
    const z = bmin[2] + k * h;
    for (let j = 0; j < ny; j++) {
      const y = bmin[1] + j * h;
      const crow = ((j / B) | 0) * bx + ((k / B) | 0) * bx * by;
      let o = j * nx + k * sxy;
      for (let i = 0; i < nx; i++) {
        const c = coarse[crow + ((i / B) | 0)];
        vals[o++] = c > far || c < -far ? c : sdf(bmin[0] + i * h, y, z);
      }
    }
  }

  // One vertex per cell that straddles the surface
  const cx = nx - 1, cy = ny - 1, cz = nz - 1;
  const cellVert = new Int32Array(cx * cy * cz).fill(-1);
  const pos = [];
  const cv = new Float32Array(8);
  for (let k = 0; k < cz; k++)
    for (let j = 0; j < cy; j++)
      for (let i = 0; i < cx; i++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          const [di, dj, dk] = CORNERS[c];
          const v = vals[i + di + (j + dj) * nx + (k + dk) * sxy];
          cv[c] = v;
          if (v < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 255) continue;
        let px = 0, py = 0, pz = 0, cnt = 0;
        for (const [a, b] of EDGES) {
          const va = cv[a], vb = cv[b];
          if ((va < 0) === (vb < 0)) continue;
          const t = va / (va - vb);
          const A = CORNERS[a], B = CORNERS[b];
          px += A[0] + (B[0] - A[0]) * t;
          py += A[1] + (B[1] - A[1]) * t;
          pz += A[2] + (B[2] - A[2]) * t;
          cnt++;
        }
        cellVert[i + j * cx + k * cx * cy] = pos.length / 3;
        pos.push(bmin[0] + (i + px / cnt) * h, bmin[1] + (j + py / cnt) * h, bmin[2] + (k + pz / cnt) * h);
      }

  // Quads across every grid edge with a sign change
  const idx = [], quadList = [];
  const C = (i, j, k) => cellVert[i + j * cx + k * cx * cy];
  const emit = (a, b, c, d) => {
    if (a < 0 || b < 0 || c < 0 || d < 0) return;
    quadList.push(a, b, c, d);
    idx.push(a, b, c, a, c, d); // winding fixed below using SDF normals
  };
  for (let k = 1; k < cz; k++)
    for (let j = 1; j < cy; j++)
      for (let i = 0; i < cx; i++) {
        const d0 = vals[i + j * nx + k * sxy], d1 = vals[i + 1 + j * nx + k * sxy];
        if ((d0 < 0) !== (d1 < 0)) emit(C(i, j - 1, k - 1), C(i, j, k - 1), C(i, j, k), C(i, j - 1, k));
      }
  for (let k = 1; k < cz; k++)
    for (let j = 0; j < cy; j++)
      for (let i = 1; i < cx; i++) {
        const d0 = vals[i + j * nx + k * sxy], d1 = vals[i + (j + 1) * nx + k * sxy];
        if ((d0 < 0) !== (d1 < 0)) emit(C(i - 1, j, k - 1), C(i - 1, j, k), C(i, j, k), C(i, j, k - 1));
      }
  for (let k = 0; k < cz; k++)
    for (let j = 1; j < cy; j++)
      for (let i = 1; i < cx; i++) {
        const d0 = vals[i + j * nx + k * sxy], d1 = vals[i + j * nx + (k + 1) * sxy];
        if ((d0 < 0) !== (d1 < 0)) emit(C(i - 1, j - 1, k), C(i, j - 1, k), C(i, j, k), C(i - 1, j, k));
      }

  // Smooth normals from the SDF gradient
  const positions = new Float32Array(pos);
  const normals = new Float32Array(positions.length);
  const e = h * 0.5;
  for (let v = 0; v < positions.length; v += 3) {
    const x = positions[v], y = positions[v + 1], z = positions[v + 2];
    if (def.normal) { normals.set(def.normal(x, y, z), v); continue; }
    let gx = sdf(x + e, y, z) - sdf(x - e, y, z);
    let gy = sdf(x, y + e, z) - sdf(x, y - e, z);
    let gz = sdf(x, y, z + e) - sdf(x, y, z - e);
    const l = Math.sqrt(gx * gx + gy * gy + gz * gz) || 1;
    normals[v] = gx / l; normals[v + 1] = gy / l; normals[v + 2] = gz / l;
  }

  // Orient every triangle so its face normal agrees with the SDF normals
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3;
    const ux = positions[b] - positions[a], uy = positions[b + 1] - positions[a + 1], uz = positions[b + 2] - positions[a + 2];
    const vx = positions[c] - positions[a], vy = positions[c + 1] - positions[a + 1], vz = positions[c + 2] - positions[a + 2];
    const fx = uy * vz - uz * vy, fy = uz * vx - ux * vz, fz = ux * vy - uy * vx;
    const d = fx * (normals[a] + normals[b] + normals[c]) + fy * (normals[a + 1] + normals[b + 1] + normals[c + 1]) + fz * (normals[a + 2] + normals[b + 2] + normals[c + 2]);
    if (d < 0) { const tmp = idx[t + 1]; idx[t + 1] = idx[t + 2]; idx[t + 2] = tmp; }
  }

  // Eyes: march in from the side to find the surface
  const eyes = [];
  for (const eye of def.eyes) {
    if (eye.length === 4) { eyes.push(eye); continue; } // already placed
    const [ex, ey, r] = eye;
    let z = bmax[2];
    while (z > 0 && sdf(ex, ey, z) > 0) z -= 0.005;
    const ez = z - r * 0.6;
    eyes.push([ex, ey, ez, r], [ex, ey, -ez, r]);
  }

  // Order quads along a Z-order curve, so quads close on the body are close in
  // the paint atlas too and a stroke only re-uploads a few rows of it.
  const Q = quadList.length / 4;
  const span = Math.max(bmax[0] - bmin[0], bmax[1] - bmin[1], bmax[2] - bmin[2]);
  const spread = (v) => {
    v = (v | (v << 16)) & 0x030000ff; v = (v | (v << 8)) & 0x0300f00f;
    v = (v | (v << 4)) & 0x030c30c3; return (v | (v << 2)) & 0x09249249;
  };
  const code = new Uint32Array(Q);
  for (let q = 0; q < Q; q++) {
    const k = [0, 1, 2].map((a) => {
      let s = 0;
      for (let c = 0; c < 4; c++) s += positions[3 * quadList[4 * q + c] + a];
      return Math.min(1023, Math.floor(((s / 4 - bmin[a]) / span) * 1024));
    });
    code[q] = spread(k[0]) | (spread(k[1]) << 1) | (spread(k[2]) << 2);
  }
  const order = Array.from({ length: Q }, (_, q) => q).sort((a, b) => code[a] - code[b]);
  const tris = new Uint32Array(Q * 6);
  order.forEach((q, n) => {
    for (let c = 0; c < 6; c++) tris[6 * n + c] = idx[6 * q + c];
  });

  // Quad n's two triangles are at 2n and 2n + 1, so the quads can be read
  // back from the indices (see quadsFromTris in paint.js) and the baked mesh
  // files need nothing more than the triangles.
  const indices = positions.length / 3 > 65535 ? tris : new Uint16Array(tris);
  return { positions, normals, indices, eyes };
}
