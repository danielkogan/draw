import * as THREE from './vendor/three.module.js';
import { OrbitControls } from './vendor/controls/OrbitControls.js';
import { DINOS } from './dinos.js';
import { raycastGrid } from './grid.js';
import * as paint from './paint.js';
import { makeSkinMaterial, PATTERNS, patternSwatches } from './skin.js';

const COLORS = [
  ['#ffffff', 'White'], ['#e53935', 'Red'], ['#fb8c00', 'Orange'], ['#fdd835', 'Yellow'],
  ['#7cb342', 'Lime'], ['#2e7d32', 'Green'], ['#29b6f6', 'Sky blue'],
  ['#1e5fc8', 'Blue'], ['#8e24aa', 'Purple'], ['#f06292', 'Pink'], ['#ffe9a8', 'Cream'],
  ['#795548', 'Brown'], ['#9e9e9e', 'Grey'], ['#222222', 'Black'],
];
const BASE_RGB = hexRGB('#fbfaf7');
// What the brush sprays: [r,g,b] in sRGB bytes, then how much of each pattern.
const NO_PATTERNS = new Array(paint.PATTERN_SLOTS).fill(0);
const ERASER = [...BASE_RGB, ...NO_PATTERNS];
const STORE_KEY = 'dino-paint-v1:';

function hexRGB(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}

// ---------- scene ----------

const canvas = document.getElementById('c');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, stencil: false });
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
// The light and the dino never move, so the shadow only changes with the dino.
renderer.shadowMap.autoUpdate = false;

// A grey studio wall, lit from above and behind the dino, that runs down into a
// dark floor. The noise keeps such a slow gradient from showing as bands.
function studioBackdrop() {
  const S = 512;
  const ctx = Object.assign(document.createElement('canvas'), { width: S, height: S }).getContext('2d');
  const wall = ctx.createLinearGradient(0, 0, 0, S);
  for (const [at, color] of [[0, '#767c85'], [0.3, '#62676f'], [0.55, '#3f4246'], [0.68, '#2c2d30'], [1, '#37383b']]) wall.addColorStop(at, color);
  ctx.fillStyle = wall;
  ctx.fillRect(0, 0, S, S);
  const glow = ctx.createRadialGradient(S / 2, S * 0.36, 0, S / 2, S * 0.36, S * 0.75);
  glow.addColorStop(0, 'rgba(190, 200, 215, 0.16)');
  glow.addColorStop(0.5, 'rgba(120, 130, 145, 0)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0.32)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, S, S);
  const img = ctx.getImageData(0, 0, S, S);
  for (let i = 0; i < img.data.length; i += 4) {
    const n = (Math.random() - 0.5) * 3;
    for (let k = 0; k < 3; k++) img.data[i + k] += n;
  }
  ctx.putImageData(img, 0, 0);
  const texture = new THREE.CanvasTexture(ctx.canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

const scene = new THREE.Scene();
scene.background = studioBackdrop();

const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);

scene.add(new THREE.HemisphereLight(0xe4ebf8, 0x55545c, 1.45));
const sun = new THREE.DirectionalLight(0xfffaf0, 2.5);
sun.position.set(5, 8, 5);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, near: 0.5, far: 30 });
sun.shadow.radius = 3;
sun.shadow.bias = -0.0005;
scene.add(sun);
const rim = new THREE.DirectionalLight(0xc3d2ff, 1.6);
rim.position.set(-5, 3, -6);
scene.add(rim);

const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(1, 1),
  new THREE.ShadowMaterial({ opacity: 0.6 }),
);
ground.rotation.x = -Math.PI / 2;
ground.receiveShadow = true;
scene.add(ground);

// ---------- state ----------

const state = {
  target: null, // set with the color or pattern
  size: 0.15,
  tool: 'brush',
  dino: null, // current entry from cache
};
const cache = {}; // id -> { mesh, geom, texture, patternTextures, paint, pattern, positions, normals, quads, grid, undo[] }

// Frames are only drawn when something changed.
let needsRender = true;

function sceneChanged() {
  renderer.shadowMap.needsUpdate = true;
  needsRender = true;
}

