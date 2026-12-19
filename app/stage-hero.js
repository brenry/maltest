// Mallory, the hero 3D renderer (task hero-stage, workflow mallory-hero-web3d). A NEW player beside app/stage3d.js, reached with
// ?avatar=hero; the page's default player is not changed by this file (the swap gate decides that).
//
// What it draws: the rigged 3D head of her (first file that exists and loads: pack3d/head/mallory.glb per the GLB contract in
// .tests/3D-ROUTE.md, else pack3d/head/mallory-bh.glb = web copy of the Blender session's head, else pack3d/rig/mallory.glb), LIT
// in real time: AgX tone mapping, a portrait camera that matches her real webcam framing, light presets whose default ("capture")
// is measured on her real frame, a soft key shadow, skin with wrapped (subsurface-like) diffuse, glossy eyes with a lid shadow,
// a mouth interior that darkens toward the back and when the lips close, real hair strands from task hero-hair (with wind and
// inertia), and her real room (pack/rig_plate.jpg) behind her with a depth-of-field blur.
// When the head's texture is a projection of real frames (her real light is already in it) the lit result is blended toward
// the plain photo, so she is not lit twice and keeps her real colour.
//
// How she moves: her real performance capture (app/perform.js, session -0d: clip packs pack3d/perf/*.json, rest = her warm
// resting smile), layered with the director's moves (gesture, posture, pose overrides), the voice line's lips (perform.speak),
// and the shared gaze model (window.malloryGaze, pushed by the director through setGaze): level, on the viewer, never upward.
//
// createAvatar(canvas, opts) -> the same API as app/stage3d.js (so index.html, director.js, brain.js and mic.js drive it as is):
//   { ready, mouthAt, moving, mode, speak(env, clock, mood, text), stopSpeaking(), pose(o), shown, lookAt(x, y, s), gesture(name, k),
//     stop(), start(), setPosture(name, { hold }), posture, gestures, postures, bones, limits, stats, debug,
//     setMode(what), setGaze(sample), applyPose(pose) }
// Study switches (query): ?shot=webcam|portrait|close  ?lod=0|1|2  ?hair=0|1  ?wind=0..1  ?light=capture|studio|soft|raking|photo
//   ?model=head|bh|rig (which head file first)  ?tone=agx|aces|linear. No control panels on the page.

import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { skinMaterial, eyeMaterial, mouthMaterial, cutoutMaterial, plateTexture, shared } from './hero/shading.js';
import { createHair } from './hero/hair.js';

const G = globalThis;
const RAD = Math.PI / 180;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rnd = (a, b) => a + Math.random() * (b - a);
const sm = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const hold = (s, rise, until, fall) => (s <= 0 ? 0 : sm(s / rise) * (1 - sm((s - until) / fall)));
const ring = (s, hz, decay, a = 0.12) => (s <= 0 ? 0 : sm(s / a) * Math.exp(-decay * s) * Math.sin(6.2832 * hz * s));

/** Mouth opening 0..1 at time t of a line, from its loudness string (one hex digit per 20 ms); same contract as stage3d.js */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  return Math.pow(v(a) * (1 - f) + v(a + 1) * f, 0.75);
}

