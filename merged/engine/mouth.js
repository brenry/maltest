// Mouth driver: follows a viseme timeline through the library of mouth exemplars.
// Pure logic (no DOM), so the same code runs in the page and in node for offline renders.

const FEATS = ['open', 'wide', 'round', 'press'];

// Critically damped follower: x chases target with time constant T (seconds).
function follow(state, target, dt, T) {
  const w = 1 / Math.max(T, 1e-3);
  const e = Math.exp(-w * dt);
  const d = state.x - target;
  const tmp = (state.v + w * d) * dt;
  state.v = (state.v - w * tmp) * e;
  state.x = target + (d + tmp) * e;
  return state.x;
}

/**
 * @param mouth  manifest.mouth from the avatar pack ({ex:[{f:[open,wide,round,press,jaw]}], weights})
 * @param targets viseme id -> {open, wide, round, press}
 */
export function createMouthDriver(mouth, targets, opts = {}) {
  const ex = mouth.ex.map((e) => e.f);
  const N = ex.length;
  const wts = (mouth.weights || [2.2, 1.2, 1.2, 0.8]).slice(0, 4);
  const lookahead = opts.lookahead ?? 0.045;   // seconds the mouth runs ahead of the sound
  const blend = opts.blend ?? 0.07;            // cross-fade between neighbouring visemes
  const sharp = opts.sharpness ?? 140;          // how strongly the nearest exemplar wins
  const K = 4;                                 // exemplars blended per frame (shader limit)
  const neutral = ex[0];

  let timeline = null;
  let clock = () => 0;
  let level = null;                            // optional () => 0..1 loudness
  const f = FEATS.map((_, k) => ({ x: neutral[k], v: 0 }));
  const w = new Float32Array(N); w[0] = 1;     // smoothed exemplar weights
  const alpha = { x: 0, v: 0 };                // how much of the mouth layer shows
  let cursor = 0;

  function targetAt(t) {
    const v = timeline.visemes;
    if (!v.length || t < v[0].t0 || t >= v[v.length - 1].t1) return null;
    while (cursor > 0 && v[cursor].t0 > t) cursor--;
    while (cursor < v.length - 1 && v[cursor].t1 <= t) cursor++;
    const cur = v[cursor];
    const a = targets[cur.v] || targets.sil;
    // Blend toward the neighbour near each boundary so shapes flow into one another.
    let b = null, m = 0;
    const half = Math.min(blend, (cur.t1 - cur.t0)) / 2;
    if (cursor < v.length - 1 && cur.t1 - t < half) { b = targets[v[cursor + 1].v]; m = 0.5 * (1 - (cur.t1 - t) / half); }
    else if (cursor > 0 && t - cur.t0 < half) { b = targets[v[cursor - 1].v]; m = 0.5 * (1 - (t - cur.t0) / half); }
    const out = FEATS.map((k) => (b ? a[k] + (b[k] - a[k]) * m : a[k]));
    // Viseme widths are written around 0.5 = "her resting width"; move them onto this library's own resting width.
    const nw = neutral[1];
    out[1] = out[1] >= 0.5 ? nw + (out[1] - 0.5) * 2 * (1 - nw) : nw * out[1] * 2;
    return { feat: out, viseme: cur.v };
  }

  return {
    /** Start following a timeline; clockFn returns seconds since the audio started. */
    setTimeline(tl, clockFn) { timeline = tl; clock = clockFn; cursor = 0; },
    setLevelSource(fn) { level = fn; },
    clear() { timeline = null; level = null; },
    get active() { return !!timeline; },
    /** Advance by dt seconds. Returns {idx, wt, alpha, feat}: up to 4 exemplars and their weights. */
    step(dt) {
      let tgt = null;
      if (timeline) tgt = targetAt(clock() + lookahead);
      const speaking = !!tgt && tgt.viseme !== 'sil';
      let goal = tgt ? tgt.feat : [neutral[0], neutral[1], neutral[2], neutral[3]];
      if (tgt && level) {
        // Loudness gates the opening: silence inside a word closes the mouth, peaks open it a little more.
        const l = Math.min(1, Math.max(0, level()));
        goal = goal.slice(); goal[0] *= 0.55 + 0.6 * l;
      }
      for (let k = 0; k < 4; k++) {
        // Closing for b/p/m has to land in time, so closures chase faster than openings.
        const closing = goal[0] < f[0].x;
        follow(f[k], goal[k], dt, k === 0 ? (closing ? 0.028 : 0.04) : 0.05);
      }
      follow(alpha, timeline ? 1 : 0, dt, timeline ? 0.05 : 0.12);

      // Soft nearest-neighbour weights over the library, then a short low-pass so picks never pop.
      // Distances are taken relative to the nearest exemplar, so one real mouth always leads and the blend stays crisp
      // even when the wanted shape sits between library entries.
      let sum = 0, dmin = Infinity;
      const raw = new Float32Array(N);
      for (let i = 0; i < N; i++) {
        let d = 0;
        for (let k = 0; k < 4; k++) { const e = (f[k].x - ex[i][k]) * wts[k]; d += e * e; }
        raw[i] = d; if (d < dmin) dmin = d;
      }
      for (let i = 0; i < N; i++) { raw[i] = Math.exp(-sharp * (raw[i] - dmin)); sum += raw[i]; }
      const a = 1 - Math.exp(-dt / 0.03);
      for (let i = 0; i < N; i++) w[i] += ((sum > 0 ? raw[i] / sum : (i === 0 ? 1 : 0)) - w[i]) * a;

      const idx = [0, 0, 0, 0], wt = [0, 0, 0, 0];
      for (let i = 0; i < N; i++) {
        let j = K - 1;
        if (w[i] <= wt[j]) continue;
        while (j > 0 && w[i] > wt[j - 1]) { wt[j] = wt[j - 1]; idx[j] = idx[j - 1]; j--; }
        wt[j] = w[i]; idx[j] = i;
      }
      const s = wt[0] + wt[1] + wt[2] + wt[3] || 1;
      for (let j = 0; j < K; j++) wt[j] /= s;
      return { idx, wt, alpha: Math.min(1, Math.max(0, alpha.x)), feat: f.map((s2) => s2.x), speaking };
    },
  };
}
