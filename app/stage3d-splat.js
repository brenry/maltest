// Mallory as a gaussian-splat head (3D route B). Same calls as app/stage3d.js: speak, stopSpeaking, mouthAt, pose, lookAt, gesture,
// setPosture, stop, shown, ready.
//
// What is drawn: about 129 000 small round gaussians, one per half pixel of her in the real 640x360 stream clip. Every colour is a
// pixel of that real clip (no generated or restored picture is used). Each gaussian has a place in space:
//   face     bound to a triangle of the 468 face landmarks tracked in the real frames, so it follows jaw, lips, lids and brows
//   eyes     just behind the lids, hidden when the lids close
//   head     hair, ears, neck: fixed to the head (depth measured on real frame 14), easing to the body below the chin
//   body     shoulders and torso
//   cavity   the inside of her mouth from the real frame where it is most open, shown only when the lips part
// They are projected by a perspective camera, sorted back to front and blended. The head turns as a solid about the neck; the
// mouth, lids and brows move by her own measured landmark shapes. Honest limits: the clip is 360p and shows her from the front within
// about 15 degrees, so this is a frontal relief that holds only inside that range (see L below), and it is as soft as the clip.
// Files: pack3d/splat/head.json, head.bin, plate.jpg (the real frame with her taken out), mic.png (the microphone, drawn in front).

const G = globalThis;
const RAD = Math.PI / 180;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rnd = (a, b) => a + Math.random() * (b - a);
const sm = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
const hold = (s, rise, until, fall) => (s <= 0 ? 0 : sm(s / rise) * (1 - sm((s - until) / fall)));
const ring = (s, hz, decay, a = 0.12) => (s <= 0 ? 0 : sm(s / a) * Math.exp(-decay * s) * Math.sin(6.2832 * hz * s));
const wander = (t, a, b, c) => (Math.sin(t * a) + Math.sin(t * b + 1.7) * 0.6 + Math.sin(t * c + 4.1) * 0.35) / 1.95;

/** Mouth opening 0..1 wanted at time t of a line: the loudness slightly ahead of the sound. */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  return Math.pow(v(a) * (1 - f) + v(a + 1) * f, 0.75);
}

const LIP_UP = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308], LIP_LOW = [78, 95, 88, 178, 87, 14, 317, 402, 318, 324, 308];
export const MORPHS = ['jawOpen', 'smile', 'round', 'blink', 'brow'];
/** what she may do. Turning is limited to what the real clip shows of her (yaw -1..+14.5, pitch -9..+11, roll -3..+13 degrees from frame 14). */
export const L = { yaw: [-6, 12], pitch: [-7, 8], roll: [-5, 9], lean: [-4, 4], sway: [-3, 3] };
export const POSTURES = {
  upright:      { lean: 0.4, sway: 0.0, yaw: 0.0, pitch: -0.4, roll: 0.0 },
  leaning_in:   { lean: 3.0, sway: -0.7, yaw: -1.0, pitch: 1.6, roll: -1.6 },
  relaxed_back: { lean: -2.6, sway: 0.9, yaw: 1.4, pitch: -1.2, roll: 1.4 },
  head_tilted:  { lean: 0.9, sway: -0.9, yaw: 2.4, pitch: 0.6, roll: 4.6 },
};
export const GESTURES = {
  nod:       { dur: 1.7, f(o, s, k, d) { o.pitch += 5.0 * k * ring(s, 2.0, 2.3); } },
  shake:     { dur: 1.8, f(o, s, k, d) { o.yaw += 5.5 * k * d * ring(s, 2.25, 1.9); } },
  tilt:      { dur: 2.3, f(o, s, k, d) { const a = hold(s, 0.42, 1.25, 0.7); o.roll += 5.0 * k * d * a; o.yaw += 1.5 * k * d * a; o.brow += 0.2 * k * a; } },
  lean_in:   { dur: 3.0, f(o, s, k, d) { const a = hold(s, 0.6, 1.9, 0.9); o.lean += 3.0 * k * a; o.pitch += 1.4 * k * a; o.brow += 0.15 * k * a; } },
  lean_back: { dur: 3.0, f(o, s, k, d) { const a = hold(s, 0.7, 1.9, 0.9); o.lean -= 2.8 * k * a; o.pitch -= 1.8 * k * a; o.roll += 1.2 * k * d * a; } },
  laugh:     { dur: 2.3, f(o, s, k, d) { const a = hold(s, 0.22, 1.2, 0.9); o.pitch += -3.0 * k * a + 1.0 * k * ring(s, 4.7, 1.5); o.roll += 1.5 * k * d * a; o.smile += 0.6 * k * a; o.blink += 0.3 * k * a; o.lift += 0.8 * k * a * Math.abs(Math.sin(14 * s)); } },
  shrug:     { dur: 1.7, f(o, s, k, d) { const a = hold(s, 0.26, 0.62, 0.6); o.lift += 1.6 * k * a; o.roll += 2.6 * k * d * a; o.brow += 0.3 * k * a; } },
  think:     { dur: 2.9, f(o, s, k, d) { const a = hold(s, 0.5, 1.9, 0.8); o.yaw += 3.2 * k * a; o.roll += 2.6 * k * d * a; o.pitch += 0.8 * k * a; } },
  perk_up:   { dur: 2.0, f(o, s, k, d) { const a = hold(s, 0.24, 0.9, 0.9); o.pitch -= 2.2 * k * a; o.lean += 1.4 * k * a; o.brow += 0.45 * k * a; o.smile += 0.2 * k * a; } },
};

