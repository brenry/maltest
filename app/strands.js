// strands.js (lane hw): strand hair for three.js r160, WebGL2 only. Self-contained ES module (three is passed in, not imported).
//
// Data: strands.bin "HTS1" from lane ht (see .work/ht/manifest_vNN.json). 64-byte header, 256 x sRGB palette, N x M x u16[3]
// quantised node positions in the GNM neutral frame, N x M palette index, N x M occlusion, N x 8-byte fibre records.
// The header carries every offset, so any manifest version with the same header layout loads.
//
// Drawing: ONE instanced draw call per pass. Every fibre is an instance; its ribbon is a triangle strip of 2 vertices per node
// (index buffer, (M-1)*2 triangles). Node centres come from an RGBA16UI data texture with texelFetch(gl_InstanceID, gl_VertexID).
// Two passes share the geometry and the vertex shader:
//   1. depth pass (opaque list, colorWrite off): writes depth where the fibre alpha is above depthAlpha (dense hair)
//   2. colour pass (transparent list, depthWrite off, depthFunc LEQUAL): blends every fibre, so the dense mass is opaque and
//      the edges and free ends stay soft without sorting 70,000 fibres.
// Both meshes are children of the Head node: the hair follows the head. frustumCulled = false.
//
// Usage:
//   import { attachStrands } from './strands.js';
//   const hair = await attachStrands({ THREE, scene, headNode, url: './pack3d/gnm/strands.bin', siteFrame: './pack3d/gnm/site_frame.json',
//                                      lights: [hemi, key, rim], options: { renderer, quality: 'full' } });
//   hair.setQuality('reduced');  hair.dispose();
//
// IMPORTANT: the head-local transform is taken from the head node's world matrix at the moment attachStrands() is CALLED
// (synchronously, before the first await), so call it while the rig is at rest, or pass options.headRestWorld (a Matrix4).

const TEXW = 2048;                 // data texture width; rows = ceil(texels / 2048), every size here stays < 4096 per side
const TEXW_SHIFT = 11;
export const MARKER = 'HW_STRANDS';

// ------------------------------------------------------------------ parsing (pure JS, also used by the node test)
export function parseHTS1(buf) {
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  if (magic !== 'HTS1') throw new Error('strands.bin: bad magic "' + magic + '"');
  const h = {
    version: dv.getUint16(4, true), M: dv.getUint16(6, true), N: dv.getUint32(8, true), guides: dv.getUint32(12, true),
    paletteEntries: dv.getUint16(16, true), headerBytes: dv.getUint16(18, true),
    bboxMin: [dv.getFloat32(20, true), dv.getFloat32(24, true), dv.getFloat32(28, true)],
    step: [dv.getFloat32(32, true), dv.getFloat32(36, true), dv.getFloat32(40, true)],
    offPalette: dv.getUint32(44, true), offPositions: dv.getUint32(48, true), offColour: dv.getUint32(52, true),
    offOcclusion: dv.getUint32(56, true), offFibres: dv.getUint32(60, true),
  };
  if (h.version !== 1) throw new Error('strands.bin: format version ' + h.version + ' not supported');
  const nodes = h.N * h.M;
  const need = [[h.offPalette, h.paletteEntries * 3], [h.offPositions, nodes * 6], [h.offColour, nodes], [h.offOcclusion, nodes], [h.offFibres, h.N * 8]];
  for (const [o, n] of need) if (o + n > buf.byteLength) throw new Error('strands.bin: truncated (' + buf.byteLength + ' bytes)');
  if (h.offPositions % 2 || h.offFibres % 2) throw new Error('strands.bin: unaligned u16 block');
  return {
    header: h, N: h.N, M: h.M,
    palette: new Uint8Array(buf, h.offPalette, h.paletteEntries * 3),
    q: new Uint16Array(buf, h.offPositions, nodes * 3),
    colour: new Uint8Array(buf, h.offColour, nodes),
    occlusion: new Uint8Array(buf, h.offOcclusion, nodes),
    fibres: new Uint16Array(buf, h.offFibres, h.N * 4),   // per fibre: [rootR | tipR<<8, family, seed, flags | depth<<8]
  };
}

