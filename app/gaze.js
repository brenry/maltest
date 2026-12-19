// Mallory: where she looks and how her head rests. One small model, no page and no picture needed, so every player
// (the real film, the 3D stage, the old picture) can take its eyes and its small head motion from the same place.
//
//   import { createGaze } from './gaze.js';
//   const gaze = createGaze();                 // or, on the page, the shared one: window.malloryGaze (set by app/director.js)
//   const s = gaze.sample;                     // call once per drawn frame; the model moves itself forward to "now"
//     s.gaze  { yaw, pitch }        degrees from the camera line. pitch + is DOWN and is NEVER negative: she does not look above the lens
//     s.head  { yaw, pitch, roll }  degrees from her resting, camera-facing pose. pitch + is DOWN (chin down), yaw + is toward screen right
//     s.eye   { yaw, pitch }        the eyes inside the head (gaze - head): use this when the head itself is turned by s.head
//     s.blink 0..1 (1 = shut)   s.lid 0..1 (upper lid follows a look down)   s.contact true while her eyes are on the viewer
//     s.pose  the same in the keys avatar.pose() understands: gazeX gazeY yaw pitch (-1..1), headYaw headPitch headRoll (degrees), blink
//   gaze.lookAt(x, y, seconds)      a point of the picture, -1..1 from its centre; y < 0 (above the camera) is taken as 0; away at most 2.4 s
//   gaze.setMode('idle' | 'listening' | 'talking' | 'thinking')       gaze.setEnergy(0..1)  (loudness of her voice: livelier head)
//
// Every limit comes from her one real clip (149 frames, 4.97 s; mallory-live/_out/gaze-real-stats.json, made by
// .tests/gaze/real_stats.py). The clip is short and lively (it holds one big head swing); at rest she moves well inside it.

/** measured on the real clip. Angles in degrees, speeds in degrees per second, iris offsets in eye widths. */
export const REAL = {
  frames: 149, seconds: 4.97, uniqueFrames: 76,
  rest: { chinUp: 4.7, yaw: 0.1, roll: 8.4 },                                   // frames 72-77, her face on the viewer
  // how far the head goes from that rest pose in the clip (pitch + is DOWN)
  head: { yaw: [-3.2, 13.4], pitch: [-15.1, 7.6], roll: [-8.6, 7.4], sd: { yaw: 4.96, pitch: 5.32, roll: 3.74 } },
  headSpeed: { median: { yaw: 3.45, pitch: 6.75, roll: 2.7 }, p90: { yaw: 29.2, pitch: 55.9, roll: 30.7 }, max: { yaw: 100.5, pitch: 133.2, roll: 122.7 },
    calmP90: { yaw: 20.6, pitch: 43.2, roll: 21.5 } },                          // frames 64-149, after the swing
  blinks: { count: 2, perMinute: 24.2, ms: [300, 200] },
  irisShifts: { count: 9, perSecond: 1.81, eyeWidths: [0.031, 0.082], median: 0.04 },   // about 4 to 11 degrees of gaze
};

/** what the model may do. Always inside REAL, and stricter upward: level or slightly down, never up into the air. */
export const LIMITS = {
  gaze: { up: 0, down: 12, side: 14 },                                          // degrees from the camera line
  head: { yaw: [-3, 6], pitch: [-1, 5], roll: [-3.5, 3.5] },                    // degrees from rest; the chin rises at most 1 degree
  headSpeed: { yaw: 20, pitch: 40, roll: 21 },                                  // deg/s, the calm part of the clip (p90)
  awayMax: 2.4,                                                                 // a look away from the viewer never lasts longer (seconds)
  saccade: { min: 0.025, max: 0.08 },                                           // a jump of the eyes takes this long (seconds)
};

// how she behaves in each state. every: seconds between two glances away; hold: how long one lasts; side/down: how far (degrees);
// blink: seconds between blinks; drift: size of the idle head motion (1 = idle); tilt: a small steady head offset
const MODES = {
  idle:      { every: [8, 16],  hold: [0.5, 1.3],  side: [4, 10], down: [1.5, 6], blink: [2.0, 5.2], drift: 1.0,  tilt: { pitch: 0, roll: 0 } },
  listening: { every: [10, 19], hold: [0.3, 0.65], side: [2, 6],  down: [1, 3],   blink: [2.8, 6.4], drift: 0.55, tilt: { pitch: 0.6, roll: 0.8 } },
  talking:   { every: [4.5, 9], hold: [0.35, 0.9], side: [3, 8],  down: [1, 5],   blink: [1.6, 4.2], drift: 1.0,  tilt: { pitch: 0, roll: 0 } },
  thinking:  { every: [3, 5],   hold: [0.6, 1.4],  side: [6, 10], down: [4, 7],   blink: [2.0, 4.5], drift: 0.8,  tilt: { pitch: 0.4, roll: -0.6 } },
};
const ASIDE = 0.35;            // a look to the side is always this much of a look down as well (as in the clip, frames 120-149)
const FOLLOW = 0.3;            // the head goes this part of the way after the eyes
const STEP = 1 / 120;          // the model runs in fixed steps, so it behaves the same at any frame rate

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const ease = (u) => { u = clamp(u, 0, 1); return u * u * u * (u * (u * 6 - 15) + 10); };
const wander = (t, a, b, c) => (Math.sin(t * a) + Math.sin(t * b + 1.7) * 0.6 + Math.sin(t * c + 4.1) * 0.35) / 1.95;

