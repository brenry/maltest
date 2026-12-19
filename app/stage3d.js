// Mallory's live 3D stage. A real 3D scene drawn with Three.js: her head, hair, body, microphone and room are geometry in a
// glTF file (pack3d/rig/mallory.glb), seen by a perspective camera placed where the real webcam was (pack3d/rig/head3d.json).
// She moves ONLY by true 3D means:
//   bones    Chest > Neck > Head turn (yaw, pitch, roll), the chest breathes and leans, EyeL / EyeR turn as eyeballs
//   morphs   ARKit-named morph targets on the face: jawOpen, mouthClose, mouthFunnel, mouthPucker, mouthSmile*, mouthStretch*,
//            mouthUpperUp*, mouthLowerDown*, eyeBlink*, browInnerUp, browOuterUp*, cheekSquint*
//   camera   a few millimetres of real camera movement with the pointer (or the tilt of a phone)
// No picture is bent, stretched or warped anywhere in this file. Materials are unlit: the light of the real photo is in the
// textures, so nothing is re-lit and nothing looks computer made. If WebGL or the glTF file is missing she is shown as the
// still real frame (no movement at all) and the chat keeps working.
//
// createAvatar(canvas, { packUrl, still }) -> same API as app/avatar.js:
//   { ready, speak(env, clock, mood, text), stopSpeaking(), mouthAt(env, t), pose(overrides), lookAt(x, y, seconds),
//     gesture(name, strength), setPosture(name, { hold }), posture, gestures, postures, limits, bones, stats, shown, moving, mode }
//   env   loudness of the spoken line, one hex digit (0-f) per 20 ms       clock  () -> playback time of that line in seconds
//   text  the words of the line (optional): used to guess lip shapes (oo, ee, m/b/p ...) on top of the loudness

import * as THREE from '../vendor/three.module.min.js';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { analyseLine } from './director.js';
import { speechShape } from './speech-shape.js';      // mouth timing and openness measured from her real talking

const G = globalThis;
const RAD = Math.PI / 180;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rnd = (a, b) => a + Math.random() * (b - a);
const wander = (t, a, b, c) => (Math.sin(t * a) + Math.sin(t * b + 1.7) * 0.6 + Math.sin(t * c + 4.1) * 0.35) / 1.95;   // slow drift, -1..1
const sm = (x) => { x = clamp(x, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };
const hold = (s, rise, until, fall) => (s <= 0 ? 0 : sm(s / rise) * (1 - sm((s - until) / fall)));
const ring = (s, hz, decay, a = 0.12) => (s <= 0 ? 0 : sm(s / a) * Math.exp(-decay * s) * Math.sin(6.2832 * hz * s));

/** Mouth opening 0..1 wanted at time t of a line: the loudness slightly ahead of the sound, since lips move before the voice. */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  return Math.pow(v(a) * (1 - f) + v(a + 1) * f, 0.75);
}

// ---- lip shapes guessed from the words --------------------------------------------------------------------------------------
// each sound: [how open the jaw, rounded lips (oo, w), spread lips (ee), lips pressed shut (m, b, p)]
const UNITS = /(oo|ou|ow|ew|ee|ea|ie|ai|ay|oa|oi|oy|th|sh|ch|wh|qu|ph|[a-z])/g;
const SHAPE = {
  a: [1, 0, 0.15, 0], ai: [0.6, 0, 0.6, 0], ay: [0.6, 0, 0.6, 0], e: [0.5, 0, 0.55, 0], ea: [0.35, 0, 0.9, 0], ee: [0.3, 0, 1, 0], ie: [0.35, 0, 0.9, 0], i: [0.4, 0, 0.7, 0], y: [0.3, 0, 0.8, 0],
  o: [0.65, 0.6, 0, 0], oa: [0.6, 0.7, 0, 0], oo: [0.3, 1, 0, 0], ou: [0.45, 0.85, 0, 0], ow: [0.55, 0.8, 0, 0], ew: [0.3, 1, 0, 0], u: [0.35, 0.9, 0, 0], w: [0.2, 1, 0, 0], wh: [0.2, 1, 0, 0], qu: [0.2, 1, 0, 0],
  oi: [0.5, 0.7, 0.2, 0], oy: [0.5, 0.7, 0.2, 0],
  m: [0, 0, 0, 1], b: [0, 0, 0, 1], p: [0, 0, 0, 1], f: [0.1, 0, 0, 0.5], v: [0.1, 0, 0, 0.5], ph: [0.1, 0, 0, 0.5],
  sh: [0.25, 0.5, 0, 0], ch: [0.25, 0.5, 0, 0], j: [0.25, 0.45, 0, 0], r: [0.3, 0.4, 0, 0], q: [0.3, 0.5, 0, 0],
  s: [0.2, 0, 0.5, 0], z: [0.2, 0, 0.5, 0], t: [0.25, 0, 0.2, 0], d: [0.25, 0, 0.2, 0], n: [0.25, 0, 0.15, 0], l: [0.35, 0, 0.1, 0], th: [0.3, 0, 0.1, 0],
  k: [0.35, 0, 0, 0], g: [0.35, 0, 0, 0], c: [0.3, 0, 0.1, 0], h: [0.5, 0, 0, 0], x: [0.25, 0, 0.3, 0],
};
const REST_SHAPE = [0.45, 0, 0, 0], PLAIN = [1, 0, 0, 0];
/** Lip-shape keys of a line: [{ t, s: [open, round, wide, close] }], from the text and the pauses of the recording. */
export function visemeTrack(text, env) {
  if (!text || !env) return null;
  let A; try { A = analyseLine({ text, env, dur: env.length * 0.02 }); } catch { return null; }
  const keys = [];
  A.words.forEach((w, i) => {
    let u = (w.w.replace(/[^a-z]/g, '').match(UNITS) || []);
    if (u.length > 2 && u[u.length - 1] === 'e' && !/^[aeiouy]/.test(u[u.length - 2])) u = u.slice(0, -1);      // silent e
    if (!u.length) u = ['a'];
    const prev = A.words[i - 1], nx = A.words[i + 1];
    if (!prev || w.t0 - prev.t1 > 0.2) keys.push({ t: w.t0 - 0.07, s: REST_SHAPE });
    u.forEach((unit, k) => keys.push({ t: w.t0 + (k + 0.5) / u.length * (w.t1 - w.t0), s: SHAPE[unit] || REST_SHAPE }));
    if (!nx || nx.t0 - w.t1 > 0.2) keys.push({ t: w.t1 + 0.09, s: REST_SHAPE });
  });
  keys.sort((a, b) => a.t - b.t);
  return keys;
}
/** The lip shape at time t of a track (the lips are a little ahead of the sound). */
export function shapeAt(keys, t, out = [0, 0, 0, 0]) {
  if (!keys || !keys.length) { out[0] = 1; out[1] = out[2] = out[3] = 0; return out; }
  t += 0.05;
  let b = 0; while (b < keys.length && keys[b].t < t) b++;
  const k0 = keys[Math.max(0, b - 1)], k1 = keys[Math.min(keys.length - 1, b)], f = k1.t > k0.t ? clamp((t - k0.t) / (k1.t - k0.t), 0, 1) : 0, e = f * f * (3 - 2 * f);
  for (let i = 0; i < 4; i++) out[i] = k0.s[i] + (k1.s[i] - k0.s[i]) * e;
  return out;
}

