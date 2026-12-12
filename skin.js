// The dino's skin: scales drawn in the shader on top of the paint, and the
// patterned spray paints (zebra, sand, rainbow, leopard, ...).
//
// Paint is 3 + 8 numbers per texel of the paint atlas (see paint.js): a solid
// color, premultiplied by how much of the texel it covers, in the color
// texture, and how much each pattern covers, in the two pattern textures. The
// shader adds them up: color + zebra * zebra(p) + sand * sand(p) + ...
// Spraying anything is then a plain blend of those numbers toward the
// spray's own, so brush, fill, undo and edges work the same for every can.
// Patterns are computed per pixel from the position on the body, so they
// stay sharp however close the camera gets.
//
// A dino made from a model can bring its own relief instead of the scales: an
// image with a patch for every quad, like the paint atlas, that holds the
// model's normal in object space, scaled by how much its creases are shaded (see
// tools/relief.mjs). Its patches may be finer than the paint's.

import * as THREE from './vendor/three.module.js';
import { K } from './paint.js';

// In the order of the pattern channels: the RGBA of the first pattern
// texture, then of the second. At most PATTERN_SLOTS (paint.js).
export const PATTERNS = ['zebra', 'sand', 'rainbow', 'leopard', 'giraffe', 'jungle', 'lava', 'space'];

// Scales per unit of length; the dinos are about 5-7 units long.
const SCALE_DENSITY = 18;
// How high a scale stands above the grooves between them, in units.
const SCALE_HEIGHT = 0.006;

const PARS_VERTEX = /* glsl */ `
varying vec3 vObj;
`;