export const ARKIT = ['browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft',
  'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight',
  'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight',
  'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft',
  'mouthStretchRight', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut'];
const ARKIT_LC = Object.fromEntries(ARKIT.map((n) => [n.toLowerCase(), n]));
// a morph target that is not an ARKit name: how to drive it from ARKit values (e.g. the Blender head's "mouthSmile", "browUp")
function aliasFor(name) {
  const lc = name.toLowerCase().replace(/[^a-z]/g, '');
  if (ARKIT_LC[lc]) return { one: ARKIT_LC[lc] };
  const pair = ARKIT.filter((n) => n.toLowerCase() === lc + 'left' || n.toLowerCase() === lc + 'right');
  if (pair.length === 2) return { avg: pair };
  if (lc === 'browup' || lc === 'browsup' || lc === 'browraise') return { max: ['browInnerUp', 'browOuterUpLeft', 'browOuterUpRight'] };
  if (lc === 'smile') return { avg: ['mouthSmileLeft', 'mouthSmileRight'] };
  if (lc === 'blink') return { avg: ['eyeBlinkLeft', 'eyeBlinkRight'] };
  return null;
}

// ---- light presets: [key, fill, rim, back, hemi, exposure] intensities + colours/directions (directions: x her left / viewer right,
//      y up, z toward the camera). "capture" = measured on her real frame (pack/stage.jpg), see CAPTURE_LIGHT below.
// CAPTURE_LIGHT is filled from the measurement in .tests/swarm/hero-stage/light.json (left/right skin brightness, wall colour).
export const CAPTURE_LIGHT = {
  source: 'pack/stage.jpg (real frame 14): linear means of skin patches on her two sides, the wall and the desk (.tests/swarm/hero-stage/light.json)',
  keySide: -1, contrast: 0.25, key: [0.9, 0.9, 1.0], fill: [1.0, 0.49, 0.89], hemiSky: [1.0, 0.49, 0.89], hemiGround: [0.35, 0.116, 0.32],
};
function presets(cap) {
  const side = cap.keySide || 1, k = clamp(cap.contrast, 0.1, 0.9);
  return {
    capture: { key: [2.2 + 2.4 * k, cap.key, [0.55 * side, 0.45, 1]], fill: [1.1 - 0.6 * k, cap.fill, [-0.9 * side, 0.15, 0.8]], rim: [0.55, cap.fill, [-0.6 * side, 0.6, -1]],
      back: [0.35, cap.fill, [0.7 * side, 0.2, -1]], hemi: [0.9, cap.hemiSky, cap.hemiGround], exposure: 1.0, bake: null },
    studio: { key: [4.3, [1, 0.86, 0.76], [0.857, 0.67, 1]], fill: [0.8, [0.89, 0.93, 1], [-1, 0.33, 0.67]], rim: [0.42, [1, 0.95, 0.87], [-1, 0.67, -1]],
      back: [0.42, [0.65, 0.78, 1], [1, 0.2, -0.85]], hemi: [0.87, [1, 0.98, 0.97], [0.97, 0.96, 0.98]], exposure: 1.07, bake: 0.45 },
    soft: { key: [1.65, [1, 0.92, 0.85], [0.5, 0.5, 1]], fill: [1.05, [0.92, 0.94, 1], [-1, 0.3, 0.8]], rim: [0.82, [1, 0.95, 0.9], [-1, 0.6, -1]],
      back: [0.95, [0.8, 0.85, 1], [1, 0.2, -1]], hemi: [1.42, [1, 0.98, 0.97], [0.9, 0.88, 0.9]], exposure: 1.1, bake: null },
    raking: { key: [3.9, [1, 0.9, 0.8], [1, 0.25, 0.25]], fill: [0.18, [0.85, 0.9, 1], [-1, 0.2, 0.6]], rim: [1.3, [1, 0.95, 0.9], [-0.8, 0.5, -1]],
      back: [0.28, [0.7, 0.8, 1], [1, 0.2, -1]], hemi: [0.4, [1, 1, 1], [0.8, 0.8, 0.8]], exposure: 1.2, bake: 0.3 },
    photo: { key: [0.6, [1, 1, 1], [0.3, 0.4, 1]], fill: [0.3, [1, 1, 1], [-0.5, 0.2, 1]], rim: [0, [1, 1, 1], [0, 0, -1]],
      back: [0, [1, 1, 1], [0, 0, -1]], hemi: [1.0, [1, 1, 1], [1, 1, 1]], exposure: 1.0, bake: 0.92 },
  };
}

// ---- moves the director asks for (our own curves; same names as stage3d.js so director.js needs no change) --------------------
// offsets: yaw (deg, + = toward the viewer's right), up (deg, + = chin up), roll (deg, + = top of the head toward the viewer's left),
// lean (deg forward), shL/shR (shrug 0..1), smile/brow/squint (0..1)
const GESTURES = {
  nod: { dur: 1.7, f(o, s, k) { o.up -= 5 * k * ring(s, 2, 2.3); o.lean += 0.4 * k * ring(s - 0.08, 2, 2.3); } },
  shake: { dur: 1.8, f(o, s, k, d) { o.yaw += 7 * k * d * ring(s, 2.25, 1.9); o.roll += 0.6 * k * ring(s - 0.05, 2.25, 1.9); } },
  tilt: { dur: 2.3, f(o, s, k, d) { const a = hold(s, 0.42, 1.25, 0.7); o.roll += 5.5 * k * d * a; o.yaw += 1.6 * k * d * a; o.brow += 0.2 * k * a; } },
  lean_in: { dur: 3.0, f(o, s, k) { const a = hold(s, 0.6, 1.9, 0.9); o.lean += 2.5 * k * a; o.up -= 1.2 * k * a; o.brow += 0.35 * k * hold(s, 0.3, 1.2, 0.8); } },
  lean_back: { dur: 3.0, f(o, s, k, d) { const a = hold(s, 0.7, 1.9, 0.9); o.lean -= 2.2 * k * a; o.up += 1.6 * k * a; o.roll -= 1.0 * k * d * a; } },
  laugh: { dur: 2.3, state: 'laugh', f(o, s, k, d) { const a = hold(s, 0.22, 1.2, 0.9), b = Math.exp(-1.5 * s) * sm(s / 0.15) * (0.5 - 0.5 * Math.cos(6.2832 * 4.7 * s));
    o.up += 3.2 * k * a - 1.0 * k * ring(s, 4.7, 1.5); o.roll -= 1.5 * k * d * a; o.shL += 0.4 * k * b; o.shR += 0.34 * k * b; o.smile += 0.55 * k * a; o.squint += 0.4 * k * a; } },
  shrug: { dur: 1.7, f(o, s, k, d) { const a = hold(s, 0.26, 0.62, 0.6); o.shL += k * a; o.shR += 0.84 * k * hold(s - 0.04, 0.26, 0.62, 0.6); o.roll -= 2.8 * k * d * a; o.brow += 0.6 * k * a; } },
  think: { dur: 2.9, look: [-0.6, 0.35, 1.9], state: 'think', f(o, s, k, d) { const a = hold(s, 0.5, 1.9, 0.8); o.yaw -= 3.4 * k * d * a; o.roll -= 3 * k * d * a; o.up -= 0.8 * k * a; o.brow += 0.25 * k * a; } },
  perk_up: { dur: 2.0, f(o, s, k) { const a = hold(s, 0.24, 0.9, 0.9); o.up += 2.2 * k * a; o.lean += 1.2 * k * a; o.brow += 0.8 * k * hold(s, 0.16, 0.7, 0.7); o.smile += 0.4 * k * a; } },
};
const POSTURES = {
  upright: { yaw: 0, up: 0.3, roll: 0, lean: 0, shrug: 0 },
  leaning_in: { yaw: -0.8, up: -1.2, roll: 1.4, lean: 2.2, shrug: 0.05 },
  relaxed_back: { yaw: 1.2, up: 1.0, roll: -1.2, lean: -1.8, shrug: -0.08 },
  head_tilted: { yaw: 2.0, up: -0.4, roll: -4.2, lean: 0.6, shrug: 0.03 },
};
const BONE_KEYS = ['headYaw', 'headPitch', 'headRoll', 'lean', 'sway', 'twist', 'shrugL', 'shrugR'];
const SHOWN0 = { x: 0, y: 0, rot: 0, zoom: 0, breath: 0, blink: 0, smile: 0, brow: 0, camX: 0, camY: 0, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0,
  headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, sway: 0, twist: 0, shrugL: 0, shrugR: 0, jaw: 0, round: 0, wide: 0, close: 0 };

// her real webcam (capture.json camera + pack3d/perf rest frame 14 = pack/stage.jpg): pupils' midpoint at pixel (1031, 304) of the
// 1920x1080 frame, 120.2 px apart, focal length 1700 px (hFOV 58.907 deg). Used when the head file has no "Cam" and no head3d.json camera.
const REAL_CAM = { frame: [1920, 1080], f: 1700, eyePx: [1031, 304], ipdPx: 120.2, shown: [0, 0, 1920, 960], plateRows: 964 };

const MODEL_FILES = {
  head: { url: './pack3d/head/mallory.glb', info: './pack3d/head/head3d.json', name: 'mallory.glb' },
  bh: { url: './pack3d/head/mallory-bh.glb', info: './pack3d/head/hero.json', name: 'mallory-bh.glb' },
  rig: { url: './pack3d/rig/mallory.glb', info: './pack3d/rig/head3d.json', name: 'mallory.glb' },
};

export function createAvatar(canvas, opts = {}) {
  const Q = new URLSearchParams((G.location && G.location.search) || '');
  const qn = (k, d) => { const v = Q.get(k); return v == null || v === '' || !isFinite(+v) ? d : +v; };
  const {
    packUrl = './pack3d/head/', perfUrl = './pack3d/perf/', plateUrl = './pack/rig_plate.jpg', strict = true, autoStart = true,
    makeRenderer = null,
  } = opts;
  const reduced = !!(G.matchMedia && G.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const calm = reduced ? 0.35 : 1;
  let lod = clamp(Math.round(qn('lod', opts.lod ?? 1)), 0, 2);
  const shotName = String(Q.get('shot') || opts.shot || 'webcam').toLowerCase();
  const hairOn = qn('hair', 1) !== 0;
  const wind = clamp(qn('wind', reduced ? 0 : 0.15), 0, 1);
  const lightName = String(Q.get('light') || opts.light || 'capture').toLowerCase();
  const toneName = String(Q.get('tone') || 'agx').toLowerCase();
  let order = ['head', 'bh', 'rig']; const wantModel = Q.get('model'); if (wantModel && MODEL_FILES[wantModel]) order = [wantModel, ...order.filter((m) => m !== wantModel)];
  if (packUrl !== './pack3d/head/') MODEL_FILES.head = { url: packUrl + 'mallory.glb', info: packUrl + 'head3d.json', name: 'mallory.glb' };

  let mode = 'loading', failure = '', renderer = null, scene = null, camera = null, info = null, source = '', modelKind = '';
  try {
    renderer = makeRenderer ? makeRenderer(canvas) : new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (renderer.capabilities && !renderer.capabilities.isWebGL2) throw new Error('WebGL2 needed');
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = toneName === 'aces' ? THREE.ACESFilmicToneMapping : toneName === 'linear' ? THREE.LinearToneMapping : THREE.AgXToneMapping;
    renderer.shadowMap.enabled = lod === 0; renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  } catch (err) { renderer = null; failure = 'WebGL: ' + (err && err.message || err); }

  // ---- rig ------------------------------------------------------------------------------------------------------------------
  const J = {};                       // chest neck head jaw eyeL eyeR shL shR: { obj, W0 (rest world quat), P0 (rest local pos) }
  const morph = [];                   // [{ mesh, index, name, drive }]
  let missingMorphs = [], missingNodes = [], synthetic = false;
  const eyeMid = new THREE.Vector3(), headCentre = new THREE.Vector3();
  const L = { yaw: 25, up: 12, roll: 12, eyeYaw: 25, eyePitch: 15 };
  const hairState = { obj: null, stats: null, fallback: null, error: '' };
  const parts = { eyes: [], mouth: [], hide: [] };
  let plate = null, lights = null, preset = null, presetName = '', bytes = {};

  function findNode(root, ...names) {
    let best = null;
    for (const name of names) {
      const want = name.toLowerCase();
      root.traverse((o) => {
        if (!o.name || best && best.exact) return;
        const n = o.name.toLowerCase();
        const exact = o.name === name, loose = n === want || n.replace(/[^a-z]/g, '') === want.replace(/[^a-z]/g, '') || n.startsWith(want + '_') || n.startsWith(want + '.');
        if (exact || loose) { if (!best || (exact && !best.exact) || (o.isBone && !best.o.isBone)) best = { o, exact }; }
      });
      if (best) return best.o;
    }
    return null;
  }
  const joint = (obj) => { if (!obj) return null; obj.updateWorldMatrix(true, false); return { obj, W0: obj.getWorldQuaternion(new THREE.Quaternion()), P0: obj.position.clone(), world0: obj.getWorldPosition(new THREE.Vector3()) }; };
  const qP = new THREE.Quaternion(), qT = new THREE.Quaternion(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), vS = new THREE.Vector3();
  // turn a joint so that its WORLD orientation = D * rest; D is a world-space rotation (whatever local axes the bone has)
  function setWorld(j, D) {
    if (!j) return;
    const p = j.obj.parent; if (p) { p.updateWorldMatrix(true, false); p.getWorldQuaternion(qP); } else qP.identity();
    qT.copy(D).multiply(j.W0); j.obj.quaternion.copy(qP.invert().multiply(qT)); j.obj.updateMatrixWorld(true);
  }
  function shiftWorld(j, w) {          // move a joint by a world offset from its rest position
    if (!j) return; const p = j.obj.parent;
    if (p) { p.updateWorldMatrix(true, false); p.getWorldQuaternion(qP); const s = p.getWorldScale(vS).x || 1; v1.copy(w).applyQuaternion(qP.invert()).divideScalar(s); } else v1.copy(w);
    j.obj.position.copy(j.P0).add(v1);
  }
  // yaw (+ toward the viewer's right), up (+ chin up), roll (+ top toward the viewer's left), degrees -> world rotation; she faces +Z
  const eY = new THREE.Quaternion(), eX = new THREE.Quaternion(), eZ = new THREE.Quaternion(), AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);
  const rot = (out, yaw, up, roll) => { eY.setFromAxisAngle(AY, yaw * RAD); eX.setFromAxisAngle(AX, -up * RAD); eZ.setFromAxisAngle(AZ, roll * RAD); return out.copy(eY).multiply(eX).multiply(eZ); };

  function classify(o) {
    const n = [o.name, o.parent && o.parent.name, o.geometry && o.geometry.name, o.material && o.material.name].filter(Boolean).join(' ').toLowerCase();
    if (/room|backdrop|wall/.test(n)) return 'room';
    if (/\bmic|microphone/.test(n)) return 'mic';
    if (/teeth|tooth|gum|gingiv/.test(n)) return 'teeth';
    if (/tongue|mouthinner|mouthinside|mouth_inner|mouth_inside|h3_mouth|mouth/.test(n) && !/face|head/.test(n)) return 'mouth';
    if (/lash|brow/.test(n)) return 'lash';
    if (/eye/.test(n) && !/lid|lash|brow|socket/.test(n)) return 'eye';
    if (/hair/.test(n)) return 'hair';
    if (/body|cloth|shirt|top|torso/.test(n)) return 'body';
    return 'skin';
  }

  function dressModel(root, baked) {
    const aniso = renderer.capabilities.getMaxAnisotropy ? Math.min(8, renderer.capabilities.getMaxAnisotropy()) : 4;
    const meshes = []; root.traverse((o) => { if (o.isMesh) meshes.push(o); });
    for (const o of meshes) {
      o.frustumCulled = false;
      const kind = classify(o); o.userData.kind = kind;
      const conv = (m) => {
        if (kind === 'eye') {
          o.geometry.computeBoundingSphere(); const bs = o.geometry.boundingSphere;
          const em = eyeMaterial(m, { aniso, baked, centre: bs.center, radius: bs.radius }); parts.eyes.push(o); return em;
        }
        if (kind === 'teeth' || kind === 'mouth') {
          o.geometry.computeBoundingBox(); const bb = o.geometry.boundingBox;
          parts.mouth.push(o); return mouthMaterial(m, { aniso, zBack: bb.min.z, zFront: bb.max.z, kind: kind === 'teeth' ? 'teeth' : 'inner' });
        }
        if (kind === 'room') return new THREE.MeshBasicMaterial({ map: m.map || null, toneMapped: false });
        if (kind === 'hair' || kind === 'lash' || m.alphaTest > 0 || m.transparent) return cutoutMaterial(m, { aniso });
        return skinMaterial(m, { aniso, baked, roughness: kind === 'body' ? 0.75 : 0.5, specular: kind === 'body' ? 0.25 : 0.45 });
      };
      o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
      if (kind === 'skin' || kind === 'body' || kind === 'hair') { o.castShadow = true; o.receiveShadow = true; }
      if (kind === 'eye') o.receiveShadow = true;
      if (kind === 'mouth' || kind === 'teeth') o.renderOrder = -2;
      if (kind === 'room' || (kind === 'mic' && modelKind !== 'head')) { o.visible = false; parts.hide.push(o.name); }   // her real room is the plate; the relief mic is not shown
      if (kind === 'hair') hairState.fallback = hairState.fallback || o;
      if (o.morphTargetDictionary && o.morphTargetInfluences) {
        for (const name in o.morphTargetDictionary) { const drive = aliasFor(name); if (drive) morph.push({ mesh: o, index: o.morphTargetDictionary[name], name, drive }); }
      }
    }
    const have = new Set(); for (const m of morph) for (const n of [m.drive.one, ...(m.drive.avg || []), ...(m.drive.max || [])]) if (n) have.add(n);
    missingMorphs = ARKIT.filter((n) => !have.has(n));
  }

  // a head file with no bones (the Blender session's mesh): pivots are made where a neck and an atlas joint would be
  function buildSyntheticRig(root) {
    synthetic = true;
    const meshes = []; root.traverse((o) => { if (o.isMesh && o.visible && !['room', 'mic', 'body'].includes(o.userData.kind)) meshes.push(o); });
    const eyes = meshes.filter((o) => o.userData.kind === 'eye');
    const box = new THREE.Box3(); for (const o of meshes) box.expandByObject(o);
    const c = box.getCenter(new THREE.Vector3()), size = box.getSize(new THREE.Vector3());
    const em = eyes.length >= 2 ? eyes.slice(0, 2).map((o) => new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3())) : null;
    const eyeC = em ? em[0].clone().add(em[1]).multiplyScalar(0.5) : new THREE.Vector3(c.x, box.min.y + size.y * 0.58, box.max.z - size.z * 0.12);
    const mk = (name, at, parent) => { const g = new THREE.Group(); g.name = name; parent.add(g); parent.updateWorldMatrix(true, false); g.position.copy(parent.worldToLocal(at.clone())); g.updateMatrixWorld(true); return g; };
    const chest = mk('Chest', new THREE.Vector3(eyeC.x, eyeC.y - 0.2, eyeC.z - 0.1), root);
    const neck = mk('Neck', new THREE.Vector3(eyeC.x, eyeC.y - 0.15, eyeC.z - 0.1), chest);
    const head = mk('Head', new THREE.Vector3(eyeC.x, eyeC.y - 0.06, eyeC.z - 0.085), neck);
    for (const o of meshes) if (o.userData.kind !== 'eye') head.attach(o);
    eyes.forEach((o) => {
      const at = new THREE.Box3().setFromObject(o).getCenter(new THREE.Vector3());
      const name = /r\b|right|eyer/i.test(o.name) && !/l\b|left/i.test(o.name) ? 'EyeR' : at.x < eyeC.x ? 'EyeR' : 'EyeL';
      const p = mk(name, at, head); p.attach(o);
    });
    return { chest, neck, head };
  }

  // ---- cameras ----------------------------------------------------------------------------------------------------------------
  const cam = { frame: REAL_CAM.frame.slice(), shown: REAL_CAM.shown.slice(), fov: 35.26, pos: new THREE.Vector3(), quat: new THREE.Quaternion(), aim: new THREE.Vector3(), webcam: true };
  const webcam = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), fov: 35.26 };
  function setupWebcam(gltf) {
    const c = info && info.camera, camNode = findNode(gltf.scene, 'Cam', 'Camera', 'Webcam');
    let fr = info && (info.frame || info.frameSize); if (Array.isArray(fr)) cam.frame = fr.map(Number);
    const sh = info && info.shown; if (Array.isArray(sh) && sh.length === 4) cam.shown = sh.map(Number);
    const aspect = cam.frame[0] / cam.frame[1];
    // ?shot=cam: the head file's own camera node as it is. The default webcam shot below puts her where she is in her REAL frame
    // (the contract's Cam frames a level head in the middle of the picture, the real frame has her a little right and higher)
    if (camNode && shotName === 'cam') {
      camNode.updateWorldMatrix(true, false); camNode.getWorldPosition(webcam.pos); camNode.getWorldQuaternion(webcam.quat);
      const cc = camNode.isCamera ? camNode : camNode.children.find((x) => x.isCamera);
      webcam.fov = cc ? cc.fov : 35.26; return 'Cam node';
    }
    if (c && Array.isArray(c.position) && modelKind === 'rig') {
      webcam.fov = +c.fov || 35.26; webcam.pos.fromArray(c.position);
      const m = new THREE.Matrix4().lookAt(webcam.pos, new THREE.Vector3().fromArray(c.target || [0, 0, -1]), AY); webcam.quat.setFromRotationMatrix(m);
      return 'head3d.json camera';
    }
    // the real webcam, placed so her pupils land where they are in her real frame
    const eL = J.eyeL ? J.eyeL.world0 : null, eR = J.eyeR ? J.eyeR.world0 : null;
    const ipd = eL && eR ? eL.distanceTo(eR) : 0.063, d = REAL_CAM.f * ipd / REAL_CAM.ipdPx;
    webcam.fov = 2 * Math.atan(cam.frame[1] / 2 / REAL_CAM.f) / RAD;
    webcam.pos.set(eyeMid.x - (REAL_CAM.eyePx[0] - cam.frame[0] / 2) / REAL_CAM.f * d, eyeMid.y - (cam.frame[1] / 2 - REAL_CAM.eyePx[1]) / REAL_CAM.f * d, eyeMid.z + d);
    webcam.quat.identity(); void aspect;
    return 'her real webcam (capture.json camera, frame-14 pupils)';
  }
  function setupShot(name) {
    if (name === 'portrait' || name === 'close') {
      cam.webcam = false;
      const vfov = name === 'close' ? 8.6 : 12.5, frameH = name === 'close' ? 0.2 : 0.5;
      cam.fov = vfov; cam.aim.copy(eyeMid).add(v1.set(0, name === 'close' ? -0.03 : -0.09, 0));
      const dist = frameH / 2 / Math.tan(vfov / 2 * RAD);
      const dir = v2.copy(webcam.pos).sub(eyeMid); dir.y = 0; if (dir.lengthSq() < 1e-6) dir.set(0, 0, 1); dir.normalize();
      cam.pos.copy(cam.aim).addScaledVector(dir, dist); cam.pos.y = eyeMid.y - 0.015;
      camera.fov = vfov; camera.position.copy(cam.pos); camera.lookAt(cam.aim); cam.quat.copy(camera.quaternion);
      camera.clearViewOffset();
    } else {
      cam.webcam = true; cam.fov = webcam.fov; camera.fov = webcam.fov;
      cam.pos.copy(webcam.pos); cam.quat.copy(webcam.quat); cam.aim.copy(eyeMid);
      camera.position.copy(cam.pos); camera.quaternion.copy(cam.quat);
    }
    camera.updateProjectionMatrix(); camera.updateMatrixWorld(true);
  }

  // ---- her real room behind her (unlit photo plate, depth blur by shot) ------------------------------------------------------
  async function addPlate(blurPx) {
    const img = await new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('plate missing')); i.src = plateUrl; });
    const tex = plateTexture(img, blurPx); tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
    const D = eyeMid.distanceTo(webcam.pos) + 1.4, f = REAL_CAM.f, W = cam.frame[0], H = cam.frame[1], rows = img.naturalHeight || REAL_CAM.plateRows;
    const w = D * W / f, h = D * rows / f, yOff = D * (H / 2 - rows / 2) / f;
    const ext = 0.6, g = new THREE.PlaneGeometry(w * (1 + 2 * ext), h * (1 + 2 * ext));
    const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, -ext + uv.getX(i) * (1 + 2 * ext), -ext + uv.getY(i) * (1 + 2 * ext));
    const m = new THREE.MeshBasicMaterial({ map: tex, toneMapped: false, depthWrite: false });
    plate = new THREE.Mesh(g, m); plate.name = 'HeroRoomPlate'; plate.renderOrder = -10;
    plate.position.copy(webcam.pos).add(v1.set(0, yOff, -D).applyQuaternion(webcam.quat)); plate.quaternion.copy(webcam.quat);
    scene.add(plate);
  }

  // ---- lights ---------------------------------------------------------------------------------------------------------------
  function setupLights(name) {
    const P = presets(CAPTURE_LIGHT); presetName = P[name] ? name : 'capture'; preset = P[presetName];
    // a photo-projected albedo already holds her real light colour: the light colours are pulled toward white so it is not tinted twice
    const neutral = shared.uBake.value > 0 ? 0.85 : 0, col = (c) => new THREE.Color(...c).lerp(new THREE.Color(1, 1, 1), neutral);
    const mk = (spec) => { const l = new THREE.DirectionalLight(col(spec[1]), spec[0]); l.userData.dir = new THREE.Vector3(...spec[2]).normalize(); scene.add(l); scene.add(l.target); return l; };
    lights = { key: mk(preset.key), fill: mk(preset.fill), rim: mk(preset.rim), back: mk(preset.back),
      hemi: new THREE.HemisphereLight(col(preset.hemi[1]), col(preset.hemi[2]).multiplyScalar(0.6), preset.hemi[0]) };
    scene.add(lights.hemi);
    for (const k of ['key', 'fill', 'rim', 'back']) { const l = lights[k]; l.target.position.copy(headCentre); l.position.copy(headCentre).addScaledVector(l.userData.dir, 3); }
    const key = lights.key; key.castShadow = lod === 0;   // the soft key shadow only at lod 0: the shared test GPU lost its context with it on the 60k-vertex, 52-morph head
    key.shadow.mapSize.set(1024, 1024);
    const sc = key.shadow.camera; sc.left = -0.32; sc.right = 0.32; sc.top = 0.32; sc.bottom = -0.32; sc.near = 2.4; sc.far = 3.6; sc.updateProjectionMatrix();
    key.shadow.bias = -0.0004; key.shadow.normalBias = 0.003; key.shadow.radius = 3;
    renderer.toneMappingExposure = preset.exposure;
    if (preset.bake != null) shared.uBake.value = preset.bake;
  }
  const hairLights = () => {
    const w = (l) => l.color.clone().multiplyScalar(l.intensity * 0.32);
    return { uKeyDir: lights.key.userData.dir, uKeyCol: w(lights.key), uFillDir: lights.fill.userData.dir, uFillCol: w(lights.fill), uRimDir: lights.rim.userData.dir, uRimCol: w(lights.rim),
      uAmbUp: lights.hemi.color.clone().multiplyScalar(lights.hemi.intensity * 0.25), uAmbDown: lights.hemi.groundColor.clone().multiplyScalar(lights.hemi.intensity * 0.25) };
  };

  async function exists(url) { try { const r = await fetch(url, { method: 'HEAD' }); if (r.ok) bytes[url] = +r.headers.get('content-length') || 0; return r.ok; } catch { return false; } }

  // hair strands of task hero-hair, else the head file's own hair mesh
  async function addHair() {
    if (!hairOn) { if (hairState.fallback) hairState.fallback.visible = false; return; }
    const hb = Q.get('hairbase'), base = hb && /^\.\/[\w./-]*\/$/.test(hb) && !hb.includes('..') ? hb : './pack3d/head/';   // ?hairbase=./x/ : test files only
    try {
      if (!(await exists(base + 'hair.json'))) throw new Error('no hair.json yet');
      let faceVerts = 0; root0.traverse((o) => { if (o.isMesh && o.userData.kind === 'skin' && o.geometry.attributes.position.count > faceVerts) faceVerts = o.geometry.attributes.position.count; });
      const h = await createHair(base, { lod, glbName: MODEL_FILES[modelKind].name, glbBytes: bytes[MODEL_FILES[modelKind].url], faceVerts });
      const head = J.head.obj;
      // hair space = model axes moved to hair.json "origin" (model space, rest pose); keep that rest placement under the head pivot
      h.group.position.fromArray(h.origin); root0.add(h.group); root0.updateMatrixWorld(true);
      head.attach(h.group);
      hairState.obj = h; hairState.stats = h.stats;
      if (hairState.fallback) hairState.fallback.visible = false;
    } catch (err) { hairState.error = String(err && err.message || err); }
  }

  // ---- motion: her real capture ----------------------------------------------------------------------------------------------
  let perform = null, performErr = '', restHead = [0, 0, 0];
  async function loadPerform() {
    try {
      const mod = await import('./perform.js');
      const make = mod.createPerform || mod.createPerformer; if (!make) throw new Error('perform.js has no createPerform');
      const p = make({});
      await p.load(new URL(perfUrl, G.location ? G.location.href : 'http://x/').href);
      perform = p; const r = p.rest; if (r && r.head && Array.isArray(r.head.rot)) restHead = r.head.rot.slice();
    } catch (err) { performErr = String(err && err.message || err); console.warn('Mallory hero: perform.js not used (' + performErr + '); simple idle instead'); }
  }

  // ---- loading --------------------------------------------------------------------------------------------------------------
  let root0 = null;
  function fail(err) {
    failure = failure || String(err && err.message || err);
    mode = 'failed'; running = false;
    try { if (renderer) { renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); } } catch {}
    if (renderer && canvas.cloneNode && canvas.replaceWith) canvas.replaceWith(canvas.cloneNode());   // the next player gets a clean canvas
    renderer = null;
    throw new Error('hero 3D stage not available: ' + failure);
  }
  const ready = (async () => {
    if (!renderer) return fail(failure);
    try {
      let gltf = null; const tried = [];
      for (const k of order) {
        const f = MODEL_FILES[k];
        if (!(await exists(f.url))) { tried.push(k + ': missing'); continue; }
        try { gltf = await new GLTFLoader().loadAsync(f.url); modelKind = k; source = f.url; info = await fetch(f.info).then((r) => (r.ok ? r.json() : null)).catch(() => null); break; }
        catch (err) { tried.push(k + ': ' + (err && err.message || err)); }
      }
      if (!gltf) throw new Error('no head file loaded (' + tried.join('; ') + ')');
      scene = new THREE.Scene(); scene.background = new THREE.Color(0x2a1c33);
      root0 = gltf.scene || gltf.scenes[0]; scene.add(root0); root0.updateMatrixWorld(true);
      // photo-projected textures carry her real light: blend the lit result toward the photo. A de-lit albedo (head3d.json /
      // hero.json "albedo": "delit") is lit fully.
      const delit = info && /delit|de-lit/i.test(String(info.albedo || (info.textures && info.textures.albedo) || ''));
      const baked = !delit;
      shared.uBake.value = baked ? 0.6 : 0;
      dressModel(root0, baked);
      for (const [key, names] of [['chest', ['Chest', 'Spine2', 'Spine']], ['neck', ['Neck']], ['head', ['Head']], ['jaw', ['Jaw']], ['eyeL', ['EyeL', 'EyeLeft', 'LeftEye']],
        ['eyeR', ['EyeR', 'EyeRight', 'RightEye']], ['shL', ['ShoulderL', 'LeftShoulder']], ['shR', ['ShoulderR', 'RightShoulder']]]) {
        const o = findNode(root0, ...names); if (o && (o.isBone || !o.isMesh)) J[key] = o;
      }
      if (!J.head) { const s = buildSyntheticRig(root0); J.chest = s.chest; J.neck = s.neck; J.head = s.head; J.eyeL = findNode(root0, 'EyeL'); J.eyeR = findNode(root0, 'EyeR'); if (J.eyeL && J.eyeL.isMesh) J.eyeL = J.eyeL.parent; if (J.eyeR && J.eyeR.isMesh) J.eyeR = J.eyeR.parent; }
      root0.updateMatrixWorld(true);
      for (const k of ['chest', 'neck', 'head', 'jaw', 'eyeL', 'eyeR', 'shL', 'shR']) { J[k] = joint(J[k]); if (!J[k]) missingNodes.push(k); }
      if (J.eyeL && J.eyeR) eyeMid.copy(J.eyeL.world0).add(J.eyeR.world0).multiplyScalar(0.5); else eyeMid.copy(J.head.world0).add(v1.set(0, 0.06, 0.08));
      headCentre.copy(eyeMid).add(v1.set(0, 0.0, -0.07));
      if (modelKind === 'rig') { L.yaw = 12; L.up = 8; L.roll = 8; }      // a relief of one photo holds up only for small turns
      camera = new THREE.PerspectiveCamera(35, 2, 0.05, 60);
      cam.how = setupWebcam(gltf);
      setupShot(shotName);
      setupLights(lightName);
      await Promise.all([
        addPlate(shotName === 'close' ? 9 : shotName === 'portrait' ? 5 : 1.5).catch((e) => console.warn('Mallory hero: no room plate', e)),
        loadPerform(), addHair(),
      ]);
      fit();
      if (G.ResizeObserver && canvas instanceof G.Element) new G.ResizeObserver(fit).observe(canvas); else if (G.addEventListener) G.addEventListener('resize', fit);
      if (G.document) G.document.addEventListener('visibilitychange', () => { if (G.document.hidden) stop(); else start(); });
      // context lost: stop for good and say so (no restore loop: a GPU that dropped us once should not be pushed again)
      canvas.addEventListener('webglcontextlost', () => { stop(); mode = 'lost'; console.warn('Mallory hero: WebGL context lost; rendering stopped'); });
      pointerOrbit();
      mode = '3d';
      step(0); if (autoStart) start();
    } catch (err) { return fail(err); }
  })();

  // ---- size and pixel budget --------------------------------------------------------------------------------------------------
  let bufW = 0, bufH = 0, pr = 1;
  function fit() {
    if (!renderer || !camera) return;
    const b = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null;
    const cw = b && b.width ? b.width : canvas.width / 2, ch = b && b.height ? b.height : canvas.height / 2;
    const cap = [1.65, 1.4, 1.0][lod];
    pr = Math.min(G.devicePixelRatio || 1, cap, Math.sqrt(2.35e6 / Math.max(1, cw * ch)));
    const w = clamp(Math.round(cw * pr), 16, 4096), h = clamp(Math.round(ch * pr), 16, 4096);
    if (w === bufW && h === bufH) return;
    bufW = w; bufH = h; renderer.setSize(w, h, false);
    camera.aspect = cam.webcam ? cam.frame[0] / cam.frame[1] : w / h;      // webcam: the full real frame, the canvas looks through a window of it
    if (cam.webcam) {
      let [sx, sy, sw, shh] = cam.shown; const want = w / h;
      if (sw / shh > want) { const nw = shh * want; sx += (sw - nw) / 2; sw = nw; } else if (sw / shh < want) { shh = sw / want; }
      camera.setViewOffset(cam.frame[0], cam.frame[1], sx, sy, sw, shh);
    } else camera.clearViewOffset();
    camera.updateProjectionMatrix();
  }

  // ---- pointer: a small orbit while dragging, limited to where the model holds up; it drifts home when let go --------------------
  const orbit = { yaw: 0, up: 0, ty: 0, tu: 0, drag: null, at: -100 };
  function pointerOrbit() {
    if (!canvas.addEventListener) return;
    canvas.style.touchAction = 'pan-y';
    canvas.addEventListener('pointerdown', (e) => { orbit.drag = { x: e.clientX, y: e.clientY, yaw: orbit.ty, up: orbit.tu, id: e.pointerId }; try { canvas.setPointerCapture(e.pointerId); } catch {} });
    canvas.addEventListener('pointermove', (e) => {
      if (!orbit.drag) return; const b = canvas.getBoundingClientRect();
      const lim = !cam.webcam && (synthetic || modelKind === 'head') ? 30 : 12;   // the wide webcam lens swings far round her: keep it small there
      orbit.ty = clamp(orbit.drag.yaw - (e.clientX - orbit.drag.x) / b.width * 60, -lim, lim);
      orbit.tu = clamp(orbit.drag.up + (e.clientY - orbit.drag.y) / b.height * 25, -6, 10); orbit.at = t;
    });
    const end = () => { orbit.drag = null; orbit.at = t; };
    canvas.addEventListener('pointerup', end); canvas.addEventListener('pointercancel', end);
    canvas.addEventListener('dblclick', () => { orbit.ty = orbit.tu = 0; });
  }

  // ---- state ---------------------------------------------------------------------------------------------------------------------
  let t = 0, last = 0, frames = 0, fps = 60, cpu = 0, rafId = 0, running = false, slow = 0;
  let forced = {}, shown = null, line = null, gazeIn = null, gazeAt = -10, wantState = 'idle', applied = null, appliedAt = -10;
  const look = { x: 0, y: 0, until: 0 };
  let acts = [];
  const post = { name: 'upright', auto: true, next: rnd(10, 18), tgt: { ...POSTURES.upright }, val: { yaw: 0, up: 0, roll: 0, lean: 0, shrug: 0 }, vel: { yaw: 0, up: 0, roll: 0, lean: 0, shrug: 0 } };
  let blinkT = 2, blinkPh = -1, ownBlink = 0, stateSmile = 0;
  const smoothBS = Object.fromEntries(ARKIT.map((n) => [n, 0]));
  const angles = { head: [0, 0, 0], eye: [0, 0], total: [0, 0, 0] };

  function setState(s) {
    wantState = s;
    if (!perform) return;
    if (perform.speaking) return;                // a line is being said: the state applies when it ends
    try { if (perform.state !== s) perform.setState(s); } catch {}
  }
  function gesture(name, strength = 1) {
    const g = GESTURES[name]; if (!g) return false;
    const k = clamp(+strength || 0, 0, 1.5) * (reduced ? 0.3 : 1); if (k <= 0) return false;
    acts = acts.filter((a) => a.name !== name || t - a.t0 > 0.5 * GESTURES[a.name].dur);
    const a = { name, t0: t, k, d: Math.random() < 0.5 ? 1 : -1 }; acts.push(a);
    if (g.look && !line) { look.x = g.look[0] * a.d; look.y = g.look[1]; look.until = t + g.look[2]; }
    if (g.state && perform && !perform.speaking) { const back = wantState; setState(g.state); wantState = back; a.restore = true; }
    if (name === 'laugh' || name === 'shrug') blinkT = Math.min(blinkT, 0.25);
    return true;
  }
  function act() {
    const o = { yaw: 0, up: 0, roll: 0, lean: 0, shL: 0, shR: 0, smile: 0, brow: 0, squint: 0 };
    acts = acts.filter((a) => {
      const g = GESTURES[a.name], s = t - a.t0; if (s < g.dur) return true;
      if (a.restore && perform && !perform.speaking) { try { perform.setState(wantState); } catch {} }
      return false;
    });
    for (const a of acts) {
      const g = GESTURES[a.name], s = t - a.t0, part = { yaw: 0, up: 0, roll: 0, lean: 0, shL: 0, shR: 0, smile: 0, brow: 0, squint: 0 };
      g.f(part, s, a.k, a.d); const out = 1 - sm((s - (g.dur - 0.35)) / 0.35);
      for (const k in o) o[k] += part[k] * out;
    }
    return o;
  }
  function setPosture(name, byHerself = false) {
    const p = POSTURES[name]; if (!p) return false;
    post.name = name; post.tgt = { yaw: p.yaw + rnd(-0.5, 0.5), up: p.up + rnd(-0.4, 0.4), roll: p.roll + rnd(-0.5, 0.5), lean: p.lean, shrug: p.shrug };
    post.next = t + rnd(9, 20); void byHerself; return true;
  }
  function settle(dt) {
    if (post.auto && !reduced && !line && t > post.next) { const names = Object.keys(POSTURES).filter((n) => n !== post.name); setPosture(names[Math.floor(Math.random() * names.length)], true); }
    for (const k in post.val) { const w = 2.6, z = 0.8; post.vel[k] += (w * w * (post.tgt[k] - post.val[k]) - 2 * z * w * post.vel[k]) * dt; post.val[k] += post.vel[k] * dt; }
  }

  // a pose when perform.js is not there: her warm rest held, blinks, loudness on the jaw
  function simplePose() {
    const bs = { mouthSmileLeft: 0.3, mouthSmileRight: 0.3, cheekSquintLeft: 0.1, cheekSquintRight: 0.1 };
    const jaw = line ? mouthAt(line.env, line.clock()) * 0.8 : 0;
    return { head: { rot: [0, 0, 0], pos: [0, 0, 0] }, shoulders: { liftL: 0, liftR: 0 }, jaw, bs, gaze: { L: [0, 0], R: [0, 0] } };
  }

  // ---- one frame --------------------------------------------------------------------------------------------------------------
  const D = new THREE.Quaternion(), Dn = new THREE.Quaternion(), Dh = new THREE.Quaternion(), qH = new THREE.Quaternion(), qI = new THREE.Quaternion();
  const dir = new THREE.Vector3(), eyeW = new THREE.Vector3(), headPosW = new THREE.Vector3(), viewport = new THREE.Vector2();
  const W = {};                                   // final ARKit weights this frame
  function step(dt) {
    if (mode !== '3d' && mode !== 'loading') return;
    const t0 = G.performance ? G.performance.now() : 0;
    t += dt; frames++;
    const own = perform ? perform.sample(t) : simplePose();
    const P = applied && t - appliedAt < 0.5 ? applied : own;
    if (perform && !perform.speaking && wantState !== perform.state && !acts.some((a) => a.restore)) { try { perform.setState(wantState); } catch {} }
    const g = act(); settle(dt);

    // ---- face weights: her real capture (rest floor = her warm smile) + the director's overrides ----
    for (const n of ARKIT) W[n] = clamp(P.bs && P.bs[n] || 0, 0, 1);
    W.jawOpen = Math.max(W.jawOpen, clamp(P.jaw || 0, 0, 1) * 0.9);
    // lid calibration: MediaPipe scores her open, relaxed eyes at blink 0.2-0.5 and squint about 0.7 (the warm-smile rest floor), which
    // half-shuts the lids of the head; only the part of a blink above 0.3 closes them, squint is used at 40 %
    for (const s of ['Left', 'Right']) { W['eyeBlink' + s] = clamp((W['eyeBlink' + s] - 0.3) / 0.6, 0, 1); W['eyeSquint' + s] *= 0.4; }
    // own blinks only when the capture is not there and the director does not send its gaze model
    const gz = gazeIn && t - gazeAt < 0.5 ? gazeIn : null;
    if (!perform && !gz) {
      blinkT -= dt; if (blinkT <= 0 && blinkPh < 0) { blinkPh = 0; blinkT = rnd(2, 6); }
      if (blinkPh >= 0) { blinkPh += dt; ownBlink = blinkPh < 0.07 ? blinkPh / 0.07 : blinkPh < 0.12 ? 1 : Math.max(0, 1 - (blinkPh - 0.12) / 0.13); if (blinkPh > 0.25) { blinkPh = -1; ownBlink = 0; } }
    }
    const gBlink = Math.max(gz ? gz.blink || 0 : 0, ownBlink);
    const base = {
      smile: (W.mouthSmileLeft + W.mouthSmileRight) / 2, brow: W.browInnerUp, blink: Math.max((W.eyeBlinkLeft + W.eyeBlinkRight) / 2, gBlink),
      jaw: W.jawOpen, round: Math.max(W.mouthFunnel, W.mouthPucker), wide: (W.mouthStretchLeft + W.mouthStretchRight) / 2, close: W.mouthClose,
    };
    // the state itself shows: smile and laugh lift the smile on top of her captured frames (the 360p take's smile range reads lower
    // than her warm rest in the capture, so the clip alone does not make the face change)
    stateSmile += ((({ smile: 0.4, laugh: 0.55 })[perform && perform.state] || 0) - stateSmile) * Math.min(1, dt * 4);
    g.smile += stateSmile; g.squint += stateSmile * 0.5;
    const fin = (k, v) => (k in forced ? +forced[k] : v);
    const dSmile = clamp(fin('smile', base.smile + g.smile) - base.smile, -1, 1), dBrow = fin('brow', base.brow + g.brow) - base.brow;
    W.mouthSmileLeft += dSmile; W.mouthSmileRight += dSmile * 0.96; W.cheekSquintLeft += Math.max(0, dSmile) * 0.4 + g.squint * 0.5; W.cheekSquintRight += Math.max(0, dSmile) * 0.4 + g.squint * 0.5;
    W.eyeSquintLeft += g.squint * 0.4; W.eyeSquintRight += g.squint * 0.4;
    W.browInnerUp += dBrow * 0.75; W.browOuterUpLeft += dBrow * 0.5; W.browOuterUpRight += dBrow * 0.5;
    const blinkF = clamp(fin('blink', base.blink), 0, 1); W.eyeBlinkLeft = Math.max(W.eyeBlinkLeft, blinkF); W.eyeBlinkRight = Math.max(W.eyeBlinkRight, blinkF);
    if ('blink' in forced) { W.eyeBlinkLeft = W.eyeBlinkRight = blinkF; }
    if ('jaw' in forced) W.jawOpen = clamp(+forced.jaw, 0, 1);
    if ('round' in forced) { W.mouthFunnel = clamp(+forced.round, 0, 1) * 0.6; W.mouthPucker = clamp(+forced.round, 0, 1) * 0.5; }
    if ('wide' in forced) { W.mouthStretchLeft = W.mouthStretchRight = clamp(+forced.wide, 0, 1) * 0.5; }
    if ('close' in forced) W.mouthClose = clamp(+forced.close, 0, 1) * 0.6;
    // a gaze down lowers the upper lids a little (as real lids do)
    const lidDown = gz ? clamp(gz.lid || 0, 0, 1) * 0.25 : 0; W.eyeBlinkLeft = Math.max(W.eyeBlinkLeft, lidDown); W.eyeBlinkRight = Math.max(W.eyeBlinkRight, lidDown);
    for (const n of ARKIT) { W[n] = clamp(W[n], 0, 1); smoothBS[n] = W[n]; }
    for (const m of morph) {
      const d = m.drive; let w;
      if (d.one) w = W[d.one]; else if (d.avg) w = d.avg.reduce((s, n) => s + W[n], 0) / d.avg.length; else w = Math.max(...d.max.map((n) => W[n]));
      m.mesh.morphTargetInfluences[m.index] = w;
    }
    shared.uAperture.value = 0.19 + 0.81 * sm((W.jawOpen + 0.4 * (W.mouthSmileLeft + W.mouthSmileRight) / 2) / 0.45);
    shared.uLid.value = (W.eyeBlinkLeft + W.eyeBlinkRight) / 2;

    // ---- head, neck, chest: her real head motion (offset from her rest), the director's moves, posture, breathing ----
    const hr = P.head && P.head.rot || [0, 0, 0];
    let yaw = (hr[0] - restHead[0]) + g.yaw + post.val.yaw, up = (hr[1] - restHead[1]) + g.up + post.val.up, roll = (hr[2] - restHead[2]) + g.roll + post.val.roll;
    // director keys (stage3d conventions): yaw/pitch = attention -1..1, headYaw/headPitch/headRoll degrees (pitch + = chin down, roll + = top to viewer's right)
    if ('yaw' in forced) yaw += clamp(+forced.yaw, -1, 1) * 9 * calm;
    if ('pitch' in forced) up -= clamp(+forced.pitch, -1, 1) * 6 * calm;
    if ('headYaw' in forced) yaw += +forced.headYaw; if ('headPitch' in forced) up -= +forced.headPitch; if ('headRoll' in forced) roll -= +forced.headRoll;
    if (gz && gz.head) { yaw += (gz.head.yaw || 0) * 0.5 * calm; up -= (gz.head.pitch || 0) * 0.5 * calm; }
    yaw = clamp(yaw * (reduced ? 0.6 : 1), -L.yaw, L.yaw); up = clamp(up * (reduced ? 0.6 : 1), -L.up, L.up); roll = clamp(roll * (reduced ? 0.6 : 1), -L.roll, L.roll);
    const breath = Math.sin(t * 1.45) + 0.18 * Math.sin(t * 2.9 + 0.6);
    const lean = g.lean + post.val.lean + ('lean' in forced ? +forced.lean * 0.4 : 0);
    rot(D, yaw * 0.12, -lean * 0.5 + 0.25 * breath * calm, roll * 0.1);
    rot(Dn, yaw * 0.42, up * 0.4 - lean * 0.5, roll * 0.45);
    rot(Dh, yaw, up, roll);
    if (J.chest) setWorld(J.chest, D);
    if (J.neck) setWorld(J.neck, Dn);
    setWorld(J.head, Dh);
    // the whole body follows her real head position (camera-space offset; z + = away from the lens)
    const hp = P.head && P.head.pos || [0, 0, 0];
    const lift = (P.shoulders ? ((P.shoulders.liftL || 0) + (P.shoulders.liftR || 0)) / 2 : 0) + (g.shL + g.shR) * 0.02 + post.val.shrug * 0.02;
    if (J.chest) shiftWorld(J.chest, v2.set(clamp(hp[0], -0.04, 0.04), clamp(hp[1], -0.04, 0.04) + 0.0012 * breath * calm + clamp(lift, -0.05, 0.08) * 0.3 * 0.36, clamp(-hp[2], -0.05, 0.05)));
    for (const [k, l] of [['shL', (P.shoulders && P.shoulders.liftL || 0) + g.shL * 0.03], ['shR', (P.shoulders && P.shoulders.liftR || 0) + g.shR * 0.03]]) if (J[k]) shiftWorld(J[k], v2.set(0, clamp(l, -0.05, 0.08) * 0.36, 0));
    if (J.jaw) { rot(qI, 0, -W.jawOpen * 11, 0); qI.premultiply(Dh); setWorld(J.jaw, qI); }
    angles.head = [yaw, up, roll];

    // ---- camera: shot + the visitor's small orbit ----
    if (!orbit.drag && t - orbit.at > 3.5) { orbit.ty *= 1 - Math.min(1, dt * 0.8); orbit.tu *= 1 - Math.min(1, dt * 0.8); }
    orbit.yaw += (orbit.ty - orbit.yaw) * Math.min(1, dt * 8); orbit.up += (orbit.tu - orbit.up) * Math.min(1, dt * 8);
    rot(qI, orbit.yaw, -orbit.up, 0);
    camera.position.copy(cam.pos).sub(cam.aim).applyQuaternion(qI).add(cam.aim); camera.quaternion.copy(qI).multiply(cam.quat);
    camera.updateMatrixWorld(true);

    // ---- eyes: on the viewer (the camera), turned by the shared gaze model, never above the line to the viewer ----
    let gYaw = 0, gDown = 0;
    if (gz && gz.gaze) { gYaw = gz.gaze.yaw || 0; gDown = Math.max(0, gz.gaze.pitch || 0); }
    else if (t < look.until) { gYaw = look.x * 14; gDown = Math.max(0, look.y) * 12; }
    const pg = P.gaze && P.gaze.L ? [((P.gaze.L[0] || 0) + (P.gaze.R ? P.gaze.R[0] : 0)) / 2, ((P.gaze.L[1] || 0) + (P.gaze.R ? P.gaze.R[1] : 0)) / 2] : [0, 0];
    gYaw += clamp(pg[0], -6, 6) * 0.35; gDown += Math.max(0, -pg[1]) * 0.35;           // her own small real eye moves (capture), down only
    if ('gazeX' in forced) gYaw = clamp(+forced.gazeX, -1, 1) * 14;
    if ('gazeY' in forced) gDown = Math.max(0, clamp(+forced.gazeY, -1, 1)) * 12;
    J.head.obj.updateWorldMatrix(true, true);
    for (const e of [J.eyeL, J.eyeR]) {
      if (!e) continue;
      e.obj.getWorldPosition(eyeW);
      dir.copy(camera.position).sub(eyeW).normalize();
      const y0 = Math.atan2(dir.x, dir.z), el0 = Math.asin(clamp(dir.y, -1, 1));
      const yy = y0 + gYaw * RAD; let el = el0 - gDown * RAD; el = Math.min(el, el0, el0 > 0 ? 0.035 : el0);
      dir.set(Math.cos(el) * Math.sin(yy), Math.sin(el), Math.cos(el) * Math.cos(yy));
      // keep the eye inside its socket: limit the turn relative to the head
      J.head.obj.getWorldQuaternion(qH); qI.copy(qH).multiply(qT.copy(J.head.W0).invert());      // head world delta
      v1.copy(dir).applyQuaternion(qT.copy(qI).invert());
      const ly = clamp(Math.atan2(v1.x, v1.z), -L.eyeYaw * RAD, L.eyeYaw * RAD), lp = clamp(Math.asin(clamp(v1.y, -1, 1)), -L.eyePitch * RAD, L.eyePitch * RAD * 0.3);
      v1.set(Math.cos(lp) * Math.sin(ly), Math.sin(lp), Math.cos(lp) * Math.cos(ly));
      qT.setFromUnitVectors(AZ, v1); qT.premultiply(qI);
      setWorld(e, qT);
      angles.eye = [ly / RAD, lp / RAD];
    }

    // ---- hair ----
    if (hairState.obj) {
      J.head.obj.getWorldQuaternion(qH); J.head.obj.getWorldPosition(headPosW);
      viewport.set(bufW || 1920, bufH || 960);
      hairState.obj.update(dt, t, { headQuat: qH, headPos: headPosW, wind, lights: hairLights(), viewport, minPx: lod === 2 ? 0.7 : 0.55, reduced });
    }

    shown = {
      ...SHOWN0, breath: breath * calm, blink: (W.eyeBlinkLeft + W.eyeBlinkRight) / 2, smile: (W.mouthSmileLeft + W.mouthSmileRight) / 2, brow: W.browInnerUp,
      yaw: clamp(yaw / 9, -1, 1), pitch: clamp(-up / 6, -1, 1), headYaw: yaw, headPitch: -up, headRoll: -roll, lean, jaw: W.jawOpen,
      round: W.mouthFunnel, wide: (W.mouthStretchLeft + W.mouthStretchRight) / 2, close: W.mouthClose, gazeX: clamp(angles.eye[0] / 14, -1, 1), gazeY: clamp(-angles.eye[1] / 12, -1, 1),
      shrugL: g.shL, shrugR: g.shR, ...forced,
    };
    shown.bones = { headYaw: yaw, headPitch: -up, headRoll: -roll, lean, sway: 0, twist: 0, shrugL: g.shL, shrugR: g.shR };
    shown.clip = P.clip || null; shown.frame = P.frame ?? null; shown.state = perform ? perform.state : 'simple';
    renderer.render(scene, camera);
    if (G.performance) cpu += (G.performance.now() - t0 - cpu) * 0.05;
  }

  function start() { if (running || mode !== '3d' || !G.requestAnimationFrame) return; if (G.document && G.document.hidden) return; running = true; last = 0; rafId = G.requestAnimationFrame(frame); }
  function stop() { running = false; if (rafId && G.cancelAnimationFrame) G.cancelAnimationFrame(rafId); rafId = 0; }
  function frame(now) {
    if (!running) return;
    const raw = (now - last) / 1000 || 0.016; if (last && raw < 0.5) fps += (1 / Math.max(raw, 0.001) - fps) * 0.05;
    last = now; step(Math.min(0.05, raw));
    // a weak GPU: step the level of detail down once (fewer pixels, no shadow map) rather than stutter
    if (frames > 120 && fps < 42) { slow += raw; if (slow > 3 && lod < 2) { lod++; slow = 0; bufW = 0; renderer.shadowMap.enabled = lod === 0; if (lights) lights.key.castShadow = lod === 0; fit(); } } else slow = 0;
    rafId = G.requestAnimationFrame(frame);
  }

  return {
    ready, mouthAt,
    get moving() { return mode === '3d' || mode === 'loading'; },
    get mode() { return mode; },
    speak(env, clock, m = 'smile', text = '') {
      line = { env: env || '', clock, mood: m, text };
      if (perform) { try { perform.speak({ text, envelope: env, getTime: clock, duration: (env || '').length * 0.02, after: wantState === 'speak' ? 'idle' : wantState }); } catch (err) { console.warn('Mallory hero: speak', err); } }
    },
    stopSpeaking() { line = null; if (perform) { try { perform.stopSpeaking(); } catch {} } },
    pose(o = {}) { forced = o || {}; },
    get shown() { return shown && { ...shown, mouth: shown.jaw, posture: post.name, morphs: { ...smoothBS }, angles: { head: [...angles.head], eye: [...angles.eye] } }; },
    lookAt(x, y, seconds = 2.5) { look.x = clamp(x, -1, 1); look.y = clamp(y, 0, 1); look.until = t + seconds; },
    gesture,
    stop() { stop(); },
    start() { start(); },
    setPosture(name, o = {}) { const ok = setPosture(name); if (ok) post.auto = !o.hold; return ok; },
    get posture() { return post.name; },
    /** what she is doing: idle | listening | thinking | talking (director), also smile | laugh for checks */
    setMode(what) { const s = { idle: 'idle', listening: 'listen', listen: 'listen', thinking: 'think', think: 'think', smile: 'smile', laugh: 'laugh' }[what]; if (s) setState(s); },
    /** the shared gaze model's sample (window.malloryGaze.sample), pushed by the director on every frame */
    setGaze(sample) { if (sample) { gazeIn = sample; gazeAt = t; } },
    /** contract of 3D-ROUTE (02:24 -0d): a pose from perform.sample(t); the next frame shows it instead of the built-in engine's */
    applyPose(p) { if (p) { applied = p; appliedAt = t; } },
    gestures: Object.keys(GESTURES), postures: Object.keys(POSTURES), bones: BONE_KEYS,
    get limits() { return { headYaw: L.yaw, headPitch: L.up, headRoll: L.roll, eyeYaw: L.eyeYaw, eyePitch: L.eyePitch }; },
    get stats() {
      const ri = renderer && renderer.info;
      return { fps: Math.round(fps * 10) / 10, cpuMs: Math.round(cpu * 100) / 100, frames, mode, source, model: modelKind, synthetic, failure,
        calls: ri ? ri.render.calls : 0, triangles: ri ? ri.render.triangles : 0, lod, pixelRatio: Math.round(pr * 100) / 100, size: [bufW, bufH],
        shot: shotName, camera: cam.how, light: presetName, tone: toneName, bake: shared.uBake.value, perform: perform ? 'perform.js' : 'simple (' + performErr + ')',
        hair: hairState.stats || (hairState.fallback && hairState.fallback.visible ? 'head file hair mesh' : 'none') , hairError: hairState.error,
        missingMorphs: [...missingMorphs], drivenMorphs: morph.map((m) => m.name + '<-' + (m.drive.one || (m.drive.avg || m.drive.max).join('+'))), missingNodes: [...missingNodes], hidden: parts.hide };
    },
    debug: { get scene() { return scene; }, get camera() { return camera; }, get renderer() { return renderer; }, get joints() { return J; }, get perform() { return perform; },
      get info() { return info; }, get running() { return running; }, step, start, stop, fit, setState, THREE, shared, get orbit() { return orbit; } },
  };
}