// Sends the changed rows of the paint atlases to the GPU. three.js (r160) can
// only re-upload a whole texture, so this calls texSubImage2D itself.
function flushPaint(entry) {
  const rows = entry.dirtyRows;
  const gl = renderer.getContext();
  const { W } = entry.layout, K = paint.K;
  const atlases = [[entry.texture, entry.paint]];
  if (entry.pattern) {
    const planes = paint.patternPlanes(entry);
    entry.patternTextures.forEach((t, p) => atlases.push([t, planes[p]]));
  }
  for (const [texture, data] of atlases) {
    const props = renderer.properties.get(texture);
    // not on the GPU yet: the next draw uploads all of it
    if (!props.__webglTexture || props.__version !== texture.version) continue;
    let bound = false;
    for (let r = 0; r < rows.length; r++) {
      if (!rows[r]) continue;
      let end = r;
      while (end + 1 < rows.length && rows[end + 1]) end++;
      if (!bound) {
        renderer.state.bindTexture(gl.TEXTURE_2D, props.__webglTexture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
        gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
        bound = true;
      }
      const y0 = r * K, h = (end - r + 1) * K;
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, y0, W, h, gl.RGBA, gl.UNSIGNED_BYTE,
        data.subarray(y0 * W * 4, (y0 + h) * W * 4));
      r = end;
    }
  }
  rows.fill(0);
}

function atlasTexture(entry, data, colorSpace) {
  const { W, H } = entry.layout;
  const texture = new THREE.DataTexture(data, W, H, THREE.RGBAFormat, THREE.UnsignedByteType);
  texture.colorSpace = colorSpace;
  texture.magFilter = texture.minFilter = THREE.LinearFilter;
  texture.generateMipmaps = false; // mip levels would mix neighbouring patches
  texture.needsUpdate = true;
  return texture;
}

// Gives the dino its pattern atlas the first time a pattern is painted on it.
function ensurePattern(entry) {
  if (!paint.ensurePattern(entry)) return;
  entry.patternTextures = paint.patternPlanes(entry).map((plane) => atlasTexture(entry, plane, THREE.NoColorSpace));
  entry.setPatternMaps(entry.patternTextures);
}

// ---------- dino loading ----------

if ('serviceWorker' in navigator) navigator.serviceWorker.register('./sw.js');

const worker = new Worker('./worker.js', { type: 'module' });
const pending = {};
worker.onmessage = (e) => {
  pending[e.data.id]?.(e.data);
  delete pending[e.data.id];
};
const requestMesh = (id, oldCount) => new Promise((res) => { pending[id] = res; worker.postMessage({ id, oldCount }); });

const eyeMat = new THREE.MeshStandardMaterial({ color: 0x1b1a18, roughness: 0.25 });
const shineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });

async function makeEntry(id, data) {
  const r = data.render;
  const geom = new THREE.BufferGeometry();
  geom.setAttribute('position', new THREE.BufferAttribute(r.positions, 3));
  geom.setAttribute('normal', new THREE.BufferAttribute(r.normals, 3));
  geom.setAttribute('uv', new THREE.BufferAttribute(r.uvs, 2));
  geom.setIndex(new THREE.BufferAttribute(r.index, 1));
  geom.computeBoundingBox();
  geom.computeBoundingSphere();

  const entry = {
    id, geom, positions: data.positions, normals: data.normals, indices: data.indices,
    quads: data.quads, grid: data.grid, layout: data.layout, undo: [],
  };
  paint.createPaint(entry, BASE_RGB);
  entry.texture = atlasTexture(entry, entry.paint, THREE.SRGBColorSpace);
  if (DINOS[id].model?.relief) entry.reliefTexture = await loadRelief(id, entry.layout);
  const skin = makeSkinMaterial(entry.texture, entry.reliefTexture);
  entry.setPatternMaps = skin.setPatternMaps;

  const mesh = new THREE.Mesh(geom, skin.material);
  entry.mesh = mesh;
  mesh.castShadow = true;
  mesh.receiveShadow = true;

  for (const [x, y, z, r] of data.eyes) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(r, 20, 14), eyeMat);
    eye.position.set(x, y, z);
    const shine = new THREE.Mesh(new THREE.SphereGeometry(r * 0.3, 10, 8), shineMat);
    shine.position.set(r * 0.35, r * 0.45, Math.sign(z) * r * 0.65);
    eye.add(shine);
    mesh.add(eye);
  }

  await loadPaint(entry, data.remap);
  entry.dirtyRows.fill(0); // the first draw uploads everything
  return entry;
}

