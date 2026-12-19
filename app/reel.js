// Mallory as real moving video. Every picture of her on screen is a real frame of her one stream clip (pack/reel-*.webp),
// or two neighbouring real frames dissolving into each other. Nothing is generated and nothing is bent into a new shape.
//
// How it works ("video texture"):
//   - all real frames sit on the graphics card; reel.json says for every frame how open her mouth is, how much she smiles,
//     where she looks, where her head is, and which other frames look so alike that the film can jump there unnoticed;
//   - a playhead keeps walking through the clip at the clip's own speed: forwards, a short way backwards, or over a jump
//     (cross-faded in 80-140 ms). Each step is chosen by looking about half a second ahead and adding up how far each
//     possible path is from what she should be doing now (idle, listening, thinking, talking, laughing, settling);
//   - while she talks, "what she should be doing" is the loudness of the voice line: the real mouth opening of the shown
//     frame follows it, and her lips close in the pauses;
//   - the room behind her is the sharp restored still (pack/stage.jpg); she is laid over it through pack/reel-mask.webp.
//
// createAvatar(canvas, { packUrl }) -> same members as app/avatar.js:
//   ready, speak(env, clock, mood), stopSpeaking(), mouthAt(env, t), pose(), lookAt(x, y, seconds), moving, shown
// plus gesture(name, strength), setPosture(name), setMode(name) for the director, and engine / stats for checking.

/** Mouth opening 0..1 wanted at time t of a line: the loudness slightly ahead of the sound, since lips move before the voice. */
export function mouthAt(env, t) {
  const i = (t + 0.06) * 50, a = Math.floor(i), f = i - a;
  const v = (k) => (k >= 0 && k < env.length ? parseInt(env[k], 16) / 15 : 0);
  const x = v(a) * (1 - f) + v(a + 1) * f;
  return Math.pow(x, 0.75);
}

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

// ---------------------------------------------------------------------------------------------------------------------
// 1. The motion engine (no drawing in here, so it can be tested without a browser)
// ---------------------------------------------------------------------------------------------------------------------

/** What each state wants, and how freely it may jump. All costs are "per second of showing a frame". */
export const TUNE = {
  horizon: 0.7,            // seconds of look-ahead
  depth: 8,                // at most this many steps ahead
  talkGain: 0.62,          // loudest voice -> this much of the clip's widest mouth opening
  talkLead: 0.04,          // extra seconds the mouth runs ahead of the sound, on top of mouthAt's own lead (measured: lips now lead the voice by about 50 ms, as real lips do; 0.12 led by 150 ms)
  maxBack: 0.4,            // longest stretch of backwards mouth motion while talking, seconds
  heatLife: 5,             // seconds until a visited frame is "fresh" again
  heat: 0.12,              // penalty for showing a stretch that was shown a moment ago
  slowBelow: 0.9,          // a calm loop shorter than this many seconds is played slower, as a slow drift
  slowest: 0.4,
  wild: 3.0,               // head speed (pixels per frame) above which the picture is a blurred swing: never a place to stay
  trip: 0,                 // chance that a long enough line takes her through the real head swing of the clip and back. Off: measured in the browser, the swing's own mouth shapes ran against the voice (mouth open in 43% of the pauses of that line)
  jump: {                  // per state: base cost, cost per unit of reel.json jump cost, highest jump cost taken, seconds between jumps
    idle: [0.07, 0.9, 0.4, 1.1], listening: [0.05, 0.7, 0.42, 0.7], thinking: [0.05, 0.7, 0.42, 0.7],
    talking: [0.05, 0.55, 0.45, 0.42], laughing: [0.04, 0.5, 0.45, 0.5], settle: [0.06, 0.8, 0.4, 0.8],
  },
};

