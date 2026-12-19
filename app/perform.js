// perform.js - Mallory's captured-clip motion engine (session -0d, step "engine"). Renderer-independent: it touches no three.js
// object, it only outputs poses. Plain browser ES module; also importable in node (pass opts.fetchJson) for tests.
//
// EVERY value it outputs comes from real captured frames of her (pack3d/perf/*.json, capture.json schema):
//   - playback of real clip ranges (forward, and backward = ping-pong, because the 360p take is only 4.9 s),
//   - cross-fades between two real frames at matching poses (motion-graph joins chosen by pose + velocity distance),
//   - while she speaks, a real-mouth layer (her real viseme example frames, co-articulated by blending consecutive real
//     examples) over a real speech-body clip; outside speech one real frame's head, face, eyes and shoulders play together.
// No procedural wobble, no synthetic jaw flap. Rest floor = her warm resting smile (head3d.json "rest", else index.json "rest"
// clip, else capture frames 126-131/144/145). Gaze is kept level and near the viewer (clamped), as the owner ordered.
//
// API (public contract, see .tests/3D-ROUTE.md Log):
//   import { createPerform } from './perform.js'
//   const perform = createPerform({ seed?, fetchJson?, linesUrl?, head3dUrl? })
//   await perform.load(baseUrl = '<site>/pack3d/perf/')   // index.json {packs, rest, byState?}; falls back to capture.json alone
//   perform.setState('idle' | 'listen' | 'think' | 'smile' | 'laugh' | 'speak')
//   perform.speak({ lineId, text, duration, getTime, envelope, words?, after?, onEnd? }) -> { lineId, duration, keys } | null
//        getTime  () => seconds into the audio (e.g. () => audio.currentTime); omitted = the sample() clock from speak()
//        envelope loudness: the hex string of voice/lines.json (one digit per 20 ms), or () => live level 0..1; lips close in silence
//        words    optional [{raw, t0, t1}] word timing (e.g. director.analyseLine(line).words); else derived from the envelope
//   perform.stopSpeaking()
//   perform.replay(packName, { loop?, raw? })   // the pack's original timeline 1:1 (judge); raw = no rest floor / gaze clamp
//   perform.setRest({ morphName: weight })      // the rig's warm-smile rest (head3d.json "rest"); load() tries ../head/head3d.json
//   const pose = perform.sample(tSeconds)       // once per rendered frame, any monotonic clock in seconds
//   perform.debug() -> { state, clip, frame, pack, blend, speaking, replay, packs, failed, transitions, ... }
//
// Pose (units and sign conventions as written in capture.json "conventions"):
//   { t, state,
//     head:{ rot:[yaw,pitch,roll] deg (camera-relative, as captured; her rest is perform.rest.head.rot), pos:[x,y,z] m OFFSET from rest },
//     neck:{ rot }, chest:{ rot, pos (offset) }, shoulders:{ liftL, liftR, L:[x,y,z] offset, R:[x,y,z] offset },
//     jaw: 0..1 (measured lip gap mouth.open; her widest real opening = 1),
//     bs:{ 52 ARKit names: 0..1, rest floor already in }, gaze:{ L:[yaw,pitch], R:[yaw,pitch] } deg, lids:{ L, R },
//     mouth:{ open }, clip: "<pack>:<clip>", frame: source frame, pack: "<pack>" }
//   position axes are camera space: x right (viewer), y up, z = distance from the camera (+ = she moves away from the lens).

import { phones } from './speech-shape.js';

export const BS = ['browDownLeft', 'browDownRight', 'browInnerUp', 'browOuterUpLeft', 'browOuterUpRight', 'cheekPuff', 'cheekSquintLeft',
  'cheekSquintRight', 'eyeBlinkLeft', 'eyeBlinkRight', 'eyeLookDownLeft', 'eyeLookDownRight', 'eyeLookInLeft', 'eyeLookInRight',
  'eyeLookOutLeft', 'eyeLookOutRight', 'eyeLookUpLeft', 'eyeLookUpRight', 'eyeSquintLeft', 'eyeSquintRight', 'eyeWideLeft', 'eyeWideRight',
  'jawForward', 'jawLeft', 'jawOpen', 'jawRight', 'mouthClose', 'mouthDimpleLeft', 'mouthDimpleRight', 'mouthFrownLeft', 'mouthFrownRight',
  'mouthFunnel', 'mouthLeft', 'mouthLowerDownLeft', 'mouthLowerDownRight', 'mouthPressLeft', 'mouthPressRight', 'mouthPucker', 'mouthRight',
  'mouthRollLower', 'mouthRollUpper', 'mouthShrugLower', 'mouthShrugUpper', 'mouthSmileLeft', 'mouthSmileRight', 'mouthStretchLeft',
  'mouthStretchRight', 'mouthUpperUpLeft', 'mouthUpperUpRight', 'noseSneerLeft', 'noseSneerRight', 'tongueOut'];

// flat channel layout of one frame
export const CH = ['head.yaw', 'head.pitch', 'head.roll', 'head.x', 'head.y', 'head.z', 'neck.yaw', 'neck.pitch', 'neck.roll',
  'chest.yaw', 'chest.pitch', 'chest.roll', 'chest.x', 'chest.y', 'chest.z', 'shL.x', 'shL.y', 'shL.z', 'shR.x', 'shR.y', 'shR.z',
  'liftL', 'liftR', ...BS.map((b) => 'bs.' + b), 'gazeL.yaw', 'gazeL.pitch', 'gazeR.yaw', 'gazeR.pitch', 'lidL', 'lidR', 'mouth.open'];
export const N = CH.length;                       // 82
export const I = Object.fromEntries(CH.map((c, i) => [c, i]));
const B0 = 23, G0 = B0 + 52, LID0 = G0 + 4, MO = N - 1;
const POS = { head: [3, 4, 5], chest: [12, 13, 14], L: [15, 16, 17], R: [18, 19, 20] };
const LOOK = BS.map((b, k) => (/^eyeLook/.test(b) ? k : -1)).filter((k) => k >= 0);
// mouth layer = jaw, lips, cheeks, nose sneer, tongue, measured lip gap. Everything else (head, body, brows, eyes, lids, gaze) is body.
export const MOUTH = CH.map((c, i) => (/^bs\.(jaw|mouth|cheek|noseSneer|tongue)/.test(c) || c === 'mouth.open' ? i : -1)).filter((i) => i >= 0);

// motion-graph features [channel, weight]; units chosen so 1 = about one degree of head turn
const FEAT_BODY = [['head.yaw', 1], ['head.pitch', 1], ['head.roll', 1], ['head.x', 100], ['head.y', 100], ['head.z', 100], ['chest.pitch', 0.5],
  ['chest.roll', 0.5], ['liftL', 20], ['liftR', 20], ['lidL', 4], ['lidR', 4], ['gazeL.yaw', 0.25], ['gazeL.pitch', 0.25],
  ['bs.eyeBlinkLeft', 4], ['bs.browInnerUp', 4], ['bs.browOuterUpLeft', 3], ['bs.browOuterUpRight', 3]].map(([c, w]) => [I[c], w]);