// The dino's relief (see skin.js), or null if it can't be loaded: the dino then
// just has smooth skin.
async function loadRelief(id, { H, PR }) {
  try {
    const texture = await new THREE.TextureLoader().loadAsync(`meshes/${id}-relief.png`);
    const { width, height } = texture.image;
    const patch = width / PR; // its texels per quad, as paint.K is for the paint
    if (!Number.isInteger(patch) || height !== (H / paint.K) * patch) throw new Error('relief does not match the mesh');
    texture.userData.patch = patch;
    texture.colorSpace = THREE.NoColorSpace;
    texture.flipY = false; // laid out like the atlas, row 0 at v = 0
    texture.magFilter = THREE.LinearFilter;
    // mip levels only keep patches apart if their size is a power of 2 (see skin.js)
    texture.generateMipmaps = patch % 8 === 0;
    texture.minFilter = texture.generateMipmaps ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
    return texture;
  } catch (err) {
    console.warn(`no relief for ${id}:`, err);
    return null;
  }
}

// The model's own colors laid out like the paint atlas (see tools/colors.mjs),
// as RGBA bytes, or null if they can't be loaded.
async function loadColors(id, { W, H }) {
  try {
    const img = new Image();
    img.src = `meshes/${id}-colors.png`;
    await img.decode();
    if (img.width !== W || img.height !== H) throw new Error('colors do not match the mesh');
    const ctx = Object.assign(document.createElement('canvas'), { width: W, height: H }).getContext('2d', { willReadFrequently: true });
    ctx.drawImage(img, 0, 0);
    return ctx.getImageData(0, 0, W, H).data;
  } catch (err) {
    console.warn(`no colors for ${id}:`, err);
    return null;
  }
}

const loadingEl = document.getElementById('loading');
let loadToken = 0;

async function selectDino(id) {
  const token = ++loadToken;
  document.querySelectorAll('#dinos button').forEach((b) => {
    b.classList.toggle('on', b.dataset.id === id);
    if (b.dataset.id === id) b.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' });
  });
  document.getElementById('colors').hidden = !DINOS[id].model?.colors;
  try { localStorage.setItem(STORE_KEY + 'last', id); } catch {}
  if (state.dino) {
    scene.remove(state.dino.mesh);
    state.dino.texture.dispose(); // frees GPU memory; uploaded again when shown
    state.dino.patternTextures?.forEach((t) => t.dispose());
    state.dino.reliefTexture?.dispose();
    sceneChanged();
  }
  state.dino = null;

  if (!cache[id]) {
    loadingEl.classList.add('show');
    const data = await requestMesh(id, oldVertexColors(id).length / 3);
    cache[id] = await makeEntry(id, data);
    loadingEl.classList.remove('show');
  }
  if (token !== loadToken) return;
  state.dino = cache[id];
  scene.add(state.dino.mesh);
  fitGround(state.dino.geom.boundingBox);
  fitCamera(state.dino.geom.boundingBox);
  sceneChanged();
}

// The ground only catches the dino's shadow, and every pixel it covers has to
// sample the shadow map, so keep it just big enough for that shadow.
function fitGround(box) {
  const x0 = box.min.x - (box.max.y * sun.position.x) / sun.position.y - 1, x1 = box.max.x + 1;
  const z0 = box.min.z - (box.max.y * sun.position.z) / sun.position.y - 1, z1 = box.max.z + 1;
  ground.scale.set(x1 - x0, z1 - z0, 1);
  ground.position.set((x0 + x1) / 2, 0, (z0 + z1) / 2);
}

// Free area between the dino picker and the spray cans; the camera is centered
// and fitted to it.
function freeArea() {
  const w = window.innerWidth, h = window.innerHeight;
  const y0 = document.getElementById('dinos').getBoundingClientRect().bottom + 12;
  const y1 = document.getElementById('bench').getBoundingClientRect().top;
  // where there is room, long dinos also stay clear of the column of buttons on
  // the right (and as far from the left, to stay in the middle)
  const buttons = document.getElementById('actions').getBoundingClientRect();
  const side = w > 740 && buttons.bottom > y0 ? w - buttons.left + 8 : 16;
  return { x0: side, x1: w - side, y0, y1: Math.max(y1, y0 + 80), w, h };
}

