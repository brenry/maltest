// Mallory's live face and body. Her real stream frame is the picture; mouth shapes come from other real frames of the same clip.
// She is rigged: the frame is cut into three layers on the graphics card,
//   the room      pack/rig_plate.jpg, the real room with her taken out (filled from the room pixels around her), the back plate
//   her           a 3D mesh (pack/rig_mesh.json): the 468 tracked landmarks of her face joined to a grid over hair, neck, shoulders,
//                 torso and arms, with depth measured by a depth model, textured with the real frame and skinned to a small skeleton:
//                 chest (lean, sway, twist about the hips) -> neck -> head (yaw, pitch, roll), shoulders (shrug, breath), hair (lags)
//   the microphone  the real microphone and its arm, a fixed front layer that never follows her
// On that rig she drifts between resting postures, nods, shakes, tilts, leans, laughs and shrugs with human timing (eyes lead,
// head follows, chest and shoulders follow, hair lags), follows the visitor's pointer with eyes and head, and moves her head with
// the loudness of her voice. Eyelids, brows, smile, gaze and the real mouth shapes are applied in the texture of the rigged head.
// Nothing of her is invented: every pixel of her is a pixel of the real frames, only moved.
//
// createAvatar(canvas, { packUrl }) -> { ready, speak(env, clock, mood), stopSpeaking(), mouthAt(env, t), pose(overrides), lookAt(x, y, seconds),
//                                        gesture(name, strength), setPosture(name), posture, gestures, postures, limits, stats, shown, moving }
//   Where she looks, when she blinks and the small motion of her resting head come from app/gaze.js (avatar.gaze; the limits are
//   measured on the real clip): eyes on the viewer, level or slightly down, never up; brief glances away that come back by themselves.
//   env   loudness of the spoken line, one hex digit (0-f) per 20 ms
//   clock function returning the playback time of that line in seconds

import { createGaze, LIMITS as GAZE } from './gaze.js';

const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('missing ' + src)); i.src = src; });

/** Mouth opening 0..1 wanted at time t of a line: the loudness slightly ahead of the sound, since lips move before the voice. */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  const x = v(a) * (1 - f) + v(a + 1) * f;
  return Math.pow(x, 0.75);
}

// Face geometry of the base frame, in stage pixels (measured by the face tracker on the real frame).
const FACE = {
  axis: -0.21,                                   // her head is tilted: angle of the line through both eyes
  eyes: [[974, 317, 27, 8.5], [1092, 292, 25, 8.5]],   // centre x, y, half-width, half-height of each eye opening
  iris: [[972, 317], [1090, 291]],
  brows: [[962, 281], [1096, 250]],
  corners: [[1015, 431], [1110, 410]],           // mouth corners
  cheeks: [[972, 392], [1130, 360]],
  head: [1045, 340, 155, 205], pivot: [1075, 520],
  chest: [950, 720, 230, 260], shoulders: [985, 760, 470, 330],
  hair: [848, 505, 80, 100],                     // the lock of hair that hangs in front of her shoulder
};
const SW = 1920, SH = 1080;                      // the stage frame; the canvas shows its top 960 rows
const LOOK_REACH = [25, 12, 0.42];               // gaze: how far a move of the iris reaches along and across the eye (stage pixels), and the inner part that moves whole

// The skeleton, in stage pixels (x right, y down, z toward the camera; z in landmark units: her nose tip is near +64, the axis of her head near -92).
const BONES = {
  hip: [1010, 1500, -70],                        // chest turns about her hips, below the picture
  neck: [1076, 592, -95],                        // neck base, between the collar bones
  skull: [1066, 452, -92],                       // where the skull sits on the spine, behind the jaw
  headC: [1045, 340],
};
// How far each bone may go before the single real view stops looking photographic (found by rendering the extremes and looking).
const LIMITS = { headYaw: 12, headPitch: 8, headRoll: 8, lean: 5, sway: 3, twist: 5, shrug: 1 };
const CM = 18;                                   // stage pixels per centimetre at her face (her face is about 14 cm wide)
const SHRUG_PX = 26;                             // a full shrug lifts the shoulders this far

