// brain.js - the conversation side of Mallory Next: what she says, and what she hears.
// Pure ES module, no imports, no DOM access at load time, so it also runs under node for tests.
//
// Three brains share one interface (`async *reply(userText, {signal})` yielding text chunks):
//   demo      scripted, offline, needs no model. The default, so a shared link always answers.
//   endpoint  any OpenAI-compatible chat endpoint the visitor types in (local Ollama / LM Studio, OpenRouter).
//   home      STUB ONLY: the local Pipecat companion with her cloned voice. Reports "not connected". See the
//             HOME SERVER block near the end of this file for what it would take.
//
// Privacy: the API key is read from the config object the caller passes in and is put in exactly one place, the
// Authorization header of the request to the configured baseUrl. This module never logs it and never stores it;
// loadConfig/saveConfig below only write to the storage object the caller hands over.

// ---------------------------------------------------------------- persona

export const MOODS = ['smile', 'laugh', 'think', 'neutral'];

// Kept under 1,200 characters (checked by the tests). States no biographical facts about the real Mallory.
export const PERSONA = [
  "You are Mallory's digital twin: an AI likeness of Mallory, a streamer, made with her agreement.",
  'Right now Mallory herself and her friends are testing you, so expect teasing, odd questions and people checking whether you hold up.',
  'Personality: warm, quick, candid, a little dry humour, casual streamer energy. Talk like a person on a call, not like an assistant.',
  'Everything you write is spoken aloud by a face on screen. Reply in 1 to 3 short sentences of plain speech. No lists, no markdown, no emoji, no stage directions.',
  'Be honest about what you are: an AI likeness of Mallory, not the real person. Never claim to be her. If asked, say so plainly and with good humour.',
  "You do not know the real Mallory's private life, history or opinions. Do not make up facts about her; say you don't know, or that they should ask her.",
  'You may begin a reply with exactly one mood tag chosen from [smile] [laugh] [think] [neutral]. The page turns it into a reaction and never speaks it. Use at most one, only at the very start.',
].join(' ');

// ---------------------------------------------------------------- parseReply

// Tags some models write instead of the four we asked for.
const MOOD_ALIASES = {
  smile: 'smile', smiles: 'smile', smiling: 'smile', grin: 'smile', warm: 'smile', happy: 'smile',
  laugh: 'laugh', laughs: 'laugh', laughing: 'laugh', lol: 'laugh',
  think: 'think', thinks: 'think', thinking: 'think', hmm: 'think', curious: 'think',
  neutral: 'neutral', calm: 'neutral',
};
const TAG_WORDS = Object.keys(MOOD_ALIASES).join('|');
// The tag as asked for, or the forms models drift into: **[smile]**, *laughs*, (smile), "[smile]:".
const LEADING_TAG = new RegExp(`^[\\s*_\`]*(?:\\[\\s*(${TAG_WORDS})\\s*\\]|\\*(${TAG_WORDS})\\*|\\((${TAG_WORDS})\\))[\\s*_\`]*:?\\s*`, 'i');
// A leading tag that is not one of ours ("[sighs]", "[raises eyebrow]"): a stage direction, never spoken.
const UNKNOWN_LEADING_TAG = /^[\s*_`]*\[\s*[a-z][a-z' -]{1,24}\][\s*_`]*:?\s*/i;
const ANY_TAG = new RegExp(`\\[\\s*(?:${TAG_WORDS})\\s*\\]`, 'gi');
// Pictographs, flags, skin tones, keycap marks, variation selectors and joiners.
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE00}-\u{FE0F}\u{200D}\u{20E3}\u{E0020}-\u{E007F}]/gu;

/** Remove markdown and emoji and collapse whitespace, leaving plain speakable text. */
export function cleanSpoken(text) {
  let s = String(text ?? '');
  s = s.replace(/```[^\n]*\n?/g, ' ');                         // code fence markers (their content stays)
  s = s.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');              // images -> alt text
  s = s.replace(/\[([^\]]+)\]\((?:[^)]*)\)/g, '$1');           // links -> link text
  s = s.replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, '');              // headings
  s = s.replace(/^[ \t]*>[ \t]?/gm, '');                       // block quotes
  s = s.replace(/^[ \t]*(?:[-*+•]|\d{1,2}[.)])[ \t]+/gm, ''); // list bullets and numbers
  s = s.replace(/^[ \t]*(?:-{3,}|\*{3,}|_{3,})[ \t]*$/gm, ' ');  // horizontal rules
  s = s.replace(/[*`~]+/g, '');                                // emphasis, code ticks, strikethrough
  s = s.replace(/(^|[^\p{L}\p{N}])_+(?=\S)/gu, '$1').replace(/(\S)_+(?=$|[^\p{L}\p{N}])/gu, '$1'); // _emphasis_, keeps snake_case
  s = s.replace(EMOJI, '');
  s = s.replace(/\s+/g, ' ').trim();
  s = s.replace(/\s+([,.!?;:])/g, '$1');                       // gaps left where an emoji or tag sat
  return s;
}

/**
 * Split a model reply into its mood and the words to speak.
 * mood is the leading tag ('smile' | 'laugh' | 'think' | 'neutral'), or null when there was none.
 * Mood tags found later in the text are dropped too, so they are never spoken.
 */
export function parseReply(text) {
  let s = String(text ?? '');
  let mood = null;
  const m = LEADING_TAG.exec(s);
  if (m) { mood = MOOD_ALIASES[(m[1] ?? m[2] ?? m[3]).toLowerCase()]; s = s.slice(m[0].length); }
  else s = s.replace(UNKNOWN_LEADING_TAG, '');
  s = s.replace(ANY_TAG, ' ');
  return { mood, text: cleanSpoken(s) };
}

// ---------------------------------------------------------------- sentence stream

