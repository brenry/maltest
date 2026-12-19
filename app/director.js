// Mallory's director. The avatar can move; this file decides WHEN and WHY she moves, so a line is acted and not just mouthed.
//
//   planLine(line)      reads one recorded line (text, mood, intent, length, loudness) and returns timed cues:
//                       where the stressed words fall, where sentences end, questions, laughs, yes/no words, thinking openers.
//   createDirector(...) plays those cues on the avatar while the line is heard, and directs her between lines:
//                       listening to the visitor, the short thinking beat before an answer, being interrupted, idle life.
//
// The avatar is driven through avatar.gesture(name, strength) and avatar.setPosture(name) when it has them. An older avatar
// that only knows pose() and lookAt() gets the same performance from small pose curves made here (see CURVES).
// Nothing in this file touches pixels: it only asks the avatar to move.
//
// Where she looks: one shared model, app/gaze.js. The director keeps it in step with what she is doing (idle, listening,
// talking, thinking), sends every look through its limits (never above the camera, away for 2.4 s at most) and puts it on the
// page as window.malloryGaze, so any player can read eyes, lids and resting head motion from it:  window.malloryGaze.sample
// A player that has setGaze(sample) is handed the sample on every drawn frame; nothing else is asked of it.

import { createGaze, clampLook, LIMITS as GAZE } from './gaze.js';
import { LIVELY } from './emotion.js';

const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

// ---------------------------------------------------------------------------------------------------------------------
// 1. Reading a line: which word is spoken when
// ---------------------------------------------------------------------------------------------------------------------

const FUNCTION_WORDS = new Set(('a an the and or but so if of to in on at by for from with as is are was were be been am do does did have has had ' +
  'i you he she it we they me my your her his its our their this that these those there here just then than too very can will would could should ' +
  "it's i'm i've i'll i'd you're that's what's let's about into out up some any one got get").split(' '));