// ---- the three layers -------------------------------------------------------------------------------------------------------
const QUAD_V = 'attribute vec2 a; varying vec2 v; void main(){ v = vec2(a.x * .5 + .5, .5 - a.y * .5); gl_Position = vec4(a, 0., 1.); }';
// the room: back plate with camera parallax from the room's own depth, lights never perfectly steady
const PLATE_F = `precision highp float;
uniform sampler2D TP, RD; uniform vec2 R, C, FL; varying vec2 v;
float ell(vec2 p, vec4 e) { return length((p - e.xy) / e.zw); }
float room(vec2 p) { return texture2D(RD, clamp(p / vec2(${SW}., ${SH}.), .002, .998)).r * 2. - 1.; }
void main() {
  vec2 o = v * R, border = min(o, R - o);
  vec2 cam = C * smoothstep(0., 70., min(border.x, border.y));
  vec2 p = o - cam * room(o); p = o - cam * room(p); p = o - cam * room(p);
  vec3 c = texture2D(TP, p / vec2(${SW}., 964.)).rgb;
  float led = exp(-pow((p.x - 318.) / 190., 2.)) * (1. - smoothstep(520., 660., p.y));
  float pc = 1. - smoothstep(.4, 1., ell(p, vec4(1500., 860., 170., 190.)));
  gl_FragColor = vec4(c * (1. + FL.x * led + FL.y * pc), 1.);
}`;
// the microphone: the real pixels, cut out by its matte, in front of everything; it only shifts with the camera
const MIC_F = `precision highp float;
uniform sampler2D TS, M; uniform vec2 R, C; varying vec2 v;
void main() {
  vec2 o = v * R, border = min(o, R - o);
  vec2 p = o - C * .55 * smoothstep(0., 70., min(border.x, border.y));
  float a = texture2D(M, p / vec2(${SW}., ${SH}.)).g;
  if (a < .004) discard;
  gl_FragColor = vec4(texture2D(TS, p / vec2(${SW}., ${SH}.)).rgb, a);
}`;
// her: every vertex is carried by chest, neck and head (soft weights), lifted by the shoulders, pushed by the breath, and the
// hanging hair lags behind; then the camera looks at the result in true perspective
const HER_V = `attribute vec3 aP; attribute vec4 aW; attribute vec2 aX;
uniform mat4 MC, MN, MH; uniform vec4 S; uniform vec3 CAM; uniform vec2 C, HS;
varying vec2 v;
void main() {
  float D = CAM.z;
  vec3 m = vec3(CAM.xy + (aP.xy - CAM.xy) * (D - aP.z) / D, aP.z);          // where this point of her really is in space
  float torso = 1. - aW.x;
  float bw = exp(-pow((aP.x - 1000.) / 270., 2.) - pow((aP.y - 770.) / 240., 2.)) * torso;
  m.y -= aW.z * S.x + aW.w * S.y + S.z * (1.5 * bw + .9 * (aW.z + aW.w));  // shrug, and the breath lifting chest and shoulders
  m.z += S.z * 5. * bw;
  m.xy += HS * aX.x;                                                          // hair that hangs free swings behind the head
  vec4 p = vec4(m, 1.);
  vec3 P = (MC * p).xyz * (1. - aW.x - aW.y) + (MN * p).xyz * aW.y + (MH * p).xyz * aW.x;
  vec2 s = CAM.xy + (P.xy - CAM.xy) * D / (D - P.z) + C * aX.y;
  v = aP.xy;
  gl_Position = vec4(s.x / ${SW / 2}. - 1., 1. - s.y / 480., clamp(-P.z / 1200., -1., 1.), 1.);
}`;
const HER_F = `precision highp float;
uniform sampler2D T, M, TP; uniform vec2 G; uniform float BL, SM, BR;
varying vec2 v;
const vec2 AX = vec2(${Math.cos(FACE.axis).toFixed(4)}, ${Math.sin(FACE.axis).toFixed(4)});
const vec2 UP = vec2(AX.y, -AX.x);
// eyelid: the skin just above the eye is stretched down over the opening, so the lash line travels to the lower lid
vec2 lid(vec2 q, vec4 e) {
  vec2 d = q - e.xy; float x = dot(d, AX), y = dot(d, UP);
  float o = e.w * sqrt(max(0., 1. - (x * x) / (e.z * e.z)));
  float top = o + 15., edge = mix(o, -o * .85, BL);
  if (y < edge || y > top || o <= 0.) return q;
  float src = o + (y - edge) * 15. / (top - edge);
  return q + UP * (src - y);
}
vec2 push(vec2 q, vec2 c, vec2 s, vec2 by) { vec2 d = q - c; vec2 l = vec2(dot(d, AX), dot(d, UP)) / s; return q - by * exp(-dot(l, l)); }
// the iris moved by g pixels (x toward screen right along the eye, y down): everything within its radius moves as one piece,
// the move fades out toward the eye corners and the lids, never folding the picture over itself
vec2 slide(vec2 q, vec2 c, vec2 g) {
  vec2 by = AX * g.x - UP * g.y, d = q - c - by;
  float r = length(vec2(dot(d, AX) / ${LOOK_REACH[0].toFixed(1)}, dot(d, UP) / ${LOOK_REACH[1].toFixed(1)}));
  return q - by * (1. - smoothstep(${LOOK_REACH[2].toFixed(2)}, 1., r));
}
void main() {
  float a = texture2D(M, vec2(v.x, min(v.y, 961.)) / vec2(${SW}., ${SH}.)).r;
  if (a < .004) discard;
  vec2 q = v;
  // smile: mouth corners up and out, cheeks rise with it; brows: lifted on stressed words
  q = push(q, vec2(${FACE.corners[0]}.), vec2(26.), (UP * 3.6 - AX * 2.6) * SM);
  q = push(q, vec2(${FACE.corners[1]}.), vec2(26.), (UP * 3.6 + AX * 2.6) * SM);
  q = push(q, vec2(${FACE.cheeks[0]}.), vec2(40., 30.), UP * 1.8 * SM);
  q = push(q, vec2(${FACE.cheeks[1]}.), vec2(40., 30.), UP * 1.8 * SM);
  q = push(q, vec2(${FACE.brows[0]}.), vec2(36., 15.), UP * 4.2 * BR);
  q = push(q, vec2(${FACE.brows[1]}.), vec2(36., 15.), UP * 4.2 * BR);
  q = lid(q, vec4(${FACE.eyes[0].map((n) => n.toFixed(1))}));
  q = lid(q, vec4(${FACE.eyes[1].map((n) => n.toFixed(1))}));
  // gaze: the iris slides inside the eye opening, whole (iris, pupil and the light in it keep their shape); the white beside it gives way
  q = slide(q, vec2(${FACE.iris[0]}.), G * (1. - BL));
  q = slide(q, vec2(${FACE.iris[1]}.), G * (1. - BL));
  vec3 c = texture2D(T, vec2(q.x, min(q.y, 957.5)) / vec2(${SW}., 960.)).rgb;
  // her edge in the frame is a few pixels of her mixed with the wall behind her. The wall's share (the room plate at the same
  // spot) is taken out here and the room she now stands in front of is added back by the blend: sitting still this gives back
  // the camera's own pixel exactly, and when she moves her old outline does not stay behind on the wall.
  vec3 room = texture2D(TP, vec2(v.x, min(v.y, 961.)) / vec2(${SW}., 964.)).rgb;
  gl_FragColor = vec4(max(c - (1. - a) * room, 0.), a);
}`;

// ---- small maths ------------------------------------------------------------------------------------------------------------
// smooth wandering value in -1..1: a few slow sine waves that never line up
const wander = (t, a, b, c) => (Math.sin(t * a) + Math.sin(t * b + 1.7) * 0.6 + Math.sin(t * c + 4.1) * 0.35) / 1.95;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const rnd = (a, b) => a + Math.random() * (b - a);
const sm = (x) => { x = clamp(x, 0, 1); return x * x * x * (x * (x * 6 - 15) + 10); };              // ease in and out
const hold = (s, rise, until, fall) => (s <= 0 ? 0 : sm(s / rise) * (1 - sm((s - until) / fall)));   // go, stay, come back
const ring = (s, hz, decay, a = 0.12) => (s <= 0 ? 0 : sm(s / a) * Math.exp(-decay * s) * Math.sin(6.2832 * hz * s));   // a movement that repeats and dies away
const RAD = Math.PI / 180;
const mul = (a, b) => { const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  return o; };
// rotation: yaw (nose to screen right), pitch (nose down), roll (clockwise on screen), in degrees
function R3(yaw, pitch, roll) {
  const cy = Math.cos(yaw * RAD), sy = Math.sin(yaw * RAD), cx = Math.cos(pitch * RAD), sx = Math.sin(pitch * RAD), cz = Math.cos(roll * RAD), sz = Math.sin(roll * RAD);
  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy], Rx = [1, 0, 0, 0, cx, sx, 0, -sx, cx], Rz = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  const m3 = (a, b) => { const o = []; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) o.push(a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]); return o; };
  return m3(Ry, m3(Rx, Rz));
}
function fromRows(r, p, scale = 1, move = [0, 0, 0]) {
  const o = new Float32Array(16);
  for (let i = 0; i < 3; i++) { for (let j = 0; j < 3; j++) o[j * 4 + i] = r[i * 3 + j] * scale;
    o[12 + i] = p[i] - (r[i * 3] * p[0] + r[i * 3 + 1] * p[1] + r[i * 3 + 2] * p[2]) * scale + move[i]; }
  o[15] = 1; return o;
}