// ---- the model: pure numbers, no WebGL (so it can be tested in node) ---------------------------------------------------------------
/** reads head.json + head.bin */
export function buildModel(head, bin) {
  const sec = (name, Type) => { const [off, , len] = head.layout[name]; return new Type(bin, off, len); };
  const n = head.n;
  const m = {
    n, head, cam: head.cam,
    pos: sec('pos', Float32Array), bary: sec('bary', Float32Array), tri: sec('tri', Uint16Array),
    rgb: sec('rgb', Uint8Array), rgbRef: sec('rgbRef', Uint8Array), alpha: sec('alpha', Uint8Array), whead: sec('whead', Uint8Array),
    kind: sec('kind', Uint8Array), sigma: sec('sigma', Uint8Array),
    V: Float32Array.from(head.V), tris: Uint16Array.from(head.tris), pivot: head.pivot,
    morphs: MORPHS.map((k) => Float32Array.from(head.morphs[k] || new Array(head.V.length).fill(0))),
    Vd: new Float32Array(head.V.length),
    out: new Float32Array(n * 4), col: new Uint8Array(n * 4), z: new Float32Array(n), order: new Uint32Array(n), xyz: new Float32Array(n * 3), a: new Float32Array(n),
    count: new Uint32Array(65537),
  };
  // rest lip gap, to know how far the lips are apart
  m.gap0 = Math.hypot(m.V[13 * 3] - m.V[14 * 3], m.V[13 * 3 + 1] - m.V[14 * 3 + 1], m.V[13 * 3 + 2] - m.V[14 * 3 + 2]);
  return m;
}
/** 4x4 (row-major, 12 numbers used) turning the head about the neck pivot: yaw, pitch, roll in degrees (+yaw = her face to screen right,
 *  +pitch = chin down, +roll = top of the head to screen right), then a shift in clip pixels and a scale about the pivot. */