function fitCamera(box) {
  const a = freeArea();
  camera.setViewOffset(a.w, a.h, a.w / 2 - (a.x0 + a.x1) / 2, a.h / 2 - (a.y0 + a.y1) / 2, a.w, a.h);
  const center = box.getCenter(new THREE.Vector3());
  const radius = box.getSize(new THREE.Vector3()).length() / 2;
  const tv = Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
  const tanV = tv * (a.y1 - a.y0) / a.h;
  const tanH = tv * camera.aspect * (a.x1 - a.x0) / a.w;
  const dir = new THREE.Vector3(0.35, 0.28, 1).normalize();
  const right = new THREE.Vector3(0, 1, 0).cross(dir).normalize();
  const up = dir.clone().cross(right);
  // the nearest the camera can be with every corner of the box in the free area
  let dist = 0;
  const p = new THREE.Vector3();
  for (let i = 0; i < 8; i++) {
    p.set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z).sub(center);
    dist = Math.max(dist, p.dot(dir) + Math.max(Math.abs(p.dot(right)) / tanH, Math.abs(p.dot(up)) / tanV));
  }
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir, dist);
  controls.minDistance = radius * 0.6;
  controls.maxDistance = dist * 2.2;
  controls.update();
}

// ---------- painting ----------

const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();

function localHit(clientX, clientY) {
  const entry = state.dino;
  if (!entry) return null;
  const r = canvas.getBoundingClientRect();
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const { origin: o, direction: d } = raycaster.ray;
  const hit = raycastGrid(entry.grid, entry.positions, entry.indices, o.x, o.y, o.z, d.x, d.y, d.z);
  if (hit) hit.distance = o.distanceTo(hit.local);
  return hit;
}

// Undo keeps what each action overwrote. All dinos share one memory budget;
// when it runs out, the other dinos' history goes first, then the oldest steps.
const UNDO_BYTES = 32e6;
function pushUndo(entry, rec) {
  entry.undo.push(rec);
  if (entry.undo.length > 30) entry.undo.shift();
  const entries = Object.values(cache).filter((e) => e !== entry).concat(entry);
  let total = 0;
  for (const e of entries) for (const r of e.undo) total += r.size;
  for (const e of entries)
    while (total > UNDO_BYTES && e.undo.length > (e === entry ? 1 : 0)) total -= e.undo.shift().size;
}

// stroke handling
let stroke = null; // { id, lastX, lastY, lastTime, entry, rec, target, spray, step }

// The brush is a spray can: each puff adds some paint, and holding the finger
// still keeps spraying. The first puff is stronger so a tap shows.
const PUFF = 0.35, FIRST_PUFF = 0.6, PUFF_EVERY = 35; // ms

function paintAt(x, y, alpha = PUFF) {
  stroke.lastTime = performance.now();
  const hit = localHit(x, y);
  if (!hit) return;
  const a = stroke.spray ? alpha : 1;
  if (paint.stamp(stroke.entry, hit.local, hit.face.normal, stroke.target, state.size, stroke.rec, a, stroke.spray)) needsRender = true;
  // Stamps a quarter of the brush apart look continuous; closer is wasted work.
  const pxPerUnit = canvas.clientHeight / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2) * hit.distance);
  stroke.step = Math.min(12, Math.max(2, 0.25 * state.size * pxPerUnit));
}

function paintTo(x, y) {
  const dx = x - stroke.lastX, dy = y - stroke.lastY;
  const dist = Math.hypot(dx, dy);
  const steps = Math.max(1, Math.ceil(dist / stroke.step));
  for (let s = 1; s <= steps; s++) paintAt(stroke.lastX + (dx * s) / steps, stroke.lastY + (dy * s) / steps);
  stroke.lastX = x;
  stroke.lastY = y;
}

// Registered BEFORE OrbitControls so we can swallow touches that land on the dino.
canvas.addEventListener('pointerdown', (e) => {
  if (state.tool === 'rotate' || stroke || !state.dino) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const hit = localHit(e.clientX, e.clientY);
  if (!hit) return; // empty space -> orbit controls
  e.stopImmediatePropagation();
  e.preventDefault();
  const entry = state.dino;
  const target = state.tool === 'eraser' ? ERASER : state.target;
  if (target.some((v, k) => k >= 3 && v)) ensurePattern(entry);
  if (state.tool === 'fill') {
    const rec = paint.fullRecord(entry);
    paint.floodFill(entry, paint.nearestTexel(entry, hit.tri >> 1, hit.local), target, rec.bytes, rec.pattern);
    pushUndo(entry, rec);
    needsRender = true;
    savePaintSoon(entry);
    return;
  }
  canvas.setPointerCapture(e.pointerId);
  stroke = {
    id: e.pointerId, lastX: e.clientX, lastY: e.clientY, lastTime: 0, entry, step: 5,
    rec: paint.beginRecord(entry), target, spray: state.tool !== 'eraser',
  };
  paintAt(e.clientX, e.clientY, FIRST_PUFF);
});