// ---- resting postures and gestures ------------------------------------------------------------------------------------------
// offsets from the pose of the real frame: lean, sway in cm (toward the camera, to screen right), the rest in degrees
const POSTURES = {
  upright:      { lean: 0.4, sway: 0.0, twist: 0.0, yaw: 0.0, pitch: 0.0, roll: 0.0, shrug: 0 },
  leaning_in:   { lean: 3.1, sway: -0.7, twist: 1.2, yaw: -1.0, pitch: 1.6, roll: -1.6, shrug: 0.06 },
  relaxed_back: { lean: -2.6, sway: 0.9, twist: -1.4, yaw: 1.4, pitch: 0.6, roll: 1.4, shrug: -0.1 },   // sitting back she tucks her chin a little: her face stays on the viewer
  head_tilted:  { lean: 0.9, sway: -0.9, twist: -0.8, yaw: 2.4, pitch: 0.6, roll: 4.6, shrug: 0.03 },
};
// each gesture adds to the bones for a short time; h, c, s are its own clock for head, chest and shoulders:
// the head starts, the chest follows 80 ms later, the shoulders 140 ms later (overlap). k is the strength, d the side (+1 / -1).
const GESTURES = {
  nod:       { dur: 1.7, f(o, h, c, s, k, d) { o.pitch += 5.4 * k * ring(h, 2.0, 2.3); o.roll += 0.5 * k * d * ring(h, 2.0, 2.3); o.lean += 0.45 * k * ring(c, 2.0, 2.3); o.shL -= 0.05 * k * ring(s, 2.0, 2.3); o.shR -= 0.04 * k * ring(s, 2.0, 2.3); } },
  shake:     { dur: 1.8, f(o, h, c, s, k, d) { o.yaw += 7.5 * k * d * ring(h, 2.25, 1.9); o.roll += 0.7 * k * ring(h - 0.05, 2.25, 1.9); o.twist += 0.9 * k * d * ring(c, 2.25, 1.9); o.pitch += 0.8 * k * hold(h, 0.3, 0.9, 0.6); } },
  tilt:      { dur: 2.3, f(o, h, c, s, k, d) { const a = hold(h, 0.42, 1.25, 0.7); o.roll += 5.8 * k * d * a; o.yaw += 1.8 * k * d * a; o.sway -= 0.5 * k * d * hold(c, 0.5, 1.25, 0.8); o.shL += 0.07 * k * (d > 0 ? 1 : 0.3) * hold(s, 0.5, 1.2, 0.8); o.brow += 0.25 * k * a; } },
  lean_in:   { dur: 3.0, f(o, h, c, s, k, d) { const a = hold(c, 0.6, 1.9, 0.9); o.lean += 3.4 * k * a; o.pitch += 1.4 * k * hold(h, 0.45, 1.9, 0.9) - 1.0 * k * ring(h, 0.9, 2.5, 0.2); o.brow += 0.45 * k * hold(h, 0.3, 1.2, 0.8); o.roll -= 1.0 * k * d * a; o.shL += 0.08 * k * hold(s, 0.6, 1.9, 0.9); o.shR += 0.05 * k * hold(s, 0.6, 1.9, 0.9); } },
  lean_back: { dur: 3.0, f(o, h, c, s, k, d) { const a = hold(c, 0.7, 1.9, 0.9); o.lean -= 3.0 * k * a; o.pitch += 1.6 * k * hold(h, 0.5, 1.9, 0.9); o.roll += 1.2 * k * d * a; o.sway += 0.5 * k * d * a; o.shL -= 0.1 * k * hold(s, 0.7, 1.9, 0.9); o.shR -= 0.08 * k * hold(s, 0.7, 1.9, 0.9); } },
  laugh:     { dur: 2.3, f(o, h, c, s, k, d) { const a = hold(h, 0.22, 1.2, 0.9), b = Math.exp(-1.5 * Math.max(0, s)) * sm(s / 0.15) * (0.5 - 0.5 * Math.cos(6.2832 * 4.7 * Math.max(0, s)));
               o.pitch += 1.4 * k * a + 1.1 * k * ring(h, 4.7, 1.5); o.roll += 1.6 * k * d * a; o.lean -= 1.3 * k * hold(c, 0.3, 1.2, 0.9); o.shL += 0.42 * k * b; o.shR += 0.36 * k * b * (0.8 + 0.2 * Math.cos(9 * s));
               o.smile += 0.6 * k * a; o.squint += 0.42 * k * a; o.brow += 0.2 * k * a; } },
  shrug:     { dur: 1.7, f(o, h, c, s, k, d) { const a = hold(s, 0.26, 0.62, 0.6); o.shL += 1.0 * k * a; o.shR += 0.84 * k * hold(s - 0.04, 0.26, 0.62, 0.6); o.roll += 3.0 * k * d * hold(h, 0.3, 0.7, 0.6); o.pitch += 0.8 * k * hold(h, 0.3, 0.7, 0.6); o.brow += 0.7 * k * hold(h, 0.2, 0.7, 0.5); o.lean -= 0.4 * k * hold(c, 0.3, 0.7, 0.6); } },
  think:     { dur: 2.9, look: [-0.5, 0.65, 1.3], f(o, h, c, s, k, d) { const a = hold(h, 0.5, 1.9, 0.8); o.yaw -= 3.6 * k * d * a; o.roll += 3.2 * k * d * a; o.pitch += 1.6 * k * a; o.lean -= 0.7 * k * hold(c, 0.7, 1.9, 0.9); o.brow += 0.3 * k * a; o.smile -= 0.15 * k * a; } },
  perk_up:   { dur: 2.0, f(o, h, c, s, k, d) { const a = hold(h, 0.24, 0.9, 0.9), over = ring(h, 1.6, 3.2, 0.1); o.pitch += 0.6 * k * a + 0.6 * k * over; o.lean += 1.5 * k * hold(c, 0.3, 0.9, 0.9) + 0.4 * k * ring(c, 1.6, 3.2, 0.1); o.brow += 0.85 * k * hold(h, 0.16, 0.7, 0.7); o.smile += 0.45 * k * a; o.shL += 0.16 * k * hold(s, 0.25, 0.5, 0.8); o.shR += 0.12 * k * hold(s, 0.25, 0.5, 0.8); o.roll -= 0.8 * k * d * a; } },
};
const BONE_KEYS = ['headYaw', 'headPitch', 'headRoll', 'lean', 'sway', 'twist', 'shrugL', 'shrugR'];
// everything at rest: the picture exactly as the camera took it (used by pose({ rest: true, ... }) for checking single bones)
const REST = { x: 0, y: 0, rot: 0, zoom: 0, breath: 0, blink: 0, smile: 0, brow: 0, camX: 0, camY: 0, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0, hair: 0, hairY: 0, led: 0, pc: 0,
  headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, sway: 0, twist: 0, shrugL: 0, shrugR: 0 };
// Owner order: no bending or stretching of the photo. Until the real 3D head replaces this picture she holds still;
// only her eyelids and her real mouth frames move. pose({ morph: true, ... }) lifts it for checking.
const NO_MORPH = true;
const STILL = { x: 0, y: 0, rot: 0, zoom: 0, breath: 0, smile: 0, brow: 0, camX: 0, camY: 0, yaw: 0, pitch: 0, gazeX: 0, gazeY: 0, hair: 0, hairY: 0,
  headYaw: 0, headPitch: 0, headRoll: 0, lean: 0, sway: 0, twist: 0, shrugL: 0, shrugR: 0 };