const FEAT_MOUTH = [['bs.jawOpen', 10], ['mouth.open', 40], ['bs.mouthSmileLeft', 6], ['bs.mouthSmileRight', 6], ['bs.mouthPucker', 6],
  ['bs.mouthFunnel', 6], ['bs.cheekSquintLeft', 4], ['bs.cheekSquintRight', 4], ['bs.mouthRollLower', 4], ['bs.mouthShrugLower', 3],
  ['bs.mouthStretchLeft', 3]].map(([c, w]) => [I[c], w]);
const VEL_W = 3;                                  // velocity term weight (per-frame change at 30 fps)

export const STATES = ['idle', 'listen', 'think', 'smile', 'laugh', 'speak'];
const KINDS = { idle: ['idle', 'listen'], listen: ['listen', 'idle'], think: ['think', 'glance', 'eyeroll'], smile: ['smile'], laugh: ['laugh'],
  speak: ['speech', 'talk'] };
const STATE_FALLBACK = { listen: 'idle', think: 'idle', smile: 'idle', laugh: 'smile', speak: 'idle' };
// the 360p take (149 frames) has no listen / laugh footage and its idle clip ends in the first word: real ranges per state, chosen from
// the measured curves (capture-progress.md): 0-21 quiet, eyes on the lens; 122/124-148 warm smile after "fire" + glance; 24-140 speech.
// In idle/listen/think a range that is speech footage gets her real closed resting mouth layered over it (see sample()).
const CAPTURE_RANGES = { idle: [[0, 21, 2], [124, 148, 1.5], [86, 148, 0.6]], listen: [[124, 148, 2], [0, 21, 1], [86, 148, 0.6]],
  think: [[124, 148, 2], [0, 21, 1], [86, 148, 0.4]],
  smile: [[122, 148, 1]], laugh: [[122, 148, 1]], speak: [[24, 140, 1]] };
const CAPTURE_WARM = [126, 127, 128, 129, 130, 131, 144, 145];   // her warm resting smile (owner, READ-FIRST 02:05)
export const VIS = ['sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'ih', 'oh', 'ou'];
const VIS_FALLBACK = { CH: ['SS', 'DD'], E: ['aa', 'ih'], TH: ['DD'], RR: ['ou', 'nn'], kk: ['DD', 'nn'], ou: ['oh'], oh: ['ou', 'aa'], FF: ['PP'],
  sil: ['PP'], ih: ['aa'], nn: ['DD'], DD: ['nn'], SS: ['DD'], aa: ['ih'] };
// gaze kept level and on the viewer: the slow part of her real gaze (mean over +-0.7 s) is held inside these limits, the fast real
// part (saccades, glances, micro-motion) is kept on top, limited; final hard limits. Degrees.
const GAZE_LIM = { yawMean: 10, pitchMean: [-3, 1], yawFast: 8, pitchFast: 4, yaw: 18, pitch: [-6, 2], win: 0.7 };
const SLEW = 0.98;                                // no output channel moves faster per second than her fastest real frame-to-frame change
const LEAD = 0.04;
// the rest floor only carries her warm-smile expression channels; mouth-shape, jaw, blink and eye-direction channels stay as captured
const FLOOR_SKIP = /^(jaw|mouthClose|mouthPress|mouthRoll|mouthFunnel|mouthPucker|mouthLowerDown|mouthShrug|mouthUpperUp|mouthStretch|mouthLeft|mouthRight|eyeBlink|eyeLook|tongue|cheekPuff)/;
const REVERSE_COST = 1.5;                         // a turn-around (ping-pong) costs a little more than a join                                // lips lead the sound a little

const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const sstep = (u) => { u = clamp(u, 0, 1); return u * u * (3 - 2 * u); };
export function mulberry(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
function median(a) { const s = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; }
function pct(a, q) { const s = Array.from(a).filter(Number.isFinite).sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))] : 0; }

// ---------------------------------------------------------------- packs
/** one capture-schema frame -> flat vector (missing channels -> NaN, filled later) */
export function frameVec(f, out, o) {
  const s = (i, v) => { out[o + i] = Number.isFinite(v) ? v : NaN; };
  const a3 = (i, a) => { for (let k = 0; k < 3; k++) s(i + k, a ? a[k] : NaN); };
  a3(0, f.head && f.head.rot); a3(3, f.head && f.head.pos); a3(6, f.neck && f.neck.rot); a3(9, f.chest && f.chest.rot); a3(12, f.chest && f.chest.pos);
  const sh = f.shoulders || {}; a3(15, sh.L); a3(18, sh.R); s(21, sh.liftL); s(22, sh.liftR);
  const bs = f.bs || {}; for (let k = 0; k < 52; k++) s(B0 + k, bs[BS[k]]);
  const g = f.gaze || {}; s(G0, g.L && g.L[0]); s(G0 + 1, g.L && g.L[1]); s(G0 + 2, g.R && g.R[0]); s(G0 + 3, g.R && g.R[1]);
  const l = f.lids || {}; s(LID0, l.L); s(LID0 + 1, l.R);
  s(MO, f.mouth && f.mouth.open);
}

/** decode a pack (capture.json schema) into flat arrays in the engine's common space:
 *  positions = offsets from the pack's own rest; bs on capture.json's baseline (re-based with bsRest); eyeLook* re-based on rest frames. */