export function headMatrix(pivot, yaw, pitch, roll, tx = 0, ty = 0, tz = 0, s = 1) {
  const cy = Math.cos(yaw * RAD), sy = Math.sin(yaw * RAD), cp = Math.cos(pitch * RAD), sp = Math.sin(pitch * RAD), cr = Math.cos(-roll * RAD), sr = Math.sin(-roll * RAD);
  // R = Rz(roll) * Ry(yaw) * Rx(pitch)
  const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy], rx = [1, 0, 0, 0, cp, -sp, 0, sp, cp], rz = [cr, -sr, 0, sr, cr, 0, 0, 0, 1];
  const mul = (a, b) => { const o = new Array(9); for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]; return o; };
  const R = mul(rz, mul(ry, rx)).map((v) => v * s);
  const [px, py, pz] = pivot;
  return [R[0], R[1], R[2], px + tx - (R[0] * px + R[1] * py + R[2] * pz),
          R[3], R[4], R[5], py + ty - (R[3] * px + R[4] * py + R[5] * pz),
          R[6], R[7], R[8], pz + tz - (R[6] * px + R[7] * py + R[8] * pz)];
}
const IDENT = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
/** Places every gaussian for one pose, sorts back to front and fills m.out (x, y, z, sigma) and m.col (rgba).
 *  p: { w: [jawOpen, smile, round, blink, brow], M: head matrix, B: body matrix, Vabs: landmarks given outright in the picture frame
 *       (for checking against a real frame; then the face ignores M), ref: use the single-frame colours } */
