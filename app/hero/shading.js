// Mallory hero renderer: materials (task hero-stage). Our own shader patches on three.js r160 (vendor), no copied code.
//   skin   MeshStandardMaterial + per-channel wrapped diffuse (light bleeds furthest in red: a cheap subsurface look) and a
//          "baked light" blend: when the albedo is a projection of real frames (her real light is already in it), the lit
//          result is mixed toward the plain photo AFTER tone mapping, so she is not lit twice and keeps her real colour.
//   eye    smooth wet surface (cornea catch-light from the key light), upper-lid shadow, same baked blend
//   mouth  teeth / tongue / mouth interior darken toward the back of the mouth and when the lips close ("aperture")
//   plate  her real room, unlit and not tone mapped (it is a photo), blurred for depth of field
import * as THREE from '../../vendor/three.module.min.js';

const must = (src, find, repl, what) => {
  if (!src.includes(find)) throw new Error('hero shading: patch point missing (' + what + ')');
  return src.replace(find, repl);
};

// r160 RE_Direct_Physical diffuse line -> wrapped, per channel. The wrap is widest in red, narrowest in blue.
function wrappedLights() {
  return must(THREE.ShaderChunk.lights_physical_pars_fragment,
    'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
    `{ float nlRaw = dot( geometryNormal, directLight.direction );
       vec3 w = uWrap;
       vec3 wrapped = clamp( ( vec3( nlRaw ) + w ) / ( ( 1.0 + w ) * ( 1.0 + w ) ), 0.0, 1.0 );
       reflectedLight.directDiffuse += wrapped * directLight.color * BRDF_Lambert( material.diffuseColor ); }`, 'wrap diffuse');
}

const BAKE_HEAD = `uniform float uBake;\nuniform float uBakeGain;\n`;
const BAKE_TAIL = `#include <tonemapping_fragment>
  gl_FragColor.rgb = mix( gl_FragColor.rgb, clamp( diffuseColor.rgb * uBakeGain, 0.0, 1.0 ), uBake );`;

/** shared uniforms that the stage changes every frame (one object, so every material follows) */
export const shared = {
  uBake: { value: 0.6 }, uBakeGain: { value: 1.0 }, uWrap: { value: new THREE.Vector3(0.32, 0.15, 0.1) },
  uAperture: { value: 0.3 }, uLid: { value: 0 },
};

function mapOf(m) { return m && (m.map || m.emissiveMap) || null; }
function colourOf(m) {
  if (!m) return new THREE.Color(0xffffff);
  if (mapOf(m)) return m.map ? m.color.clone() : new THREE.Color(0xffffff);
  return (m.emissive && m.emissive.getHex() && !m.color.getHex()) ? m.emissive.clone() : m.color.clone();
}
function prepMap(t, aniso) { if (t) { t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = aniso; } return t; }

/** skin (face, neck, body skin, and photo-textured parts in general) */
export function skinMaterial(src, { aniso = 4, baked = true, roughness = 0.52, specular = 0.45, wrap = true } = {}) {
  const map = prepMap(mapOf(src), aniso);
  const m = new THREE.MeshStandardMaterial({
    name: 'hero-skin:' + (src && src.name || ''), map, color: colourOf(src), roughness: roughness + (1 - specular) * 0.15, metalness: 0,
    normalMap: src && src.normalMap || null, side: src ? src.side : THREE.FrontSide,
    transparent: !!(src && src.transparent), alphaTest: src && src.alphaTest || 0, alphaMap: src && src.alphaMap || null,
    vertexColors: !!(src && src.vertexColors),
  });
  if (src && src.roughnessMap && !baked) { m.roughnessMap = src.roughnessMap; m.roughness = 1; }
  if (src && src.aoMap) m.aoMap = src.aoMap;
  if (m.alphaTest > 0) m.alphaToCoverage = true;
  m.userData.baked = baked;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uBake = baked ? shared.uBake : { value: 0 }; sh.uniforms.uBakeGain = shared.uBakeGain; sh.uniforms.uWrap = wrap ? shared.uWrap : { value: new THREE.Vector3() };
    sh.fragmentShader = BAKE_HEAD + 'uniform vec3 uWrap;\n' + sh.fragmentShader;
    sh.fragmentShader = must(sh.fragmentShader, '#include <lights_physical_pars_fragment>', wrappedLights(), 'lights include');
    sh.fragmentShader = must(sh.fragmentShader, '#include <tonemapping_fragment>', BAKE_TAIL, 'tonemapping');
  };
  m.customProgramCacheKey = () => 'hero-skin-' + (baked ? 1 : 0) + (wrap ? 1 : 0);
  return m;
}

