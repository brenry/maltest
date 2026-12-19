// Mallory as real moving video, drawn on a plain 2D canvas: the fallback for browsers where app/reel.js (WebGL) cannot run.
// Every picture drawn here is a real frame of her one stream clip (pack/video/, built by pipeline/video_host.py), or two real
// frames dissolving into each other. No mouth is painted and no picture is bent. (The pack also holds 8 computed in-between
// pictures, numbers 76-83, from an earlier try. They are not real frames, so this player never draws them.)
//
//   listening  a video texture: the playhead drifts back and forth through real runs where her mouth is closed
//              (camera-facing run, frames 9-20) and visits the run where she looks at her screen (frames 141-149),
//              crossing by a slow dissolve between two real frames
//   talking    real-footage lip-sync: for each 80 ms of the line the next real frame is chosen (dynamic programming over the
//              pack's continuity costs) so its mouth opening follows the loudness while the head stays continuous
//   everything else stays the sharp still stage picture (room, microphone) wherever nothing moves in the clip
//
// createVideo(canvas, { packUrl }) -> same public shape as app/avatar.js:
//   { ready, mouthAt, moving, speak(env, clock, mood), stopSpeaking(), pose(), lookAt(), shown, stats, debug }
// The clip has no laugh, no clear smile and no side view, so pose(), lookAt() are accepted and do nothing.

const img = (src) => new Promise((ok, no) => { const i = new Image(); i.onload = () => ok(i); i.onerror = () => no(new Error('missing ' + src)); i.src = src; });
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

/** Mouth opening 0..1 wanted at time t of a line: the loudness slightly ahead of the sound, since lips move before the voice. */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  const x = v(a) * (1 - f) + v(a + 1) * f;
  return Math.pow(x, 0.75);
}

export const STEP = 0.08;            // one clip picture lasts 80 ms on average (12.5 a second)
const OPEN_FULL = 0.2;              // lip gap (in eye distances) that counts as fully open for the loudness match

/** Reads the pack manifest into plain arrays. */
export function readPack(man) {
  const n = man.n, F = man.frames;
  const bytes = (s) => { const b = atob(s), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a; };
  const hb = bytes(man.cost.head), bb = bytes(man.cost.body);
  const head = new Float32Array(n * n), body = new Float32Array(n * n);
  for (let i = 0; i < n * n; i++) { head[i] = hb[i] / man.cost.headScale; body[i] = bb[i] / man.cost.bodyScale; }
  const open = F.map((f) => clamp(f.open / OPEN_FULL, 0, 1));
  const at = (num) => { let k = 0; for (let i = 0; i < n; i++) if (F[i].f <= num) k = i; return k; };   // picture index showing clip frame num
  // how visible a switch from picture i to picture j is: head distance in clip pixels plus picture difference
  const jump = (i, j) => head[i * n + j] + 0.6 * body[i * n + j];
  return { n, F, head, body, open, at, jump };
}

/** Real-footage lip-sync: the picture for every 80 ms step of a line.
 *  Cost of a path = how far each picture's mouth opening is from the loudness + how visible each switch is.
 *  Playing on to the next picture of the clip is free; stepping back one is nearly free; anything else pays for its distance. */
export function planTalk(P, env, start, o = {}) {
  const { n, F, open } = P;
  const w = { open: 3.2, down: 0.3, soft: 0.25, back: 0.2, stay: 0.22, jump: 0.2, dist: 0.05, dist2: 0.02, end: 0.15, ...o };
  const steps = Math.max(2, Math.ceil(env.length * 0.02 / STEP) + 1);
  const target = new Float32Array(steps);
  for (let s = 0; s < steps; s++) { let m = 0; for (let k = 0; k < 4; k++) m += mouthAt(env, s * STEP + k * 0.02); target[s] = m / 4; }
  const sharpMax = Math.max(...F.map((f) => f.sharp));
  const fixed = F.map((f) => w.down * Math.max(0, f.down - 0.3) + w.soft * (1 - Math.min(1, f.sharp / (0.5 * sharpMax))));
  // switch cost table
  const T = new Float32Array(n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    let c;
    if (j === i + 1) c = 0; else if (j === i) c = w.stay; else if (j === i - 1) c = w.back;
    else { const d = Math.min(P.jump(i, j), i + 1 < n ? P.jump(i + 1, j) : 1e9); c = w.jump + w.dist * d + w.dist2 * d * d; }
    T[i * n + j] = c;
  }
  const home = o.home ?? start;
  let cost = new Float32Array(n), from = [];
  for (let j = 0; j < n; j++) { const d = j === start ? 0 : P.jump(start, j); cost[j] = (j === start ? 0 : w.dist * d + w.dist2 * d * d) + w.open * (open[j] - target[0]) ** 2 + fixed[j]; }
  for (let s = 1; s < steps; s++) {
    const nc = new Float32Array(n), bp = new Int16Array(n);
    for (let j = 0; j < n; j++) {
      let best = 1e9, bi = 0;
      for (let i = 0; i < n; i++) { const c = cost[i] + T[i * n + j]; if (c < best) { best = c; bi = i; } }
      nc[j] = best + w.open * (open[j] - target[s]) ** 2 + fixed[j]; bp[j] = bi;
    }
    cost = nc; from.push(bp);
  }
  let end = 0, best = 1e9;
  for (let j = 0; j < n; j++) { const c = cost[j] + w.end * P.jump(j, home); if (c < best) { best = c; end = j; } }
  const path = new Int16Array(steps); path[steps - 1] = end;
  for (let s = steps - 1; s > 0; s--) path[s - 1] = from[s - 1][path[s]];
  return { path, target };
}