export function deform(m, p = {}) {
  const { n, V, Vd, pos, bary, tri, tris, kind, whead, alpha, sigma, out, col, z, order, xyz, a: A, count } = m;
  const w = p.w || [0, 0, 0, 0, 0], M = p.M || IDENT, B = p.B || IDENT, rgb = p.ref ? m.rgbRef : m.rgb;
  const abs = !!p.Vabs, FM = abs ? IDENT : M;
  if (abs) Vd.set(p.Vabs.length === Vd.length ? p.Vabs : Array.prototype.slice.call(p.Vabs, 0, Vd.length));
  else {
    Vd.set(V);
    for (let k = 0; k < m.morphs.length; k++) { const wk = w[k]; if (!wk) continue; const d = m.morphs[k]; for (let i = 0; i < Vd.length; i++) Vd[i] += wk * d[i]; }
  }
  // how far the lips are apart now (in the head's own frame the gap is the same as in the picture frame, near enough)
  const gap = Math.hypot(Vd[39] - Vd[42], Vd[40] - Vd[43], Vd[41] - Vd[44]);
  const openA = sm((gap - m.gap0 - 0.8) / 2.2);
  const blink = abs ? (p.blink || 0) : w[3];
  const eyeA = 1 - sm((blink - 0.45) / 0.4);
  // the inside of the mouth rides half-way with the lower lip (in the head frame)
  let cx = 0, cy = 0, cz = 0;
  if (!abs) { const J = m.morphs[0]; cx = 0.5 * (Vd[42] - V[42] - J[42]); cy = 0.5 * (Vd[43] - V[43] - J[43]); cz = 0.5 * (Vd[44] - V[44] - J[44]); }   // it was taken with the jaw fully open
  // a head or body that comes nearer grows: its gaussians grow with it, so no gaps open between them
  const det = (Q) => Math.cbrt(Math.abs(Q[0] * (Q[5] * Q[10] - Q[6] * Q[9]) - Q[1] * (Q[4] * Q[10] - Q[6] * Q[8]) + Q[2] * (Q[4] * Q[9] - Q[5] * Q[8])));
  const sM = det(M), sB = det(B);
  // the opening between the lips now (head frame): upper and lower inner lip line as y over x, so the inside of the mouth shows only there
  let lipU = null, lipL = null;
  if (!abs) { const line = (ids) => ids.map((i) => [Vd[i * 3], Vd[i * 3 + 1]]).sort((a, b) => a[0] - b[0]); lipU = line(LIP_UP); lipL = line(LIP_LOW); }
  const yAt = (ln, x) => { let j = 1; while (j < ln.length - 1 && ln[j][0] < x) j++; const a = ln[j - 1], b = ln[j], f = clamp((x - a[0]) / Math.max(1e-6, b[0] - a[0]), 0, 1); return a[1] + f * (b[1] - a[1]); };
  let zmin = 1e9, zmax = -1e9;
  for (let i = 0; i < n; i++) {
    const k = kind[i]; let x, y, zz, al = alpha[i] / 255;
    if (k === 2) {
      const t = tri[i] * 3, b1 = bary[i * 2], b2 = bary[i * 2 + 1], b0 = 1 - b1 - b2, i0 = tris[t] * 3, i1 = tris[t + 1] * 3, i2 = tris[t + 2] * 3;
      const X = b0 * Vd[i0] + b1 * Vd[i1] + b2 * Vd[i2], Y = b0 * Vd[i0 + 1] + b1 * Vd[i1 + 1] + b2 * Vd[i2 + 1], Z = b0 * Vd[i0 + 2] + b1 * Vd[i1 + 2] + b2 * Vd[i2 + 2];
      x = FM[0] * X + FM[1] * Y + FM[2] * Z + FM[3]; y = FM[4] * X + FM[5] * Y + FM[6] * Z + FM[7]; zz = FM[8] * X + FM[9] * Y + FM[10] * Z + FM[11];
    } else {
      let X = pos[i * 3], Y = pos[i * 3 + 1], Z = pos[i * 3 + 2];
      if (k === 0) { x = X; y = Y; zz = Z; }
      else {
        if (k === 4) { X += cx; Y += cy; Z += cz; al *= abs && p.open != null ? p.open : openA;
          if (lipU) { const x0 = lipU[0][0], x1 = lipU[lipU.length - 1][0]; al *= X < x0 || X > x1 ? 0 : sm((yAt(lipU, X) - Y) / 1.2 + 0.6) * sm((Y - yAt(lipL, X)) / 1.2 + 0.6); }
        } else if (k === 3) al *= eyeA;
        const wh = whead[i] / 255;
        x = X + wh * (M[0] * X + M[1] * Y + M[2] * Z + M[3] - X); y = Y + wh * (M[4] * X + M[5] * Y + M[6] * Z + M[7] - Y); zz = Z + wh * (M[8] * X + M[9] * Y + M[10] * Z + M[11] - Z);
      }
    }
    if (B !== IDENT) { const X = x, Y = y, Z = zz; x = B[0] * X + B[1] * Y + B[2] * Z + B[3]; y = B[4] * X + B[5] * Y + B[6] * Z + B[7]; zz = B[8] * X + B[9] * Y + B[10] * Z + B[11]; }
    xyz[i * 3] = x; xyz[i * 3 + 1] = y; xyz[i * 3 + 2] = zz; z[i] = zz; A[i] = al;
    if (zz < zmin) zmin = zz; if (zz > zmax) zmax = zz;
  }
  // counting sort, far (small z) first
  const q = 65535 / Math.max(1e-6, zmax - zmin);
  count.fill(0);
  for (let i = 0; i < n; i++) count[((z[i] - zmin) * q | 0) + 1]++;
  for (let i = 1; i <= 65536; i++) count[i] += count[i - 1];
  for (let i = 0; i < n; i++) order[count[(z[i] - zmin) * q | 0]++] = i;
  const ss = 1 / (m.head.sigma_scale || 64);
  for (let j = 0; j < n; j++) {
    const i = order[j];
    out[j * 4] = xyz[i * 3]; out[j * 4 + 1] = xyz[i * 3 + 1]; out[j * 4 + 2] = xyz[i * 3 + 2]; out[j * 4 + 3] = sigma[i] * ss * sB * (1 + (whead[i] / 255) * (sM - 1));
    col[j * 4] = rgb[i * 3]; col[j * 4 + 1] = rgb[i * 3 + 1]; col[j * 4 + 2] = rgb[i * 3 + 2]; col[j * 4 + 3] = A[i] * 255 + 0.5;
  }
  return { gap, openA, eyeA, zmin, zmax };
}

