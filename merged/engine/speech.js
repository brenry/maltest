// speech.js: text and audio -> viseme timeline, and speech playback (audio clips through WebAudio, or the browser's speechSynthesis).
//
// Pipeline: text -> words/pauses with ARPAbet phones (textToPhones: CMU dictionary, else letter-to-sound rules)
//           -> timed visemes and words (planTimeline) -> optionally warped onto observed word times (retime).
// createSpeaker() plays a clip or a browser voice and exposes the clock, the current timeline and a 0..1 loudness level.
//
// The letter-to-sound rules, the irregular word list and the speechSynthesis approach (estimated timings resynced on boundary
// events, sentence chunking) are adapted from OpenIris (https://github.com/mblakemore/OpenIris, Apache-2.0):
// viewer/openavatar-viewer.js, and its browser-voice module as described in the project's notes (that source was not read).
// Nothing here touches window / AudioContext / speechSynthesis at import time, so the module loads in node.

// ---------------------------------------------------------------------------------------------------------------- tables

export const VISEMES = ['sil', 'PP', 'FF', 'TH', 'DD', 'kk', 'CH', 'SS', 'nn', 'RR', 'aa', 'E', 'I', 'O', 'U'];

// Target mouth features per viseme for the mouth driver (all 0..1).
export const visemeTargets = {
  sil: { open: 0, wide: 0.5, round: 0, press: 0.1 },
  PP: { open: 0, wide: 0.5, round: 0, press: 1 },
  FF: { open: 0.08, wide: 0.55, round: 0, press: 0.5 },
  TH: { open: 0.2, wide: 0.5, round: 0, press: 0 },
  DD: { open: 0.25, wide: 0.55, round: 0, press: 0 },
  kk: { open: 0.3, wide: 0.5, round: 0, press: 0 },
  CH: { open: 0.25, wide: 0.3, round: 0.6, press: 0 },
  SS: { open: 0.12, wide: 0.7, round: 0, press: 0 },
  nn: { open: 0.2, wide: 0.55, round: 0, press: 0 },
  RR: { open: 0.25, wide: 0.35, round: 0.5, press: 0 },
  aa: { open: 1, wide: 0.55, round: 0, press: 0 },
  E: { open: 0.55, wide: 0.7, round: 0, press: 0 },
  I: { open: 0.3, wide: 0.85, round: 0, press: 0 },
  O: { open: 0.6, wide: 0.2, round: 0.8, press: 0 },
  U: { open: 0.2, wide: 0.1, round: 1, press: 0 }
};

const CONSONANTS = 'B CH D DH F G HH JH K L M N NG P R S SH T TH V W Y Z ZH'.split(' ');
const VOWELS = 'AA AE AH AO AW AY EH ER EY IH IY OW OY UH UW'.split(' ');
const isVowel = p => VOWELS.includes(p);

// ARPAbet phone -> viseme(s). Two entries are a diphthong: the first takes 60 % of the time. HH has no shape of its own.
const PHONE_VISEMES = {
  AA: ['aa'], AE: ['aa'], AH: ['aa'], AO: ['O'], AW: ['aa', 'U'], AY: ['aa', 'I'], EH: ['E'], ER: ['RR'], EY: ['E', 'I'], IH: ['I'], IY: ['I'],
  OW: ['O', 'U'], OY: ['O', 'I'], UH: ['U'], UW: ['U'],
  P: ['PP'], B: ['PP'], M: ['PP'], F: ['FF'], V: ['FF'], TH: ['TH'], DH: ['TH'], T: ['DD'], D: ['DD'], K: ['kk'], G: ['kk'], NG: ['kk'],
  CH: ['CH'], JH: ['CH'], SH: ['CH'], ZH: ['CH'], S: ['SS'], Z: ['SS'], N: ['nn'], L: ['nn'], R: ['RR'], W: ['U'], Y: ['I'], HH: []
};

// Phone durations in seconds at rate 1. Vowels: [unstressed, secondary stress, primary stress].
const VOWEL_S = {
  AA: [0.07, 0.1, 0.13], AE: [0.07, 0.1, 0.13], AO: [0.07, 0.1, 0.13], AH: [0.05, 0.075, 0.095], EH: [0.06, 0.08, 0.1], IH: [0.055, 0.075, 0.09],
  UH: [0.055, 0.075, 0.09], ER: [0.07, 0.095, 0.12], IY: [0.07, 0.095, 0.12], UW: [0.07, 0.095, 0.12],
  AW: [0.09, 0.12, 0.15], AY: [0.09, 0.12, 0.15], EY: [0.09, 0.12, 0.145], OW: [0.09, 0.12, 0.145], OY: [0.09, 0.125, 0.155]
};
const CONS_S = {
  P: 0.055, B: 0.055, T: 0.05, D: 0.05, K: 0.055, G: 0.055, CH: 0.085, JH: 0.085, F: 0.07, V: 0.06, TH: 0.07, DH: 0.045,
  S: 0.09, Z: 0.08, SH: 0.09, ZH: 0.085, M: 0.065, N: 0.06, NG: 0.065, L: 0.06, R: 0.06, W: 0.055, Y: 0.05, HH: 0.05
};
const PACE = 1.35;                            // stretches both tables to a conversational voice's pace (about 180 words a minute)
const LEAD_S = 0.06, TAIL_S = 0.1;            // silence before the first and after the last sound
const PAUSE_FLOOR_S = 0.12;                   // a pause is not squeezed below this when fitting a duration
const FINAL_LENGTHEN = 1.25;                  // last vowel before a pause is held longer
const STRENGTH = [0.6, 0.85, 1];              // how fully a vowel reaches its shape: [unstressed, secondary, primary]
const PAUSE_S = { ',': 0.15, ';': 0.22, ':': 0.2, '.': 0.3, '!': 0.3, '?': 0.32, '\n': 0.35, '-': 0.14, '...': 0.35 };

// ---------------------------------------------------------------------------------------------------------------- lexicon

// Compact lexicon phone codes: one character per phone, char code 48 + index (24 consonants, then 15 vowels x stress 0, 1, 2).
const CODE_BASE = 48, NC = CONSONANTS.length, NV = VOWELS.length;
const encodePhone = (p, stress) => {
  const c = CONSONANTS.indexOf(p);
  if (c >= 0) return String.fromCharCode(CODE_BASE + c);
  const v = VOWELS.indexOf(p);
  return v < 0 ? '' : String.fromCharCode(CODE_BASE + NC + (stress || 0) * NV + v);
};
function decodePhones(codes) {
  const phones = [], stress = [];
  for (let i = 0; i < codes.length; i++) {
    const k = codes.charCodeAt(i) - CODE_BASE;
    if (k < 0 || k >= NC + 3 * NV) continue;
    if (k < NC) { phones.push(CONSONANTS[k]); stress.push(null); }
    else { phones.push(VOWELS[(k - NC) % NV]); stress.push(Math.floor((k - NC) / NV)); }
  }
  return { phones, stress };
}

// Stress for phones that come without it (letter rules, plain lexicons): the first full vowel is stressed, reduced ones are not.
function guessStress(phones) {
  let main = phones.findIndex(p => isVowel(p) && p !== 'AH' && p !== 'ER');
  if (main < 0) main = phones.findIndex(isVowel);
  return phones.map((p, i) => (isVowel(p) ? (i === main ? 1 : 0) : null));
}

let lexicon = null;                           // Map word -> phone codes, or null (letter rules only)
const lexiconLoads = new Map();               // url -> promise

// Parses lexicon text and makes it the active lexicon. Returns the Map (word -> compact phone codes).
// Accepts the shipped compact form (first line "#mlex1", see lexicon/build-lexicon.mjs) and plain "word PH PH ..." lines
// (CMU style, stress digits optional, "word(2)" alternatives ignored).
export function parseLexicon(text, { install = true } = {}) {
  const map = new Map();
  const src = String(text ?? '');
  const compact = src.startsWith('#mlex1');
  let prev = '';
  for (let line of src.split('\n')) {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line || line[0] === '#' || line.startsWith(';;;')) continue;
    if (compact) {
      const tab = line.indexOf('\t');
      if (tab < 1) continue;
      const word = prev.slice(0, line.charCodeAt(0) - CODE_BASE) + line.slice(1, tab);
      map.set(word, line.slice(tab + 1));
      prev = word;
    } else {
      const parts = line.trim().split(/\s+/);
      const word = parts[0].toLowerCase();
      if (parts.length < 2 || word.includes('(') || map.has(word)) continue;
      const raw = parts.slice(1).map(p => p.toUpperCase());
      const phones = raw.map(p => p.replace(/[0-9]/g, ''));
      if (phones.some(p => !Object.hasOwn(PHONE_VISEMES, p))) continue;
      const hasDigits = raw.some(p => /[0-9]$/.test(p));
      const stress = hasDigits ? raw.map(p => (/[0-2]$/.test(p) ? +p.slice(-1) : 0)) : guessStress(phones);
      map.set(word, phones.map((p, i) => encodePhone(p, stress[i])).join(''));
    }
  }
  if (install) lexicon = map.size ? map : null;
  return map;
}