// ---- how she moves (the same vocabulary as the old avatar, so the director needs no change) ------------------------------------
const DEFAULT_LIMITS = { headYaw: 12, headPitch: 8, headRoll: 8, lean: 5, sway: 3, twist: 5, shrug: 1, eyeYaw: 14, eyePitch: 9, chestTurn: 4, camera: 1.2 };
const POSTURES = {
  upright:      { lean: 0.4, sway: 0.0, twist: 0.0, yaw: 0.0, pitch: -0.4, roll: 0.0, shrug: 0 },
  leaning_in:   { lean: 3.1, sway: -0.7, twist: 1.2, yaw: -1.0, pitch: 1.6, roll: -1.6, shrug: 0.06 },
  relaxed_back: { lean: -2.6, sway: 0.9, twist: -1.4, yaw: 1.4, pitch: -1.2, roll: 1.4, shrug: -0.1 },
  head_tilted:  { lean: 0.9, sway: -0.9, twist: -0.8, yaw: 2.4, pitch: 0.6, roll: 4.6, shrug: 0.03 },
};
// each gesture adds to the bones for a short time; h, c, s are its clock for head, chest and shoulders (the head starts first)
const GESTURES = {
  nod:       { dur: 1.7, f(o, h, c, s, k, d) { o.pitch += 5.4 * k * ring(h, 2.0, 2.3); o.roll += 0.5 * k * d * ring(h, 2.0, 2.3); o.lean += 0.45 * k * ring(c, 2.0, 2.3); } },
  shake:     { dur: 1.8, f(o, h, c, s, k, d) { o.yaw += 7.5 * k * d * ring(h, 2.25, 1.9); o.roll += 0.7 * k * ring(h - 0.05, 2.25, 1.9); o.twist += 0.9 * k * d * ring(c, 2.25, 1.9); o.pitch += 0.8 * k * hold(h, 0.3, 0.9, 0.6); } },
  tilt:      { dur: 2.3, f(o, h, c, s, k, d) { const a = hold(h, 0.42, 1.25, 0.7); o.roll += 5.8 * k * d * a; o.yaw += 1.8 * k * d * a; o.sway -= 0.5 * k * d * hold(c, 0.5, 1.25, 0.8); o.brow += 0.25 * k * a; } },
  lean_in:   { dur: 3.0, f(o, h, c, s, k, d) { const a = hold(c, 0.6, 1.9, 0.9); o.lean += 3.4 * k * a; o.pitch += 1.4 * k * hold(h, 0.45, 1.9, 0.9) - 1.0 * k * ring(h, 0.9, 2.5, 0.2); o.brow += 0.45 * k * hold(h, 0.3, 1.2, 0.8); o.roll -= 1.0 * k * d * a; } },
  lean_back: { dur: 3.0, f(o, h, c, s, k, d) { const a = hold(c, 0.7, 1.9, 0.9); o.lean -= 3.0 * k * a; o.pitch -= 2.0 * k * hold(h, 0.5, 1.9, 0.9); o.roll += 1.2 * k * d * a; o.sway += 0.5 * k * d * a; } },
  laugh:     { dur: 2.3, f(o, h, c, s, k, d) { const a = hold(h, 0.22, 1.2, 0.9), b = Math.exp(-1.5 * Math.max(0, s)) * sm(s / 0.15) * (0.5 - 0.5 * Math.cos(6.2832 * 4.7 * Math.max(0, s)));
               o.pitch += -3.6 * k * a + 1.1 * k * ring(h, 4.7, 1.5); o.roll += 1.6 * k * d * a; o.lean -= 1.3 * k * hold(c, 0.3, 1.2, 0.9); o.shL += 0.42 * k * b; o.shR += 0.36 * k * b;
               o.smile += 0.6 * k * a; o.squint += 0.42 * k * a; o.brow += 0.2 * k * a; } },
  shrug:     { dur: 1.7, f(o, h, c, s, k, d) { const a = hold(s, 0.26, 0.62, 0.6); o.shL += 1.0 * k * a; o.shR += 0.84 * k * hold(s - 0.04, 0.26, 0.62, 0.6); o.roll += 3.0 * k * d * hold(h, 0.3, 0.7, 0.6); o.pitch -= 1.2 * k * hold(h, 0.3, 0.7, 0.6); o.brow += 0.7 * k * hold(h, 0.2, 0.7, 0.5); o.lean -= 0.4 * k * hold(c, 0.3, 0.7, 0.6); } },
  // thinking: the eyes go aside and a little DOWN (she never looks up), the head follows
  think:     { dur: 2.9, look: [-0.6, 0.35, 1.9], f(o, h, c, s, k, d) { const a = hold(h, 0.5, 1.9, 0.8); o.yaw -= 3.6 * k * d * a; o.roll += 3.2 * k * d * a; o.pitch += 0.8 * k * a; o.lean -= 0.7 * k * hold(c, 0.7, 1.9, 0.9); o.brow += 0.3 * k * a; o.smile -= 0.1 * k * a; } },
  perk_up:   { dur: 2.0, f(o, h, c, s, k, d) { const a = hold(h, 0.24, 0.9, 0.9), over = ring(h, 1.6, 3.2, 0.1); o.pitch -= 2.4 * k * a + 0.9 * k * over; o.lean += 1.5 * k * hold(c, 0.3, 0.9, 0.9) + 0.4 * k * ring(c, 1.6, 3.2, 0.1); o.brow += 0.85 * k * hold(h, 0.16, 0.7, 0.7); o.smile += 0.45 * k * a; o.shL += 0.16 * k * hold(s, 0.25, 0.5, 0.8); o.shR += 0.12 * k * hold(s, 0.25, 0.5, 0.8); o.roll -= 0.8 * k * d * a; } },
};
const BONE_KEYS = ['headYaw', 'headPitch', 'headRoll', 'lean', 'sway', 'twist', 'shrugL', 'shrugR'];
const REST = { x: 0, y: 0, rot: 0, zoom: 0, breath: 0, blink: 0, smile: 0, brow: 0, camX: 0, camY: 0, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0,
  headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, sway: 0, twist: 0, shrugL: 0, shrugR: 0, jaw: 0, round: 0, wide: 0, close: 0 };
export const MORPH_NAMES = ['jawOpen', 'mouthClose', 'mouthFunnel', 'mouthPucker', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft', 'mouthStretchRight',
  'mouthUpperUpLeft', 'mouthUpperUpRight', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight',
  'cheekSquintLeft', 'cheekSquintRight'];
// how the head's turn is shared down the spine: the head does most, the neck a good part, the chest a little
const SHARE = { yaw: [0.1, 0.34, 0.56], pitch: [0.0, 0.4, 0.6], roll: [0.04, 0.38, 0.58] };   // chest, neck, head

// ---- reading head3d.json, whatever exact shape the exporter gave it ---------------------------------------------------------------
const vec = (a, zUp) => (Array.isArray(a) && a.length >= 3 ? (zUp ? new THREE.Vector3(a[0], a[2], -a[1]) : new THREE.Vector3(a[0], a[1], a[2])) : a && typeof a === 'object' && 'x' in a ? (zUp ? new THREE.Vector3(a.x, a.z, -a.y) : new THREE.Vector3(a.x, a.y, a.z)) : null);
function readLimits(info) {
  const L = { ...DEFAULT_LIMITS }, src = (info && (info.limits || info.rotationLimits || info.rotation_limits)) || {};
  const rad = info && /rad/i.test(String(info.units || info.angleUnits || src.units || ''));
  const num = (v) => {                                             // a number, or [min, max]: the tighter side is used both ways
    if (Array.isArray(v)) v = Math.min(...v.map((x) => Math.abs(+x)));
    else if (v && typeof v === 'object') v = Math.min(...['min', 'max'].filter((k) => k in v).map((k) => Math.abs(+v[k])));
    v = Math.abs(+v); if (!isFinite(v) || v <= 0) return null;
    return rad || v < 1.2 ? v / RAD : v;                           // below 1.2 it can only be radians
  };
  const find = (...paths) => { for (const p of paths) { let o = src; for (const k of p.split('.')) o = o == null ? undefined : o[k]; const n = o == null ? null : num(o); if (n != null) return n; } return null; };
  for (const [key, ax] of [['headYaw', 'yaw'], ['headPitch', 'pitch'], ['headRoll', 'roll']]) {
    const n = find(key, 'head.' + ax, 'Head.' + ax, ax, key.toLowerCase(), 'head_' + ax); if (n != null) L[key] = Math.min(n, 30);
  }
  for (const [key, ...paths] of [['eyeYaw', 'eyeYaw', 'eye.yaw', 'eyes.yaw', 'eye_yaw'], ['eyePitch', 'eyePitch', 'eye.pitch', 'eyes.pitch', 'eye_pitch'], ['chestTurn', 'chestTurn', 'chest.yaw', 'chest', 'chestYaw']]) {
    const n = find(...paths); if (n != null) L[key] = Math.min(n, 30);
  }
  const cam = src.camera ?? src.cameraShift ?? src.parallax;       // centimetres the camera may move
  if (typeof cam === 'number' && cam >= 0) L.camera = cam < 0.2 ? cam * 100 : cam;   // given in metres if tiny
  return L;
}
function morphCaps(info) {                                         // optional largest weight per morph target
  const caps = {}, list = info && (info.morphs || info.morphTargets || info.morph_targets);
  if (Array.isArray(list)) for (const m of list) { if (m && typeof m === 'object' && m.name && isFinite(+m.max)) caps[m.name] = clamp(+m.max, 0, 1); }
  else if (list && typeof list === 'object') for (const k in list) { const m = list[k]; const v = typeof m === 'number' ? m : m && m.max; if (isFinite(+v)) caps[k] = clamp(+v, 0, 1); }
  return caps;
}