// ---- drawing ----------------------------------------------------------------------------------------------------------------------
const SPLAT_VS = `
attribute vec4 center; attribute vec4 tint; uniform vec4 cam; uniform vec2 pic; uniform vec3 view; varying vec4 vc; varying vec2 vq;
void main() {
  float Z = cam.x - center.z;                       // distance from the camera
  vec2 px = vec2(cam.y + cam.x * center.x / Z, cam.z - cam.x * center.y / Z);
  float r = 3.0 * center.w * cam.x / Z * cam.w;     // 3 sigma, in clip pixels
  vq = position.xy * 3.0; vc = tint;
  px += position.xy * r;
  px = (px - 0.5 * pic) * view.z + 0.5 * pic + view.xy;
  gl_Position = vec4(px.x / pic.x * 2.0 - 1.0, 1.0 - px.y / pic.y * 2.0, 0.0, 1.0);
}`;
const SPLAT_FS = `
precision mediump float; varying vec4 vc; varying vec2 vq;
void main() { float a = vc.a * exp(-0.5 * dot(vq, vq)); if (a < 0.004) discard; gl_FragColor = vec4(vc.rgb * a, a); }`;
const QUAD_VS = `
uniform vec2 pic; uniform vec3 view; varying vec2 vuv;
void main() { vuv = uv; vec2 px = vec2(uv.x, 1.0 - uv.y) * pic; px = (px - 0.5 * pic) * view.z + 0.5 * pic + view.xy;
  gl_Position = vec4(px.x / pic.x * 2.0 - 1.0, 1.0 - px.y / pic.y * 2.0, 0.0, 1.0); }`;
const QUAD_FS = `
precision mediump float; uniform sampler2D map; varying vec2 vuv;
void main() { vec4 c = texture2D(map, vuv); gl_FragColor = vec4(c.rgb * c.a, c.a); }`;