// 4x4 column-major (three.js order) affine: GNM neutral -> site (glTF scene) : p_site = scale * R @ p + t
export function siteMatrix(sf) {
  const s = sf.scale, R = sf.R, t = sf.t;
  return [s * R[0][0], s * R[1][0], s * R[2][0], 0, s * R[0][1], s * R[1][1], s * R[2][1], 0, s * R[0][2], s * R[1][2], s * R[2][2], 0, t[0], t[1], t[2], 1];
}
const mul4 = (a, b) => { const r = new Array(16); for (let c = 0; c < 4; c++) for (let rI = 0; rI < 4; rI++) { let v = 0; for (let k = 0; k < 4; k++) v += a[k * 4 + rI] * b[c * 4 + k]; r[c * 4 + rI] = v; } return r; };

// Build the GPU-side arrays. toLocal: column-major 4x4 from GNM neutral to the head node's local space.
export function buildTextures(d, toLocal) {
  const { N, M } = d, nodes = N * M, h = d.header, m = toLocal;
  const lo = h.bboxMin, st = h.step;
  const f = new Float32Array(nodes * 3);
  const bmin = [Infinity, Infinity, Infinity], bmax = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < nodes; i++) {
    const x = lo[0] + d.q[3 * i] * st[0], y = lo[1] + d.q[3 * i + 1] * st[1], z = lo[2] + d.q[3 * i + 2] * st[2];
    const X = m[0] * x + m[4] * y + m[8] * z + m[12], Y = m[1] * x + m[5] * y + m[9] * z + m[13], Z = m[2] * x + m[6] * y + m[10] * z + m[14];
    f[3 * i] = X; f[3 * i + 1] = Y; f[3 * i + 2] = Z;
    if (X < bmin[0]) bmin[0] = X; if (Y < bmin[1]) bmin[1] = Y; if (Z < bmin[2]) bmin[2] = Z;
    if (X > bmax[0]) bmax[0] = X; if (Y > bmax[1]) bmax[1] = Y; if (Z > bmax[2]) bmax[2] = Z;
  }
  const qs = [0, 1, 2].map((k) => Math.max(1e-9, (bmax[k] - bmin[k]) / 65535));
  const nodeRows = Math.ceil(nodes / TEXW);
  const node = new Uint16Array(TEXW * nodeRows * 4);       // RGBA16UI: xyz head-local quantised, w = palette index | occlusion << 8
  let maxErr = 0;
  for (let i = 0; i < nodes; i++) {
    for (let k = 0; k < 3; k++) {
      const v = Math.round((f[3 * i + k] - bmin[k]) / qs[k]);
      node[4 * i + k] = v;
      const e = Math.abs(bmin[k] + v * qs[k] - f[3 * i + k]); if (e > maxErr) maxErr = e;
    }
    node[4 * i + 3] = d.colour[i] | (d.occlusion[i] << 8);
  }
  const fibreRows = Math.ceil(N / TEXW);
  const fibre = new Uint16Array(TEXW * fibreRows * 4); fibre.set(d.fibres);   // RGBA16UI: the raw 8-byte records
  const pal = new Float32Array(256 * 4);                                      // RGBA32F 256 x 1: palette in linear sRGB
  const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4); };
  for (let i = 0; i < Math.min(256, d.palette.length / 3); i++) { pal[4 * i] = lin(d.palette[3 * i]); pal[4 * i + 1] = lin(d.palette[3 * i + 1]); pal[4 * i + 2] = lin(d.palette[3 * i + 2]); pal[4 * i + 3] = 1; }
  // roots: node 0 of every fibre (for the shading centre and the undercoat pivot)
  const rmin = [Infinity, Infinity, Infinity], rmax = [-Infinity, -Infinity, -Infinity];
  for (let s = 0; s < N; s++) for (let k = 0; k < 3; k++) { const v = f[3 * s * M + k]; if (v < rmin[k]) rmin[k] = v; if (v > rmax[k]) rmax[k] = v; }
  return { node, nodeRows, fibre, fibreRows, pal, boxMin: bmin, boxMax: bmax, qStep: qs, maxQuantErr: maxErr, rootMin: rmin, rootMax: rmax, local: f };
}