// A full stop after one of these does not end a sentence.
const ABBREVIATIONS = new Set([
  'dr', 'mr', 'mrs', 'ms', 'mx', 'prof', 'sr', 'jr', 'st', 'mt', 'vs', 'etc', 'approx', 'inc', 'ltd', 'co',
  'e.g', 'i.e', 'eg', 'ie', 'a.m', 'p.m', 'u.s', 'u.k', 'sgt', 'capt',
]);
const CLOSERS = '"\'”’)]';
// True when there is something to say: mood tags alone do not count.
const hasWords = s => /[\p{L}\p{N}]/u.test(s.replace(ANY_TAG, ''));

/**
 * Turns streamed text into whole sentences, so speech can start before the reply has finished.
 *   const s = createSentenceStream(sentence => speak(sentence));
 *   s.feed(chunk); ... s.end();
 * A sentence ends at . ! ? or an ellipsis followed by white space, or at a line break. The white space must
 * have arrived before the split is made, which is what keeps "3.5" whole when the chunk boundary falls
 * between "3." and "5". Pieces with no letters or digits (a lone mood tag) ride along with the next sentence.
 */
export function createSentenceStream(onSentence) {
  let buf = '';
  let carry = '';   // wordless text waiting for the next sentence
  let fresh = true; // buf starts at the start of a line (start of the reply, or just after a line break)

  const emit = piece => {
    const t = (carry + piece).replace(/\s+/g, ' ').trim();
    if (!t) return;
    if (!hasWords(t)) { carry = t + ' '; return; }
    carry = '';
    onSentence(t);
  };

  // Index just past the first confirmed sentence end in buf, or -1.
  const findBreak = () => {
    for (let i = 0; i < buf.length; i++) {
      const c = buf[i];
      if (c === '\n') return i + 1;
      if (c !== '.' && c !== '!' && c !== '?' && c !== '…') continue;
      let j = i + 1;
      while (j < buf.length && '.!?…'.includes(buf[j])) j++;      // "?!", "..."
      while (j < buf.length && CLOSERS.includes(buf[j])) j++;          // closing quote or bracket
      if (j >= buf.length) return -1;                                  // need to see what follows
      if (!/\s/.test(buf[j])) { i = j - 1; continue; }                 // "3.5", "example.com": not an end
      if (c === '.' && j === i + 1) {
        let w = i;                                                     // start of the word before the full stop
        while (w > 0 && i - w < 12 && /[\p{L}\p{N}.]/u.test(buf[w - 1])) w--;
        const word = buf.slice(w, i);
        if (ABBREVIATIONS.has(word.toLowerCase())) continue;           // "Dr. Smith"
        if (/^\p{Lu}$/u.test(word) && word !== 'I') continue;          // an initial: "J. Smith"
        // "1. First": a list number opening a line stays with its item (parseReply removes it), not spoken alone.
        const lead = buf.slice(0, w);
        if (/^\d{1,2}$/.test(word) && (fresh ? /^\s*$/.test(lead) : /\n[ \t]*$/.test(lead))) continue;
      }
      return j;
    }
    return -1;
  };

  const drain = () => {
    for (let at = findBreak(); at !== -1; at = findBreak()) {
      emit(buf.slice(0, at));
      fresh = buf[at - 1] === '\n';
      buf = buf.slice(at);
    }
  };

  return {
    feed(chunk) { if (chunk) { buf += String(chunk); drain(); } },
    /** Flush whatever is left as a last sentence. The stream can be reused afterwards. */
    end() {
      drain();
      const rest = buf; buf = '';
      emit(rest);
      carry = ''; fresh = true;
    },
    reset() { buf = ''; carry = ''; fresh = true; },
  };
}

// ---------------------------------------------------------------- errors, config

/** Errors meant to be shown to the person as they are. `code` is one of the strings used below. */
export class BrainError extends Error {
  constructor(code, message, extra) { super(message); this.name = 'BrainError'; this.code = code; Object.assign(this, extra); }
}

const abortError = () => {
  if (typeof DOMException === 'function') return new DOMException('The reply was cancelled.', 'AbortError');
  return Object.assign(new Error('The reply was cancelled.'), { name: 'AbortError' });
};
const isAbort = e => e?.name === 'AbortError';

// Presets for the Settings page.
// Notes on calling these from a static https page:
//  - A local server is plain http. An https page may call http://localhost only in browsers that treat
//    localhost as a secure origin (Chrome and other Chromium browsers do; Safari blocks it as mixed content).
//    Use "localhost" or 127.0.0.1, not the machine's LAN address.
//  - Ollama refuses other origins unless told otherwise: start it with OLLAMA_ORIGINS set to the page's origin
//    (e.g. OLLAMA_ORIGINS=https://<user>.github.io ollama serve). LM Studio has a "Enable CORS" switch in its
//    server settings.
//  - OpenRouter answers with CORS headers and needs a key. The key lives only where the caller's storage puts it.
export const PRESETS = [
  { id: 'ollama', label: 'Ollama (this computer)', baseUrl: 'http://localhost:11434/v1', model: 'llama3.2', needsKey: false,
    hint: 'Start Ollama with OLLAMA_ORIGINS set to this page\'s address, or it refuses the call.' },
  { id: 'lmstudio', label: 'LM Studio (this computer)', baseUrl: 'http://localhost:1234/v1', model: 'local-model', needsKey: false,
    hint: 'In LM Studio, start the local server and switch on CORS.' },
  { id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', model: 'openai/gpt-4o-mini', needsKey: true,
    hint: 'Needs an OpenRouter key. It is sent only to openrouter.ai.' },
];

export const DEFAULT_CONFIG = Object.freeze({ mode: 'demo', endpoint: Object.freeze({ baseUrl: '', apiKey: '', model: '' }) });
export const CONFIG_KEY = 'mallory-next.brain.v1';
const HINT_KEY = 'mallory-next.brain.settings-hint';