// Fetches and installs the lexicon. Resolves to the Map, or null when it cannot be loaded (the letter rules then do all the work).
export function loadLexicon(url = new URL('./lexicon/cmudict.mlex.txt', import.meta.url).href) {
  const key = String(url);
  if (!lexiconLoads.has(key)) {
    lexiconLoads.set(key, (async () => {
      try {
        let text;
        if (key.startsWith('file:') && typeof process !== 'undefined' && process.versions?.node) {   // node cannot fetch file: URLs
          text = await (await import('node:fs/promises')).readFile(new URL(key), 'utf8');
        } else {
          const r = await fetch(url);
          if (!r.ok) throw new Error('HTTP ' + r.status);
          text = await r.text();
        }
        const map = parseLexicon(text);
        return map.size ? map : null;
      } catch {
        lexiconLoads.delete(key);             // allow a retry later
        return null;
      }
    })());
  }
  return lexiconLoads.get(key);
}

// Sets (Map from parseLexicon) or clears (null) the active lexicon.
export function setLexicon(map) { lexicon = map instanceof Map && map.size ? map : null; }
export function getLexicon() { return lexicon; }

// ---------------------------------------------------------------------------------------------------------------- letter-to-sound
// English letters -> phones by rule (digraphs, silent e, common endings) plus a list of irregular words. Adapted from OpenIris.

const IRREGULAR = (() => {
  const s = "a:AH|i:AY|the:DH AH|to:T UW|of:AH V|you:Y UW|your:Y AO R|are:AA R|was:W AH Z|were:W ER|one:W AH N|once:W AH N S|two:T UW|do:D UW|does:D AH Z|done:D AH N|said:S EH D|says:S EH Z|have:HH AE V|give:G IH V|live:L IH V|love:L AH V|" +
    "come:K AH M|some:S AH M|what:W AH T|who:HH UW|where:W EH R|there:DH EH R|their:DH EH R|they:DH EY|would:W UH D|could:K UH D|should:SH UH D|know:N OW|show:SH OW|low:L OW|slow:S L OW|own:OW N|only:OW N L IY|be:B IY|me:M IY|he:HH IY|" +
    "she:SH IY|we:W IY|people:P IY P AH L|because:B IH K AH Z|been:B IH N|any:EH N IY|many:M EH N IY|other:AH DH ER|another:AH N AH DH ER|mother:M AH DH ER|water:W AO T ER|want:W AA N T|put:P UH T|good:G UH D|look:L UH K|great:G R EY T|" +
    "again:AH G EH N|get:G EH T|girl:G ER L|here:HH IY R|hi:HH AY|yes:Y EH S|okay:OW K EY|ok:OW K EY|today:T AH D EY|into:IH N T UW|through:TH R UW|though:DH OW|thought:TH AO T|enough:IH N AH F|sure:SH UH R|eye:AY|eyes:AY Z|move:M UW V|" +
    "world:W ER L D|work:W ER K|word:W ER D|friend:F R EH N D|our:AW R|hour:AW R|from:F R AH M|is:IH Z|his:HH IH Z|as:AE Z|has:HH AE Z|us:AH S|very:V EH R IY|every:EH V R IY|about:AH B AW T|above:AH B AH V|over:OW V ER|open:OW P AH N|" +
    "even:IY V AH N|woman:W UH M AH N|women:W IH M AH N|won:W AH N|son:S AH N|month:M AH N TH|front:F R AH N T|nothing:N AH TH IH NG|something:S AH M TH IH NG|answer:AE N S ER|listen:L IH S AH N|often:AO F AH N|talk:T AO K|walk:W AO K|" +
    "half:HH AE F|idea:AY D IY AH|use:Y UW Z|few:F Y UW|new:N UW|view:V Y UW|beautiful:B Y UW T AH F AH L|busy:B IH Z IY|business:B IH Z N AH S|minute:M IH N AH T|heart:HH AA R T|hear:HH IY R|heard:HH ER D|learn:L ER N|early:ER L IY|" +
    "earth:ER TH|year:Y IY R|real:R IY L|really:R IY L IY|ready:R EH D IY|head:HH EH D|read:R IY D|dead:D EH D|bread:B R EH D|break:B R EY K|you're:Y UH R|i'm:AY M|it's:IH T S|don't:D OW N T|can't:K AE N T|that's:DH AE T S|" +
    "i'll:AY L|we're:W IY R|they're:DH EH R|isn't:IH Z AH N T|doesn't:D AH Z AH N T|won't:W OW N T|i've:AY V|let's:L EH T S|what's:W AH T S|hello:HH AH L OW|everyone:EH V R IY W AH N|everybody:EH V R IY B AA D IY|anyone:EH N IY W AH N|" +
    "someone:S AH M W AH N|worked:W ER K T|works:W ER K S|working:W ER K IH NG|mallory:M AE L ER IY|four:F AO R|eight:EY T|eleven:IH L EH V AH N|twelve:T W EH L V|hundred:HH AH N D R AH D|thousand:TH AW Z AH N D|million:M IH L Y AH N|" +
    "zero:Z IY R OW|oh:OW|o'clock:AH K L AA K|dollar:D AA L ER|dollars:D AA L ER Z|percent:P ER S EH N T|point:P OY N T|doctor:D AA K T ER|mister:M IH S T ER|missus:M IH S IH Z";
  const m = new Map();
  for (const e of s.split('|')) { const i = e.indexOf(':'); m.set(e.slice(0, i), e.slice(i + 1).split(' ')); }
  return m;
})();
const isV = c => c !== undefined && 'aeiouy'.includes(c);
const isC = c => c !== undefined && c >= 'a' && c <= 'z' && !'aeiou'.includes(c);
const L2S_MULTI = [                           // [letters, phones, condition(word, i)?]; first match wins, longest first
  ['tion', ['SH', 'AH', 'N'], (w, i) => i > 0], ['sion', ['ZH', 'AH', 'N'], (w, i) => i > 0], ['ture', ['CH', 'ER'], (w, i) => i > 0 && i + 4 === w.length],
  ['ough', ['AO']], ['augh', ['AO']], ['eigh', ['EY']], ['igh', ['AY']], ['tch', ['CH']], ['sch', ['S', 'K']], ['dge', ['JH']],
  ['ch', ['CH']], ['sh', ['SH']], ['th', ['TH']], ['ph', ['F']], ['wh', ['W']], ['ck', ['K']], ['qu', ['K', 'W']], ['ng', ['NG']],
  ['kn', ['N'], (w, i) => i === 0], ['wr', ['R'], (w, i) => i === 0], ['gh', [], (w, i) => i > 0], ['mb', ['M'], (w, i) => i + 2 === w.length],
  ['oo', ['UW']], ['ee', ['IY']], ['ea', ['IY']], ['ai', ['EY']], ['ay', ['EY']], ['oa', ['OW']], ['oi', ['OY']], ['oy', ['OY']], ['ou', ['AW']],
  ['ow', ['OW'], (w, i) => i + 2 === w.length && w.length > 4], ['ow', ['AW']], ['au', ['AO']], ['aw', ['AO']], ['ew', ['UW']], ['ue', ['UW'], (w, i) => i + 2 === w.length],
  ['ie', ['AY'], (w, i) => i + 2 === w.length && w.length <= 3], ['ie', ['IY']], ['ey', ['IY'], (w, i) => i + 2 === w.length && w.length > 3], ['ei', ['EY']], ['ey', ['EY']],
  ['ar', ['AA', 'R'], (w, i) => !isV(w[i + 2])], ['or', ['AO', 'R'], (w, i) => !isV(w[i + 2])], ['er', ['ER'], (w, i) => !isV(w[i + 2])],
  ['ir', ['ER'], (w, i) => !isV(w[i + 2])], ['ur', ['ER'], (w, i) => !isV(w[i + 2])],
  ['le', ['AH', 'L'], (w, i) => i + 2 === w.length && i > 0 && isC(w[i - 1])]
];
const L2S_LONG = { a: 'EY', e: 'IY', i: 'AY', y: 'AY', o: 'OW', u: 'UW' }, L2S_SHORT = { a: 'AE', e: 'EH', i: 'IH', o: 'AA', u: 'AH' };
const L2S_CONS = { b: 'B', d: 'D', f: 'F', h: 'HH', j: 'JH', k: 'K', l: 'L', m: 'M', n: 'N', p: 'P', q: 'K', r: 'R', t: 'T', v: 'V', w: 'W', z: 'Z' };

