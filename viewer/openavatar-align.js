// OpenAvatar text aligner: puts the letters of a KNOWN text on the time line of its audio, so that clips without timings (uploads, other speech engines)
// can use the timed mouth driver. No model and no download: the text becomes phones through the viewer's letter-to-sound rules, every phone gets a
// broad sound class (vowel, glide, nasal, hiss, weak fricative, stop, pause), every 10 ms frame of the audio gets a cost per class from simple
// measures (loudness against the clip's loud level, share of high frequencies, low-to-mid ratio, voicing, spectral flatness, local dip), and a segment
// Viterbi with a duration prior finds the best placement of the phone sequence (optional pauses between words, required at punctuation). A pause, and
// the clip's edges, may hold silence OR non-speech (a sigh, a breath: flat, noise-like sound that is not in the text), so the words are not pulled onto it.
// Output: [{char, start, end}] for every character of the text, the same shape as the speech service's timings.
import { OpenAvatarViewer } from "./openavatar-viewer.js";
const { wordToPhones } = OpenAvatarViewer;

const HOP = 0.01, WIN = 0.025;
// a p/b letter starts this long after its burst, as in the speech service's timings (closure spike: ElevenLabs "pyramid" p +18 ms; 14 ms keeps the vowel after it on its sound; the timed driver shuts the lips 50 ms before the letter)
const BURST_TO_LETTER = 0.014;
const CLASS = {};
for (const p of ["AA", "AE", "AH", "AO", "AW", "AY", "EH", "ER", "EY", "IH", "IY", "OW", "OY", "UH", "UW", "AX"]) CLASS[p] = "V";
for (const p of ["L", "R", "W", "Y"]) CLASS[p] = "G";
for (const p of ["M", "N", "NG"]) CLASS[p] = "N";
for (const p of ["S", "Z", "SH", "ZH", "CH", "JH"]) CLASS[p] = "S";
for (const p of ["F", "V", "TH", "DH"]) CLASS[p] = "F";
CLASS.HH = "H";                                                   // h: a weak fricative, or aspiration (breath-like noise, then it wins over non-speech)
for (const p of ["P", "K"]) CLASS[p] = "T";
for (const p of ["B", "G"]) CLASS[p] = "D";                       // voiced stops: the closure may be silent or carry a voice bar (a low hum, like a nasal)
for (const p of ["T", "D"]) CLASS[p] = "A";                       // t, d: also a flap between vowels ("it is", "out as"): a short voiced dip
// [expected s, min s, max s] per class
const DUR = { V: [0.09, 0.03, 0.4], G: [0.055, 0.02, 0.25], N: [0.06, 0.02, 0.3], S: [0.08, 0.03, 0.3], F: [0.06, 0.02, 0.25], H: [0.06, 0.02, 0.25], T: [0.06, 0.02, 0.25], D: [0.06, 0.02, 0.25], A: [0.06, 0.02, 0.25], P: [0.15, 0.03, 3], E: [0.1, 0, 3] };

function fftReal(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
  for (let len = 2; len <= n; len <<= 1) {
    const a = -2 * Math.PI / len, wr = Math.cos(a), wi = Math.sin(a);
    for (let i = 0; i < n; i += len) { let cr = 1, ci = 0; for (let k = 0; k < len / 2; k++) { const ur = re[i + k], ui = im[i + k], j = i + k + len / 2, vr = re[j] * cr - im[j] * ci, vi = re[j] * ci + im[j] * cr; re[i + k] = ur + vr; im[i + k] = ui + vi; re[j] = ur - vr; im[j] = ui - vi; const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t; } }
  }
}

/** Per 10 ms frame: erel (dB below the clip's loud level), hf (share above 3.5 kHz), lm (log ratio below 500 Hz to 500-3000 Hz), vo (voicing 0..1),
 *  fl (spectral flatness 300-4000 Hz, 0..1: vowels ~0.02, breath and sighs ~0.3), dip (dB of the frame below the lower of the loudest frames in the 40 ms
 *  before and after it; < 0 in a valley). */
