// Mallory's mouth while she talks: how open, how wide, how round, lips shut - and when. Measured from her REAL talking clip
// (mallory-live/_out/track/real.json, frames 21-141, lip gap and mouth width over her eye distance; see .tests/swarm/speech-timing/report.md):
//   - her lips are SHUT about a fifth of the talking time (gap < 0.02 of eye distance, 22 %), in closures of about 0.23 s at pauses
//   - when open they open clearly: median gap 0.072, top tenth 0.138, widest 0.29 (frame 25, "I"); a half-open slit is rare (16 %)
//   - they open and close fast: top tenth 1.6 (open) / 1.3 (close) eye distances per second, peaks up to 2.3 / 2.8
//   - rounded lips only on real oo / w sounds (pucker score > 0.3 in 9 % of the time); teeth show in 44 % of the talking frames
// The player's units: jaw 1 = her widest real opening (frame 25), round 1 = her real pucker (frame 115), wide 1 = spread lips,
// close = lips sealed while the jaw is a little down (m, b, p).
//
// speechShape(text, env, analyse) -> null | { at(t, mood, out) -> [jaw, round, wide, close], dur }
//   text   the words of the line            env  loudness, one hex digit per 20 ms (voice/lines.json)
//   analyse  director.js analyseLine (word timings from the pauses of the recording)

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const DT = 0.01;            // the shape is worked out once per line at 100 Hz
const LEAD = 0.05;          // lips move a little before the sound (kept from the player; the clip's sound is too short to fix it better)
const SCALE = 1.08;          // calibration: makes the open-mouth distribution over 20 voiced lines match her real talking (report.md)