/** Numbers about a planned line, for checking: how well the mouth follows the loudness and how often it switches runs. */
export function planStats(P, plan) {
  const { path, target } = plan, m = path.length; let jumps = 0, back = 0, stay = 0, worst = 0, sum = 0;
  let sx = 0, sy = 0, sxx = 0, syy = 0, sxy = 0;
  for (let s = 0; s < m; s++) {
    const x = target[s], y = P.open[path[s]]; sx += x; sy += y; sxx += x * x; syy += y * y; sxy += x * y;
    if (!s) continue; const d = path[s] - path[s - 1];
    if (d === 1) continue; if (d === 0) { stay++; continue; } if (d === -1) { back++; continue; }
    jumps++; const j = P.jump(path[s - 1], path[s]); sum += j; worst = Math.max(worst, j);
  }
  const corr = (m * sxy - sx * sy) / Math.sqrt(Math.max(1e-9, (m * sxx - sx * sx) * (m * syy - sy * sy)));
  return { steps: m, corr: +corr.toFixed(3), jumps, jumpsPerSec: +(jumps / (m * STEP)).toFixed(2), back, stay, meanJump: +(jumps ? sum / jumps : 0).toFixed(2), worstJump: +worst.toFixed(2) };
}

export function createVideo(canvas, { packUrl }) {
  let P, man, atlases, overlay, ctx;
  let mode = 'idle', line = null, plan = null;
  let pos = 0;                        // idle playhead, in pictures (fractional: between two neighbours)
  let seg = null;                     // what the idle playhead is doing now
  let zone = 'home', zoneUntil = 0, zones = null;
  let shownA = 0, shownB = 0, shownS = 0, last = null, frames = 0, fps = 60, lastT = 0, changes = 0;
  const log = [];                     // last drawn pictures, for checking
  const rnd = (a, b) => a + Math.random() * (b - a);

  // ---- drawing ----------------------------------------------------------------------------------------------------------
  const cell = (k) => { const a = Math.floor(k / man.per), j = k % man.per; return [atlases[a], (j % man.cols) * man.cell[0], Math.floor(j / man.cols) * man.cell[1]]; };
  function draw(a, b, s) {
    const [W, H] = [canvas.width, canvas.height], [cw, ch] = man.cell;
    const put = (k, alpha) => { const [im, sx, sy] = cell(k); ctx.globalAlpha = alpha; ctx.drawImage(im, sx, sy, cw, ch, 0, 0, W, H); };
    put(a, 1);
    if (s >= 0.004 && a !== b) put(b, s);                        // two real frames dissolving into each other
    ctx.globalAlpha = 1;
    ctx.drawImage(overlay, 0, 0, W, H);                          // the sharp still room and microphone, where nothing moves
  }

  // ---- listening: a video texture -----------------------------------------------------------------------------------------
  const closedIn = (lo, hi) => { const r = []; for (let k = lo; k <= hi; k++) if (P.F[k].open < 0.04) r.push(k); return r; };
  const nearest = (from, list) => list.reduce((best, k) => (P.jump(from, k) < P.jump(from, best) ? k : best), list[0]);
  function nextSeg(t) {
    const here = Math.round(pos), z = zones[zone];
    if (here < z.lo - 0.01 || here > z.hi + 0.01) {              // not in this run (first frame, or after a line): dissolve into it
      const to = nearest(here, z.rest), d = P.jump(here, to);
      return { kind: 'jump', a: here, b: to, t0: t, dur: clamp(0.28 + 0.022 * d, 0.3, 0.75) };
    }
    if (t > zoneUntil) {                                         // time to visit the other run
      const other = zone === 'home' ? 'smile' : 'home', oz = zones[other];
      const gate = z.gates.find((g) => g.at === here && Math.abs(pos - here) < 0.01);
      if (gate) {                                                // cross over through the in-between pictures of this gate
        zone = other; zoneUntil = t + (other === 'smile' ? rnd(2.4, 4) : rnd(6, 11));
        return { kind: 'path', pics: gate.pics, t0: t, dur: rnd(0.36, 0.44), end: gate.to };
      }
      const g = z.gates.reduce((b, c) => (Math.abs(c.at - pos) < Math.abs(b.at - pos) ? c : b), z.gates[Math.floor(Math.random() * z.gates.length)]);
      return { kind: 'walk', p0: pos, p1: g.at, t0: t, dur: Math.max(0.3, Math.abs(g.at - pos) / 6) };   // first walk to a gate
    }
    let to, tries = 0;
    do { to = z.lo + Math.random() * (z.hi - z.lo); } while (Math.abs(to - pos) < Math.min(1.6, (z.hi - z.lo) * 0.4) && ++tries < 20);
    const speed = rnd(3.2, 6.5);                                 // pictures a second on average (the clip runs at 12.5)
    return { kind: 'walk', p0: pos, p1: to, t0: t, dur: Math.max(0.35, Math.abs(to - pos) / speed) };
  }
  function idleFrame(t) {
    if (!seg || t >= seg.t0 + seg.dur) {
      if (seg) pos = seg.kind === 'jump' ? seg.b : seg.kind === 'path' ? seg.end : seg.p1;
      seg = nextSeg(t);
    }
    const u = (t - seg.t0) / seg.dur;
    if (seg.kind === 'jump') return [seg.a, seg.b, smooth(u)];
    if (seg.kind === 'path') { const x = clamp(u, 0, 1) * (seg.pics.length - 1), k = Math.min(seg.pics.length - 2, Math.floor(x)); return [seg.pics[k], seg.pics[k + 1], x - k]; }
    pos = seg.p0 + (seg.p1 - seg.p0) * (0.5 - 0.5 * Math.cos(Math.PI * clamp(u, 0, 1)));
    const a = clamp(Math.floor(pos), 0, P.n - 1), b = Math.min(P.n - 1, a + 1);
    return [a, b, pos - a];
  }
  // ---- talking: the planned real frames, on the line's own clock -----------------------------------------------------------
  function talkFrame() {
    const lt = Math.max(0, line.clock() || 0), x = lt / STEP, k = Math.min(plan.path.length - 1, Math.floor(x));
    const a = plan.path[k], b = plan.path[Math.min(plan.path.length - 1, k + 1)], f = x - k;
    const near = Math.abs(a - b) <= 1;
    return [a, b, a === b ? 0 : smooth(near ? (f - 0.4) / 0.6 : f)];   // a switch of run dissolves over the whole 80 ms step
  }

  function frame(ms) {
    requestAnimationFrame(frame);                               // first, so one bad frame can never stop the film
    const t = ms / 1000;
    if (lastT) fps += (1 / Math.max(0.001, t - lastT) - fps) * 0.05;
    lastT = t;
    let [a, b, s] = mode === 'talk' && line ? talkFrame() : idleFrame(t);
    if (lead) {                                                  // easing out of whatever was on screen when the mode changed
      const u = Math.max(0, (t - lead.t0) / lead.dur);
      if (u >= 1) lead = lead.then != null ? { k: lead.then, t0: t, dur: 0.12 } : null;
      else if (lead.pics) { const x = u * (lead.pics.length - 1), k = Math.min(lead.pics.length - 2, Math.floor(x)); a = lead.pics[k]; b = lead.pics[k + 1]; s = x - k; }
      else if (lead.k !== a) { b = s > 0.5 ? b : a; a = lead.k; s = smooth(u); }
    }
    draw(a, b, s);
    const key = a + ':' + b + ':' + Math.round(s * 20);
    if (key !== last) changes++;
    last = key; shownA = a; shownB = b; shownS = s; frames++;
    log.push([+t.toFixed(3), a, b, +s.toFixed(2), mode === 'talk' ? 1 : 0, line ? +(line.clock() || 0).toFixed(3) : -1]);
    if (log.length > 3000) log.shift();
  }
  let lead = null;
  const current = () => { const k = shownS > 0.5 ? shownB : shownA; return k < P.n ? k : seg && seg.kind === 'path' ? seg.end : zones[zone].gates[0].at; };

  const ready = (async () => {
    man = await fetch(packUrl + 'video/manifest.json').then((r) => { if (!r.ok) throw new Error('no video pack'); return r.json(); });
    P = readPack(man);
    const [stage, mask, ...ims] = await Promise.all([img(packUrl + 'stage.jpg'), img(packUrl + 'video/' + man.mask), ...man.atlases.map((f) => img(packUrl + 'video/' + f))]);
    atlases = ims;
    await Promise.all(ims.map((i) => (i.decode ? i.decode().catch(() => {}) : 0)));
    const [W, H] = man.src;
    // the still stage with holes where she moves: the mask's brightness becomes its opacity
    const mc = document.createElement('canvas'); mc.width = W; mc.height = H;
    const mx = mc.getContext('2d'); mx.drawImage(mask, 0, 0, W, H);
    const md = mx.getImageData(0, 0, W, H); for (let i = 0; i < md.data.length; i += 4) { md.data[i + 3] = md.data[i]; }
    mx.putImageData(md, 0, 0);
    overlay = document.createElement('canvas'); overlay.width = canvas.width; overlay.height = canvas.height;
    const ox = overlay.getContext('2d'); ox.imageSmoothingQuality = 'high';
    const sh = stage.naturalWidth * H / W;                       // the top rows of the stage picture that match the clip's kept rows
    ox.drawImage(stage, 0, 0, stage.naturalWidth, sh, 0, 0, overlay.width, overlay.height);
    ox.globalCompositeOperation = 'destination-in'; ox.drawImage(mc, 0, 0, overlay.width, overlay.height);
    ctx = canvas.getContext('2d'); if (!ctx) throw new Error('no 2d canvas');
    ctx.imageSmoothingQuality = 'high';
    const at = P.at;
    zones = {
      home: { lo: at(9), hi: at(20) },                           // looks into the camera, lips closed, a small smile
      smile: { lo: at(141), hi: at(149) },                       // lips closed, eyes toward her screen (a faint half-smile at most)
    };
    for (const z of Object.values(zones)) { z.rest = closedIn(z.lo, z.hi); z.gates = []; }
    // the ways across: a dissolve between two real frames that look most alike (the pack's computed in-betweens are not used)
    for (const [fa, fb] of [[16, 144], [12, 144], [18, 147]]) {
      const a = at(fa), b = at(fb);
      zones.home.gates.push({ at: a, to: b, pics: [a, b] }); zones.smile.gates.push({ at: b, to: a, pics: [b, a] });
    }
    if (!zones.home.gates.length) throw new Error('video pack has no way between her runs');
    pos = at(14); zoneUntil = performance.now() / 1000 + rnd(3, 5);
    requestAnimationFrame(frame);
    return true;
  })();

  return {
    ready, mouthAt, get moving() { return !!ctx; }, kind: 'video',
    speak(env, clock) {
      if (!ctx) return;
      let k = current(); const t = performance.now() / 1000, on = shownS > 0.5 ? shownB : shownA;
      lead = { k: on, t0: t, dur: 0.14 };
      if (k >= zones.smile.lo && on < P.n) {                    // she talks to the camera: come up from her screen first, through a gate
        const g = zones.smile.gates.reduce((b, c) => (P.jump(k, c.at) < P.jump(k, b.at) ? c : b));
        const pics = [on, ...g.pics].filter((x, i, l) => !i || x !== l[i - 1]);
        lead = { pics, t0: t, dur: 0.16 * (pics.length - 1), then: g.to }; k = g.to; zone = 'home';
      }
      plan = planTalk(P, env, k, { home: P.at(14) }); line = { env, clock }; mode = 'talk'; seg = null;
    },
    stopSpeaking() {
      if (mode !== 'talk') return;
      const k = current(), t = performance.now() / 1000;
      mode = 'idle'; line = null; plan = null; pos = k; seg = null;
      zone = 'home'; zoneUntil = t + rnd(3.5, 6);
    },
    pose() {}, lookAt() {},                                       // the clip has only the poses she really struck
    get shown() { return null; },
    /** what is on screen now (for checking): clip frame numbers, the blend between them, her lip gap 0..1 */
    get now() { if (!ctx) return null; const op = (k) => (k < P.n ? P.open[k] : 0), o = op(shownA) * (1 - shownS) + op(shownB) * shownS;
      const num = (k) => (k < P.n ? P.F[k].f : 1000 + k);        // clip frame number; 1000+ marks an in-between picture
      return { mode, zone, a: num(shownA), b: num(shownB), mix: +shownS.toFixed(2), mouth: +o.toFixed(3) }; },
    get stats() { return { fps: Math.round(fps * 10) / 10, frames, changes, pictures: P ? P.n : 0 }; },
    get debug() { return { log, plan, pack: P, planStats: plan ? planStats(P, plan) : null }; },
  };
}