canvas.addEventListener('pointermove', (e) => {
  if (!stroke || e.pointerId !== stroke.id) return;
  e.stopImmediatePropagation();
  const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
  for (const ce of events.length ? events : [e]) paintTo(ce.clientX, ce.clientY);
});

function endStroke(e) {
  if (!stroke || e.pointerId !== stroke.id) return;
  e.stopImmediatePropagation();
  const rec = paint.endRecord(stroke.rec);
  if (rec) {
    pushUndo(stroke.entry, rec);
    savePaintSoon(stroke.entry);
  }
  stroke = null;
}
canvas.addEventListener('pointerup', endStroke);
canvas.addEventListener('pointercancel', endStroke);

const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.dampingFactor = 0.08;
controls.maxPolarAngle = Math.PI * 0.53;
controls.rotateSpeed = 0.9;

// ---------- persistence ----------

// Paintings go to IndexedDB (they are a few MB each, too big for localStorage).
const db = new Promise((resolve) => {
  try {
    const req = indexedDB.open('dino-paint', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('paint');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null);
  } catch { resolve(null); }
});

async function dbCall(mode, fn) {
  const d = await db;
  if (!d) return null;
  return new Promise((resolve) => {
    try {
      const tx = d.transaction('paint', mode);
      const req = fn(tx.objectStore('paint'));
      tx.oncomplete = () => resolve(req.result);
      tx.onerror = tx.onabort = () => resolve(null);
    } catch { resolve(null); }
  });
}

const saveTimers = {};
function savePaintSoon(entry) {
  clearTimeout(saveTimers[entry.id]);
  saveTimers[entry.id] = setTimeout(() => savePaint(entry), 600);
}
async function savePaint(entry) {
  const { W, H, Q } = entry.layout;
  // patterns: all planes as they are (every channel is used); older saves
  // have `pattern`, the rgb of the first plane only
  const patterns = entry.pattern ? entry.pattern.slice() : null;
  const key = await dbCall('readwrite', (s) => s.put({ W, H, Q, rgb: paint.packRGB(entry.paint), patterns }, entry.id));
  // the old vertex-color save is no longer needed once this one is stored
  if (key) try { localStorage.removeItem(STORE_KEY + entry.id); } catch {}
}
// Saved before paint moved into a texture: one linear rgb byte triple per vertex.
function oldVertexColors(id) {
  try { return atob(localStorage.getItem(STORE_KEY + id) || ''); } catch { return ''; }
}
// remap: for vertex colors saved on an older mesh, the old vertex for each new one.
async function loadPaint(entry, remap) {
  const { W, H, Q } = entry.layout;
  const saved = await dbCall('readonly', (s) => s.get(entry.id));
  if (saved && saved.W === W && saved.H === H && saved.Q === Q && paint.unpackRGB(entry, entry.paint, saved.rgb)) {
    if (saved.patterns || saved.pattern) {
      ensurePattern(entry);
      if (saved.patterns?.length === entry.pattern.length) entry.pattern.set(saved.patterns);
      else if (saved.pattern) paint.unpackRGB(entry, paint.patternPlanes(entry)[0], saved.pattern);
    }
    return;
  }

  const bin = oldVertexColors(entry.id);
  if (!bin) return;
  const n = entry.positions.length / 3, bytes = new Uint8Array(n * 3);
  if (bin.length === n * 3) for (let i = 0; i < bytes.length; i++) bytes[i] = bin.charCodeAt(i);
  else if (remap) for (let v = 0; v < n; v++) for (let a = 0; a < 3; a++) bytes[3 * v + a] = bin.charCodeAt(3 * remap[v] + a);
  else return;
  paint.bakeVertexColors(entry, bytes);
  savePaint(entry);
}

// ---------- UI ----------