export function decodePack(id, json, ref) {
  const frames = json.frames || [], n = frames.length; if (!n) throw new Error(id + ': no frames');
  const data = new Float32Array(n * N); for (let i = 0; i < n; i++) frameVec(frames[i], data, i * N);
  const P = { id, fps: json.fps || 30, n, data, json, clips: json.clips || [], visemes: json.visemes || {}, notes: [], talk: new Uint8Array(n) };
  // frames where she is talking in the footage (audio.speaking, else inside a speech/talk clip)
  for (let i = 0; i < n; i++) { const a = frames[i].audio; P.talk[i] = a && typeof a.speaking === 'boolean' ? +a.speaking : 0; }
  if (!frames.some((f) => f.audio && typeof f.audio.speaking === 'boolean')) for (const c of P.clips) if (/speech|talk/.test(c.kind)) for (let i = Math.max(0, c.start); i <= Math.min(n - 1, c.end); i++) P.talk[i] = 1;
  // missing channels: hold the previous real value (or the next one at the start); a channel absent everywhere -> 0 (lids 1)
  for (let c = 0; c < N; c++) {
    let last = NaN; for (let i = 0; i < n; i++) { const v = data[i * N + c]; if (Number.isFinite(v)) last = v; else data[i * N + c] = last; }
    let nxt = NaN; for (let i = n - 1; i >= 0; i--) { const v = data[i * N + c]; if (Number.isFinite(v)) nxt = v; else data[i * N + c] = nxt; }
    if (!Number.isFinite(data[c])) { P.notes.push('missing ' + CH[c]); for (let i = 0; i < n; i++) data[i * N + c] = c === LID0 || c === LID0 + 1 ? 1 : 0; }
  }
  const restFrames = ((json.rest && json.rest.frames) || []).filter((f) => f >= 0 && f < n);
  P.restFrames = restFrames.length ? restFrames : [...Array(n).keys()];
  const restMed = (c) => median(P.restFrames.map((i) => data[i * N + c]));
  // blendshapes on capture.json's baseline: un-calibrate with this pack's bsRest, re-calibrate with the reference baseline
  P.bsBase = (json.rest && json.rest.bsBaselineRaw) || null;
  if (ref && ref !== P && json.bsRest && ref.bsBase) {
    const sub = json.bsCalib === 'sub';
    for (let k = 0; k < 52; k++) {
      const bp = +json.bsRest[BS[k]] || 0, bc = +ref.bsBase[BS[k]] || 0, c = B0 + k;
      for (let i = 0; i < n; i++) { const w = data[i * N + c], raw = sub ? w + bp : bp + w * (1 - bp); data[i * N + c] = clamp((raw - bc) / Math.max(1e-3, 1 - bc), 0, 1); }
    }
    P.notes.push('bs re-based from bsRest (' + (sub ? 'sub' : 'scale') + ')');
  }
  // eyeLook* are not neutral-calibrated in capture.json: re-base on the pack's rest frames (rest = looking into the lens)
  for (const k of LOOK) { const c = B0 + k, m = restMed(c); for (let i = 0; i < n; i++) data[i * N + c] = Math.max(0, data[i * N + c] - m); }
  // positions: offsets from the pack's own rest (poseRest if given, else rest.head.pos / median of rest frames)
  const pr = json.poseRest || {};
  const restOf = { head: (pr.head && pr.head.pos) || (json.rest && json.rest.head && json.rest.head.pos), chest: pr.chest && pr.chest.pos,
    L: pr.shoulders && pr.shoulders.L, R: pr.shoulders && pr.shoulders.R };
  P.posRest = {};
  for (const key of Object.keys(POS)) {
    const r = POS[key].map((c, k) => (restOf[key] && Number.isFinite(restOf[key][k]) ? restOf[key][k] : restMed(c)));
    P.posRest[key] = r; POS[key].forEach((c, k) => { for (let i = 0; i < n; i++) data[i * N + c] -= r[k]; });
  }
  if (pr.shoulders && (Number.isFinite(pr.shoulders.liftL) || Number.isFinite(pr.shoulders.liftR))) {
    [[21, pr.shoulders.liftL], [22, pr.shoulders.liftR]].forEach(([c, v]) => { if (Number.isFinite(v)) for (let i = 0; i < n; i++) data[i * N + c] -= v; });
  }
  P.headRest = (pr.head && pr.head.rot) || (json.rest && json.rest.head && json.rest.head.rot) || [0, 1, 2].map(restMed);
  // lip gap range: closed = 3rd percentile, widest = max (or the pack's own jawRef)
  P.moLo = pct(Array.from({ length: n }, (_, i) => data[i * N + MO]), 0.03);
  P.moHi = Number.isFinite(json.jawRef) ? json.jawRef : Math.max(...Array.from({ length: n }, (_, i) => data[i * N + MO]));
  P.rawData = data.slice();                       // for replay(..., {raw:true}): the captured gaze before levelling
  levelGaze(P);
  P.featB = features(P, FEAT_BODY); P.featM = features(P, FEAT_MOUTH);
  return P;
}

/** gaze level and on the viewer (owner rule), keeping her real eye motion: slow mean held in limits + real fast part */
function levelGaze(P) {
  const { n, data } = P, W = Math.max(1, Math.round(GAZE_LIM.win * P.fps)), before = [G0, G0 + 2].map((c) => Float32Array.from({ length: n }, (_, i) => data[i * N + c]));
  for (let e = 0; e < 4; e++) {
    const c = G0 + e, yaw = e % 2 === 0, src = Float32Array.from({ length: n }, (_, i) => data[i * N + c]);
    const cum = new Float64Array(n + 1); for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + src[i];
    for (let i = 0; i < n; i++) {
      const a = Math.max(0, i - W), b = Math.min(n, i + W + 1), m = (cum[b] - cum[a]) / (b - a);
      const mm = yaw ? clamp(m, -GAZE_LIM.yawMean, GAZE_LIM.yawMean) : clamp(m, GAZE_LIM.pitchMean[0], GAZE_LIM.pitchMean[1]);
      const f = yaw ? clamp(src[i] - m, -GAZE_LIM.yawFast, GAZE_LIM.yawFast) : clamp(src[i] - m, -GAZE_LIM.pitchFast, GAZE_LIM.pitchFast);
      data[i * N + c] = yaw ? clamp(mm + f, -GAZE_LIM.yaw, GAZE_LIM.yaw) : clamp(mm + f, GAZE_LIM.pitch[0], GAZE_LIM.pitch[1]);
    }
  }
  // the eyeLook* shapes follow: sideways ones scaled like the yaw, up / down capped (level eyes)
  const k = (s) => B0 + BS.indexOf(s);
  for (let i = 0; i < n; i++) {
    [['Left', 0], ['Right', 1]].forEach(([side, e]) => {
      const g0 = before[e][i], g1 = data[i * N + G0 + 2 * e], r = Math.abs(g0) > 0.5 ? clamp(Math.abs(g1 / g0), 0, 1) : 1;
      data[i * N + k('eyeLookIn' + side)] *= r; data[i * N + k('eyeLookOut' + side)] *= r;
      data[i * N + k('eyeLookUp' + side)] = Math.min(data[i * N + k('eyeLookUp' + side)], 0.08);
      data[i * N + k('eyeLookDown' + side)] = Math.min(data[i * N + k('eyeLookDown' + side)], 0.25);
    });
  }
}

function features(P, spec) {
  const { n, data, fps } = P, D = spec.length, F = new Float32Array(n * D * 2), vs = (fps / 30) * VEL_W;   // velocity per 1/30 s
  for (let i = 0; i < n; i++) for (let d = 0; d < D; d++) {
    const [c, w] = spec[d], a = data[Math.max(0, i - 1) * N + c], b = data[Math.min(n - 1, i + 1) * N + c];
    F[(i * D + d) * 2] = data[i * N + c] * w;
    F[(i * D + d) * 2 + 1] = ((b - a) / (i > 0 && i < n - 1 ? 2 : 1)) * w * vs;
  }
  return { D, F };
}

/** distance between frame ia of Pa played in direction da and frame ib of Pb played in direction db (pose + velocity) */
export function featDist(Pa, ia, da, Pb, ib, db, kind) {
  let s = 0;
  const add = (fa, fb) => { const D = fa.D; for (let d = 0; d < D; d++) {
    const p = fa.F[(ia * D + d) * 2] - fb.F[(ib * D + d) * 2], v = da * fa.F[(ia * D + d) * 2 + 1] - db * fb.F[(ib * D + d) * 2 + 1];
    s += p * p + v * v; } };
  if (kind !== 'mouth') add(Pa.featB, Pb.featB);
  if (kind !== 'body') add(Pa.featM, Pb.featM);
  return Math.sqrt(s);
}