// ------------------------------------------------------------------ shaders (plain strings; three adds its prefix)
export const VERT = /* glsl */ `
// ${MARKER} vertex
invariant gl_Position;
uniform highp usampler2D nodeTex;
uniform highp usampler2D fibreTex;
uniform highp sampler2D paletteTex;
uniform vec3 boxMin, qStep, massCentre, swayOffset;
uniform vec2 resolution;              // drawing buffer size in pixels
uniform float minHalfPx;              // drawn half width floor (0.55 = 1.1 px wide)
uniform float radiusScale;            // mesh-local units per micrometre
uniform float widthMul;               // 1 full, 2 reduced (every second fibre at double width)
uniform int fibreStride, fibreOffset;
varying vec3 vT, vN, vV;
varying vec3 vBase;                   // linear palette colour times per-fibre brightness
varying vec4 vMisc;                   // x t along the fibre, y coverage (true / drawn width), z occlusion (1 open), w side (-1..1)
varying vec2 vMisc2;                  // x drawn half width px, y fibre random (0..1)
uniform float brightSpread, familyWeight;
ivec2 at(int k) { return ivec2(k & ${TEXW - 1}, k >> ${TEXW_SHIFT}); }
vec3 nodeAt(int k, float t) {
  uvec4 q = texelFetch(nodeTex, at(k), 0);
  return boxMin + vec3(q.xyz) * qStep + swayOffset * (t * t);
}
float hash(uint x) { x ^= x >> 16u; x *= 0x7feb352du; x ^= x >> 15u; x *= 0x846ca68bu; x ^= x >> 16u; return float(x >> 8u) * (1.0 / 16777216.0); }
void main() {
  int fibre = gl_InstanceID * fibreStride + fibreOffset;
  int j = gl_VertexID >> 1;
  float side = float(gl_VertexID & 1) * 2.0 - 1.0;
  int base = fibre * NODES;
  float t = float(j) / float(NODES - 1);
  float tStep = 1.0 / float(NODES - 1);
  uvec4 rec = texelFetch(fibreTex, at(fibre), 0);
  uvec4 nq = texelFetch(nodeTex, at(base + j), 0);
  vec3 p = boxMin + vec3(nq.xyz) * qStep + swayOffset * (t * t);
  vec3 pn = nodeAt(base + min(j + 1, NODES - 1), min(t + tStep, 1.0));
  vec3 pb = nodeAt(base + max(j - 1, 0), max(t - tStep, 0.0));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec4 c0 = projectionMatrix * mv;
  // screen direction of the fibre from its neighbours, ribbon widened across it in pixels
  vec4 ca = projectionMatrix * (modelViewMatrix * vec4(pb, 1.0));
  vec4 cb = projectionMatrix * (modelViewMatrix * vec4(pn, 1.0));
  vec2 dpx = (cb.xy / max(cb.w, 1e-6) - ca.xy / max(ca.w, 1e-6)) * resolution;
  dpx = dot(dpx, dpx) > 1e-12 ? normalize(dpx) : vec2(0.0, 1.0);
  vec2 nrm = vec2(-dpx.y, dpx.x);
  // radius: fibre record (micrometres), taper from the manifest: mix(tip, root, 1 - smoothstep(.72, 1, t)) * (1 - .14 t)
  float rootR = float(rec.x & 255u), tipR = float(rec.x >> 8u);
  float r = mix(tipR, rootR, 1.0 - smoothstep(0.72, 1.0, t)) * (1.0 - 0.14 * t) * radiusScale * widthMul;
  float truePx = resolution.y * 0.5 * projectionMatrix[1][1] * r / max(-mv.z, 1e-4);
  float halfPx = max(truePx, minHalfPx);
  c0.xy += nrm * side * halfPx * 2.0 / resolution * c0.w;
  gl_Position = c0;
  // shading frame (view space)
  vT = normalize(mat3(modelViewMatrix) * (pn - pb));
  vec3 outw = p - massCentre;
  vec3 bend = normalize(p - pb + 1e-7) - normalize(pn - p + 1e-7);
  vN = normalize(normalMatrix * (normalize(outw) + bend * 0.35 * smoothstep(0.0, 0.1, t)));
  vV = -mv.xyz;
  // colour: palette per node, brightness per fibre correlated inside the guide family
  float occ = float(nq.w >> 8u) / 255.0;
  vec3 col = texelFetch(paletteTex, ivec2(int(nq.w & 255u), 0), 0).rgb;
  float hf = hash(rec.y * 2654435761u + 17u), hs = hash(rec.z * 2246822519u + uint(fibre));
  float bright = 1.0 + brightSpread * (2.0 * mix(hs, hf, familyWeight) - 1.0);
  vBase = col * bright;
  vMisc = vec4(t, clamp(truePx / halfPx, 0.0, 1.0), occ, side);
  vMisc2 = vec2(halfPx, hs);
}`;

