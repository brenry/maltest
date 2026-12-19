// What Mallory says back. Each recorded line belongs to an intent; a visitor's message is matched to an intent by its words.
// Every line was recorded once in her cloned voice, so she can only say what is in voice/lines.json.

const RULES = [
  ['bye', /\b(bye|goodbye|see (you|ya)|gotta go|cya|later)\b/],
  ['goodnight', /\b(good ?night|gn|sleep well|going to bed)\b/],
  ['goodmorning', /\bgood ?morning\b/],
  ['are_you_real', /\b(are you (real|human|a bot|an ai|ai|fake|alive)|real (person|mallory)|deepfake|robot)\b/],
  ['who_are_you', /\b(who are you|what are you|who is this|tell me about yourself)\b/],
  ['name', /\b(your name|what should i call you|who am i talking to)\b/],
  ['voice', /\b(voice|sound like|cloned?)\b/],
  ['fire', /\b(fire|campfire|out of context)\b/],
  ['joke', /\b(joke|funny|make me laugh|pun)\b/],
  ['how_are_you', /\b(how are (you|u)|how('?s| is) it going|how you doing|what'?s up|sup|how do you feel)\b/],
  ['what_can_you_do', /\b(what can you do|help|what do you do|how does this work)\b/],
  ['private', /\b(how old|your age|where do you live|address|phone|boyfriend|girlfriend|single|married|dating|weigh)\b/],
  ['rude', /\b(stupid|dumb|ugly|hate you|shut up|idiot|suck|trash|fat|bitch)\b/],
  ['love', /\b(i love you|love you|luv u|marry me|i like you)\b/],
  ['looks', /\b(pretty|beautiful|cute|gorgeous|hair|look (good|great|amazing)|purple)\b/],
  ['compliment', /\b(awesome|amazing|cool|you'?re (great|the best|sweet|nice)|impressive|wow)\b/],
  ['thanks', /\b(thanks|thank you|thx|ty)\b/],
  ['stream', /\b(stream|streaming|twitch|chat|viewers|live)\b/],
  ['games', /\b(games?|gaming|play|survival|minecraft)\b/],
  ['music', /\b(music|song|sing|dance|band)\b/],
  ['food', /\b(food|snacks?|eat|hungry|pizza|drink)\b/],
  ['sad_user', /\b(sad|depressed|lonely|rough|bad day|tired|upset|crying|anxious|stressed)\b/],
  ['happy_user', /\b(i'?m (so )?(happy|excited|great|good)|good news|i won|i got)\b/],
  ['bored', /\b(bored|boring|nothing to do)\b/],
  ['laugh', /\b(lol|lmao|haha+|hehe|rofl)\b/],
  ['greeting', /\b(hi+|hey+|hello+|yo|hiya|howdy|greetings)\b/],
  ['yes', /^(yes|yeah|yep|yup|sure|ok|okay|of course|definitely)\b/],
  ['no', /^(no|nope|nah|not really)\b/],
];

export function intentOf(text) {
  const t = text.toLowerCase().replace(/[’`]/g, "'");
  for (const [intent, re] of RULES) if (re.test(t)) return intent;
  return 'fallback';
}

export function createBrain(lines) {
  const pools = {}; const lastUsed = {};
  for (const l of lines) (pools[l.intent] ||= []).push(l);
  function pick(intent) {
    const pool = pools[intent] || pools.fallback || [];
    if (!pool.length) return null;
    let choices = pool.filter((l) => l.id !== lastUsed[intent]);       // do not repeat the same line twice in a row
    if (!choices.length) choices = pool;
    const line = choices[Math.floor(Math.random() * choices.length)];
    lastUsed[intent] = line.id;
    return line;
  }
  return { pick, reply: (text) => pick(intentOf(text)), intents: Object.keys(pools) };
}