function readFrame(P, pos, out) {             // linear interpolation between the two real frames around pos (sampling by time)
  pos = clamp(pos, 0, P.n - 1); const i = Math.floor(pos), u = pos - i, j = Math.min(P.n - 1, i + 1), d = P.data;
  for (let c = 0; c < N; c++) out[c] = d[i * N + c] + (d[j * N + c] - d[i * N + c]) * u;
  return out;
}

// ---------------------------------------------------------------- walker: plays real ranges both ways, joins through the motion graph
const BLEND_MIN = 5, BLEND_MAX = 12, MIN_PLAY = 8, SAME_GAP = 10;

class Walker {
  constructor(rng) { Object.assign(this, { rng, cur: null, nxt: null, pend: null, bt: 0, bd: 0, seg: 0, hist: [], pool: null, kind: 'full', urgent: false,
    A: new Float32Array(N), Bv: new Float32Array(N), out: new Float32Array(N), log: [], now: 0 }); }
  setPool(pool, kind, segRange) {
    this.pool = pool; this.kind = kind; this.segRange = segRange || [0.8, 2.4];
    if (!this.cur) {
      const r = this.pickRange(), span = Math.max(0, r.b - r.a - BLEND_MAX - MIN_PLAY);
      this.cur = { P: r.P, pos: r.a + Math.floor(this.rng() * (span + 1)), dir: 1, r }; this.seg = this.segLen(); return;
    }
    const c = this.nxt || this.cur;
    const hit = this.pool.find((r) => r.P === c.P && c.pos >= r.a && c.pos <= r.b);
    if (hit) { c.r = hit; } else { this.urgent = true; this.pend = null; }
  }
  segLen() { const [a, b] = this.segRange; return a + this.rng() * (b - a); }
  pickRange() { const tot = this.pool.reduce((s, r) => s + r.w * (r.b - r.a), 0); let x = this.rng() * tot; for (const r of this.pool) { x -= r.w * (r.b - r.a); if (x <= 0) return r; } return this.pool[0]; }
  room(s) { return s.dir > 0 ? s.r.b - s.pos : s.pos - s.r.a; }
  adv(s, dt) { s.pos = clamp(s.pos + s.dir * dt * s.P.fps, s.r.a, s.r.b); }
  step(dt, now) {
    if (!this.cur) return;
    this.now = now; this.adv(this.cur, dt);
    if (this.nxt) { this.adv(this.nxt, dt); this.bt += dt; if (this.bt >= this.bd) { this.cur = this.nxt; this.nxt = null; } return; }
    if (this.pend) {
      const p = this.pend, c = this.cur;
      if ((c.dir > 0 ? c.pos >= p.s - 1e-6 : c.pos <= p.s + 1e-6) || this.room(c) <= 0) {
        const over = Math.abs(c.pos - p.s);
        this.nxt = { P: p.P, pos: clamp(p.j + p.d * over, p.r.a, p.r.b), dir: p.d, r: p.r }; this.bt = 0; this.bd = p.dur; this.pend = null; this.seg = this.segLen();
        this.log.push({ t: +now.toFixed(3), from: c.P.id + '@' + p.s + (c.dir < 0 ? '<' : '>'), to: p.P.id + '@' + p.j + (p.d < 0 ? '<' : '>'), cost: +p.cost.toFixed(2), blend: +(p.dur * 30).toFixed(1) });
        if (this.log.length > 400) this.log.shift();
      }
      return;
    }
    this.seg -= dt;
    if (this.urgent || this.seg <= 0 || this.room(this.cur) < BLEND_MAX + 2) this.plan();
  }
  plan() {
    const c = this.cur, base = c.dir > 0 ? Math.ceil(c.pos + 1e-6) : Math.floor(c.pos - 1e-6);
    const look = this.urgent ? 2 : 8, srcs = [];
    for (let k = 0; k <= look; k++) { const s = base + c.dir * k; if (s < c.r.a || s > c.r.b) break; srcs.push(s); }
    if (!srcs.length) srcs.push(c.dir > 0 ? c.r.b : c.r.a);
    const need = BLEND_MAX + MIN_PLAY;
    let best = null;
    for (const r of this.pool) {
      for (const d of [1, -1]) {
        const jLo = d > 0 ? r.a : r.a + need, jHi = d > 0 ? r.b - need : r.b;
        for (let j = jLo; j <= jHi; j++) {
          const nov = this.novelty(r.P, j);
          for (const s of srcs) {
            if (r.P === c.P && d === c.dir && Math.abs(j - s) < SAME_GAP) continue;         // that would just be "keep playing"
            const cost = featDist(c.P, s, c.dir, r.P, j, d, this.kind) + nov + this.rng() * 0.6 + Math.abs(s - base) * 0.05 - Math.log(r.w || 1)
              + (r.P === c.P && d !== c.dir && Math.abs(j - s) < SAME_GAP ? REVERSE_COST : 0);
            if (!best || cost < best.cost) best = { s, j, d, P: r.P, r, cost };
          }
        }
      }
    }
    if (!best) { this.seg = 0.3; return; }
    const raw = featDist(c.P, best.s, c.dir, best.P, best.j, best.d, this.kind);
    best.dur = clamp(BLEND_MIN + raw * 0.6, BLEND_MIN, BLEND_MAX) / 30; best.cost = raw;
    this.pend = best; this.urgent = false;
    this.hist.push({ P: best.P, j: best.j, t: this.now }); if (this.hist.length > 40) this.hist.shift();
  }
  novelty(P, j) {          // recently entered places cost more, so the short take does not replay the same path
    let s = 0; for (const h of this.hist) if (h.P === P) { const d = (j - h.j) / 8, age = this.now - h.t; s += 3 * Math.exp(-d * d) * Math.exp(-age / 10); }
    return s;
  }
  value() {
    readFrame(this.cur.P, this.cur.pos, this.A);
    if (!this.nxt) return this.A;
    readFrame(this.nxt.P, this.nxt.pos, this.Bv); const u = sstep(this.bt / this.bd), o = this.out;
    for (let c = 0; c < N; c++) o[c] = this.A[c] + (this.Bv[c] - this.A[c]) * u;
    return o;
  }
  main() { return this.nxt && this.bt / this.bd > 0.5 ? this.nxt : this.cur; }
}