// word (lower case a-z and apostrophes) -> phones, by rule
function lettersToPhones(w) {
  const out = [], n = w.length;
  const otherVowel = k => { for (let j = 0; j < n; j++) if (j !== k && isV(w[j])) return true; return false; };
  for (let i = 0; i < n;) {
    const c = w[i], nx = w[i + 1];
    if (c === "'") { i++; continue; }
    const m = L2S_MULTI.find(r => w.startsWith(r[0], i) && (!r[2] || r[2](w, i)));
    if (m) { out.push(...m[1]); i += m[0].length; continue; }
    if (isC(c) && c !== 'y' && nx === c) {    // doubled consonant: one sound
      out.push(L2S_CONS[c] || (c === 's' ? 'S' : c === 'g' ? 'G' : 'K'));
      i += 2; continue;
    }
    if ('aeiou'.includes(c) || (c === 'y' && i > 0)) {
      const magic = isC(w[i + 1]) && !'xw'.includes(w[i + 1]) && w[i + 2] === 'e' && (i + 3 === n || (i + 4 === n && w[i + 3] === 's')) && !(i > 0 && 'aeiou'.includes(w[i - 1]));
      let p;
      if (magic) p = L2S_LONG[c];                                                        // make, time, those
      else if (c === 'y') p = i + 1 === n ? (otherVowel(i) ? 'IY' : 'AY') : 'IH';
      else if (c === 'e' && i + 1 === n) p = otherVowel(i) ? null : 'IY';                // silent final e
      else if (c === 'e' && i + 2 === n && nx === 'd' && n > 3 && !'td'.includes(w[i - 1]) && isC(w[i - 1])) p = null;   // walked, named
      else if (c === 'e' && i + 2 === n && nx === 's' && n > 3 && isC(w[i - 1]) && !'sxz'.includes(w[i - 1]) && !(w[i - 1] === 'h' && 'cs'.includes(w[i - 2]))) p = null;   // makes, times
      else if (c === 'a' && (w.startsWith('ll', i + 1) || w.startsWith('lk', i + 1) || w.startsWith('lt', i + 1))) p = 'AO';
      else if (c === 'a' && i + 1 === n && n > 1) p = 'AH';
      else if (c === 'a' && w[i - 1] === 'w') p = 'AA';
      else if (c === 'i' && i + 3 === n && (w.startsWith('nd', i + 1) || w.startsWith('ld', i + 1))) p = 'AY';
      else if (c === 'i' && i + 1 === n) p = 'AY';
      else if (c === 'o' && (i + 1 === n || (i + 3 === n && (w.startsWith('ld', i + 1) || w.startsWith('st', i + 1))))) p = 'OW';
      else p = L2S_SHORT[c];
      if (p) out.push(p);
      i++; continue;
    }
    if (c === 'x') { out.push('K', 'S'); i++; continue; }
    let p;
    if (c === 'y') p = 'Y';
    else if (c === 'c') p = nx !== undefined && 'eiy'.includes(nx) ? 'S' : 'K';
    else if (c === 'g') p = nx !== undefined && 'eiy'.includes(nx) && i + 2 < n ? 'JH' : 'G';
    else if (c === 's') p = i > 0 && isV(w[i - 1]) && nx !== undefined && 'aeiou'.includes(nx) ? 'Z' : 'S';
    else p = L2S_CONS[c];
    if (p) out.push(p);
    i++;
  }
  return out;
}

// Letter names, for spelled-out abbreviations.
const LETTER_NAMES = {
  a: 'EY', b: 'B IY', c: 'S IY', d: 'D IY', e: 'IY', f: 'EH F', g: 'JH IY', h: 'EY CH', i: 'AY', j: 'JH EY', k: 'K EY', l: 'EH L', m: 'EH M',
  n: 'EH N', o: 'OW', p: 'P IY', q: 'K Y UW', r: 'AA R', s: 'EH S', t: 'T IY', u: 'Y UW', v: 'V IY', w: 'D AH B AH L Y UW', x: 'EH K S', y: 'W AY', z: 'Z IY'
};
function spellOut(w) {
  const phones = [], stress = [];
  for (const ch of w) {
    const name = LETTER_NAMES[ch];
    if (!name) continue;
    const ps = name.split(' ');
    phones.push(...ps); stress.push(...guessStress(ps));
  }
  return { phones, stress };
}

const VOICELESS = new Set(['P', 'T', 'K', 'F', 'TH']), SIBILANT = new Set(['S', 'Z', 'SH', 'ZH', 'CH', 'JH']);
const lexGet = w => { const c = lexicon && lexicon.get(w); return c ? decodePhones(c) : null; };
const withTail = (base, phones, stress) => ({ phones: [...base.phones, ...phones], stress: [...base.stress, ...(stress || phones.map(() => null))] });

// A word missing from the lexicon whose stem is in it: plurals, possessives, -ed, -ing, -ly and contractions.
function derivedPhones(w) {
  if (!lexicon) return null;
  const stem = (cut, extra = ['']) => { const b = w.slice(0, w.length - cut); for (const e of extra) { const r = b.length > 1 ? lexGet(b + e) : null; if (r) return r; } return null; };
  const last = r => r.phones[r.phones.length - 1];
  const undouble = () => { const b = w.replace(/(ing|ed)$/, ''); return b.length > 2 && b[b.length - 1] === b[b.length - 2] ? lexGet(b.slice(0, -1)) : null; };
  let r;
  const plural = b => (SIBILANT.has(last(b)) ? withTail(b, ['IH', 'Z'], [0, null]) : withTail(b, [VOICELESS.has(last(b)) ? 'S' : 'Z']));
  if (w.endsWith("'s") && (r = stem(2))) return plural(r);
  if (w.endsWith("s'") && (r = stem(1))) return r;
  if (w.endsWith("'ll") && (r = stem(3))) return withTail(r, ['L']);
  if (w.endsWith("'ve") && (r = stem(3))) return withTail(r, ['V']);
  if (w.endsWith("'re") && (r = stem(3))) return withTail(r, ['R']);
  if (w.endsWith("'d") && (r = stem(2))) return withTail(r, ['D']);
  if (w.endsWith('ies') && (r = stem(3, ['y']))) return withTail(r, ['Z']);
  if (w.endsWith('es') && (r = stem(2))) return plural(r);
  if (w.endsWith('s') && !w.endsWith('ss') && (r = stem(1))) return plural(r);
  if (w.endsWith('ing') && (r = stem(3, ['', 'e']) || undouble())) return withTail(r, ['IH', 'NG'], [0, null]);
  if (w.endsWith('ed') && (r = stem(2, ['', 'e']) || stem(1) || undouble())) {
    const l = last(r);
    return l === 'T' || l === 'D' ? withTail(r, ['IH', 'D'], [0, null]) : withTail(r, [VOICELESS.has(l) || SIBILANT.has(l) && l !== 'Z' && l !== 'ZH' && l !== 'JH' ? 'T' : 'D']);
  }
  if (w.endsWith('ly') && (r = stem(2))) return withTail(r, ['L', 'IY'], [null, 0]);
  return null;
}