// ---- where she looks (every number measured on the real clip, see _out/gaze-real-stats.json and _out/gaze-progress.md) -----------
// The base picture (real frame 14) is a glance aside: her irises sit 6.5 % of the eye width toward screen left and 8.5 % above
// the line through the eye corners (the top tenth of the clip), lids wide (0.32 of the eye width), chin 8.5 deg up, head rolled
// 12.9 deg. In the real frames where her face is on the viewer (72-77) the irises sit at -0.5 % and +3.6 %, the lids at 0.24, the
// chin at 4.7 deg, roll 8.4, yaw 0.1. LOOK carries the rest state from the first to the second and keeps everything she does
// inside what the clip shows. Positive gaze / pitch here means DOWN, positive yaw / gaze x means toward screen right.
const LOOK = {
  iris: [6.5, 3.0],                               // rest: the irises moved this many stage pixels to screen right and down
  lid: 0.18, lidDown: 0.16,                       // rest: upper lids lowered this far (0 as shot, 1 shut); they lower more when she looks down
  head: { yaw: 1.2, pitch: 3.8, roll: 4.5 },     // rest: head turned this far from the base frame (only while the rig may move her)
  yaw: [-1.5, 12], pitch: [1, 8], roll: [-2.3, 8],   // hard window for the head, degrees from the base frame = the range of the real clip; pitch 1 = chin 7.5 deg, never above the base frame
  speed: { yaw: 22, pitch: 40, roll: 21 },        // fastest the head may turn, deg/s (fastest of the calm part of the real clip)
  aside: 0.35,                                    // a look to the side is always this much of a look down as well
};
// a limit with a soft shoulder: values well inside pass unchanged, values beyond lo..hi never get past it
const soft = (x, lo, hi, k = 1.2) => (x > hi - k ? hi - k + k * Math.tanh((x - hi + k) / k) : x < lo + k ? lo + k - k * Math.tanh((lo + k - x) / k) : x);