export const FRAG = /* glsl */ `
// ${MARKER} fragment
#define MAXL 4
#define HW_INV_PI 0.3183098862
uniform vec3 dirL[MAXL];              // view-space direction towards each directional light
uniform vec3 dirC[MAXL];              // colour * intensity
uniform int nDir;
uniform vec3 hemiSky, hemiGround, hemiUp;   // hemisphere light (colour * intensity) and its up direction in view space
uniform vec3 tint;
uniform float gainOpen, gainDense, depthAlpha, rootFade, tipFade;
uniform float diffGain, specPrimary, specSecondary, shiftPrimary, shiftSecondary, expPrimary, expSecondary;
uniform float scatterGain, aoFloor, aoPow, ambGain, opacity;
varying vec3 vT, vN, vV;
varying vec3 vBase;
varying vec4 vMisc;
varying vec2 vMisc2;
float lobe(vec3 T, vec3 N, vec3 H, float shift, float e) {
  vec3 Ts = normalize(T + N * shift);
  float th = dot(Ts, H);
  return smoothstep(-1.0, 0.0, th) * pow(sqrt(max(0.0, 1.0 - th * th)), e);
}
void main() {
  float t = vMisc.x, occ = vMisc.z;
  // sub-pixel rule: alpha = true width / drawn width, lifted where the fibre stands for the fibres under it (low occlusion)
  float dense = 1.0 - occ;
  float alpha = min(1.0, vMisc.y * mix(gainOpen, gainDense, dense * dense));
  float edgeD = (1.0 - abs(vMisc.w)) * vMisc2.x;                      // px to the ribbon edge
  alpha *= mix(1.0, clamp(edgeD / 0.75, 0.0, 1.0), smoothstep(0.9, 1.8, vMisc2.x));
  alpha *= smoothstep(0.0, rootFade, t) * (1.0 - smoothstep(1.0 - tipFade, 1.0, t));
  alpha *= opacity;
#ifdef DEPTH_PASS
  if (alpha < depthAlpha) discard;
  gl_FragColor = vec4(0.0, 0.0, 0.0, 1.0);
#else
  if (alpha < 0.004) discard;
  vec3 T = normalize(vT), N = normalize(vN), V = normalize(vV);
  vec3 base = vBase * tint;
  vec3 col = vec3(0.0);
  float freeEnd = smoothstep(0.45, 1.0, t);
  for (int i = 0; i < MAXL; i++) {
    if (i >= nDir) break;
    vec3 L = normalize(dirL[i]);
    vec3 H = normalize(L + V);
    float tl = dot(T, L);
    float kk = sqrt(max(0.0, 1.0 - tl * tl));                          // diffuse wrapped around the fibre
    float wrap = clamp((dot(N, L) + 0.5) / 1.5, 0.0, 1.0);             // the far side of the mass shadows itself
    float diff = kk * mix(0.3, 1.0, wrap) * diffGain;
    float sparkle = 0.7 + 0.6 * vMisc2.y;
    vec3 spec = vec3(specPrimary) * lobe(T, N, H, shiftPrimary, expPrimary)                       // neutral surface glint
              + sqrt(max(base, 0.0)) * specSecondary * sparkle * lobe(T, N, H, shiftSecondary, expSecondary);   // through the fibre: hair coloured
    spec *= wrap;
    float back = clamp(dot(-L, V), 0.0, 1.0);
    vec3 scat = base * scatterGain * pow(back, 3.0) * kk * kk * freeEnd * (1.0 - 0.7 * dense);  // forward scatter at free ends
    col += dirC[i] * (base * HW_INV_PI * diff + spec + scat);
  }
  vec3 amb = mix(hemiGround, hemiSky, 0.5 * dot(N, normalize(hemiUp)) + 0.5);
  col += base * HW_INV_PI * amb * ambGain;
  col *= mix(aoFloor, 1.0, pow(occ, aoPow));                            // darker inside the mass
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
#endif
}`;