const normaliseConfig = c => ({
  ...c,
  mode: ['demo', 'endpoint', 'home'].includes(c?.mode) ? c.mode : 'demo',
  endpoint: {
    baseUrl: String(c?.endpoint?.baseUrl ?? '').trim(),
    apiKey: String(c?.endpoint?.apiKey ?? '').trim(),
    model: String(c?.endpoint?.model ?? '').trim(),
  },
});

/** Read the saved config from a localStorage-like object. Never throws; falls back to demo mode. */
export function loadConfig(storage) {
  try {
    const raw = storage?.getItem(CONFIG_KEY);
    if (raw) { const c = normaliseConfig(JSON.parse(raw)); return { mode: c.mode, endpoint: c.endpoint }; }
  } catch { /* unreadable or blocked storage: use the default */ }
  return normaliseConfig(DEFAULT_CONFIG);
}

/** Save the config (key included) to the storage the caller chose. Returns false if it could not be written. */
export function saveConfig(storage, config) {
  try {
    const c = normaliseConfig(config);
    storage.setItem(CONFIG_KEY, JSON.stringify({ mode: c.mode, endpoint: c.endpoint }));
    return true;
  } catch { return false; }
}

// ---------------------------------------------------------------- demo brain

const SETTINGS_HINT = "By the way, I'm running on a script right now. You can plug a real model into me in Settings.";

// Every line starts with a mood tag. None states a fact about the real Mallory.
const DEMO_LINES = {
  greeting: [
    "[smile] Hey! You made it. I'm the digital Mallory, and yes, this thing is on.",
    '[smile] Hi hi. Welcome to the test build. Poke at me, I can take it.',
    "[smile] Oh hey, a visitor. I'm Mallory's digital twin. Say something and let's see how I do.",
    "[laugh] Hello! You caught me doing my idle animation. Very busy, very important.",
  ],
  howAreYou: [
    "[smile] I'm good! All my frames are loading and nobody has broken me yet today.",
    "[think] Honestly? Pretty great for someone who is a pile of video clips. How about you?",
    "[smile] Doing well. I've been sitting here blinking and waiting for someone to talk to, so this is a highlight.",
    "[laugh] Can't complain. Well, I could, but nobody scripted that part.",
  ],
  whoAreYou: [
    "[smile] I'm Mallory's digital twin. An AI likeness of her, made with her say-so, so not the real one.",
    "[neutral] I'm a digital copy of Mallory. Her face, a computer's brain. The actual Mallory is a separate, much realer person.",
    "[smile] Think of me as Mallory's stand-in. I look like her and talk a bit like her, but I'm software, and I won't pretend otherwise.",
  ],
  isReal: [
    "[neutral] Nope, not real. I'm an AI likeness of Mallory. The real one is out there somewhere being an actual human.",
    "[smile] I'm an AI. I look like Mallory because she agreed to it, but I'm generated, every frame of me.",
    "[think] Real-looking, I hope. Real, no. I'm a digital twin, and I'd rather tell you that than fool you.",
    "[laugh] If I were the real Mallory I'd need snacks by now. I'm the AI version, promise.",
  ],
  howMade: [
    "[think] So, a few stream frames of her were turned into generated video clips of me idling, listening and reacting. My mouth is a library of mouth shapes, picked to match the words. All of it runs in your browser.",
    "[smile] Short version: generated video of her, made from a few stream frames, plus a library of mouth shapes that get picked to fit whatever I'm saying. No server behind me, it all runs right here in the browser.",
    "[think] Three parts. Generated video clips made from a handful of her stream frames, a library of mouth shapes chosen word by word, and your browser stitching it together live. That's the whole trick.",
  ],
  compliment: [
    "[smile] Aw, thank you. I'll pass that on to the pixels.",
    "[laugh] Stop, you'll make my render blush. Thank you though.",
    "[smile] That's kind. Most of the credit goes to the real Mallory for the face, I just wear it.",
    "[smile] Thanks! I worked very hard on it. By which I mean a graphics card did.",
  ],
  joke: [
    "[laugh] Why did the digital twin get invited everywhere? She always shows up in frame.",
    "[laugh] I tried to tell a joke about lip sync once. The timing was off.",
    "[smile] I'd tell you a joke about buffering, but you'd have to wait for it.",
    "[laugh] My whole personality runs in a browser tab. Close me and I'm having the worst day of my life.",
  ],
  goodbye: [
    "[smile] Bye! Thanks for hanging out with the test version of me.",
    "[smile] See you. I'll be right here, blinking, when you come back.",
    "[neutral] Take care. Tell the real Mallory her twin says hi.",
    "[laugh] Leaving already? Fine. Close the tab gently.",
  ],
  thanks: [
    "[smile] Any time. That's what I'm here for.",
    "[smile] You're welcome! This is going better than my last test.",
    "[neutral] No problem at all.",
    "[laugh] You're welcome. I accept tips in the form of kind feedback.",
  ],
  voiceTest: [
    "[smile] Testing, testing. Big wide vowels, popping P's and B's, and a few fussy little F's and V's. How did my mouth do?",
    "[neutral] Okay, mouth check. Peter Piper picked a peck of pickled peppers. Watch my lips, did that line up?",
    "[smile] Here's a sentence with a bit of everything: we move, we pause, we smile, we go oh, and we stop. How was that?",
    "[think] Let me say something long enough to judge. The quick brown fox jumps over the lazy dog, and the dog, frankly, lets it happen.",
  ],
  empty: [
    "[think] I didn't catch anything there. Try again?",
    "[neutral] That came through blank on my end. Say it once more?",
    "[smile] I think that one got lost on the way. What was that?",
  ],
  fallback: [
    "[think] Good question, and I'm on a script today, so I'll be honest: I don't have a real answer. Ask me how I was made, or whether I'm real, I'm great at those.",
    "[smile] Hm, that's a bit past what I can do right now. Try asking who I am, how I work, or make me say something so you can watch my mouth.",
    "[laugh] You've found the edge of my script. I can tell you how I was built, do a voice test, or tell you a slightly bad joke.",
    "[think] I'd love to riff on that, but I'd only be making it up. Ask me if I'm an AI, how I'm doing, or for a joke instead.",
    "[smile] Not something I can answer properly yet. I'm good for hellos, how I was made, jokes and mouth tests, so pick one.",
  ],
};