export function features(pcm, sr) {
  const w = Math.round(WIN * sr), hop = Math.round(HOP * sr); let n = 1; while (n < w) n <<= 1;
  const F = Math.max(1, Math.floor((pcm.length - w) / hop) + 1), re = new Float64Array(n), im = new Float64Array(n), win = new Float64Array(w);
  for (let i = 0; i < w; i++) win[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / (w - 1));
  const out = { e: new Float64Array(F), hf: new Float64Array(F), lm: new Float64Array(F), vo: new Float64Array(F), fl: new Float64Array(F), dip: new Float64Array(F), n: F };
  const bin = hz => Math.min(n / 2, Math.round(hz * n / sr));
  const b80 = bin(80), b300 = bin(300), b4000 = bin(4000), b500 = bin(500), b3000 = bin(3000), b3500 = bin(3500), b8000 = bin(Math.min(8000, sr / 2 - 1));
  for (let f = 0; f < F; f++) {
    const o = f * hop; re.fill(0); im.fill(0);
    let z = 0, prev = 0, ac0 = 0, best = 0;
    for (let i = 0; i < w; i++) { const x = (pcm[o + i] || 0); re[i] = x * win[i]; if (i && (x >= 0) !== (prev >= 0)) z++; prev = x; }
    for (let i = 0; i < w; i++) ac0 += re[i] * re[i];
    for (let L = Math.round(sr / 400); L <= Math.round(sr / 70); L += 2) { let a = 0; for (let i = 0; i + L < w; i++) a += re[i] * re[i + L]; if (a > best) best = a; }
    fftReal(re, im);
    let lo = 0, mid = 0, hi = 0, tot = 0, fa = 0, fg = 0, fn = 0;
    for (let k = b80; k <= b8000; k++) { const p = re[k] * re[k] + im[k] * im[k]; tot += p; if (k < b500) lo += p; else if (k < b3000) mid += p; else if (k >= b3500) hi += p; if (k >= b300 && k < b4000) { fa += p; fg += Math.log(p + 1e-12); fn++; } }
    out.fl[f] = fn && fa > 0 ? Math.exp(fg / fn) / (fa / fn) : 0;
    out.e[f] = 10 * Math.log10(tot + 1e-12); out.hf[f] = hi / (tot + 1e-12); out.lm[f] = Math.log((lo + 1e-9) / (mid + 1e-9)); out.vo[f] = ac0 > 0 ? Math.max(0, best / ac0) : 0;
  }
  const sorted = Array.from(out.e).sort((a, b) => a - b), ref = sorted[Math.floor(0.95 * (F - 1))];
  out.erel = out.e.map(x => x - ref);
  for (let f = 0; f < F; f++) { let a = -1e9, b = -1e9; for (let k = 1; k <= 4; k++) { if (f - k >= 0) a = Math.max(a, out.e[f - k]); if (f + k < F) b = Math.max(b, out.e[f + k]); } out.dip[f] = out.e[f] - Math.min(a, b); }
  return out;
}

const relu = x => (x > 0 ? x : 0);
function frameCost(c, X, f) {                                    // lower = better match; roughly "nats"
  const e = X.erel[f], hf = X.hf[f], lm = X.lm[f], vo = X.vo[f];
  switch (c) {
    case "V": return relu(-14 - e) / 3 + relu(hf - 0.25) * 8 + relu(0.45 - vo) * 3 + relu(lm - 3) * 1.5;
    case "G": return relu(-20 - e) / 3 + relu(hf - 0.25) * 8 + relu(0.4 - vo) * 3 + 0.3;
    case "N": return relu(3 - lm) * 1.5 + relu(-30 - e) / 3 + relu(hf - 0.2) * 8 + relu(0.4 - vo) * 2;            // m n ng: the sound comes out of the nose, the low band dominates (loud or not)
    case "S": return relu(0.3 - hf) * 8 + relu(-45 - e) / 3 + relu(e + 6) / 3;
    case "F": return Math.min(relu(0.3 - hf) * 8 + relu(-50 - e) / 3, relu(e + 10) / 3 + relu(-50 - e) / 4) + 0.3;   // f v th dh h: a weak hiss, or just weak
    case "H": return Math.min(frameCost("F", X, f), nonSpeechCost(X, f) - 0.2);
    case "T": return Math.min(relu(e + 22) / 4, relu(0.3 - hf) * 8 + relu(e + 12) / 3) + 0.2;                      // a stop: quiet closure or its burst
    case "D": return Math.min(frameCost("T", X, f), 0.4 + relu(4 - lm) + relu(e + 8) / 3 + relu(0.4 - vo) * 2 + relu(hf - 0.1) * 8);   // b g: or a voice bar (voiced, low band, quieter)
    case "A": return Math.min(frameCost("D", X, f), 0.25 + relu(X.dip[f] + 3) * 0.5 + relu(0.4 - vo) * 2 + relu(hf - 0.2) * 8);       // t d: or a flap (a voiced dip of 3 dB or more)
    case "P": case "E": return Math.min(relu(e + 34) / 3, nonSpeechCost(X, f));                                  // a pause or edge: silence, or a sigh / breath
  }
  return 0;
}