const DEFAULTS = {
  quality: 'full',          // 'full' | 'reduced' (every second fibre, double width)
  minHalfPx: 0.55,          // drawn at least 1.1 px wide
  gainOpen: 2.6, gainDense: 12.0, depthAlpha: 0.5, rootFade: 0.04, tipFade: 0.12, opacity: 1.0,
  brightSpread: 0.16, familyWeight: 0.6, tint: [1, 1, 1],
  diffGain: 1.0, specPrimary: 0.09, specSecondary: 0.22, shiftPrimary: -0.08, shiftSecondary: 0.12, expPrimary: 80, expSecondary: 22,
  scatterGain: 0.9, aoFloor: 0.18, aoPow: 0.9, ambGain: 1.0,
  undercoat: true,          // keep the GLB hair sheet visible under the strands
  undercoatName: /^Hair/,   // meshes used as the undercoat
  undercoatShrink: 0.92,    // scale of the undercoat toward the strand shading centre (1 = unchanged)
  undercoatMode: 'behind',  // 'behind': the sheet is drawn first (renderOrder -1) without writing depth, so it can never cover a strand
                            //           or the face; 'depth': the sheet keeps its depth writes (only safe if it lies inside the strands).
                            // Measured (test_strands.mjs / probe): the v04 strands lie ~1.5-2.5 cm INSIDE the GLB sheet, so 'depth' would hide them.
  sway: false,              // light spring sway of the free ends on head turns
  swayStiffness: 60, swayDamping: 6, swayMax: 0.02,
  renderOrder: 1.5,        // after the corneas (1), before the lashes (2) of the live page
  headRestWorld: null,      // Matrix4: the head node world matrix at rest (default: its matrix at call time)
  renderer: null,           // optional: checks WebGL2 up front and enables checkProgram()
  fetch: null,              // optional fetch replacement
};

