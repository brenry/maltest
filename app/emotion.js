// How she FEELS about each line she says: the mood the brain hands to the players and to the director.
//
// The voice pack only knows three moods: smile (her plain friendly talking face), soft (gentle, for a visitor having a hard
// time) and brow (a raised, curious or sceptical brow). This file adds four livelier ones, chosen from why the line is said
// (its intent), from the line itself and from what the visitor just wrote:
//   grin      delight: greetings, good news, fun answers        -> a real smile burst on the line, a long warm smile after it
//   laugh     the visitor was funny, a joke or a tease of hers  -> she laughs (on the punch line, or at the visitor's joke)
//   warm      thanks, compliments, kindness                     -> leans in, smiles warmly through the line
//   surprise  surprising news, "wow", "no way", "guess what"     -> brows up and a quick perk-up, then the smile
// Every new mood falls back to an old one (MOOD_BASE) for any player that only knows the old three: the players only treat
// 'soft' specially, so grin / laugh / surprise / warm all play there as 'smile'.
//
// Measured on her real clip (mallory-live/_out/track/real.json, mouthSmile scores): in 4.97 s of talking her smile is
// above rest in 26 % of frames, clearly smiling in 6.7 %, with ONE big burst (f124-f138, peak f134, 0.5 s) that falls back to
// a half smile (f140-f149). So a burst is short and comes about once per line, and not every line is a big one:
// a plain fun line right after a grin or laugh stays 'smile' (no constant grinning).

export const MOOD_BASE = { smile: 'smile', soft: 'soft', brow: 'brow', grin: 'smile', laugh: 'smile', warm: 'smile', surprise: 'brow' };
export const baseMood = (m) => MOOD_BASE[m] || 'smile';
export const LIVELY = new Set(['grin', 'laugh', 'warm', 'surprise']);

const LAUGH_INTENTS = new Set(['joke', 'tease', 'laugh', 'riddle', 'twister']);
const SURPRISE_INTENTS = new Set(['wow', 'happy_user', 'birthday_user']);
const WARM_INTENTS = new Set(['thanks', 'compliment', 'compliment_user', 'love', 'missed_you', 'friends', 'encourage', 'sorry', 'nickname']);
const GRIN_INTENTS = new Set(['intro', 'greeting', 'goodmorning', 'goodafternoon', 'goodevening', 'welcome_back', 'react_day_good', 'name_given', 'name_recall',
  'dance', 'sing', 'play', 'fact', 'holidays', 'react_plans', 'react_pet', 'react_hobby', 'dreams', 'fav_animal']);
const GREETS = new Set(['intro', 'greeting', 'goodmorning', 'goodafternoon', 'goodevening', 'welcome_back']);

const FUNNY_IN = /(\b(ha(ha)+h?|hehe+|lol+|lmao+|rofl|hilarious|so funny|you'?re funny|that'?s funny|joking|kidding)\b|😂|🤣|😆)/i;
const KIND_IN = /\b(thank|thanks|thx|ty|sweet|kind|cute|pretty|beautiful|gorgeous|lovely|awesome|amazing|the best|love you|like you|adorable|nice to meet|proud)\b|❤|♥|🥰|😊/i;
const NEWS_IN = /\b(guess what|omg|oh my god|no way|wow|whoa|i won|we won|got the job|got engaged|getting married|pregnant|having a baby|got promoted|got in|i passed|graduated|birthday)\b|!{2,}/i;
const LAUGH_OUT = /\b(ha|haha|hehe)\b/i;
const DELIGHT_OUT = /^(yay|yes|aww+|oh,? hi|hi+|hey|hello|ooh)\b|\b(i love (that|it|this)|so happy|so glad|best news|amazing|yay)\b/i;
const SURPRISE_OUT = /^(whoa|wait|no way|what|oh!|really\?)/i;

/** The mood a line is played with. line = the voice line, mood = the mood the brain already chose (soft while the visitor is
 *  sad), S = the brain's state (heard: what the visitor just wrote, lastFeel: the mood of her previous line). */
export function feelLine(line, mood, S = {}) {
  const heard = String(S.heard || ''), was = S.lastFeel || 'smile';
  let feel = mood;
  if (S.mood === 'sad') feel = mood;                 // the visitor is having a hard time: no grins or laughs, the brain's soft stays
  else if (mood === 'smile') {
    const i = line.intent || '', text = line.text || '';
    if (LAUGH_INTENTS.has(i) || LAUGH_OUT.test(text) || FUNNY_IN.test(heard)) feel = 'laugh';
    else if (SURPRISE_INTENTS.has(i) || SURPRISE_OUT.test(text) || (NEWS_IN.test(heard) && /!/.test(text))) feel = 'surprise';
    else if (WARM_INTENTS.has(i) || KIND_IN.test(heard)) feel = 'warm';
    else if (GRIN_INTENTS.has(i) || DELIGHT_OUT.test(text)) feel = 'grin';
    // no constant grinning: a plain fun line right after a big one stays her plain smile (greetings always beam)
    if (feel === 'grin' && (was === 'grin' || was === 'laugh') && !GREETS.has(i)) feel = 'smile';
  } else if (mood === 'brow' && (FUNNY_IN.test(heard) || NEWS_IN.test(heard)) && /!/.test(line.text || '')) feel = 'surprise';
  S.lastFeel = feel;
  return feel;
}