const PARS_FRAGMENT = /* glsl */ `
uniform sampler2D patternMap;
uniform sampler2D patternMap2;
varying vec3 vObj;
#ifdef RELIEF
uniform sampler2D reliefMap;
uniform mat3 normalMatrix;

// uv is in the paint atlas. Both atlases have the same patches, with the outer
// texels on the patch's edges, but the relief's are RELIEF_PATCH texels wide.
// pix is how much of the body one pixel covers.
vec3 readRelief(vec2 uv, float pix) {
  vec2 patches = vec2(textureSize(reliefMap, 0)) / RELIEF_PATCH;
  vec2 t = uv * patches;
  vec2 in01 = clamp((fract(t) * PAINT_PATCH - 0.5) / (PAINT_PATCH - 1.0), 0.0, 1.0);
  // From afar, smaller mip levels. Down to 2 x 2 texels they never mix patches,
  // as long as the spot read stays half a texel of that level off the edge.
  float lod = clamp(log2(pix / RELIEF_TEXEL), 0.0, RELIEF_LODS);
  float edge = 0.5 * exp2(ceil(lod));
  vec2 at = clamp(0.5 + in01 * (RELIEF_PATCH - 1.0), edge, RELIEF_PATCH - edge);
  return textureLod(reliefMap, (floor(t) + at / RELIEF_PATCH) / patches, lod).rgb * 2.0 - 1.0;
}
#endif

vec3 hash3(vec3 p) {
  p = vec3(dot(p, vec3(127.1, 311.7, 74.7)), dot(p, vec3(269.5, 183.3, 246.1)), dot(p, vec3(113.5, 271.9, 124.6)));
  return fract(sin(p) * 43758.5453);
}
float hash1(float n) { return fract(sin(n) * 43758.5453); }

float vnoise(vec3 x) {
  vec3 p = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n = p.x + p.y * 57.0 + p.z * 113.0;
  return mix(
    mix(mix(hash1(n), hash1(n + 1.0), f.x), mix(hash1(n + 57.0), hash1(n + 58.0), f.x), f.y),
    mix(mix(hash1(n + 113.0), hash1(n + 114.0), f.x), mix(hash1(n + 170.0), hash1(n + 171.0), f.x), f.y),
    f.z);
}
float fbm(vec3 x) { return 0.55 * vnoise(x) + 0.3 * vnoise(x * 2.03) + 0.15 * vnoise(x * 4.1); }

// Distances to the nearest and second nearest scale center, and a random
// number for the nearest scale.
vec3 scaleCells(vec3 x) {
  vec3 p = floor(x), f = fract(x);
  float d1 = 9.0, d2 = 9.0, id = 0.0;
  for (int k = -1; k <= 1; k++)
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++) {
    vec3 b = vec3(float(i), float(j), float(k));
    vec3 h = hash3(p + b);
    vec3 r = b + 0.2 + 0.6 * h - f;
    float d = dot(r, r);
    if (d < d1) { d2 = d1; d1 = d; id = h.x; }
    else if (d < d2) d2 = d;
  }
  return vec3(sqrt(d1), sqrt(d2), id);
}

vec3 toLinear(vec3 c) { return pow(c, vec3(2.2)); }

// pix is how much of the body one pixel covers. Derivatives can't be taken
// in here, as these only run where their paint is.
vec3 zebraPaint(vec3 p, float pix) {
  float t = p.x * 3.3 + p.y * 0.9 + 0.9 * fbm(p * 0.8) + 0.25 * vnoise(p * 3.1);
  float s = sin(t * 6.2832);
  float aa = 6.2832 * 3.5 * pix + 0.02;
  return mix(vec3(0.012), vec3(0.85), smoothstep(-aa, aa, s + 0.05));
}

vec3 sandPaint(vec3 p, float pix) {
  float n = fbm(p * 2.2);
  vec3 c = mix(toLinear(vec3(0.89, 0.80, 0.62)), toLinear(vec3(0.70, 0.55, 0.38)), smoothstep(0.35, 0.7, n));
  c = mix(c, toLinear(vec3(0.48, 0.36, 0.25)), smoothstep(0.62, 0.8, fbm(p * 5.0 + 7.0)) * 0.8);
  // grains, faded out when they get smaller than a pixel
  vec3 g = p * 70.0;
  float fade = 1.0 - smoothstep(0.3, 0.8, 70.0 * pix);
  float grain = hash1(dot(floor(g), vec3(1.0, 57.0, 113.0)));
  c *= 1.0 + fade * (grain > 0.82 ? -0.45 : (grain < 0.12 ? 0.25 : 0.0));
  return c;
}

vec3 rainbowPaint(vec3 p) {
  float h = fract(p.x * 0.22 - p.y * 0.28 + 0.12 * fbm(p * 1.3));
  vec3 c = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
  return toLinear(mix(vec3(1.0), c, 0.88));
}

// A little noise to make cell borders wobble like they grew, not got drawn.
vec3 wobble(vec3 p, float f) {
  return vec3(vnoise(p * f), vnoise(p * f + 5.2), vnoise(p * f + 9.7)) - 0.5;
}

// Rosettes: broken dark rings around darker tan, and some plain spots.
vec3 leopardPaint(vec3 p, float pix) {
  const float SC = 4.2;
  vec3 x = p * SC + 0.7 * wobble(p, 2.3);
  vec3 c = scaleCells(x);
  float aa = SC * pix * 1.5 + 0.015;
  vec3 col = mix(toLinear(vec3(0.95, 0.77, 0.43)), toLinear(vec3(0.99, 0.90, 0.68)), 0.6 * smoothstep(0.35, 0.75, fbm(p * 1.4)));
  float d = c.x + 0.1 * (vnoise(x * 3.3) - 0.5);
  float r = 0.42 + 0.08 * fract(c.z * 7.0);
  if (c.z < 0.25) {
    // a small solid spot
    float r2 = 0.55 * r;
    return mix(col, toLinear(vec3(0.10, 0.06, 0.03)), smoothstep(r2 + aa, r2 - aa, d));
  }
  float inside = smoothstep(r - 0.13 + aa, r - 0.13 - aa, d);
  col = mix(col, toLinear(vec3(0.78, 0.50, 0.22)), inside);
  float ring = smoothstep(r + aa, r - aa, d) * smoothstep(r - 0.15 - aa, r - 0.15 + aa, d);
  ring *= smoothstep(0.28, 0.4, vnoise(x * 2.6 + 3.0)); // gaps in the ring
  return mix(col, toLinear(vec3(0.10, 0.06, 0.03)), ring);
}

// Brown patches parted by a net of cream lines.
vec3 giraffePaint(vec3 p, float pix) {
  const float SC = 3.0;
  vec3 x = p * SC + 0.45 * wobble(p, 3.1);
  vec3 c = scaleCells(x);
  float e = c.y - c.x; // 0 on the border between two patches
  float aa = SC * pix * 2.0 + 0.02;
  vec3 brown = toLinear(mix(vec3(0.66, 0.36, 0.13), vec3(0.47, 0.23, 0.08), c.z));
  brown *= 0.85 + 0.3 * fbm(p * 7.0);
  return mix(toLinear(vec3(0.97, 0.91, 0.77)), brown, smoothstep(0.15 - aa, 0.15 + aa, e));
}

// Camouflage of the jungle: blobs of greens and mud.
vec3 junglePaint(vec3 p, float pix) {
  float aa = 2.5 * pix + 0.006;
  vec3 c = toLinear(vec3(0.60, 0.68, 0.33));
  c = mix(c, toLinear(vec3(0.30, 0.47, 0.17)), smoothstep(0.5 - aa, 0.5 + aa, fbm(p * 1.9)));
  c = mix(c, toLinear(vec3(0.45, 0.35, 0.19)), smoothstep(0.57 - aa, 0.57 + aa, fbm(p * 2.4 + 11.0)));
  c = mix(c, toLinear(vec3(0.12, 0.20, 0.09)), smoothstep(0.6 - aa, 0.6 + aa, fbm(p * 3.0 + 23.0)));
  return c;
}

// Dark cooled rock split by glowing cracks.
vec3 lavaPaint(vec3 p, float pix) {
  const float SC = 3.6;
  vec3 x = p * SC + 0.6 * wobble(p, 2.7);
  vec3 c = scaleCells(x);
  float e = c.y - c.x;
  float aa = SC * pix * 2.0 + 0.015;
  vec3 rock = toLinear(mix(vec3(0.15, 0.12, 0.12), vec3(0.27, 0.21, 0.19), c.z)) * (0.75 + 0.5 * fbm(p * 6.0));
  float glow = 1.0 - smoothstep(0.0, 0.32, e);
  vec3 col = mix(rock, toLinear(vec3(0.80, 0.16, 0.02)), glow * glow * 0.85);
  float crack = 1.0 - smoothstep(0.05 - aa, 0.05 + aa, e);
  vec3 hot = mix(toLinear(vec3(1.0, 0.32, 0.02)), toLinear(vec3(1.0, 0.86, 0.25)), 1.0 - smoothstep(0.0, 0.035, e));
  return mix(col, hot, crack);
}

// Night sky: nebulas and stars.
vec3 spacePaint(vec3 p, float pix) {
  float n = fbm(p * 1.1 + 1.6 * fbm(p * 1.7));
  vec3 c = mix(toLinear(vec3(0.04, 0.03, 0.14)), toLinear(vec3(0.33, 0.10, 0.50)), smoothstep(0.38, 0.78, n));
  c = mix(c, toLinear(vec3(0.16, 0.45, 0.85)), 0.7 * smoothstep(0.58, 0.85, fbm(p * 2.0 + 30.0)));
  c = mix(c, toLinear(vec3(0.95, 0.40, 0.65)), 0.45 * smoothstep(0.66, 0.9, fbm(p * 2.6 + 50.0)));
  // a star in some cells of a grid, faded out when they get smaller than a pixel
  const float SC = 20.0;
  vec3 g = p * SC;
  vec3 h = hash3(floor(g));
  float d = length(fract(g) - 0.25 - 0.5 * h);
  float r = 0.06 + 0.09 * h.y;
  float aa = SC * pix + 0.01;
  float star = step(0.7, h.z) * (1.0 - smoothstep(r - aa * 0.5, r + aa, d)) * (1.0 - smoothstep(0.35, 0.8, SC * pix));
  return mix(c, vec3(1.0, 0.97, 0.88), star);
}

// Bump mapping from a height given per pixel (Mikkelsen 2010), with the
// height in object units so the scales keep their size at any zoom.
vec3 bumpNormal(vec3 surfPos, vec3 n, vec2 dH, float faceDir) {
  vec3 sx = dFdx(surfPos), sy = dFdy(surfPos);
  vec3 r1 = cross(sy, n), r2 = cross(n, sx);
  float det = dot(sx, r1) * faceDir;
  vec3 grad = sign(det) * (dH.x * r1 + dH.y * r2);
  return normalize(abs(det) * n - grad);
}
`;