const defaultIO = {
  json: (url) => fetch(url).then((r) => { if (!r.ok) throw new Error(r.status + ' ' + url); return r.json(); }),
  exists: (url) => fetch(url, { method: 'HEAD' }).then((r) => r.ok).catch(() => false),
  gltf: (url) => new GLTFLoader().loadAsync(url),
  image: (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('missing ' + src)); i.src = src; }),
};

export function createAvatar(canvas, { packUrl = './pack3d/rig/', still: stillUrl = './pack/stage.jpg', io: ioOver = {}, makeRenderer = null, autoStart = true, strict = false } = {}) {
  // strict: if 3D cannot run, do not draw the still frame; hand the canvas back clean and fail, so the page can try another player
  const io = { ...defaultIO, ...ioOver };
  const reduced = !!(G.matchMedia && G.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const calm = reduced ? 0.35 : 1;
  let mode = 'loading', failure = '';                              // loading | 3d | still
  let renderer = null, scene = null, camera = null, info = null, source = '';
  let L = { ...DEFAULT_LIMITS }, caps = {}, idleGain = 1;

  try {
    renderer = makeRenderer ? makeRenderer(canvas) : new THREE.WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    if (renderer.outputColorSpace !== undefined) renderer.outputColorSpace = THREE.SRGBColorSpace;      // textures are sRGB photos; show them as they are
    if ('toneMapping' in renderer) renderer.toneMapping = THREE.NoToneMapping;
  } catch (err) { renderer = null; failure = 'WebGL: ' + (err && err.message || err); }

  // ---- the rig found in the glTF ------------------------------------------------------------------------------------------------
  const J = {};                                                    // joints: chest neck head eyeL eyeR
  const morphMeshes = []; let morphIndex = {}, missingMorphs = [], missingNodes = [];
  const axis = { up: new THREE.Vector3(0, 1, 0), right: new THREE.Vector3(1, 0, 0), fwd: new THREE.Vector3(0, 0, 1) };
  const cam0 = { pos: new THREE.Vector3(), quat: new THREE.Quaternion(), target: new THREE.Vector3(), dist: 1 };
  let cm = 0.01, frameW = 1920, frameH = 1080, shownRect = null, leanArm = 0.5;
  const gaze0 = { dir: new THREE.Vector3(0, 0, 1), yaw: 0, down: 0 }, qH = new THREE.Quaternion();     // the line from her eyes to the viewer in the real frame
  const yawOf = (v) => Math.atan2(v.dot(axis.right), v.dot(axis.fwd)) / RAD, downOf = (v) => -Math.asin(clamp(v.dot(axis.up), -1, 1)) / RAD;
  const q1 = new THREE.Quaternion(), q2 = new THREE.Quaternion(), q3 = new THREE.Quaternion(), qD = new THREE.Quaternion(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3();
  const weights = Object.fromEntries(MORPH_NAMES.map((n) => [n, 0]));
  const angles = { chest: [0, 0, 0], neck: [0, 0, 0], head: [0, 0, 0], total: [0, 0, 0], eye: [0, 0], cam: [0, 0] };

  function findNode(root, name) {
    let exact = null, loose = null; const want = name.toLowerCase();
    root.traverse((o) => {
      if (!o.name) return; const n = o.name.toLowerCase();
      if (o.name === name) { if (!exact || (o.isBone && !exact.isBone)) exact = o; }
      else if (n === want || n.replace(/[^a-z]/g, '') === want || n.startsWith(want + '_') || n.startsWith(want + '.') || n.startsWith(want + '0')) { if (!loose || (o.isBone && !loose.isBone)) loose = o; }
    });
    return exact || loose;
  }
  function joint(obj) {
    if (!obj) return null;
    obj.updateWorldMatrix(true, false);
    const W = obj.getWorldQuaternion(new THREE.Quaternion()), PW = new THREE.Quaternion(), ps = new THREE.Vector3(1, 1, 1);
    if (obj.parent) { obj.parent.getWorldQuaternion(PW); obj.parent.getWorldScale(ps); }
    return { obj, rest: obj.quaternion.clone(), restPos: obj.position.clone(), W, Wi: W.clone().invert(), PWi: PW.invert(), ps: ps.x || 1, world: obj.getWorldPosition(new THREE.Vector3()) };
  }
  // turn a joint by yaw / pitch / roll (degrees) about the WORLD axes of the scene (up, screen right, toward the camera),
  // whatever local axes the bone was exported with:  local = rest * (W^-1 * D * W)
  function turn(j, yaw, pitch, roll) {
    if (!j) return;
    q1.setFromAxisAngle(axis.up, yaw * RAD); q2.setFromAxisAngle(axis.right, pitch * RAD); q3.setFromAxisAngle(axis.fwd, -roll * RAD);
    qD.copy(q1).multiply(q2).multiply(q3);
    q1.copy(j.Wi).multiply(qD).multiply(j.W);
    j.obj.quaternion.copy(j.rest).multiply(q1);
  }
  function shift(j, world) {                                       // move a joint by a world-space offset
    if (!j) return; v2.copy(world).applyQuaternion(j.PWi).divideScalar(j.ps); j.obj.position.copy(j.restPos).add(v2);
  }

  function unlit(root) {                                           // every material becomes unlit: the photo's own light, never re-lit
    const maxAniso = renderer && renderer.capabilities && renderer.capabilities.getMaxAnisotropy ? renderer.capabilities.getMaxAnisotropy() : 1;
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.frustumCulled = false;                                     // morphs and bones move vertices outside the stored bounds
      const conv = (m) => {
        const map = m.map || m.emissiveMap || null;
        if (map) { map.colorSpace = THREE.SRGBColorSpace; map.anisotropy = Math.min(8, maxAniso); }
        if (m.isMeshBasicMaterial) { m.toneMapped = false; return m; }
        const b = new THREE.MeshBasicMaterial({ name: m.name, map, color: map ? (m.map ? m.color : 0xffffff) : (m.emissive && m.emissive.getHex() ? m.emissive : m.color),
          transparent: m.transparent, opacity: m.opacity, alphaTest: m.alphaTest, side: m.side, depthWrite: m.depthWrite, depthTest: m.depthTest, vertexColors: m.vertexColors, alphaMap: m.alphaMap || null });
        b.toneMapped = false; if (b.alphaTest > 0) b.alphaToCoverage = true;       // cut-out edges (hair, outline) smoothed by the antialiasing samples
        return b;
      };
      o.material = Array.isArray(o.material) ? o.material.map(conv) : conv(o.material);
      if (o.morphTargetDictionary && o.morphTargetInfluences) morphMeshes.push(o);
    });
  }

  function setupCamera(gltf) {
    const zUp = !!info && (/^z/i.test(String(info.up || '')) || /blender/i.test(String(info.space || info.coords || '')));
    const c = (info && info.camera) || {}, gc = gltf.cameras && gltf.cameras[0];
    const fr = (info && (info.frame || info.frameSize || info.resolution)) || (c.frame) || null;
    if (Array.isArray(fr)) { frameW = +fr[0] || frameW; frameH = +fr[1] || frameH; }
    else if (fr && fr.width) { frameW = +fr.width; frameH = +fr.height; }
    const aspect = frameW / frameH;
    let fov = +(c.fovY ?? c.fov_y ?? c.vfov ?? c.fov ?? NaN);
    const fx = +(c.fovX ?? c.fov_x ?? c.hfov ?? NaN);
    if (!isFinite(fov) && isFinite(fx)) fov = 2 * Math.atan(Math.tan((fx < 3.2 ? fx / RAD : fx) * RAD / 2) / aspect) / RAD;
    if (isFinite(fov) && fov < 3.2 && fov > 0) fov = fov / RAD;    // given in radians
    if (isFinite(fov) && /^(x|h)/i.test(String(c.fovAxis || c.sensorFit || ''))) fov = 2 * Math.atan(Math.tan(fov * RAD / 2) / aspect) / RAD;
    if (!isFinite(fov)) fov = gc && gc.isPerspectiveCamera ? gc.fov : 40;
    camera = new THREE.PerspectiveCamera(fov, aspect, +c.near || (gc && gc.near) || 0.05, +c.far || (gc && gc.far) || 100);
    const pos = vec(c.position ?? c.location ?? c.pos, zUp), tgt = vec(c.target ?? c.lookAt ?? c.look_at, zUp);
    const headPos = (J.head || J.neck || J.chest) ? (J.head || J.neck || J.chest).world.clone() : new THREE.Vector3();
    if (pos) {
      camera.position.copy(pos);
      const qa = c.quaternion;                                     // [x, y, z, w] in glTF axes, if the exporter gave one
      if (Array.isArray(qa) && qa.length === 4 && !zUp) camera.quaternion.set(qa[0], qa[1], qa[2], qa[3]).normalize();
      else camera.lookAt(tgt || headPos);
    } else if (gc) { gc.updateWorldMatrix(true, false); gc.getWorldPosition(camera.position); gc.getWorldQuaternion(camera.quaternion); }
    else { camera.position.copy(headPos).add(new THREE.Vector3(0, 0, 0.82)); camera.lookAt(headPos); }
    camera.updateMatrixWorld(true);
    cam0.pos.copy(camera.position); cam0.quat.copy(camera.quaternion);
    cam0.target.copy(tgt || headPos); cam0.dist = Math.max(1e-4, cam0.pos.distanceTo(headPos));
    // the axes she turns about: up is the world's up, forward is from her head toward the camera (kept level), right completes them
    axis.fwd.copy(cam0.pos).sub(headPos); axis.fwd.y = 0; if (axis.fwd.lengthSq() < 1e-8) axis.fwd.set(0, 0, 1); axis.fwd.normalize();
    axis.up.set(0, 1, 0); axis.right.crossVectors(axis.up, axis.fwd).normalize();
    const sh = info && (info.shown || info.crop || info.view);     // the part of the real frame the page shows: [x, y, w, h] in frame pixels
    shownRect = Array.isArray(sh) && sh.length === 4 ? sh.map(Number) : [0, 0, frameW, Math.min(frameH, frameW / 2)];
  }

  // the canvas shows a window of the real frame; the camera keeps the real frame's full field of view and looks through that window
  let bufW = 0, bufH = 0;
  function fit() {
    if (!renderer || !camera) return;
    const b = canvas.getBoundingClientRect ? canvas.getBoundingClientRect() : null, dpr = Math.min(2, G.devicePixelRatio || 1);
    let w = b && b.width ? Math.round(b.width * dpr) : canvas.width, h = b && b.height ? Math.round(b.height * dpr) : canvas.height;
    w = clamp(w || 1920, 16, 4096); h = clamp(h || 960, 16, 4096);
    if (w === bufW && h === bufH) return;
    bufW = w; bufH = h; renderer.setSize(w, h, false);
    let [sx, sy, sw, shh] = shownRect; const want = w / h;
    if (sw / shh > want) { const nw = shh * want; sx += (sw - nw) / 2; sw = nw; }            // narrower screen: keep the height, centre on her
    else if (sw / shh < want) { const nh = sw / want; shh = nh; }                            // wider screen: keep the top edge
    camera.setViewOffset(frameW, frameH, sx, sy, sw, shh); camera.updateProjectionMatrix();
  }

  // ---- state of the performance ------------------------------------------------------------------------------------------------
  let shown = null, line = null, mood = 'smile', t = 0, last = 0, forced = {}, frames = 0, fps = 60, cpu = 0, rafId = 0, running = false;
  let open = 0, openV = 0; const lip = [0, 0, 0, 0], lipV = [0, 0, 0, 0], lipWant = [0, 0, 0, 0]; let artic = 0;
  let blink = 0, blinkT = 1.8, blinkPhase = -1, blinkAgain = false;
  let energy = 0, prevLoud = 0, brow = 0, smile = 0.35, nod = 0, nodVel = 0, spoke = -10, loudFast = 0, loudSlow = 0, quiet = 0;

  // where the visitor is: pointer position (or the tilt of a phone), -1..1 across the picture
  const ptr = { x: 0, y: 0, at: -100, on: false, movedAt: -100 }, tilt = { x: 0, y: 0, bx: null, by: null, on: false }, camE = { x: 0, y: 0 };
  if (renderer && G.addEventListener) {
    const where = (e) => {
      const b = canvas.getBoundingClientRect(); if (!b.width) return;
      const x = clamp((e.clientX - (b.left + b.width / 2)) / (b.width / 2), -1.4, 1.4), y = clamp((e.clientY - (b.top + b.height * 0.36)) / (b.height / 2), -1.4, 1.4);
      if (Math.hypot(x - ptr.x, y - ptr.y) > 0.01) ptr.movedAt = t;
      ptr.x = x; ptr.y = y; ptr.at = t; ptr.on = true;
    };
    G.addEventListener('pointermove', where, { passive: true }); G.addEventListener('pointerdown', where, { passive: true });
    if (G.document) G.document.documentElement.addEventListener('pointerleave', () => { ptr.on = false; });
    G.addEventListener('blur', () => { ptr.on = false; });
    const onTilt = (e) => {
      if (e.gamma == null || e.beta == null) return;
      if (tilt.bx == null) { tilt.bx = e.gamma; tilt.by = e.beta; }
      tilt.bx += (e.gamma - tilt.bx) * 0.004; tilt.by += (e.beta - tilt.by) * 0.004;
      tilt.x = clamp((e.gamma - tilt.bx) / 14, -1, 1); tilt.y = clamp((e.beta - tilt.by) / 14, -1, 1); tilt.on = true;
    };
    const DO = G.DeviceOrientationEvent;
    if (DO && !reduced) {
      if (typeof DO.requestPermission === 'function') G.addEventListener('pointerdown', () => { DO.requestPermission().then((s) => { if (s === 'granted') G.addEventListener('deviceorientation', onTilt, { passive: true }); }).catch(() => {}); }, { once: true });
      else G.addEventListener('deviceorientation', onTilt, { passive: true });
    }
  }

  // attention: where she looks. Eyes jump first, the head follows a moment later. She never looks up: y is 0 (level) or below.
  const att = { x: 0, y: 0, until: 0, seenX: 0, seenY: 0, due: -1, next: rnd(5, 9), rest: 0 };
  const eye = { x: 0, y: 0, vx: 0, vy: 0 }, head = { x: 0, y: 0, vx: 0, vy: 0, tx: 0, ty: 0, at: 0 };
  const sacc = { x: 0, y: 0, next: rnd(0.6, 1.6) };                // small jumps of the eyes while they rest on the viewer
  function look(x, y, hold_) {
    x = clamp(x, -1, 1); y = clamp(y, 0, 1);
    const far = Math.hypot(x - att.x, y - att.y);
    att.x = x; att.y = y; att.until = t + hold_;
    head.at = t + rnd(0.07, 0.16);
    if (far > 0.55 && blinkPhase < 0 && Math.random() < 0.45) blinkT = 0;       // people often blink on a big change of gaze
  }
  function attend(dt) {
    if (line) {                                                    // she talks to the visitor: eyes on the camera
      if (att.x || att.y) { if (att.rest <= 0) att.rest = t + rnd(0.1, 0.25); if (t >= att.rest) { look(0, 0, 0); att.rest = 0; } }
      att.due = -1; att.next = t + rnd(3, 6);
    } else {
      const fresh = ptr.on && t - ptr.movedAt < 0.25, moved = Math.hypot(ptr.x - att.seenX, ptr.y - att.seenY);
      if (fresh && moved > 0.22 && att.due < 0 && t - spoke > 0.5) att.due = t + rnd(0.2, 0.42);
      if (att.due >= 0 && t >= att.due) { att.due = -1; if (ptr.on) { att.seenX = ptr.x; att.seenY = ptr.y; look(ptr.x * 0.9, ptr.y * 0.8, rnd(2.2, 4.5)); att.next = t + rnd(6, 11); } }
      if ((att.x || att.y) && t > att.until && att.due < 0) { look(0, 0, 0); att.seenX = att.seenY = 9; }
      if (t > att.next && !att.x && !att.y && att.due < 0) { look(rnd(0.35, 0.8) * (Math.random() < 0.6 ? -1 : 1), rnd(0, 0.45), rnd(0.7, 1.9)); att.next = t + rnd(6, 13); }
    }
    if (t >= head.at) { head.tx = att.x; head.ty = att.y; }
    const spring = (s, tx, ty, w, z) => { s.vx += (w * w * (tx - s.x) - 2 * z * w * s.vx) * dt; s.x += s.vx * dt; s.vy += (w * w * (ty - s.y) - 2 * z * w * s.vy) * dt; s.y += s.vy * dt; };
    // saccades: every second or so the eyes hop a fraction of a degree, sideways mostly, level or down
    if (t > sacc.next) { sacc.next = t + rnd(0.5, 2.2); const big = Math.random() < 0.25; sacc.x = rnd(-1, 1) * (big ? 0.07 : 0.035); sacc.y = rnd(0, 1) * (big ? 0.06 : 0.03); }
    spring(eye, att.x + sacc.x * calm, att.y + sacc.y * calm, 42, 0.9);
    spring(head, head.tx, head.ty, 7.2, 0.6);
  }

  // posture: how she sits; she drifts between a few resting postures, the head goes first, the chest follows
  const PK = ['lean', 'sway', 'twist', 'yaw', 'pitch', 'roll', 'shrug'];
  const post = { name: 'upright', want: { ...POSTURES.upright }, headAt: 0, chestAt: 0, next: rnd(8, 14), auto: true,
    tgt: Object.fromEntries(PK.map((k) => [k, POSTURES.upright[k]])), val: Object.fromEntries(PK.map((k) => [k, 0])), vel: Object.fromEntries(PK.map((k) => [k, 0])) };
  function setPosture(name, byHerself = false) {
    const p = POSTURES[name]; if (!p) return false;
    post.name = name;
    post.want = { lean: p.lean + rnd(-0.35, 0.35), sway: p.sway + rnd(-0.3, 0.3), twist: p.twist + rnd(-0.5, 0.5), yaw: p.yaw + rnd(-0.7, 0.7), pitch: p.pitch + rnd(-0.5, 0.5), roll: p.roll + rnd(-0.6, 0.6), shrug: p.shrug };
    post.headAt = t + rnd(0.1, 0.2); post.chestAt = t + rnd(0.28, 0.45); post.next = t + rnd(8, 20);
    if (byHerself && !line && !att.x && !att.y && Math.random() < 0.6) { look(clamp((post.want.yaw - post.val.yaw) * 0.16 + rnd(-0.15, 0.15), -0.7, 0.7), rnd(0, 0.3), rnd(0.5, 1.0)); att.next = t + rnd(5, 10); }
    return true;
  }
  function settle(dt) {
    if (post.auto && !reduced && !line && t > post.next && t - spoke > 1.5) { const names = Object.keys(POSTURES).filter((n) => n !== post.name); setPosture(names[Math.floor(Math.random() * names.length)], true); }
    if (t >= post.headAt) for (const k of ['yaw', 'pitch', 'roll']) post.tgt[k] = post.want[k];
    if (t >= post.chestAt) for (const k of ['lean', 'sway', 'twist', 'shrug']) post.tgt[k] = post.want[k];
    for (const k of PK) {
      const w = k === 'lean' ? 2.3 : k === 'sway' ? 2.0 : k === 'twist' ? 2.6 : k === 'shrug' ? 1.8 : k === 'roll' ? 3.0 : k === 'yaw' ? 3.5 : 3.2, z = k === 'lean' || k === 'sway' ? 0.85 : 0.72;
      post.vel[k] += (w * w * (post.tgt[k] - post.val[k]) - 2 * z * w * post.vel[k]) * dt; post.val[k] += post.vel[k] * dt;
    }
  }

  let acts = [], nextFidget = rnd(12, 22);
  function gesture(name, strength = 1) {
    const g = GESTURES[name]; if (!g) return false;
    const k = clamp(+strength || 0, 0, 1.5) * (reduced ? 0.3 : 1); if (k <= 0) return false;
    acts = acts.filter((a) => a.name !== name || t - a.t0 > 0.5 * GESTURES[a.name].dur);
    acts.push({ name, t0: t, k, d: Math.random() < 0.5 ? 1 : -1 });
    if (g.look && !line) { const a = acts[acts.length - 1]; look(g.look[0] * a.d, g.look[1], g.look[2]); att.next = t + rnd(5, 9); }
    if (name === 'laugh' || name === 'shrug') { if (blinkPhase < 0) blinkT = Math.min(blinkT, 0.25); }
    return true;
  }
  function act() {
    const o = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, twist: 0, shL: 0, shR: 0, brow: 0, smile: 0, squint: 0 };
    acts = acts.filter((a) => t - a.t0 < GESTURES[a.name].dur);
    for (const a of acts) {
      const g = GESTURES[a.name], s = t - a.t0, part = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, twist: 0, shL: 0, shR: 0, brow: 0, smile: 0, squint: 0 };
      g.f(part, s, s - 0.08, s - 0.14, a.k, a.d);
      const out = 1 - sm((s - (g.dur - 0.35)) / 0.35);
      for (const k in o) o[k] += part[k] * out;
    }
    return o;
  }

  // ---- loading ---------------------------------------------------------------------------------------------------------------------
  let stillCtx = null, stillImg = null;
  async function goStill(why) {                                    // the real frame, untouched and unmoving
    failure = failure || String(why && why.message || why || '');
    if (strict) {
      mode = 'failed'; running = false; if (rafId && G.cancelAnimationFrame) G.cancelAnimationFrame(rafId);
      try { if (renderer) { renderer.dispose && renderer.dispose(); renderer.forceContextLoss && renderer.forceContextLoss(); } } catch {}
      if (renderer && canvas.cloneNode && canvas.replaceWith) canvas.replaceWith(canvas.cloneNode());     // a canvas once used for WebGL is of no use to a 2D player
      renderer = null; throw new Error('3D stage not available: ' + failure);
    }
    if (failure) console.warn('Mallory: the 3D stage is not available (' + failure + '). Showing the still real frame.');
    mode = 'still'; running = false; if (rafId && G.cancelAnimationFrame) G.cancelAnimationFrame(rafId);
    try { if (renderer && renderer.dispose) renderer.dispose(); } catch {}
    renderer = null;
    try {
      stillImg = await io.image(stillUrl);
      stillCtx = canvas.getContext && canvas.getContext('2d');
      if (!stillCtx && canvas.cloneNode) { const c2 = canvas.cloneNode(); canvas.replaceWith(c2); canvas = c2; stillCtx = c2.getContext('2d'); }   // a canvas once used for WebGL cannot draw flat pictures
      if (stillCtx) { const w = canvas.width, h = canvas.height, sw = stillImg.naturalWidth || stillImg.width, sh = Math.min(stillImg.naturalHeight || stillImg.height, sw * h / w); stillCtx.drawImage(stillImg, 0, 0, sw, sh, 0, 0, w, h); }
    } catch (err) { console.warn('Mallory: the still frame could not be shown either.', err); }
  }

  const ready = (async () => {
    if (!renderer) return goStill(failure);
    try {
      // the real head first; the stand-in (tests only) if the real one is not there
      let glbUrl = packUrl + 'mallory.glb', infoUrl = packUrl + 'head3d.json'; source = 'mallory.glb';
      if (!(await io.exists(glbUrl))) {
        if (await io.exists(packUrl + 'standin.glb')) { glbUrl = packUrl + 'standin.glb'; infoUrl = packUrl + 'standin-head3d.json'; source = 'standin.glb'; }
        else throw new Error('pack3d/mallory.glb is missing');
      }
      const [gltf, inf] = await Promise.all([io.gltf(glbUrl), io.json(infoUrl).catch(() => null)]);
      info = inf; L = readLimits(info); caps = morphCaps(info);
      if (info && info.idle && isFinite(+info.idle.gain)) idleGain = clamp(+info.idle.gain, 0, 2);
      scene = new THREE.Scene(); scene.background = new THREE.Color(0x2a1c33);
      const root = gltf.scene || (gltf.scenes && gltf.scenes[0]); if (!root) throw new Error('the glTF file has no scene');
      scene.add(root); scene.updateMatrixWorld(true);
      unlit(root);
      for (const [key, name] of [['chest', 'Chest'], ['neck', 'Neck'], ['head', 'Head'], ['eyeL', 'EyeL'], ['eyeR', 'EyeR']]) { J[key] = joint(findNode(root, name)); if (!J[key]) missingNodes.push(name); }
      if (!J.head) throw new Error('the glTF file has no Head node');
      // morph targets, by name, on whichever meshes carry them
      morphIndex = {};
      for (const m of morphMeshes) for (const name in m.morphTargetDictionary) { const key = MORPH_NAMES.find((n) => n.toLowerCase() === name.toLowerCase()); if (key) (morphIndex[key] = morphIndex[key] || []).push([m, m.morphTargetDictionary[name]]); }
      missingMorphs = MORPH_NAMES.filter((n) => !morphIndex[n]);
      // one centimetre of her, in scene units: her pupils are about 6.3 cm apart
      const unit = info && +(info.unitsPerCm || info.cm || 0);
      if (unit > 0) cm = unit; else if (J.eyeL && J.eyeR) cm = clamp(J.eyeL.world.distanceTo(J.eyeR.world) / 6.3, 1e-5, 1e3); else if (info && +info.unitsPerMeter > 0) cm = +info.unitsPerMeter / 100;
      leanArm = J.chest ? Math.max(25 * cm, J.chest.world.distanceTo(J.head.world)) : 50 * cm;     // lever from the chest pivot to the head
      setupCamera(gltf);
      { const e = J.eyeL && J.eyeR ? J.eyeL.world.clone().add(J.eyeR.world).multiplyScalar(0.5) : (J.eyeL || J.eyeR || J.head).world;
        gaze0.dir.copy(cam0.pos).sub(e).normalize(); gaze0.yaw = yawOf(gaze0.dir); gaze0.down = downOf(gaze0.dir); }
      fit();
      if (G.ResizeObserver && canvas instanceof G.Element) new G.ResizeObserver(fit).observe(canvas); else if (G.addEventListener) G.addEventListener('resize', fit);
      if (G.document) G.document.addEventListener('visibilitychange', () => { if (G.document.hidden) stop(); else start(); });
      if (canvas.addEventListener) {
        canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); stop(); });
        canvas.addEventListener('webglcontextrestored', () => { bufW = 0; fit(); start(); });
      }
      mode = '3d';
      step(0); if (autoStart) start();
    } catch (err) { await goStill(err); }
  })();

  function start() { if (running || mode !== '3d' || !G.requestAnimationFrame) return; if (G.document && G.document.hidden) return; running = true; last = 0; rafId = G.requestAnimationFrame(frame); }
  function stop() { running = false; if (rafId && G.cancelAnimationFrame) G.cancelAnimationFrame(rafId); rafId = 0; }   // nothing is drawn while the tab is hidden
  function frame(now) {
    if (!running) return;
    const raw = (now - last) / 1000 || 0.016; if (last && raw < 0.5) fps += (1 / Math.max(raw, 0.001) - fps) * 0.05;
    last = now; step(Math.min(0.05, raw));
    rafId = G.requestAnimationFrame(frame);
  }

  const setMorph = (name, w) => {
    w = clamp(w, 0, caps[name] ?? 1); weights[name] = w;
    const list = morphIndex[name]; if (list) for (const [m, i] of list) m.morphTargetInfluences[i] = w;
  };

  /** one frame: advance her by dt seconds, pose bones and morph targets, draw */
  function step(dt) {
    if (mode !== '3d') return;
    const t0 = G.performance ? G.performance.now() : 0;
    t += dt; frames++;
    // ---- voice: loudness now, and the lip shape of the sound being said
    const lt = line ? line.clock() : 0, loud = line ? mouthAt(line.env, lt) : 0;
    const shape = line ? shapeAt(line.keys, lt, lipWant) : (lipWant[0] = 1, lipWant[1] = lipWant[2] = lipWant[3] = 0, lipWant);
    // jaw: follows the loudness, shaped by the sound (wide for "ah", small for "oo", shut for m b p); a springy follower, so lips neither snap nor lag
    const target = Math.min(1, loud * (mood === 'soft' ? 0.66 : 0.8) * (0.3 + 0.7 * shape[0]) * (1 - 0.9 * shape[3]));
    const w = target > open ? 38 : 26;
    openV += (w * w * (target - open) - 2 * w * openV) * dt; open = clamp(open + openV * dt, 0, 1);
    artic += ((line && loud > 0.04 ? 1 : 0) - artic) * Math.min(1, dt * 14);            // lip shapes only while there is voice
    for (let i = 1; i < 4; i++) { const want = shape[i] * artic * (i === 3 ? 1 : clamp(0.35 + loud, 0, 1)), ww = i === 3 ? 40 : 24; lipV[i] += (ww * ww * (want - lip[i]) - 2 * ww * lipV[i]) * dt; lip[i] = clamp(lip[i] + lipV[i] * dt, 0, 1); }
    const sp = line && line.speech ? line.speech.at(lt, mood, line.sp || (line.sp = [0, 0, 0, 0])) : null;   // her measured mouth (app/speech-shape.js) replaces the loudness guess
    if (sp) { open = sp[0]; lip[1] = sp[1]; lip[2] = sp[2]; lip[3] = sp[3]; openV = lipV[1] = lipV[2] = lipV[3] = 0; }

    energy += ((line ? 1 : 0) - energy) * Math.min(1, dt * 2.5);
    loudFast += (loud - loudFast) * Math.min(1, dt * 11); loudSlow += (loud - loudSlow) * Math.min(1, dt * 1.7);
    const rise = loud - prevLoud; prevLoud = loud;
    if (rise > 0.16 && loud > 0.55) { brow = Math.min(1, brow + 0.55); nodVel += 26; }       // a stressed syllable lifts the brows and starts a small nod
    if (line) { if (loud < 0.08) quiet += dt; else { if (quiet > 0.28 && !acts.length && Math.random() < 0.4) gesture(['tilt', 'lean_in', 'perk_up', 'nod'][Math.floor(Math.random() * 4)], rnd(0.3, 0.6)); quiet = 0; } }
    brow = Math.max(0, brow - dt * 2.4);
    nodVel += (-90 * nod - 11 * nodVel) * dt; nod += nodVel * dt;
    // smile: always there, deeper while she talks happily, and it lingers after a line
    const wantSmile = (line ? (mood === 'soft' ? 0.45 : 0.75) : 0.4) + 0.14 * wander(t, 0.23, 0.11, 0.37);
    smile += (wantSmile - smile) * Math.min(1, dt * 1.6);
    // blink: every 2-6 s, sometimes twice in a row; 70 ms down, 50 ms shut, 130 ms up
    blinkT -= dt;
    if (blinkT <= 0 && blinkPhase < 0) { blinkPhase = 0; blinkAgain = Math.random() < 0.18; blinkT = 2 + Math.random() * 4; }
    if (blinkPhase >= 0) {
      blinkPhase += dt;
      blink = blinkPhase < 0.07 ? blinkPhase / 0.07 : blinkPhase < 0.12 ? 1 : Math.max(0, 1 - (blinkPhase - 0.12) / 0.13);
      if (blinkPhase > 0.25) { blinkPhase = blinkAgain ? 0 : -1; blinkAgain = false; blink = 0; }
    }

    attend(dt); settle(dt);
    if (!line && !reduced && t > nextFidget) { nextFidget = t + rnd(14, 30); if (!acts.length) gesture(['tilt', 'nod', 'perk_up'][Math.floor(Math.random() * 3)], rnd(0.25, 0.5)); }
    const g = act();
    const near = tilt.on ? tilt : (ptr.on && t - ptr.at < 8 ? ptr : null), ease = 1 - Math.exp(-dt / (near ? 0.28 : 0.9));
    camE.x += ((near && !reduced ? clamp(near.x, -1, 1) : 0) - camE.x) * ease; camE.y += ((near && !reduced ? clamp(near.y, -1, 1) : 0) - camE.y) * ease;

    const breath = Math.sin(t * 1.45) + 0.18 * Math.sin(t * 2.9 + 0.6), voice = energy * calm, pv = post.val, id = idleGain * calm, turnOn = reduced ? 0 : 1;
    const base = {
      x: 0, y: 0, rot: 0, zoom: 0,                                  // kept for the director's old pose keys; a 3D head has no use for them
      breath: breath * calm, blink: Math.max(blink * blink * (3 - 2 * blink), clamp(g.squint, 0, 0.5)), smile: clamp(smile + g.smile, 0, 1), brow: clamp(brow * calm + g.brow, 0, 1),
      camX: camE.x + 0.12 * wander(t + 5, 0.21, 0.34, 0.13) * calm, camY: camE.y * 0.6 + 0.06 * wander(t + 11, 0.17, 0.29, 0.4) * calm,     // -1..1 of the allowed camera travel
      yaw: head.x * turnOn, pitch: head.y * turnOn,
      // bones: posture + gesture + voice + a slow drift that never repeats
      headYaw: (pv.yaw + wander(t + 13, 0.23, 0.39, 0.61) * 1.1) * id + g.yaw + wander(t + 1, 1.9, 3.1, 1.3) * 2.0 * loudSlow * voice,
      headPitch: (pv.pitch + wander(t + 21, 0.2, 0.33, 0.57) * 0.8) * id + g.pitch + (nod * 0.75 - (loudFast - loudSlow) * 2.6 + wander(t + 8, 2.3, 1.1, 3.7) * 0.9 * loudSlow) * voice,
      headRoll: (pv.roll + wander(t + 17, 0.17, 0.29, 0.43) * 1.0) * id + g.roll + wander(t + 5, 1.3, 2.3, 0.7) * 1.5 * loudSlow * voice,
      lean: (pv.lean + wander(t + 31, 0.11, 0.19, 0.31) * 0.45) * id + g.lean + 0.9 * loudSlow * voice,
      sway: (pv.sway + wander(t + 37, 0.13, 0.22, 0.35) * 0.4) * id + g.sway + wander(t + 2, 0.9, 1.5, 0.6) * 0.3 * loudSlow * voice,
      twist: (pv.twist + wander(t + 41, 0.1, 0.24, 0.37) * 0.5) * id + g.twist,
      shrugL: pv.shrug * calm + g.shL + 0.05 * loudFast * voice, shrugR: pv.shrug * 0.8 * calm + g.shR + 0.04 * loudFast * voice,
      jaw: open, round: lip[1], wide: lip[2], close: lip[3],
      gazeX: 0, gazeY: 0,
    };
    const pose = forced.rest ? { ...REST, ...forced } : { ...base, ...forced };
    if (forced.shrug != null) pose.shrugL = pose.shrugR = forced.shrug;

    // ---- bones, inside the limits of head3d.json
    const yaw = clamp(pose.yaw * 9 + pose.headYaw, -L.headYaw, L.headYaw), pitch = clamp(pose.pitch * 6 + pose.headPitch, -L.headPitch, L.headPitch), roll = clamp(pose.rot / RAD + pose.headRoll, -L.headRoll, L.headRoll);
    const lean = clamp(pose.lean, -L.lean, L.lean), sway = clamp(pose.sway, -L.sway, L.sway), twist = clamp(pose.twist, -L.twist, L.twist);
    const shL = clamp(pose.shrugL, -0.3, L.shrug), shR = clamp(pose.shrugR, -0.3, L.shrug);
    pose.bones = { headYaw: yaw, headPitch: pitch, headRoll: roll, lean, sway, twist, shrugL: shL, shrugR: shR };
    // chest: leans and sways about its own pivot (centimetres at the head become a small angle), twists, and takes a little of the head's turn
    const cT = L.chestTurn, leanDeg = lean * cm / leanArm / RAD, swayDeg = sway * cm / leanArm / RAD;
    const cy = clamp(twist + yaw * SHARE.yaw[0], -cT, cT), cp = clamp(leanDeg + pitch * SHARE.pitch[0] - 0.12 * pose.breath, -cT, cT), cr = clamp(swayDeg + roll * SHARE.roll[0], -cT, cT);
    turn(J.chest, cy, cp, cr);
    // breathing: the chest rises a millimetre or two and comes forward; shrug and laughter lift it a little more
    v1.copy(axis.up).multiplyScalar((0.11 * pose.breath + 0.35 * (shL + shR) / 2) * cm).addScaledVector(axis.fwd, 0.05 * pose.breath * cm);
    shift(J.chest, v1);
    // the head may tip back only as far as the eyeballs can turn down to keep her gaze level
    const pitchUse = Math.max(pitch, (-0.85 * L.eyePitch - cp) / (SHARE.pitch[1] + SHARE.pitch[2]));
    const ny = yaw * SHARE.yaw[1], np = pitchUse * SHARE.pitch[1], nr = roll * SHARE.roll[1], hy = yaw * SHARE.yaw[2], hp = pitchUse * SHARE.pitch[2], hr = roll * SHARE.roll[2];
    if (J.neck) { turn(J.neck, ny, np, nr); turn(J.head, hy, hp, hr); } else turn(J.head, ny + hy, np + hp, nr + hr);
    const totYaw = cy + ny + hy, totPitch = cp + np + hp;           // how far the head has really turned from the real frame
    angles.chest = [cy, cp, cr]; angles.neck = [ny, np, nr]; angles.head = [hy, hp, hr]; angles.total = [totYaw, totPitch, cr + nr + hr];

    // ---- camera: a little real movement so the room and her head show their depth
    const camMax = L.camera * cm, cx = clamp(pose.camX, -1, 1) * camMax, cyy = -clamp(pose.camY, -1, 1) * camMax * 0.6;
    camera.position.copy(cam0.pos).addScaledVector(axis.right, cx).addScaledVector(axis.up, cyy);
    v1.copy(cam0.pos).sub(cam0.target).normalize(); v2.copy(camera.position).sub(cam0.target).normalize();
    q1.setFromUnitVectors(v1, v2); camera.quaternion.copy(q1).multiply(cam0.quat);          // it stays aimed at the same point of her
    const camYaw = Math.atan2(cx, cam0.dist) / RAD, camPitch = -Math.atan2(cyy, cam0.dist) / RAD;
    angles.cam = [camYaw, camPitch];

    // ---- eyes: eyeballs turn to hold her gaze. While the head turns they turn back by the same angle, so she keeps looking at the
    //      viewer; her gaze is level or a little down, never up (pitch is positive downward).
    const gazeYaw = eye.x * (9 + 6) * turnOn, gazeDown = Math.max(0, eye.y) * (6 + 4) * turnOn;      // where she looks, from the real frame's gaze
    // the gaze wanted in the world, then expressed in the frame of the turned head (exact, so a tilted head does not lift the eyes)
    let ey = gazeYaw - totYaw + camYaw, ep = gazeDown - totPitch + camPitch;
    const eyeJ = J.eyeL || J.eyeR, exact = !!(eyeJ && eyeJ.obj.parent);
    if (exact) {
      q1.setFromAxisAngle(axis.up, (gazeYaw + camYaw) * RAD); q2.setFromAxisAngle(axis.right, (gazeDown + camPitch) * RAD);
      v1.copy(gaze0.dir).applyQuaternion(q2).applyQuaternion(q1);                                   // gaze direction in the world
      eyeJ.obj.parent.updateWorldMatrix(true, false); eyeJ.obj.parent.getWorldQuaternion(qH); qH.multiply(eyeJ.PWi);   // how far the head has really turned
      q3.copy(qH).invert(); v1.applyQuaternion(q3);
      ey = yawOf(v1) - gaze0.yaw; ep = downOf(v1) - gaze0.down;
    }
    if ('gazeX' in forced) ey = clamp(forced.gazeX, -1, 1) * L.eyeYaw;
    if ('gazeY' in forced) ep = clamp(forced.gazeY, -1, 1) * L.eyePitch;
    if (!exact) ep = Math.max(ep, -totPitch + Math.min(0, camPitch));
    ey = clamp(ey, -L.eyeYaw, L.eyeYaw); ep = clamp(ep, -L.eyePitch, L.eyePitch);
    if (exact) for (let i = 0; i < 3; i++) {                        // last check on the real direction of the eyeball: never above the line to the viewer
      q1.setFromAxisAngle(axis.up, ey * RAD); q2.setFromAxisAngle(axis.right, ep * RAD);
      v1.copy(gaze0.dir).applyQuaternion(q2).applyQuaternion(q1).applyQuaternion(qH);
      const over = (gaze0.down - downOf(v1)) - Math.max(0, -camPitch);
      if (over > 1e-6) ep = Math.min(L.eyePitch, ep + over + 0.01); else break;
    }
    turn(J.eyeL, ey, ep, 0); turn(J.eyeR, ey, ep, 0);
    angles.eye = [ey, ep]; pose.gazeX = ey / L.eyeYaw; pose.gazeY = ep / L.eyePitch;

    // ---- morph targets
    const sml = clamp(pose.smile, 0, 1), jaw = clamp(pose.jaw, 0, 1), rd = clamp(pose.round, 0, 1), wd = clamp(pose.wide, 0, 1), cl = clamp(pose.close, 0, 1), bl = clamp(pose.blink, 0, 1), br = clamp(pose.brow, 0, 1);
    setMorph('jawOpen', jaw * 0.8);
    setMorph('mouthClose', cl * 0.55);
    setMorph('mouthFunnel', rd * 0.5); setMorph('mouthPucker', rd * 0.3);
    const smileW = clamp(sml * 0.55 + wd * 0.15 - rd * 0.25, 0, 1);
    setMorph('mouthSmileLeft', smileW); setMorph('mouthSmileRight', smileW * 0.96);
    setMorph('mouthStretchLeft', wd * 0.4); setMorph('mouthStretchRight', wd * 0.4);
    setMorph('mouthUpperUpLeft', jaw * 0.35 * (1 - rd)); setMorph('mouthUpperUpRight', jaw * 0.35 * (1 - rd));
    setMorph('mouthLowerDownLeft', jaw * 0.45); setMorph('mouthLowerDownRight', jaw * 0.45);
    setMorph('eyeBlinkLeft', bl); setMorph('eyeBlinkRight', bl);
    setMorph('browInnerUp', br * 0.7); setMorph('browOuterUpLeft', br * 0.5); setMorph('browOuterUpRight', br * 0.5);
    const squint = clamp(Math.max(0, sml - 0.3) * 0.6 + clamp(g.squint, 0, 0.5) * 0.6, 0, 1);
    setMorph('cheekSquintLeft', squint); setMorph('cheekSquintRight', squint);

    shown = pose;
    renderer.render(scene, camera);
    if (G.performance) cpu += (G.performance.now() - t0 - cpu) * 0.05;
  }

  return {
    ready, mouthAt,
    get moving() { return mode === '3d' || mode === 'loading'; },
    /** '3d' when the real 3D stage is drawn, 'still' when only the still real frame could be shown */
    get mode() { return mode; },
    speak(env, clock, m = 'smile', text = '') {
      line = { env, clock, keys: visemeTrack(text, env) }; mood = m; quiet = 0; if (blinkPhase < 0 && blinkT > 0.4) blinkT = 0.12;
      line.speech = speechShape(text, env, analyseLine);
      if (post.auto && !reduced && post.name === 'relaxed_back' && Math.random() < 0.7) setPosture(Math.random() < 0.5 ? 'upright' : 'leaning_in');
    },
    stopSpeaking() { line = null; spoke = t; post.next = Math.max(post.next, t + rnd(3, 7)); },
    /** hold parts of her pose at fixed values (for checking, or to direct her); pose() with nothing releases them.
     *  face: blink smile brow (0..1), jaw round wide close (0..1), gazeX gazeY (-1..1 of the eye limits, + is screen right / down)
     *  attention: yaw pitch (-1..1) | bones: headYaw headPitch headRoll twist (degrees) | lean sway (cm) | shrugL shrugR shrug (0..1)
     *  camera: camX camY (-1..1 of the allowed travel) | rest: true puts everything not named at the pose of the real frame. */
    pose(o = {}) { forced = o || {}; },
    /** the pose of the last frame; .bones are the clamped bone values, .morphs the morph weights, .angles the real joint angles in degrees */
    get shown() { return shown && { ...shown, mouth: open, posture: post.name, morphs: { ...weights }, angles: { chest: [...angles.chest], neck: [...angles.neck], head: [...angles.head], total: [...angles.total], eye: [...angles.eye], cam: [...angles.cam] } }; },
    /** make her look at a point of the picture (-1..1 from its centre; y below 0 is treated as level: she never looks up) */
    lookAt(x, y, seconds = 2.5) { look(x, y, seconds); att.next = t + seconds + rnd(4, 8); },
    gesture,
    /** stop drawing (the page calls this on a player it gives up on) */
    stop() { stop(); },
    setPosture(name, opt = {}) { const ok = setPosture(name); if (ok) post.auto = !opt.hold; return ok; },
    get posture() { return post.name; },
    gestures: Object.keys(GESTURES), postures: Object.keys(POSTURES), bones: BONE_KEYS,
    get limits() { return { ...L }; },
    get stats() { return { fps: Math.round(fps * 10) / 10, cpuMs: Math.round(cpu * 100) / 100, frames, rig: mode === '3d', mode, source, failure, missingMorphs: [...missingMorphs], missingNodes: [...missingNodes], cm, size: [bufW, bufH] }; },
    /** for tests: the Three.js objects, and step(dt) to advance one frame by hand */
    debug: { get scene() { return scene; }, get camera() { return camera; }, get joints() { return J; }, get info() { return info; }, get running() { return running; }, step, start, stop, fit, THREE },
  };
}