const EMPHATIC = new Set('so really whole all absolutely totally never always best love way everything every such super honestly literally pretty'.split(' '));
const YES = new Set('yes yeah yep yup sure absolutely definitely totally exactly okay ok course deal agreed same right'.split(' '));
const NO = new Set("no nope nah not never nothing don't won't can't isn't doesn't didn't wouldn't shouldn't couldn't aren't wasn't".split(' '));
const LAUGH = /^(ha|ha(ha)+h?|he(he)+|lol|lmao|pfft)$/;
const GREETING_INTENTS = new Set(['intro', 'greeting', 'goodmorning', 'goodafternoon', 'goodevening', 'welcome_back']);
const JOKE_INTENTS = new Set(['joke', 'tease']);
const WARM_INTENTS = new Set(['love', 'sad_user', 'sick_user', 'tired', 'crisis', 'private', 'goodnight', 'encourage', 'friends', 'sorry']);
const WARM = /\b(secret|between (us|you and me)|come here|right here|i love|love you|mystery|glad you|happy you're here|sit with me|tell me|i'm here|proud of you|missed you|just for you|don't tell)\b/g;
const UNSURE = /\b(not sure|don't know|no idea|i guess|kind of|sort of|pretty much|who knows|maybe|whatever|i don't have|not really|hard to say)\b/g;
const THINK_OPENER = /^(hmm+|hm+|um+|uh+|ooh+|well|let me think|let's see|okay,? so|ok,? so|so|oh,? (?!hi\b|hey\b|hello\b|no\b))/i;
const GREETING_OPENER = /^(oh,? )?(hi+|hey+|hello+|hiya|yo|howdy|good (morning|afternoon|evening)|welcome back)\b/i;

function syllables(w) {
  const s = w.toLowerCase().replace(/[^a-z]/g, '').replace(/e$/, '');
  const n = (s.match(/[aeiouy]+/g) || []).length;
  return Math.max(1, n);
}

/** The loudness of a line as numbers 0..1, one per 20 ms. */
export function levels(env) { const v = new Float32Array(env.length); for (let i = 0; i < env.length; i++) v[i] = parseInt(env[i], 16) / 15; return v; }

/** Works out roughly when each word of a line is spoken, from the text and the loudness of the recording.
 *  There is no word-by-word transcript, so: pauses in the sound are matched to the commas and full stops of the text,
 *  and inside each stretch the words share the sounding time by their number of syllables. */
export function analyseLine(line) {
  const text = line.text.replace(/[’`]/g, "'"), v = levels(line.env || ''), n = v.length, F = 0.02;
  const voiced = (i) => v[i] >= 2 / 15;
  // speech runs from the first to the last clearly sounding moment (a faint breath after the last word is not speech)
  const clear = (i) => v[i] >= 4 / 15;
  let first = 0, last = n - 1; while (first < n && !clear(first)) first++; while (last > first && !clear(last)) last--;
  while (first > 0 && voiced(first - 1)) first--; while (last < n - 1 && voiced(last + 1)) last++;
  if (first >= n) { first = 0; last = Math.max(0, Math.round((line.dur || 1) / F) - 1); }
  const cum = new Float32Array(n + 1); for (let i = 0; i < n; i++) cum[i + 1] = cum[i] + (i >= first && i <= last && voiced(i) ? 1 : 0);
  // pauses: at least 100 ms of near silence inside the speech
  const gaps = []; for (let i = first; i <= last; i++) { if (voiced(i)) continue; let j = i; while (j <= last && !voiced(j)) j++; if (j - i >= 5) gaps.push({ a: i, b: j, len: (j - i) * F }); i = j; }

  // words, and what punctuation follows each
  const words = []; const re = /[A-Za-z0-9']+/g; let m;
  while ((m = re.exec(text))) words.push({ raw: m[0], w: m[0].toLowerCase().replace(/^'|'$/g, ''), at: m.index, syl: syllables(m[0]) });
  if (!words.length) return { words, sentences: [], gaps, start: first * F, end: (last + 1) * F, v };
  words.forEach((w, i) => {
    const tail = text.slice(w.at + w.raw.length, i + 1 < words.length ? words[i + 1].at : text.length);
    w.end = /\?/.test(tail) ? '?' : /!/.test(tail) ? '!' : /\./.test(tail) ? '.' : /[,;:]|\s-\s|—|–/.test(tail) ? ',' : '';
    if (i === words.length - 1 && !w.end) w.end = '.';
  });
  const total = words.reduce((s, w) => s + w.syl, 0), Vt = cum[n] || 1;
  const frameAt = (count) => { let lo = 0, hi = n; while (lo < hi) { const mid = (lo + hi) >> 1; if (cum[mid] < count) lo = mid + 1; else hi = mid; } return lo; };

  // boundaries after phrases, with the time they are expected at if she spoke at an even pace
  const bounds = []; let acc = 0;
  words.forEach((w, i) => { acc += w.syl; if (w.end && i < words.length - 1) bounds.push({ i, hard: w.end !== ',', exp: frameAt(Vt * acc / total) * F }); });
  // match boundaries to pauses, in order (small dynamic programme)
  const B = bounds.length, G = gaps.length, cost = [], back = [];
  for (let i = 0; i <= B; i++) { cost.push(new Array(G + 1).fill(Infinity)); back.push(new Array(G + 1).fill(0)); }
  cost[0][0] = 0;
  for (let i = 0; i <= B; i++) for (let j = 0; j <= G; j++) {
    const c = cost[i][j]; if (c === Infinity) continue;
    if (i < B) { const k = c + (bounds[i].hard ? 0.5 : 0.1); if (k < cost[i + 1][j]) { cost[i + 1][j] = k; back[i + 1][j] = 1; } }       // boundary without a pause
    if (j < G) { const k = c + 0.03 + gaps[j].len * 0.6; if (k < cost[i][j + 1]) { cost[i][j + 1] = k; back[i][j + 1] = 2; } }         // pause inside a phrase
    if (i < B && j < G) {
      const g = gaps[j], mid = (g.a + g.b) * F / 2, k = c + Math.abs(bounds[i].exp - mid) * 0.8 - Math.min(g.len, 0.5) * (bounds[i].hard ? 0.5 : 0.3);
      if (k < cost[i + 1][j + 1]) { cost[i + 1][j + 1] = k; back[i + 1][j + 1] = 3; }
    }
  }
  for (let i = B, j = G; i > 0 || j > 0;) { const b = back[i][j]; if (b === 3) { bounds[i - 1].gap = gaps[j - 1]; i--; j--; } else if (b === 1) i--; else j--; }

  // stretches between matched pauses; words inside share the sounding frames by syllables
  let from = first, wi = 0;
  const fill = (a, b, w0, w1) => {            // frames a..b (b exclusive), words w0..w1 inclusive
    const base = cum[a], span = Math.max(1, cum[b] - cum[a]); let syl = 0; const tot = words.slice(w0, w1 + 1).reduce((s, w) => s + w.syl, 0);
    for (let k = w0; k <= w1; k++) {
      const f0 = k === w0 ? a : frameAt(base + span * syl / tot); syl += words[k].syl;
      const f1 = k === w1 ? b : frameAt(base + span * syl / tot);
      words[k].t0 = f0 * F; words[k].t1 = Math.max(f0 + 1, f1) * F;
    }
  };
  for (const bd of bounds) { if (!bd.gap) continue; fill(from, bd.gap.a, wi, bd.i); from = bd.gap.b; wi = bd.i + 1; }
  fill(from, last + 1, wi, words.length - 1);

  // loudness and stress of each word
  let si = 0; const sentences = [{ words: [] }];
  for (const w of words) {
    let peak = 0, sum = 0, c = 0; for (let f = Math.round(w.t0 / F); f < Math.round(w.t1 / F) && f < n; f++) { peak = Math.max(peak, v[f]); sum += v[f]; c++; }
    w.peak = peak; w.loud = c ? sum / c : 0;
    w.content = !FUNCTION_WORDS.has(w.w);
    w.stress = peak * (w.content ? 1 : 0.45) + (EMPHATIC.has(w.w) ? 0.2 : 0) + (w.end === '!' ? 0.15 : 0) + (/^[A-Z]{2,}$/.test(w.raw) ? 0.3 : 0);
    w.sentence = si; sentences[si].words.push(w);
    if (w.end && w.end !== ',') { sentences[si].kind = w.end; si++; sentences.push({ words: [] }); }
  }
  if (!sentences[sentences.length - 1].words.length) sentences.pop();
  for (const s of sentences) { s.t0 = s.words[0].t0; s.t1 = s.words[s.words.length - 1].t1; s.kind = s.kind || '.'; s.text = s.words.map((w) => w.raw).join(' '); }
  return { words, sentences, gaps: gaps.map((g) => ({ t0: g.a * F, t1: g.b * F })), start: first * F, end: (last + 1) * F, v };
}

// ---------------------------------------------------------------------------------------------------------------------
// 2. The performance plan of a line
// ---------------------------------------------------------------------------------------------------------------------

/** How long before its beat each move starts: the wind-up a person makes before nodding, tilting, leaning. */
export const LEAD = { nod: 0.14, shake: 0.1, tilt: 0.2, lean_in: 0.32, lean_back: 0.28, laugh: 0.1, shrug: 0.16, think: 0.09, perk_up: 0.14, beat: 0.08, smile: 0.2 };
LEAD.grin = 0.22; LEAD.surprise = 0.1; LEAD.warm = 0.3;          // her feelings (app/emotion.js): a smile burst, surprise, a warm smile
export const MIN_GAP = 0.36;                     // two cues never land on the same beat

/** Timed cues for one line. Each cue: { t (start of the move, seconds into the line), hit (the beat it lands on), kind,
 *  strength 0..1, dur, why, after (true if it belongs after the last word) }. rng makes every performance a little different. */
export function planLine(line, { rng = Math.random, reduced = false } = {}) {
  const A = analyseLine(line), { words, sentences } = A, text = line.text.replace(/[’`]/g, "'"), low = text.toLowerCase();
  const intent = line.intent || '', mood = line.mood || 'smile', r = (a, b) => a + rng() * (b - a);
  const cand = [];
  const add = (kind, hit, pri, base, why, extra = {}) => cand.push({ kind, hit, pri, base, why, ...extra });
  const taken = new Set();                         // words that already have a move of their own
  const wordAtChar = (idx) => words.find((w) => w.at + w.raw.length > idx) || words[words.length - 1];
  if (!words.length) return Object.assign([], { analysis: A, dropped: [] });
  const w0 = words[0];

  // how she opens: a greeting perks her up, a "hmm" sends her eyes away to think before the answer
  const greet = GREETING_OPENER.test(text) || (GREETING_INTENTS.has(intent) && !THINK_OPENER.test(text));
  const opener = !greet && THINK_OPENER.exec(text);
  if (greet) { add('perk_up', w0.t0 + 0.04, 9, 0.85, 'greeting "' + w0.raw + '"'); taken.add(w0); }
  if (opener) {
    const lastW = wordAtChar(opener[0].trimEnd().length - 1), next = words[words.indexOf(lastW) + 1];
    const back = next ? next.t0 : lastW.t1;                          // eyes are back on the camera when the real answer starts
    add('think', Math.max(0.1, w0.t0 - 0.1), 9, 0.7, 'thinking opener "' + opener[0].trim() + '", back to camera at ' + back.toFixed(2) + 's', { dur: clamp(back - (w0.t0 - 0.1) + 0.05, 0.75, 1.3) });
  }

  // laughs
  let laughed = false;
  for (const w of words) if (LAUGH.test(w.w)) { add('laugh', w.t0 + 0.05, 10, 0.9, 'laugh word "' + w.raw + '"'); laughed = true; taken.add(w); }
  if (JOKE_INTENTS.has(intent) || (intent === 'laugh' && !laughed)) {
    const s = sentences[sentences.length - 1];
    if (sentences.length > 1) add('lean_back', s.t0 + 0.1, 6, 0.7, 'leans back into the punchline "' + s.text + '"', { dur: clamp(s.t1 - s.t0 + 0.5, 1, 2.2) });
    if (!laughed) add('laugh', A.end + 0.12, 10, 0.8, 'laughs at her own joke after the last word', { after: true });
  }

  // yes and no words
  let shakes = 0, nods = 0, lastYes = -9;
  const unsure = [...low.matchAll(UNSURE)].map((m) => [m.index, m.index + m[0].length]);
  words.forEach((w, i) => {
    const soloQuestion = w.end === '?';             // "okay?" / "No?" ask something: the question's head tilt plays there instead
    if (unsure.some(([a, b]) => w.at >= a && w.at < b)) return;                    // "not sure" is a shrug, not a no
    const inOpener = opener && w.at < opener[0].length;
    if (YES.has(w.w) && !soloQuestion && !inOpener && nods < 3) {
      if (w.w === 'course' && !(i && words[i - 1].w === 'of')) return;
      if (w.w === 'right' && !(w.end && (i === 0 || words[i - 1].end))) return;      // only "Right." on its own
      if (w.w === 'same' && !(w.end || i === 0)) return;
      if ((w.w === 'okay' || w.w === 'ok' || w.w === 'sure') && i && !words[i - 1].end && !/^(that's|it's|is|all)$/.test(words[i - 1].w)) return;
      if (w.t0 - lastYes < 0.9) { taken.add(w); return; }                          // "Okay, okay": one nod, not two
      add('nod', w.t0 + 0.08, 7, 0.75, 'agreement "' + w.raw + '"'); nods++; lastYes = w.t0; taken.add(w);
    }
    if (NO.has(w.w) && !soloQuestion && shakes < 2) { add('shake', w.t0 + 0.06, 7, 0.5, 'negation "' + w.raw + '"'); shakes++; taken.add(w); }
  });

  // unsure -> shrug; warm or secret -> lean in
  for (const m of low.matchAll(UNSURE)) add('shrug', wordAtChar(m.index).t0 + 0.1, 7.5, 0.7, 'unsure "' + m[0] + '"');
  let leaned = false;
  for (const m of low.matchAll(WARM)) { if (leaned) break; add('lean_in', wordAtChar(m.index).t0 + 0.05, 7.2, 0.8, 'warm or secret "' + m[0] + '"', { dur: r(1.3, 1.8) }); leaned = true; }
  if (!leaned && (mood === 'soft' || mood === 'warm' || WARM_INTENTS.has(intent)))
    add('lean_in', (sentences[1] || sentences[0]).t0 + 0.05, 7.2, 0.7, 'warm line (' + (mood === 'soft' ? 'soft mood' : intent) + ')', { dur: r(1.4, 2) });

  // how she feels about the line (mood from app/emotion.js). Her real smile (track of the real clip) comes as a short burst,
  // f124-f138 with its peak at f134, then falls back to a half smile: so one burst on the word that carries the feeling.
  const strongOf = (s) => { const free = s.words.filter((w) => !taken.has(w)); return (free.length ? free : s.words).reduce((a, b) => (b.stress > a.stress ? b : a)); };   // not a word that already nods or shakes
  const feltOn = (s) => strongOf(s).t0 + 0.06;
  const ownJoke = JOKE_INTENTS.has(intent) || intent === 'riddle' || intent === 'twister';   // her own punch line: she laughs after it
  if (mood === 'laugh' && !laughed && ownJoke && !JOKE_INTENTS.has(intent)) { add('laugh', A.end + 0.12, 10, 0.8, 'laughs at her own punch line after the last word', { after: true }); laughed = true; }
  if (mood === 'laugh' && !laughed && !ownJoke && intent !== 'laugh' && !greet && !opener && !/^(yes|yeah|yep|yup|absolutely|definitely|exactly)$/.test(w0.w)) { add('laugh', Math.max(0.12, w0.t0 + 0.05), 7.4, 0.7, 'laughs with the visitor (they were funny)'); laughed = true; }
  if (mood === 'laugh' && ownJoke && sentences.length > 1) add('grin', feltOn(sentences[sentences.length - 1]), 6.5, 0.8, 'grins into the punch line', { dur: r(0.9, 1.2) });
  if (mood === 'surprise' && !greet && !opener && !/^(yes|yeah|yep|yup|absolutely|definitely|exactly)$/.test(w0.w)) { add('surprise', Math.max(0.12, w0.t0 + 0.04), 7.4, 0.85, 'surprised by what she heard: brows up, perks up'); if (sentences.length > 1) add('grin', feltOn(sentences[1]), 6.8, 0.85, 'delight after the surprise', { dur: r(1, 1.3) }); }
  if (mood === 'grin') { const s = sentences.find((x) => x.kind === '!') || sentences[0]; add('grin', Math.max(feltOn(s), greet ? w0.t0 + 0.5 : 0), 6.8, 0.85, 'delight, a real smile burst on "' + strongOf(s).raw + '"', { dur: r(1, 1.3) }); }
  if (mood === 'warm') add('warm', feltOn(sentences[0]), 6.8, 0.7, 'warm smile through the line', { dur: r(1.3, 1.7) });

  // how each sentence ends
  sentences.forEach((s, k) => {
    const lastW = s.words[s.words.length - 1], strong = s.words.reduce((a, b) => (b.stress > a.stress ? b : a));
    if (s.kind === '?') add('tilt', Math.max(s.t0, lastW.t0 - 0.02), 8, 0.8, 'question "' + s.text + '?" (head tilt, brows up)', { dur: clamp(lastW.t1 - lastW.t0 + 0.75, 0.9, 1.4), loud: lastW.peak });
    else if (s.kind === '!') { if (!taken.has(strong)) add('nod', strong.t0 + 0.08, 5, 0.7, 'exclamation, on its strongest word "' + strong.raw + '"', { brow: true, loud: strong.peak }); }
    else if (!taken.has(lastW) && !(s.words.length <= 2 && s.words.some((w) => taken.has(w)))) add('nod', Math.max(s.t0 + 0.1, lastW.t1 - 0.1), 4, 0.42, 'sentence end "…' + lastW.raw + '."', { loud: lastW.peak });
  });

  // stressed words that got nothing: a small beat of brows and head
  const beats = words.filter((w) => w.content && w.stress > 0.62).sort((a, b) => b.stress - a.stress).slice(0, Math.ceil(words.length / 4));
  for (const w of beats) add('beat', w.t0 + 0.07, 2, 0.5, 'stressed word "' + w.raw + '"', { loud: w.peak });

  // after the last word her smile settles
  add('smile', A.end + 0.3, 10, mood === 'soft' ? 0.6 : 0.85, 'settling smile after the line', { after: true, dur: r(1.6, 2.4) * (LIVELY.has(mood) ? 1.4 : 1) });     // after a felt line the smile lingers longer

  // place them: strongest reasons first, weaker ones move aside or give way, so no two land on one beat
  const loudAt = (t) => { let p = 0; for (let f = Math.max(0, Math.round((t - 0.1) / 0.02)); f < Math.min(A.v.length, Math.round((t + 0.2) / 0.02)); f++) p = Math.max(p, A.v[f]); return p; };
  const placed = [], dropped = [];
  cand.sort((a, b) => b.pri - a.pri || a.hit - b.hit);
  for (const c of cand) {
    const gap = c.kind === 'beat' ? 0.5 : MIN_GAP;
    const free = (h) => h - LEAD[c.kind] >= 0 && placed.every((p) => Math.abs(p.hit - h) >= Math.max(gap, p.kind === 'beat' && c.kind === 'beat' ? 0.8 : 0) - 1e-6 && Math.abs((p.hit - LEAD[p.kind]) - (h - LEAD[c.kind])) >= 0.2);
    let hit = c.hit + (c.pri < 9 ? r(-0.03, 0.03) : 0), ok = free(hit);
    if (!ok && c.pri > 2 && c.pri < 9) for (const d of (c.kind === 'lean_in' || c.kind === 'lean_back' ? [0.2, -0.2, 0.4, -0.4, 0.6] : [0.1, -0.1, 0.18, -0.18])) if (free(c.hit + d)) { hit = c.hit + d; ok = true; break; }
    if (!ok && c.kind === 'smile') { hit = Math.max(...placed.map((p) => p.hit)) + 0.45; ok = true; }       // the settling smile always comes, last
    if (!ok) { dropped.push({ kind: c.kind, hit: +c.hit.toFixed(2), why: c.why }); continue; }
    if (reduced && (c.kind === 'shake' || c.kind === 'laugh' || c.kind === 'lean_back' || c.kind === 'beat')) { dropped.push({ kind: c.kind, hit: +c.hit.toFixed(2), why: c.why + ' (reduced motion)' }); continue; }
    // strength follows her voice: a loud word gets a bigger move than a quiet one
    const loud = c.after ? 0.6 : (c.loud != null ? Math.max(c.loud, loudAt(hit)) : loudAt(hit));
    const strength = clamp(c.base * (0.55 + 0.6 * loud) * r(0.88, 1.12) * (reduced ? 0.4 : 1), 0.12, 1);
    placed.push({ t: Math.max(0, hit - LEAD[c.kind]), hit, kind: c.kind, strength: +strength.toFixed(2), dur: c.dur, why: c.why, after: !!c.after, brow: !!c.brow, pri: c.pri });
  }
  // a long stretch of talking with no move at all looks frozen: its strongest word gets a small beat
  for (let guard = 0; guard < 6; guard++) {
    const hits = [A.start, ...placed.filter((p) => !p.after).map((p) => p.hit).sort((a, b) => a - b), A.end]; let done = true;
    for (let i = 0; i + 1 < hits.length && done; i++) {
      if (hits[i + 1] - hits[i] < 1.5 || reduced) continue;
      const inside = words.filter((w) => w.t0 + 0.07 > hits[i] + 0.5 && w.t0 + 0.07 < hits[i + 1] - 0.5).sort((a, b) => b.stress - a.stress)[0];
      if (!inside) continue;
      const hit = inside.t0 + 0.07;
      placed.push({ t: hit - LEAD.beat, hit, kind: 'beat', strength: +clamp(0.5 * (0.55 + 0.6 * inside.peak) * r(0.88, 1.12), 0.12, 1).toFixed(2), why: 'keeps a long stretch alive, on "' + inside.raw + '"', after: false, brow: false, pri: 1 });
      done = false;
    }
    if (done) break;
  }
  placed.sort((a, b) => a.t - b.t);
  placed.forEach((c) => { c.t = +c.t.toFixed(3); c.hit = +c.hit.toFixed(3); if (c.dur) c.dur = +c.dur.toFixed(2); });
  // the posture she holds for this line
  const posture = mood === 'soft' || mood === 'warm' || WARM_INTENTS.has(intent) ? 'leaning_in' : 'upright';
  return Object.assign(placed, { analysis: A, dropped, posture });
}

/** The plan as text, one cue per line (for checking by eye). */
export function describePlan(line, cues) {
  const A = cues.analysis, out = [];
  out.push(`${line.id} [${line.intent}/${line.mood}] ${line.dur}s  speech ${A.start.toFixed(2)}-${A.end.toFixed(2)}s  posture ${cues.posture}`);
  out.push('  "' + line.text + '"');
  out.push('  words: ' + A.words.map((w) => `${w.raw}${w.end}@${w.t0.toFixed(2)}${w.stress > 0.62 && w.content ? '*' : ''}`).join(' '));
  for (const c of cues) out.push(`  ${c.t.toFixed(2).padStart(5)}s -> ${c.hit.toFixed(2).padStart(5)}s  ${c.kind.padEnd(9)} x${c.strength.toFixed(2)}${c.dur ? ' ' + c.dur + 's' : ''}${c.brow ? ' +brows' : ''}  ${c.why}`);
  for (const d of cues.dropped) out.push(`         (gave way) ${d.kind} @${d.hit}  ${d.why}`);
  return out.join('\n');
}

// ---------------------------------------------------------------------------------------------------------------------
// 3. Moves for an avatar that only has pose(): each is a few curves over time, starting with a small wind-up the other way
// ---------------------------------------------------------------------------------------------------------------------
// keys: y (pixels, + is down), rot (radians), zoom, yaw/pitch (-1..1, + is right/down), gazeX/gazeY, brow, smile, blink (0..1)
// When the head turns or dips the eyes turn back by the same amount, so she keeps looking at the visitor.
const eyesStay = (tr) => { if (tr.yaw) tr.gazeX = (tr.gazeX || []).concat(tr.yaw.map(([t, v]) => [t, -0.55 * v])); if (tr.pitch) tr.gazeY = tr.pitch.map(([t, v]) => [t, -0.55 * v]); return tr; };
export const CURVES = {
  nod: (s) => eyesStay({ y: [[0, 0], [0.14, -1.6 * s], [0.3, 6.5 * s], [0.5, -1.2 * s], [0.72, 0]], pitch: [[0, 0], [0.14, -0.08 * s], [0.3, 0.34 * s], [0.56, 0]] }),
  shake: (s) => eyesStay({ yaw: [[0, 0], [0.1, 0.14 * s], [0.25, -0.62 * s], [0.43, 0.52 * s], [0.61, -0.3 * s], [0.82, 0]] }),
  tilt: (s, d = 1.1, dir = 1) => ({ rot: [[0, 0], [0.12, -0.006 * s * dir], [0.36, 0.042 * s * dir], [d - 0.35, 0.037 * s * dir], [d, 0]], brow: [[0, 0], [0.18, 0], [0.34, 0.9 * s], [d - 0.4, 0.6 * s], [d, 0]] }),
  lean_in: (s, d = 1.5) => ({ zoom: [[0, 0], [0.16, -0.004 * s], [0.62, 0.032 * s], [d - 0.5, 0.028 * s], [d, 0]], y: [[0, 0], [0.62, 3.6 * s], [d - 0.5, 3.1 * s], [d, 0]] }),
  lean_back: (s, d = 1.4) => ({ zoom: [[0, 0], [0.14, 0.004 * s], [0.52, -0.024 * s], [d - 0.5, -0.021 * s], [d, 0]], y: [[0, 0], [0.52, -3.8 * s], [d - 0.5, -3.2 * s], [d, 0]] }),
  laugh: (s) => eyesStay({ y: [[0, 0], [0.1, -3.2 * s], [0.22, 2.6 * s], [0.34, -2.6 * s], [0.46, 2.1 * s], [0.58, -2 * s], [0.7, 1.3 * s], [0.82, -1 * s], [1.15, 0]],
    zoom: [[0, 0], [0.22, -0.018 * s], [0.85, -0.016 * s], [1.3, 0]], pitch: [[0, 0], [0.2, -0.3 * s], [0.85, -0.24 * s], [1.3, 0]],
    smile: [[0, 0], [0.14, 0.6], [0.95, 0.6], [1.6, 0]], blink: [[0, 0], [0.16, 0.3 * s], [0.8, 0.24 * s], [1.15, 0]] }),
  shrug: (s) => ({ y: [[0, 0], [0.1, 1.2 * s], [0.3, -4.2 * s], [0.62, -3.6 * s], [1, 0]], rot: [[0, 0], [0.3, 0.024 * s], [0.62, 0.021 * s], [1, 0]], brow: [[0, 0], [0.12, 0], [0.3, 0.85 * s], [0.66, 0.6 * s], [1, 0]] }),
  // eyes go first, the head follows, and the eyes come back before the head does
  think: (s, d = 0.8, dir = 1, _ = (d = Math.max(d, 0.75))) => ({ gazeX: [[0, 0], [0.09, 0.8 * s * dir], [d - 0.27, 0.8 * s * dir], [d - 0.15, 0]], gazeY: [[0, 0], [0.09, 0.55 * s], [d - 0.27, 0.55 * s], [d - 0.15, 0]],   // thinking, her eyes drop aside; they never go up
    yaw: [[0, 0], [0.1, 0], [0.36, 0.42 * s * dir], [d - 0.2, 0.42 * s * dir], [d, 0]], pitch: [[0, 0], [0.1, 0], [0.36, 0.2 * s], [d - 0.2, 0.2 * s], [d, 0]], rot: [[0, 0], [0.36, 0.012 * s * dir], [d - 0.2, 0.012 * s * dir], [d, 0]] }),
  perk_up: (s) => ({ y: [[0, 0], [0.08, 1.3 * s], [0.24, -5.6 * s], [0.5, -3 * s], [0.95, 0]], zoom: [[0, 0], [0.24, 0.013 * s], [0.95, 0]], brow: [[0, 0], [0.08, 0], [0.22, s], [0.56, 0.6 * s], [0.95, 0]], smile: [[0, 0], [0.25, 0.5 * s], [0.9, 0.3 * s], [1.4, 0]] }),
  beat: (s) => ({ brow: [[0, 0], [0.1, 0.75 * s], [0.25, 0.5 * s], [0.46, 0]], y: [[0, 0], [0.06, -0.7 * s], [0.17, 2.4 * s], [0.42, 0]] }),
  brow: (s) => ({ brow: [[0, 0], [0.1, 0.8 * s], [0.3, 0.55 * s], [0.5, 0]] }),
  // a real smile burst (her real one: up in 0.3 s, peak, back to a half smile), and surprise: brows shoot up, head lifts, then a smile
  // real burst f124-f138: 0.25 s up, a peak of about 0.15 s (f131-f134), a fast drop to a half smile of a fifth of the peak that lingers
  grin: (s, d = 1.1) => ({ smile: [[0, 0], [0.12, 0.3 * s], [0.3, 0.9 * s], [0.45, 0.85 * s], [0.58, 0.2 * s], [d, 0.17 * s], [d + 0.5, 0]], brow: [[0, 0], [0.15, 0.3 * s], [0.55, 0]], y: [[0, 0], [0.25, -1.4 * s], [d, 0]] }),
  warm: (s, d = 1.5) => ({ smile: [[0, 0], [0.45, 0.5 * s], [d - 0.4, 0.4 * s], [d, 0.12 * s], [d + 0.5, 0]], brow: [[0, 0], [0.4, 0.2 * s], [d, 0]] }),
  surprise: (s) => ({ brow: [[0, 0], [0.1, s], [0.55, 0.8 * s], [1.1, 0]], y: [[0, 0], [0.1, -4.5 * s], [0.5, -3.2 * s], [1.1, 0]], zoom: [[0, 0], [0.1, -0.012 * s], [1.1, 0]], smile: [[0, 0], [0.25, 0.1 * s], [0.6, 0.55 * s], [1.5, 0]] }),
  smile: (s, d = 1.8) => ({ smile: [[0, 0], [0.4, 0.5 * s], [d * 0.6, 0.42 * s], [d, 0]] }),
};
const POSTURES = {                                 // held offsets for the old avatar
  upright: null,
  leaning_in: { zoom: 0.02, y: 2.4 },
  relaxed_back: { zoom: -0.016, y: -2.2 },
  head_tilted: { rot: 0.022 },
};
const GAIN = { y: 1.4, rot: 1.35, zoom: 1.35, yaw: 1.3, pitch: 1.3 };   // the old avatar's head moves are small on screen: play them larger
const curveAt = (pts, t) => {
  if (t <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (t <= pts[i][0]) { const a = pts[i - 1], b = pts[i]; return a[1] + (b[1] - a[1]) * smooth((t - a[0]) / Math.max(1e-6, b[0] - a[0])); }
  return pts[pts.length - 1][1];
};
const curveEnd = (tr) => Math.max(...Object.values(tr).map((p) => p[p.length - 1][0]));
const RIG_GESTURES = ['nod', 'shake', 'tilt', 'lean_in', 'lean_back', 'laugh', 'shrug', 'think', 'perk_up'];
// where her stream chat is: below the camera, toward screen right. That is where she looks down to in the real clip
// (frames 120-149: irises 19 % of the eye width to screen right, head turned 12 deg that way, chin down). Never above the camera.
const CHAT = { x: 0.62, y: 0.5 };

// ---------------------------------------------------------------------------------------------------------------------
// 4. The director at work
// ---------------------------------------------------------------------------------------------------------------------

/** createDirector({ avatar, onIdleLine, voice, now, rng, hidden, reduced, timer })
 *    avatar      the avatar (speak/pose/lookAt/shown, and gesture/setPosture when it has them)
 *    onIdleLine  called when she should say something by herself after a long quiet
 *    voice       optional () -> { level, floor, detector, muted } from the microphone, to notice the visitor starting to speak
 *    now / rng / hidden / reduced / timer are replaceable for tests
 *  -> { startLine(line, clock), endLine(), interrupted(), visitorActive(kind), visitorDone(go), tick(), run(), plan, log, state() } */
export function createDirector({ avatar, onIdleLine = null, voice = null,
  now = () => performance.now() / 1000, rng = Math.random,
  hidden = () => typeof document !== 'undefined' && document.hidden,
  reduced = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches,
  timer = (fn, ms) => setTimeout(fn, ms) }) {
  const r = (a, b) => a + rng() * (b - a), pick = (list) => list[Math.floor(rng() * list.length) % list.length];
  const rig = typeof avatar.gesture === 'function', rigPosture = typeof avatar.setPosture === 'function';
  const calm = reduced ? 0.4 : 1;
  const log = [];                                  // what was really played (kept short), for checking

  let mode = 'idle';                               // idle | talking | listening | thinking
  let cues = [], next = 0, clock = null, lineId = '', plan = null;
  let queue = [];                                  // cues waiting for a moment on the wall clock
  let lastFire = -10, lastT = now(), started = now();
  let listenUntil = 0, nextNod = 0, voiceHeld = 0, listenHold = null;
  let idleAt = now() + r(2.5, 5), idleHist = [], idleLines = 0, quietSince = now(), idleLineAt = now() + r(52, 70), busyUntil = 0;
  let posture = 'upright', postureHold = null, postureUntil = 0;
  let answerSeq = 0;
  // an avatar made of real film (app/reel.js) cannot be posed: it is told what she is doing and shows a stretch of the clip that looks like it
  const tell = (what) => { if (typeof avatar.setMode === 'function') avatar.setMode(what); };
  // where she looks (app/gaze.js). An avatar that brings its own model (avatar.gaze) shares it; otherwise one is made here.
  const ownGaze = !avatar.gaze, pushGaze = typeof avatar.setGaze === 'function';
  const gaze = avatar.gaze || createGaze({ clock: now, random: rng, reduced });
  if (typeof window !== 'undefined') window.malloryGaze = gaze;

  // ---- moves through pose(): running curves are added up on top of where the avatar would be by itself -------------------
  let running = [], forcedKeys = new Set(), base = {}, releasedTicks = {}, forcingBlink = false;
  const play = (tracks, T, tag) => { const e = { t0: T, tracks, end: curveEnd(tracks), cut: -1, fade: 0.2, tag }; running.push(e); return e; };
  const hold = (offsets, T, ease = 0.9) => {       // an offset that stays until it is let go
    const tracks = {}; for (const k in offsets) tracks[k] = [[0, 0], [ease, offsets[k] * calm], [1e6, offsets[k] * calm]];
    const e = play(tracks, T, 'hold'); e.fade = ease; return e;
  };
  const letGo = (e, T, fade) => { if (e && e.cut < 0) { e.cut = T; if (fade) e.fade = fade; } };
  function mix(T) {
    const shown = avatar.shown; if (!shown || typeof avatar.pose !== 'function') return;
    const sums = {};
    running = running.filter((e) => (e.cut < 0 ? T - e.t0 < e.end : T - e.cut < e.fade));
    for (const e of running) {
      const k = e.cut < 0 ? 1 : 1 - smooth((T - e.cut) / e.fade), at = e.cut < 0 ? T - e.t0 : e.cut - e.t0;
      for (const key in e.tracks) if (key in shown) sums[key] = (sums[key] || 0) + curveAt(e.tracks[key], at) * k;
    }
    for (const key in shown) {                      // remember where she is by herself, for every part we are not holding
      if (forcedKeys.has(key)) continue;
      releasedTicks[key] = (releasedTicks[key] || 0) + 1;
      if (releasedTicks[key] >= 3 || !(key in base)) base[key] = shown[key];
    }
    const keys = Object.keys(sums);
    if (!keys.length) { if (forcedKeys.size) { avatar.pose({}); forcedKeys = new Set(); forcingBlink = false; } return; }
    const o = {}; forcedKeys = new Set(keys); forcingBlink = 'blink' in sums;
    for (const key of keys) {
      releasedTicks[key] = 0;
      let val = (base[key] || 0) + sums[key] * (GAIN[key] || 1);
      if (key === 'smile' || key === 'brow' || key === 'blink') val = clamp(val, 0, 1);
      if (key === 'yaw' || key === 'pitch' || key === 'gazeX' || key === 'gazeY') val = clamp(val, -1, 1);
      o[key] = val;
    }
    // her eyes never go above the camera line: they may only rise inside the head as far as the head itself is tipped down
    if ('gazeY' in o) o.gazeY = Math.max(o.gazeY, -0.55 * Math.max(0, 'pitch' in o ? o.pitch : (shown.pitch || 0)));
    avatar.pose(o);
  }
  // a blink is a lid that is shut or moving fast; a lid held part-way (the squint of a laugh) is not a blink
  let lidWas = 0, lidMoving = 0;
  const blinking = () => { const s = avatar.shown; if (!s || forcingBlink) return false; return s.blink > 0.55 || (s.blink > 0.06 && lidMoving > 0); };

  // ---- playing one cue ---------------------------------------------------------------------------------------------------
  function perform(c, T, lt) {
    const s = clamp(c.strength, 0, 1); let via = 'pose';
    const dir = c.dir || (rng() < 0.5 ? -1 : 1);
    if (c.kind === 'look') {                       // never above the camera, and a look away is short: the limits of app/gaze.js
      const g = clampLook(c.x, c.y), x = g.yaw / GAZE.gaze.side, y = g.pitch / GAZE.gaze.down, away = Math.hypot(g.yaw, g.pitch) > 1.5;
      const dur = away ? Math.min(c.dur || 2, GAZE.awayMax) : c.dur || 2;
      if (ownGaze) gaze.lookAt(x, y, dur);
      avatar.lookAt && avatar.lookAt(x, y, dur); via = 'lookAt';
    }
    else if (c.kind === 'posture') { setPosture(c.name, T, c.dur); via = rigPosture ? 'rig' : 'pose'; }
    else if (rig && RIG_GESTURES.includes(c.kind)) {
      avatar.gesture(c.kind, s); via = 'rig';
      if (c.kind === 'think' && avatar.lookAt) queue.push({ at: T + (c.dur || 0.8) - 0.15, quiet: true, cue: { kind: 'look', x: 0, y: 0, dur: 0.5, strength: 0, why: 'eyes back to the camera' } });
    } else if (rig && c.kind === 'beat') { play(CURVES.brow(s), T, c.kind); }
    else if (rig && c.kind === 'surprise') { avatar.gesture('perk_up', s); play(CURVES.surprise(s), T, c.kind); via = 'rig'; }   // the rig moves the head; brows and smile through pose()
    else if (CURVES[c.kind]) play(CURVES[c.kind](s, c.dur, dir), T, c.kind);
    if (c.brow) play(CURVES.brow(s), T, 'brow');
    lastFire = T;
    log.push({ T: +(T - started).toFixed(3), line: lineId && lt != null ? lineId : '', lt: lt != null ? +lt.toFixed(3) : null, kind: c.kind, strength: +s.toFixed(2), via, why: c.why || '', name: c.name });
    if (log.length > 300) log.shift();
  }
  function setPosture(name, T, seconds) {
    if (reduced && name !== 'upright') return;
    posture = name; postureUntil = seconds ? T + seconds : 0;
    if (rigPosture) { avatar.setPosture(name, { hold: true }); return; }      // held: the director decides when she shifts, not chance
    letGo(postureHold, T, 1.1); postureHold = POSTURES[name] ? hold(POSTURES[name], T, 1.1) : null;
  }

  // ---- idle life: small things a streamer does between conversations ------------------------------------------------------
  const IDLE = {
    glance_chat: (T) => { push(T, { kind: 'look', x: CHAT.x + r(-0.1, 0.1), y: CHAT.y + r(-0.12, 0.12), dur: r(1, 2.1), why: 'idle: glances at chat' }); if (rng() < 0.4) push(T + r(0.9, 1.4), { kind: 'smile', strength: r(0.5, 0.8), dur: r(1.4, 2), why: 'idle: something in chat made her smile' }); return 3; },
    read_chat: (T) => { const d = r(1.1, 1.5); push(T, { kind: 'look', x: CHAT.x, y: CHAT.y - 0.1, dur: d + 0.3, why: 'idle: reads chat' }); push(T + d, { kind: 'look', x: CHAT.x + 0.06, y: CHAT.y + 0.16, dur: r(1, 1.5), why: 'idle: reads the next message' });
      if (rng() < 0.5) push(T + d + r(0.5, 0.9), { kind: 'nod', strength: r(0.25, 0.4), why: 'idle: small nod at chat' }); return 4.2; },
    check_camera: (T) => { push(T, { kind: 'look', x: 0, y: 0, dur: 2.5, why: 'idle: checks the camera' }); push(T + r(0.5, 0.8), { kind: rng() < 0.5 ? 'brow' : 'smile', strength: r(0.5, 0.75), dur: 1.5, why: 'idle: little hello to the camera' }); return 3; },
    shift_posture: (T) => { const name = pick(['leaning_in', 'relaxed_back', 'head_tilted'].filter((p) => p !== posture)); push(T, { kind: 'posture', name, dur: r(5, 9), strength: 1, why: 'idle: shifts posture to ' + name }); return 3.5; },
    smile_self: (T) => { push(T, { kind: 'look', x: r(-0.25, 0.25), y: r(0.3, 0.45), dur: r(1.1, 1.6), why: 'idle: looks down, smiling to herself' }); push(T + r(0.4, 0.6), { kind: 'smile', strength: r(0.7, 0.95), dur: r(1.8, 2.6), why: 'idle: smiles to herself' }); return 3.2; },
    muse: (T) => { push(T, { kind: 'tilt', strength: r(0.3, 0.5), dur: r(1.2, 1.7), why: 'idle: tilts her head, musing' }); return 2.6; },
    settle: (T) => { push(T, { kind: 'lean_back', strength: r(0.4, 0.6), dur: r(1.6, 2.2), why: 'idle: sits back for a moment' }); return 3; },
  };
  const push = (at, cue, quiet) => { queue.push({ at, cue: { strength: 0.5, ...cue }, quiet }); queue.sort((a, b) => a.at - b.at); };
  function idleAct(T) {
    let names = Object.keys(IDLE).filter((n) => n !== idleHist[idleHist.length - 1]);
    const h = idleHist; if (h.length >= 3 && h[h.length - 3] === h[h.length - 1]) names = names.filter((n) => n !== h[h.length - 2]);   // never A B A B
    if (reduced) names = names.filter((n) => n === 'glance_chat' || n === 'check_camera' || n === 'smile_self' || n === 'read_chat');
    const name = pick(names); idleHist.push(name); if (idleHist.length > 6) idleHist.shift();
    const took = IDLE[name](T + 0.05);
    idleAt = T + took + r(2.5, 7.5);                // the pause between two idle moments is never the same either
  }

  // ---- the clock: called on every drawn frame ------------------------------------------------------------------------------
  function tick() {
    const T = now(), dt = clamp(T - lastT, 0, 0.25), jumped = T - lastT > 2; lastT = T;
    if (jumped) wake(T);                           // the tab was away: do not blurt out everything that was missed
    const isHidden = hidden();
    { const s = avatar.shown, lid = s ? s.blink : 0; lidMoving = Math.abs(lid - lidWas) > 0.015 ? 3 : Math.max(0, lidMoving - 1); lidWas = lid; }
    const clear = !blinking() && T - lastFire >= 0.3;
    // the gaze model follows what she is doing; while she listens it keeps her eyes on the visitor
    if (gaze.mode !== mode) gaze.setMode(mode);
    if (ownGaze) { const s = avatar.shown; gaze.setEnergy(mode === 'talking' ? (s && typeof s.mouth === 'number' ? 0.3 + 0.7 * s.mouth : 0.5) : 0); }
    const gz = gaze.sample;                         // read on every frame: this is what keeps the model moving for whoever reads window.malloryGaze
    if (pushGaze && !isHidden) avatar.setGaze(gz);

    // cues of the line she is saying
    if (mode === 'talking' && clock) {
      const lt = clock();
      while (next < cues.length && cues[next].t <= lt) {
        const c = cues[next], late = lt - c.t;
        if (late > 0.7 || isHidden) { next++; continue; }                    // missed its moment: leave it out rather than do it late
        if (!clear) { if (late > 0.45 && c.pri <= 4) next++; break; }          // a blink or another move is on: wait a moment
        next++; perform(c, T, lt); break;
      }
    }
    // cues on the wall clock: after a line, while listening, idle
    while (queue.length && queue[0].at <= T) {
      const q = queue[0];
      if (isHidden || T - q.at > 1.2) { queue.shift(); continue; }
      if (q.cue.kind !== 'look' && q.cue.kind !== 'posture' && !q.urgent && !clear) break;
      queue.shift(); perform(q.cue, T, null);
      if (q.cue.kind !== 'look') break;
    }

    // the visitor's voice, noticed from the microphone level
    if (voice && mode !== 'talking') {
      const m = voice();
      if (m && m.detector && !m.muted && m.level > Math.max(0.06, m.floor * 2.4 + 0.03)) { voiceHeld += dt; if (voiceHeld >= 0.2) visitorActive('voice'); } else voiceHeld = 0;
    }

    if (mode === 'listening') {
      if (T > listenUntil) { letGo(listenHold, T, 1.2); listenHold = null; if (rigPosture && posture === 'leaning_in') setPosture('upright', T); mode = 'idle'; tell('idle'); idleAt = T + r(3, 6); }
      else if (T >= nextNod && !isHidden) {
        const kind = rng() < 0.16 ? 'tilt' : 'nod';
        push(T, { kind, strength: r(0.28, 0.5) * calm, dur: 1, why: 'listening: ' + (kind === 'nod' ? 'nods along' : 'tilts her head, following') });
        if (kind === 'nod' && rng() < 0.3) push(T + r(0.42, 0.5), { kind: 'nod', strength: r(0.18, 0.28) * calm, why: 'listening: second smaller nod' });
        nextNod = T + r(2.2, 4.6);
      }
    }
    if (mode === 'idle' && !isHidden && T >= busyUntil) {
      if (postureUntil && T > postureUntil) { push(T, { kind: 'posture', name: 'upright', why: 'idle: sits up again' }); postureUntil = 0; }
      if (T >= idleAt) idleAct(T);
      if (onIdleLine && idleLines < 3 && T >= idleLineAt) { idleLines++; idleLineAt = T + r(52, 70) * Math.pow(2, idleLines); onIdleLine(); }
    }
    mix(T);
  }
  function wake(T = now()) { queue = queue.filter((q) => q.at > T); idleAt = Math.max(idleAt, T + r(1.5, 3)); idleLineAt = Math.max(idleLineAt, T + r(12, 20)); lastT = T; }
  function touch(T) { quietSince = T; idleLines = 0; idleLineAt = T + r(52, 70); }

  // ---- what the page tells the director -----------------------------------------------------------------------------------
  /** She starts saying a line; clock() gives the playback time in seconds. */
  function startLine(line, lineClock) {
    const T = now();
    plan = planLine(line, { rng, reduced }); cues = plan; next = 0; clock = lineClock; lineId = line.id || '';
    queue = queue.filter((q) => q.keep); letGo(listenHold, T, 0.6); listenHold = null;
    for (const e of running) if (e.tag !== 'hold') letGo(e, T, 0.25);
    mode = 'talking'; tell('idle');
    if (plan.posture !== posture || postureUntil) setPosture(plan.posture, T);
    idleLineAt = Infinity;
    return plan;
  }
  /** The line ended by itself. What belongs after the last word (the settling smile, a laugh at her own joke) still plays. */
  function endLine() {
    const T = now(); if (mode !== 'talking') return;
    const lt = clock ? clock() : 0;
    for (let i = next; i < cues.length; i++) if (cues[i].after) push(T + Math.max(0.12, cues[i].t - lt), cues[i]);
    cues = []; next = 0; clock = null; mode = 'idle';
    if (posture !== 'upright') postureUntil = T + r(2.5, 4.5);
    busyUntil = T + 2.2; idleAt = T + r(4, 7); idleLineAt = T + r(52, 70) * Math.pow(2, idleLines);
  }
  /** The visitor talked over her: she stops at once, a little surprised, and listens. */
  function interrupted() {
    const T = now();
    cues = []; next = 0; clock = null; queue = [];
    for (const e of running) letGo(e, T, 0.18);
    postureHold = null; posture = 'upright'; if (rigPosture) avatar.setPosture('upright', { hold: true });
    queue.push({ at: T + 0.05, urgent: true, cue: { kind: 'perk_up', strength: 0.55 * calm, why: 'interrupted: stops, small surprised perk-up' } });
    mode = 'idle'; tell('idle'); visitorActive('voice');
  }
  /** The visitor is typing or speaking right now. */
  function visitorActive(kind = 'typing') {
    const T = now(); touch(T);
    if (mode === 'talking' || mode === 'thinking') return;
    const fresh = mode !== 'listening';
    listenUntil = T + (kind === 'voice' ? 1.6 : 3.2);
    if (!fresh) return;
    mode = 'listening'; tell('listening');
    queue = queue.filter((q) => q.urgent);                                            // whatever idle thing was coming: not now
    if (posture !== 'upright' && posture !== 'leaning_in') setPosture('upright', T);
    push(T + r(0.12, 0.25), { kind: 'look', x: 0, y: 0, dur: 4, why: 'listening: eyes to the camera (' + kind + ')' });
    if (!reduced) {
      if (rigPosture) setPosture('leaning_in', T); else listenHold = hold({ zoom: 0.014, y: 1.8 }, T + r(0.25, 0.4), 0.8);
      log.push({ T: +(T - started).toFixed(3), line: '', lt: null, kind: 'lean_in', strength: 0.4, via: rigPosture ? 'rig' : 'pose', why: 'listening: leans in slightly (' + kind + ')' });
    }
    nextNod = T + r(1.3, 2.4);
  }
  /** The visitor finished (sent a message, or stopped speaking). A short thinking beat, eyes away, then go() starts the answer. */
  function visitorDone(go) {
    const T = now(), seq = ++answerSeq; touch(T);
    if (hidden()) { tell('idle'); go(); return; }
    queue = queue.filter((q) => q.urgent); letGo(listenHold, T, 0.5); listenHold = null;
    const wait = queue.length ? 0.42 : 0;           // she was just cut off: the surprised perk-up plays first, the thinking beat after it
    const beat = (reduced ? 0.14 : r(0.42, 0.68)) + wait;
    mode = 'thinking'; tell('thinking');
    queue.push({ at: T + 0.04 + wait, urgent: true, cue: { kind: 'think', strength: r(0.5, 0.75) * calm, dur: beat - wait + 0.12, why: 'visitor finished: thinking beat, eyes away then back' } });
    timer(() => { if (seq !== answerSeq) return; if (mode === 'thinking') { mode = 'idle'; tell('idle'); } go(); }, beat * 1000);
  }

  let loop = false;
  return {
    startLine, endLine, interrupted, visitorActive, visitorDone, tick, wake,
    /** the shared gaze model (app/gaze.js), also on the page as window.malloryGaze */
    gaze,
    /** keep ticking with the screen */
    run() { if (loop) return; loop = true; const f = () => { tick(); requestAnimationFrame(f); }; requestAnimationFrame(f);
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', () => { if (!document.hidden) wake(); }); },
    get plan() { return plan; }, log,
    state: () => ({ mode, posture, rig, queued: queue.length, running: running.length, idle: idleHist.slice(), idleLines, quietFor: +(now() - quietSince).toFixed(1) }),
  };
}