// vowels: [open, round, wide] (+ a second half for glides); open is in jaw units (1 = her real frame 25)
const V = {
  AA: [0.8, 0, 0.45], AH: [0.6, 0, 0.25], SCHWA: [0.36, 0, 0.2], EH: [0.58, 0, 0.5], IH: [0.42, 0, 0.6], EE: [0.26, 0, 0.9],
  AO: [0.66, 0.08, 0.2], OH: [0.52, 0.5, 0, [0.3, 0.7, 0]], OR: [0.5, 0.45, 0], OO: [0.22, 0.9, 0], UH: [0.32, 0.4, 0], AW: [0.66, 0.3, 0],
  ER: [0.32, 0.22, 0], EI: [0.52, 0, 0.65, [0.3, 0, 0.85]], AI: [0.92, 0, 0.5, [0.36, 0, 0.75]], OW: [0.78, 0.15, 0.15, [0.26, 0.7, 0]], OI: [0.5, 0.5, 0.1, [0.3, 0, 0.6]],
};
// consonants: { j: jaw relative to the neighbouring vowels } or { a: absolute [open, round, wide, close] }; r w: extra round / wide
const C = {
  m: { a: [0.15, 0, 0, 0.3], seal: 1 }, b: { a: [0.15, 0, 0, 0.3], seal: 1 }, p: { a: [0.15, 0, 0, 0.3], seal: 1 },
  f: { a: [0.14, 0, 0.15, 0.08] }, v: { a: [0.14, 0, 0.15, 0.08] }, ph: { a: [0.14, 0, 0.15, 0.08] },
  w: { a: [0.1, 0.85, 0, 0] }, wh: { a: [0.1, 0.85, 0, 0] }, qu: { a: [0.12, 0.8, 0, 0] },
  s: { j: 0.3, w: 0.35 }, z: { j: 0.3, w: 0.35 }, c: { j: 0.4, w: 0.15 }, t: { j: 0.45 }, d: { j: 0.45 }, n: { j: 0.45 }, th: { j: 0.5 }, l: { j: 0.6 },
  k: { j: 0.55 }, g: { j: 0.55 }, ck: { j: 0.55 }, ng: { j: 0.55 }, h: { j: 0.85 }, r: { j: 0.55, r: 0.2 }, y: { j: 0.5, w: 0.6 }, x: { j: 0.4, w: 0.2 },
  sh: { j: 0.35, r: 0.3 }, ch: { j: 0.35, r: 0.3 }, tch: { j: 0.35, r: 0.3 }, j: { j: 0.35, r: 0.3 }, q: { j: 0.4 },
};
const FUNC = new Set(['a', 'an', 'the', 'to', 'of', 'and', 'or', 'in', 'on', 'at', 'it', 'is', 'as', 'for', 'with', 'that', 'this', 'but', 'be', 'was', 'are', 'am', 'do', 'so', 'if', 'me', 'my', 'we', 'he', 'she', 'they', 'them', 'just', 'like', 'can', 'its', "it's", 'your', 'you']);
const WORD = {   // whole words whose spelling misleads
  i: ['AI'], "i'm": ['AI', 'm'], "i'll": ['AI', 'l'], "i've": ['AI', 'v'], "i'd": ['AI', 'd'], you: ['y', 'OO'], your: ['y', 'OR'], "you're": ['y', 'OR'], "you'll": ['y', 'OO', 'l'],
  "you've": ['y', 'OO', 'v'], to: ['t', 'OO'], too: ['t', 'OO'], two: ['t', 'OO'], do: ['d', 'OO'], who: ['h', 'OO'], the: ['th', 'SCHWA'], a: ['SCHWA'], of: ['SCHWA', 'v'],
  are: ['AA', 'r'], was: ['w', 'AH', 'z'], what: ['wh', 'AH', 't'], one: ['w', 'AH', 'n'], once: ['w', 'AH', 'n', 's'], some: ['s', 'AH', 'm'], come: ['k', 'AH', 'm'], done: ['d', 'AH', 'n'],
  love: ['l', 'AH', 'v'], have: ['h', 'AA', 'v'], give: ['g', 'IH', 'v'], live: ['l', 'IH', 'v'], been: ['b', 'IH', 'n'], says: ['s', 'EH', 'z'], said: ['s', 'EH', 'd'],
  could: ['k', 'UH', 'd'], move: ['m', 'OO', 'v'], moved: ['m', 'OO', 'v', 'd'], movie: ['m', 'OO', 'v', 'EE'], about: ['SCHWA', 'b', 'OW', 't'], again: ['SCHWA', 'g', 'EH', 'n'], would: ['w', 'UH', 'd'], should: ['sh', 'UH', 'd'], put: ['p', 'UH', 't'], oh: ['OH'], ok: ['OH', 'k', 'EI'], okay: ['OH', 'k', 'EI'], hey: ['h', 'EI'],
  they: ['th', 'EI'], eye: ['AI'], eyes: ['AI', 'z'], buy: ['b', 'AI'], people: ['p', 'EE', 'p', 'SCHWA', 'l'], because: ['b', 'IH', 'k', 'AH', 'z'], many: ['m', 'EH', 'n', 'EE'], any: ['EH', 'n', 'EE'],
};
const OW_WORDS = /^(how|now|wow|cow|vow|down|town|brown|crown|clown|frown|gown|owl|allow|power|flower|tower|shower|howl|crowd|wowed|eyebrow)/;
const OU_OO = /^(you|through|group|soup|youth|route|wound|coupon)/, OU_AH = /^(touch|young|cousin|country|enough|trouble|double|tough|rough)/;
const DIGRAPH = ['tch', 'igh', 'eigh', 'ough', 'th', 'sh', 'ch', 'wh', 'ph', 'ck', 'ng', 'qu', 'oo', 'ou', 'ow', 'ew', 'ue', 'ee', 'ea', 'ei', 'ey', 'ie', 'ai', 'ay', 'oa', 'oe', 'oi', 'oy', 'au', 'aw', 'ui', 'ar', 'er', 'ir', 'ur', 'or'];