export function createAvatar(canvas, { packUrl = './pack3d/splat/', makeRenderer = null, autoStart = true, three = '../vendor/three.module.min.js' } = {}) {
  let THREE = null, renderer = null, scene = null, camera = null, model = null, geo = null, bufC = null, bufT = null, uni = null;
  let running = false, raf = 0, mode = 'loading', failure = '';
  let t = 0, last = 0, frames = 0, fps = 0, cpu = 0;
  let line = null, mood = 'smile', open = 0, quiet = 0, visemes = null;
  let blinkT = 0, blinkNext = rnd(1.5, 4), blinkPhase = -1;
  let forced = {}, shown = null, colourRef = false;
  const att = { x: 0, y: 0, tx: 0, ty: 0, until: 0, next: rnd(4, 9) };
  const post = { name: 'upright', auto: true, cur: { ...POSTURES.upright }, next: rnd(12, 25) };
  const gest = [];
  const cur = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, lift: 0, jaw: 0, smile: 0.85, round: 0, blink: 0, brow: 0 };
  const reduced = !!(G.matchMedia && G.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const state = { override: null }; let restSmile = 0.85;

  const ready = (async () => {
    const [headR, binR] = await Promise.all([fetch(packUrl + 'head.json'), fetch(packUrl + 'head.bin')]);
    if (!headR.ok || !binR.ok) throw new Error('splat head files missing');
    const head = await headR.json(); model = buildModel(head, await binR.arrayBuffer()); if (head.rest && head.rest.smile != null) restSmile = cur.smile = head.rest.smile;
    try { const m3 = await import('./stage3d.js'); if (m3.visemeTrack && m3.shapeAt) visemes = m3; } catch { visemes = null; }   // lip shapes from the words, if that module is there
    THREE = await import(three);
    renderer = makeRenderer ? makeRenderer(THREE) : new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, premultipliedAlpha: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(1); renderer.setSize(canvas.width, canvas.height, false);
    if ('outputColorSpace' in renderer) renderer.outputColorSpace = THREE.LinearSRGBColorSpace;   // colours are the clip's own values, passed straight through
    renderer.setClearColor(0x000000, 1);
    scene = new THREE.Scene(); camera = new THREE.Camera();
    const c = model.cam;
    uni = { cam: { value: new THREE.Vector4(c.D, c.cx, c.cy, 1) }, pic: { value: new THREE.Vector2(c.w, c.rows) }, view: { value: new THREE.Vector3(0, 0, 1) } };
    const tex = (file) => new Promise((ok, bad) => new THREE.TextureLoader().load(packUrl + file, (x) => { x.minFilter = x.magFilter = THREE.LinearFilter; x.generateMipmaps = false; ok(x); }, undefined, () => bad(new Error(file + ' missing'))));
    const [plate, mic] = await Promise.all([tex(head.plate), tex(head.mic)]);
    const blend = { side: THREE.DoubleSide, transparent: true, depthTest: false, depthWrite: false, blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor, blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor };
    const quad = (map, order) => { const q = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({ vertexShader: QUAD_VS, fragmentShader: QUAD_FS, uniforms: { map: { value: map }, pic: uni.pic, view: uni.view }, ...blend })); q.frustumCulled = false; q.renderOrder = order; scene.add(q); return q; };
    quad(plate, 0);
    geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    bufC = new THREE.InstancedBufferAttribute(model.out, 4); bufC.setUsage(THREE.DynamicDrawUsage);
    bufT = new THREE.InstancedBufferAttribute(model.col, 4, true); bufT.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('center', bufC); geo.setAttribute('tint', bufT); geo.instanceCount = model.n;
    const splats = new THREE.Mesh(geo, new THREE.ShaderMaterial({ vertexShader: SPLAT_VS, fragmentShader: SPLAT_FS, uniforms: uni, ...blend }));
    splats.frustumCulled = false; splats.renderOrder = 1; scene.add(splats);
    quad(mic, 2);
    mode = '3d';
    step(0);
    if (autoStart) start();
    return api;
  })().catch((err) => { mode = 'failed'; failure = String(err && err.message || err); throw err; });

  function gesture(name, strength = 1, dir = 0) {
    if (!GESTURES[name]) return false;
    gest.push({ g: GESTURES[name], t0: t, k: clamp(strength, 0.2, 1.5), d: dir || (Math.random() < 0.5 ? -1 : 1) }); return true;
  }
  function setPosture(name) { if (!POSTURES[name]) return false; post.name = name; post.next = t + rnd(14, 28); return true; }
  function look(x, y, seconds) { att.tx = clamp(x, -1, 1); att.ty = clamp(Math.max(0, y), 0, 1); att.until = t + seconds; }

  function step(dt) {
    const t0 = G.performance ? G.performance.now() : 0;
    t += dt; frames++;
    const k = (rate) => 1 - Math.exp(-rate * dt);
    // attention: now and then she glances a little aside, mostly she faces the visitor
    if (t > att.until) { att.tx = 0; att.ty = 0; }
    if (t > att.next && !line && !reduced) { look(rnd(-0.5, 0.5), rnd(0, 0.3), rnd(1.2, 2.6)); att.next = t + rnd(5, 11); }
    att.x += (att.tx - att.x) * k(4); att.y += (att.ty - att.y) * k(4);
    if (post.auto && t > post.next && !reduced) { const names = Object.keys(POSTURES); setPosture(names[Math.floor(Math.random() * names.length)]); }
    const P = POSTURES[post.name]; for (const key in post.cur) post.cur[key] += (P[key] - post.cur[key]) * k(1.3);
    // blinking
    blinkT += dt;
    if (blinkPhase < 0 && blinkT > blinkNext) { blinkPhase = 0; }
    let blink = 0;
    if (blinkPhase >= 0) { blinkPhase += dt; const d = 0.26; blink = blinkPhase < 0.09 ? sm(blinkPhase / 0.09) : 1 - sm((blinkPhase - 0.09) / (d - 0.09)); if (blinkPhase > d) { blinkPhase = -1; blinkT = 0; blinkNext = rnd(2.2, 6); } }
    // speech
    let jaw = 0, round = 0, wide = 0;
    if (line) {
      const lt = line.clock(); open += (mouthAt(line.env, lt) - open) * k(28);
      const s = line.keys && visemes ? visemes.shapeAt(line.keys, lt + 0.06) : [1, 0, 0, 0];
      jaw = open * (0.25 + 0.75 * s[0]) * (1 - 0.9 * s[3]) * 0.62; round = clamp(s[1] * (0.35 + 0.65 * open), 0, 1) * 0.8; wide = s[2] * open; quiet = 0;
    } else { open += (0 - open) * k(18); jaw = open * 0.4; quiet += dt; }
    const o = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, lift: 0, smile: 0, brow: 0, blink: 0 };
    for (let i = gest.length - 1; i >= 0; i--) { const e = gest[i], s = t - e.t0; if (s > e.g.dur) gest.splice(i, 1); else e.g.f(o, s, e.k, e.d); }
    const idle = reduced ? 0 : 1, talk = line ? 1 : 0;
    const want = {
      yaw: post.cur.yaw + att.x * 5 + o.yaw + idle * (1.6 * wander(t, 0.31, 0.53, 0.17) + talk * 1.4 * wander(t, 1.3, 2.1, 0.7)),
      pitch: post.cur.pitch + att.y * 4 + o.pitch + idle * (1.0 * wander(t + 9, 0.27, 0.47, 0.13) + talk * (1.2 * wander(t + 3, 1.7, 2.6, 0.9) + 1.5 * open)),
      roll: post.cur.roll + o.roll + idle * (0.9 * wander(t + 21, 0.23, 0.41, 0.11) + talk * 0.8 * wander(t + 5, 1.1, 1.9, 0.6)),
      lean: post.cur.lean + o.lean + idle * 0.5 * wander(t + 40, 0.19, 0.33, 0.09),
      sway: post.cur.sway + o.sway + idle * 0.5 * wander(t + 60, 0.21, 0.37, 0.1),
      lift: o.lift + idle * 0.35 * Math.sin(t * 1.45),                          // breathing
      jaw, round,
      smile: clamp((mood === 'sad' ? 0.35 : mood === 'laugh' ? 1 : restSmile) + 0.3 * o.smile + 0.15 * wide - 0.5 * jaw, 0, 1.15),   // her soft closed smile of real frame 129 is the rest
      blink: clamp(blink + o.blink, 0, 1), brow: clamp(o.brow + (line ? 0.25 * open : 0), 0, 1),
    };
    const f = forced;
    if (f.rest) Object.assign(want, { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, lift: 0, jaw: 0, round: 0, smile: 0, blink: 0, brow: 0 });
    if (f.yaw != null) want.yaw = f.yaw * L.yaw[1]; if (f.pitch != null) want.pitch = f.pitch * L.pitch[1];
    for (const [a, b] of [['headYaw', 'yaw'], ['headPitch', 'pitch'], ['headRoll', 'roll'], ['lean', 'lean'], ['sway', 'sway'], ['jaw', 'jaw'], ['round', 'round'], ['smile', 'smile'], ['blink', 'blink'], ['brow', 'brow']]) if (f[a] != null) want[b] = f[a];
    for (const key of ['yaw', 'pitch', 'roll', 'lean', 'sway']) want[key] = clamp(want[key], L[key][0], L[key][1]);
    const snap = f.rest || dt === 0;
    for (const key in want) { const rate = key === 'jaw' || key === 'round' || key === 'blink' ? 60 : key === 'smile' || key === 'brow' ? 7 : 9; cur[key] = snap ? want[key] : cur[key] + (want[key] - cur[key]) * k(rate); }
    draw();
    shown = { yaw: clamp(cur.yaw / L.yaw[1], -1, 1), pitch: clamp(cur.pitch / L.pitch[1], -1, 1), blink: cur.blink, smile: cur.smile, brow: cur.brow, gazeX: att.x, gazeY: att.y, y: cur.lift, rot: cur.roll, zoom: 1 + cur.lean * 0.004,
      bones: { headYaw: cur.yaw, headPitch: cur.pitch, headRoll: cur.roll, lean: cur.lean, sway: cur.sway }, morphs: { jawOpen: cur.jaw, smile: cur.smile, round: cur.round, blink: cur.blink, brow: cur.brow } };
    if (G.performance) cpu += (G.performance.now() - t0 - cpu) * 0.05;
  }
  function draw() {
    if (!model || !renderer) return;
    let info;
    if (state.override) info = deform(model, state.override);
    else {
      const piv = model.pivot, s = 1 + cur.lean * 0.004;
      // the body leans (grows a little toward the camera) and sways about a point below the picture; the head turns on top of that
      const B = headMatrix([piv[0], piv[1] - 260, piv[2]], 0, 0, cur.sway * 0.35, 0, cur.lift * 0.5, 0, s);
      const M = headMatrix(piv, cur.yaw, cur.pitch, cur.roll, 0, cur.lift * 0.25, 0, 1);
      info = deform(model, { w: [cur.jaw, cur.smile, cur.round, cur.blink, cur.brow], M, B, ref: colourRef });
    }
    bufC.needsUpdate = true; bufT.needsUpdate = true;
    renderer.render(scene, camera);
    return info;
  }
  function loop(now) {
    if (!running) return;
    raf = G.requestAnimationFrame(loop);
    const dt = clamp((now - last) / 1000, 0, 0.1); last = now; if (dt > 0) fps += (1 / dt - fps) * 0.05;
    step(dt);
  }
  function start() { if (running || mode !== '3d') return; running = true; last = G.performance.now(); raf = G.requestAnimationFrame(loop); }
  function stop() { running = false; if (raf && G.cancelAnimationFrame) G.cancelAnimationFrame(raf); }

  const api = {
    ready, mouthAt,
    get moving() { return mode === '3d' || mode === 'loading'; },
    get mode() { return mode; },
    speak(env, clock, m = 'smile', text = '') {
      let keys = null; try { keys = visemes && text ? visemes.visemeTrack(text, env) : null; } catch { keys = null; }
      line = { env, clock, keys }; mood = m; quiet = 0;
    },
    stopSpeaking() { line = null; },
    /** hold parts of her pose: blink smile brow jaw round (0..1), yaw pitch (-1..1 of the limits), headYaw headPitch headRoll (degrees),
     *  lean sway (cm), rest: true = everything not named at the pose of real frame 14. pose() releases. */
    pose(o = {}) { forced = o || {}; },
    get shown() { return shown && { ...shown, mouth: open, posture: post.name }; },
    lookAt(x, y, seconds = 2.5) { look(x, y, seconds); att.next = t + seconds + rnd(4, 8); },
    gesture,
    stop() { stop(); },
    setPosture(name, opt = {}) { const ok = setPosture(name); if (ok) post.auto = !opt.hold; return ok; },
    get posture() { return post.name; },
    gestures: Object.keys(GESTURES), postures: Object.keys(POSTURES), bones: ['headYaw', 'headPitch', 'headRoll', 'lean', 'sway'],
    get limits() { return { ...L }; },
    get stats() { return { fps: Math.round(fps * 10) / 10, cpuMs: Math.round(cpu * 100) / 100, frames, mode, failure, splats: model ? model.n : 0, source: 'real clip frames only', size: [canvas.width, canvas.height] }; },
    /** for tests: step(dt); show(state) draws one given state (see deform) until show(null); colours(true) = single-frame colours */
    debug: { get model() { return model; }, get running() { return running; }, step, start, stop,
      show(o) { state.override = o; return draw(); }, colours(ref) { colourRef = !!ref; }, get renderer() { return renderer; }, get THREE() { return THREE; }, headMatrix },
  };
  return api;
}