// ------------------------------------------------------------------ attach
export async function attachStrands({ THREE, scene, headNode, url, siteFrame, lights, options = {} }) {
  const o = Object.assign({}, DEFAULTS, options);
  if (!THREE || !headNode) throw new Error('attachStrands: THREE and headNode are required');
  if (o.renderer && !o.renderer.capabilities.isWebGL2) throw new Error('strand hair needs WebGL2');
  // --- synchronous part: the rest transform of the head, before anything awaits (the page animates the rig afterwards)
  const top = (() => { let n = headNode; while (n.parent && n.parent !== scene) n = n.parent; return n; })();   // the glTF scene root
  top.updateWorldMatrix(true, true);
  const headWorld = (o.headRestWorld || headNode.matrixWorld).clone();
  const rootWorld = top.matrixWorld.clone();                    // p_site is in the glTF scene root space
  const siteToHead = new THREE.Matrix4().copy(headWorld).invert().multiply(rootWorld);
  const headScale = new THREE.Vector3(); siteToHead.decompose(new THREE.Vector3(), new THREE.Quaternion(), headScale);
  const under = [];
  if (o.undercoat) scene.traverse((m) => { if (m.isMesh && o.undercoatName.test(m.name)) under.push({ m, parentFromHead: m.parent === headNode ? new THREE.Matrix4() : new THREE.Matrix4().copy(m.parent.matrixWorld).invert().multiply(headWorld), pos: m.position.clone(), scale: m.scale.clone() }); });
  // --- data
  const get = o.fetch || fetch;
  const sf = typeof siteFrame === 'string' ? await get(siteFrame).then((r) => { if (!r.ok) throw new Error('site_frame ' + r.status); return r.json(); }) : siteFrame;
  if (!sf || !sf.R || !sf.t || !sf.scale) throw new Error('attachStrands: siteFrame {scale, R, t} missing');
  const res = await get(url); if (!res.ok) throw new Error('strands.bin ' + res.status);
  const d = parseHTS1(await res.arrayBuffer());
  const toLocal = mul4(siteToHead.elements, siteMatrix(sf));
  const T = buildTextures(d, toLocal);
  const mk = (data, rows, fmt, type, internal) => {
    const tx = new THREE.DataTexture(data, TEXW, rows, fmt, type);
    if (internal) tx.internalFormat = internal;
    tx.minFilter = tx.magFilter = THREE.NearestFilter; tx.generateMipmaps = false; tx.flipY = false; tx.unpackAlignment = 1; tx.needsUpdate = true; return tx;
  };
  const nodeTex = mk(T.node, T.nodeRows, THREE.RGBAIntegerFormat, THREE.UnsignedShortType, 'RGBA16UI');
  const fibreTex = mk(T.fibre, T.fibreRows, THREE.RGBAIntegerFormat, THREE.UnsignedShortType, 'RGBA16UI');
  const paletteTex = new THREE.DataTexture(T.pal, 256, 1, THREE.RGBAFormat, THREE.FloatType);
  paletteTex.minFilter = paletteTex.magFilter = THREE.NearestFilter; paletteTex.generateMipmaps = false; paletteTex.needsUpdate = true;
  T.local = null;
  // --- geometry: one ribbon of M node pairs; vertex k = 2*node + side
  const M = d.M, g = new THREE.InstancedBufferGeometry();
  const idx = new Uint16Array((M - 1) * 6);
  for (let j = 0; j < M - 1; j++) { const a = 2 * j; idx.set([a, a + 1, a + 3, a, a + 3, a + 2], j * 6); }
  g.setIndex(new THREE.BufferAttribute(idx, 1));
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(M * 2 * 3), 3));   // placeholder, positions come from nodeTex
  g.boundingBox = new THREE.Box3(new THREE.Vector3(...T.boxMin), new THREE.Vector3(...T.boxMax));
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  // shading centre: middle of the scalp, lowered to about ear height
  const rc = [0.5 * (T.rootMin[0] + T.rootMax[0]), T.rootMin[1] + 0.3 * (T.rootMax[1] - T.rootMin[1]), 0.5 * (T.rootMin[2] + T.rootMax[2])];
  const V3 = (a) => new THREE.Vector3(a[0], a[1], a[2]);
  const uniforms = {
    nodeTex: { value: nodeTex }, fibreTex: { value: fibreTex }, paletteTex: { value: paletteTex },
    boxMin: { value: V3(T.boxMin) }, qStep: { value: V3(T.qStep) }, massCentre: { value: V3(rc) }, swayOffset: { value: new THREE.Vector3() },
    resolution: { value: new THREE.Vector2(1920, 1080) }, minHalfPx: { value: o.minHalfPx },
    radiusScale: { value: 1e-6 * sf.scale * headScale.x }, widthMul: { value: 1 }, fibreStride: { value: 1 }, fibreOffset: { value: 0 },
    brightSpread: { value: o.brightSpread }, familyWeight: { value: o.familyWeight },
    dirL: { value: [0, 1, 2, 3].map(() => new THREE.Vector3(0, 0, 1)) }, dirC: { value: [0, 1, 2, 3].map(() => new THREE.Vector3()) }, nDir: { value: 0 },
    hemiSky: { value: new THREE.Vector3() }, hemiGround: { value: new THREE.Vector3() }, hemiUp: { value: new THREE.Vector3(0, 1, 0) },
    tint: { value: V3(o.tint) },
  };
  for (const k of ['gainOpen', 'gainDense', 'depthAlpha', 'rootFade', 'tipFade', 'opacity', 'diffGain', 'specPrimary', 'specSecondary', 'shiftPrimary', 'shiftSecondary',
    'expPrimary', 'expSecondary', 'scatterGain', 'aoFloor', 'aoPow', 'ambGain']) uniforms[k] = { value: o[k] };
  const common = { uniforms, vertexShader: VERT, fragmentShader: FRAG, side: THREE.DoubleSide, depthTest: true };
  const colourMat = new THREE.ShaderMaterial({ ...common, defines: { NODES: M }, transparent: true, depthWrite: false, depthFunc: THREE.LessEqualDepth });
  colourMat.name = 'StrandHairColour';
  const depthMat = new THREE.ShaderMaterial({ ...common, defines: { NODES: M, DEPTH_PASS: 1 }, transparent: false, depthWrite: true, colorWrite: false });
  depthMat.name = 'StrandHairDepth';
  const mesh = new THREE.Mesh(g, colourMat), depthMesh = new THREE.Mesh(g, depthMat);
  mesh.name = 'StrandHair'; depthMesh.name = 'StrandHairDepth';
  for (const m of [mesh, depthMesh]) { m.frustumCulled = false; m.renderOrder = o.renderOrder; }
  headNode.add(depthMesh); headNode.add(mesh);

  // --- undercoat: the GLB hair sheet stays visible under the strands, scaled toward the strand shading centre
  // (the sheet's own transform is changed; meshes with a rotated/scaled parent chain are not expected: Hair is a plain child of Head)
  const pivotHead = V3(rc);
  const applyUndercoat = (shrink) => {
    for (const u of under) {
      const pv = pivotHead.clone().applyMatrix4(u.parentFromHead);          // pivot in the sheet's parent space
      u.m.scale.copy(u.scale).multiplyScalar(shrink);
      u.m.position.copy(u.pos).sub(pv).multiplyScalar(shrink).add(pv);     // p' = pv + s (p - pv) for a sheet with identity rotation
      u.m.visible = true;
    }
  };
  applyUndercoat(o.undercoatShrink);
  for (const u of under) {                                                  // 'behind': first in the opaque list, no depth writes
    u.renderOrder = u.m.renderOrder; u.mats = [].concat(u.m.material).map((mt) => [mt, mt.depthWrite]);
    if (o.undercoatMode === 'behind') { u.m.renderOrder = -1; for (const [mt] of u.mats) mt.depthWrite = false; }
  }

  // --- per-frame: resolution, lights from the page, optional sway
  const lightList = () => lights && lights.length ? lights : (() => { const a = []; scene.traverse((x) => { if (x.isLight) a.push(x); }); return a; })();
  const sz = new THREE.Vector2(), wp = new THREE.Vector3(), tp = new THREE.Vector3(), c = new THREE.Color();
  const sway = { x: new THREE.Vector3(), v: new THREE.Vector3(), prev: null, last: 0, probe: V3([rc[0], T.boxMin[1] + 0.3 * (T.boxMax[1] - T.boxMin[1]), rc[2]]) };
  const inv = new THREE.Matrix4(), tmp = new THREE.Vector3();
  let frameId = -1;
  const before = (renderer, _s, camera) => {
    const f = renderer.info.render.frame; if (f === frameId) return; frameId = f;   // once per frame for both passes
    colourMat.wireframe = depthMat.wireframe = false;
    renderer.getDrawingBufferSize(sz); uniforms.resolution.value.copy(sz);
    const view = camera.matrixWorldInverse; let n = 0; uniforms.hemiSky.value.set(0, 0, 0); uniforms.hemiGround.value.set(0, 0, 0);
    for (const L of lightList()) {
      if (!L.visible) continue;
      if (L.isDirectionalLight && n < 4) {
        L.updateMatrixWorld(); L.target.updateMatrixWorld();
        wp.setFromMatrixPosition(L.matrixWorld).sub(tp.setFromMatrixPosition(L.target.matrixWorld)).transformDirection(view);
        uniforms.dirL.value[n].copy(wp); c.copy(L.color).multiplyScalar(L.intensity); uniforms.dirC.value[n].set(c.r, c.g, c.b); n++;
      } else if (L.isHemisphereLight) {
        c.copy(L.color).multiplyScalar(L.intensity); uniforms.hemiSky.value.add(tmp.set(c.r, c.g, c.b));
        c.copy(L.groundColor).multiplyScalar(L.intensity); uniforms.hemiGround.value.add(tmp.set(c.r, c.g, c.b));
        L.updateMatrixWorld(); uniforms.hemiUp.value.setFromMatrixPosition(L.matrixWorld).transformDirection(view);
      } else if (L.isAmbientLight) {
        c.copy(L.color).multiplyScalar(L.intensity); uniforms.hemiSky.value.add(tmp.set(c.r, c.g, c.b)); uniforms.hemiGround.value.add(tmp);
      }
    }
    uniforms.nDir.value = n;
    if (o.sway) {
      const now = performance.now(), dt = sway.last ? Math.min(0.05, (now - sway.last) / 1000) : 0; sway.last = now;
      wp.copy(sway.probe).applyMatrix4(headNode.matrixWorld);
      if (sway.prev && dt > 0) {
        inv.copy(headNode.matrixWorld).invert();
        tmp.copy(sway.prev).applyMatrix4(inv).sub(sway.probe);              // where the hair was, seen from the head now
        sway.x.add(tmp.multiplyScalar(0.5));
        sway.v.addScaledVector(sway.x, -o.swayStiffness * dt).multiplyScalar(Math.exp(-o.swayDamping * dt));
        sway.x.addScaledVector(sway.v, dt);
        if (sway.x.length() > o.swayMax) sway.x.setLength(o.swayMax);
        uniforms.swayOffset.value.copy(sway.x);
      }
      sway.prev = (sway.prev || new THREE.Vector3()).copy(wp);
    } else uniforms.swayOffset.value.set(0, 0, 0);
  };
  mesh.onBeforeRender = before; depthMesh.onBeforeRender = before;

  let quality = 'full';
  function setQuality(q) {
    quality = q === 'reduced' ? 'reduced' : 'full';
    const stride = quality === 'reduced' ? 2 : 1;
    uniforms.fibreStride.value = stride; uniforms.widthMul.value = stride;
    g.instanceCount = Math.ceil(d.N / stride);
    return quality;
  }
  setQuality(o.quality);

  // status of the compiled programs: 'ok' | 'pending' | 'failed' (needs options.renderer and renderer.debug.checkShaderErrors)
  function checkProgram(renderer = o.renderer) {
    if (!renderer) return 'pending';
    let state = 'ok';
    for (const m of [colourMat, depthMat]) {
      const p = renderer.properties.get(m).currentProgram;
      if (!p) { state = 'pending'; continue; }
      if (p.diagnostics && p.diagnostics.runnable === false) return 'failed';
      if (!p.diagnostics && renderer.debug.checkShaderErrors) { state = state === 'ok' ? 'pending' : state; }
    }
    return state;
  }
  let disposed = false;
  function dispose() {
    if (disposed) return; disposed = true;
    headNode.remove(mesh); headNode.remove(depthMesh);
    for (const u of under) { u.m.position.copy(u.pos); u.m.scale.copy(u.scale); u.m.renderOrder = u.renderOrder; for (const [mt, dw] of u.mats) mt.depthWrite = dw; }
    g.dispose(); colourMat.dispose(); depthMat.dispose(); nodeTex.dispose(); fibreTex.dispose(); paletteTex.dispose();
  }
  const N = d.N;
  const stats = {
    fibres: N, nodes: M, version: d.header.version, quantErrMm: T.maxQuantErr * 1000,
    textures: { node: [TEXW, T.nodeRows], fibre: [TEXW, T.fibreRows], palette: [256, 1] },
    textureBytes: TEXW * T.nodeRows * 8 + TEXW * T.fibreRows * 8 + 256 * 16,
    verticesPerPass: () => g.instanceCount * M * 2, trianglesPerPass: () => g.instanceCount * (M - 1) * 2,
  };
  return { mesh, depthMesh, dispose, setQuality, get quality() { return quality; }, checkProgram, uniforms, stats, undercoat: under.map((u) => u.m), setUndercoatShrink: applyUndercoat, marker: MARKER };
}
