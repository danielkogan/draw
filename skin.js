// The dino's skin: scales drawn in the shader on top of the paint, and the
// patterned spray paints (zebra, sand, rainbow).
//
// Paint is 6 numbers per texel of the paint atlas (see paint.js): a solid
// color, premultiplied by how much of the texel it covers, in the color
// texture, and how much each pattern covers, in the pattern texture. The
// shader adds them up: color + zebra * zebra(p) + sand * sand(p) + ...
// Spraying anything is then a plain blend of those 6 numbers toward the
// spray's own 6, so brush, fill, undo and edges work the same for every can.
// Patterns are computed per pixel from the position on the body, so they
// stay sharp however close the camera gets.
//
// A dino made from a model can bring its own relief instead of the scales: an
// image laid out like the paint atlas with the model's normal in object space,
// scaled by how much its creases are shaded (see tools/relief.mjs).

import * as THREE from './vendor/three.module.js';

export const PATTERNS = ['zebra', 'sand', 'rainbow'];

// Scales per unit of length; the dinos are about 5-7 units long.
const SCALE_DENSITY = 18;
// How high a scale stands above the grooves between them, in units.
const SCALE_HEIGHT = 0.006;

const PARS_VERTEX = /* glsl */ `
varying vec3 vObj;
`;

const PARS_FRAGMENT = /* glsl */ `
uniform sampler2D patternMap;
varying vec3 vObj;
#ifdef RELIEF
uniform sampler2D reliefMap;
uniform mat3 normalMatrix;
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
#ifdef RELIEF
  vec3 relief = texture2D(reliefMap, vMapUv).rgb * 2.0 - 1.0;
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
  float pix = length(fwidth(vObj));
  vec3 pat = texture2D(patternMap, vMapUv).rgb;
  vec3 paint = diffuseColor.rgb; // the color texture, read by map_fragment
  if (pat.x > 0.002) paint += pat.x * zebraPaint(vObj, pix);
  if (pat.y > 0.002) paint += pat.y * sandPaint(vObj, pix);
  if (pat.z > 0.002) paint += pat.z * rainbowPaint(vObj);
  diffuseColor.rgb = paint * scaleShade;
`;

// No patterns painted yet: every texel reads as none.
const NO_PATTERN = new THREE.DataTexture(new Uint8Array(4), 1, 1);
NO_PATTERN.needsUpdate = true;

// map: the color texture; relief: the relief texture or null. Returns the
// material and a setter for the pattern texture, which a dino only gets once a
// pattern is painted on it.
export function makeSkinMaterial(map, relief) {
  const mat = new THREE.MeshStandardMaterial({ map, roughness: 0.62, metalness: 0 });
  const patternMap = { value: NO_PATTERN };
  if (relief) mat.defines = { ...mat.defines, RELIEF: '' };
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.patternMap = patternMap;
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
  mat.customProgramCacheKey = () => (relief ? 'dino-skin-relief' : 'dino-skin-2');
  return { material: mat, setPatternMap: (t) => { patternMap.value = t || NO_PATTERN; } };
}