const COLOR_FRAGMENT = /* glsl */ `
  float scaleH = 0.0;
  float scaleShade = 1.0;
  float pix = length(fwidth(vObj));
#ifdef RELIEF
  vec3 relief = readRelief(vMapUv, pix);
  scaleShade = clamp(length(relief), 0.0, 1.0);
#else
  {
    vec3 x = vObj * ${SCALE_DENSITY.toFixed(1)};
    // Scales smaller than a few pixels would only flicker, so they fade out.
    float fade = 1.0 - smoothstep(0.15, 0.45, length(fwidth(x)));
    if (fade > 0.0) {
      vec3 c = scaleCells(x);
      // 0 at a scale's center, 1 on the groove halfway to the next one
      float r = clamp(2.0 * c.x / (c.x + c.y), 0.0, 1.0);
      // each scale a low plate with a rounded edge: lit evenly on top, so the
      // skin reads as calm texture rather than gravel
      scaleH = fade * (1.0 - smoothstep(0.55, 1.0, r));
      scaleShade = 1.0 - fade * (0.16 * smoothstep(0.8, 1.0, r) + 0.05 * c.z);
    }
  }
#endif
  vec4 pat = texture2D(patternMap, vMapUv);
  vec4 pat2 = texture2D(patternMap2, vMapUv);
  vec3 paint = diffuseColor.rgb; // the color texture, read by map_fragment
  if (pat.x > 0.002) paint += pat.x * zebraPaint(vObj, pix);
  if (pat.y > 0.002) paint += pat.y * sandPaint(vObj, pix);
  if (pat.z > 0.002) paint += pat.z * rainbowPaint(vObj);
  if (pat.w > 0.002) paint += pat.w * leopardPaint(vObj, pix);
  if (pat2.x > 0.002) paint += pat2.x * giraffePaint(vObj, pix);
  if (pat2.y > 0.002) paint += pat2.y * junglePaint(vObj, pix);
  if (pat2.z > 0.002) paint += pat2.z * lavaPaint(vObj, pix);
  if (pat2.w > 0.002) paint += pat2.w * spacePaint(vObj, pix);
  diffuseColor.rgb = paint * scaleShade;
`;