/** A point of the picture (-1..1) as an allowed gaze direction in degrees: never above the camera, never past the limits. */
export function clampLook(x, y) {
  const yaw = clamp(+x || 0, -1, 1) * LIMITS.gaze.side;
  const pitch = clamp(Math.max(clamp(+y || 0, 0, 1) * LIMITS.gaze.down, ASIDE * Math.abs(yaw)), 0, LIMITS.gaze.down);
  return { yaw, pitch };
}

/** createGaze({ clock, random, reduced }) -> the model. clock() gives seconds (default: the page clock); pass a fake one for tests. */
export function createGaze({ clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now()) / 1000, random = Math.random, reduced = false } = {}) {
  const rnd = (a, b) => a + random() * (b - a), pick = (r) => rnd(r[0], r[1]);
  const calm = reduced ? 0.3 : 1;
  let t = 0, last = null, mode = 'idle', M = MODES.idle, energy = 0, energyS = 0;
  // eyes: a fixation target and jumps between targets
  const e = { yaw: 0, pitch: 0 };                                 // where the eyes point now (world, degrees)
  let sac = null;                                                 // { fy, fp, ty, tp, t0, dur }
  let fix = { yaw: 0, pitch: 0, away: false };                    // what she is looking at
  let homeAt = -9, backAt = Infinity, nextGlance = rnd(4, 8), nextMicro = rnd(0.8, 1.8), holdUntil = 0, awaySince = -1;
  // head
  const h = { yaw: 0, pitch: 0, roll: 0 }, f = { yaw: 0, pitch: 0, vy: 0, vp: 0, ty: 0, tp: 0, at: 0 };
  let drift = 1, tiltP = 0, tiltR = 0, primed = false;
  // lids
  let blink = 0, blinkPhase = -1, blinkAt = rnd(1.2, 3), blinkTwice = false;
  const stats = { time: 0, away: 0, glances: 0, blinks: 0, longestAway: 0 };
  const listeners = new Set();
  const emit = (what, data) => { for (const fn of listeners) { try { fn(what, data); } catch (_) { /* a listener must not stop her */ } } };

  function jump(yaw, pitch, away) {
    yaw = clamp(yaw, -LIMITS.gaze.side, LIMITS.gaze.side); pitch = clamp(pitch, 0, LIMITS.gaze.down);
    const amp = Math.hypot(yaw - e.yaw, pitch - e.pitch);
    sac = { fy: e.yaw, fp: e.pitch, ty: yaw, tp: pitch, t0: t, dur: clamp(0.022 + 0.0024 * amp, LIMITS.saccade.min, LIMITS.saccade.max) };
    fix = { yaw, pitch, away };
    if (amp > 5 && blinkPhase < 0 && random() < 0.45) blinkAt = t;            // people often blink on a big change of gaze
    // the head follows a real look away a moment later, part of the way; for a quick glance it stays
    f.at = t + rnd(0.07, 0.16);
    return amp;
  }
  function glance(yaw, pitch, hold) {
    pitch = Math.max(pitch, ASIDE * Math.abs(yaw));
    const amp = jump(yaw, pitch, true);
    backAt = t + Math.min(hold, mode === 'listening' ? 1 : LIMITS.awayMax); stats.glances++;   // while she listens her eyes are away for a second at most
    const follow = hold > 0.45 && amp > 3 && !reduced;
    f.ty = follow ? yaw * FOLLOW : 0; f.tp = follow ? pitch * FOLLOW : 0;
    emit('glance', { yaw: fix.yaw, pitch: fix.pitch, hold: backAt - t });
  }
  function home() {                                               // back to the viewer: the lens, give or take a hair, never above it
    jump(rnd(-0.3, 0.3), rnd(0, 0.35), false); backAt = Infinity; homeAt = t; f.ty = 0; f.tp = 0;
    nextMicro = t + rnd(0.8, 1.9); emit('contact', {});
  }

  function step(dt) {
    t += dt; stats.time += dt;
    // ---- attention ----------------------------------------------------------------------------------------------------
    if (fix.away && t >= backAt) { home(); nextGlance = t + pick(M.every) * (reduced ? 2 : 1); }
    if (!fix.away && !sac) {
      if (t >= nextGlance && t >= holdUntil) {
        const side = pick(M.side) * (random() < 0.68 ? 1 : -1);               // mostly toward screen right, where she looks in the clip
        glance(side, pick(M.down), pick(M.hold)); nextGlance = t + 1e9;       // set again when she comes back
      } else if (t >= nextMicro) {                                            // tiny shifts while she keeps looking at you
        jump(rnd(-0.45, 0.45), rnd(0, 0.45), false); nextMicro = t + rnd(0.7, 1.9);
      }
    }
    if (sac) {
      const u = (t - sac.t0) / sac.dur, k = ease(u);
      e.yaw = sac.fy + (sac.ty - sac.fy) * k; e.pitch = sac.fp + (sac.tp - sac.fp) * k;
      if (u >= 1) sac = null;
    }
    e.yaw = clamp(e.yaw, -LIMITS.gaze.side, LIMITS.gaze.side); e.pitch = clamp(e.pitch, 0, LIMITS.gaze.down);   // the last word: never up
    const away = Math.hypot(e.yaw, e.pitch) > 1.5;
    if (away) { stats.away += dt; if (awaySince < 0) awaySince = t; stats.longestAway = Math.max(stats.longestAway, t - awaySince); } else awaySince = -1;

    // ---- lids -----------------------------------------------------------------------------------------------------------
    if (blinkPhase < 0 && t >= blinkAt) { blinkPhase = 0; blinkTwice = random() < 0.12; blinkAt = t + pick(M.blink); stats.blinks++; }
    if (blinkPhase >= 0) {
      blinkPhase += dt;                                           // 80 ms down, 40 ms shut, 150 ms up (the clip: 200 to 300 ms)
      blink = blinkPhase < 0.08 ? blinkPhase / 0.08 : blinkPhase < 0.12 ? 1 : Math.max(0, 1 - (blinkPhase - 0.12) / 0.15);
      if (blinkPhase >= 0.27) { blink = 0; if (blinkTwice) { blinkTwice = false; blinkPhase = -1; blinkAt = t + 0.09; } else blinkPhase = -1; }
    }

    // ---- head: a slow drift that never repeats + the part of the way it follows the eyes, held inside the real clip -------
    energyS += (energy - energyS) * Math.min(1, dt * 2.5);
    drift += (M.drift - drift) * Math.min(1, dt * 1.2); tiltP += (M.tilt.pitch - tiltP) * Math.min(1, dt * 1.5); tiltR += (M.tilt.roll - tiltR) * Math.min(1, dt * 1.5);
    if (t >= f.at) {
      const w = 7.2, z = 0.72, ty = fix.away ? f.ty : 0, tp = fix.away ? f.tp : 0;
      f.vy += (w * w * (ty - f.yaw) - 2 * z * w * f.vy) * dt; f.yaw += f.vy * dt;
      f.vp += (w * w * (tp - f.pitch) - 2 * z * w * f.vp) * dt; f.pitch += f.vp * dt;
    } else { f.yaw += f.vy * dt; f.pitch += f.vp * dt; f.vy *= 1 - Math.min(1, dt * 10); f.vp *= 1 - Math.min(1, dt * 10); }
    const a = drift * calm * (1 + 0.9 * energyS), q = calm * (0.35 + energyS);
    const want = {
      yaw: 0.5 + (wander(t + 13, 0.23, 0.39, 0.61) * 1.6 + wander(t + 1, 1.9, 3.1, 1.3) * 0.3 * q) * a + f.yaw,
      pitch: 1.0 + (wander(t + 21, 0.2, 0.33, 0.57) * 1.1 + wander(t + 8, 2.3, 1.1, 3.7) * 0.28 * q) * a + f.pitch + tiltP,
      roll: (wander(t + 17, 0.17, 0.29, 0.43) * 1.6 + wander(t + 5, 1.3, 2.3, 0.7) * 0.25 * q) * a + tiltR,
    };
    for (const k of ['yaw', 'pitch', 'roll']) {
      const lim = LIMITS.head[k], target = clamp(want[k], lim[0], lim[1]);
      if (!primed) h[k] = target; else h[k] += clamp(target - h[k], -LIMITS.headSpeed[k] * dt, LIMITS.headSpeed[k] * dt);
    }
    primed = true;
  }

  function advance() {
    const now = clock();
    if (last == null) { last = now; step(STEP); return; }
    let d = now - last; if (d <= 0) return;
    if (d > 0.5) { last = now - 0.05; d = 0.05; }                 // the tab was away: do not replay what was missed
    while (d >= STEP) { step(STEP); d -= STEP; last += STEP; }
  }

  function read() {
    const gz = { yaw: e.yaw, pitch: Math.max(0, e.pitch) }, hd = { yaw: h.yaw, pitch: h.pitch, roll: h.roll };
    const eye = { yaw: gz.yaw - hd.yaw, pitch: gz.pitch - hd.pitch };
    const lid = clamp(gz.pitch / LIMITS.gaze.down, 0, 1) * 0.5;
    return { t, mode, contact: Math.hypot(gz.yaw, gz.pitch) <= 1.5, away: fix.away, gaze: gz, head: hd, eye, blink: blink * blink * (3 - 2 * blink), lid,
      pose: { gazeX: clamp(gz.yaw / LIMITS.gaze.side, -1, 1), gazeY: clamp(gz.pitch / LIMITS.gaze.down, 0, 1), yaw: 0, pitch: 0,
        headYaw: hd.yaw, headPitch: hd.pitch, headRoll: hd.roll, blink: blink * blink * (3 - 2 * blink) } };
  }

  return {
    /** the state right now; moves the model forward to clock() first. Read it once per drawn frame. */
    get sample() { advance(); return read(); },
    /** for tests: move forward by dt seconds without a clock, in the model's own fixed steps */
    step(dt) { let d = dt; while (d > 1e-9) { step(Math.min(STEP, d)); d -= STEP; } return read(); },
    /** what she is doing: idle, listening (more eye contact, stiller), talking, thinking (eyes down and aside for a moment) */
    setMode(m) {
      if (!MODES[m] || m === mode) return mode;
      advance(); const was = mode; mode = m; M = MODES[m];
      if (m === 'listening') {                                      // the visitor has her attention: eyes back after a human reaction time
        if (fix.away) backAt = Math.min(backAt, t + rnd(0.12, 0.25)); nextGlance = t + pick(M.every);
      } else if (m === 'thinking') {
        if (!fix.away && t - homeAt >= 0.4) glance(pick(M.side) * (random() < 0.68 ? 1 : -1), pick(M.down), pick(M.hold));
      } else if (m === 'talking') {                                 // she starts a line looking at the viewer
        if (fix.away) backAt = Math.min(backAt, t + rnd(0.1, 0.25)); nextGlance = t + pick(M.every);
      } else nextGlance = Math.min(Math.max(nextGlance, t + rnd(2, 4)), t + pick(M.every));
      blinkAt = Math.min(blinkAt, t + pick(M.blink));
      emit('mode', { mode: m, was }); return mode;
    },
    get mode() { return mode; },
    /** loudness of her own voice, 0..1: her head is a little livelier while she talks */
    setEnergy(v) { energy = clamp(+v || 0, 0, 1); },
    /** look at a point of the picture (-1..1 from its centre) for some seconds. (0, 0) = the viewer: holds eye contact that long.
     *  Above the camera (y < 0) is not possible: it becomes level. A look away ends after at most LIMITS.awayMax seconds. */
    lookAt(x, y, seconds = 2.5) {
      advance(); const g = clampLook(x, y); seconds = Math.max(0, +seconds || 0);
      if (Math.hypot(g.yaw, g.pitch) <= 1.5) { if (fix.away) home(); holdUntil = t + seconds; nextGlance = Math.max(nextGlance, t + seconds + rnd(1.5, 4)); if (nextGlance > 1e8) nextGlance = t + seconds + pick(M.every); }
      else if (fix.away || t - homeAt < 0.4) return { ...fix, seconds: fix.away ? backAt - t : 0, ignored: true };   // one look away at a time, and her eyes come home in between
      else { glance(g.yaw, g.pitch, Math.max(0.2, seconds)); nextGlance = t + 1e9; }
      return { ...fix, seconds: fix.away ? backAt - t : seconds };
    },
    /** blink now (e.g. at the start of a line) */
    blinkNow() { if (blinkPhase < 0) blinkAt = t; },
    /** listen to what she does: fn('glance' | 'contact' | 'mode', data). Returns a function that stops listening. */
    on(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    /** time with her eyes on the viewer so far (0..1), and counts, for checking */
    get stats() { return { ...stats, contact: stats.time ? 1 - stats.away / stats.time : 1, blinksPerMinute: stats.time ? stats.blinks / stats.time * 60 : 0 }; },
    limits: LIMITS, real: REAL, modes: MODES, clampLook,
  };
}