/** an eyeball: glossy cornea (clear coat), soft lid shadow on the upper part, the photo's own iris kept */
export function eyeMaterial(src, { aniso = 4, baked = true, centre = new THREE.Vector3(), radius = 0.012 } = {}) {
  const map = prepMap(mapOf(src), aniso);
  // a smooth wet surface: the key light leaves a small sharp catch-light on the cornea
  const m = new THREE.MeshStandardMaterial({ name: 'hero-eye', map, color: colourOf(src), roughness: 0.12, metalness: 0, side: src ? src.side : THREE.FrontSide });
  const uC = { value: centre.clone() }, uR = { value: radius };
  m.userData.eye = { uC, uR };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uBake = { value: baked ? 0.4 : 0 }; sh.uniforms.uBakeGain = shared.uBakeGain; sh.uniforms.uLid = shared.uLid;
    sh.uniforms.uEyeC = uC; sh.uniforms.uEyeR = uR;
    sh.vertexShader = 'varying vec3 vEyeObj;\n' + must(sh.vertexShader, '#include <begin_vertex>', '#include <begin_vertex>\n vEyeObj = position;', 'eye vtx');
    sh.fragmentShader = BAKE_HEAD + 'uniform float uLid; uniform vec3 uEyeC; uniform float uEyeR; varying vec3 vEyeObj;\n' + sh.fragmentShader;
    // the upper lid shades the top of the eyeball; more when the lid comes down
    sh.fragmentShader = must(sh.fragmentShader, '#include <tonemapping_fragment>', BAKE_TAIL + `
      float yy = ( vEyeObj.y - uEyeC.y ) / uEyeR;
      gl_FragColor.rgb *= 1.0 - ( 0.38 + 0.4 * uLid ) * smoothstep( 0.05 - 0.6 * uLid, 0.85, yy );`, 'eye tonemap');
  };
  m.customProgramCacheKey = () => 'hero-eye-' + (baked ? 1 : 0);
  return m;
}

/** teeth, tongue, mouth interior: darker toward the back of the mouth and when the lips are nearly closed */
export function mouthMaterial(src, { aniso = 4, zBack = -0.02, zFront = 0.1, kind = 'inner' } = {}) {
  const map = prepMap(mapOf(src), aniso);
  const teeth = kind === 'teeth';
  const m = new THREE.MeshStandardMaterial({ name: 'hero-mouth:' + kind, map, color: colourOf(src), roughness: teeth ? 0.25 : 0.4, metalness: 0,
    side: src ? src.side : THREE.DoubleSide });
  const uZ = { value: new THREE.Vector2(zBack, zFront) };
  m.userData.mouth = { uZ };
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uAperture = shared.uAperture; sh.uniforms.uZ = uZ;
    sh.uniforms.uBake = { value: 0.5 }; sh.uniforms.uBakeGain = shared.uBakeGain; sh.uniforms.uWrap = { value: new THREE.Vector3(0.25, 0.2, 0.18) };
    sh.vertexShader = 'varying float vMouthZ;\n' + must(sh.vertexShader, '#include <begin_vertex>', '#include <begin_vertex>\n vMouthZ = position.z;', 'mouth vtx');
    sh.fragmentShader = BAKE_HEAD + 'uniform vec3 uWrap; uniform float uAperture; uniform vec2 uZ; varying float vMouthZ;\n' + sh.fragmentShader;
    sh.fragmentShader = must(sh.fragmentShader, '#include <lights_physical_pars_fragment>', wrappedLights(), 'mouth lights');
    sh.fragmentShader = must(sh.fragmentShader, '#include <tonemapping_fragment>', BAKE_TAIL + `
      float depthK = mix( 0.12, 1.0, smoothstep( uZ.x, uZ.y, vMouthZ ) );
      gl_FragColor.rgb *= depthK * ( 0.22 + 0.78 * uAperture );`, 'mouth tonemap');
  };
  m.customProgramCacheKey = () => 'hero-mouth-' + kind;
  return m;
}

/** a cut-out (alpha) part that keeps the photo look: hair cards / lashes of the GLB itself */
export function cutoutMaterial(src, { aniso = 4 } = {}) {
  const m = skinMaterial(src, { aniso, baked: true, roughness: 0.6, specular: 0.25, wrap: false });
  m.alphaTest = Math.max(0.35, src && src.alphaTest || 0); m.alphaToCoverage = true; m.transparent = false;
  return m;
}

/** her real room: a photo plate, blurred to the depth of field of the shot */
export function plateTexture(img, blurPx) {
  const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d');
  if (blurPx > 0 && 'filter' in g) {
    // draw a little larger than the frame so the blur has no dark rim at the edges
    g.filter = 'blur(' + blurPx + 'px)';
    const p = blurPx * 2; g.drawImage(img, -p, -p, w + 2 * p, h + 2 * p);
  } else g.drawImage(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.needsUpdate = true;
  return t;
}