// One normalised word (a-z and apostrophes) -> { phones, stress }. Never throws; may return no phones.
function wordPhones(w) {
  w = w.replace(/^'+|'+$/g, '');
  if (!w) return { phones: [], stress: [] };
  const hit = lexGet(w) || derivedPhones(w);
  if (hit) return hit;
  const irr = IRREGULAR.get(w);
  if (irr) return { phones: irr.slice(), stress: guessStress(irr) };
  if (w.length === 1) return spellOut(w);
  if (!/[aeiouy]/.test(w)) {                  // no vowel letter: "hmm", "shh" are sounds, short ones are initials
    if (/^h+m+$/.test(w) || /^m+$/.test(w)) return { phones: ['M'], stress: [null] };
    if (/^s*h+$/.test(w)) return { phones: ['SH'], stress: [null] };
    if (w.replace(/'/g, '').length <= 5) return spellOut(w);
  }
  const phones = lettersToPhones(w);
  return { phones, stress: guessStress(phones) };
}

// ---------------------------------------------------------------------------------------------------------------- text normalisation

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ');
const TENS = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];
const SCALES = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']];
const ORDINALS = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' };
const digitWords = s => [...s].filter(c => c >= '0' && c <= '9').map(c => ONES[+c]);

// non-negative integer (as a digit string) -> words
function intWords(digits) {
  digits = digits.replace(/\D/g, '');
  if (!digits) return [];
  if (digits.length > 15 || (digits.length > 1 && digits[0] === '0')) return digitWords(digits);   // too long, or a code like 007
  let n = Number(digits);
  if (n < 20) return [ONES[n]];
  const out = [];
  for (const [size, name] of SCALES) {
    if (n >= size) { out.push(...intWords(String(Math.floor(n / size))), name); n %= size; }
  }
  if (n >= 100) { out.push(ONES[Math.floor(n / 100)], 'hundred'); n %= 100; }
  if (n >= 20) { out.push(TENS[Math.floor(n / 10)]); n %= 10; if (n) out.push(ONES[n]); }
  else if (n > 0) out.push(ONES[n]);
  return out;
}
function yearWords(digits) {
  const n = Number(digits), hi = Math.floor(n / 100), lo = n % 100;
  if (n >= 2000 && n <= 2009) return intWords(digits);
  if (lo === 0) return [...intWords(String(hi)), 'hundred'];
  return [...intWords(String(hi)), ...(lo < 10 ? ['oh', ONES[lo]] : intWords(String(lo)))];
}
function ordinalWords(words) {
  const last = words[words.length - 1];
  const ord = ORDINALS[last] || (last.endsWith('y') ? last.slice(0, -1) + 'ieth' : last + 'th');
  return [...words.slice(0, -1), ord];
}
function numberWords(intPart, fracPart, suffix) {
  const plain = intPart.replace(/,/g, '');
  let words;
  if (!fracPart && !intPart.includes(',') && plain.length === 4 && +plain >= 1100 && +plain <= 2099 && (!suffix || suffix === 's' || suffix === "'s")) words = yearWords(plain);
  else words = intWords(plain);
  if (fracPart) words.push('point', ...digitWords(fracPart));
  if (/^(st|nd|rd|th)$/.test(suffix || '') && !fracPart) words = ordinalWords(words);
  else if (suffix === '%') words.push('percent');
  else if (suffix === 's' || suffix === "'s") { const l = words[words.length - 1]; words[words.length - 1] = l.endsWith('y') ? l.slice(0, -1) + 'ies' : l + 's'; }
  return words;
}

const ABBREVIATIONS = {
  'mr.': ['mister'], 'mrs.': ['missus'], 'ms.': ['miz'], 'dr.': ['doctor'], 'prof.': ['professor'], 'jr.': ['junior'], 'sr.': ['senior'], 'st.': ['saint'],
  'vs.': ['versus'], 'e.g.': ['for', 'example'], 'i.e.': ['that', 'is'], 'a.m.': ['a', 'm'], 'p.m.': ['p', 'm']
};
const ALIASES = { etc: ['et', 'cetera'], vs: ['versus'], ok: ['okay'], mr: ['mister'], mrs: ['missus'], dr: ['doctor'] };
const SPELLED = new Set('ai us uk usa eu tv id pc dj faq url api ceo diy gps atm ui ux it'.split(' '));   // said letter by letter when written in capitals
const SPELLED_AMBIGUOUS = new Set(['us', 'it', 'id']);   // ordinary words too: spelled only when the text is not all capitals
const SYMBOL_WORDS = { '&': ['and'], '+': ['plus'], '=': ['equals'], '%': ['percent'], '@': ['at'], '°': ['degrees'] };
const CURRENCY = { '$': ['dollar', 'dollars', 'cents'], '£': ['pound', 'pounds', 'pence'], '€': ['euro', 'euros', 'cents'] };

const RX = {
  url: /(?:https?:\/\/|www\.)[^\s<>"']+/y,
  email: /[A-Za-z0-9._+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/y,
  abbr: /(?:mrs|mr|ms|dr|prof|jr|sr|st|vs|e\.g|i\.e|a\.m|p\.m)\./iy,
  initials: /(?:\p{Lu}\.){2,}/yu,
  time: /(\d{1,2}):(\d{2})(?![\d:])/y,
  phone: /(?:\+?\d{1,2}[ -])?(?:\(\d{3}\) ?|\d{3}-)?\d{3}-\d{4}(?![\d-])/y,
  currency: /([$£€])(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?/y,
  number: /(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d+))?(?:(st|nd|rd|th|'s|s)(?![\p{L}\d])|(%))?/yu,
  word: /[\p{L}\p{M}]+(?:['’][\p{L}\p{M}]+)*/yu,
  ellipsis: /\.{2,}|…/y,
  newline: /[ \t\r]*\n\s*/y,
  punct: /[,.!?;:]+/y,
  dash: /\s+[-–—]+\s+|[–—]+|--+/y
};
const isAlnum = c => c !== undefined && /[\p{L}\d]/u.test(c);
const normaliseWord = raw => raw.normalize('NFD').replace(/\p{M}/gu, '').replace(/’/g, "'").toLowerCase().replace(/ß/g, 'ss').replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/[^a-z']/g, '');

// Text -> spoken items in order. A word item is { word, phones, stress, charStart, charEnd }: phones are ARPAbet without stress
// digits, stress is parallel (0/1/2 on vowels, null on consonants), charStart/charEnd index the source text (several items share
// a range when one token expands, e.g. "$5" -> five dollars). A pause item is { word: mark, phones: [], pause: seconds, ... }.
// Never throws: unknown words go through the letter rules, anything unpronounceable (emoji, other scripts) is skipped.
export function textToPhones(text) {
  text = String(text ?? '');
  const out = [];
  const say = (words, a, b) => {
    for (const w of words) {
      const r = wordPhones(w);
      if (r.phones.length) out.push({ word: w, phones: r.phones, stress: r.stress, charStart: a, charEnd: b });
    }
  };
  const spell = (letters, a, b) => { const r = spellOut(letters); if (r.phones.length) out.push({ word: letters, phones: r.phones, stress: r.stress, charStart: a, charEnd: b }); };
  const pause = (mark, a, b) => {
    const prev = out[out.length - 1];
    if (prev && prev.pause !== undefined) {   // adjacent pauses merge into the longer one
      if (PAUSE_S[mark] > prev.pause) { prev.pause = PAUSE_S[mark]; prev.word = mark; }
      prev.charEnd = b;
    } else out.push({ word: mark, phones: [], stress: [], pause: PAUSE_S[mark], charStart: a, charEnd: b });
  };
  // letters and digits of a fragment (a host name, a mail address), everything else separates
  const fragment = (s, a, b) => { for (const m of s.matchAll(/[A-Za-z]+|\d+/g)) say(/\d/.test(m[0]) ? intWords(m[0]) : [normaliseWord(m[0])], a, b); };
  const dotted = (s, a, b) => s.split('.').filter(Boolean).forEach((part, k) => { if (k) say(['dot'], a, b); fragment(part, a, b); });
  const at = (rx, i) => { rx.lastIndex = i; return rx.exec(text); };
  const shouting = !/\p{Ll}/u.test(text);    // all capitals: "TELL US" is not the United States

  for (let i = 0; i < text.length;) {
    let m;
    const c = text[i];
    if ((m = at(RX.url, i))) {                                            // the host only: nobody wants a path read out
      const host = m[0].replace(/^https?:\/\//i, '').replace(/^www\./i, '').split(/[/?#]/)[0].replace(/[.,!?;:]+$/, '');
      dotted(host, i, i + m[0].length);
      const tail = /[.,!?;:]+$/.exec(m[0]);                               // punctuation that ended the sentence, not the address
      i += m[0].length - (tail ? tail[0].length : 0);
    } else if ((m = at(RX.email, i))) {
      const [local, domain] = m[0].split('@');
      dotted(local, i, i + m[0].length); say(['at'], i, i + m[0].length); dotted(domain, i, i + m[0].length);
      i += m[0].length;
    } else if (!isAlnum(text[i - 1]) && (m = at(RX.abbr, i))) {
      say(ABBREVIATIONS[m[0].toLowerCase()], i, i + m[0].length);
      i += m[0].length;
    } else if (!isAlnum(text[i - 1]) && (m = at(RX.initials, i))) {       // U.S.A.
      spell(m[0].replace(/\./g, '').toLowerCase().replace(/[^a-z]/g, ''), i, i + m[0].length);
      i += m[0].length;
    } else if ((m = at(RX.time, i)) && +m[1] <= 23 && +m[2] <= 59) {
      const mm = +m[2];
      say([...intWords(String(+m[1])), ...(mm === 0 ? ["o'clock"] : mm < 10 ? ['oh', ONES[mm]] : intWords(String(mm)))], i, i + m[0].length);
      i += m[0].length;
    } else if (!isAlnum(text[i - 1]) && (m = at(RX.phone, i))) {           // 555-1234: digit by digit, not "twelve thirty four"
      say(digitWords(m[0]), i, i + m[0].length);
      i += m[0].length;
    } else if ((m = at(RX.currency, i))) {
      const [one, many, cents] = CURRENCY[m[1]], whole = m[2].replace(/,/g, ''), words = [];
      if (m[3] && m[3].length === 2) {
        if (+whole > 0) words.push(...intWords(whole), +whole === 1 ? one : many);
        if (+m[3] > 0) { words.push(...intWords(String(+m[3]))); if (+whole === 0) words.push(cents); }
        if (!words.length) words.push('zero', many);
      } else words.push(...numberWords(m[2], m[3], ''), +whole === 1 && !m[3] ? one : many);
      say(words, i, i + m[0].length);
      i += m[0].length;
    } else if ((m = at(RX.number, i))) {
      say(numberWords(m[1], m[2], m[3] || m[4]), i, i + m[0].length);
      i += m[0].length;
    } else if ((m = at(RX.word, i))) {
      const raw = m[0], w = normaliseWord(raw), a = i, b = i + raw.length;
      const caps = raw.length >= 2 && raw.length <= 5 && /^[A-Z]+$/.test(raw);
      const known = lexicon ? lexicon.has(w) : /[aeiouy]/.test(w);
      if (caps && ((SPELLED.has(w) && !(shouting && SPELLED_AMBIGUOUS.has(w))) || !known)) spell(w, a, b);
      else if (Object.hasOwn(ALIASES, w) && !(lexicon && lexicon.has(w) && w !== 'ok')) say(ALIASES[w], a, b);
      else if (w) say([w], a, b);
      i = b;
    } else if ((m = at(RX.ellipsis, i))) {
      pause('...', i, i + m[0].length); i += m[0].length;
    } else if ((m = at(RX.newline, i))) {
      pause('\n', i, i + m[0].length); i += m[0].length;
    } else if (c === '.' && isAlnum(text[i - 1]) && isAlnum(text[i + 1])) {   // file.txt, example.com
      say(['dot'], i, i + 1); i++;
    } else if ((m = at(RX.punct, i))) {
      let mark = ',';
      for (const ch of m[0]) if (PAUSE_S[ch] > PAUSE_S[mark]) mark = ch;
      pause(mark, i, i + m[0].length); i += m[0].length;
    } else if ((m = at(RX.dash, i))) {
      pause('-', i, i + m[0].length); i += m[0].length;
    } else if (Object.hasOwn(SYMBOL_WORDS, c)) {
      say(SYMBOL_WORDS[c], i, i + 1); i++;
    } else {
      i += text.codePointAt(i) > 0xffff ? 2 : 1;                          // spaces, quotes, emoji, anything else: silent
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------- timeline

// Words said without stress in running speech whatever their dictionary form says.
const FUNCTION_WORDS = new Set(('a an the and or but nor of to in on at by for from with as into onto than then if so not is am are was were be been being it its it\'s i i\'m i\'ll i\'ve i\'d ' +
  'you you\'re you\'ll he he\'s she she\'s we we\'re we\'ll they they\'re me him her us them my your his our their this that these those do does did have has had will would can could shall should may might must there what which who').split(' '));

const round5 = x => Math.round(x * 1e5) / 1e5;

// Text -> { duration, visemes: [{ t0, t1, v, s }], words: [{ t0, t1, text, charStart, charEnd }] }, seconds.
// visemes are gap-free from 0 to duration, start and end with 'sil', and never repeat the same id twice in a row.
// s (0..1) is how fully the shape should be reached: 1 for stressed vowels and consonants, less for reduced vowels.
// rate speeds speech up (>1) or slows it down. duration, when given, is the exact total: speech is scaled to fit and pauses
// follow along but are not squeezed below a floor unless there is no other way.
export function planTimeline(text, { duration, rate = 1 } = {}) {
  text = String(text ?? '');
  rate = Number.isFinite(rate) && rate > 0 ? Math.min(4, Math.max(0.25, rate)) : 1;
  const fit = Number.isFinite(duration) && duration >= 0;
  let items = textToPhones(text);
  while (items.length && items[0].pause !== undefined) items = items.slice(1);                 // the lead and tail silences stand in
  while (items.length && items[items.length - 1].pause !== undefined) items = items.slice(0, -1);   // for punctuation at the edges
  if (!items.length) {
    const d = fit ? duration : 0;
    return { duration: d, visemes: [{ t0: 0, t1: d, v: 'sil', s: 0 }], words: [] };
  }

  // segments: { v, d, s, pause, word } in order; word indexes wordList
  const segs = [], wordList = [];
  for (let k = 0; k < items.length; k++) {
    const it = items[k];
    if (it.pause !== undefined) { segs.push({ v: 'sil', d: Math.max(PAUSE_FLOOR_S, it.pause / rate), s: 0, pause: true, word: -1 }); continue; }
    let word = wordList.length - 1;
    if (word < 0 || wordList[word].charStart !== it.charStart || wordList[word].item !== k - 1) {
      wordList.push({ text: text.slice(it.charStart, it.charEnd), charStart: it.charStart, charEnd: it.charEnd, item: k, first: segs.length, last: -1 });
      word++;
    } else wordList[word].item = k;           // same source token: one caption word
    const reduced = FUNCTION_WORDS.has(it.word);
    const beforePause = k + 1 === items.length || items[k + 1].pause !== undefined;
    let lastVowel = -1;
    for (let j = it.phones.length - 1; j >= 0; j--) if (isVowel(it.phones[j])) { lastVowel = j; break; }
    for (let j = 0; j < it.phones.length; j++) {
      const p = it.phones[j];
      let st = it.stress[j] ?? 0;
      if (reduced && st === 1) st = 2;
      let d, s = 1;
      const lvl = st === 1 ? 2 : st === 2 ? 1 : 0;   // ARPAbet stress 1 is primary, 2 secondary: order them weak to strong
      if (isVowel(p)) { d = VOWEL_S[p][lvl]; s = STRENGTH[lvl]; if (beforePause && j === lastVowel) d *= FINAL_LENGTHEN; }
      else d = CONS_S[p] ?? 0.06;
      d *= PACE / rate;
      let vs = PHONE_VISEMES[p];
      if (!vs.length) {                       // HH: breath through the shape of the sound beside it
        const near = it.phones[j + 1] ?? it.phones[j - 1];
        const nv = near && PHONE_VISEMES[near].length ? PHONE_VISEMES[near] : ['aa'];
        vs = [j + 1 < it.phones.length ? nv[0] : nv[nv.length - 1]];
        s = 0.6;
      }
      if (vs.length === 1) segs.push({ v: vs[0], d, s, word });
      else segs.push({ v: vs[0], d: d * 0.6, s, word }, { v: vs[1], d: d * 0.4, s: s * 0.9, word });
    }
    wordList[word].last = segs.length - 1;
  }

  // fit to the requested duration
  let lead = LEAD_S, tail = TAIL_S;
  if (fit) {
    const speech = segs.reduce((a, g) => a + (g.pause ? 0 : g.d), 0), pauses = segs.reduce((a, g) => a + (g.pause ? g.d : 0), 0);
    const k = duration / (lead + tail + speech + pauses);
    if (k < 1) { lead *= k; tail *= k; }
    const room = duration - lead - tail;      // for speech and pauses together
    const even = room / (speech + pauses);
    let pauseSum = 0;
    for (const g of segs) if (g.pause) { g.fit = even >= 1 ? g.d * even : Math.max(Math.min(g.d, PAUSE_FLOOR_S), g.d * even); pauseSum += g.fit; }
    let sk = (room - pauseSum) / speech;
    if (!(sk > 0.35 * even)) {                // floors leave too little for the words: squeeze everything alike
      sk = even;
      for (const g of segs) if (g.pause) g.fit = g.d * even;
    }
    for (const g of segs) g.d = g.pause ? g.fit : g.d * sk;
  }

  // lay out on the clock; every boundary is computed once so neighbours share it exactly
  let acc = lead;
  const total = fit ? duration : round5(lead + segs.reduce((a, g) => a + g.d, 0) + tail);
  const clampT = t => Math.min(total, round5(t));
  const visemes = [{ t0: 0, t1: clampT(lead), v: 'sil', s: 0 }];
  const starts = [], ends = [];
  for (const g of segs) {
    const t0 = clampT(acc), t1 = clampT(acc += g.d);
    starts.push(t0); ends.push(t1);
    const prev = visemes[visemes.length - 1];
    if (prev.v === g.v) { prev.t1 = t1; prev.s = Math.max(prev.s, g.s); }
    else if (t1 > t0) visemes.push({ t0, t1, v: g.v, s: g.s });
  }
  const lastV = visemes[visemes.length - 1];
  if (lastV.v === 'sil') lastV.t1 = total;
  else if (total > lastV.t1) visemes.push({ t0: lastV.t1, t1: total, v: 'sil', s: 0 });
  else visemes.push({ t0: total, t1: total, v: 'sil', s: 0 });
  const words = wordList.filter(w => w.last >= w.first).map(w => ({ t0: starts[w.first], t1: ends[w.last], text: w.text, charStart: w.charStart, charEnd: w.charEnd }));
  return { duration: total, visemes, words };
}

// Index of the word a character offset belongs to: the word containing it, else the next one. -1 when there is none.
export function wordIndexAt(timeline, charIndex) {
  const words = timeline?.words || [];
  for (let i = 0; i < words.length; i++) if (charIndex < words[i].charEnd) return i;
  return -1;
}

// The viseme entry at time t (clamped to the timeline), or null for an empty timeline.
export function visemeAt(timeline, t) {
  const vs = timeline?.visemes;
  if (!vs || !vs.length) return null;
  let lo = 0, hi = vs.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (vs[mid].t1 <= t) lo = mid + 1; else hi = mid; }
  return vs[lo];
}

// Loudness 0..1 implied by the timeline at time t: mouth opening stands in for the audio nobody can measure.
export function levelAt(timeline, t) {
  if (!timeline || t < 0 || t >= timeline.duration) return 0;
  const e = visemeAt(timeline, t);
  if (!e || e.v === 'sil') return 0;
  return Math.min(1, 0.2 + 0.8 * visemeTargets[e.v].open * (e.s ?? 1));
}

// Warps a timeline so the anchored words start at the observed times. anchors: [{ charIndex, time }] (speechSynthesis boundary
// events: charIndex into the planned text, time in seconds on the playback clock); { sourceTime, time } pins a timeline time
// directly. The map is piecewise linear through (0,0) and the anchors; anchors that would run time backwards are ignored.
// After the last anchor the timeline continues at the pace observed so far (when the anchors span enough to measure it).
export function retime(timeline, anchors) {
  if (!timeline || !Array.isArray(timeline.visemes)) return { duration: 0, visemes: [{ t0: 0, t1: 0, v: 'sil', s: 0 }], words: [] };
  if (!Array.isArray(anchors)) anchors = [];
  const EPS = 1e-4;
  const pts = [[0, 0]];
  const list = [];
  for (const a of anchors || []) {
    if (!a || !Number.isFinite(a.time)) continue;
    let src = a.sourceTime;
    if (!Number.isFinite(src)) { const wi = Number.isFinite(a.charIndex) ? wordIndexAt(timeline, a.charIndex) : -1; if (wi < 0) continue; src = timeline.words[wi].t0; }
    list.push([src, a.time]);
  }
  list.sort((p, q) => p[1] - q[1] || p[0] - q[0]);
  for (const p of list) { const last = pts[pts.length - 1]; if (p[0] > last[0] + EPS && p[1] > last[1] + EPS) pts.push(p); }
  let slope = 1;
  if (pts.length > 2) {
    const a = pts[1], b = pts[pts.length - 1];
    if (b[0] - a[0] >= 1) slope = Math.min(2, Math.max(0.5, (b[1] - a[1]) / (b[0] - a[0])));
  }
  const f = t => {
    let lo = 0, hi = pts.length - 1;
    if (t >= pts[hi][0]) return pts[hi][1] + (t - pts[hi][0]) * slope;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][0] <= t) lo = mid; else hi = mid; }
    const a = pts[lo], b = pts[hi];
    return a[1] + (t - a[0]) * (b[1] - a[1]) / (b[0] - a[0]);
  };
  return {
    duration: f(timeline.duration || 0),
    visemes: timeline.visemes.map(e => ({ ...e, t0: f(e.t0), t1: f(e.t1) })),
    words: (timeline.words || []).map(w => ({ ...w, t0: f(w.t0), t1: f(w.t1) }))
  };
}

// ---------------------------------------------------------------------------------------------------------------- speechSynthesis helpers

// Splits text into pieces for speechSynthesis (Chrome stalls on long utterances): at sentence ends and line breaks, pieces under
// minLen joined to the next, pieces over maxLen cut at a comma or a space. Returns [{ text, start }], start indexing the input.
export function splitForTTS(text, { maxLen = 180, minLen = 24 } = {}) {
  text = String(text ?? '');
  const cuts = [];
  const rx = /[.!?…]+["'”’)\]]*(?=\s|$)|\n+/g;
  for (let m; (m = rx.exec(text));) {
    if (/(?:^|[^\p{L}])(?:mrs|mr|ms|dr|prof|jr|sr|st|vs|e\.g|i\.e|\p{Lu})\.$/iu.test(text.slice(Math.max(0, m.index - 5), m.index + 1))) continue;   // "Dr." is not a sentence end
    cuts.push(m.index + m[0].length);
  }
  if (cuts[cuts.length - 1] !== text.length) cuts.push(text.length);
  let ranges = [], a = 0;
  for (const b of cuts) {
    if (b - a >= minLen || b === text.length) { ranges.push([a, b]); a = b; }   // a short piece ("Dr.", "Hi.") rides with the next
  }
  if (ranges.length > 1) {                    // a short last piece rides with the one before
    const last = ranges[ranges.length - 1], prev = ranges[ranges.length - 2];
    if (last[1] - last[0] < minLen && last[1] - prev[0] <= maxLen) { prev[1] = last[1]; ranges.pop(); }
  }
  const out = [];
  for (let [s, e] of ranges) {
    while (e - s > maxLen) {
      const win = text.slice(s, s + maxLen);
      let cut = Math.max(win.lastIndexOf(', '), win.lastIndexOf('; '), win.lastIndexOf(': ')) + 1;
      if (cut < maxLen * 0.4) cut = win.lastIndexOf(' ');
      if (cut < maxLen * 0.4) cut = maxLen;
      out.push([s, s + cut]); s += cut;
    }
    out.push([s, e]);
  }
  return out.map(([s, e]) => {
    const piece = text.slice(s, e), lead = piece.length - piece.trimStart().length;
    return { text: piece.trim(), start: s + lead };
  }).filter(c => /[\p{L}\d]/u.test(c.text));
}

const FEMALE_HINT = /\b(female|woman|samantha|ava|allison|susan|zira|aria|jenny|karen|moira|tessa|fiona|victoria|serena|kate|libby|sonia|emma|olivia|michelle|joanna|salli|kendra|kimberly|amy|nicky|hazel|catherine|martha|stephanie|zoe|nora|sara|clara|natasha|google us english)\b/i;
const MALE_HINT = /\b(male|man|daniel|alex|tom|david|mark|george|guy|ryan|james|aaron|arthur|oliver|rishi|gordon|lee|nathan|brian|christopher|eric|roger|steffan|william|liam)\b/i;
const QUALITY_HINT = /natural|enhanced|premium|neural|online|siri/i;
const NOVELTY_HINT = /\b(bad news|bahh|bells|boing|bubbles|cellos|good news|jester|organ|superstar|trinoids|whisper|wobble|zarvox|albert|junior|kathy|ralph|fred|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley|deranged|hysterical|pipe organ)\b/i;

// Sorts voices for this character: English first, then natural/enhanced female voices, then other female, unknown, male, novelty.
export function rankVoices(voices) {
  const score = v => {
    const name = String(v?.name || ''), lang = String(v?.lang || '').replace('_', '-').toLowerCase();
    let s = 0;
    if (lang.startsWith('en')) s += 100;
    if (lang === 'en-us') s += 6; else if (lang === 'en-gb') s += 5;
    if (FEMALE_HINT.test(name)) s += 40; else if (MALE_HINT.test(name)) s -= 40;
    if (QUALITY_HINT.test(name)) s += 30;
    if (NOVELTY_HINT.test(name)) s -= 70;
    return s;
  };
  return [...(voices || [])].map((v, i) => ({ v, i, s: score(v) })).sort((a, b) => b.s - a.s || a.i - b.i).map(e => e.v);
}

// ---------------------------------------------------------------------------------------------------------------- speaker

const ATTACK_S = 0.02, RELEASE_S = 0.08;      // level smoothing time constants
const TTS_START_TIMEOUT_MS = 4000;            // a voice that has not started by then is not going to

// Unified speech playback. Callbacks: onStart({ mode, text, timeline }), onEnd({ mode, completed, reason }),
// onWord(word, index) as each word of the timeline starts, onLevel(level 0..1) every animation frame while speaking.
// speakClip / speakTTS / speakSilent resolve (never reject) with { completed, reason, error? }:
//   reason 'ended' (played through), 'stopped' (stop() or a newer speak call), 'locked' (audio not unlocked by a user gesture yet),
//   'unsupported', 'timeout' (the browser voice never started), 'empty' (nothing to say), 'error'.
// opts.env replaces the global object (AudioContext, speechSynthesis, fetch, ...) for tests.
export function createSpeaker(opts = {}) {
  const { onStart, onEnd, onWord, onLevel } = opts;
  const env = opts.env || globalThis;
  const perfNow = () => (env.performance && env.performance.now ? env.performance.now() : Date.now());
  const call = (fn, ...args) => { if (typeof fn === 'function') { try { fn(...args); } catch (e) { if (env.console) env.console.error(e); } } };

  let ctx = null, analyser = null, samples = null;
  let current = null;                         // the playing session
  let generation = 0;                         // bumped by every stop(): a speak call that was still loading sees it and gives up
  let level = 0, lastFrame = 0, frameId = null, frameIsRaf = false;
  let ttsUnlocked = false;

  // ---- frame loop: level and word callbacks
  function frame() {
    frameId = null;
    const s = current;
    if (!s) return;
    const t = perfNow(), dt = Math.min(0.1, Math.max(0.001, (t - lastFrame) / 1000));
    lastFrame = t;
    const target = Math.min(1, Math.max(0, s.levelTarget()));
    level += (target - level) * (1 - Math.exp(-dt / (target > level ? ATTACK_S : RELEASE_S)));
    call(onLevel, level);
    if (s.started) fireWords(s, s.clock());
    if (current === s) schedule();
  }
  function schedule() {
    if (frameId !== null) return;
    frameIsRaf = typeof env.requestAnimationFrame === 'function';
    frameId = frameIsRaf ? env.requestAnimationFrame(frame) : setTimeout(frame, 16);
  }
  function unschedule() {
    if (frameId === null) return;
    if (frameIsRaf) env.cancelAnimationFrame?.(frameId); else clearTimeout(frameId);
    frameId = null;
  }
  // announces every word whose start time has passed, or all words up to index `upTo`
  function fireWords(s, t, upTo = -1) {
    const words = s.timeline ? s.timeline.words : [];
    while (s.wordIndex < words.length && (s.wordIndex <= upTo || words[s.wordIndex].t0 <= t)) { call(onWord, words[s.wordIndex], s.wordIndex); s.wordIndex++; }
  }

  function begin(mode, text, timeline) {
    const s = { mode, text, timeline, started: false, done: false, wordIndex: 0, clock: () => 0, levelTarget: () => 0, cleanup: () => {}, resolve: () => {} };
    current = s; level = 0; lastFrame = perfNow();
    return s;
  }
  function markStarted(s) {
    if (s.started || s.done) return;
    s.started = true;
    call(onStart, { mode: s.mode, text: s.text, timeline: s.timeline });
    schedule();
  }
  function finish(s, completed, reason, error) {
    if (s.done) return;
    s.done = true;
    try { s.cleanup(); } catch { /* already gone */ }
    if (current === s) { current = null; unschedule(); level = 0; call(onLevel, 0); }
    call(onEnd, { mode: s.mode, completed, reason });
    s.resolve(error ? { completed, reason, error } : { completed, reason });
  }

  // ---- WebAudio
  function ensureContext() {
    if (ctx) return ctx;
    const AC = env.AudioContext || env.webkitAudioContext;
    if (!AC) return null;
    ctx = new AC();
    analyser = ctx.createAnalyser();
    analyser.fftSize = 1024;                  // about 21 ms at 48 kHz
    analyser.smoothingTimeConstant = 0;
    analyser.connect(ctx.destination);
    samples = new Float32Array(analyser.fftSize);
    return ctx;
  }
  const decode = (ac, data) => new Promise((resolve, reject) => {         // callback form too, for older Safari
    const p = ac.decodeAudioData(data, resolve, reject);
    if (p && typeof p.then === 'function') p.then(resolve, reject);
  });
  // RMS of the analyser's window mapped from decibels: -50 dB -> 0, -10 dB -> 1
  function measureLevel() {
    if (!analyser) return 0;
    if (analyser.getFloatTimeDomainData) analyser.getFloatTimeDomainData(samples);
    else { const b = new Uint8Array(samples.length); analyser.getByteTimeDomainData(b); for (let i = 0; i < b.length; i++) samples[i] = (b[i] - 128) / 128; }
    let sum = 0;
    for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
    const rms = Math.sqrt(sum / samples.length);
    return rms > 0 ? (20 * Math.log10(rms) + 50) / 40 : 0;
  }

  // Call inside a user gesture (click, key): creates and resumes the AudioContext and wakes speechSynthesis.
  // Resolves true when audio can play (false when the browser still holds it back).
  function unlock() {
    let resumed = null, ac = null;
    try { ac = ensureContext(); if (ac && ac.state !== 'running') resumed = ac.resume(); } catch { /* no audio */ }
    try {
      const synth = env.speechSynthesis, Utter = env.SpeechSynthesisUtterance;
      if (synth && Utter && !ttsUnlocked && !current) {                   // an empty utterance inside the gesture lets later ones through (Safari)
        const u = new Utter(''); u.volume = 0;
        synth.speak(u); ttsUnlocked = true;
        synth.getVoices();                                                // starts the voice list loading
      }
    } catch { /* no speech synthesis */ }
    // outside a gesture resume() can stay pending for ever: give it a moment, then report the state as it is
    const settled = Promise.race([Promise.resolve(resumed).catch(() => {}), new Promise(r => setTimeout(r, 400))]);
    return settled.then(() => !!ac && ac.state === 'running');
  }

  // Plays an audio clip. { url | arrayBuffer, text?, timeline? }: the timeline is the one given, else planned from text to the
  // clip's length, else null (level only). now() is seconds of the clip heard so far.
  async function speakClip({ url, arrayBuffer, text, timeline } = {}) {
    stop();
    const gen = generation, stopped = { completed: false, reason: 'stopped' };
    let ac, audio;
    try { ac = ensureContext(); } catch (error) { return { completed: false, reason: 'error', error }; }
    if (!ac) return { completed: false, reason: 'unsupported' };
    try {
      let data = arrayBuffer;
      if (data) data = data.slice(0);         // decoding detaches the buffer: keep the caller's intact
      else {
        const r = await env.fetch(url);
        if (!r.ok) throw new Error('HTTP ' + r.status + ' for ' + url);
        data = await r.arrayBuffer();
      }
      if (gen !== generation) return stopped;
      audio = await decode(ac, data);
    } catch (error) {
      return gen !== generation ? stopped : { completed: false, reason: 'error', error };
    }
    if (gen !== generation) return stopped;
    if (ac.state !== 'running') {             // not unlocked yet: try, but do not wait for ever
      try { await Promise.race([ac.resume(), new Promise(r => setTimeout(r, 400))]); } catch { /* stays locked */ }
      if (gen !== generation) return stopped;
      if (ac.state !== 'running') return { completed: false, reason: 'locked' };
    }

    const tl = timeline || (text ? planTimeline(text, { duration: audio.duration }) : null);
    const s = begin('clip', text ?? '', tl);
    const source = ac.createBufferSource();
    source.buffer = audio;
    source.connect(analyser);
    const latency = Number.isFinite(ac.outputLatency) ? ac.outputLatency : 0;   // what is heard lags the context clock by this
    const startAt = ac.currentTime + 0.02;
    let endTimer = null;
    s.clock = () => Math.min(audio.duration, Math.max(0, ac.currentTime - startAt - latency));
    s.levelTarget = measureLevel;
    s.cleanup = () => {
      clearTimeout(endTimer);
      source.onended = null;
      try { source.stop(); } catch { /* never started */ }
      try { source.disconnect(); } catch { /* not connected */ }
    };
    const done = new Promise(resolve => { s.resolve = resolve; });
    source.onended = () => { endTimer = setTimeout(() => { fireWords(s, audio.duration); finish(s, true, 'ended'); }, latency * 1000); };
    source.start(startAt);
    markStarted(s);
    return done;
  }

  // Plays a timeline against a clock with no sound. Shared by speakSilent and by speakTTS (which moves the clock and timeline).
  function timelineSession(mode, text, timeline) {
    const s = begin(mode, text, timeline);
    let t0 = null;
    s.startClock = () => { if (t0 === null) t0 = perfNow(); };
    s.clock = () => (t0 === null ? 0 : (perfNow() - t0) / 1000);
    s.levelTarget = () => (t0 === null ? 0 : levelAt(s.timeline, s.clock()));
    return s;
  }

  // Runs the mouth and captions for text with no voice at all (a fallback when speakTTS reports 'unsupported' or 'timeout').
  function speakSilent(text, { rate = 1 } = {}) {
    stop();
    text = String(text ?? '');
    const tl = planTimeline(text, { rate });
    if (!tl.words.length) return Promise.resolve({ completed: true, reason: 'empty' });
    const s = timelineSession('silent', text, tl);
    const done = new Promise(resolve => { s.resolve = resolve; });
    const timer = setTimeout(() => { fireWords(s, tl.duration); finish(s, true, 'ended'); }, tl.duration * 1000);
    s.cleanup = () => clearTimeout(timer);
    s.startClock();
    markStarted(s);
    return done;
  }

  // Speaks through the browser's own voice. The timeline is estimated from the text, then warped onto the real word times as
  // boundary events arrive (not every voice sends them: without them only sentence starts and ends are resynced).
  async function speakTTS(text, { voiceName, rate = 1, pitch = 1, volume = 1, lang } = {}) {
    stop();
    const gen = generation;
    text = String(text ?? '');
    const synth = env.speechSynthesis, Utter = env.SpeechSynthesisUtterance;
    if (!synth || !Utter) return { completed: false, reason: 'unsupported' };
    const base = planTimeline(text, { rate });
    const chunks = splitForTTS(text);
    if (!base.words.length || !chunks.length) return { completed: true, reason: 'empty' };

    let voices = [];
    try { voices = synth.getVoices() || []; } catch { /* none */ }
    if (!voices.length && voiceName) {        // only wait for the list when a particular voice was asked for
      voices = await listVoices();
      if (gen !== generation) return { completed: false, reason: 'stopped' };
    }
    const voice = (voiceName && voices.find(v => v.name === voiceName)) || (voiceName ? null : rankVoices(voices).find(v => /^en/i.test(v.lang || '')) || null);

    const s = timelineSession('tts', text, base);
    const anchors = [];
    const timers = new Set();
    const later = (fn, ms) => { const id = setTimeout(() => { timers.delete(id); fn(); }, ms); timers.add(id); return id; };
    let poll = null;
    s.utterances = [];                        // referenced until the end: Chrome drops the events of collected utterances
    s.cleanup = () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      clearInterval(poll);
      try { synth.cancel(); } catch { /* nothing queued */ }
    };
    const done = new Promise(resolve => { s.resolve = resolve; });
    const anchor = a => { anchors.push(a); s.timeline = retime(base, anchors); };

    let next = 0;
    const retried = new Set();
    const speakNext = () => {
      if (s.done) return;
      if (next >= chunks.length) { fireWords(s, Infinity); finish(s, true, 'ended'); return; }
      const index = next++, c = chunks[index], cEnd = c.start + c.text.length;
      const firstWord = base.words.find(w => w.charEnd > c.start && w.charStart < cEnd);
      let lastWord = null;
      for (const w of base.words) if (w.charStart < cEnd && w.charEnd > c.start) lastWord = w;
      const u = new Utter(c.text);
      u.rate = rate; u.pitch = pitch; u.volume = volume;
      if (voice) { u.voice = voice; u.lang = voice.lang; } else if (lang) u.lang = lang;
      s.utterances.push(u);
      let started = false, ended = false, idle = 0;
      const startTimer = later(() => {
        if (started || ended || s.done) return;
        finish(s, false, 'timeout');
      }, TTS_START_TIMEOUT_MS);
      const end = () => {
        if (ended || s.done) return;
        ended = true;
        clearTimeout(startTimer); timers.delete(startTimer);
        clearInterval(poll);
        if (started && lastWord) anchor({ sourceTime: lastWord.t1, time: s.clock() });   // where this piece really ended
        speakNext();
      };
      u.onstart = () => {
        if (started || ended || s.done) return;
        started = true;
        const first = !s.started;
        s.startClock();
        if (!first && firstWord) anchor({ sourceTime: Math.max(0, firstWord.t0 - 0.03), time: s.clock() });
        markStarted(s);
        // some engines never send "end": two quiet polls in a row end the piece
        poll = setInterval(() => { idle = synth.speaking || synth.pending ? 0 : idle + 1; if (idle >= 2) end(); }, 250);
      };
      u.onboundary = e => {
        if (ended || s.done || !started) return;
        if (e && e.name && e.name !== 'word') return;
        const charIndex = c.start + (e?.charIndex || 0);
        anchor({ charIndex, time: s.clock() });
        fireWords(s, s.clock(), wordIndexAt(base, charIndex));
      };
      u.onend = end;
      u.onerror = e => {
        if (ended || s.done) return;
        const kind = e && e.error;
        if (kind === 'interrupted' || kind === 'canceled') {
          // a speak() straight after a cancel() is sometimes dropped (Safari, Firefox): say the piece again, once
          if (!started && !retried.has(index)) { retried.add(index); ended = true; clearTimeout(startTimer); timers.delete(startTimer); next = index; later(speakNext, 80); return; }
          end(); return;
        }
        finish(s, false, kind === 'not-allowed' ? 'locked' : 'error', new Error('speechSynthesis: ' + (kind || 'unknown error')));
      };
      try {
        if (synth.paused) synth.resume();
        synth.speak(u);
      } catch (error) { finish(s, false, 'error', error); }
    };
    try { if (synth.speaking || synth.pending) synth.cancel(); } catch { /* nothing queued */ }
    speakNext();
    return done;
  }

  // Barge-in: silences whichever path is playing, at once. The pending speak promise resolves { completed: false, reason: 'stopped' }.
  function stop() {
    generation++;
    if (current) finish(current, false, 'stopped');
  }

  // Seconds since the current speech started (the clip's AudioContext clock, or wall time since the browser voice began). 0 when idle.
  function now() { return current ? current.clock() : 0; }

  // The browser's voices, best match for this character first. Waits for the list when the browser loads it late.
  function listVoices({ timeoutMs = 2000 } = {}) {
    const synth = env.speechSynthesis;
    if (!synth) return Promise.resolve([]);
    const get = () => { try { return synth.getVoices() || []; } catch { return []; } };
    const have = get();
    if (have.length) return Promise.resolve(rankVoices(have));
    return new Promise(resolve => {
      let settled = false, timer = null;
      const settle = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (synth.removeEventListener) synth.removeEventListener('voiceschanged', settle);
        resolve(rankVoices(get()));
      };
      if (synth.addEventListener) synth.addEventListener('voiceschanged', settle);
      else synth.onvoiceschanged = settle;
      timer = setTimeout(settle, timeoutMs);
    });
  }

  return {
    unlock, speakClip, speakTTS, speakSilent, stop, now, listVoices,
    get speaking() { return !!current; },
    get currentTimeline() { return current ? current.timeline : null; },
    get mode() { return current ? current.mode : null; },
    get level() { return level; }
  };
}