const dinosNav = document.getElementById('dinos');
for (const [id, def] of Object.entries(DINOS)) {
  if (def.hidden) continue;
  const b = document.createElement('button');
  b.textContent = def.name;
  b.dataset.id = id;
  b.onclick = () => selectDino(id);
  dinosNav.appendChild(b);
}

// The shelf: a can for every color, then every pattern, then a color of your own.
const cansEl = document.getElementById('cans');
function addCan(tag, name, css) {
  const el = document.createElement(tag);
  el.className = 'can';
  el.style.setProperty('--paint', css);
  el.setAttribute('aria-label', name);
  el.innerHTML = '<span class="slot"><span class="tin"><span class="nozzle"></span><span class="dome"></span>'
    + '<span class="body"></span><span class="cap"></span></span></span><span class="name"><b></b></span>';
  el.querySelector('b').textContent = name;
  cansEl.appendChild(el);
  return el;
}
function pick(el, brushCss) {
  for (const c of cansEl.children) c.classList.toggle('on', c === el);
  document.documentElement.style.setProperty('--brush', brushCss);
  if (state.tool === 'eraser' || state.tool === 'rotate') setTool('brush');
}
function setColor(hex, el) {
  state.target = [...hexRGB(hex), ...NO_PATTERNS];
  pick(el, hex);
}
// A pattern covers what is under it, so its color part is black (see skin.js).
function setPattern(index, el, css) {
  state.target = [0, 0, 0, ...NO_PATTERNS];
  state.target[3 + index] = 255;
  pick(el, css);
}
for (const [hex, name] of COLORS) {
  const el = addCan('button', name, hex);
  el.onclick = () => setColor(hex, el);
}
// Lava has no can any more, but keeps its place in PATTERNS for paintings made with it.
const PATTERN_NAMES = {
  zebra: 'Zebra', sand: 'Sand', rainbow: 'Rainbow', leopard: 'Leopard',
  giraffe: 'Giraffe', jungle: 'Jungle', space: 'Space',
};
patternSwatches(renderer, 72, 160).forEach((url, i) => {
  if (!PATTERN_NAMES[PATTERNS[i]]) return;
  const css = `url(${url})`;
  const el = addCan('button', PATTERN_NAMES[PATTERNS[i]], css);
  el.onclick = () => setPattern(i, el, css);
});
const customCan = addCan('label', 'Your color', '#d9dbdf');
customCan.classList.add('custom');
const custom = Object.assign(document.createElement('input'), { type: 'color', id: 'customColor', value: '#3fa7d6' });
custom.setAttribute('aria-label', 'Your color');
customCan.appendChild(custom);
custom.addEventListener('input', () => {
  customCan.style.setProperty('--paint', custom.value);
  setColor(custom.value, customCan);
});
cansEl.style.setProperty('--count', cansEl.children.length);
setColor(COLORS[1][0], cansEl.children[1]);

// A mouse wheel only scrolls down, and these two rows only go sideways.
for (const row of [cansEl, dinosNav]) {
  row.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) row.scrollLeft += e.deltaY;
  }, { passive: true });
}