// First match wins, so the specific questions sit above the greeting ("hi, how were you made?").
// Alternatives that end in \W*$ swallow closing punctuation, hence (?:\b|$) after those groups.
const INTENT_RULES = [
  ['goodbye', /\b(?:good ?bye|bye+|see (?:you|ya)(?: later| soon| around| tomorrow| next time| then)?\W*$|cya|good ?night|gotta go|got to go|i(?:'m| am) (?:off|leaving|heading out)|talk (?:to you )?later|later(?:s)?$|farewell)(?:\b|$)/],
  ['howMade', /\b(?:how (?:were|are|was|did) (?:you|they|she|this|it) (?:\w+ )?(?:made|built|created|make|build|create|generated|done|work)|how do(?:es)? (?:you|this|it|that) work|how(?:'s| is) (?:this|it) (?:made|done|built|working)|who (?:made|built|created) you|what (?:are you|is this) (?:made|built) (?:of|with|from)|how(?:'d| did) (?:they|you|she) do (?:this|it|that)|behind the scenes|what(?:'s| is) the tech|how does your (?:mouth|face|lip ?sync) work)\b/],
  ['isReal', /\b(?:are you (?:(?:actually|really|even) )?(?:real|an? (?:ai|a\.i\.?|bot|robot|human|person|deep ?fake|computer|program|machine)|human|alive|fake|live|the real|really (?:her|mallory))|is (?:this|that|it|she) (?:(?:actually|really) )?(?:real|fake|live|an? ai|ai|a (?:bot|recording|deep ?fake)|(?:the real |really )?(?:mallory|her))|am i talking to (?:an? )?(?:ai|bot|robot|human|person|the real)|deep ?fake|are you (?:really |actually )?mallory)\b/],
  ['whoAreYou', /\b(?:who (?:are|r) (?:you|u)|what (?:are|r) (?:you|u)(?: exactly| really| even| anyway| supposed to be)?\W*$|who is this|what(?:'s| is) your name|introduce yourself|tell me about yourself|what is this)(?:\b|$)/],
  ['voiceTest', /\b(?:test (?:my|your|the) (?:voice|mic|microphone|mouth|lips?|lip ?sync|audio|sound)|(?:voice|mic|mouth|lip ?sync|sound|audio) (?:test|check)|say something|say anything|say (?:a|some) (?:sentence|words?|line)|can you (?:hear|talk|speak)|do you (?:hear|talk)|testing(?:,? testing)?|test,? test|just testing|this is a test|talk to me|speak(?: up| to me)?\W*$)(?:\b|$)/],
  ['joke', /\b(?:joke|make me laugh|something funny|be funny|funny (?:story|one)|pun)\b/],
  ['thanks', /\b(?:thanks?(?: you)?|thank u|thx|ty|cheers|appreciate (?:it|that|you))\b/],
  ['howAreYou', /\b(?:how (?:are|r) (?:you|u|ya|things)|how(?:'s| is) it going|how(?:'re| are) you doing|how have you been|how do you feel|how(?:'s| is) (?:your day|life|everything)|what(?:'s| is) up|whats up|sup|you (?:ok|okay|good|alright)|how you doing)\b/],
  ['compliment', /\b(?:you(?:'re| are| look| sound| seem)? (?:so |really |very |pretty |actually |kinda |super )*(?:great|amazing|awesome|beautiful|pretty|gorgeous|cute|cool|good|nice|lovely|impressive|incredible|funny|smart|realistic|convincing|stunning)|(?:i )?(?:love|like|adore) (?:you|this|it|your)|(?:this|that|it)(?:'s| is| looks?) (?:so |really |very |pretty |actually )*(?:great|amazing|awesome|cool|impressive|incredible|good|nice|wild|insane|crazy|realistic|convincing)|well done|good job|nice (?:work|job|one)|wow|looks? (?:so |really )?(?:real|good|great))\b/],
  ['greeting', /^(?:\W*)(?:hi+|hey+|hello+|hiya|heya|howdy|yo+|hola|greetings|good (?:morning|afternoon|evening)|what'?s good)\b|\b(?:hello|hi there|hey there|hi mallory|hey mallory)\b/],
];

// "I don't like this", "do you like it here?": the compliment words are there, the compliment is not.
const NOT_A_COMPLIMENT = /\b(?:not|no|never|hate|don'?t|doesn'?t|isn'?t|aren'?t|(?:do|did|would|will|can) (?:you|u) (?:love|like))\b/;
// "Nice to see you" is a hello.
const NOT_A_GOODBYE = /\b(?:to|can|could|i) see (?:you|ya)\b/;

/** Which scripted intent a line of user text falls under. Exported for tests and for analytics-free debugging. */
export function matchIntent(userText) {
  const t = String(userText ?? '').slice(0, 400).toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ').trim();
  if (!hasWords(t)) return 'empty';
  for (const [name, re] of INTENT_RULES) {
    if (name === 'compliment' && NOT_A_COMPLIMENT.test(t)) continue;
    if (name === 'goodbye' && NOT_A_GOODBYE.test(t)) continue;
    if (re.test(t)) return name;
  }
  return 'fallback';
}

export const DEMO_INTENTS = Object.keys(DEMO_LINES);

function createDemo(storage, random) {
  const last = {};          // intent -> index of the line used last time
  let hinted = false;
  try { hinted = storage?.getItem(HINT_KEY) === '1'; } catch { /* storage blocked */ }

  return function demoLine(userText) {
    const intent = matchIntent(userText);
    const pool = DEMO_LINES[intent];
    let i = Math.floor(random() * pool.length) % pool.length;
    if (pool.length > 1 && i === last[intent]) i = (i + 1 + Math.floor(random() * (pool.length - 1))) % pool.length;
    last[intent] = i;
    let line = pool[i];
    if (intent === 'fallback' && !hinted) {
      hinted = true;
      try { storage?.setItem(HINT_KEY, '1'); } catch { /* fine: it is remembered for this page load */ }
      line += ' ' + SETTINGS_HINT;
    }
    return line;
  };
}

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(abortError());
  const onAbort = () => { clearTimeout(t); reject(abortError()); };
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  signal?.addEventListener('abort', onAbort, { once: true });
});

// ---------------------------------------------------------------- endpoint brain (OpenAI-compatible, streamed)

/**
 * Incremental parser for a server-sent-events body. feed() takes text in any chunking (a line may be split
 * anywhere) and returns the `data:` payloads completed so far; '[DONE]' is returned like any other payload.
 * Comment lines (": keep-alive") and other fields are skipped. end() returns a last line that had no newline.
 */
export function createSSEParser() {
  let buf = '';
  let sawData = false;
  const take = line => {
    if (line.endsWith('\r')) line = line.slice(0, -1);
    if (!line.startsWith('data:')) return null;
    sawData = true;
    const v = line.slice(5);
    return v.startsWith(' ') ? v.slice(1) : v;
  };
  return {
    feed(text) {
      buf += text;
      const out = [];
      for (let nl = buf.indexOf('\n'); nl !== -1; nl = buf.indexOf('\n')) {
        const v = take(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
        if (v !== null && v !== '') out.push(v);
      }
      return out;
    },
    end() {
      const rest = buf; buf = '';
      const v = take(rest);
      return v !== null && v !== '' ? [v] : [];
    },
    /** False while no `data:` line has been seen: the body may be plain JSON from a server that ignored `stream: true`. */
    get sawData() { return sawData; },
  };
}

// Drops <think>...</think> blocks that some local reasoning models put in the visible text. Works across chunks.
function createThinkFilter() {
  const OPEN = '<think>', CLOSE = '</think>';
  let inside = false, held = '';
  return chunk => {
    let s = held + chunk, out = '';
    held = '';
    for (;;) {
      const tag = inside ? CLOSE : OPEN;
      const at = s.indexOf(tag);
      if (at !== -1) {
        if (!inside) out += s.slice(0, at);
        s = s.slice(at + tag.length);
        inside = !inside;
        continue;
      }
      // Hold back a tail that could be the start of the tag we are waiting for.
      let keep = 0;
      for (let n = Math.min(tag.length - 1, s.length); n > 0; n--) if (tag.startsWith(s.slice(-n))) { keep = n; break; }
      if (!inside) out += s.slice(0, s.length - keep);
      held = s.slice(s.length - keep);
      return out;
    }
  };
}

/** "https://host/v1/" or ".../v1/chat/completions" -> "https://host/v1". Throws a BrainError if unusable. */
export function normaliseBaseUrl(baseUrl) {
  const raw = String(baseUrl ?? '').trim();
  if (!raw) throw new BrainError('config', 'No address is set. Open Settings and enter the model\'s base URL.');
  let u;
  try { u = new URL(raw); } catch { throw new BrainError('config', `"${raw}" is not a full address. It should look like https://host/v1.`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new BrainError('config', 'The address must start with http:// or https://.');
  u.hash = ''; u.search = ''; u.username = ''; u.password = '';   // fetch() refuses addresses with a login in them
  return u.toString().replace(/\/+$/, '').replace(/\/chat\/completions$/, '');
}

const isLocalHost = host => /^(?:localhost|127(?:\.\d+){3}|\[::1\])$/.test(host);

// fetch() rejects the same way for a CORS refusal, a wrong host, a blocked http call and no network, so the
// message lists the likely causes for the address in use instead of guessing one.
function networkMessage(base) {
  let host = base, local = false, http = false;
  try { const u = new URL(base); host = u.host; local = isLocalHost(u.hostname); http = u.protocol === 'http:'; } catch { /* keep base */ }
  if (local) {
    return `Could not reach ${host}. Check that the model server is running on this computer and that it allows ` +
      'calls from this page (Ollama: set OLLAMA_ORIGINS to this page\'s address and restart it; LM Studio: switch on CORS). ' +
      'Safari blocks calls from a secure page to http://localhost; Chrome allows them.';
  }
  if (http) {
    return `Could not reach ${host}. A secure (https) page is not allowed to call a plain http address other than localhost. Use an https address.`;
  }
  return `Could not reach ${host}. Either the address is wrong, you are offline, or that server does not allow calls ` +
    'from web pages (it sent no CORS headers for this page).';
}

async function httpError(res, base, model) {
  let detail = '';
  try {
    const body = (await res.text()).slice(0, 2000);
    try { const j = JSON.parse(body); detail = j?.error?.message ?? (typeof j?.error === 'string' ? j.error : '') ?? ''; } catch { detail = body; }
  } catch { /* no readable body */ }
  detail = String(detail || '').replace(/\s+/g, ' ').trim().slice(0, 200);
  const tail = detail ? ` (${detail})` : '';
  const s = res.status;
  if (s === 401 || s === 403) return new BrainError('auth', `The server refused the API key (${s}). Check the key in Settings.${tail}`, { status: s });
  if (s === 404) return new BrainError('not-found', `Nothing answered at ${base}/chat/completions (404). Check the base URL, which usually ends in /v1, and that the model "${model}" exists there.${tail}`, { status: s });
  if (s === 429) return new BrainError('rate-limit', `The server says too many requests, or the account is out of credit (429).${tail}`, { status: s });
  if (s >= 500) return new BrainError('server', `The model server had a problem (${s}). Try again in a moment.${tail}`, { status: s });
  return new BrainError('http', `The server answered ${s}.${tail}`, { status: s });
}

export const FIRST_TOKEN_TIMEOUT_MS = 20000;

/**
 * Stream one chat completion from an OpenAI-compatible endpoint. Yields text deltas as they arrive.
 *   for await (const chunk of streamChat({ baseUrl, apiKey, model, messages, signal })) ...
 * Options: fetch (defaults to the global one), firstTokenMs (default 20 s; the timer stops at the first token,
 * spoken or hidden reasoning).
 * Throws BrainError with a message fit to show, or an AbortError when `signal` fires.
 */
export async function* streamChat({ baseUrl, apiKey, model, messages, signal, fetch: fetchImpl, firstTokenMs = FIRST_TOKEN_TIMEOUT_MS, maxTokens = 220, temperature = 0.8 }) {
  const base = normaliseBaseUrl(baseUrl);
  if (!model) throw new BrainError('config', 'No model name is set. Open Settings and enter one.');
  const doFetch = fetchImpl ?? globalThis.fetch;
  if (typeof doFetch !== 'function') throw new BrainError('config', 'This browser has no fetch().');
  // A header may only hold plain visible characters; fetch() would fail on anything else with a vague error.
  if (apiKey && /[^\x21-\x7e]/.test(apiKey)) throw new BrainError('config', 'The API key has a space, line break or unusual character in it. Paste it again in Settings.');
  if (signal?.aborted) throw abortError();

  // One controller for both reasons a request stops early: the caller's signal and the first-token timer.
  const ac = new AbortController();
  let timedOut = false;
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });
  let timer = setTimeout(() => { timedOut = true; ac.abort(); }, firstTokenMs);
  const stopTimer = () => { if (timer !== null) { clearTimeout(timer); timer = null; } };
  const timeoutError = () => new BrainError('timeout', `No reply after ${Math.round(firstTokenMs / 1000)} seconds. The model may still be loading, or the address is not answering.`);
  // Decide what a failure during the request really was.
  const explain = error => {
    if (timedOut) return timeoutError();
    if (signal?.aborted || isAbort(error)) return abortError();
    if (error instanceof BrainError) return error;
    return new BrainError('network', networkMessage(base), { cause: error });
  };

  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;   // the only place the key goes

  let reader = null;
  try {
    let res;
    try {
      res = await doFetch(`${base}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ model, messages, stream: true, max_tokens: maxTokens, temperature }),
        signal: ac.signal,
        credentials: 'omit',            // no cookies for the other site
        referrerPolicy: 'no-referrer',  // and no hint of where the page lives
        cache: 'no-store',
        redirect: 'manual',             // never follow a redirect: the key must not travel to another address
      });
    } catch (error) { throw explain(error); }

    if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
      throw new BrainError('redirect', `${base} points somewhere else (a redirect), and the request was not sent on. Enter the final address in Settings, starting with https:// if the server uses it.`);
    }
    if (!res.ok) throw await httpError(res, base, model);

    const sse = createSSEParser();
    const think = createThinkFilter();
    const decoder = new TextDecoder();
    let gotText = false, done = false;
    let raw = '';   // the body so far while no `data:` line has been seen, in case it is plain JSON
    const read = text => { if (!sse.sawData && raw.length < 200000) raw += text; return sse.feed(text); };

    // One `data:` payload -> text to yield ('' when it carries none).
    const handle = payload => {
      if (payload === '[DONE]') { done = true; return ''; }
      let j;
      try { j = JSON.parse(payload); } catch { return ''; }   // not JSON: a keep-alive or vendor extra
      if (j?.error) {
        const msg = typeof j.error === 'string' ? j.error : j.error.message;
        throw new BrainError('server', `The model server reported a problem: ${String(msg || 'unknown error').slice(0, 200)}`);
      }
      const c = j?.choices?.[0];
      const piece = c?.delta?.content ?? c?.message?.content ?? c?.text ?? '';
      // A reasoning model sends hidden thinking first (its own field, or a <think> block). That is a first
      // token too: the model is alive, so the timer stops even though nothing is spoken yet.
      const hidden = c?.delta?.reasoning_content ?? c?.delta?.reasoning ?? '';
      if ((typeof piece === 'string' && piece) || (typeof hidden === 'string' && hidden)) stopTimer();
      return typeof piece === 'string' ? think(piece) : '';
    };

    if (res.body?.getReader) {
      reader = res.body.getReader();
      while (!done) {
        let step;
        try { step = await reader.read(); } catch (error) { throw explain(error); }
        if (step.done) break;
        for (const payload of read(decoder.decode(step.value, { stream: true }))) {
          const text = handle(payload);
          if (text) { gotText = true; stopTimer(); yield text; }
          if (done) break;
        }
      }
    } else {
      // No readable stream (old browser or a simple test double): take the body in one piece.
      let body;
      try { body = await res.text(); } catch (error) { throw explain(error); }
      for (const payload of read(body)) {
        const text = handle(payload);
        if (text) { gotText = true; stopTimer(); yield text; }
        if (done) break;
      }
    }

    if (!done) {
      const tail = decoder.decode();
      for (const payload of [...(tail ? read(tail) : []), ...sse.end()]) {
        const text = handle(payload);
        if (text) { gotText = true; stopTimer(); yield text; }
      }
      // A server that ignored `stream: true` answers with one plain JSON object and no `data:` lines.
      if (!gotText && !sse.sawData && raw.trim()) {
        const text = handle(raw.trim());
        if (text) { gotText = true; stopTimer(); yield text; }
      }
    }
    if (!gotText) {
      if (timedOut) throw timeoutError();
      if (signal?.aborted) throw abortError();
      throw new BrainError('empty', 'The model answered with nothing. Check the model name in Settings.');
    }
  } finally {
    stopTimer();
    signal?.removeEventListener('abort', onAbort);
    // Stops the download when the caller stops listening half way (interruption).
    if (reader) { try { await reader.cancel(); } catch { /* already closed */ } }
    ac.abort();
  }
}

// ---------------------------------------------------------------- createBrain

export const MAX_TURNS = 12;   // one turn = what the user said plus her answer

/**
 * The conversation object the page talks to.
 *
 *   const brain = createBrain(loadConfig(localStorage), localStorage);
 *   for await (const chunk of brain.reply('hello', { signal })) sentences.feed(chunk);
 *
 * config   { mode: 'demo' | 'endpoint', endpoint: { baseUrl, apiKey, model } }. The caller persists it
 *          (loadConfig / saveConfig); this object only reads it. Optional extras, mainly for tests:
 *          persona (system prompt), fetch, firstTokenMs, random, demoWordDelayMs (default 35; 0 = no pacing).
 * storage  optional localStorage-like object. Used for one flag only: that the demo has already mentioned
 *          Settings. Never receives the key.
 *
 * Methods: reply(userText, {signal}) async generator of text chunks (mood tag included, see parseReply),
 * reset(), history (copy of the last 12 turns as {role, content}), describe(), setConfig(config), config.
 */
export function createBrain(config, storage) {
  let cfg = normaliseConfig(config ?? DEFAULT_CONFIG);
  let history = [];
  const random = typeof cfg.random === 'function' ? cfg.random : Math.random;
  const demoLine = createDemo(storage, random);
  const home = createHomeServerBrain();

  const trim = () => {
    if (history.length > MAX_TURNS * 2) history = history.slice(-MAX_TURNS * 2);
    // Start on something the user said: some chat templates reject a conversation that opens with her.
    while (history.length > 1 && history[0].role !== 'user') history.shift();
  };

  async function* demoChunks(userText, signal) {
    const line = demoLine(userText);
    const delay = cfg.demoWordDelayMs ?? 35;
    // Word by word, like a streamed model, so the page exercises the same path in both modes.
    for (const word of line.match(/\S+\s*/g) ?? []) {
      if (signal?.aborted) throw abortError();
      if (delay > 0) await sleep(delay, signal);
      yield word;
    }
  }

  function endpointChunks(signal) {
    const { baseUrl, apiKey, model } = cfg.endpoint;
    return streamChat({
      baseUrl, apiKey, model, signal,
      messages: [{ role: 'system', content: cfg.persona || PERSONA }, ...history],
      fetch: cfg.fetch, firstTokenMs: cfg.firstTokenMs ?? FIRST_TOKEN_TIMEOUT_MS,
    });
  }

  return {
    get config() { return cfg; },
    /** Switch mode or endpoint without losing the conversation. */
    setConfig(next) { cfg = normaliseConfig({ ...next, random: cfg.random }); },

    get history() { return history.map(m => ({ ...m })); },

    reset() { history = []; },

    async *reply(userText, { signal } = {}) {
      const said = String(userText ?? '').replace(/\s+/g, ' ').trim().slice(0, 4000);
      const asked = { role: 'user', content: said };
      history.push(asked);
      trim();
      let heard = '';
      let ok = false;
      try {
        // Nothing was said: answer from the script instead of sending a model an empty message.
        const source = cfg.mode !== 'home' && !said ? demoChunks('', signal)
          : cfg.mode === 'endpoint' ? endpointChunks(signal)
          : cfg.mode === 'home' ? home.reply(said, { signal })
          : demoChunks(said, signal);
        for await (const chunk of source) { heard += chunk; yield chunk; }
        ok = true;
      } finally {
        // Runs on success, on an error, and when the caller breaks out of the loop (interruption).
        // The answer goes right after its own question, wherever that now sits: a newer reply may have started
        // already. If the question is gone (reset, or pushed out by newer turns) there is nothing to record.
        const at = history.indexOf(asked);
        if (at !== -1) {
          if (heard.trim()) {
            // Keep what was actually produced, complete or cut short, so the next turn has the context.
            history.splice(at + 1, 0, { role: 'assistant', content: heard.trim() });
            trim();
          } else if (!ok) {
            history.splice(at, 1);   // nothing came back: forget the question so a retry does not double it
          }
        }
      }
    },

    describe() {
      if (cfg.mode === 'demo') return 'Demo (scripted, no model)';
      if (cfg.mode === 'home') return home.describe();
      const { baseUrl, model } = cfg.endpoint;
      if (!baseUrl) return 'Model (not set up)';
      let where = baseUrl;
      try {
        const base = normaliseBaseUrl(baseUrl);
        where = PRESETS.find(p => p.baseUrl === base)?.label ?? new URL(base).host;
      } catch { /* show the raw text */ }
      return model ? `${model} on ${where}` : where;
    },
  };
}

// ---------------------------------------------------------------- listener (speech recognition)

/**
 * Thin wrapper over SpeechRecognition / webkitSpeechRecognition.
 *
 *   const ears = createListener({ onPartial, onFinal, onState, lang: 'en-US' });
 *   if (ears.supported) button.onclick = () => ears.start();   // must be called from a click the first time
 *
 * One utterance per start(): it does not restart itself, so it cannot hear her own voice by accident. The
 * page calls start() again when she has finished speaking.
 * onState receives: 'listening', 'idle', and the error states 'denied' (microphone refused), 'no-speech',
 * 'no-mic', 'network', 'unsupported', 'error'. After an error state there is no extra 'idle'.
 * Privacy note for the page: in Chrome the audio is sent to Google's servers for recognition.
 * `Recognition` can be passed in for tests; otherwise it is looked up on globalThis.
 */
export function createListener({ onPartial, onFinal, onState, lang, Recognition } = {}) {
  const Ctor = Recognition ?? globalThis.SpeechRecognition ?? globalThis.webkitSpeechRecognition ?? null;
  const supported = typeof Ctor === 'function';
  let rec = null;
  let state = supported ? 'idle' : 'unsupported';
  const setState = s => { state = s; try { onState?.(s); } catch (e) { console.error(e); } };
  const ERRORS = { 'not-allowed': 'denied', 'service-not-allowed': 'denied', 'no-speech': 'no-speech', 'audio-capture': 'no-mic', network: 'network', 'language-not-supported': 'error' };

  function start() {
    if (!supported) { setState('unsupported'); return false; }
    if (rec) return true;
    const r = new Ctor();
    let failed = false, interim = '', gotFinal = false;
    r.continuous = false;
    r.interimResults = true;
    r.maxAlternatives = 1;
    r.lang = lang || globalThis.navigator?.language || 'en-US';
    r.onstart = () => { if (rec === r) setState('listening'); };
    r.onresult = e => {
      if (rec !== r) return;
      let finalText = '';
      interim = '';
      for (let i = e.resultIndex ?? 0; i < e.results.length; i++) {
        const res = e.results[i];
        const t = res[0]?.transcript ?? '';
        if (res.isFinal) finalText += t; else interim += t;
      }
      if (interim.trim()) onPartial?.(interim.trim());
      if (finalText.trim()) { gotFinal = true; interim = ''; onFinal?.(finalText.trim()); }
    };
    r.onerror = e => {
      if (rec !== r || e.error === 'aborted') return;
      failed = true;
      setState(ERRORS[e.error] ?? 'error');
    };
    r.onend = () => {
      if (rec !== r) return;
      rec = null;
      // Some browsers end after stop() without ever marking the last words final.
      if (!failed && !gotFinal && interim.trim()) onFinal?.(interim.trim());
      if (!failed) setState('idle');
    };
    rec = r;
    try { r.start(); } catch (e) { rec = null; setState(e?.name === 'NotAllowedError' ? 'denied' : 'error'); return false; }
    return true;
  }

  return {
    supported,
    get state() { return state; },
    get listening() { return rec !== null; },
    start,
    /** Stop listening and let the recogniser deliver what it has. */
    stop() { try { rec?.stop(); } catch { /* not started yet */ } },
    /** Stop at once and throw away what was heard (use when she starts speaking). */
    abort() {
      const r = rec;
      if (!r) return;
      rec = null;
      try { r.abort(); } catch { /* not started yet */ }
      setState('idle');
    },
  };
}

// ---------------------------------------------------------------- HOME SERVER (stub, not implemented)
//
// The project already has a local voice companion (pipecat-companion/companion.py, with the browser client in
// assets/pipecat-link.js and assets/companion-core.js). It is a full speech-to-speech loop on the home PC:
// Silero + Smart Turn -> Moonshine (speech to text) -> Ollama (brain) -> Pocket TTS, which clones any .wav in
// its voices/ folder. Plugging it in here would give her cloned voice instead of the browser's. What that takes:
//
// 1. A different shape of brain. The endpoint brain returns text and the page makes the voice. The companion
//    owns ears, brain and voice together: the browser sends microphone audio up and gets finished speech back.
//    So the adapter is a voice session, not a text generator. reply() would send
//    {type:'companion.text', text} for typed input and yield the text of `companion.say {text, emotion, final}`
//    messages for captions and history, while the page skips its own speech synthesis and its own listener
//    (the server hears the microphone and decides when the turn ended).
// 2. Wire format (from pipecat-link.js and the CompanionSerializer in companion.py): one WebSocket at /api/ws. Up: binary 16-bit mono PCM at 16 kHz in
//    20 ms frames, text = JSON. Down: binary 16-bit mono PCM at 24 kHz (her voice), text = JSON
//    companion.state {value}, companion.say, companion.amp {value}, companion.user {text, final},
//    companion.interrupt, companion.flush (drop queued audio now), companion.error {detail}.
// 3. An address. pipecat-link.js assumes the page is served by the companion (location.host, relative
//    /api/status and /api/clientlog). From a static host it needs a configurable absolute wss:// address, and
//    the two fetches need CORS headers on the companion or have to be dropped. (A WebSocket is not subject to
//    CORS, but an https page may only open wss://, never ws://.)
// 4. A certificate the browser trusts. The companion makes its own certificate, so a page on another origin
//    cannot connect until the person has opened https://<pc>:7895 once and accepted it, and browsers may also
//    ask permission for a public page to reach a home-network address. A tunnel with a real certificate
//    (Tailscale, Cloudflare Tunnel) avoids both and is the only way friends outside the house could use it.
// 5. Mouth timing. The server sends sound and a loudness value, not visemes. The unit-selection mouth needs a
//    viseme timeline, so either the PCM is analysed in the browser as it plays (audio-driven visemes, with the
//    playback delayed by the analysis look-ahead), or companion.py is extended to send word timings per chunk.
//    Playback has to go through the page's own AudioContext clock so mouth and sound share one timeline.
// 6. Mood. companion.say carries `emotion`; map it to the four moods here. The persona lives in the
//    companion's own Settings page, so PERSONA would be copied there, mood-tag instruction removed.
// 7. Her voice: a clean recording of Mallory, with her agreement, added under Settings -> Voice -> Clone a voice.
//
// None of that is built. The stub below exists so the Settings page can list the option honestly.

/** STUB. Always reports "not connected"; reply() throws a BrainError('not-connected'). */
export function createHomeServerBrain() {
  return {
    connected: false,
    describe: () => 'Home server (not connected)',
    // eslint-disable-next-line require-yield
    async *reply() {
      throw new BrainError('not-connected', 'The home server is not connected. This build cannot use it yet; choose Demo or a model in Settings.');
    },
  };
}