/** the sounds of one written word: list of vowel names (V) and consonant keys (C) */
export function phones(word) {
  const w = word.toLowerCase().replace(/[^a-z']/g, '');
  if (WORD[w]) return WORD[w];
  const s = w.replace(/'/g, '').replace(/([b-df-hj-np-tv-z])\1/g, '$1'); if (!s) return [];      // a doubled consonant is one sound
  const out = []; const longV = /[aeiou][^aeiouwy]e$/.test(s) && s.length > 3 ? s.length - 3 : -1;     // silent e lengthens the vowel before it
  for (let i = 0; i < s.length;) {
    if (i === s.length - 1 && s[i] === 'e' && out.some((p) => V[p]) && s.length > 2) break;                 // silent e at the end
    const dg = DIGRAPH.find((d) => s.startsWith(d, i) && !(d.length === 2 && 'aeiou'.includes(d[0]) && d[1] === 'r' && 'aeiouy'.includes(s[i + 2] || '#')));
    const u = dg || s[i]; i += u.length;
    const last = i >= s.length, first = i === u.length;
    switch (u) {
      case 'igh': out.push('AI'); break; case 'eigh': out.push('EI'); break; case 'ough': out.push('OH'); break;
      case 'oo': out.push(/^(book|look|good|took|foot|wood|cook|hook|stood)/.test(s) ? 'UH' : 'OO'); break;
      case 'ou': out.push(OU_OO.test(s) ? 'OO' : OU_AH.test(s) ? 'AH' : 'OW'); break;
      case 'ow': out.push(OW_WORDS.test(s) ? 'OW' : 'OH'); break;
      case 'ew': case 'ue': case 'ui': out.push('OO'); break;
      case 'ee': case 'ea': case 'ie': out.push(u === 'ie' && last ? 'AI' : 'EE'); break;
      case 'ei': case 'ey': out.push(u === 'ey' && last && s.length > 3 ? 'EE' : 'EI'); break;
      case 'ai': case 'ay': out.push('EI'); break;
      case 'oa': case 'oe': out.push('OH'); break;
      case 'oi': case 'oy': out.push('OI'); break;
      case 'au': case 'aw': out.push('AW'); break;
      case 'ar': out.push('AA', 'r'); break; case 'or': out.push('OR', 'r'); break;
      case 'er': case 'ir': case 'ur': out.push('ER'); break;
      case 'a': out.push(i - 1 === longV ? 'EI' : last && s.length > 1 ? 'SCHWA' : 'AA'); break;
      case 'e': out.push(i - 1 === longV ? 'EE' : last ? 'EE' : 'EH'); break;
      case 'i': out.push(i - 1 === longV ? 'AI' : 'IH'); break;
      case 'o': out.push(i - 1 === longV || last ? 'OH' : 'AO'); break;
      case 'u': out.push(i - 1 === longV ? 'OO' : /^(put|push|pull|full|bull|sure)/.test(s) ? 'UH' : 'AH'); break;
      case 'y': if (first && s.length > 1) out.push('y'); else out.push(last && !out.some((p) => V[p]) ? 'AI' : last ? 'EE' : 'IH'); break;
      default: if (C[u]) out.push(u); else if (/[a-z]/.test(u)) out.push('t');
    }
  }
  if (!out.some((p) => V[p])) out.push('SCHWA');
  return out;
}

/** build the mouth of a whole line; null if the text or envelope is missing */
export function speechShape(text, env, analyse) {
  if (!text || !env || !analyse) return null;
  let A; try { A = analyse({ text, env, dur: env.length * 0.02 }); } catch { return null; }
  if (!A || !A.words || !A.words.length || A.words.some((w) => !(w.t1 > w.t0))) return null;
  const lv = [...env].map((c) => parseInt(c, 16) / 15), n = Math.ceil(env.length * 0.02 / DT) + 40;
  const loudAt = (t) => { const i = t / 0.02, a = Math.floor(i), f = i - a; return (lv[a] || 0) * (1 - f) + (lv[a + 1] || 0) * f; };
  const peakIn = (a, b) => { let best = a, v = -1; for (let t = a; t <= b; t += 0.01) { const x = loudAt(t); if (x > v) { v = x; best = t; } } return [best, v]; };
  const keys = [];                                         // { t, s: [open, round, wide, close] }
  const key = (t, s) => keys.push({ t, s });
  const CLOSED = [0, 0, 0, 0];
  key(Math.max(0, A.words[0].t0 - 0.12), CLOSED);
  A.words.forEach((w, wi) => {
    const ph = phones(w.raw || w.w), wt = ph.map((p) => (V[p] ? (V[p][3] ? 2.8 : 2.2) : /^(s|sh|z|f|v|th)$/.test(p) ? 1.2 : 0.9));
    const tot = wt.reduce((a, b) => a + b, 0), span = w.t1 - w.t0;
    let acc = 0; const at = wt.map((x) => { const c = w.t0 + (acc + x / 2) / tot * span; acc += x; return c; });
    // pull each vowel toward the loudest moment of its share of the word (the voice tells where the syllable really is)
    const nuc = ph.map((p, i) => (V[p] ? i : -1)).filter((i) => i >= 0);
    const anchors = [[w.t0, w.t0]];
    nuc.forEach((i, k) => {
      const lo = k ? (at[nuc[k - 1]] + at[i]) / 2 : w.t0, hi = k < nuc.length - 1 ? (at[i] + at[nuc[k + 1]]) / 2 : w.t1;
      const [pt] = peakIn(lo, hi); anchors.push([at[i], clamp(0.5 * at[i] + 0.5 * pt, lo + 0.01, hi - 0.01)]);
    });
    anchors.push([w.t1, w.t1]); anchors.sort((a, b) => a[0] - b[0]);
    const warp = (t) => { for (let k = 1; k < anchors.length; k++) { const [a0, b0] = anchors[k - 1], [a1, b1] = anchors[k]; if (t <= a1) return a1 > a0 ? b0 + (b1 - b0) * (t - a0) / (a1 - a0) : b1; } return t; };
    const func = FUNC.has(w.w) && w.w !== 'i';
    const vowelOpen = ph.map((p, i) => { if (!V[p]) return 0; const lo = i ? at[i - 1] : w.t0, hi = i < ph.length - 1 ? at[i + 1] : w.t1, [, pk] = peakIn(lo, hi);
      return V[p][0] * (0.6 + 0.5 * pk) * (func ? 0.75 : 1); });
    const near = (i, dir) => { for (let k = i + dir; k >= 0 && k < ph.length; k += dir) if (V[ph[k]]) return k; return -1; };
    ph.forEach((p, i) => {
      const t = warp(at[i]);
      if (V[p]) {
        const v = V[p], o = vowelOpen[i];
        if (v[3]) { const d = wt[i] / tot * span; key(t - 0.18 * d, [o, v[1], v[2], 0]); key(t + 0.28 * d, [v[3][0] * o / v[0], v[3][1], v[3][2], 0]); }
        else key(t, [o, v[1], v[2], 0]);
        return;
      }
      const c = C[p] || C.t, a = near(i, -1), b = near(i, 1);
      const nb = [a, b].filter((k) => k >= 0), nOpen = nb.length ? nb.reduce((s, k) => s + vowelOpen[k], 0) / nb.length : 0.3;
      const nRound = nb.length ? nb.reduce((s, k) => s + V[ph[k]][1], 0) / nb.length : 0, nWide = nb.length ? nb.reduce((s, k) => s + V[ph[k]][2], 0) / nb.length : 0;
      if (c.a) { if (c.seal) { key(t - 0.03, c.a); key(t + 0.03, c.a); } else key(t, c.a); }
      else key(t, [nOpen * c.j, clamp(nRound * 0.6 + (c.r || 0), 0, 1), clamp(nWide * 0.6 + (c.w || 0), 0, 1), 0]);
    });
    // a pause after the word (or the end of the line): the lips come together and rest shut, as hers do between phrases
    const nx = A.words[wi + 1];
    if (!nx) key(w.t1 + 0.1, CLOSED);
    else if (nx.t0 - w.t1 > 0.12) { key(w.t1 + 0.07, CLOSED); key(nx.t0 - 0.07, CLOSED); }
  });
  keys.sort((a, b) => a.t - b.t);
  // sample the keys (smooth steps between them), gate by the voice so silence never shows an open mouth, then soften a little
  const ch = [0, 1, 2, 3].map(() => new Float32Array(n)); let b = 0;
  for (let i = 0; i < n; i++) {
    const t = i * DT; while (b < keys.length && keys[b].t < t) b++;
    const k0 = keys[Math.max(0, b - 1)], k1 = keys[Math.min(keys.length - 1, b)], f = k1.t > k0.t ? clamp((t - k0.t) / (k1.t - k0.t), 0, 1) : 0, e = f * f * (3 - 2 * f);
    let vm = 0; for (let d = -0.04; d <= 0.0401; d += 0.02) vm = Math.max(vm, loudAt(t + d));
    const gate = clamp((vm - 0.06) / 0.22, 0, 1), g = gate * gate * (3 - 2 * gate);
    for (let c = 0; c < 4; c++) ch[c][i] = (k0.s[c] + (k1.s[c] - k0.s[c]) * e) * (c === 0 ? g * SCALE : c === 3 ? 1 : Math.sqrt(g));
  }
  const W = [0.04, 0.11, 0.2, 0.3, 0.2, 0.11, 0.04];    // about 30 ms of softening, no delay
  for (const a of ch) { const c = Float32Array.from(a); for (let i = 3; i < n - 3; i++) { let v = 0; for (let k = 0; k < 7; k++) v += W[k] * c[i + k - 3]; a[i] = v; } }
  // never faster than her fastest real move (2.8 eye distances per second = 10 jaw per second): spread from both sides, so peaks and timing stay
  ch.forEach((a, c) => { const r = (c === 0 ? 10 : 12) * DT; for (let i = 1; i < n; i++) a[i] = Math.max(a[i], a[i - 1] - r); for (let i = n - 2; i >= 0; i--) a[i] = Math.max(a[i], a[i + 1] - r); });
  return {
    dur: n * DT, keys,
    /** the mouth at playback time t of the line: [jaw, round, wide, close] */
    at(t, mood, out = [0, 0, 0, 0]) {
      const x = (t + LEAD) / DT, a = Math.floor(x), f = x - a, soft = mood === 'soft' ? 0.82 : 1;
      for (let c = 0; c < 4; c++) { const v0 = a >= 0 && a < n ? ch[c][a] : 0, v1 = a + 1 >= 0 && a + 1 < n ? ch[c][a + 1] : 0; out[c] = clamp(v0 + (v1 - v0) * f, 0, 1) * (c === 0 ? soft : 1); }
      return out;
    },
  };
}