// ---------------------------------------------------------------- speech: words -> phonemes -> visemes -> real example frames
const PH2VIS = {
  AA: ['aa'], AH: ['aa'], SCHWA: ['aa'], EH: ['E'], IH: ['ih'], EE: ['ih'], AO: ['oh'], OH: ['oh', 'ou'], OR: ['oh'], OO: ['ou'], UH: ['oh'],
  AW: ['aa', 'ou'], ER: ['RR'], EI: ['E', 'ih'], AI: ['aa', 'ih'], OW: ['aa', 'ou'], OI: ['oh', 'ih'],
  m: ['PP'], b: ['PP'], p: ['PP'], f: ['FF'], v: ['FF'], ph: ['FF'], w: ['ou'], wh: ['ou'], qu: ['kk', 'ou'], s: ['SS'], z: ['SS'], c: ['kk'],
  t: ['DD'], d: ['DD'], n: ['nn'], th: ['TH'], l: ['nn'], k: ['kk'], g: ['kk'], ck: ['kk'], ng: ['kk'], h: ['>'], r: ['RR'], y: ['ih'],
  x: ['kk', 'SS'], sh: ['CH'], ch: ['CH'], tch: ['CH'], j: ['CH'], q: ['kk'],
};
const VOWELS = new Set(['AA', 'AH', 'SCHWA', 'EH', 'IH', 'EE', 'AO', 'OH', 'OR', 'OO', 'UH', 'AW', 'ER', 'EI', 'AI', 'OW', 'OI']);
const STOPS = new Set(['p', 'b', 't', 'd', 'k', 'g', 'c', 'ck', 'q', 'm']);

/** word timings ([{raw|w, t0, t1}]) -> viseme keys [{t0, t1, v, ph}] (seconds, line time) */
export function lineKeys(words) {
  const keys = [];
  for (const w of words) {
    const ph = phones(w.raw || w.w || ''); if (!ph.length || !(w.t1 > w.t0)) continue;
    const parts = [];
    ph.forEach((p, i) => {
      let vs = PH2VIS[p] || ['DD'];
      if (vs[0] === '>') { const nx = ph.slice(i + 1).find((q) => VOWELS.has(q)); vs = nx ? [PH2VIS[nx][0]] : ['aa']; }
      const wt = VOWELS.has(p) ? (vs.length > 1 ? 2.4 : 2) : STOPS.has(p) ? 0.9 : 1;
      vs.forEach((v, k) => parts.push({ v, w: vs.length > 1 ? wt * (k ? 0.4 : 0.6) : wt, ph: p }));
    });
    const tot = parts.reduce((s, p) => s + p.w, 0); let t = w.t0;
    for (const p of parts) { const d = (w.t1 - w.t0) * p.w / tot; const k = keys[keys.length - 1];
      if (k && k.v === p.v && Math.abs(k.t1 - t) < 1e-6) k.t1 = t + d; else keys.push({ t0: t, t1: t + d, v: p.v, ph: p.ph }); t += d; }
  }
  return keys;
}

const syl = (raw) => Math.max(1, (raw.toLowerCase().replace(/e$/, '').match(/[aeiouy]+/g) || []).length);
export const levels = (env) => { const v = new Float32Array(env.length); for (let i = 0; i < env.length; i++) v[i] = parseInt(env[i], 16) / 15 || 0; return v; };

/** word timing of a recorded line from its loudness envelope (20 ms per hex digit): words share the voiced frames by syllables,
 *  and the word boundary nearest each pause (>= 100 ms) is moved onto the pause, so lips are shut while she is silent. */