function setTool(tool) {
  state.tool = tool;
  document.querySelectorAll('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.tool === tool));
}
document.querySelectorAll('#modes button').forEach((b) => (b.onclick = () => setTool(b.dataset.tool)));

document.querySelectorAll('#sizes button').forEach((b) => {
  b.onclick = () => {
    state.size = parseFloat(b.dataset.size);
    document.querySelectorAll('#sizes button').forEach((x) => x.classList.toggle('on', x === b));
    if (state.tool !== 'brush' && state.tool !== 'eraser') setTool('brush');
  };
});

document.getElementById('undo').onclick = () => {
  const entry = state.dino;
  if (!entry || !entry.undo.length || stroke) return;
  paint.restore(entry, entry.undo.pop());
  needsRender = true;
  savePaintSoon(entry);
};

// Paints the dino in its model's own colors (undoable, like clear).
document.getElementById('colors').onclick = async () => {
  const entry = state.dino;
  if (!entry || stroke || !DINOS[entry.id].model?.colors) return;
  loadingEl.classList.add('show');
  const rgba = await loadColors(entry.id, entry.layout);
  loadingEl.classList.remove('show');
  if (!rgba || stroke) return;
  pushUndo(entry, paint.fullRecord(entry));
  paint.paintAll(entry, rgba);
  needsRender = true;
  savePaintSoon(entry);
};

document.getElementById('clear').onclick = () => {
  const entry = state.dino;
  if (!entry || stroke) return;
  pushUndo(entry, paint.fullRecord(entry));
  paint.fillAll(entry, BASE_RGB);
  needsRender = true;
  savePaintSoon(entry);
};

document.getElementById('save').onclick = async () => {
  draw(); // the canvas can only be read right after drawing
  // without the strip that lies under the shelf
  const shown = document.getElementById('bench').getBoundingClientRect().top / canvas.clientHeight;
  const picture = Object.assign(document.createElement('canvas'), { width: canvas.width, height: Math.round(canvas.height * shown) });
  picture.getContext('2d').drawImage(canvas, 0, 0);
  const blob = await new Promise((r) => picture.toBlob(r, 'image/png'));
  const name = `dino-${state.dino?.id || 'art'}-${Date.now()}.png`;
  const file = new File([blob], name, { type: 'image/png' });
  if (navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};

// Who made the models (CC BY asks for it to be reachable from the app).
const credits = document.getElementById('credits');
for (const { name, credit } of Object.values(DINOS)) {
  if (!credit) continue;
  const link = (text, href) => Object.assign(document.createElement('a'), { textContent: text, href, target: '_blank', rel: 'noopener' });
  const li = document.createElement('li');
  li.append(name + ': ', link(credit.title, credit.url), ' by ', link(credit.author, credit.authorUrl));
  credits.querySelector('ul').append(li);
}
const aboutButton = document.getElementById('about');
function closeCredits() {
  credits.hidden = true;
  aboutButton.focus({ preventScroll: true });
}
aboutButton.onclick = () => {
  credits.hidden = false;
  document.getElementById('creditsClose').focus();
};
document.getElementById('creditsClose').onclick = closeCredits;
credits.addEventListener('click', (e) => { if (e.target === credits) closeCredits(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !credits.hidden) closeCredits(); });

// block page gestures (pinch-zoom, double-tap zoom) on iPad
document.addEventListener('gesturestart', (e) => e.preventDefault());
document.addEventListener('dblclick', (e) => e.preventDefault());

// ---------- loop ----------

// Pixel ratio steps down while the frame rate is low. Each launch starts one
// step above the last result, so a one-off slow session doesn't stick forever.
const PIXEL_RATIOS = [2, 1.5, 1.25, 1];
const QUALITY_KEY = STORE_KEY + 'quality';
let quality = 0;
try { quality = Math.max(0, (parseInt(localStorage.getItem(QUALITY_KEY), 10) || 0) - 1); } catch {}

function applyQuality() {
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, PIXEL_RATIOS[quality]));
  try { localStorage.setItem(QUALITY_KEY, quality); } catch {}
}
applyQuality();

const frameTimes = [];
let lastFrame = 0; // previous frame's time, 0 if nothing was drawn then

function watchFrameRate(now) {
  if (lastFrame) frameTimes.push(now - lastFrame);
  lastFrame = now;
  if (frameTimes.length < 24) return;
  const median = frameTimes.sort((a, b) => a - b)[12];
  frameTimes.length = 0;
  if (median > 25 && quality < PIXEL_RATIOS.length - 1) {
    quality++;
    applyQuality();
  }
}

function draw() {
  if (state.dino) flushPaint(state.dino);
  renderer.render(scene, camera);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  needsRender = true;
}
window.addEventListener('resize', () => {
  resize();
  if (state.dino) fitCamera(state.dino.geom.boundingBox);
});
resize();

controls.addEventListener('change', () => { needsRender = true; });
// iOS can drop the canvas contents or the whole context in the background.
document.addEventListener('visibilitychange', () => { needsRender = true; });
canvas.addEventListener('webglcontextrestored', sceneChanged);

renderer.setAnimationLoop((now) => {
  controls.update(); // keeps the damping going after the finger lifts
  if (stroke?.spray && now - stroke.lastTime > PUFF_EVERY) paintAt(stroke.lastX, stroke.lastY);
  if (!needsRender) {
    lastFrame = 0;
    return;
  }
  needsRender = false;
  watchFrameRate(now); // may resize the canvas, so it has to come before draw
  draw();
});

let last;
try { last = localStorage.getItem(STORE_KEY + 'last'); } catch {}
selectDino(DINOS[last] && !DINOS[last].hidden ? last : 'trex');