export function createEngine(reel, { rng = Math.random, tune = TUNE } = {}) {
  const F = reel.frames, N = Math.min(reel.count || F.length, F.length), fps = reel.fps || 30, tick = 1 / fps;
  const per = (reel.cols || 6) * (reel.rows || 10);
  const same = new Uint8Array(N);                  // 1 = this frame is a copy of the one before it (the clip repeats frames)
  const knowsCopies = N > 0 && F[0].u != null;     // the reel says itself which frames are the same picture
  if (knowsCopies) for (let f = 1; f < N; f++) same[f] = F[f].u === F[f - 1].u ? 1 : 0;
  let loaded = 0;                                  // atlases on the graphics card so far
  let zone = [0, N - 1];                           // the stretch of the clip she may be in right now
  const cap = (f) => !!F[f].caption;
  const here = (f) => f >= 0 && f < N && !cap(f) && Math.floor(f / per) < loaded;
  const ok = (f) => here(f) && f >= zone[0] && f <= zone[1];
  const canon = (f) => { while (f > 0 && same[f] && !cap(f - 1)) f--; return f; };
  /** the next different real frame after f, or -1 */
  function succ(f) {
    let g = f + 1; while (g < N && (same[g] || cap(g))) g++;
    return g < N && ok(g) && g - f <= 6 ? g : -1;
  }
  function pred(f) {
    let g = f - 1; while (g >= 0 && cap(g)) g--;
    if (g < 0) return -1; g = canon(g);
    return ok(g) && f - g <= 6 ? g : -1;
  }
  const span = (a, b) => clamp(Math.abs(b - a) * tick, tick, 0.2);

  // measurements, normalised over the clip
  const mx = (k) => Math.max(1e-6, ...F.slice(0, N).map((q) => q[k] || 0));
  const openMax = mx('open'), smileMax = mx('smile');
  const open = (f) => (F[f].open || 0) / openMax, smile = (f) => (F[f].smile || 0) / smileMax, lid = (f) => F[f].blink || 0;
  const gaze = (f) => F[f].gaze || [0, 0];
  const away = (f) => Math.min(1, Math.hypot(gaze(f)[0], gaze(f)[1]));
  /** how fast her head is moving at this frame: pixels per frame, and 0 still .. 1 fast */
  const speedPx = new Float32Array(N), motion = new Float32Array(N);
  for (let f = 0; f < N; f++) {
    const a = Math.max(0, f - 2), b = Math.min(N - 1, f + 2);
    speedPx[f] = Math.hypot(F[b].cx - F[a].cx, F[b].cy - F[a].cy) / (b - a); motion[f] = clamp(speedPx[f] / 2.2, 0, 1);
  }
  // The clip has stretches where her head swings fast and blurs. They are real and may be passed through while she talks,
  // but nothing can loop or rest there, so they cut the clip into "islands". She lives on one island (the one she starts on).
  const islands = [];
  {
    const w = new Uint8Array(N); let lastWild = -99;
    for (let f = 0; f < N; f++) if (speedPx[f] > tune.wild) { if (f - lastWild < 14) for (let g = lastWild; g < f; g++) w[g] = 1; w[f] = 1; lastWild = f; }
    let a = -1;
    for (let f = 0; f <= N; f++) { const calm = f < N && !w[f]; if (calm && a < 0) a = f; if (!calm && a >= 0) { if (f - a >= 8) islands.push([a, f - 1]); a = -1; } }
    if (!islands.length) islands.push([0, N - 1]);
  }
  let home = islands[0], trip = null;              // trip: the way over the swing to the next island and back, if there is one
  function setHome(f) {
    home = islands.find((i) => f >= i[0] && f <= i[1]) || islands[0]; zone = home.slice();
    const k = islands.indexOf(home), nx = islands[k + 1]; trip = null;
    if (!nx) return;
    // over there she may stay between the first frames after the swing and the last closed-mouth frame within about a second
    let hi = nx[0]; for (let f = nx[0]; f <= Math.min(nx[1], nx[0] + Math.round(fps * 0.75)); f++) if (open(f) < 0.1) hi = f;
    trip = { lo: nx[0], hi: Math.min(nx[1], hi + 3) };
  }
  const jumps = (f) => (reel.next && reel.next[f]) || [];
  /** how far (0 near .. 1 far) a frame is from the nearest frame where her mouth is clearly open: from a "ready" frame speech can start at once */
  const ready = new Float32Array(N);
  for (let f = 0; f < N; f++) { let best = 99; for (let g = Math.max(0, f - 12); g <= Math.min(N - 1, f + 12); g++) if (open(g) >= 0.28 && Math.abs(g - f) < best) best = Math.abs(g - f); ready[f] = clamp((best * tick - 0.1) / 0.25, 0, 1); }

  // ---- state ---------------------------------------------------------------------------------------------------------------
  let T = 0;                                       // engine clock, seconds
  let from = 0, to = 0, phase = 1, edgeDur = tick, edgeKind = 'f', dir = 1, started = false;
  let mode = 'idle', line = null, mood = 'smile', settleUntil = -1, laughUntil = -1;
  let lookWant = null, lookUntil = -1;
  let backRun = 0, sinceRev = 9, sinceJump = 9, speed = 1, speedWant = 1;
  let goal = -1, goalUntil = -1, goalState = '';
  let away1 = null;                                // the trip in progress: { phase: 'out' | 'stay' | 'back' }
  const heat = new Float32Array(N); let heatAt = 0;
  const recent = [];                               // frames reached in the last seconds, for the slow drift
  const log = { jumps: [], steps: [], trips: [] };  // what was really played, for checking

  let smileUntil = -1, thinkUntil = -1;
  let place = 'home', lastHop = -9, script = null; // where she is: 'home' | 'smile' | 'laugh' | 'think'; script: a real stretch being played straight through

  // The clip's other real moments. Thinking: the longest closed-mouth stretch where she looks away, found from the measurements.
  // It lies beyond the head swing, so she gets there by a slow dissolve between two real frames (a "hop"), never by a cut and
  // never by bending a picture. A smile or laugh stretch is used only when the pack names one (reel.moments.smile, checked by
  // eye): this clip has none. Its highest "smile" measurement (frames 129-135) is a mid-word mouth shape, so it is not used.
  const places = (() => {
    if (islands.length < 2) return null;
    const far = (f) => islands.findIndex((i) => f >= i[0] && f <= i[1]) > 0;
    const out = {}, given = reel.moments || {};
    if (given.smile && far(given.smile.lo)) out.smile = { ...given.smile };
    if (given.think && far(given.think.lo)) return { ...out, think: { ...given.think } };
    let best = null, a = -1, ref = islands[0][0];
    for (let f = islands[0][0]; f <= islands[0][1]; f++) if (open(f) < open(ref)) ref = f;   // her resting frame: lips closed, at home
    for (let f = 0; f <= N; f++) {
      const fits = f < N && far(f) && open(f) < 0.12 && away(f) > 0.5 && lid(f) < 0.6 && speedPx[f] < 1.2 && !(out.smile && f >= out.smile.lo);
      if (fits && a < 0) a = f;
      if (!fits && a >= 0) {                                      // of the stretches long enough, the one that looks most like her resting frame: the gentlest hop
        const m = (a + f - 1) >> 1, d = Math.hypot(F[m].cx - F[ref].cx, F[m].cy - F[ref].cy) / 25 + Math.abs((F[m].yaw || 0) - (F[ref].yaw || 0)) / 25;
        if (f - a >= 4 && (!best || d < best.d)) best = { lo: a, hi: f - 1, d };
        a = -1;
      }
    }
    if (best) out.think = { lo: best.lo, hi: best.hi };
    return out.smile || out.think ? out : null;
  })();

  const state = () => (T < laughUntil ? 'laughing' : line ? 'talking' : mode === 'thinking' || T < thinkUntil ? 'thinking' : T < smileUntil ? 'smiling' : mode === 'listening' ? mode : T < settleUntil ? 'settle' : 'idle');
  const loud = (lt) => mouthAt(line.env, lt + tune.talkLead);
  // what the mouth should do: the loudness, smoothed to what real lips can follow (about one picture of the clip)
  const target = (lt) => (line ? Math.min(1, (loud(lt - 0.04) + 2 * loud(lt) + loud(lt + 0.04)) / 4 * (mood === 'soft' ? 0.85 : 1) * tune.talkGain) : 0);

  /** how wrong it would be to show frame f, per second, in state s at line time lt */
  function want(f, s, lt) {
    const o = open(f), h = heat[f] * tune.heat;
    if (s === 'talking') {
      const t = target(lt), d = o - t;
      // an open mouth in a pause is worse than a closed one on a quiet syllable
      // in a pause she waits where the next syllable is only a step away
      return 5.2 * Math.abs(d) * (d > 0 && t < 0.07 ? 1.7 : 1) + 0.25 * motion[f] + 0.3 * away(f) + h * 0.5 + (t < 0.1 ? 0.9 * ready[f] : 0);
    }
    if (s === 'laughing') return 2.2 * (1 - smile(f)) + (line ? 2.6 * Math.abs(o - Math.max(0.3, target(lt))) : 1.2 * Math.abs(o - 0.35)) + h * 0.4;
    const shut = 3.4 * o + 1.6 * Math.max(0, o - 0.12);         // every other state: lips together
    let c;
    if (s === 'listening') c = shut + 1.1 * away(f) + 0.7 * motion[f] + 0.25 * (1 - smile(f));
    else if (s === 'thinking') c = shut + 1.2 * (1 - away(f)) + 0.5 * motion[f] + 0.9 * ready[f];
    else if (s === 'settle') c = shut + 0.9 * (1 - smile(f)) + 0.6 * motion[f] + 0.5 * away(f);
    else if (s === 'smiling') c = shut + 1.6 * (1 - smile(f)) + 0.6 * motion[f];
    else {
      c = shut + 1.0 * motion[f] + 0.35 * (1 - smile(f)) + 0.6 * away(f) + 0.3 * Math.max(0, lid(f) - 0.6);
      if (lookWant && T < lookUntil) c += 0.45 * Math.min(1, Math.hypot(gaze(f)[0] - lookWant[0], gaze(f)[1] - lookWant[1]));
    }
    // she never rests on one spot: a point inside the calm stretch that she drifts toward, moved every few seconds
    if (goal >= 0) c += 1.3 * Math.min(1, Math.max(0, Math.abs(f - goal) - 2) * tick / 0.2);
    return c + h;
  }
  /** a new place inside the calm stretch to drift to */
  function newGoal(s) {
    let best = Infinity; const g0 = goal; goal = -1;
    const c = []; for (let f = zone[0]; f <= zone[1]; f++) { if (!ok(f) || same[f]) continue; const v = want(f, s, 0); c.push([f, v]); if (v < best) best = v; }
    const near = c.filter((q) => q[1] <= best + 0.3 && q[0] !== g0);
    goal = near.length ? near[Math.floor(rng() * near.length) % near.length][0] : g0;
    goalUntil = T + 1.3 + rng() * 2.6; goalState = s;
  }

  /** every step that may follow frame f when moving in direction d */
  function moves(f, d, s, back, rev, sj, allowJump) {
    const out = [], talk = s === 'talking' || s === 'laughing';
    const a = succ(f), b = pred(f);
    if (a >= 0) out.push({ to: a, d: 1, dur: span(f, a), kind: 'f', mc: d < 0 ? (talk ? 0.02 + (rev < 0.12 ? 0.1 : 0) : 0.008 + (rev < 0.1 ? 0.03 : 0)) : 0 });
    if (b >= 0) {
      const dur = span(b, f), turn = d > 0, moving = open(f) > 0.1 || open(b) > 0.1;      // only moving lips look wrong backwards
      const tooLong = talk && moving && back + dur > tune.maxBack;
      if (!tooLong || a < 0) out.push({ to: b, d: -1, dur, kind: 'b', back: moving ? dur : 0, mc: (talk ? 0.15 : 0.01) * dur + (turn ? (talk ? 0.04 + (rev < 0.12 ? 0.1 : 0) : 0.008 + (rev < 0.1 ? 0.03 : 0)) : 0) });
    }
    if (allowJump) {
      const [base, k, most, gap] = tune.jump[s] || tune.jump.idle;
      if (sj >= gap || !out.length) {
        let n = 0;
        for (const [g0, c] of jumps(f)) {
          if (c > most && out.length) break;
          const g = canon(g0); if (!ok(g) || g === f || g === a || g === b) continue;
          out.push({ to: g, d: 1, dur: 0.08 + 0.06 * clamp(c / 0.45, 0, 1), kind: 'j', mc: base + k * c, cost: c });
          if (++n >= 4) break;
        }
      }
    }
    return out;
  }
  const backAfter = (m, back) => (m.d < 0 ? (m.back ? back + m.back : back) : 0);

  function ahead(f, d, s, lt, el, depth, back, rev, sj, jumped) {
    if (el >= tune.horizon || depth >= tune.depth) return 0;
    let best = Infinity;
    for (const m of moves(f, d, s, back, rev, sj, !jumped && depth < 2)) {
      const c = m.mc + want(m.to, s, lt + m.dur) * m.dur
        + ahead(m.to, m.d, s, lt + m.dur, el + m.dur, depth + 1, backAfter(m, back), m.d !== d ? 0 : rev + m.dur, m.kind === 'j' ? 0 : sj + m.dur, jumped || m.kind === 'j');
      if (c < best) best = c;
    }
    return best === Infinity ? want(f, s, lt) * (tune.horizon - el) + 1 : best;   // a dead end: nowhere to go from here
  }

  function choose(s) {
    const lt = line ? line.clock() : 0, f = to;
    const opts = moves(f, dir, s, backRun, sinceRev, sinceJump, true);
    let best = null, bestC = Infinity;
    for (const m of opts) {
      let c = m.mc + want(m.to, s, lt + m.dur) * m.dur
        + ahead(m.to, m.d, s, lt + m.dur, m.dur, 1, backAfter(m, backRun), m.d !== dir ? 0 : sinceRev + m.dur, m.kind === 'j' ? 0 : sinceJump + m.dur, m.kind === 'j');
      if (s !== 'talking') c += rng() * 0.012;                   // she never does exactly the same thing twice
      m.total = c;
      if (c < bestC) { bestC = c; best = m; }
    }
    return best;
  }

  // ---- the trip over the swing --------------------------------------------------------------------------------------------
  const lineLeft = () => (line ? line.env.length / 50 - line.clock() : 0);
  /** seconds it takes to walk back from frame f to the home island */
  const wayBack = (f) => Math.max(0, f - home[1]) * tick;
  function tripStep(s) {
    const f = to;
    if (!away1) {
      // start one: she is talking, has reached the far end of her home stretch moving forward, and the line is long enough to go and come back
      if (!trip || s !== 'talking' || line.tripDone || dir < 0 || f < home[1] - 5 || !here(trip.hi)) return null;
      const need = (trip.lo - f) * tick + wayBack(trip.lo + 2) + 0.5;
      if (lineLeft() < need) return null;
      line.tripDone = true;
      if (rng() > tune.trip) return null;
      away1 = { phase: 'out', t: T, from: f }; zone = [home[0], trip.hi];
      log.trips.push({ t: +T.toFixed(2), from: f, left: +lineLeft().toFixed(2) });
    }
    if (away1.phase === 'out') {
      if (s !== 'talking') away1.phase = 'back';                               // she was cut off on the way: turn round at once
      else if (f >= trip.lo) { away1.phase = 'stay'; zone = [trip.lo, trip.hi]; }
      else { const g = succ(f); if (g >= 0) return { to: g, d: 1, dur: span(f, g), kind: 'f' }; away1.phase = 'back'; }
    }
    if (away1.phase === 'stay') {
      if (s === 'talking' && lineLeft() > wayBack(f) + 0.45) return null;      // free to talk over there for a while
      away1.phase = 'back'; zone = [home[0], trip.hi];
    }
    if (f <= home[1]) { away1 = null; zone = home.slice(); return null; }       // home again
    const g = pred(f); if (g < 0) { away1 = null; zone = home.slice(); return null; }
    return { to: g, d: -1, dur: span(g, f), kind: 'b' };
  }

  // ---- hops between her real moments ---------------------------------------------------------------------------------------
  /** how different two frames look (about 0 same .. 1 clearly apart): head position, turn and mouth */
  const apart = (f, g) => Math.hypot(F[f].cx - F[g].cx, F[f].cy - F[g].cy) / 25 + Math.abs((F[f].yaw || 0) - (F[g].yaw || 0)) / 25 + Math.abs(open(f) - open(g));
  function hop(f, lo, hi, s, lt, name) {
    let best = -1, bc = Infinity;
    for (let g = lo; g <= hi; g++) { if (!here(g) || same[g] || cap(g)) continue; const c = apart(f, g) + 0.4 * want(g, s, lt); if (c < bc) { bc = c; best = g; } }
    if (best < 0) return null;
    const d = apart(f, best);
    if (name === 'home') setHome(best); else { home = islands.find((i) => best >= i[0] && best <= i[1]) || home; zone = [lo, hi]; trip = null; }
    place = name; lastHop = T; goal = -1; script = null;
    // coming back to answer is quicker, so her lips are already hers when the first word sounds
    return { to: best, d: 1, dur: line ? clamp(0.2 + 0.08 * d, 0.24, 0.28) : clamp(0.26 + 0.1 * d, 0.3, 0.44), kind: 'j', cost: +d.toFixed(2), hop: name };
  }
  function placeStep(s) {
    if (!places || away1) return null;
    const f = to, lt = line ? line.clock() : 0;
    let wantP = 'home';
    if (!line) {
      if (s === 'laughing' && places.smile) wantP = 'laugh';
      else if (s === 'thinking' && places.think) wantP = 'think';
      else if (s === 'smiling' && places.smile) wantP = 'smile';
    }
    if (wantP === place) {
      if (!script) return null;
      const g = f < script.until ? succ(f) : -1;                 // the real stretch, played straight through as it was shot
      if (g >= 0) return { to: g, d: 1, dur: span(f, g), kind: 'f' };
      zone = script.then; script = null; return null;
    }
    if (!line && T - lastHop < 0.5) return null;                 // never flutter between places
    if (wantP === 'home') { const h = islands[0]; return hop(f, h[0], h[1], line ? 'listening' : s, lt, 'home'); }
    if (place !== 'home' && !(place === 'smile' && wantP === 'laugh') && !(place === 'laugh' && wantP === 'smile')) return hop(f, islands[0][0], islands[0][1], 'idle', lt, 'home');
    const P = places.smile;
    if (wantP === 'think') return hop(f, places.think.lo, places.think.hi, s, lt, 'think');
    if (place === 'smile' || place === 'laugh') { place = wantP; zone = wantP === 'laugh' ? [P.lo, P.soft] : [P.soft, P.hi]; script = null; return null; }
    const e = hop(f, P.lo, P.lo, s, lt, wantP);                  // land where the smile starts to rise, then let the clip play
    if (e) { zone = [P.lo, P.hi]; script = wantP === 'laugh' ? { until: P.peak, then: [P.lo, P.soft] } : { until: Math.min(P.hi, P.soft + 3), then: [P.soft, P.hi] }; }
    return e;
  }

  function cool(dt) { const k = Math.exp(-dt / tune.heatLife); for (let i = 0; i < N; i++) heat[i] *= k; }

  function arrive() {
    const f = to, s = state();
    if (T - heatAt > 0.25) { cool(T - heatAt); heatAt = T; }
    heat[f] = Math.min(3, heat[f] + 1);
    recent.push([T, f]); while (recent.length && T - recent[0][0] > 2.2) recent.shift();
    const still = s !== 'talking' && s !== 'laughing' && !away1;
    if (!still) goal = -1; else if (goal < 0 || T > goalUntil || goalState !== s || !ok(goal)) newGoal(s);
    const forced = placeStep(s) || tripStep(s);
    const best = forced || choose(s);
    log.steps.push([+T.toFixed(3), f, away1 ? 'x' + away1.phase[0] : s[0] + s[1]]); if (log.steps.length > 6000) log.steps.shift();
    if (!best) { from = f; phase = 1; return false; }             // only one frame available yet: wait for more
    from = f; to = best.to; phase = 0; edgeDur = best.dur; edgeKind = best.kind;
    if (best.d !== dir && best.kind !== 'j') sinceRev = 0; else sinceRev += best.dur;
    backRun = forced ? 0 : backAfter(best, backRun);
    sinceJump = best.kind === 'j' ? 0 : sinceJump + best.dur;
    dir = best.d;
    if (best.kind === 'j') {
      log.jumps.push({ t: +T.toFixed(3), from: f, to: best.to, cost: best.cost, fade: Math.round(best.dur * 1000), state: s, hop: best.hop });
      if (log.jumps.length > 2000) log.jumps.shift();
      recent.length = 0;
    }
    // a short calm loop is played slower, as a slow drift, so it never looks like a ticking loop
    speedWant = 1;
    if (still && recent.length > 3 && T - recent[0][0] > 1.2) {
      let lo = N, hi = 0; for (const [, g] of recent) { if (g < lo) lo = g; if (g > hi) hi = g; }
      const secs = (hi - lo + 1) * tick;
      if (secs < tune.slowBelow) speedWant = clamp(tune.slowest + (1 - tune.slowest) * (secs / tune.slowBelow) * 0.6, tune.slowest, 1);
    }
    return true;
  }

  return {
    fps, same, motion, speedPx, islands, log, tune, knowsCopies,
    open, smile, lid, gaze, succ, pred, canon, want, state,
    get zone() { return zone.slice(); }, get home() { return home.slice(); }, get trip() { return trip && { ...trip }; }, get goal() { return goal; },
    /** more of the clip arrived: atlases 0..n-1 can be shown now */
    setLoaded(n) { loaded = n; if (!started && here(0)) { started = true; const f0 = canon(reel.start != null && here(reel.start) ? reel.start : firstCalm()); setHome(f0); from = to = f0; phase = 1; } },
    get started() { return started; },
    /** move the playhead on by dt seconds */
    advance(dt) {
      if (!started) return;
      T += dt;
      const st = state(), quick = st === 'talking' || st === 'laughing' || !!away1 || !!script;
      speed += (speedWant - speed) * Math.min(1, dt * 2.5); if (quick) speed = Math.max(speed, 0.85);
      let left = dt * (quick ? 1 : speed), guard = 0;
      while (left > 0 && guard++ < 8) {
        if (phase >= 1) { if (!arrive()) return; }
        const room = (1 - phase) * edgeDur;
        if (left < room) { phase += left / edgeDur; left = 0; } else { left -= room; phase = 1; }
      }
      if (phase >= 1) arrive();
    },
    /** what to draw now: frames a and b mixed by w, and the measurements of that mix */
    view() {
      const w = edgeKind === 'j' ? phase * phase * (3 - 2 * phase) : phase;
      const mixv = (fn) => fn(from) * (1 - w) + fn(to) * w;
      return { a: from, b: to, w, kind: edgeKind, open: mixv(open), smile: mixv(smile), lid: mixv(lid),
        gazeX: mixv((f) => gaze(f)[0]), gazeY: mixv((f) => gaze(f)[1]), state: away1 ? 'trip-' + away1.phase : state(), speed, T };
    },
    speak(env, clock, m = 'smile') { line = { env, clock, tripDone: false }; mood = m; if (mode === 'thinking' || mode === 'listening') mode = 'idle'; settleUntil = smileUntil = thinkUntil = -1; },
    stop() { if (line) settleUntil = T + 1.6; line = null; },
    setMode(m) { mode = m === 'listening' || m === 'thinking' ? m : 'idle'; },
    laugh(seconds = 1.1) { laughUntil = T + seconds; },
    /** her real smile: the clip's smile stretch played through, then the soft closed smile held for the rest of the time */
    smile(seconds = 2.6) { smileUntil = T + seconds; },
    think(seconds = 1.2) { thinkUntil = T + seconds; },
    get place() { return place; }, places,
    lookAt(x, y, seconds = 2.5) { lookWant = [x, y]; lookUntil = T + seconds; },
    get time() { return T; },
  };

  /** where she starts: the calmest closed-mouth frame, eyes on the camera, that is already loaded */
  function firstCalm() {
    let best = 0, bc = Infinity;
    for (let f = 0; f < N; f++) { if (!here(f)) continue; const c = want(f, 'listening', 0) + want(Math.min(N - 1, f + 2), 'listening', 0) * 0.5; if (c < bc) { bc = c; best = f; } }
    return best;
  }
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. The picture
// ---------------------------------------------------------------------------------------------------------------------

const VERT = 'attribute vec2 a; varying vec2 v; void main(){ v = vec2(a.x * .5 + .5, .5 - a.y * .5); gl_Position = vec4(a, 0., 1.); }';
const frag = (fw, fh) => `precision highp float;
uniform sampler2D A, B, S, M, K;
uniform vec2 OA, OB, ZA, ZB;      // where the two frames sit in their atlases (texels), and the atlas sizes
uniform float W, ON, SV, SH, TK, E0, E1;
varying vec2 v;
const vec2 FR = vec2(${fw}., ${fh}.);
vec3 tp(sampler2D t, vec2 o, vec2 z, vec2 p) { return texture2D(t, (o + clamp(p, vec2(0.), FR - 1.) + .5) / z).rgb; }
vec4 cw(float f) { float f2 = f * f, f3 = f2 * f; return vec4(-.5 * f3 + f2 - .5 * f, 1.5 * f3 - 2.5 * f2 + 1., -1.5 * f3 + 2. * f2 + .5 * f, .5 * f3 - .5 * f2); }
vec3 row(sampler2D t, vec2 o, vec2 z, vec2 i, float y, vec4 w) {
  return tp(t, o, z, i + vec2(-1., y)) * w.x + tp(t, o, z, i + vec2(0., y)) * w.y + tp(t, o, z, i + vec2(1., y)) * w.z + tp(t, o, z, i + vec2(2., y)) * w.w;
}
// one real frame, enlarged with a bicubic (Catmull-Rom) filter: 16 exact texels
vec3 frame(sampler2D t, vec2 o, vec2 z) {
  vec2 p = v * FR - .5, i = floor(p), f = p - i; vec4 wx = cw(f.x), wy = cw(f.y);
  return row(t, o, z, i, -1., wx) * wy.x + row(t, o, z, i, 0., wx) * wy.y + row(t, o, z, i, 1., wx) * wy.z + row(t, o, z, i, 2., wx) * wy.w;
}
float mask(vec2 q) { return texture2D(M, q).r; }
void main() {
  vec3 room = texture2D(S, vec2(v.x, v.y * SV)).rgb;
  if (ON < .5) { gl_FragColor = vec4(room, 1.); return; }
  // where she is: the mask, softened once more so the join is a wide feather
  vec2 e = 1.6 / FR;
  float m = (mask(v) * 2. + mask(v + vec2(e.x, 0.)) + mask(v - vec2(e.x, 0.)) + mask(v + vec2(0., e.y)) + mask(v - vec2(0., e.y))) / 6.;
  float a = smoothstep(E0, E1, m);
  if (a <= 0.) { gl_FragColor = vec4(room, 1.); return; }
  vec3 c = frame(A, OA, ZA);
  if (W > .002) c = mix(c, frame(B, OB, ZB), W);
  // the restored room is a touch different in tone from the raw clip: bring the clip to the room, smoothly, so no step shows
  c += (texture2D(K, v).rgb - .5) * TK;
  gl_FragColor = vec4(mix(room, c, a), 1.);
}`;

const loadImage = (src) => new Promise((yes, no) => { const i = new Image(); i.onload = () => yes(i); i.onerror = () => no(new Error('missing ' + src)); i.src = src; });
async function loadPicture(src) {
  if (typeof createImageBitmap === 'function') {
    try {
      const r = await fetch(src); if (!r.ok) throw new Error('missing ' + src);
      return await createImageBitmap(await r.blob());
    } catch (err) { if (/missing/.test(err.message)) throw err; }
  }
  return loadImage(src);
}

export function createAvatar(canvas, { packUrl, tune = TUNE, atlases: given = null, reel: givenReel = null } = {}) {
  const W = canvas.width, H = canvas.height;
  const stats = { frames: 0, held: 0, maxHeld: 0, slow: 0, worst: 0, bytes: 0, firstPicture: 0, firstMotion: 0, allIn: 0, reset() { this.frames = this.held = this.maxHeld = this.slow = this.worst = 0; } };
  const t0 = performance.now();
  let gl = null, U = null, engine = null, reel = null, raf = 0, last = 0, lastSig = '', heldMs = 0, on = false, dead = false;
  const tex = [];                                  // one texture per atlas
  let texStage = null, texMask = null, texTone = null;
  const api = {
    ready: null, mouthAt, moving: true, stats,
    speak(env, clock, mood = 'smile') { engine && engine.speak(env, clock, mood); },
    stopSpeaking() { engine && engine.stop(); },
    /** the old "animated photo" could be posed; real video cannot: kept so nothing that calls it breaks */
    pose() {},
    lookAt(x, y, seconds = 2.5) { engine && engine.lookAt(x, y, seconds); },
    /** the director's cues: only what the real clip can show is acted (laugh, thinking); the rest is left to the film itself */
    gesture(name, strength = 0.6) {
      if (!engine) return;
      const real = engine.places && engine.places.smile;                 // a smile stretch the pack names; her one clip has none
      if (name === 'laugh') { if (real) engine.laugh(1.0 + 0.8 * strength); }   // no real laugh or smile footage: nothing is faked
      else if (name === 'smile') { if (real) engine.smile(2.2 + 1.6 * strength); }
      else if (name === 'think') engine.think(0.9 + 0.6 * strength);
    },
    setPosture() {},
    /** 'idle' | 'listening' | 'thinking' */
    setMode(name) { engine && engine.setMode(name); },
    get engine() { return engine; },
    get reel() { return reel; },
    /** what was drawn in the last frame (for checking): real frame numbers, their mix, and the measured look of that mix */
    get shown() { if (!engine || !engine.started) return null; const s = engine.view(); return { frame: s.a, next: s.b, mix: s.w, mouth: s.open, smile: s.smile, lid: s.lid, gazeX: s.gazeX, gazeY: s.gazeY, state: s.state, speed: s.speed }; },
    stop() { dead = true; cancelAnimationFrame(raf); },
  };

  const count = async (url) => { try { const r = await fetch(url, { method: 'HEAD' }); const n = +r.headers.get('content-length'); if (n) stats.bytes += n; } catch (err) { /* size unknown */ } };

  function setup() {
    gl = canvas.getContext('webgl', { antialias: false, alpha: false, premultipliedAlpha: false, powerPreference: 'high-performance' });
    if (!gl) throw new Error('no WebGL');
    const [fw, fh] = reel.frame;
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = gl.createProgram(); gl.attachShader(pr, sh(gl.VERTEX_SHADER, VERT)); gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, frag(fw, fh)));
    gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer()); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
    const a = gl.getAttribLocation(pr, 'a'); gl.enableVertexAttribArray(a); gl.vertexAttribPointer(a, 2, gl.FLOAT, false, 0, 0);
    U = Object.fromEntries(['A', 'B', 'S', 'M', 'K', 'OA', 'OB', 'ZA', 'ZB', 'W', 'ON', 'SV', 'SH', 'TK', 'E0', 'E1'].map((n) => [n, gl.getUniformLocation(pr, n)]));
    gl.uniform1i(U.A, 0); gl.uniform1i(U.B, 1); gl.uniform1i(U.S, 2); gl.uniform1i(U.M, 3); gl.uniform1i(U.K, 4);
    gl.uniform1f(U.ON, 0); gl.uniform1f(U.TK, 0); gl.uniform1f(U.E0, 0.12); gl.uniform1f(U.E1, 0.62); gl.uniform1f(U.SV, 1);
    gl.viewport(0, 0, W, H);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); dead = true; });
  }
  function texture(unit, source, linear = true) {
    const x = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, x);
    const f = linear ? gl.LINEAR : gl.NEAREST;
    for (const [k, val] of [[gl.TEXTURE_MIN_FILTER, f], [gl.TEXTURE_MAG_FILTER, f], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, val);
    if (source) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source);
    return x;
  }

  /** which frames are copies of the frame before them (the clip holds many pictures for two frames): compared as small pictures */
  let small = null, prevCell = null;
  function findCopies(pic, index) {
    const cols = reel.cols, rows = reel.rows, cw = 64, ch = 32, per = cols * rows;
    if (!small) { small = document.createElement('canvas'); small.width = cols * cw; small.height = rows * ch; }
    const x = small.getContext('2d', { willReadFrequently: true });
    const [fw, fh] = reel.frame, usedRows = Math.round(pic.height / fh);
    x.imageSmoothingQuality = 'high'; x.clearRect(0, 0, small.width, small.height);
    x.drawImage(pic, 0, 0, cols * fw, usedRows * fh, 0, 0, cols * cw, usedRows * ch);
    const d = x.getImageData(0, 0, small.width, small.height).data, diffs = [];
    for (let k = 0; k < per; k++) {
      const f = index * per + k; if (f >= reel.count) break;
      const cell = new Uint8Array(cw * ch), ox = (k % cols) * cw, oy = Math.floor(k / cols) * ch;
      for (let y = 0; y < ch; y++) for (let xx = 0; xx < cw; xx++) { const p = ((oy + y) * small.width + ox + xx) * 4; cell[y * cw + xx] = (d[p] * 2 + d[p + 1] * 5 + d[p + 2]) >> 3; }
      if (prevCell && prevCell.f === f - 1) { let s = 0; for (let i = 0; i < cell.length; i++) s += Math.abs(cell[i] - prevCell.c[i]); diffs.push([f, s / cell.length]); }
      prevCell = { f, c: cell };
    }
    return diffs;
  }
  const allDiffs = [];
  function markCopies(diffs) {
    for (const d of diffs) allDiffs.push(d);
    const sorted = allDiffs.map((d) => d[1]).sort((a, b) => a - b), top = sorted[Math.floor(sorted.length * 0.75)] || 1;
    const limit = Math.max(0.12, top * 0.14);       // a copy differs from the frame before it by far less than a real step does
    for (const [f, v] of allDiffs) engine.same[f] = v < limit ? 1 : 0;
    api.copies = { limit: +limit.toFixed(3), count: engine.same.reduce((a, b) => a + b, 0) };
  }

  /** the restored room is not exactly the tone of the raw clip. Measure the smooth difference once (on the frame the room was restored from). */
  function toneMap(stageImg, pic) {
    const sf = reel.stageFrame != null ? reel.stageFrame : 13, per = reel.cols * reel.rows;
    if (sf >= per || sf >= reel.count) return;
    const [fw, fh] = reel.frame, w = 160, h = Math.round(160 * fh / fw);
    const mk = () => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
    const a = mk(), b = mk(), ax = a.getContext('2d'), bx = b.getContext('2d');
    ax.imageSmoothingQuality = bx.imageSmoothingQuality = 'high';
    ax.drawImage(stageImg, 0, 0, stageImg.width, Math.round(stageImg.width * fh / fw), 0, 0, w, h);
    bx.drawImage(pic, (sf % reel.cols) * fw, Math.floor(sf / reel.cols) * fh, fw, fh, 0, 0, w, h);
    const A = ax.getImageData(0, 0, w, h).data, B = bx.getImageData(0, 0, w, h).data;
    let d = new Float32Array(w * h * 3);
    for (let i = 0, j = 0; i < A.length; i += 4, j += 3) for (let k = 0; k < 3; k++) d[j + k] = A[i + k] - B[i + k];
    const blur = (src) => {                                        // a wide soft blur: only the slow change of tone is kept
      const out = new Float32Array(src.length), r = 5;
      for (let pass = 0; pass < 2; pass++) {
        const s = pass ? out.slice() : src, horiz = pass === 0;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (let k = 0; k < 3; k++) {
          let sum = 0, n = 0;
          for (let o = -r; o <= r; o++) { const xx = horiz ? x + o : x, yy = horiz ? y : y + o; if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue; sum += s[(yy * w + xx) * 3 + k]; n++; }
          out[(y * w + x) * 3 + k] = sum / n;
        }
      }
      return out;
    };
    d = blur(blur(d));
    const px = new Uint8Array(w * h * 3); let mean = 0;
    for (let i = 0; i < d.length; i++) { px[i] = clamp(Math.round(127.5 + d[i]), 0, 255); mean += Math.abs(d[i]); }
    api.tone = { meanStep: +(mean / d.length).toFixed(2) };
    texTone = texture(4, null); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, w, h, 0, gl.RGB, gl.UNSIGNED_BYTE, px);
    gl.uniform1f(U.TK, 1);
  }

  function draw(now) {
    if (dead) return;
    raf = requestAnimationFrame(draw);
    const ms = last ? now - last : 16.7; last = now;
    const dt = Math.min(0.1, ms / 1000);
    if (!on) { gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4); return; }
    engine.advance(dt);
    const s = api.force || engine.view(), per = reel.cols * reel.rows, [fw, fh] = reel.frame;   // api.force = { a, b, w } shows one chosen mix (for checking)
    const put = (unit, f, uo, uz) => {
      const t = tex[Math.floor(f / per)], k = f % per;
      gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t.x);
      gl.uniform2f(uo, (k % reel.cols) * fw, Math.floor(k / reel.cols) * fh); gl.uniform2f(uz, t.w, t.h);
    };
    put(0, s.a, U.OA, U.ZA); put(1, s.b, U.OB, U.ZB);
    gl.uniform1f(U.W, s.a === s.b ? 0 : s.w);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    // bookkeeping for checking: how long the very same picture stayed up, and how even the frame rate is
    const sig = s.a === s.b ? 'f' + s.a : s.a + ':' + s.b + ':' + Math.round(s.w * 255);
    if (sig === lastSig) { heldMs += ms; if (heldMs > stats.maxHeld) stats.maxHeld = heldMs; stats.held++; } else heldMs = 0;
    lastSig = sig; stats.frames++; if (ms > 25) stats.slow++; if (ms > stats.worst) stats.worst = ms;
  }

  api.ready = (async () => {
    reel = givenReel || await fetch(packUrl + 'reel.json').then((r) => { if (!r.ok) throw new Error('no reel'); return r.json(); });
    if (!reel.frames || !reel.atlases || !reel.atlases.length) throw new Error('reel is empty');
    setup();
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
    if (max < reel.frame[0] * reel.cols || max < reel.frame[1] * reel.rows) throw new Error('graphics card too small for the reel');
    engine = createEngine(reel, { tune });
    // the room first: it is on screen as soon as it has arrived, before any of the film
    const stageImg = await loadImage(packUrl + 'stage.jpg');
    texStage = texture(2, stageImg);
    gl.uniform1f(U.SV, Math.min(1, (stageImg.width * reel.frame[1] / reel.frame[0]) / stageImg.height));
    texture(0, null); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array(3));
    raf = requestAnimationFrame(draw); stats.firstPicture = Math.round(performance.now() - t0);
    count(packUrl + 'stage.jpg'); count(packUrl + 'reel.json');
    const maskImg = reel.mask ? await loadImage(packUrl + reel.mask).catch(() => null) : null;
    texMask = texture(3, maskImg);
    if (!maskImg) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, 1, 1, 0, gl.RGB, gl.UNSIGNED_BYTE, new Uint8Array([255, 255, 255]));   // no mask: the whole clip is shown
    else count(packUrl + reel.mask);
    const addAtlas = (pic, i) => {
      const x = texture(0, pic);
      tex[i] = { x, w: pic.width, h: pic.height };
      if (!engine.knowsCopies) markCopies(findCopies(pic, i));
      if (i === 0) { try { toneMap(stageImg, pic); } catch (err) { /* the tone match is a nicety */ } }
      engine.setLoaded(i + 1);
      if (i === 0) { gl.uniform1f(U.ON, 1); on = true; stats.firstMotion = Math.round(performance.now() - t0); }
      if (pic.close) pic.close();
    };
    const get = (i) => (given ? Promise.resolve(given[i]) : (count(packUrl + reel.atlases[i]), loadPicture(packUrl + reel.atlases[i])));
    addAtlas(await get(0), 0);                      // she starts moving as soon as the first part of the film is in
    api.loaded = (async () => {                     // the rest arrives while she already moves
      for (let i = 1; i < reel.atlases.length; i++) { const pic = await get(i); await new Promise((r) => setTimeout(r, 60)); addAtlas(pic, i); }
      stats.allIn = Math.round(performance.now() - t0);
    })();
    api.loaded.catch((err) => console.warn('Mallory: part of the film did not arrive, she keeps moving with what is there.', err));
  })();
  return api;
}