// non-speech that is not in the text (a sigh, a breath, an aspirated "ah"): noise-like, so its spectrum is flat (no harmonics; vowels and even creaky
// vowels ~0.02-0.05, breath ~0.27, the voiced head of a sigh ~0.4) and it has no hiss above 3.5 kHz (s, z). Loudness and voicing do not matter: a
// sigh can be loud and voiced. 0.6 per frame on breath: cheaper than any speech class there, dearer than a vowel on any vowel. Only pauses and the
// clip's edges may take it (see frameCost), never the inside of a word. (nonspeech spike: esigh's sigh and breath; base 0.3-1.0 all work.)
const NS_BASE = 0.6, NS_FLAT = 0.2;
function nonSpeechCost(X, f) { return NS_BASE + relu(NS_FLAT - X.fl[f]) * 20 + relu(X.hf[f] - 0.3) * 8 + relu(-60 - X.erel[f]) / 3; }

/** text -> units: [{kind: "ph", phone, cls, word, a, b} | {kind: "pause", must}] and the words with their character offsets in the text. */
export function textUnits(text) {
  const units = [], words = []; const lower = String(text).toLowerCase();
  const isL = ch => (ch >= "a" && ch <= "z") || ch === "'" || ch === "’";
  units.push({ kind: "pause", edge: true });
  for (let i = 0; i < lower.length;) {
    const ch = lower[i];
    if (ch >= "0" && ch <= "9") { units.push({ kind: "ph", phone: "AH", cls: "V", word: -1, chars: [i, i + 1] }); i++; continue; }
    if (",.;:!?".includes(ch)) { const last = units[units.length - 1]; if (last.kind === "pause") last.must = !last.edge; else units.push({ kind: "pause", must: true }); i++; continue; }
    if (!isL(ch) || ch === "'" || ch === "’") { if (/\s/.test(ch) && units[units.length - 1].kind !== "pause") units.push({ kind: "pause", must: false }); i++; continue; }
    let j = i; while (j < lower.length && isL(lower[j])) j++;
    const w = lower.slice(i, j).replace(/’/g, "'").replace(/'+$/, ""), wi = words.length; words.push({ start: i, end: j, w });
    for (const q of wordToPhones(w)) units.push({ kind: "ph", phone: q.p, cls: CLASS[q.p] || "G", word: wi, a: q.a, b: q.b, chars: [i + Math.floor(q.a), i + Math.max(Math.floor(q.a) + 1, Math.ceil(q.b))] });
    i = j;
  }
  if (units[units.length - 1].kind === "pause") Object.assign(units[units.length - 1], { edge: true, must: false }); else units.push({ kind: "pause", edge: true });   // the edges may be empty (audio cut tight)
  return { units, words };
}

// coarse burst of a stop placed at [a, b] (s), the fallback of burstFine: the first 10 ms frame after the quietest one that is 8 dB louder than it; none = 20 ms before the end. Never before a.
// (lipsync4: without it the aligner gave the start of the closure, 30-80 ms before the burst, and the lips shut that much too early.)
function burstAt(X, a, b) {
  const f0 = Math.max(0, Math.round(a / HOP)), f1 = Math.min(X.n - 1, Math.round(b / HOP)); if (f1 <= f0) return a;
  let fm = f0; for (let f = f0; f <= f1; f++) if (X.erel[f] < X.erel[fm]) fm = f;
  for (let f = fm + 1; f <= Math.min(X.n - 1, f1 + 1); f++) if (X.erel[f] > X.erel[fm] + 8) return Math.min(Math.max(a, f * HOP + WIN / 2 - HOP), b - 0.01);
  return Math.max(a, b - 0.02);
}
// fine burst: on the samples (4 ms windows every 1 ms) in [a - 20 ms, b + 30 ms]: the strongest rise out of a silence (the level 8 ms ahead minus the quietest
// of the 30 ms before), and there the first moment 15 dB above that quietest level. null = no rise of 15 dB (no clear stop gap).
function burstFine(pcm, sr, a, b) {
  const w = Math.round(0.004 * sr), st = Math.max(1, Math.round(0.001 * sr)), i0 = Math.max(0, Math.round((a - 0.05) * sr)), i1 = Math.min(pcm.length - w, Math.round((b + 0.04) * sr));
  const E = []; for (let i = i0; i <= i1; i += st) { let e = 0; for (let k = 0; k < w; k++) e += pcm[i + k] * pcm[i + k]; E.push(10 * Math.log10(e / w + 1e-12)); }
  const k0 = Math.max(30, Math.round(0.03 * sr / st)), k1 = Math.min(E.length - 9, Math.round((b + 0.03 - (i0 / sr)) * sr / st));
  let best = 15, bm = -1;
  for (let k = k0; k <= k1; k++) { let m = k - 30; for (let j = k - 29; j <= k; j++) if (E[j] < E[m]) m = j; const r = E[k + 8] - E[m]; if (r > best) { best = r; bm = m; } }
  if (bm < 0) return null;
  for (let k = bm + 1; k < E.length; k++) if (E[k] > E[bm] + 15) return (i0 + k * st + w / 2) / sr;
  return null;
}
/** Align `text` to mono PCM. Returns { timings: [{char, start, end}], phones: [{phone, start, end}], cost, pauses, nonSpeech: [{start, end}] }. */
export function alignText(pcm, sr, text) {
  const X = features(pcm, sr), F = X.n, { units } = textUnits(text), S = units.length;
  if (!units.some(u => u.kind === "ph")) return { timings: [], phones: [], cost: 0 };
  const cls = units.map(u => (u.kind === "pause" ? (u.edge ? "E" : "P") : u.cls)), CL = ["V", "G", "N", "S", "F", "H", "T", "D", "A", "P", "E"];
  const cum = {}; for (const c of CL) { const a = new Float64Array(F + 1); for (let f = 0; f < F; f++) a[f + 1] = a[f] + frameCost(c, X, f); cum[c] = a; }
  const skip = u => units[u].kind === "pause" && !units[u].must, dmin = u => Math.max(1, Math.round(DUR[cls[u]][1] / HOP)), dmax = u => Math.round(DUR[cls[u]][2] / HOP);
  const durCost = (u, d) => { if (cls[u] === "E") return 0; if (d === 0) return 0; const ex = DUR[cls[u]][0] / HOP, r = Math.log(d / ex); return (cls[u] === "P" ? 0.4 : 1.2) * r * r + (cls[u] === "P" && !units[u].must ? 1.5 : 0); };
  // best[u][f]: units 0..u placed, unit u ends at frame f (exclusive)
  const INF = 1e18, best = Array.from({ length: S }, () => new Float64Array(F + 1).fill(INF)), arg = Array.from({ length: S }, () => new Int32Array(F + 1).fill(-1));
  for (let u = 0; u < S; u++) {
    const c = cum[cls[u]], lo = dmin(u), hi = dmax(u);
    for (let f = 0; f <= F; f++) {
      let b = INF, ba = -1;
      for (let d = skip(u) ? 0 : lo; d <= Math.min(hi, f); d = d === 0 ? lo : d + 1) {
        const s0 = f - d, prev = u === 0 ? (s0 === 0 ? 0 : INF) : best[u - 1][s0]; if (prev >= INF) continue;
        const v = prev + (c[f] - c[s0]) + durCost(u, d); if (v < b) { b = v; ba = s0; }
      }
      best[u][f] = b; arg[u][f] = ba;
    }
  }
  const seg = new Array(S); let f = F;
  for (let u = S - 1; u >= 0; u--) { const s0 = arg[u][f]; seg[u] = [s0 * HOP, f * HOP]; f = s0; }
  const phones = [], timings = []; const charT = new Array(String(text).length).fill(null);
  units.forEach((u, k) => {
    if (u.kind !== "ph") return; let [a, b] = seg[k]; phones.push({ phone: u.phone, start: +a.toFixed(3), end: +b.toFixed(3) });
    // p, b: the letters start just after the burst, as in the speech service's timings (the timed driver shuts the lips in the 50 ms before the letter). The burst is
    // found on the samples; the 10 ms frames (25 ms windows, stamped at their start) put it 5-20 ms early and the lips shut 30-55 ms before the stop's silence (closure spike).
    // The letter may run past the stop's segment end; the characters after it then start where it ends. No clear silence: the frame estimate, as before.
    if (u.phone === "P" || u.phone === "B") { const t = burstFine(pcm, sr, a, b); if (t !== null) { a = t + BURST_TO_LETTER; b = Math.max(b, a + 0.002); } else a = burstAt(X, a, b); }
    const [c0, c1] = u.chars, n = c1 - c0; for (let c = c0; c < c1; c++) { const s = a + (b - a) * (c - c0) / n, e = a + (b - a) * (c - c0 + 1) / n; if (!charT[c]) charT[c] = [s, e]; else charT[c] = [Math.min(charT[c][0], s), Math.max(charT[c][1], e)]; }
  });
  // characters without a sound of their own (spaces, punctuation, silent letters) sit between their neighbours; a pause's time goes to the gap character
  const pauses = units.map((u, k) => (u.kind === "pause" ? seg[k] : null));
  let last = 0; const txt = String(text);
  for (let c = 0; c < txt.length; c++) {
    let t = charT[c];
    if (!t) { let nx = null; for (let d = c + 1; d < txt.length; d++) if (charT[d]) { nx = charT[d][0]; break; } const end = nx === null ? Math.max(last, (F * HOP)) : nx; t = [last, Math.max(last, end)]; if (!/\s|[,.;:!?]/.test(txt[c])) t = [last, last]; }
    t = [Math.max(t[0], last), Math.max(t[1], t[0], last)]; timings.push({ char: txt[c], start: +t[0].toFixed(3), end: +t[1].toFixed(3) }); last = t[1];
  }
  // non-speech: the runs (>= 50 ms) of pause / edge frames that the sigh-or-breath cost fitted better than silence; their time goes to no letter (a gap)
  const nonSpeech = [];
  for (const p of pauses) { if (!p) continue; let r0 = -1; const f0 = Math.round(p[0] / HOP), f1 = Math.round(p[1] / HOP);
    for (let k = f0; k <= f1; k++) { const ns = k < f1 && nonSpeechCost(X, k) < relu(X.erel[k] + 34) / 3; if (ns && r0 < 0) r0 = k; if (!ns && r0 >= 0) { if (k - r0 >= 5) nonSpeech.push({ start: +(r0 * HOP).toFixed(3), end: +(k * HOP).toFixed(3) }); r0 = -1; } } }
  return { timings, phones, cost: best[S - 1][F], pauses: pauses.filter(Boolean), nonSpeech };
}

/** Browser helper: fetch and decode an audio URL (or take an ArrayBuffer) to mono samples. Returns { pcm, sr }. */
export async function decodeAudio(src) {
  const buf = src instanceof ArrayBuffer ? src : await (await fetch(src, { credentials: "same-origin" })).arrayBuffer();
  const OAC = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext; if (!OAC) throw new Error("This browser cannot decode audio.");
  const ab = await new OAC(1, 1, 48000).decodeAudioData(buf);
  const n = ab.length, pcm = new Float32Array(n);
  for (let c = 0; c < ab.numberOfChannels; c++) { const d = ab.getChannelData(c); for (let i = 0; i < n; i++) pcm[i] += d[i] / ab.numberOfChannels; }
  return { pcm, sr: ab.sampleRate };
}
/** Fetch, decode and align: the character timings of `text` spoken in the audio at `src`. */
export async function alignAudio(src, text) { const { pcm, sr } = await decodeAudio(src); return alignText(pcm, sr, text); }
export default { alignText, alignAudio, decodeAudio, features, textUnits };