// No patterns painted yet: every texel reads as none.
// (DataTexture's default is RGBA, so alpha is 0 too.)
const NO_PATTERN = new THREE.DataTexture(new Uint8Array(4), 1, 1);
NO_PATTERN.needsUpdate = true;

// map: the color texture; relief: the relief texture or null. Returns the
// material and a setter for the two pattern textures, which a dino only gets
// once a pattern is painted on it.
export function makeSkinMaterial(map, relief) {
  const mat = new THREE.MeshStandardMaterial({ map, roughness: 0.62, metalness: 0 });
  const patternMap = { value: NO_PATTERN }, patternMap2 = { value: NO_PATTERN };
  if (relief) {
    const patch = relief.userData.patch;
    mat.defines = {
      ...mat.defines, RELIEF: '',
      PAINT_PATCH: K.toFixed(1), RELIEF_PATCH: patch.toFixed(1),
      // the mesh's quads are some 0.025 wide
      RELIEF_TEXEL: (0.025 / (patch - 1)).toFixed(6),
      RELIEF_LODS: (relief.generateMipmaps ? Math.log2(patch) - 1 : 0).toFixed(1),
    };
  }
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.patternMap = patternMap;
    shader.uniforms.patternMap2 = patternMap2;
    if (relief) shader.uniforms.reliefMap = { value: relief };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\n' + PARS_VERTEX)
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvObj = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\n' + PARS_FRAGMENT)
      .replace('#include <color_fragment>', COLOR_FRAGMENT)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
#ifdef RELIEF
  normal = normalize(normalMatrix * relief) * faceDirection;
#else
  normal = bumpNormal(-vViewPosition, normal, vec2(dFdx(scaleH), dFdy(scaleH)) * ${SCALE_HEIGHT}, faceDirection);
#endif`);
  };
  mat.customProgramCacheKey = () => (relief ? 'dino-skin-relief-4' : 'dino-skin-4');
  const setPatternMaps = (ts) => {
    patternMap.value = ts?.[0] || NO_PATTERN;
    patternMap2.value = ts?.[1] || NO_PATTERN;
  };
  return { material: mat, setPatternMaps };
}

// A picture of each pattern for its spray can, as data URLs in the order of
// PATTERNS. Drawn by the same code as the skin, so a can shows what it sprays.
export function patternSwatches(renderer, w, h) {
  const which = { value: 0 };
  const mat = new THREE.ShaderMaterial({
    uniforms: { which },
    vertexShader: PARS_VERTEX + `void main() {
      vObj = vec3(position.x * ${(w / h).toFixed(4)}, position.y, 0.3) * 0.9 + 2.0;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }`,
    fragmentShader: PARS_FRAGMENT + `uniform int which;
    void main() {
      float pix = length(fwidth(vObj));
      vec3 c;
      ${PATTERNS.map((id, i) => `if (which == ${i}) c = ${id}Paint(vObj${id === 'rainbow' ? '' : ', pix'});`).join('\n      ')}
      gl_FragColor = vec4(pow(clamp(c, 0.0, 1.0), vec3(1.0 / 2.2)), 1.0);
    }`,
    depthTest: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
  quad.frustumCulled = false;
  const scene = new THREE.Scene().add(quad), camera = new THREE.Camera();
  const target = new THREE.WebGLRenderTarget(w, h);
  const ctx = Object.assign(document.createElement('canvas'), { width: w, height: h }).getContext('2d');
  const img = ctx.createImageData(w, h);
  const urls = PATTERNS.map((id, i) => {
    which.value = i;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    renderer.readRenderTargetPixels(target, 0, 0, w, h, img.data);
    ctx.putImageData(img, 0, 0);
    return ctx.canvas.toDataURL();
  });
  renderer.setRenderTarget(null);
  target.dispose();
  quad.geometry.dispose();
  mat.dispose();
  return urls;
}