export function createAvatar(canvas, { packUrl }) {
  const W = canvas.width, Hh = canvas.height;
  const comp = document.createElement('canvas'); comp.width = W; comp.height = Hh;
  const ctx = comp.getContext('2d');
  const still = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
  const calm = still ? 0.35 : 1;
  let gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false, depth: true }), flat = null;
  let P = null, tex = {}, quadBuf = null, meshBuf = null, idxBuf = null, nIdx = 0, rigOn = false;
  if (gl) {
    try {
      const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
      const prog = (vs, fs, attrs, names) => { const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, fs));
        attrs.forEach((n, i) => gl.bindAttribLocation(pr, i, n));
        gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
        return { pr, u: Object.fromEntries(names.map((n) => [n, gl.getUniformLocation(pr, n)])) }; };
      P = { plate: prog(QUAD_V, PLATE_F, ['a'], ['TP', 'RD', 'R', 'C', 'FL']),
            her: prog(HER_V, HER_F, ['aP', 'aW', 'aX'], ['T', 'M', 'TP', 'G', 'BL', 'SM', 'BR', 'MC', 'MN', 'MH', 'S', 'CAM', 'C', 'HS']),
            mic: prog(QUAD_V, MIC_F, ['a'], ['TS', 'M', 'R', 'C']) };
      quadBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.viewport(0, 0, W, Hh);
    } catch (err) { console.warn('Mallory: moving picture unavailable, showing the flat one.', err); gl = null; }
  }
  // a canvas that was already claimed for WebGL cannot draw flat pictures: swap in a fresh copy of it
  const goFlat = () => { gl = null; flat = canvas.getContext('2d'); if (!flat) { const c2 = canvas.cloneNode(); canvas.replaceWith(c2); canvas = c2; flat = c2.getContext('2d'); } drawn = ''; };
  const mkTex = (unit, image) => { const x = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x);
    for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
    if (image) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, image);
    return x; };

  let man, stage, mouthAtlas, fillImg = null, fillAt = [0, 0], ladder = [];
  let shown = null, line = null, open = 0, vel = 0, mood = 'smile', last = 0, t = 0, forced = {}, drawn = '';
  let blink = 0;                                                   // 0..1, from app/gaze.js
  let energy = 0, prevLoud = 0, brow = 0, smile = 0.35, nod = 0, nodVel = 0, spoke = -10;
  let loudFast = 0, loudSlow = 0, quiet = 0, fps = 60, cpu = 0, frames = 0;

  // ---- where the visitor is: pointer position (or the tilt of a phone), -1..1 across the picture -------------------------------
  const ptr = { x: 0, y: 0, at: -100, on: false, movedAt: -100 };       // on = a pointer is over the page right now
  const tilt = { x: 0, y: 0, bx: null, by: null, on: false };
  const camE = { x: 0, y: 0 };                                          // eased camera offset
  if (gl) {
    const where = (e) => {
      const b = canvas.getBoundingClientRect(); if (!b.width) return;
      const x = clamp((e.clientX - (b.left + b.width / 2)) / (b.width / 2), -1.4, 1.4), y = clamp((e.clientY - (b.top + b.height * 0.36)) / (b.height / 2), -1.4, 1.4);
      if (Math.hypot(x - ptr.x, y - ptr.y) > 0.01) ptr.movedAt = t;
      ptr.x = x; ptr.y = y; ptr.at = t; ptr.on = true;
    };
    addEventListener('pointermove', where, { passive: true }); addEventListener('pointerdown', where, { passive: true });
    document.documentElement.addEventListener('pointerleave', () => { ptr.on = false; }); addEventListener('blur', () => { ptr.on = false; });
    // phones: tilting the phone moves the camera. The resting way of holding it is learned slowly, so only changes count.
    const onTilt = (e) => {
      if (e.gamma == null || e.beta == null) return;
      if (tilt.bx == null) { tilt.bx = e.gamma; tilt.by = e.beta; }
      tilt.bx += (e.gamma - tilt.bx) * 0.004; tilt.by += (e.beta - tilt.by) * 0.004;
      tilt.x = clamp((e.gamma - tilt.bx) / 14, -1, 1); tilt.y = clamp((e.beta - tilt.by) / 14, -1, 1); tilt.on = true;
    };
    const DO = window.DeviceOrientationEvent;
    if (DO && !still) {
      if (typeof DO.requestPermission === 'function') {            // iOS asks once, and only from a tap
        addEventListener('pointerdown', () => { DO.requestPermission().then((s) => { if (s === 'granted') addEventListener('deviceorientation', onTilt, { passive: true }); }).catch(() => {}); }, { once: true });
      } else addEventListener('deviceorientation', onTilt, { passive: true });
    }
  }

  // ---- attention: where she looks. Eyes jump first, the head follows a moment later, swings a little too far and settles. ------
  // The model lives in app/gaze.js (the same one the film player and the 3D stage can read): fixations, small quick saccades,
  // glances that return to the viewer, blinks, and the slow drift of a resting head, all inside what the real clip shows.
  const gaze = createGaze({ reduced: still });
  const att = { due: -1, seenX: 9, seenY: 9, ptrNext: 0 };
  const eye = { x: 0, y: 0 }, head = { x: 0, y: 0, roll: 0 };
  let gz = gaze.sample;
  const look = (x, y, hold_) => gaze.lookAt(x, y, hold_);        // never above the camera, away for 2.4 s at most (gaze.js sees to both)
  function attend() {
    if (!line) {
      const fresh = ptr.on && t - ptr.movedAt < 0.25, moved = Math.hypot(ptr.x - att.seenX, ptr.y - att.seenY);
      // the pointer went somewhere new: notice it after a human reaction time, then look where it is by then
      if (fresh && moved > 0.22 && att.due < 0 && t - spoke > 0.5) att.due = t + rnd(0.2, 0.42);
      if (att.due >= 0 && t >= att.due) {
        att.due = -1;
        // she does not chase the pointer. Only when it goes down toward the chat, and not often, she glances down after it and comes back.
        // Not while she listens: then her eyes stay on the visitor.
        if (ptr.on) { att.seenX = ptr.x; att.seenY = ptr.y;
          if (ptr.y > 0.3 && t > att.ptrNext && gaze.mode !== 'listening') { look(clamp(ptr.x, -1, 1) * 0.5, clamp(ptr.y * 0.6, 0.3, 0.7), rnd(0.6, 1.2)); att.ptrNext = t + rnd(9, 16); } }
      }
    } else att.due = -1;
    gz = gaze.sample;
    eye.x = gz.gaze.yaw / GAZE.gaze.side; eye.y = gz.gaze.pitch / GAZE.gaze.down;            // -1..1, down is never negative
    head.x = gz.head.yaw / 9; head.y = gz.head.pitch / 6; head.roll = gz.head.roll;          // in the units of pose.yaw / pose.pitch below
    blink = gz.blink;
  }

  // ---- posture: how she sits. She drifts between a few resting postures; the head goes first, the chest follows. ---------------
  const PK = ['lean', 'sway', 'twist', 'yaw', 'pitch', 'roll', 'shrug'];
  const post = { name: 'upright', want: { ...POSTURES.upright }, headAt: 0, chestAt: 0, next: rnd(8, 14), auto: true,
    tgt: Object.fromEntries(PK.map((k) => [k, POSTURES.upright[k]])), val: Object.fromEntries(PK.map((k) => [k, 0])), vel: Object.fromEntries(PK.map((k) => [k, 0])) };
  function setPosture(name, byHerself = false) {
    const p = POSTURES[name]; if (!p) return false;
    post.name = name;
    // never twice exactly the same: each time she settles a little differently
    post.want = { lean: p.lean + rnd(-0.35, 0.35), sway: p.sway + rnd(-0.3, 0.3), twist: p.twist + rnd(-0.5, 0.5), yaw: p.yaw + rnd(-0.7, 0.7), pitch: p.pitch + rnd(-0.5, 0.5), roll: p.roll + rnd(-0.6, 0.6), shrug: p.shrug };
    post.headAt = t + rnd(0.1, 0.2); post.chestAt = t + rnd(0.28, 0.45);
    post.next = t + rnd(8, 20);
    if (byHerself && !line && gz.contact && gaze.mode === 'idle' && Math.random() < 0.6) {       // the eyes lead the move
      look(clamp((post.want.yaw - post.val.yaw) * 0.16 + rnd(-0.15, 0.15), -0.7, 0.7), rnd(0.1, 0.35), rnd(0.5, 1.0));
    }
    return true;
  }
  function settle(dt) {
    if (post.auto && !still && !line && t > post.next && t - spoke > 1.5) {
      const names = Object.keys(POSTURES).filter((n) => n !== post.name);
      setPosture(names[Math.floor(Math.random() * names.length)], true);
    }
    if (t >= post.headAt) for (const k of ['yaw', 'pitch', 'roll']) post.tgt[k] = post.want[k];
    if (t >= post.chestAt) for (const k of ['lean', 'sway', 'twist', 'shrug']) post.tgt[k] = post.want[k];
    for (const k of PK) {                                           // heavy parts move slower; each part has its own pace, so nothing arrives together
      const w = k === 'lean' ? 2.3 : k === 'sway' ? 2.0 : k === 'twist' ? 2.6 : k === 'shrug' ? 1.8 : k === 'roll' ? 3.0 : k === 'yaw' ? 3.5 : 3.2, z = k === 'lean' || k === 'sway' ? 0.85 : 0.72;
      post.vel[k] += (w * w * (post.tgt[k] - post.val[k]) - 2 * z * w * post.vel[k]) * dt; post.val[k] += post.vel[k] * dt;
    }
  }

  // ---- gestures ----------------------------------------------------------------------------------------------------------------
  let acts = [], nextFidget = rnd(12, 22);
  function gesture(name, strength = 1) {
    const g = GESTURES[name]; if (!g) return false;
    const k = clamp(+strength || 0, 0, 1.5) * (still ? 0.3 : 1); if (k <= 0) return false;
    acts = acts.filter((a) => a.name !== name || t - a.t0 > 0.5 * GESTURES[a.name].dur);
    acts.push({ name, t0: t, k, d: Math.random() < 0.5 ? 1 : -1 });
    if (g.look && !line) { const a = acts[acts.length - 1]; look(g.look[0] * a.d, g.look[1], g.look[2]); }
    if (name === 'laugh' || name === 'shrug') gaze.blinkNow();
    return true;
  }
  function act() {
    const o = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, twist: 0, shL: 0, shR: 0, brow: 0, smile: 0, squint: 0 };
    acts = acts.filter((a) => t - a.t0 < GESTURES[a.name].dur);
    for (const a of acts) {
      const g = GESTURES[a.name], s = t - a.t0, part = { yaw: 0, pitch: 0, roll: 0, lean: 0, sway: 0, twist: 0, shL: 0, shR: 0, brow: 0, smile: 0, squint: 0 };
      g.f(part, s, s - 0.08, s - 0.14, a.k, a.d);
      const out = 1 - sm((s - (g.dur - 0.35)) / 0.35);              // whatever is left fades out softly
      for (const k in o) o[k] += part[k] * out;
    }
    return o;
  }

  const ready = (async () => {
    man = await fetch(packUrl + 'manifest.json').then((r) => r.json());
    const rigFiles = gl ? Promise.all([fetch(packUrl + 'rig_mesh.json').then((r) => { if (!r.ok) throw new Error('rig_mesh.json'); return r.json(); }),
      img(packUrl + 'rig_plate.jpg'), img(packUrl + 'rig_matte.webp'), img(packUrl + 'rig_depth.webp'), img(packUrl + 'rig_fill.webp')]).catch((e) => { console.warn('Mallory: rig files missing, showing the flat picture.', e); return null; }) : null;
    [stage, mouthAtlas] = await Promise.all([img(packUrl + man.stage.image), img(packUrl + man.mouth.atlas)]);
    const rig = await rigFiles;
    if (gl && rig) {
      try {
        const [mesh, plate, matte, rdepth, fill] = rig;
        fillImg = fill; fillAt = mesh.fill;
        tex.her = mkTex(0, null); tex.plate = mkTex(1, plate); tex.matte = mkTex(2, matte); tex.room = mkTex(3, rdepth); tex.stage = mkTex(4, stage);
        const n = mesh.n, data = new Float32Array(n * 9);
        for (let i = 0; i < n; i++) { data.set(mesh.v.slice(i * 3, i * 3 + 3), i * 9); data.set(mesh.w.slice(i * 6, i * 6 + 6), i * 9 + 3); }
        meshBuf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
        idxBuf = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idxBuf); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(mesh.t), gl.STATIC_DRAW); nIdx = mesh.t.length;
        gl.useProgram(P.plate.pr); gl.uniform1i(P.plate.u.TP, 1); gl.uniform1i(P.plate.u.RD, 3); gl.uniform2f(P.plate.u.R, W, Hh);
        gl.useProgram(P.her.pr); gl.uniform1i(P.her.u.T, 0); gl.uniform1i(P.her.u.M, 2); gl.uniform1i(P.her.u.TP, 1); gl.uniform3f(P.her.u.CAM, mesh.cen[0], mesh.cen[1], mesh.camD);
        gl.useProgram(P.mic.pr); gl.uniform1i(P.mic.u.TS, 4); gl.uniform1i(P.mic.u.M, 2); gl.uniform2f(P.mic.u.R, W, Hh);
        gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex.her);
        gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA); gl.depthFunc(gl.LEQUAL); gl.clearDepth(1);
        rigOn = true;
      } catch (err) { console.warn('Mallory: rig could not start, showing the flat picture.', err); }
    }
    if (!rigOn) goFlat();                                          // no graphics card or no rig: she still talks, but does not move
    // mouth shapes from closed to open, by how far her lips are apart in each real frame; the first one is her resting smile
    ladder = man.mouth.ex.map((e, i) => ({ i, open: e.open })).filter((e) => e.i === 0 || e.open > 0.015).sort((a, b) => a.open - b.open);
    requestAnimationFrame(frame);
  })();

  function drawMouth(idx, alpha) {
    if (idx === 0 || alpha <= 0.004) return;                    // shape 0 is already in the picture
    const m = man.mouth, [cw, ch] = m.cell, [rx, ry] = m.rect, k = man.stage.scale, [ox, oy] = man.stage.offset;
    ctx.globalAlpha = Math.min(1, alpha);
    ctx.drawImage(mouthAtlas, (idx % m.cols) * cw, Math.floor(idx / m.cols) * ch, cw, ch, ox + rx * k, oy + ry * k, cw * k, ch * k);
    ctx.globalAlpha = 1;
  }

  const hairS = { x: 0, y: 0, vx: 0, vy: 0 };
  const lookS = { yaw: 0, pitch: 0, roll: 0, on: false };          // the head as last drawn, for the speed limit
  function frame(now) {
    const t0 = performance.now();
    const raw = (now - last) / 1000 || 0.016; if (last && raw < 0.5) fps += (1 / Math.max(raw, 0.001) - fps) * 0.05;
    const dt = Math.min(0.05, raw); last = now; t += dt; frames++;
    // voice loudness right now
    const loud = line ? mouthAt(line.env, line.clock()) : 0;
    // mouth: a springy follower, so lips neither snap nor lag
    const target = Math.min(1, loud * (mood === 'soft' ? 0.62 : 0.74));
    const w = target > open ? 38 : 24;
    vel += (w * w * (target - open) - 2 * w * vel) * dt; open = Math.max(0, Math.min(1, open + vel * dt));

    // how animated she is: rises while she talks, settles when she listens
    energy += ((line ? 1 : 0) - energy) * Math.min(1, dt * 2.5);
    // the loudness of her voice, quick and slow: the quick one moves her head syllable by syllable, the slow one phrase by phrase
    loudFast += (loud - loudFast) * Math.min(1, dt * 11); loudSlow += (loud - loudSlow) * Math.min(1, dt * 1.7);
    // stressed syllables (a sudden rise in loudness) lift her brows and start a small nod
    const rise = loud - prevLoud; prevLoud = loud;
    if (rise > 0.16 && loud > 0.55) { brow = Math.min(1, brow + 0.55); nodVel += 26; }
    // a new phrase after a short pause: sometimes she tilts, leans in or perks up as she starts it
    if (line) { if (loud < 0.08) quiet += dt; else { if (quiet > 0.28 && !acts.length && Math.random() < 0.4) gesture(['tilt', 'lean_in', 'perk_up', 'nod'][Math.floor(Math.random() * 4)], rnd(0.3, 0.6)); quiet = 0; } }
    brow = Math.max(0, brow - dt * 2.4);
    nodVel += (-90 * nod - 11 * nodVel) * dt; nod += nodVel * dt;
    // smile: always a little there, deeper while she talks happily, and it lingers after a line
    const wantSmile = (line ? (mood === 'soft' ? 0.45 : 0.75) : 0.4) + 0.18 * wander(t, 0.23, 0.11, 0.37);
    smile += (wantSmile - smile) * Math.min(1, dt * 1.6);

    // blinks come from app/gaze.js (see attend): about 17 to 28 a minute, 250 ms each, as in the real clip (24 a minute, 200-300 ms)

    // the picture with the right mouth; redrawn and sent to the graphics card only when the mouth changes
    const p = open * (ladder.length - 1), a = Math.max(0, Math.min(ladder.length - 2, Math.floor(p))), f = Math.round((p - a) * 48) / 48;
    const key = ladder.length > 1 ? ladder[a].i + ':' + ladder[a + 1].i + ':' + f : '0';
    const fresh = key !== drawn;
    if (fresh) {
      drawn = key;
      ctx.drawImage(stage, 0, 0, W, Hh, 0, 0, W, Hh);
      if (ladder.length > 1) { drawMouth(ladder[a].i, 1); drawMouth(ladder[a + 1].i, f); }
      if (rigOn && fillImg) ctx.drawImage(fillImg, fillAt[0], fillAt[1]);   // her own pixels carried under the microphone
    }
    if (!rigOn) { if (fresh && flat) flat.drawImage(comp, 0, 0); requestAnimationFrame(frame); return; }

    // camera: follows the pointer (or the tilt of the phone) softly, and sways a little by itself so the room always has depth
    attend(); settle(dt);
    if (!line && !still && t > nextFidget) { nextFidget = t + rnd(14, 30); if (!acts.length) gesture(['tilt', 'nod', 'perk_up', 'shrug'][Math.floor(Math.random() * 4)], rnd(0.25, 0.5)); }
    const g = act();
    const near = tilt.on ? tilt : (ptr.on && t - ptr.at < 8 ? ptr : null);
    const ease = 1 - Math.exp(-dt / (near ? 0.28 : 0.9));
    camE.x += ((near && !still ? clamp(near.x, -1, 1) : 0) - camE.x) * ease; camE.y += ((near && !still ? clamp(near.y, -1, 1) : 0) - camE.y) * ease;

    const live = (0.55 + 0.45 * energy) * calm, breath = Math.sin(t * 1.45) + 0.18 * Math.sin(t * 2.9 + 0.6);
    // while she talks her head is never quite still: it follows the loudness of her voice
    const jit = energy * (0.35 + 0.65 * loud) * calm, voice = energy * calm, pv = post.val;
    const turnOn = still ? 0 : 1;
    const base = {
      x: wander(t, 0.31, 0.47, 0.83) * 2.2 * live + wander(t, 5.3, 7.9, 3.1) * 0.4 * jit,
      y: (wander(t + 9, 0.27, 0.53, 0.71) * 1.4 - breath * 0.5) * live + wander(t + 3, 6.1, 4.3, 8.7) * 0.35 * jit,
      rot: wander(t + 4, 0.19, 0.41, 0.67) * 0.008 * live + wander(t + 7, 4.7, 6.7, 2.9) * 0.0015 * jit,
      zoom: wander(t + 2, 0.15, 0.29, 0.5) * 0.003 * calm,
      breath: breath * calm, blink: Math.max(blink, clamp(g.squint, 0, 0.5)), smile: clamp(smile + g.smile, 0, 1), brow: clamp(brow * calm + g.brow, 0, 1),
      camX: -camE.x * 2.8 + wander(t + 5, 0.21, 0.34, 0.13) * 1.2 * calm, camY: -camE.y * 1.6 + wander(t + 11, 0.17, 0.29, 0.4) * 0.6 * calm,
      yaw: head.x * turnOn, pitch: head.y * turnOn,                // head turn toward what she looks at, -1..1
      gazeX: clamp(eye.x - gz.head.yaw / GAZE.gaze.side, -1, 1) * turnOn, gazeY: clamp(eye.y - gz.head.pitch / GAZE.gaze.down, -1, 1) * turnOn,   // eyes do the rest of the way, so her look stays where it is while the head moves
      led: still ? 0 : 0.022 * wander(t, 2.3, 3.7, 0.9) + 0.012 * wander(t, 11, 17, 7.3),
      pc: still ? 0 : 0.07 * wander(t + 2, 0.5, 0.83, 0.31) + 0.025 * wander(t, 9, 13.3, 5.1),
      // the bones: posture + gesture + voice + a slow drift that never repeats
      headYaw: pv.yaw * calm + g.yaw + wander(t + 1, 1.9, 3.1, 1.3) * 2.0 * loudSlow * voice,
      headPitch: pv.pitch * calm + g.pitch + (nod * 0.75 - (loudFast - loudSlow) * 2.6 + wander(t + 8, 2.3, 1.1, 3.7) * 0.9 * loudSlow) * voice,
      headRoll: pv.roll * calm + head.roll * turnOn + g.roll + wander(t + 5, 1.3, 2.3, 0.7) * 1.5 * loudSlow * voice,
      lean: (pv.lean + wander(t + 31, 0.11, 0.19, 0.31) * 0.45) * calm + g.lean + 0.9 * loudSlow * voice,
      sway: (pv.sway + wander(t + 37, 0.13, 0.22, 0.35) * 0.4) * calm + g.sway + wander(t + 2, 0.9, 1.5, 0.6) * 0.3 * loudSlow * voice,
      twist: (pv.twist + wander(t + 41, 0.1, 0.24, 0.37) * 0.5) * calm + g.twist,
      shrugL: pv.shrug * calm + g.shL + 0.05 * loudFast * voice, shrugR: pv.shrug * 0.8 * calm + g.shR + 0.04 * loudFast * voice,
    };
    // hair: follows the head on a loose spring, so it starts late and swings on a little after the head has stopped
    const hx0 = (base.yaw * 9 + base.headYaw) * 2.6 + base.headRoll * 2.0 + base.sway * 6, hy0 = (base.pitch * 6 + base.headPitch) * 1.2 - (base.shrugL + base.shrugR) * 2;
    hairS.vx += (70 * (hx0 - hairS.x) - 2 * 0.32 * 8.4 * hairS.vx) * dt; hairS.x += hairS.vx * dt;
    hairS.vy += (70 * (hy0 - hairS.y) - 2 * 0.4 * 8.4 * hairS.vy) * dt; hairS.y += hairS.vy * dt;
    base.hair = clamp((hairS.x - hx0) * 0.55, -7, 7) * (still ? 0 : 1) + wander(t + 6, 0.9, 1.37, 0.53) * 0.5 * calm;
    base.hairY = clamp((hairS.y - hy0) * 0.4, -4, 4) * (still ? 0 : 1);
    const pose = forced.rest ? { ...REST, ...forced } : { ...base, ...forced };
    if (NO_MORPH && !forced.morph) Object.assign(pose, STILL);
    if (forced.shrug != null) pose.shrugL = pose.shrugR = forced.shrug;
    // the limits of the single real view: past them her face and outline stop looking like a photograph
    const L = LIMITS;
    let yaw = clamp(pose.yaw * 9 + pose.headYaw, -L.headYaw, L.headYaw), pitch = clamp(pose.pitch * 6 + pose.headPitch, -L.headPitch, L.headPitch), roll = clamp(pose.rot / RAD + pose.headRoll, -L.headRoll, L.headRoll);
    const lean = clamp(pose.lean, -L.lean, L.lean), sway = clamp(pose.sway, -L.sway, L.sway), twist = clamp(pose.twist, -L.twist, L.twist);
    const shL = clamp(pose.shrugL, -0.3, L.shrug), shR = clamp(pose.shrugR, -0.3, L.shrug);
    // where she looks, the last word: whatever asked for it above (posture, gesture, director cue, pointer, pose()), her eyes
    // and her chin never go above the camera line and her head never turns further or faster than in the real clip.
    // pose({ rest: true }) and pose({ raw: true }) skip this: they show the picture exactly as the camera took it, for checking.
    const asShot = !!(forced.rest || forced.raw), morphing = !(typeof NO_MORPH !== 'undefined' && NO_MORPH) || !!forced.morph;
    let gzX = pose.gazeX * 2.5, gzY = pose.gazeY * 1.2, lidNow = pose.blink;
    if (!asShot) {
      const gx = clamp(pose.gazeX, -1, 1), gy = clamp(Math.max(pose.gazeY, LOOK.aside * Math.abs(gx)), 0, 1);
      const lidRest = LOOK.lid + LOOK.lidDown * gy;
      lidNow = lidRest + (1 - lidRest) * pose.blink;
      gzX = (LOOK.iris[0] + gx * 2.5) / (1 - lidRest); gzY = (LOOK.iris[1] + gy * 1.2) / (1 - lidRest);
      if (morphing) {
        const chest = lean * CM / (BONES.hip[1] - BONES.headC[1]) / RAD;     // leaning tips her whole head by this much; the neck gives it back
        const want = { yaw: soft(yaw + LOOK.head.yaw, LOOK.yaw[0], LOOK.yaw[1]), roll: soft(roll + LOOK.head.roll, LOOK.roll[0], LOOK.roll[1]),
          pitch: clamp(soft(pitch + LOOK.head.pitch + chest, LOOK.pitch[0], LOOK.pitch[1]) - chest, -L.headPitch, L.headPitch) };
        if (!lookS.on) { Object.assign(lookS, want); lookS.on = true; }
        for (const k of ['yaw', 'pitch', 'roll']) lookS[k] += clamp(want[k] - lookS[k], -LOOK.speed[k] * dt, LOOK.speed[k] * dt);
        yaw = lookS.yaw; pitch = lookS.pitch; roll = lookS.roll;
      } else lookS.on = false;
    } else lookS.on = false;
    // for checking: side / down = how far the irises sit from the rest position, in stage pixels (down is never negative)
    pose.look = { gazeX: gzX, gazeY: gzY, lid: lidNow, corrected: !asShot, morphing,
      side: asShot ? gzX : gzX * (1 - (lidNow - pose.blink) / Math.max(1e-6, 1 - pose.blink)) - LOOK.iris[0], down: asShot ? gzY : gzY * (1 - (lidNow - pose.blink) / Math.max(1e-6, 1 - pose.blink)) - LOOK.iris[1] };
    pose.bones = { headYaw: yaw, headPitch: pitch, headRoll: roll, lean, sway, twist, shrugL: shL, shrugR: shR };
    shown = pose;

    // skeleton: chest about the hips, the neck takes two fifths of the head's turn, the head the rest
    const hipUp = BONES.hip[1] - BONES.headC[1];
    const MC = fromRows(R3(twist, lean * CM / hipUp / RAD, sway * CM / hipUp / RAD), BONES.hip);
    const MN = mul(MC, fromRows(R3(yaw * 0.4, pitch * 0.4, roll * 0.4), BONES.neck));
    const MH = mul(MN, mul(fromRows(R3(yaw * 0.6, pitch * 0.6, roll * 0.6), BONES.skull), fromRows([1, 0, 0, 0, 1, 0, 0, 0, 1], [BONES.headC[0], BONES.headC[1], -60], 1 + pose.zoom, [pose.x, pose.y, 0])));
    pose.look.MH = MH;                                              // the head's final matrix, so a check can find her eyes in the drawn picture

    if (fresh) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex.her); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, comp); }
    gl.clear(gl.DEPTH_BUFFER_BIT);
    // 1 the room
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf); gl.enableVertexAttribArray(0); gl.disableVertexAttribArray(1); gl.disableVertexAttribArray(2); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(P.plate.pr); gl.uniform2f(P.plate.u.C, pose.camX, pose.camY); gl.uniform2f(P.plate.u.FL, pose.led, pose.pc);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // 2 her (her colour arrives with the wall's share already taken out, see HER_F)
    gl.enable(gl.BLEND); gl.enable(gl.DEPTH_TEST); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, meshBuf); gl.enableVertexAttribArray(1); gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 36, 0); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 36, 12); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 28);
    const u = P.her.u; gl.useProgram(P.her.pr);
    gl.uniformMatrix4fv(u.MC, false, MC); gl.uniformMatrix4fv(u.MN, false, MN); gl.uniformMatrix4fv(u.MH, false, MH);
    gl.uniform4f(u.S, shL * SHRUG_PX, shR * SHRUG_PX, pose.breath, 0); gl.uniform2f(u.HS, pose.hair, pose.hairY || 0); gl.uniform2f(u.C, pose.camX, pose.camY);
    gl.uniform1f(u.BL, lidNow); gl.uniform1f(u.SM, pose.smile); gl.uniform1f(u.BR, pose.brow); gl.uniform2f(u.G, gzX, gzY);
    gl.drawElements(gl.TRIANGLES, nIdx, gl.UNSIGNED_SHORT, 0);
    // 3 the microphone, in front
    gl.disable(gl.DEPTH_TEST); gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuf); gl.disableVertexAttribArray(1); gl.disableVertexAttribArray(2); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.useProgram(P.mic.pr); gl.uniform2f(P.mic.u.C, pose.camX, pose.camY);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    cpu += (performance.now() - t0 - cpu) * 0.05;
    requestAnimationFrame(frame);
  }

  return {
    ready, mouthAt, get moving() { return !!gl && (rigOn || !man); },
    speak(env, clock, m = 'smile') { line = { env, clock }; mood = m; quiet = 0; gaze.setMode('talking'); if (Math.random() < 0.6) gaze.blinkNow();
      if (post.auto && !still && post.name === 'relaxed_back' && Math.random() < 0.7) setPosture(Math.random() < 0.5 ? 'upright' : 'leaning_in'); },
    stopSpeaking() { line = null; spoke = t; if (gaze.mode === 'talking') gaze.setMode('idle'); post.next = Math.max(post.next, t + rnd(3, 7)); },
    /** hold parts of her pose at fixed values (for checking, or to direct her); pose() with nothing releases them.
     *  face: blink smile brow gazeX gazeY (-1..1) | camera: camX camY (pixels) | attention: yaw pitch (-1..1) | drift: x y rot zoom breath hair led pc
     *  bones: headYaw headPitch headRoll twist (degrees, added to the above) | lean sway (cm, toward the camera / to screen right) | shrugL shrugR shrug (0..1)
     *  rest: true puts everything not named at the pose of the real frame. All bones are clamped to `limits`. */
    pose(o = {}) { forced = o; },
    /** the pose drawn in the last frame (for checking); .bones holds the final clamped bone values */
    get shown() { return shown && { ...shown, mouth: open, posture: post.name }; },
    /** make her look at a point of the picture (-1..1 from its centre) for some seconds, e.g. toward the chat box while the visitor types */
    lookAt(x, y, seconds = 2.5) { return look(x, y, seconds); },
    /** the gaze model itself (app/gaze.js): sample, setMode, lookAt, stats, limits, real */
    gaze,
    /** play a gesture on top of whatever she is doing: nod shake tilt lean_in lean_back laugh shrug think perk_up. strength 0..1.5 */
    gesture,
    /** change how she sits: upright leaning_in relaxed_back head_tilted. Left alone she changes it herself every 8-20 s. setPosture(name, { hold: true }) keeps it. */
    setPosture(name, opt = {}) { const ok = setPosture(name); if (ok) post.auto = !opt.hold; return ok; },
    get posture() { return post.name; },
    gestures: Object.keys(GESTURES), postures: Object.keys(POSTURES), limits: { ...LIMITS }, bones: BONE_KEYS,
    /** where she looks at rest and how far and fast her head and eyes may go (see LOOK); shown.look holds what was drawn */
    look: LOOK,
    /** frames per second and milliseconds of script time per frame, smoothed (for checking) */
    get stats() { return { fps: Math.round(fps * 10) / 10, cpuMs: Math.round(cpu * 100) / 100, frames, rig: rigOn }; },
  };
}