export function timeWords(text, env, dur) {
  const ws = []; const re = /[A-Za-z0-9']+/g; let m;
  while ((m = re.exec(text || ''))) ws.push({ raw: m[0], syl: syl(m[0]) });
  if (!ws.length) return [];
  const total = ws.reduce((s, w) => s + w.syl, 0);
  if (!env || !env.length) {                          // no envelope: spread over the duration (or about 4.6 syllables a second)
    const D = dur > 0 ? dur - 0.25 : total / 4.6, t0 = dur > 0 ? 0.1 : 0.15; let acc = 0;
    return ws.map((w) => { const a = t0 + D * acc / total; acc += w.syl; return { raw: w.raw, t0: a, t1: t0 + D * acc / total }; });
  }
  const F = 0.02, v = typeof env === 'string' ? levels(env) : Float32Array.from(env), n = v.length, voiced = (i) => v[i] >= 2 / 15;
  let first = 0, last = n - 1; while (first < n && v[first] < 4 / 15) first++; while (last > first && v[last] < 4 / 15) last--;
  while (first > 0 && voiced(first - 1)) first--; while (last < n - 1 && voiced(last + 1)) last++;
  if (first >= n) return timeWords(text, null, dur);
  const cum = new Float32Array(n + 1); for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + (i >= first && i <= last && voiced(i) ? 1 : 0);
  const V = cum[n] || 1, frameAt = (c) => { let lo = 0, hi = n; while (lo < hi) { const md = (lo + hi) >> 1; if (cum[md] < c) lo = md + 1; else hi = md; } return lo; };
  let acc = 0; const out = ws.map((w) => { const a = acc; acc += w.syl; return { raw: w.raw, t0: Math.max(first, frameAt(V * a / total)) * F, t1: Math.min(last + 1, frameAt(V * acc / total)) * F }; });
  out.forEach((w) => { if (w.t1 <= w.t0) w.t1 = w.t0 + F; });
  // pauses inside the speech
  for (let i = first; i <= last; i++) {
    if (voiced(i)) continue; let j = i; while (j <= last && !voiced(j)) j++;
    if (j - i >= 5) {
      const ga = i * F, gb = j * F, mid = (ga + gb) / 2; let bi = -1, bd = Infinity;
      for (let k = 0; k + 1 < out.length; k++) { const d = Math.abs(out[k].t1 - mid); if (d < bd) { bd = d; bi = k; } }
      if (bi >= 0 && bd < 0.6) { out[bi].t1 = Math.max(out[bi].t0 + F, Math.min(out[bi].t1, ga)); out[bi + 1].t0 = Math.max(out[bi + 1].t0, gb); if (out[bi + 1].t1 <= out[bi + 1].t0) out[bi + 1].t1 = out[bi + 1].t0 + F; }
    }
    i = j;
  }
  for (let k = 1; k < out.length; k++) if (out[k].t0 < out[k - 1].t1) out[k].t0 = out[k - 1].t1;
  out.forEach((w) => { if (w.t1 <= w.t0) w.t1 = w.t0 + F; });
  return out;
}

/** real viseme examples of a pack, each moved to the clearest real frame nearby (example times are approximate) */
export function visemeLibrary(P, radius = 2) {
  const lib = {}, dropped = []; const mo = (f) => P.data[f * N + MO], pk = (f) => P.data[f * N + I['bs.mouthPucker']] + P.data[f * N + I['bs.mouthFunnel']];
  for (const v of Object.keys(P.visemes || {})) {
    for (const ex of P.visemes[v] || []) {
      const f0 = ex.frame; if (!(f0 >= 0 && f0 < P.n)) continue; let best = f0;
      const closed = v === 'PP' || v === 'sil', r = closed ? 4 : radius, lo = Math.max(0, f0 - r), hi = Math.min(P.n - 1, f0 + r);
      const score = closed || v === 'FF' ? (f) => -mo(f) : v === 'aa' || v === 'E' || v === 'ih' ? (f) => mo(f) : v === 'ou' || v === 'oh' ? (f) => pk(f) * 2 + mo(f) * 0.5 : null;
      if (score) for (let f = lo; f <= hi; f++) if (score(f) > score(best)) best = f;
      const open = mo(best), span = P.moHi - P.moLo || 1, jaw = (open - P.moLo) / span;
      const ok = closed ? jaw < 0.1 : v === 'aa' || v === 'E' ? jaw > 0.15 : true;
      if (!ok) { dropped.push({ v, frame: f0, refined: best, jaw: +jaw.toFixed(3) }); continue; }
      (lib[v] = lib[v] || []);
      if (!lib[v].some((e) => e.P === P && e.f === best)) lib[v].push({ P, f: best, src: f0, jaw: +jaw.toFixed(3), word: ex.word || '' });
    }
  }
  return { lib, dropped };
}

class LipTrack {
  constructor(vlib, keys, rng, closed) {
    this.keys = keys; this.out = new Float32Array(N); this.tmp = new Float32Array(N); this.tmp2 = new Float32Array(N);
    let prev = null; const used = new Map();
    // pauses inside the line (> 0.2 s between keys): her real closed mouth
    for (let i = keys.length - 1; i > 0; i--) { const a = keys[i - 1], b = keys[i]; if (b.t0 - a.t1 > 0.2) keys.splice(i, 0, { t0: a.t1, t1: b.t0, v: 'sil', ph: '' }); }
    for (const k of keys) {           // a real example per key: close to the previous one (co-articulation) + variety
      let list = k.v === 'sil' && closed ? [closed] : vlib[k.v];
      if (!list || !list.length) for (const fb of VIS_FALLBACK[k.v] || []) if (vlib[fb] && vlib[fb].length) { list = vlib[fb]; break; }
      if (!list || !list.length) list = closed ? [closed] : Object.values(vlib).find((l) => l && l.length);
      let best = null, bc = Infinity;
      for (const e of list) { const c = (prev ? featDist(prev.P, prev.f, 1, e.P, e.f, 1, 'mouth') * 0.05 : 0) + (used.get(e) || 0) * 0.6 + rng() * 0.8; if (c < bc) { bc = c; best = e; } }
      used.set(best, (used.get(best) || 0) + 1); k.ex = best; prev = best;
      const d = k.t1 - k.t0; k.c = (k.t0 + k.t1) / 2; k.h = k.v === 'sil' ? Math.max(0, d / 2 - 0.06) : Math.min(0.3 * d, 0.045);
    }
    this.start = keys.length ? keys[0].t0 : 0; this.end = keys.length ? keys[keys.length - 1].t1 : 0; this.i = 0;
  }
  exVec(k, tau, out) { const P = k.ex.P; return readFrame(P, clamp(k.ex.f + (tau - k.c) * P.fps, k.ex.f - 1.5, k.ex.f + 1.5), out); }
  /** mouth vector at line time tau (in this.out), returns the key index */
  at(tau) {
    const K = this.keys; if (!K.length) return -1;
    let i = 0; while (i < K.length - 1 && K[i + 1].c <= tau) i++;
    const a = K[i];
    if (tau <= a.c + a.h || i === K.length - 1) this.exVec(a, tau, this.out);
    else {
      const b = K[i + 1], s0 = a.c + a.h, s1 = b.c - b.h;
      if (tau >= s1) this.exVec(b, tau, this.out);
      else { this.exVec(a, tau, this.tmp); this.exVec(b, tau, this.tmp2); const u = sstep((tau - s0) / Math.max(1e-3, s1 - s0)); for (const c of MOUTH) this.out[c] = this.tmp[c] + (this.tmp2[c] - this.tmp[c]) * u; }
    }
    this.i = i; return i;
  }
  /** weight of the line's mouth (fades in before the first sound, out after the last) */
  weight(tau) { return sstep((tau - (this.start - 0.1)) / 0.1) * (1 - sstep((tau - this.end) / 0.12)); }
}

// ---------------------------------------------------------------- the engine
export function createPerform(opts = {}) {
  const rng = mulberry(opts.seed != null ? opts.seed : (Date.now() & 0xffffff));
  const E = { packs: [], ref: null, vlib: {}, dropped: [], pools: {}, lines: {}, failed: [], index: null, floor: new Float32Array(52),
    restSrc: 'none', restHead: [0, 0, 0], closed: null, closedVec: new Float32Array(N), moLo: 0, moHi: 1, laughFallback: false, poolInfo: {} };
  let state = 'idle', lastT = null, clock = 0, speech = null, mouthW = 0, replayS = null, base = null, loaded = null;
  const outV = new Float32Array(N); let haveOut = false;
  const body = new Walker(rng); const comp = new Float32Array(N); const mv = new Float32Array(N);
  let fetchJson = opts.fetchJson || null;

  async function load(baseUrl) {
    base = baseUrl || opts.base || new URL('../pack3d/perf/', import.meta.url).href;
    if (!/\/$/.test(base)) base += '/';
    const get = fetchJson || (async (name) => { const r = await fetch(new URL(name, base).href); if (!r.ok) throw new Error(name + ' HTTP ' + r.status); return r.json(); });
    fetchJson = get;
    let index = null; try { index = await get('index.json'); } catch (e) { E.failed.push('index.json: ' + e.message + ' (using capture.json alone)'); }
    E.index = index;
    const names = index && Array.isArray(index.packs) && index.packs.length ? index.packs.slice() : ['capture.json'];
    if (!names.includes('capture.json')) names.unshift('capture.json');
    for (const nm of ['capture.json', ...names.filter((x) => x !== 'capture.json')]) {
      try { const j = await get(nm); const P = decodePack(nm.replace(/\.json$/, '').replace(/^.*\//, ''), j, E.ref); if (!E.ref) E.ref = P; E.packs.push(P); }
      catch (e) { E.failed.push(nm + ': ' + e.message); }
    }
    if (!E.packs.length) throw new Error('perform: no motion pack loaded (' + E.failed.join('; ') + ')');
    E.moLo = Math.min(...E.packs.map((P) => P.moLo)); E.moHi = Math.max(...E.packs.map((P) => P.moHi));
    // fastest real change per second of every channel, over all loaded packs (the output slew limit)
    E.rate = new Float32Array(N);
    for (const P of E.packs) for (let c = 0; c < N; c++) { let m = 0; for (let i = 1; i < P.n; i++) m = Math.max(m, Math.abs(P.data[i * N + c] - P.data[(i - 1) * N + c])); E.rate[c] = Math.max(E.rate[c], m * P.fps); }
    for (const P of E.packs) { const { lib, dropped } = visemeLibrary(P); for (const v in lib) (E.vlib[v] = E.vlib[v] || []).push(...lib[v]); E.dropped.push(...dropped.map((d) => ({ pack: P.id, ...d }))); }
    buildPools(index);
    restFromPacks(index);
    if (opts.lines !== false) {
      try { const L = await get(opts.linesUrl || '../../voice/lines.json'); for (const l of [].concat(L || [])) if (l && l.id) E.lines[l.id] = l; }
      catch (e) { E.failed.push('voice/lines.json: ' + e.message); }
    }
    if (opts.head3d !== false) {
      try { const h = await get(opts.head3dUrl || '../head/head3d.json'); const r = h && (h.rest && (h.rest.morphs || h.rest.weights || h.rest)); if (r && typeof r === 'object') setRest(r, 'head3d.json rest'); }
      catch (e) { /* the rig is optional here; the capture's warm-smile frames stay the floor */ }
    }
    setState(state);
    return api;
  }

  function clipById(idStr) {
    const k = idStr.lastIndexOf(':'); const pk = k > 0 ? idStr.slice(0, k) : 'capture', nm = k > 0 ? idStr.slice(k + 1) : idStr;
    const P = E.packs.find((p) => p.id === pk); const c = P && P.clips.find((x) => x.name === nm); return c ? { P, c } : null;
  }
  function clipAt(P, f) {      // name of the base clip (no overlaps flag) holding frame f
    const c = P.clips.find((x) => !x.overlaps && f >= x.start && f <= x.end) || P.clips.find((x) => f >= x.start && f <= x.end);
    return P.id + ':' + (c ? c.name : 'frame');
  }
  function buildPools(index) {
    const cap = E.packs.find((P) => P.id === 'capture'), streams = E.packs.filter((P) => P !== cap);
    const need = BLEND_MIN + MIN_PLAY + 2;
    const R = (P, a, b, w, id) => ({ P, a: clamp(a, 0, P.n - 1), b: clamp(b, 0, P.n - 1), w, id });
    for (const st of STATES) {
      let pool = [];
      const by = index && index.byState && index.byState[st];
      if (by) for (const id of [].concat(by)) { const h = clipById(id); if (h && h.P !== cap) pool.push(R(h.P, h.c.start, h.c.end, 3, h.P.id + ':' + h.c.name)); }
      if (!pool.length) for (const P of streams) for (const c of P.clips) if (KINDS[st].includes(c.kind)) pool.push(R(P, c.start, c.end, 3, P.id + ':' + c.name));
      const preferStream = pool.length > 0;
      if (cap) {
        const capW = preferStream ? 0.4 : 1;
        if (cap.n === 149 && CAPTURE_RANGES[st]) for (const [a, b, w] of CAPTURE_RANGES[st]) pool.push(R(cap, a, b, w * capW, clipAt(cap, Math.round((a + b) / 2))));
        else for (const c of cap.clips) if (KINDS[st].includes(c.kind) && !c.overlaps) pool.push(R(cap, c.start, c.end, capW, 'capture:' + c.name));
      }
      E.pools[st] = pool.filter((r) => r.b - r.a >= need);
    }
    for (const st of ['idle', 'smile', 'listen', 'think', 'laugh', 'speak']) if (!E.pools[st].length) {
      let fb = STATE_FALLBACK[st]; while (fb && !E.pools[fb].length) fb = STATE_FALLBACK[fb];
      E.pools[st] = fb ? E.pools[fb] : [];
      if (st === 'laugh') E.laughFallback = true;
    }
    if (!E.pools.idle.length) { const P = E.packs[0]; E.pools.idle = [R(P, 0, P.n - 1, 1, P.id + ':take')]; for (const st of STATES) if (!E.pools[st].length) E.pools[st] = E.pools.idle; }
    E.laughFallback = E.laughFallback || !E.packs.some((P) => P.clips.some((c) => c.kind === 'laugh'));
    for (const st of STATES) E.poolInfo[st] = E.pools[st].map((r) => r.id + ' [' + r.a + '-' + r.b + '] w' + +r.w.toFixed(2));
  }
  function restFromPacks(index) {
    let P = E.packs.find((p) => p.id === 'capture') || E.packs[0], frames = P.id === 'capture' && P.n === 149 ? CAPTURE_WARM : P.restFrames, src = P.id + ' warm-smile frames';
    const h = index && index.rest && clipById(index.rest);
    if (h) { P = h.P; frames = []; for (let f = h.c.start; f <= h.c.end; f++) frames.push(f); src = index.rest + ' (index.json rest)'; }
    for (let k = 0; k < 52; k++) E.floor[k] = FLOOR_SKIP.test(BS[k]) ? 0 : median(frames.map((f) => P.data[f * N + B0 + k]));
    E.restSrc = src; E.restHead = (P.headRest || [0, 0, 0]).slice();
    // her real closed resting mouth (the warm-smile frame with the smallest lip gap): used for silences while speaking
    let bf = frames[0]; for (const f of frames) if (P.data[f * N + MO] < P.data[bf * N + MO]) bf = f;
    E.closed = { P, f: bf, src: bf, jaw: 0, word: 'rest' }; readFrame(P, bf, E.closedVec);
  }
  function setRest(w, src = 'setRest') {
    if (!w) return;
    for (let k = 0; k < 52; k++) E.floor[k] = !FLOOR_SKIP.test(BS[k]) && Number.isFinite(+w[BS[k]]) ? clamp(+w[BS[k]], 0, 1) : 0;
    E.restSrc = src;
  }

  function setState(name) {
    if (!STATES.includes(name)) throw new Error('perform: unknown state ' + name);
    if (name !== 'speak' && speech) { const s = speech; speech = null; if (s.onEnd) s.onEnd(); }
    state = name; if (!E.packs.length) return;
    body.setPool(E.pools[name], name === 'speak' ? 'body' : 'full', name === 'speak' ? [0.6, 1.8] : [0.9, 2.6]);
  }

  function speak(o = {}) {
    if (typeof o === 'string') o = E.lines[o] ? { lineId: o } : { text: o };
    if (!E.packs.length) return null;
    const rec = (o.lineId && E.lines[o.lineId]) || null;
    const text = o.text || (rec && (rec.spoken || rec.text)) || '';
    const envStr = typeof o.envelope === 'string' ? o.envelope : Array.isArray(o.envelope) ? o.envelope : rec && rec.env ? rec.env : null;
    const dur = o.duration || (rec && rec.dur) || (envStr ? envStr.length * 0.02 : 0);
    const words = Array.isArray(o.words) && o.words.length ? o.words : timeWords(text, envStr, dur);
    const keys = lineKeys(words); if (!keys.length) return null;
    const track = new LipTrack(E.vlib, keys, rng, E.closed);
    const live = typeof o.envelope === 'function' ? o.envelope : null;
    const after = o.after || (state === 'speak' ? (speech && speech.after) || 'idle' : state);
    if (speech && speech.onEnd) { const s = speech; speech = null; s.onEnd(); }
    speech = { lineId: o.lineId || null, track, dur: Math.max(dur, track.end), getTime: typeof o.getTime === 'function' ? o.getTime : null, t0: clock,
      env: envStr && typeof envStr === 'string' ? levels(envStr) : envStr ? Float32Array.from(envStr) : null, live, quiet: 0, lastLoud: -1, after, onEnd: o.onEnd };
    state = 'speak'; body.setPool(E.pools.speak, 'body', [0.6, 1.8]);
    return { lineId: speech.lineId, duration: speech.dur, keys: track.keys.map(({ t0, t1, v, ph, ex }) => ({ t0, t1, v, ph, frame: ex ? ex.P.id + '@' + ex.f : null })) };
  }
  function stopSpeaking() { if (!speech) return; const s = speech; speech = null; setState(s.after || 'idle'); if (s.onEnd) s.onEnd(); }

  function replay(packName, o = {}) {
    const id = String(packName || 'capture').replace(/\.json$/, '');
    const P = E.packs.find((p) => p.id === id); if (!P) return false;
    replayS = { P, t0: null, loop: !!o.loop, raw: !!o.raw, back: state, onEnd: o.onEnd }; return true;
  }

  // flat vector -> pose (rest floor, jaw from the lip gap, gaze kept level and near the viewer)
  function makePose(v, t, src, raw) {
    const a3 = (i) => [v[i], v[i + 1], v[i + 2]];
    const bs = {};
    // rest floor: her warm resting smile with the real captured weight added on top (capture weights are 0 at her low-energy rest)
    for (let k = 0; k < 52; k++) { const w = clamp(v[B0 + k], 0, 1), r = E.floor[k]; bs[BS[k]] = raw ? w : r + w * (1 - r); }
    const gL = [v[G0], v[G0 + 1]], gR = [v[G0 + 2], v[G0 + 3]];
    return {
      t, state, head: { rot: a3(0), pos: a3(3) }, neck: { rot: a3(6) }, chest: { rot: a3(9), pos: a3(12) },
      shoulders: { liftL: v[21], liftR: v[22], L: a3(15), R: a3(18) },
      jaw: clamp((v[MO] - E.moLo) / Math.max(1e-4, E.moHi - E.moLo), 0, 1), bs, gaze: { L: gL, R: gR }, lids: { L: v[LID0], R: v[LID0 + 1] },
      mouth: { open: v[MO] }, clip: src.clip, frame: src.frame, pack: src.pack, src,
    };
  }

  function sample(t) {
    if (!E.packs.length) return null;
    const dt = lastT == null ? 0 : clamp(t - lastT, 0, 0.1); lastT = t; clock += dt;
    // gaze limit eases between states (think may glance further)
    if (replayS) {
      const r = replayS; if (r.t0 == null) r.t0 = clock;
      let f = (clock - r.t0) * r.P.fps;
      if (f > r.P.n - 1) { if (r.loop) { f %= r.P.n - 1; } else { replayS = null; setState(r.back || 'idle'); if (r.onEnd) r.onEnd(); return sample(t); } }
      const D = r.P.data; if (r.raw) r.P.data = r.P.rawData; readFrame(r.P, f, comp); r.P.data = D; const fr = Math.round(f);
      outV.set(comp); haveOut = true;
      return makePose(comp, t, { clip: clipAt(r.P, fr), frame: fr, pack: r.P.id, replay: true }, r.raw);
    }
    body.step(dt, clock);
    comp.set(body.value());
    // mouth layer: her real viseme frames while she speaks, her real closed resting mouth in silences / before / after the line
    // (also over speech footage played in a quiet state: the real body moves, the mouth is her real closed resting mouth)
    const m = body.main(), inSpeak = E.pools.speak.includes(m.r), talking = m.P.talk[clamp(Math.round(m.pos), 0, m.P.n - 1)];
    const target = speech || state === 'speak' || inSpeak || talking ? 1 : 0;
    mouthW += (target - mouthW) * (1 - Math.exp(-dt / 0.08));
    let key = null, tau = 0;
    if (mouthW > 1e-4) {
      mv.set(E.closedVec);
      if (speech) {
        tau = (speech.getTime ? speech.getTime() : clock - speech.t0) + LEAD;
        const ki = speech.track.at(tau), w = speech.track.weight(tau); key = ki >= 0 ? speech.track.keys[ki] : null;
        // silence in the real recording (or the live level) shuts her lips
        let quiet = 0;
        if (speech.live) { const lv = +speech.live() || 0; if (lv >= 2 / 15) speech.lastLoud = clock; quiet = clock - speech.lastLoud > 0.08 && speech.lastLoud >= 0 ? 1 : 0; }
        else if (speech.env) { const e = speech.env, F = 0.02, at = (s) => { const i = Math.floor(s / F); return i >= 0 && i < e.length ? e[i] : 0; };
          quiet = at(tau - 0.05) < 2 / 15 && at(tau) < 2 / 15 && at(tau + 0.05) < 2 / 15 && tau > speech.track.start ? 1 : 0; }
        speech.quiet += (quiet - speech.quiet) * (1 - Math.exp(-dt / 0.05));
        const ww = w * (1 - speech.quiet);
        for (const c of MOUTH) mv[c] = E.closedVec[c] + (speech.track.out[c] - E.closedVec[c]) * ww;
        if (tau > speech.dur + 0.25 && (!speech.getTime || tau > speech.track.end + 0.25)) { const s = speech; speech = null; setState(s.after || 'idle'); if (s.onEnd) s.onEnd(); }
      }
      for (const c of MOUTH) comp[c] += (mv[c] - comp[c]) * mouthW;
    }
    // slew limit: never faster than her fastest real frame-to-frame change of that channel (joins, fades and lip moves included)
    if (!haveOut || dt <= 0) { outV.set(comp); haveOut = true; }
    else for (let c = 0; c < N; c++) { const lim = E.rate[c] * dt * SLEW, d = comp[c] - outV[c]; outV[c] += d > lim ? lim : d < -lim ? -lim : d; }
    const fr = Math.round(m.pos);
    return makePose(outV, t, { clip: m.r.id, frame: fr, pack: m.P.id, dir: m.dir, blend: !!body.nxt, mouthW: +mouthW.toFixed(3),
      lips: key ? key.v + (key.ex ? ' ' + key.ex.P.id + '@' + key.ex.f : '') : '', tau: speech ? +tau.toFixed(3) : null }, false);
  }

  function debug() {
    const m = body.cur ? body.main() : null;
    return { state, clip: m ? m.r.id : null, frame: m ? +m.pos.toFixed(2) : null, pack: m ? m.P.id : null, dir: m ? m.dir : 0, blend: !!body.nxt,
      speaking: !!speech, lineId: speech ? speech.lineId : null, replay: replayS ? replayS.P.id : null, mouthLayer: +mouthW.toFixed(3),
      rest: E.restSrc, packs: E.packs.map((P) => ({ id: P.id, fps: P.fps, frames: P.n, notes: P.notes })), failed: E.failed.slice(),
      pools: E.poolInfo, laughFallback: E.laughFallback, visemes: Object.fromEntries(Object.entries(E.vlib).map(([v, l]) => [v, l.map((e) => e.P.id + '@' + e.f)])),
      lines: Object.keys(E.lines).length, transitions: body.log.slice(-20) };
  }

  const api = {
    load, setState, speak, stopSpeaking, sample, debug, replay, setRest,
    get ready() { return loaded; }, get state() { return state; }, get speaking() { return !!speech; },
    get rest() { return { head: { rot: E.restHead.slice(), pos: [0, 0, 0] }, bs: Object.fromEntries(BS.map((b, k) => [b, E.floor[k]])), src: E.restSrc }; },
    hasLine: (id) => !!E.lines[id], channels: CH, _E: E, _body: body,
  };
  const _load = load; api.load = (u) => (loaded = _load(u));
  return api;
}
