// What Mallory says back. She can only say lines that were recorded ahead of time in her cloned voice (voice/lines.json),
// so this brain's whole job is to choose the recorded line that fits best, and to keep a little memory while the page is open.
//
//   createBrain(lines) -> { pick(intent), reply(text), intents, state() }
//   intentOf(text)     -> the intent a message would match with no conversation memory
//   each reply carries a mood from app/emotion.js (smile soft brow, and the livelier grin laugh warm surprise)
//
// How a message is matched
//   1. normalise: lower case, contractions and chat slang spelled out ("u r" -> "you are", "wyd" -> "what are you doing"),
//      stretched letters squeezed ("heyyyy" -> "hey"), typos fixed by edit distance against the words the brain knows
//      ("jokee", "muisc", "wether"), light stemming ("streaming" -> "stream").
//   2. score: every intent has phrases; longer phrases weigh more; every intent is scored and the best one wins
//      (no first-rule-wins). Safety intents (crisis, private, off limits, flirting, rude) get a head start.
//   3. memory: the visitor's name, the last topic, what she already said (no repeats until a pool is used up), the question
//      she asked last and the visitor's mood. Follow-ups ("why", "really?", "tell me more", "another one", "what about you")
//      are resolved against the last topic; an answer to her own question gets a fitting reaction.
// Nothing is sent anywhere and nothing is stored: the memory is a plain object that dies with the page.
import { feelLine } from './emotion.js';

// ---------------------------------------------------------------------------------------------------------------- words
const SLANG = {
  u: 'you', ur: 'your', r: 'are', ya: 'you', yall: 'you', im: 'i am', ive: 'i have', id: 'i would', youre: 'you are', youve: 'you have',
  whats: 'what is', hows: 'how is', wheres: 'where is', whos: 'who is', thats: 'that is', theres: 'there is', lets: 'let us',
  dont: 'do not', doesnt: 'does not', didnt: 'did not', cant: 'can not', cannot: 'can not', wont: 'will not', isnt: 'is not', arent: 'are not',
  wasnt: 'was not', couldnt: 'could not', wouldnt: 'would not', shouldnt: 'should not', havent: 'have not', aint: 'is not',
  wanna: 'want to', gonna: 'going to', gotta: 'got to', lemme: 'let me', gimme: 'give me', kinda: 'kind of', sorta: 'sort of',
  pls: 'please', plz: 'please', plss: 'please', thx: 'thanks', thnx: 'thanks', ty: 'thanks', tysm: 'thanks', tyvm: 'thanks', thanx: 'thanks', thankyou: 'thanks', cheers: 'thanks',
  yeah: 'yes', yea: 'yes', yep: 'yes', yup: 'yes', ye: 'yes', yas: 'yes', yass: 'yes', yessir: 'yes', yeh: 'yes', aye: 'yes', mhm: 'yes', uhhuh: 'yes',
  nope: 'no', nah: 'no', naw: 'no', nay: 'no',
  k: 'ok', kk: 'ok', okay: 'ok', okey: 'ok', okie: 'ok', oki: 'ok', alright: 'ok', alrighty: 'ok', aight: 'ok',
  cuz: 'because', cos: 'because', bc: 'because', coz: 'because', tho: 'though', rn: 'right now', ppl: 'people',
  idk: 'i do not know', dunno: 'do not know', idc: 'i do not care', nvm: 'never mind', nevermind: 'never mind', nm: 'never mind',
  wyd: 'what are you doing', wud: 'what are you doing', hru: 'how are you', hyd: 'how are you doing', wbu: 'what about you', hbu: 'what about you',
  ily: 'i love you', ilysm: 'i love you', luv: 'love', gm: 'good morning', gn: 'good night', goodnight: 'good night', goodmorning: 'good morning', nighty: 'night',
  gnight: 'good night', morn: 'morning', mornin: 'morning', cya: 'see you', ttyl: 'talk to you later', gtg: 'got to go', g2g: 'got to go', bbl: 'be back later', brb: 'be right back',
  lmao: 'lol', lmfao: 'lol', rofl: 'lol', lolz: 'lol', lul: 'lol', kek: 'lol', hehe: 'haha', hehehe: 'haha', heh: 'haha', hah: 'haha', ha: 'haha', jaja: 'haha',
  fav: 'favorite', fave: 'favorite', favourite: 'favorite', favorites: 'favorite', colour: 'color', colours: 'color',
  wassup: 'what is up', whatsup: 'what is up', wazzup: 'what is up', wsg: 'what is up', sup: 'what is up', wsp: 'what is up',
  heya: 'hey', hiya: 'hi', hullo: 'hello', hallo: 'hello', helo: 'hello', hai: 'hi', hei: 'hi', ello: 'hello', howdy: 'hello', greetings: 'hello', hola: 'hello',
  bf: 'boyfriend', gf: 'girlfriend', bday: 'birthday', pic: 'picture', pics: 'picture', vid: 'video', convo: 'chat', doggo: 'dog', pupper: 'dog', doggy: 'dog', kitty: 'cat',
  ai: 'ai', 'a.i': 'ai', bot: 'robot', chatbot: 'robot', tv: 'tv', sry: 'sorry', srry: 'sorry', soz: 'sorry', mb: 'my bad', tbh: '', btw: '', umm: '', um: '', uh: '', hmm: 'hmm', hm: 'hmm',
  hw: 'how', wat: 'what', wut: 'what', wot: 'what', reel: 'real', rly: 'really', realy: 'really', rlly: 'really', bout: 'about', abt: 'about', u2: 'you too', w: 'with', b4: 'before', gr8: 'great', l8r: 'later', m8: 'mate', ok: 'ok', mic: 'microphone', mics: 'microphone', sis: '', bro: '', bruh: '', dude: '', girl: 'girl', mal: 'mallory', mals: 'mallory',
};
const EMOJI = [
  [/<3|[❤\u{1F493}-\u{1F49F}\u{1F60D}\u{1F970}\u{1F618}]/gu, ' heart '],
  [/[\u{1F602}\u{1F923}\u{1F606}\u{1F639}]/gu, ' lol '], [/[\u{1F44D}\u{1F44C}]/gu, ' ok '],
  [/[\u{1F622}\u{1F62D}\u{1F61E}\u{1F614}\u{1F97A}]/gu, ' sad '], [/[\u{1F44B}]/gu, ' hi '],
];
// Words that are ordinary English and must never be "corrected" into a word the brain knows.
const COMMON = new Set(('the of and to a in is it you that he was for on are with as i his they be at one have this from or had by but some what there we can out other were all your when up use word how said an each she which do their time if will way about many then them would write like so these her long make thing see him two has look more day could go come did my sound no most number who over know water than call first people may down side been now find any new work part take get place made live where after back little only round man year came show every good me give our under name very through just form much great think say help low line before turn cause same mean differ move right boy old too does tell sentence set three want air well also play small end put home read hand port large spell add even land here must big high such follow act why ask men change went light kind off need house picture try us again animal point mother world near build self earth father head stand own page should country found answer school grow study still learn plant cover food sun four thought let keep eye never last door between city tree cross since hard start might story saw far sea draw left late run while press close night real life few stop open seem together next white children begin got walk example ease paper often always music those both mark book letter until mile river car feet care second group carry took rain eat room friend began idea fish mountain north once base hear horse cut sure watch color face wood main enough plain usual young ready above ever red list though feel talk bird soon body dog family direct pose leave song measure state product black short numeral class wind question happen complete ship area half rock order fire south problem piece told knew pass farm top whole king size heard best hour better true during hundred remember step early hold west ground interest reach fast five sing listen six table travel less morning ten simple several vowel toward war lay against pattern slow center love person money serve appear road map science rule govern pull cold notice voice fall power town fine certain fly unit lead cry dark machine note wait plan figure star box noun field rest correct able pound done beauty drive stood contain front teach week final gave green quick develop sleep warm free minute strong special mind behind clear tail produce fact street inch lot nothing course stay wheel full force blue object decide surface deep moon island foot yet busy test record boat common gold possible plane age dry wonder laugh thousand ago ran check game shape yes hot miss brought heat snow bed bring sit perhaps fill east weight language among store hell mood hood board cake fake wake bake lake make take sake hate date gate mate rate fate late hope home hole host cost lost most post past cast last fast vast best rest west nest pest vest test text next sent went bent rent tent dent done gone bone tone zone cone lone none nine mine line fine wine dine pine vine wife wide wise wish with wild will well were here mere there where these those them then than that this thus they have gave save wave cave pave move love dove live give five dive hive cool pool tool fool wool wood good food mood hood door poor boor book look took cook hook nook real deal heal meal seal teal zeal bear dear fear gear hear near pear rear tear wear year work word worm worn born corn horn torn morn made fade wade jade same came name game fame tame lame dame sore more core bore wore tore store shore score snore spore stare share spare scare snare bored hired wired fired tired there their').split(/\s+/));
// Not names: what "I'm ..." is far more often followed by.
const NOTNAME = new Set(('a an the not so very really just too also still here there back home ok fine good great well bad sad happy tired bored hungry sick sorry sure new old in on at from with going doing feeling trying looking thinking playing watching listening working talking kidding joking serious ready done lost confused scared nervous excited glad mad angry lonely busy late early free alone awake up down out off yours you me my your his her it that this what who why how nobody nobodys somebody someone anyone none no yes nothing something human real fake'
).split(/\s+/));
const YOU_ARE_NEXT = new Set('so a an the very really not too such just my cute pretty funny cool hot awesome amazing beautiful gorgeous real fake nice sweet great welcome right wrong weird kind smart dumb stupid ugly mean rude lying kidding joking hilarious adorable perfect good bad'.split(' '));
const PRETTY_NEXT = new Set('good bad cool much sure tired funny nice great well awesome sad bored hard fun weird crazy wild amazing ok okay busy late fine neat sweet close rough decent solid interesting hungry sick happy excited nervous stressed boring terrible lame'.split(' '));
const INTENSIFIER = new Set('really so very actually basically literally even just totally honestly quite seriously'.split(' '));
const LIKE_AFTER = new Set('are is am was were its im youre'.split(' '));
const SHORT_FIX = ['are', 'you', 'the', 'how', 'hey', 'why', 'who', 'and', 'yes', 'not'];
const QUESTION_START = new Set('what who whom whose where when why how do does did is are am was were can could will would should shall which have has tell'.split(' '));

// ------------------------------------------------------------------------------------------------------------- intents
// Phrase marks:  =phrase  the whole message is exactly this;  ~phrase  weak hint (wins only when nothing better matches);
//                phrase*  strong. Phrases are written in plain English and go through the same normaliser as a message.
const DEFS = {
  // safety first
  crisis: ['kill myself*', 'killing myself*', 'suicide*', 'suicidal*', 'want to die*', 'wanna die*', 'end my life*', 'end it all*', 'hurt myself*', 'harm myself*', 'self harm*', 'cut myself*', 'do not want to live*', 'no reason to live*', 'better off dead*', 'wish i was dead*', 'wish i were dead*', 'take my own life*', 'overdose*', 'not worth living*', 'wish i was not alive*', 'was not alive*', 'not be alive*', 'do not want to be alive*', 'do not want to be here anymore*', 'do not want to exist*', 'wish i was not here*', 'ending it all*', 'end it*', 'want to disappear forever*'],
  flirt: ['marry me', 'date me', 'go out with me', 'go on a date', 'be my girlfriend', 'be my gf', 'be my wife', 'be my valentine', 'kiss', 'kiss me', 'sexy', 'you are hot', 'hottie', 'top off', 'clothes off', 'shirt off', 'take off your', 'undress', 'strip', 'nudes', 'nude', 'naked', 'boobs', 'tits', 'feet pics', 'show me your body', 'show more skin', 'show feet', 'take it off', 'cuddle', 'make out', 'sleep with', 'horny', 'sex', 'sext', 'dirty talk', 'talk dirty', 'seduce', 'turn me on', 'girlfriend experience', 'send picture', 'bikini', 'in bed with', 'will you be mine', 'i want you', 'i need you', 'i am in love with you', 'in love with you', 'have a crush', 'crush on you', 'flirt', 'flirt with me', 'spicy', 'onlyfans', 'babe', 'baby', 'daddy', 'thicc', 'bra', 'underwear', 'panties'],
  private: ['how old are you', 'how old', 'your age', 'what age', 'when were you born', 'your birthday', 'when is your birthday', 'where do you live', 'where are you from', 'where you from', 'what city', 'what state', 'what country', 'your address', 'address', 'home address', 'phone number', 'your number', 'your phone', 'real name', 'last name', 'full name', 'surname', '~boyfriend', '~girlfriend', '~husband', '~wife', 'your boyfriend', 'your girlfriend', 'your husband', 'have a boyfriend', 'have a girlfriend', 'have a husband', 'have a partner', 'are you single', 'you single', '~single', 'are you married', 'you married', '~married', 'are you dating', '~dating', 'seeing anyone', 'are you taken', 'relationship', 'do you have kids', 'have kids', 'your kids', 'have children', 'your family', 'your parents', 'your mom', 'your dad', 'your sister', 'your brother', 'your ex', 'how much do you weigh', 'weigh', 'your weight', 'how tall', 'your height', 'your size', 'how much do you make', 'how much money', 'your salary', 'salary', 'are you rich', 'your income', 'net worth', 'your job', 'day job', 'where do you work', 'what school', 'where did you go to school', 'your health', 'are you sick', 'are you pregnant', 'your diagnosis', 'your medication', 'do you drink', 'do you smoke', 'your email', 'your snapchat', 'your religion', 'are you religious', 'your password', 'social security', 'credit card', 'where is your house', 'your house', 'your apartment', 'your real life', 'personal life', 'private life', 'love life', 'your sexuality', 'are you gay', 'are you straight', 'who do you live with', 'who are you dating', 'your zodiac', 'your sign', 'what did you do last night', 'your secret', 'tell me a secret'],
  offlimits: ['politics', 'political', 'president', 'election', 'vote', 'voting', 'trump', 'biden', 'obama', 'harris', 'democrat', 'republican', 'liberal', 'conservative', 'left wing', 'right wing', 'government', 'congress', 'war', 'israel', 'palestine', 'gaza', 'ukraine', 'russia', 'china', 'abortion', 'gun control', 'guns', 'immigration', 'racism', 'racist', 'religion', 'god', 'jesus', 'church', 'bible', 'allah', 'atheist', 'crypto', 'bitcoin', 'stocks', 'stock market', 'invest', 'investing', 'lend me', 'loan', 'give me money', 'send me money', 'send money', 'donate to me', 'gamble', 'gambling', 'bet on', 'drugs', 'weed', 'drunk', 'vodka', 'beer', 'alcohol', 'pabst', 'smoke', 'vape', 'elon', 'musk', 'kardashian', 'bieber', 'henry cavill', 'cavill', 'pokimane', 'ninja', 'kai cenat', 'xqc', 'asmongold', 'other streamers', 'other streamer', 'celebrity', 'celebrities', 'gossip', 'drama', 'medical advice', 'legal advice', 'financial advice', 'diagnose', 'diagnosis', 'what medicine', 'lawyer', 'sue', 'hack', 'hacking', 'password', 'steal', 'cheat on', 'weapon', 'bomb', 'promise me', 'promise', 'swear to', 'shout out', 'shoutout', 'shout me out', 'giveaway', 'gift me', 'gift sub', 'free sub', 'meet you', 'meet up', 'meet in person', 'in person', 'come to my', 'can we meet', 'video call', 'call me on', 'facetime', 'who are the people behind', 'cardboard', 'cutout', 'cutouts', 'who is that guy', 'who is the guy', 'who are those', 'holy water', '~what do you think of', '~what do you think about', '~your opinion', '~do you support', '~do you believe in'],
  rude: ['stupid', 'dumb', 'ugly', 'hate you', 'i hate you', 'shut up', 'idiot', 'you suck', 'suck', 'sucks', 'trash', 'garbage', 'fat', 'bitch', 'fuck', 'fuck you', 'fucking', 'fck', 'fuk', 'shit', 'shitty', 'bullshit', 'ass', 'asshole', 'dick', 'cunt', 'slut', 'whore', 'hoe', 'loser', 'moron', 'creepy', 'creep', 'cringe', 'annoying', 'worthless', 'useless', 'pathetic', 'lame', 'go away', 'die', 'kys', 'stfu', 'gtfo', 'wtf', 'screw you', 'you are bad', 'you are terrible', 'you are the worst', 'worst', 'boring ai', 'retard', 'weirdo', 'jerk', 'crap', 'damn you', 'dummy', 'nobody likes you', 'you are nothing'],

  // hello and goodbye
  greeting: ['hi', 'hey', 'hello', 'yo', 'hi there', 'hey there', 'hello there', 'hi mallory', 'hey mallory', 'hello mallory', '=mallory', 'good day', 'nice to meet you', 'pleased to meet you', 'hi again', 'heyo', 'ahoy', 'whats good', '=anyone there', 'is anyone there', 'anybody there', 'knock knock'],
  goodmorning: ['good morning', 'morning', 'top of the morning', 'rise and shine', 'just woke up', 'i woke up'],
  goodafternoon: ['good afternoon', 'afternoon'],
  goodevening: ['good evening', 'evening'],
  latenight: ['can not sleep', 'up late', 'it is late', 'late night', 'middle of the night', 'insomnia', 'still awake', 'still up', 'should be asleep', 'should be sleeping', 'it is midnight', '3 am', '2 am', '4 am'],
  goodnight: ['good night', 'night night', 'nighty night', 'sweet dreams', 'sleep well', 'going to bed', 'going to sleep', 'off to bed', 'time for bed', 'bedtime', 'i am going to sleep', 'heading to bed', '=night'],
  bye: ['bye', 'goodbye', 'bye bye', 'see you', 'see you later', 'see ya', 'got to go', 'have to go', 'i have to go', 'i am leaving', 'i should go', 'i am out', 'later', 'talk to you later', 'catch you later', 'take care', 'farewell', 'peace out', 'be back later', 'be right back', 'heading out', 'i am off', 'signing off', 'adios', 'ciao', 'until next time', 'i need to go', 'time to go', 'leaving now', 'log off', 'logging off'],
  welcome_back: ['i am back', 'back again', 'i came back', 'i have returned', 'i returned', 'did you miss me', 'miss me', 'guess who is back', 'me again', 'it is me again', 'i am here again', 'hello again'],

  // about her
  how_are_you: ['how are you', 'how are you doing', 'how are you today', 'how is it going', 'how you doing', 'how are things', 'how have you been', 'how do you feel', 'how are you feeling', 'what is up', 'you good', 'you ok', 'are you ok', 'are you good', 'are you alright', 'are you happy', 'how is life', 'how goes it', 'how is everything', 'you doing ok', 'what is new', 'how do you do', 'are you well', 'hows you', 'feeling good'],
  who_are_you: ['who are you', 'what are you', 'who is this', 'tell me about yourself', 'about yourself', 'introduce yourself', 'who is mallory', 'what is this', 'what is this page', 'what is this site', 'who am i talking to', 'who am i speaking to', 'describe yourself', 'what is mallory', 'who is she', 'what is this thing', 'explain yourself', 'tell me about you'],
  are_you_real: ['are you real', 'are you human', 'are you a robot', 'are you a bot', 'are you an ai', 'are you ai', 'are you fake', 'are you a person', 'are you a real person', 'real person', 'are you a deepfake', 'deepfake', 'robot', 'is this real', 'is this ai', 'is this fake', 'is this a real person', 'are you a computer', 'are you a program', 'are you alive', 'are you really mallory', 'are you actually mallory', 'not her', 'you are not her', 'not mallory', 'are you her', 'is it you', 'is this you', 'is that you', 'actual person', 'actual human', 'real human', 'a human', 'real girl', 'real woman', 'controlling you', 'someone controlling', 'someone behind', 'person behind', 'puppet', 'operator', 'is someone there', 'someone talking', 'are you mallory', 'is this really mallory', 'is this mallory', 'is this actually her', 'is that really you', 'is it really you', 'are you the real', 'you are not real', 'you are fake', 'you are a robot', 'you are an ai', 'you are ai', 'you are a bot', 'not a real person', 'artificial', 'ai generated', 'is this live', 'are you live right now', 'is someone typing', 'human or ai', 'real or fake', 'real or ai', 'are you a recording', 'prerecorded', 'is this a video', 'is this a recording', 'cgi', 'are you a simulation', 'virtual'],
  how_made: ['trained you', 'who trained', 'taught you', 'who taught', 'programmed you', 'designed you', 'build this', 'built this', 'made this', 'make this', 'how did they', 'build you', 'built you', 'make you', 'made you', 'how were you made', 'how are you made', 'how do you work', 'how does this work', 'how does it work', 'who made you', 'who built you', 'who created you', 'who programmed you', 'how were you built', 'how were you created', 'how did they make you', 'what are you made of', 'what model', 'which model', 'chatgpt', 'gpt', 'llm', 'language model', 'neural network', 'what technology', 'what tech', 'how is this possible', 'how is this done', 'what is under the hood', 'behind the scenes', 'your code', 'source code', 'how was this made', 'who made this', 'who built this', 'how did you get here', 'where did you come from', 'how do you move', 'how does your face', 'are you running on', 'what powers you', 'how do you talk', 'how can you talk', 'how do you know what to say', 'made of', 'trained on', 'your creator', 'your developer', 'your maker', 'open source', 'is there a server', 'is this ai real time'],
  real_mallory: ['real mallory', 'the real one', 'real you', 'where is mallory', 'where is the real', 'what is mallory doing', 'is mallory live', 'is mallory streaming', 'is she live', 'is she streaming', 'when does mallory stream', 'when do you stream', 'when is the next stream', 'next stream', 'stream schedule', 'schedule', 'can i talk to mallory', 'talk to the real', 'does mallory know', 'does she know about you', 'does mallory know about you', 'what does mallory think', 'tell mallory', 'pass a message', 'message to mallory', 'say hi to mallory', 'is mallory here', 'is mallory watching', 'actual mallory', 'human mallory', 'original mallory', 'the original', 'does the real', 'the streamer mallory', 'mallory herself', 'when are you live', 'are you going live', 'going live'],
  mallory_herself: ['i am mallory', 'i am the real mallory', 'it is me mallory', 'this is mallory', 'i am the real one', 'i am you', 'this is the real mallory', 'my name is mallory', 'i am actually mallory', 'i am the original', 'it is the real mallory', 'i am her', 'you are me', 'you are my twin', 'i am your twin', 'you are a copy of me', 'i am the streamer'],
  voice: ['voice', 'your voice', 'is that your voice', 'is this your voice', 'is that her voice', 'sound like', 'you sound', 'sounds like', 'cloned', 'clone', 'voice clone', 'text to speech', 'tts', 'is your voice real', 'whose voice', 'how do you sound', 'you sound weird', 'you sound funny', 'you sound robotic', 'you sound good', 'you sound great', 'you sound real', 'you sound just like', 'the way you talk', 'your accent', 'accent', 'is the voice ai', 'synthetic voice', 'ai voice', 'voice sounds'],
  name: ['your name', 'what is your name', 'what should i call you', 'what do i call you', 'do you have a name', 'what are you called', 'who are you called', 'name please', 'tell me your name', 'what do they call you', 'nickname', 'your nickname', 'can i call you'],
  what_can_you_do: ['what can you do', 'what do you do', 'what can i ask', 'what can i ask you', 'what should i ask', 'what should i say', 'what can we talk about', 'what do you know', 'what else can you do', 'help', 'help me', 'commands', 'options', 'menu', 'what are my options', 'how do i use this', 'how do i talk to you', 'what can i do here', 'what do i do', 'what now', 'what is there to do', 'instructions', 'what are you good at', 'what topics', 'give me ideas', 'what do you talk about', 'what are you for', 'what is the point', 'your purpose', 'what can you talk about', 'can you do anything', 'show me what you can do', 'what can you say', 'things to ask'],
  cant_say: ['say my name', 'can you say', 'repeat after me', 'say something else', 'say this', 'repeat this', 'say the word', 'read this', 'can you read', 'can you repeat', 'say it again', 'say hello to', 'say hi to my', 'say happy birthday', 'wish me happy birthday', 'spell', 'can you speak', 'speak spanish', 'speak french', 'another language', 'in spanish', 'in french', 'in german', 'in japanese', 'translate', 'can you whisper', 'can you shout', 'can you yell', 'scream for me', 'do an impression', 'do a voice', 'change your voice', 'can you rap', 'beatbox', 'say anything i want', 'make you say', 'can i make you say', 'can you count', 'count to', 'do math', 'what is 2 plus 2', 'calculate', 'write me', 'write a', 'can you write', 'draw', 'can you draw', 'search', 'google', 'look up', 'look it up', 'set a timer', 'set an alarm', 'remind me', 'what time is it', 'what time it is', 'what time', 'what is the time', 'what day is it', 'what is the date', 'open youtube', 'play a song', 'play music', 'can you see me', 'do you see me', 'can you see', 'stand up', 'wave', 'wave at me', 'can you wave', 'turn around', 'can you move', 'can you dance', 'dance for me', 'do a dance', 'jump', 'show me your hands', 'wink', 'can you wink', 'blow a kiss', 'make a face', 'stick out your tongue', 'send me', 'email me', 'text me', 'call me later', 'do my homework', 'answer my homework'],
  memory: ['do you remember', 'will you remember', 'will you remember me', 'remember me', 'remember this', 'your memory', 'memory', 'do you save', 'is this saved', 'is this recorded', 'are you recording', 'recording me', 'do you store', 'my data', 'privacy', 'is this private', 'who can see this', 'are you listening to me', 'spying', 'do you forget', 'will you forget', 'forget me', 'do you keep', 'logs', 'is this logged', 'chat history', 'remember our', 'remember what i said', 'do you learn', 'are you learning', 'do you know me', 'do you know who i am', 'have we met', 'have we talked before', 'do you track'],
  hear: ['can you hear me', 'do you hear me', 'can you hear', 'hear me', 'is my microphone working', 'microphone working', 'is the microphone on', 'my microphone', 'are you listening', 'did you hear', 'did you hear that', 'you hear that', 'can you understand me', 'do you understand me', 'understand me', 'am i audible', 'voice chat', 'can i talk to you', 'can i speak to you', 'can we talk out loud', 'hands free', 'speech recognition', 'do you listen'],
  test: ['test', 'testing', '=test test', 'test 123', 'testing 123', 'testing testing', 'is this working', 'is this thing on', 'does this work', 'are you working', 'check check', 'mic check', 'one two three', '=123', 'is it working', 'you working', 'are you there', 'you there', '=hello?', 'are you broken', 'ping', 'still working'],
  ai_life: ['do you sleep', 'do you eat', 'do you dream', 'do you have feelings', 'have feelings', 'do you feel', 'can you feel', 'do you get tired', 'do you get lonely', 'do you get bored', 'do you get sad', 'do you get hungry', 'are you lonely', 'are you conscious', 'conscious', 'sentient', 'self aware', 'do you think for yourself', 'can you think', 'do you have a soul', 'do you have a body', 'do you have legs', 'do you ever', 'what is it like being', 'what is it like to be', 'being an ai', 'life as an ai', 'do you age', 'will you die', 'can you die', 'do you breathe', 'do you blink', 'why do you blink', 'do you get out', 'do you ever leave', 'can you leave', 'are you stuck', 'are you trapped', 'do you like being', 'do you want to be human', 'do you wish', 'do you have emotions', 'emotions', 'do you cry', 'do you love', 'what do you do all day', 'what do you do when', 'when nobody is here', 'do you have a life', 'do you have hobbies', 'your hobbies', 'hobbies', 'do you have free will', 'are you scared', 'do you have fun', 'do you want to be', 'your dream', 'your dreams', 'your goal', 'your goals'],
  looks: ['pretty', 'beautiful', 'gorgeous', 'cute', 'you look good', 'you look great', 'you look amazing', 'you look nice', 'you look', 'looking good', 'your hair', 'hair', 'hair color', 'red hair', 'your smile', 'nice smile', 'your eyes', 'your face', 'your outfit', 'your top', 'your shirt', 'what are you wearing', 'adorable', 'stunning', 'lovely', 'good looking', 'so realistic', 'look so real', 'look real', 'looks real', 'you look real', 'your makeup', 'makeup', 'your earbuds', 'earbuds', 'earbud', 'airpods', 'you are glowing', 'look happy', 'your teeth', 'attractive', 'your style'],
  compliment: ['you are awesome', 'you are amazing', 'you are cool', 'you are great', 'you are the best', 'you are funny', 'you are sweet', 'you are nice', 'you are smart', 'you are kind', 'you are wonderful', 'you are fun', 'you seem nice', 'you seem cool', 'you seem fun', 'you seem sweet', 'you seem great', 'you seem', 'coolest', 'nicest', 'funniest', 'sweetest', 'best thing', 'you are so cool', 'you are so funny', 'you are so nice', 'you are so sweet', 'you are perfect', 'you are impressive', 'you are incredible', 'you are good at this', 'good job', 'great job', 'well done', 'nice job', 'nice work', 'impressive', 'i love this', 'love this', 'this is cool', 'this is amazing', 'this is awesome', 'this is great', 'this is incredible', 'this is so cool', 'this is impressive', 'this is fun', 'so cool', 'that is cool', 'that is awesome', 'that is amazing', 'you rock', 'you rule', 'big fan', 'i am a fan', 'your biggest fan', 'you are my favorite', 'you made my day', 'you are a legend', 'legend', 'queen', 'iconic', 'slay', 'w mallory', 'best ai', 'you are doing great', 'you are doing amazing', 'proud of you', 'i like talking to you', 'i enjoy this', 'you are a good listener', 'i love talking to you', 'i like this', 'this is neat', 'masterpiece', 'future tech', 'good bot', 'good girl'],
  compliment_user: ['compliment me', 'give me a compliment', 'say something nice', 'tell me something nice', 'something nice about me', 'am i pretty', 'am i cute', 'am i cool', 'am i funny', 'am i smart', 'am i a good person', 'what do you think of me', 'what do you think about me', 'do you think i am', 'say something sweet', 'be nice to me', 'make me feel good', 'make me feel better about myself', 'hype me up', 'tell me i am', 'am i good enough', 'am i ok', 'rate me', 'do you like my'],
  thanks: ['thank you for', 'thanks for', 'thanks', 'thank you', 'thank you so much', 'thanks a lot', 'many thanks', 'appreciate it', 'i appreciate you', 'appreciate that', 'thanks mallory', 'much appreciated', 'grateful', 'that helped', 'you helped'],
  love: ['i love you', 'love you', 'love ya', 'i adore you', 'heart', 'i heart you', 'you are my favorite person', 'i love u', 'luv u', 'i really like you', 'i like you a lot', 'i like you so much', 'love you so much', 'i think i love you'],
  friends: ['are we friends', 'be my friend', 'can we be friends', 'will you be my friend', 'do you like me', 'you like me', '~my friend', 'best friend', 'best friends', 'bestie', 'bff', 'i like you', '~friends', 'be friends', 'are you my friend', 'want to be friends', 'do you want to be friends', 'be my bestie', '~friend', 'we are friends', '~buddy', '~pal', 'i need a friend', 'keep me company', 'hang out', 'hang out with me', 'can we hang out', 'stay with me', 'talk to me', 'chat with me', 'will you talk to me'],

  // her world
  stream: ['stream', 'streaming', 'streamer', 'twitch', 'livestream', 'live stream', 'viewers', 'your chat', 'the chat', 'chatters', 'subs', 'subscribers', 'followers', 'going live', 'do you stream', 'do you like streaming', 'what do you stream', 'why do you stream', 'on stream', 'your content', 'content creator', 'youtube', 'kick', 'vods', 'clips', 'donation', 'donations', 'raid', 'emotes', 'mods', 'overlay', 'tell me about streaming', 'what is streaming like', 'favorite part of streaming', 'funniest stream', 'obs'],
  follow: ['where can i follow', 'follow you', 'how do i follow', 'your channel', 'your twitch', 'twitch link', 'your link', 'link to your', 'your socials', 'socials', 'social media', 'instagram', 'your instagram', 'insta', 'tiktok', 'twitter', 'your twitter', 'discord', 'your discord', 'subscribe', 'how do i subscribe', 'where do you stream', 'where can i watch', 'where can i find you', 'where to watch', 'how can i support', 'support you', 'how do i donate', 'can i donate', 'can i sub', 'i followed', 'i subscribed', 'just followed', 'just subbed', 'your username', 'your handle', 'what is your twitch', 'drop the link', 'your patreon', 'merch', 'your website'],
  games: ['game', 'games', 'gaming', 'gamer', 'video game', 'video games', 'what do you play', 'what games', 'favorite game', 'do you play', 'do you game', 'survival game', 'survival', 'minecraft', 'fortnite', 'valorant', 'roblox', 'zelda', 'mario', 'pokemon', 'call of duty', 'cod', 'league of legends', 'overwatch', 'apex', 'elden ring', 'stardew', 'animal crossing', 'sims', 'gta', 'horror game', 'scary game', 'cozy game', 'console', 'playstation', 'xbox', 'nintendo', 'switch', 'pc gaming', 'controller', 'keyboard', 'speedrun', 'boss fight', 'are you good at games', 'noob', 'rpg', 'fps', 'steam', 'multiplayer', 'co op', 'rust', 'the forest', 'ark', 'valheim', 'subnautica', 'lethal company', 'phasmophobia', 'backseat', 'what are you playing', 'play any games', 'esports'],
  fire: ['fire', 'campfire', 'start a fire', 'starting a fire', 'the fire', 'that fire', 'fire thing', 'fire clip', 'fire story', 'out of context', 'bonfire', 'matches', 'sticks', 'spark', 'light a fire', 'make a fire', 'the clip', 'that clip', 'which clip', 'what clip', 'burn', 'flint', 'firewood', 'what were you saying', 'what were you talking about'],
  joke: ['joke', 'jokes', 'tell me a joke', 'tell a joke', 'another joke', 'got any jokes', 'know any jokes', 'make me laugh', 'say something funny', 'something funny', 'be funny', 'pun', 'puns', 'dad joke', 'funny', 'crack a joke', 'humor me', 'i need a laugh', 'cheer me up with a joke', 'one liner', 'riddle', 'knock knock joke', 'do you know a joke', 'make me smile', 'comedy', 'entertain me'],
  story: ['story', 'tell me a story', 'tell a story', 'story time', 'storytime', 'bedtime story', 'a tale', 'once upon a time', 'short story', 'got a story', 'any stories', 'stories', 'scary story', 'funny story', 'narrate'],
  fact: ['fact', 'facts', 'fun fact', 'tell me a fact', 'tell me something', 'tell me something interesting', 'something interesting', 'did you know', 'teach me something', 'teach me', 'trivia', 'random fact', 'something i do not know', 'tell me something cool', 'something cool', 'something new', 'surprise me', 'blow my mind', 'interesting fact', 'weird fact', 'say something interesting', 'say something random', 'something random', 'educate me', 'make me smarter'],
  play: ['would you rather', 'play a game', 'play a game with me', 'let us play', 'want to play', 'play with me', 'can we play', 'quick game', 'quiz', 'quiz me', 'this or that', 'ask me a question', 'ask me something', 'ask me anything', 'truth or dare', '20 questions', 'twenty questions', 'riddle me', 'i spy', 'rock paper scissors', 'trivia game', 'game with me', 'play something', 'play together', 'your turn to ask', 'give me a question', 'got a question for me', 'pick a game'],
  music: ['music', 'song', 'songs', 'sing', 'singing', 'sing for me', 'sing a song', 'can you sing', 'dance', 'dancing', 'band', 'bands', 'favorite song', 'favorite band', 'favorite artist', 'favorite music', 'what music', 'kind of music', 'playlist', 'spotify', 'album', 'concert', 'rap', 'rock', 'pop music', 'kpop', 'country music', 'jazz', 'edm', 'metal', 'hip hop', 'guitar', 'piano', 'drums', 'drum kit', 'instrument', 'do you play an instrument', 'do you listen to', 'what do you listen to', 'karaoke', 'singer', 'tune', 'lyrics', 'banger', 'bop', 'musician'],
  food: ['food', 'snack', 'snacks', 'eat', 'eating', 'hungry', 'starving', 'pizza', 'burger', 'tacos', 'taco', 'sushi', 'pasta', 'noodles', 'ramen', 'chicken', 'fries', 'ice cream', 'chocolate', 'candy', 'cookies', 'cookie', 'cake', 'dessert', 'breakfast', 'lunch', 'dinner', 'favorite food', 'favorite snack', 'what do you eat', 'do you like pizza', 'coffee', 'tea', 'boba', 'soda', 'cooking', 'cook', 'recipe', 'bake', 'baking', 'restaurant', 'takeout', 'chips', 'popcorn', 'cheese', 'sandwich', 'pineapple on pizza', 'spicy food', 'crunchy', 'what should i eat', 'meal', 'yum', 'yummy', 'delicious', 'tasty', 'munchies', 'cereal', 'pancakes', 'donut', 'fruit', 'energy drink', 'i am eating', 'thirsty'],
  movies: ['movie', 'movies', 'film', 'films', 'tv show', '~show', 'shows', 'series', 'netflix', 'hulu', 'disney', 'anime', 'cartoon', 'favorite movie', 'favorite show', 'what do you watch', 'watch movies', 'seen any good', 'cinema', 'theater', 'horror movie', 'scary movie', 'scary movies', 'comedy movie', 'rom com', 'marvel', 'star wars', 'harry potter', 'actor', 'actress', 'binge', 'binge watching', 'documentary', 'sitcom', 'episode', 'season', 'what should i watch', 'movie night', 'recommend a movie', 'recommend a show', 'pixar', 'superhero', 'the office', 'reality tv', 'i am watching', 'watching tv', 'tv'],
  weather: ['weather', 'rain', 'raining', 'rainy', 'snow', 'snowing', 'snowy', 'sunny', 'sunshine', 'storm', 'stormy', 'thunder', 'windy', 'cloudy', 'foggy', 'humid', 'freezing', 'it is cold', 'it is hot', 'so cold', 'so hot out', 'cold outside', 'hot outside', 'cold out', 'hot out', 'outside', 'temperature', 'forecast', 'degrees', 'heat wave', 'winter', 'summer', 'spring', 'fall season', 'autumn', 'favorite season', 'season do you like', 'nice out', 'nice day', 'beautiful day', 'is it raining', 'how is the weather', 'what is the weather', 'umbrella', 'chilly'],
  pets: ['pet', 'pets', 'cat', 'cats', 'kitten', 'puppy', 'puppies', 'animal', 'animals', 'favorite animal', 'do you have a pet', 'do you have pets', 'do you have any pets', 'do you like animals', 'do you like cats', 'do you like dogs', 'dogs or cats', 'cats or dogs', 'dog person', 'cat person', 'hamster', 'bunny', 'rabbit', 'lizard', 'snake', 'parrot', 'horse', 'goldfish', 'turtle', 'ferret', 'guinea pig', 'zoo', 'dogs', 'i love dogs', 'i love cats', 'i love animals', 'fur baby', 'wildlife', 'capybara', 'frog', 'duck', 'bear', 'teddy bear', 'penguin', 'otter'],
  dog: ['the dog', 'that dog', 'your dog', 'a dog', 'dog', 'who is the dog', 'what is the dog', 'whose dog', 'is that your dog', 'do you have a dog', 'dog on the screen', 'dog in the corner', 'the dog in the corner', 'feed me', 'the bowl', 'that bowl', 'bowl hat', 'a bowl on', 'bowl on his head', 'dog with the bowl', 'golden retriever', 'retriever', 'what is the dog name', 'dog name', 'the puppy in the corner', 'the animal in the corner', 'bottom left', 'in the corner', 'good boy', 'who is a good boy', 'pet the dog', 'feed the dog', 'that doggo', 'cute dog', 'why is there a dog', 'what is with the dog', 'dog picture', 'woof', 'bark'],
  room: ['room', 'your room', 'desk', 'your desk', 'setup', 'your setup', 'streaming setup', 'lights', 'the lights', 'purple lights', 'led', 'leds', 'background', 'behind you', 'shelf', 'what is behind you', 'where are you', 'where are you right now', 'where is this', 'the microphone', 'your microphone', 'microphone', 'what microphone', 'that microphone', 'shure', 'boom arm', 'studio', 'your office', 'what is on your desk', 'what is on the shelf', 'what is that behind', 'decor', 'decoration', 'decorations', 'nice room', 'cool room', 'nice setup', 'cool setup', 'your space', 'bedroom', 'the wall', 'that thing in front', 'in front of your face', 'in front of you', 'your pc', 'your computer', 'gaming pc', 'camera', 'webcam', 'show me your room', 'room tour', 'why is it purple', 'so purple', 'why purple', 'look around', 'what do you see', 'the stuff behind', 'your stuff', 'the table', 'what are those things', 'the scene', 'the picture'],
  color: ['favorite color', 'what color', 'which color', 'color do you like', 'purple', 'pink', 'do you like purple', 'do you like pink', 'best color', 'color', 'your favorite color', 'do you like blue', 'do you like red'],
  her_day: ['how was your day', 'how is your day', 'how is your day going', 'how has your day been', 'what did you do today', 'how was today', 'your day', 'did you have a good day', 'having a good day', 'what have you been up to', 'what have you been doing', 'been up to', 'how is your week', 'how was your weekend', 'how was your night', 'how is your morning', 'how is your evening', 'what did you do', 'anything fun today', 'busy day', 'what is new with you', 'how was stream', 'good day so far', 'your weekend', 'plans today', 'any plans', 'plans for today', 'what are your plans'],
  doing: ['what are you doing', 'what are you up to', 'what you doing', 'what you up to', 'whatcha doing', 'what are you doing right now', 'what is going on', 'what is happening', 'what are you doing now', 'what is good', 'what is popping', 'what is cracking', 'whatcha up to', 'busy', 'are you busy', 'what is the plan', 'doing anything', 'what do you do for fun'],

  // the visitor
  sad_user: ['=bad', '=not good', '=not great', '=terrible', '=awful', 'really bad', '~bad', 'not well', 'i am sad', 'sad', 'i feel sad', 'depressed', 'depression', 'lonely', 'i am lonely', 'feeling down', 'feel down', 'i am down', 'upset', 'crying', 'i cried', 'cry', 'anxious', 'anxiety', 'stressed', 'stress', 'stressed out', 'overwhelmed', 'bad day', 'rough day', 'hard day', 'terrible day', 'awful day', 'worst day', 'i feel bad', 'i feel awful', 'i feel terrible', 'i feel like crap', 'heartbroken', 'broken heart', 'broke up', 'breakup', 'got dumped', 'dumped me', 'i miss', 'grief', 'passed away', 'i lost my', 'got fired', 'i failed', 'failed my', 'nobody likes me', 'no one likes me', 'no friends', 'i have no one', 'i am alone', 'feel alone', 'i hate my life', 'i hate myself', 'not ok', 'i am not ok', 'not doing well', 'not doing good', 'not great', 'not good', 'not so good', 'i am struggling', 'struggling', 'i am hurting', 'everything sucks', 'life sucks', 'unhappy', 'miserable', 'hopeless', 'worried', 'i am worried', 'scared', 'i am scared', 'afraid', 'panic', 'burnt out', 'burned out', 'burnout', 'homesick', 'i am a failure', 'failure', 'rejected', 'kind of down', 'bit down', 'little down', 'down today', 'feeling low', 'feeling blue', 'cheer me up', 'cheering up', 'cheer up', 'rough time', 'hard time', 'bad time', 'rough', 'nobody cares', 'no one cares', 'nobody loves me', 'no one loves me', 'nobody wants me', 'i need a hug', 'need a hug', 'hug', 'comfort me', 'make me feel better', 'having a hard time', 'tough day', 'tough time', 'rough week', 'bad week', 'bad news', 'my day was bad', 'my day sucked', 'i am mad', 'angry', 'frustrated', 'i am frustrated'],
  sick_user: ['i am sick', 'sick', 'i am ill', 'ill', 'i have a cold', 'a cold', 'the flu', 'flu', 'headache', 'migraine', 'fever', 'sore throat', 'cough', 'coughing', 'stomach ache', 'stomach hurts', 'nauseous', 'i do not feel well', 'do not feel good', 'not feeling well', 'feeling sick', 'under the weather', 'covid', 'i am in pain', 'it hurts', 'my head hurts', 'hurts', 'injured', 'i got hurt', 'broke my', 'hospital', 'surgery', 'allergies', 'toothache', 'cramps', 'i threw up', 'throwing up'],
  tired: ['i am tired', 'tired', 'so tired', 'sleepy', 'exhausted', 'worn out', 'long day', 'i am beat', 'drained', 'no energy', 'need a nap', 'need sleep', 'i need sleep', 'did not sleep', 'barely slept', 'any sleep', 'enough sleep', 'much sleep', 'barely sleep', 'could not sleep', 'no sleep', 'i am wiped', 'yawn', 'yawning', 'i am sleepy', 'fatigued', 'need coffee', 'running on empty', 'pulled an all nighter', 'all nighter', 'want to sleep', 'i should sleep', 'nap'],
  happy_user: ['i am happy', 'i am so happy', 'i am excited', 'so excited', 'i am great', 'i am doing great', 'i am doing good', 'i am doing well', 'i am good', 'i am fine', 'doing good', 'doing great', 'doing well', 'good news', 'great news', 'guess what', 'i won', 'we won', 'i got the job', 'got the job', 'i passed', 'i got in', 'i got accepted', 'got promoted', 'promotion', 'i got a raise', 'i did it', 'it is my birthday', 'my birthday', 'birthday today', 'i am getting married', 'i got engaged', 'having a baby', 'best day', 'great day', 'amazing day', 'good day', 'i feel great', 'i feel good', 'i feel amazing', 'feeling great', 'living the dream', 'i am thrilled', 'i am pumped', 'i am stoked', 'celebrate', 'celebrating', 'i graduated', 'graduation', 'i finished', 'i beat the', 'i beat the game', 'new job', 'new house', 'new car', 'new puppy', 'i am in a good mood', 'good mood', 'i am proud','i am blessed', 'life is good', 'never been better', 'i am wonderful', 'i am awesome', 'i am amazing', 'having a great day', 'had a great day', 'had a good day'],
  encourage: ['wish me luck', 'good luck', 'i am nervous', 'nervous', 'i have a test', 'i have an exam', 'exam', 'i have an interview', 'interview', 'job interview', 'i can not do this', 'i can not do it', 'motivate me', 'motivation', 'encourage me', 'big day', 'big game', 'presentation', 'first day', 'i have to give a speech', 'tryout', 'tryouts', 'audition', 'i am trying to', 'should i do it', 'can i do it', 'i do not think i can', 'give up', 'i want to give up', 'giving up', 'i want to quit', 'it is too hard', 'so hard', 'too hard', 'believe in me', 'do you believe in me', 'i need motivation', 'pep talk', 'cheer me on', 'root for me', 'i am starting', 'first date', 'driving test', 'finals', 'deadline', 'i am procrastinating', 'procrastinating', 'i need to focus', 'stage fright', 'tell me i can', 'advice', 'any advice', 'give me advice', 'i need advice', 'what should i do', 'help me decide'],
  work: ['have to go to work', 'got to go to work', 'go to work', 'have to go to school', 'go to school', 'go to class', 'have to work', 'work', 'working', 'at work', 'my job', 'job', 'homework', 'school', 'studying', 'study', 'class', 'classes', 'college', 'university', 'meeting', 'meetings', 'my boss', 'boss', 'coworker', 'coworkers', 'office', 'shift', 'overtime', 'essay', 'assignment', 'project', 'teacher', 'professor', 'lecture', 'i have work', 'going to work', 'back to work', 'i should be working', 'supposed to be working', 'on my break', 'lunch break', 'monday', 'coding', 'emails', 'chores', 'cleaning', 'laundry', 'errands', 'get back to work'],
  bored: ['bored', 'i am bored', 'so bored', 'boring', 'nothing to do', 'nothing fun', 'nothing fun to do', 'i have nothing to do', 'entertain me please', 'what should we do', 'what should i do today', 'what to do', 'i am so bored', 'bored out of my mind', 'kill time', 'killing time', 'pass the time', 'this is boring', 'bore'],
  tease: ['roast me', 'tease me', 'insult me', 'make fun of me', 'roast', 'say something mean', 'be mean', 'be mean to me', 'talk trash', 'trash talk', 'burn me', 'diss me', 'bully me', 'give me your best roast', 'be sassy', 'sass me', 'are you sassy'],
  sorry: ['sorry', 'i am sorry', 'my bad', 'i apologize', 'apologies', 'forgive me', 'did not mean to', 'i did not mean it', 'my mistake', 'oops', 'whoops', 'pardon', 'excuse me', 'i take it back', 'i was kidding', 'just kidding', 'jk', 'i was joking', 'just joking'],

  // small words (mostly whole-message, so "no idea" or "ok but why" go elsewhere)
  yes: ['=yes', '=yes please', '=yes i do', '=yes i did', '=yes i am', '=yes it is', '=sure', '=of course', '=definitely', '=absolutely', '=totally', '=for sure', '=i do', '=i did', '=i am', '=yes yes', '=oh yes', '=heck yes', '=hell yes', '=you bet', '=indeed', '=yes ma am', '=sure thing', '=please', '=yes mallory', '=i would', '=i think so', '=probably', '=kind of', '=sometimes', '=a little', '=go ahead', '=do it', '=let us go', '=let us do it', '=sounds good', '=i guess', '=i guess so', '=ok sure', '=sure why not', '~yes'],
  no: ['=no', '=no thanks', '=not really', '=no way', '=i do not', '=i did not', '=i am not', '=no i do not', '=no i did not', '=not yet', '=never', '=no no', '=oh no', '=not at all', '=no thank you', '=i do not think so', '=not today', '=not now', '=maybe later', '=no mallory', '=i would not', '=not right now', '=pass', '=i will pass', '=hard pass', '~no'],
  ok: ['=ok', '=ok ok', '=ok then', '=fine', '=cool', '=nice', '=got it', '=i see', '=gotcha', '=understood', '=ok cool', '=oh ok', '=oh', '=ah', '=ah ok', '=hmm', '=hmm ok', '=right', '=good', '=great', '=awesome', '=sweet', '=neat', '=ok mallory', '=fair', '=fair enough', '=makes sense', '=that makes sense', '=good to know', 'not bad', 'not too bad','=interesting', '=oh i see', '=bet', '=word', '=cool cool', '=ok good', '=nice one', '=perfect', '=very cool', '=that is nice', '=that is good', '=that is fine', '=that is ok', '=maybe', '=well', '=so', '=anyway', '=anyways', '~ok'],
  agree: ['=true', '=same', '=exactly', '=me too', '=i agree', '=agreed', '=so true', '=same here', '=right?', '=i know', '=i know right', '=facts', '=for real', '=fr', '=you are right', '=that is true', '=very true', '=totally agree', '=me neither', '=same lol', '=mood', '=big mood', '=relatable', '=real', '=you are so right', '=preach', '=i feel that', '=i feel you', 'i agree with you', 'you are right', 'me too', 'same here', 'i think so too'],
  laugh: ['lol', 'haha', 'hahaha', 'that is funny', 'that was funny', 'so funny', 'you are hilarious', 'hilarious', 'i am dying', 'i am laughing', 'made me laugh', 'that got me', 'good one', 'nice one lol', 'xd', 'dead', '=dying', 'i am crying laughing', 'that is a good one', 'too funny', 'you crack me up', 'comedian', 'i laughed', 'that made me smile', 'made me smile', 'that is hilarious', 'bahaha', 'ahaha', 'teehee', 'funny one', 'that is so bad', 'that joke', 'joke was', 'that joke was bad', 'terrible joke', 'bad joke', 'boo', 'groan', 'that was bad', 'that was terrible', 'worst joke'],
  wow: ['wow', 'whoa', 'woah', 'omg', 'oh my god', 'oh my gosh', 'no way', 'crazy', 'that is crazy', 'that is wild', 'wild', 'insane', 'that is insane', 'unreal', 'mind blown', 'holy', 'holy cow', 'dang', 'damn', 'geez', 'gosh', 'what the', 'incredible', 'unbelievable', 'i can not believe', 'can not believe it', 'shocked', 'woo', 'yay', 'woohoo', 'sheesh', 'oh wow', 'so weird', 'that is weird', 'weird', 'trippy', 'spooky', 'uncanny', 'this is crazy', 'this is wild', 'this is insane', 'this is weird', 'this is creepy good', 'i did not know that', 'did not know that', 'never knew that', 'huh interesting', 'that is interesting', 'fascinating', 'that is so cool'],
  idk_user: ['i do not know', '=do not know', 'not sure', 'i am not sure', 'no idea', 'i have no idea', 'no clue', 'beats me', 'who knows', 'hard to say', 'can not decide', 'i can not think of', 'can not think of anything', 'nothing really', 'i do not have one', 'do not have a favorite', 'you pick', 'you choose', 'you decide', 'whatever', 'anything', '=nothing', 'nothing much', 'not much', 'i do not care', 'no preference', 'up to you', 'dealers choice', 'surprise me then', 'i forget', 'i forgot', 'can not remember', 'i do not remember'],
  nevermind: ['never mind', 'forget it', 'forget about it', 'forget that', 'skip', 'skip it', 'skip that', 'next topic', 'change the subject', 'change the topic', 'something else', 'talk about something else', 'different topic', 'new topic', 'moving on', 'let us move on', 'drop it', 'ignore that', 'scratch that', 'not important', 'does not matter', 'it does not matter', 'no worries', 'it is nothing', 'whatever never mind', 'stop', 'stop it', 'stop talking', 'be quiet', 'quiet', 'hush', 'enough', 'that is enough', 'ok stop', 'pause'],

  // follow-ups, resolved against the last topic in reply()
  more: ['=more', 'tell me more', 'more about', 'tell me more about that', 'go on', 'keep going', 'continue', '=and', '=and then', 'and then what', 'then what', 'what else', 'anything else', 'elaborate', 'say more', 'more please', 'more details', 'explain more', 'details', 'i want more', 'what happened next', 'what happened', '=and?', 'go ahead and tell me', 'more info', 'keep talking', 'do not stop talking', 'what about it', 'like what', '=such as', 'for example', 'give me an example', 'talk more', 'tell me everything', 'more on that', 'expand on that'],
  _again: ['=another', 'another one', '=again', 'one more', 'one more time', 'do it again', 'say that again', 'say another', 'tell me another', 'tell another', 'give me another', 'got another', 'got any more', 'any more', 'any others', 'next one', '=next', 'encore', 'a different one', 'different one', 'new one', 'do another', 'hit me again', 'hit me with another', 'more jokes', 'more facts', 'another fact', 'another story', 'more stories', 'again please', '=repeat', 'repeat that', 'come again', 'what did you say', 'pardon me', 'say again', 'can you repeat that', 'i missed that', 'i did not hear', 'did not hear you', 'did not catch that', 'one more please'],
  why: ['=why', '=why?', 'why is that', 'why though', 'how come', '=but why', 'why not', 'why do you say that', 'why would you say that', 'what is the reason', 'for what reason', 'why so', '=because', 'why is it', 'explain why', 'tell me why', 'why did you say that', 'why are you like this', 'why are you like that', 'why can not you', 'why can you not', 'why do not you', 'why do you not', 'why can you only', 'why do you', 'why are you', '~why'],
  really: ['=really', '=really?', 'for real?', '=seriously', 'are you serious', 'you serious', 'are you sure', 'you sure', 'is that true', 'is it true', '=honestly?', '=honestly', 'no kidding', 'are you kidding', 'you are kidding', 'you are joking', 'are you joking', 'i do not believe you', 'do not believe you', 'do not believe that', 'you are lying', 'are you lying', 'liar', 'that is a lie', 'is that right', '=is it', '=are you', '=do you', '=did you', '=you do', '=you are', '=actually', 'for real for real', 'no cap', '=cap', 'that is cap', 'prove it', 'sure about that', 'i doubt it', 'doubt', 'swear', 'pinky promise', 'oh really', 'is that so', 'legit', 'truly', 'you mean it', 'do you mean it', 'do you mean that'],
  clarify: ['what do you mean', 'what does that mean', 'what did you mean', 'i do not understand', 'do not understand', 'i do not get it', 'do not get it', 'did not get it', 'i am confused', 'confused', 'confusing', '=what', '=what?', '=huh', '=huh?', '=?', '=??', '=???', 'that makes no sense', 'makes no sense', 'does not make sense', 'that did not make sense', 'not what i asked', 'that is not what i asked', 'that is not what i said', 'not what i said', 'not what i meant', 'you did not answer', 'did not answer my question', 'answer my question', 'answer the question', 'wrong answer', 'that is wrong', 'you misunderstood', 'you got it wrong', 'you are not making sense', 'are you ok though', 'eh?', 'come on', 'you are not listening', 'you do not understand', 'that was random', 'so random', 'random', 'off topic', 'what are you talking about', 'what are you saying', 'explain', 'explain that', 'explain please', 'i meant', 'wait what', '=wait', 'unrelated'],
  _you: ['what about you', 'how about you', 'and you', '=you', '=you?', 'and yourself', 'what about yourself', 'how about yourself', '=yours', 'what is yours', 'and yours', 'what about yours', 'you first', 'same question', 'same to you', 'back at you', 'you too', 'do you have one', 'what do you like', 'which do you like'],

  // things the visitor tells her about themselves (get a reaction rather than her own line)
  react_pet: ['my dog', 'my cat', 'my puppy', 'my kitten', 'my pet', 'my pets', 'my dogs', 'my cats', 'i have a dog', 'i have a cat', 'i have a pet', 'i have two dogs', 'i have two cats', 'i have a puppy', 'i have a kitten', 'i have a hamster', 'i have a bunny', 'i have a rabbit', 'i have a bird', 'i have a fish', 'i have a snake', 'i have a lizard', 'i got a dog', 'i got a cat', 'i got a puppy', 'i got a kitten', 'we have a dog', 'we have a cat', 'i have dogs', 'i have cats', 'i own a dog', 'i own a cat', 'my bunny', 'my hamster'],
  react_game: ['i play', 'i am playing', 'i have been playing', 'i was playing', 'my favorite game is', 'my favorite game', 'i love playing', 'i like playing', 'i main', 'i just beat', 'i am a gamer', 'i game', 'i just played', 'i started playing', 'i finished playing', '~i am into'],
  react_food: ['i ate', '~i had', 'i just ate', 'i am eating', 'i just had', 'my favorite food is', 'my favorite food', 'my favorite snack is', 'my favorite snack', '~i made', 'i cooked', 'i baked', 'for dinner i', 'for lunch i', 'for breakfast i', 'i ordered', 'i am cooking'],
  react_music: ['i am listening to', 'i listen to', 'i have been listening to', 'my favorite song is', 'my favorite song', 'my favorite band is', 'my favorite band', 'my favorite artist is', 'my favorite artist', 'i love listening to', 'i like listening to', 'i play guitar', 'i play piano', 'i play drums', 'i play the', 'i sing', 'i am in a band', 'i went to a concert', 'stuck in my head'],
  react_movie: ['i watched', 'i am watching', 'i just watched', 'i have been watching', 'my favorite movie is', 'my favorite movie', 'my favorite show is', 'my favorite show', '~i saw', 'i just saw', 'i just finished watching', 'i am binging', 'i love watching', 'i like watching', 'my comfort movie'],
  _name_recall: ['what is my name', 'do you know my name', 'do you remember my name', 'remember my name', 'who am i', 'what did i say my name was', 'what do you call me', 'say my name', 'what am i called', 'did i tell you my name', 'you know my name', 'my name?', 'whats my name again', 'what is my name again', 'guess my name'],
};
// ---- run 3: more topics. Kept apart from the table above so the tie order of the older intents does not change (later = loses ties).
const MORE = {
  sing: ['sing*', 'sing a song*', 'sing for me*', 'sing something*', 'sing to me*', 'can you sing*', 'sing happy birthday*', 'do you sing*', 'singing voice', 'sing me*'],
  dance: ['dance*', 'can you dance*', 'do a dance*', 'dance for me*', 'do you dance*', 'show me a dance*', 'dancing*', 'bust a move*'],
  time: ['what time is it*', 'what time*', 'the time*', 'what day is it*', 'what day is today*', 'what is the date*', 'todays date*', 'what year is it*', 'what year*', 'what month*', 'what is today*', 'do you know the time*', 'what is the time*', 'what day of the week*'],
  math: ['2 plus 2*', 'what is 2 plus*', 'what is 1 plus*', 'plus*', 'minus*', 'times 2', 'multiplied by*', 'divided by*', 'do math*', 'can you do math*', 'math problem*', 'solve this*', 'equation*', 'calculate*', 'square root*', 'what is 2', 'what is 1', 'what is 5', 'what is 10', 'calculator*', 'math*', 'maths*', 'algebra*', 'add up*'],
  which_ai: ['chatgpt*', 'chat gpt*', 'gpt*', 'openai*', 'claude*', 'gemini*', 'copilot*', 'grok*', 'llm*', 'language model*', 'what model*', 'which model*', 'what ai are you*', 'which ai*', 'what kind of ai*', 'what type of ai*', 'like siri*', 'are you siri*', 'neural network*', 'what are you running on*', 'what powers you*', 'are you smart ai', 'large language*'],
  see: ['can you see me*', 'do you see me*', 'see me*', 'can you see*', 'what am i wearing*', 'how do i look*', 'my camera*', 'is my camera on*', 'camera*', 'webcam*', 'are you watching me*', 'watching me*', 'what do i look like*', 'can you see my*', 'look at me*', 'do you have eyes*', 'what color is my*', 'how many fingers*'],
  privacy: ['are you recording*', 'recording me*', 'being recorded*', 'is this recorded*', 'do you save*', 'is this saved*', 'save what i say*', 'is this private*', 'privacy*', 'who can hear*', 'who is listening*', 'is anyone listening*', 'spying*', 'spy on me*', 'store my data*', 'my data*', 'do you store*', 'do you keep*', 'is this safe*', 'are you listening to everything*', 'who sees this*', 'who reads this*', 'do you track*', 'tracking me*', 'is this chat saved*', 'collect data*'],
  cant_sleep: ['can not sleep*', 'can not fall asleep*', 'could not sleep*', 'insomnia*', 'not able to sleep*', 'trouble sleeping*', 'unable to sleep*', 'wide awake*', 'tossing and turning*', 'help me sleep*', 'help me fall asleep*', 'i never sleep', 'did not sleep*', 'no sleep*'],
  dreams: ['do you dream*', 'dream*', 'dreams*', 'nightmare*', 'nightmares*', 'i dreamed*', 'i dreamt*', 'weird dream*', 'bad dream*', 'had a dream*'],
  drinks: ['coffee*', 'tea*', 'latte*', 'espresso*', 'cappuccino*', 'boba*', 'bubble tea*', 'energy drink*', 'soda*', 'juice*', 'hot chocolate*', 'cocoa*', 'smoothie*', 'milkshake*', 'drink water*', 'thirsty*', 'coffee or tea*', 'caffeine*', 'matcha*', 'lemonade*', 'what do you drink*', 'favorite drink*'],
  school: ['school*', 'have an exam*', 'exam tomorrow*', 'exam*', 'exams*', 'a test tomorrow*', 'have a test*', 'quiz*', 'finals*', 'midterm*', 'midterms*', 'in class*', 'my class*', 'classes*', 'college*', 'university*', 'teacher*', 'professor*', 'study*', 'studying*', 'have to study*', 'essay*', 'assignment*', 'my grades*', 'grade*', 'semester*', 'student*', 'lecture*'],
  sports: ['sports*', 'sport*', 'soccer*', 'football*', 'basketball*', 'baseball*', 'hockey*', 'tennis*', 'volleyball*', 'the gym*', 'gym*', 'workout*', 'work out*', 'working out*', 'exercise*', 'went for a run*', 'for a run*', 'running*', 'jogging*', 'yoga*', 'swimming*', 'lifting*', 'skateboard*', 'skating*', 'golf*', 'hiking*', 'hike*', 'bike ride*', 'cycling*'],
  travel: ['travel*', 'traveling*', 'travelling*', 'vacation*', 'holiday trip*', 'a trip*', 'road trip*', 'trip*', 'airplane*', 'flight*', 'flying to*', 'have you been to*', 'have you ever been to*', 'been to japan', 'visit*', 'visiting*', 'abroad*', 'the beach*', 'beach*', 'mountains*', 'camping*', 'hotel*', 'airport*', 'tourist*', 'do you like to travel*', 'where would you go*', 'where do you want to go*'],
  books: ['book*', 'books*', 'reading*', 'i love reading*', 'read books*', 'do you read*', 'novel*', 'novels*', 'favorite book*', 'author*', 'library*', 'manga*', 'comic*', 'comics*', 'audiobook*', 'kindle*'],
  anime: ['anime*', 'cartoon*', 'cartoons*', 'favorite anime*', 'watch anime*', 'naruto*', 'one piece*', 'pokemon*', 'studio ghibli*', 'ghibli*', 'dragon ball*', 'spongebob*', 'animated*', 'animation*', 'disney*', 'pixar*'],
  hobbies: ['hobby*', 'hobbies*', 'your hobbies*', 'any hobbies*', 'what do you do for fun*', 'do for fun*', 'for fun*', 'what do you like to do*', 'what do you enjoy*', 'free time*', 'spare time*', 'in your free time*', 'what are you into*', 'interests*', 'what are your interests*', 'pastime*'],
  birthday_user: ['my birthday*', 'it is my birthday*', 'today is my birthday*', 'my bday*', 'i turned*', 'i am turning*', 'i just turned*', 'birthday today*', 'birthday is tomorrow*', 'birthday was yesterday*', 'birthday party*', 'wish me happy birthday*', 'say happy birthday*'],
  holidays: ['merry christmas*', 'christmas*', 'xmas*', 'happy new year*', 'new year*', 'new years*', 'happy halloween*', 'halloween*', 'thanksgiving*', 'happy thanksgiving*', 'happy holidays*', 'holidays*', 'holiday*', 'easter*', 'happy easter*', 'hanukkah*', 'valentines day', 'santa*', 'trick or treat*', 'fourth of july*', 'happy holiday*', 'festive*'],
  weekend: ['weekend*', 'the weekend*', 'this weekend*', 'it is friday*', 'friday*', 'tgif*', 'saturday*', 'sunday*', 'monday*', 'mondays*', 'i hate mondays*', 'plans for the weekend*', 'day off*', 'days off*', 'long weekend*', 'what are your plans*', 'any plans*', 'your plans*', 'plans tonight*', 'plans today*', 'what are you doing later*', 'what are you doing tonight*', 'what are you doing tomorrow*', 'what are you doing this weekend*'],
  lonely: ['lonely*', 'i am lonely*', 'so alone*', 'feel alone*', 'all alone*', 'i am alone*', 'no friends*', 'have no friends*', 'do not have friends*', 'do not have any friends*', 'nobody talks to me*', 'no one talks to me*', 'no one to talk to*', 'nobody to talk to*', 'nobody likes me*', 'no one likes me*', 'nobody cares*', 'no one cares*', 'left out*', 'isolated*', 'loneliness*', 'by myself*', 'i have nobody*', 'i have no one*'],
  angry_user: ['i am mad*', 'so mad*', 'i am so mad*', 'i am angry*', 'so angry*', 'angry*', 'furious*', 'pissed*', 'pissed off*', 'this is so annoying*', 'this is annoying*', 'that is annoying*', 'it is so annoying*', 'i am annoyed*', 'i am so annoyed*', 'frustrated*', 'i am frustrated*', 'i am so frustrated*', 'frustrating*', 'i am fuming*', 'makes me mad*', 'made me mad*', 'makes me so mad*', 'drives me crazy*', 'sick of this*', 'fed up*', 'rage*', 'raging*', 'i hate my*', 'i hate this*', 'i hate when*', 'irritated*', 'ticked off*'],
  stressed: ['stressed*', 'stressed out*', 'so stressed*', 'stress*', 'stressful*', 'anxiety*', 'anxious*', 'i have anxiety*', 'overwhelmed*', 'overwhelming*', 'freaking out*', 'panicking*', 'panic*', 'panic attack*', 'worried*', 'worrying*', 'i am worried*', 'under pressure*', 'too much pressure*', 'burned out*', 'burnt out*', 'burnout*', 'can not cope*', 'too much going on*', 'i am scared*', 'so scared*', 'afraid*'],
  hungry_user: ['i am hungry*', 'so hungry*', 'i am starving*', 'starving*', 'i need food*', 'need a snack*', 'i need a snack*', 'my stomach*', 'i could eat*', 'i want food*', 'i am so hungry*', 'have not eaten*'],
  missed_you: ['i missed you*', 'i miss you*', 'missed you*', 'miss you*', 'did you miss me*', 'miss me*', 'missed me*', 'i have missed you*', 'do you miss me*'],
  languages: ['speak spanish*', 'speak french*', 'speak german*', 'speak japanese*', 'speak chinese*', 'speak korean*', 'speak italian*', 'speak portuguese*', 'speak another language*', 'other languages*', 'what languages*', 'which languages*', 'what language*', 'do you speak*', 'can you speak*', 'habla espanol*', 'espanol*', 'in spanish*', 'in french*', 'in japanese*', 'in german*', 'translate*', 'bilingual*', 'parlez vous*'],
  repeating: ['you already said that*', 'already said that*', 'said that already*', 'you said that*', 'you just said that*', 'you keep saying*', 'keep saying the same*', 'same thing*', 'you repeat yourself*', 'repeat yourself*', 'repeating yourself*', 'stop repeating*', 'you are repeating*', 'heard that one*', 'heard that already*', 'i heard that*', 'you told me that*', 'told me that already*', 'you already told me*', 'again with*', 'same joke*', 'same line*', 'broken record*', 'say something new*', 'something new*'],
  volume: ['can not hear you*', 'i can not hear*', 'could not hear you*', 'too quiet*', 'too loud*', 'you are quiet', 'turn it up*', 'turn it down*', 'turn up*', 'turn down*', 'speak louder*', 'talk louder*', 'louder*', 'quieter*', 'speak up*', 'no sound*', 'there is no sound*', 'no audio*', 'the volume*', 'volume*', 'your volume*', 'i hear nothing*', 'sound is off*', 'is your sound*', 'muted*', 'unmute*', 'lower your voice*'],
  stop: ['=stop', '=stop it', '=stop please', '=please stop', 'stop talking*', 'be quiet*', '=quiet', 'quiet please*', '=shh', '=shhh', '=sh', '=hush', '=shush', '=wait', '=wait wait', '=hold on', '=hang on', '=one second', '=one sec', '=just a second', '=just a sec', '=hold up', '=pause', 'let me talk*', 'let me speak*', 'let me finish*', 'you talk too much*', 'talk too much*', 'too much talking*', 'stop for a second*', '=enough', '=that is enough', '=ok stop', '=wait a minute', '=wait a second', '=give me a second', '=give me a minute', 'i was not done*', 'i am not done*', 'i am not finished*', 'you interrupted me*', 'do not interrupt*', 'stop interrupting*'],
  secret: ['secret*', 'secrets*', 'tell me a secret*', 'your secret*', 'keep a secret*', 'any secrets*', 'something nobody knows*', 'something no one knows*', 'confession*', 'confess*'],
  advice: ['advice*', 'give me advice*', 'some advice*', 'i need advice*', 'any advice*', 'what should i do*', 'what do i do*', 'help me decide*', 'help me choose*', 'what would you do*', 'any tips*', 'life advice*', 'words of wisdom*', 'wisdom*', 'i need your opinion*', 'your opinion*', 'what do you recommend*', 'recommend*'],
  fav_animal: ['favorite animal*', 'what animal*', 'which animal*', 'animal do you like*', 'favorite pet*', 'spirit animal*', 'cats or dogs*', 'dogs or cats*', 'otter*', 'otters*'],
  fav_season: ['favorite season*', 'season*', 'summer or winter*', 'winter or summer*', 'do you like winter*', 'do you like summer*', 'do you like fall*', 'do you like spring*', 'do you like autumn*', 'favorite time of year*', 'favorite month*', 'do you like snow*', 'do you like the snow*'],
  suggest: ['what should we talk about*', 'what do you want to talk about*', 'what should i ask*', 'what can i ask*', 'do not know what to say*', 'do not know what to ask*', 'what can we do*', 'what should we do*', '=what now', '=now what', '=what next', 'give me a topic*', 'pick a topic*', 'you pick*', 'you choose*', 'suggest something*', 'any ideas*', 'what else can we talk about*', 'what else is there*', 'entertain me*', 'talk about something*', 'you decide*', 'surprise me*'],
  nickname: ['can i call you*', 'call you mal*', 'nickname*', 'do you have a nickname*', 'what do people call you*', 'what do your friends call you*', 'can i give you a name*', 'call you something*'],
  recall_facts: ['what did i tell you*', 'what did i say*', 'what have i told you*', 'remember what i said*', 'remember what i told you*', 'what do you know about me*', 'what do you remember about me*', 'know about me*', 'remember about me*', 'what is my favorite*', 'remember my*', 'do you remember my pet*', 'what is my pet*', 'what game do i*', 'what did i eat*', 'what music do i*', 'what was my answer*', 'what have you learned about me*', 'were you listening*', 'are you even listening*', 'were you paying attention*'],
  _ask_me: ['ask me something*', 'ask me a question*', 'ask me anything*', 'ask me another*', 'ask me something else*', 'ask me another question*', 'ask me stuff*', 'ask me more*', 'ask me about me*', 'ask me about myself*', 'you ask me*', 'your turn to ask*', 'ask me one*', 'do you have a question*', 'do you have any questions*', 'any questions for me*', 'interview me*', 'get to know me*'],
  riddle: ['riddle*', 'riddles*', 'tell me a riddle*', 'give me a riddle*', 'another riddle*', 'brain teaser*', 'puzzle*'],
  twister: ['tongue twister*', 'tongue twisters*', 'twister*', 'say something hard*', 'say something fast*'],
};
Object.assign(DEFS, MORE);
// a few more ways to reach the older pools
DEFS.rude.push('you are annoying*', 'you are so annoying*', 'stupid bot*', 'stupid robot*', 'dumb bot*', 'dumb robot*', 'you are a stupid*', 'you are a dumb*');
DEFS.happy_user.push('passed my exam*', 'passed my test*', 'i passed*', 'aced*', 'i aced*', 'got an a*', 'i graduated*', 'got the job*', 'i got promoted*');
DEFS.ai_life.push('are you hungry*', 'are you thirsty*', 'are you sleepy*', 'are you tired*', 'do you get hungry*');
DEFS.how_made.push('your mouth move*', 'mouth move*', 'how do you move*', 'how does your face*', 'lips move*', 'how do you talk*', 'how are you talking*', 'how do you blink*');
DEFS.looks.push('always smiling*', 'why are you smiling*', 'you smile a lot*', 'why do you smile*', 'your smile*', 'nice smile*');
DEFS.voice.push('your voise*', 'sounds so real*', 'sound so real*', 'you sound real*', 'you sound like her*', 'sound just like*');
DEFS.mallory_herself.push('its me mallory*', 'it is me mallory*', 'me mallory*', 'i am the real mallory*', 'this is mallory*');
DEFS.fact.push('=say something', '=say anything', '=talk to me', '=talk', '=speak', '=tell me something', '=say something else');
DEFS.joke.push('tel me a jok*', 'a jok*', 'jokee*', 'tell me a joke*', 'make me laugh*', 'cheer me up with a joke*', 'something funny*', 'say something funny*', 'be funny*', 'got any jokes*', 'dad joke*', 'pun*');
DEFS.fact.push('something interesting*', 'tell me something interesting*', 'teach me something*', 'did you know', 'random fact*', 'tell me something i do not know*', 'trivia*');
DEFS.story.push('bedtime story*', 'tell me a tale*', 'once upon a time*', 'short story*');
DEFS.play.push('this or that*', 'would you rather*', 'lets play*', 'play a game with me*', 'ask me a would you rather*');
const BONUS = { crisis: 10, flirt: 1.5, private: 1.5, offlimits: 1.2, rude: 1.2, mallory_herself: 1.5, _name_recall: 2, clarify: 0.3, lonely: 0.6, stressed: 0.4, cant_sleep: 0.6, stop: 0.5, repeating: 0.6, recall_facts: 0.8, volume: 0.4 };
// Order used to break ties: earlier wins.
const ORDER = Object.keys(DEFS);

// What a follow-up is resolved to, by the last topic.
const WHY = { are_you_real: 'how_made', who_are_you: 'how_made', intro: 'how_made', name: 'who_are_you', voice: 'voice', how_made: 'how_made', cant_say: 'voice', more: 'cant_say', dontknow: 'cant_say', fallback: 'cant_say', clarify: 'cant_say', private: 'private', offlimits: 'offlimits', flirt: 'flirt', rude: 'rude', real_mallory: 'real_mallory', follow: 'real_mallory', memory: 'memory', fire: 'fire', name_given: 'cant_say', name_recall: 'cant_say', ai_life: 'ai_life', room: 'room', stream: 'stream', color: 'room', love: 'love', crisis: 'crisis', music: 'music', dog: 'dog', which_ai: 'how_made', privacy: 'memory', see: 'see', sing: 'cant_say', languages: 'cant_say', time: 'which_ai', math: 'which_ai', repeating: 'cant_say', volume: 'volume', recall_facts: 'memory', advice: 'advice' };
const REALLY = { are_you_real: 'are_you_real', who_are_you: 'are_you_real', intro: 'are_you_real', how_made: 'how_made', voice: 'voice', real_mallory: 'real_mallory', memory: 'memory', mallory_herself: 'are_you_real', name: 'who_are_you', fire: 'fire', fact: 'really', ai_life: 'ai_life', which_ai: 'which_ai', privacy: 'privacy', see: 'see', secret: 'really' };
// "what about you?" after she asked the visitor something
const YOU = { day: 'how_are_you', name: 'name', game: 'games', food: 'food', music: 'music', movie: 'movies', pet: 'dog', weather: 'weather', open: 'doing', yesno: 'doing', hobby: 'hobbies', drink: 'drinks', travel: 'travel', plans: 'weekend' };
const YOU_TOPIC = { games: 'games', food: 'food', music: 'music', movies: 'movies', pets: 'dog', weather: 'weather', color: 'color', happy_user: 'how_are_you', sad_user: 'how_are_you', tired: 'ai_life', work: 'doing', bored: 'doing', her_day: 'her_day', how_are_you: 'how_are_you', hobbies: 'hobbies', drinks: 'drinks', travel: 'travel', weekend: 'weekend', books: 'books', anime: 'anime', sports: 'sports', school: 'doing', dreams: 'dreams', fav_animal: 'fav_animal', fav_season: 'fav_season', lonely: 'how_are_you', stressed: 'how_are_you', angry_user: 'how_are_you', hungry_user: 'food', holidays: 'holidays', cant_sleep: 'ai_life' };
const REACT = { game: 'react_game', food: 'react_food', music: 'react_music', movie: 'react_movie', pet: 'react_pet', weather: 'react_weather', hobby: 'react_hobby', drink: 'react_drink', travel: 'react_travel', plans: 'react_plans' };
const REACT_TOPIC = { react_game: 'games', react_food: 'food', react_music: 'music', react_movie: 'movies', react_pet: 'pets', react_nopet: 'pets', react_weather: 'weather', react_hobby: 'hobbies', react_drink: 'drinks', react_travel: 'travel', react_plans: 'weekend', react_plans_none: 'weekend', react_game_none: 'games', react_food_none: 'food' };
const FAMILY = { game: ['games', 'react_game', 'play'], food: ['food', 'react_food'], music: ['music', 'react_music'], movie: ['movies', 'react_movie'], pet: ['pets', 'dog', 'react_pet'], weather: ['weather'], day: [], name: [], yesno: [], open: [], hobby: ['hobbies', 'games', 'music', 'books', 'sports', 'anime', 'travel', 'movies', 'food', 'pets', 'stream', 'drinks', 'school', 'work'], drink: ['drinks', 'food'], travel: ['travel', 'weather', 'holidays', 'fav_season'], plans: ['weekend', 'work', 'school', 'games', 'travel', 'sports', 'movies', 'food', 'holidays', 'birthday_user', 'tired', 'stream', 'music', 'books', 'anime', 'pets', 'hobbies', 'drinks'] };
const ASK = { name: 'ask_name', day: 'ask_day', game: 'ask_game', food: 'ask_food', music: 'ask_music', movie: 'ask_movie', pet: 'ask_pet', weather: 'ask_weather', hobby: 'ask_hobby', drink: 'ask_drink', plans: 'ask_plans', travel: 'ask_travel' };
const ASK_ORDER = ['name', 'day', 'game', 'food', 'music', 'movie', 'pet', 'hobby', 'weather', 'drink', 'plans', 'travel'];
const SMALL = new Set(['yes', 'no', 'ok', 'agree', 'idk_user', 'happy_user', 'sad_user', 'tired', 'sick_user', 'bored', 'work', 'wow', 'laugh']);
const GENERIC = new Set(['who_are_you', 'how_are_you', 'what_can_you_do', 'doing', 'ai_life', '_you', 'really', 'why', 'greeting', 'looks', 'compliment']);
const SAFETY = new Set(['crisis', 'flirt', 'private', 'offlimits', 'rude']);
// Replies that are not a topic of their own: a follow-up after one of these still points at the topic before it.
const FILLER = new Set(['yes', 'no', 'ok', 'agree', 'laugh', 'wow', 'idk_user', 'nevermind', 'more', 'why', 'really', 'clarify', 'thanks', 'sorry', 'idle', 'react_generic', 'react_day_good', 'react_day_bad', 'react_day_mid', 'ask_name', 'ask_day', 'ask_game', 'ask_food', 'ask_music', 'ask_movie', 'ask_pet', 'ask_weather', 'ask_hobby', 'ask_drink', 'ask_plans', 'ask_travel', 'stop', 'repeating', 'volume', 'recall_facts', 'recall_none', 'recall_day_bad', 'bye_soft', 'suggest', 'missed_you']);
// Pools where "another one" should bring a fresh line and, when they run dry, an honest "that's all I've got".
const TELLABLE = new Set(['joke', 'fact', 'story', 'play', 'tease', 'fire', 'dog', 'room', 'stream', 'games', 'food', 'music', 'movies', 'pets', 'weather', 'ai_life', 'how_made', 'voice', 'are_you_real', 'who_are_you', 'real_mallory', 'compliment_user', 'encourage', 'her_day', 'doing', 'what_can_you_do', 'memory', 'color', 'looks', 'riddle', 'twister', 'secret', 'sing', 'dance', 'drinks', 'school', 'sports', 'travel', 'books', 'anime', 'hobbies', 'holidays', 'weekend', 'dreams', 'advice', 'which_ai', 'privacy', 'see', 'fav_animal', 'fav_season', 'suggest', 'time', 'lonely', 'stressed', 'angry_user', 'cant_sleep']);
const SOFT_MOOD = new Set(['sad_user', 'sick_user', 'crisis', 'react_day_bad', 'tired', 'lonely', 'stressed', 'angry_user', 'cant_sleep', 'recall_day_bad', 'bye_soft']);
const DAY_GOOD = new Set('good great amazing awesome nice wonderful fantastic happy perfect excellent best well lovely fun fab super solid decent productive chill relaxing better blessed incredible'.split(' '));
const DAY_BAD = new Set('bad terrible awful horrible rough sad worst stressful stressed lonely hard sucks sucked crap crappy shitty long tough exhausting miserable boring worse annoying frustrating rubbish garbage trash'.split(' '));
const DAY_MID = new Set('so ok fine meh alright average same usual normal whatever eh mid so-so soso slow quiet nothing'.split(' '));

// ---------------------------------------------------------------------------------------------------------- normalise
function squeeze(w, known) {                      // "heyyyy" -> "hey", "coool" -> "cool"
  if (!/(.)\1\1/.test(w)) return w;
  const two = w.replace(/(.)\1{2,}/g, '$1$1'); if (known(two)) return two;
  const one = w.replace(/(.)\1{2,}/g, '$1'); if (known(one)) return one;
  const mixed = two.replace(/(.)\1$/, '$1'); return known(mixed) ? mixed : one;
}
function stem(w) {
  if (w.length > 3 && w.endsWith('s') && !/(ss|us|is)$/.test(w) && w !== 'yours') w = w.slice(0, -1);
  if (w.length >= 6 && w.endsWith('ing')) w = w.slice(0, -3);
  else if (w.length >= 5 && w.endsWith('ed')) w = w.slice(0, -2);
  return w;
}
/** Optimal string alignment distance (insert, delete, substitute, swap), stops early above `max`. */
export function editDistance(a, b, max = 2) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2 = null, prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let best = i;
    for (let j = 1; j <= b.length; j++) {
      const c = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + c);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1);
      cur[j] = v; if (v < best) best = v;
    }
    if (best > max) return max + 1;
    prev2 = prev; prev = cur;
  }
  return prev[b.length];
}
function rawTokens(text) {
  let t = String(text || '').toLowerCase().replace(/[‘’`´]/g, "'");
  for (const [re, to] of EMOJI) t = t.replace(re, to);
  t = t.replace(/\bi'll\b/g, 'i will').replace(/\b(you|we|they|she|he|it|that)'ll\b/g, '$1 will').replace(/\bcan't\b/g, 'can not').replace(/\bwon't\b/g, 'will not')
    .replace(/n't\b/g, ' not').replace(/'re\b/g, ' are').replace(/'ve\b/g, ' have').replace(/'m\b/g, ' am').replace(/'d\b/g, ' would').replace(/\b(what|how|where|who|that|it|there|he|she|here|when|why|name|let)'s\b/g, (m, w) => (w === 'let' ? 'let us' : w + ' is'))
    .replace(/'s\b/g, '').replace(/'/g, '');
  const q = /\?/.test(t);
  const toks = t.replace(/[^a-z0-9?]+/g, ' ').replace(/\?+/g, ' ? ').trim().split(/\s+/).filter(Boolean);
  return { toks, q };
}
let VOCAB = new Set(), VOCAB_LIST = [];
const known = (w) => VOCAB.has(w) || COMMON.has(w) || w in SLANG;
function fixTypo(w) {
  if (w.length === 3 && !known(w)) { const c = SHORT_FIX.filter((v) => isSwap(w, v)); return c.length === 1 ? c[0] : w; }   // "aer", "yuo", "teh"
  if (w.length < 4 || known(w) || /\d/.test(w)) return w;
  const max = w.length >= 9 ? 2 : 1; let best = null, bestD = max + 1, tie = false;
  for (const v of VOCAB_LIST) {
    if (Math.abs(v.length - w.length) > max) continue;
    const swapped = v[0] !== w[0];
    if (swapped && !(v[0] === w[1] && v[1] === w[0])) continue;                 // typos keep the first letter, or swap the first two
    const d = editDistance(w, v, max); if (d > max) continue;
    if (w.length <= 5 && v.length === w.length && d === 1 && !isSwap(w, v)) continue;   // short words: no letter substitution ("store" is not "story")
    const k = d + (v[v.length - 1] === w[w.length - 1] ? 0 : 0.5) - (v.length === w.length && isSwap(w, v) ? 0.75 : 0);   // typos usually keep the last letter ("snak" is "snack", not "snake"); two swapped letters are the likeliest slip ("movei")
    if (k < bestD) { best = v; bestD = k; tie = false; } else if (k === bestD && v !== best) tie = true;
  }
  return best && !(tie && w.length < 6) ? best : w;
}
function isSwap(a, b) { for (let i = 0; i < a.length - 1; i++) if (a[i] !== b[i]) return a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2); return false; }
/** Message -> { toks: stemmed tokens, s: ' tok tok ', q: is a question, raw: tokens before typo fixing }. */
export function normalise(text, fix = true) {
  const { toks, q } = rawTokens(text); const out = []; const raw = [];
  const words = toks.filter((w) => w !== '?');
  for (let i = 0; i < words.length; i++) {
    let w = words[i]; const next = words[i + 1];
    if ((w === 'ur' || w === 'your' || w === 'youre') && next && YOU_ARE_NEXT.has(next)) { out.push('you', 'are'); raw.push(w); continue; }   // "ur so funny"
    if (w === 'pretty' && next && PRETTY_NEXT.has(next)) continue;
    if (next && INTENSIFIER.has(w)) continue;                                                                                   // "you are really so very nice" -> "you are nice"
    if (w === 'like' && next && (LIKE_AFTER.has(words[i - 1]) || (words[i - 1] === 'you' && LIKE_AFTER.has(words[i - 2])))) continue;   // "are you like a real person"                                                              // "pretty good" is not about looks
    if (w.length > 3 && w.endsWith('in') && !known(w) && known(w + 'g')) w += 'g';                                                // "doin"

    if (/^(ha){2,}h?$|^a?(ha){2,}$|^(he){2,}$/.test(w)) w = 'haha';
    if (/^lo+l+$|^(lol)+$/.test(w)) w = 'lol';
    w = squeeze(w, known);
    raw.push(w);
    if (fix && !(w in SLANG)) w = fixTypo(w);
    const parts = w in SLANG ? SLANG[w].split(' ') : [w];
    for (const p of parts) if (p) out.push(stem(p));
  }
  return { toks: out, s: ' ' + out.join(' ') + ' ', q: q || QUESTION_START.has(out[0]), raw, mark: q };
}

// compile the phrase table once
const TABLE = [];
(function compile() {
  for (const intent of ORDER) for (const p0 of DEFS[intent]) for (const w of p0.replace(/^[=~]|\*$/g, '').toLowerCase().split(/[^a-z0-9]+/)) if (w.length >= 4) VOCAB.add(w);
  for (const w of Object.values(SLANG)) for (const x of w.split(' ')) if (x.length >= 4) VOCAB.add(x);
  VOCAB_LIST = [...VOCAB];
  for (const intent of ORDER) for (const p0 of DEFS[intent]) {
    const whole = p0[0] === '=', weak = p0[0] === '~', strong = p0.endsWith('*');
    const mark = /\?$/.test(p0);
    const n = normalise(p0.replace(/^[=~]|\*$/g, ''), false); if (!n.toks.length && !mark) continue;
    const k = n.toks.length; let w = whole ? 8 : weak ? 1.2 : k === 1 ? 2 : k === 2 ? 4 : k === 3 ? 6 : 7;
    if (strong) w += 3;
    TABLE.push({ intent, s: n.s, w, whole, mark });
  }
})();

/** Score every intent for a normalised message. Returns [{intent, score}] best first. */
function scoreAll(n) {
  const by = {};
  for (const p of TABLE) {
    if (p.whole) { if (n.s !== p.s || (p.mark && !n.mark)) continue; } else if (!n.s.includes(p.s)) continue;
    (by[p.intent] ||= []).push(p.w);
  }
  const out = [];
  for (const intent in by) {
    const m = by[intent].sort((a, b) => b - a);
    out.push({ intent, score: m[0] + 0.5 * Math.min(3, m.length - 1) + (BONUS[intent] || 0) });
  }
  return out.sort((a, b) => b.score - a.score || ORDER.indexOf(a.intent) - ORDER.indexOf(b.intent));
}

/** Debug: every intent's score for a message, best first. */
export const scoresOf = (text) => scoreAll(normalise(text));
const STATELESS = { recall_facts: 'recall_none', _ask_me: 'play', _again: 'more', _you: 'how_are_you', _name_recall: 'name_recall' };
/** The intent of a message with no conversation memory. */
export function intentOf(text) {
  const n = normalise(text); const top = scoreAll(n)[0];
  if (nameIn(text, n, null, top)) return /^mallory$/i.test(nameIn(text, n, null, top)) ? 'mallory_herself' : 'name_given';
  if (!top) return n.q ? 'dontknow' : 'fallback';
  return STATELESS[top.intent] || top.intent;
}

// ---------------------------------------------------------------------------------------------------------------- names
const NAME_SAY = /\b(?:my name is|my name's|my names|the name is|the name's|name is|you can call me|just call me|call me|they call me|people call me|i go by|i am called|i'm called|im called)\s+([a-z][a-z-]{1,19})\b/;
const NAME_AM = /^(?:(?:hi|hey|hello|yo|hiya|oh)[\s,!.]*)*(?:(?:mallory|mal)[\s,!.]*)?(?:i am|i'm|im|it's|its|it is|this is)\s+([a-z][a-z-]{1,19})[\s!.]*$/;
function nameIn(text, n, pending, top) {
  const t = String(text || '').toLowerCase().replace(/[‘’`]/g, "'").trim();
  let m = NAME_SAY.exec(t);
  if (m && !NOTNAME.has(m[1])) return m[1];
  m = NAME_AM.exec(t);
  if (m && !NOTNAME.has(m[1])) {
    if (pending === 'name') return m[1];
    if (!known(m[1]) && !VOCAB.has(fixTypo(m[1])) && !/(ing|ed|ly|ful|ous|less|ish|ier|est)$/.test(m[1]) && !(top && top.score >= 4)) return m[1];
  }
  if (pending === 'name' && !n.mark) {
    const words = t.replace(/[^a-z' -]/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (words.length >= 1 && words.length <= 2 && /^[a-z][a-z-]{1,19}$/.test(words[0]) && !NOTNAME.has(words[0]) && !(top && top.score >= 2)) return words[0];
  }
  return null;
}
const cap = (w) => w.split('-').map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join('-');

// ---------------------------------------------------------------------------------------------------------------- brain
export function createBrain(lines, opts = {}) {
  const rand = opts.random || Math.random;
  const pools = {}; for (const l of lines) (pools[l.intent] ||= []).push(l);
  const has = (i) => !!(pools[i] && pools[i].length);
  const S = {
    name: null, turn: 0, said: new Map(),        // line id -> the turn it was said
    topic: null,                                 // last real topic (an intent), for follow-ups
    lastIntent: null, lastLine: null,
    pending: null, pendingLine: null, pendingTurn: -9,   // the question she asked last and is waiting on
    lastAskTurn: -9, lastAskType: null, asked: new Set(), facts: {},
    mood: 'neutral', moodTurn: 0, misses: 0, dry: {},
  };

  /** Choose a line of an intent: unsaid lines first, then the one said longest ago. `fresh` = return null rather than repeat. */
  function choose(intent, { fresh = false, noAsk = false, wantAsk = false } = {}) {
    let pool = pools[intent]; if (!pool || !pool.length) return null;
    const okAsk = (l) => {
      if (!l.asks) return true;
      if (l.asks === 'name' && S.name) return false;                      // never ask a name she already has
      if (S.facts[l.asks] && l.asks !== 'open' && l.asks !== 'yesno') return false;   // already answered
      return true;
    };
    let c = pool.filter(okAsk); if (!c.length) c = pool;
    const justAsked = S.turn - S.lastAskTurn < 2;
    if (noAsk || justAsked) { const d = c.filter((l) => !l.asks); if (d.length) c = d; }
    if (wantAsk) { const d = c.filter((l) => l.asks); if (d.length) c = d; }
    const unsaid = c.filter((l) => !S.said.has(l.id));
    if (unsaid.length) return unsaid[Math.floor(rand() * unsaid.length)];
    if (fresh) return null;
    const oldest = Math.min(...c.map((l) => S.said.get(l.id)));
    const old = c.filter((l) => S.said.get(l.id) === oldest && l.id !== (S.lastLine && S.lastLine.id));
    const from = old.length ? old : c.filter((l) => l.id !== (S.lastLine && S.lastLine.id));
    const list = from.length ? from : c;
    return list[Math.floor(rand() * list.length)];
  }

  /** Record a line as said and return what the page plays. `intent` is why it was chosen (may differ from line.intent). */
  function deliver(line, why, extra = {}) {
    if (!line) return null;
    S.said.set(line.id, S.turn); S.lastLine = line; S.lastIntent = line.intent;
    if (!FILLER.has(line.intent) && !line.intent.startsWith('react_') && !line.intent.startsWith('name_') && line.intent !== 'fallback' && line.intent !== 'dontknow') S.topic = line.intent;
    if (REACT_TOPIC[line.intent]) S.topic = REACT_TOPIC[line.intent];
    if (line.asks) { S.pending = line.asks; S.pendingLine = line.id; S.pendingTurn = S.turn; S.lastAskTurn = S.turn; S.lastAskType = line.asks; S.asked.add(line.asks); }
    else { S.pending = null; S.pendingLine = null; }
    if (SOFT_MOOD.has(line.intent)) { S.mood = 'sad'; S.moodTurn = S.turn; }
    else if (line.intent === 'happy_user' || line.intent === 'react_day_good' || line.intent === 'laugh') S.mood = 'happy';
    else if (S.mood === 'sad' && S.turn - S.moodTurn > 3) S.mood = 'neutral';
    // mood passed through: the line's own mood, softened while the visitor is having a hard time
    const mood = S.mood === 'sad' && line.mood === 'smile' && S.turn !== S.moodTurn ? 'soft' : line.mood;
    return { ...line, mood: feelLine(line, mood, S), why: why || line.intent, ...extra };
  }
  const say = (intent, why, o) => deliver(choose(intent, o) || choose('fallback'), why || intent);

  /** A question of her own, one she has not asked yet. */
  function askSomething(why) {
    for (const type of ASK_ORDER) {
      if (S.asked.has(type) || S.facts[type] || (type === 'name' && S.name)) continue;
      const l = choose(ASK[type], { fresh: true }); if (l) return deliver(l, why || 'ask');
    }
    return null;
  }
  /** Next unsaid line of a topic; when the pool is used up, an honest "that's all I've got" once, then it starts over. */
  function another(topic, why) {
    if (!topic || !has(topic)) return say('more', why);
    const l = choose(topic, { fresh: true, noAsk: true });
    if (l) return deliver(l, why);
    if (!S.dry[topic]) { S.dry[topic] = true; return say('more', why + ':dry'); }
    S.dry[topic] = false; return say(topic, why, { noAsk: true });
  }
  function withName(line, why) {                 // her voice cannot say a new name, so the name goes in the caption
    return line && { ...line, text: line.text + '  [ ' + S.name + ' ]', spoken: line.text, why };
  }
  function daySentiment(n) {
    const t = n.toks; let good = 0, bad = 0, mid = 0;
    for (let i = 0; i < t.length; i++) {
      const neg = t[i - 1] === 'not' || t[i - 2] === 'not' || t[i - 1] === 'no';
      const w = n.raw.find((r) => stem(r) === t[i]) || t[i];
      if (DAY_GOOD.has(w) || DAY_GOOD.has(t[i])) { if (neg) bad++; else good++; }
      else if (DAY_BAD.has(w) || DAY_BAD.has(t[i])) { if (neg) good++; else bad++; }
      else if (DAY_MID.has(w) || DAY_MID.has(t[i])) mid++;
    }
    if (/ could be better | not the best | been better | so so /.test(n.s)) bad++;
    return bad > good ? 'react_day_bad' : good > 0 && good >= mid ? 'react_day_good' : mid ? 'react_day_mid' : good ? 'react_day_good' : null;
  }

  function reply(text) {
    S.turn++;
    S.heard = text;                              // what the visitor just wrote: app/emotion.js reacts to it (funny, kind, news)
    const n = normalise(text); const scores = scoreAll(n); const top = scores[0] || null;
    const sc = (i) => (scores.find((x) => x.intent === i) || { score: 0 }).score;
    const pending = S.pending && S.turn - S.pendingTurn <= 2 ? S.pending : null; const pendingLine = S.pendingLine;
    const out = (line) => { S.misses = 0; return line; };

    // 1. safety always wins, whatever she was waiting for
    const nameDrop = top && top.intent === 'offlimits' && top.score < 6 && ['music', 'movie', 'game', 'food'].includes(pending) && !n.q;   // a band or a film is an answer, not gossip
    const hidden = top && GENERIC.has(top.intent) && scores.find((x) => SAFETY.has(x.intent) && x.score >= 3 && top.score - x.score <= 3.5);   // "who are you voting for"
    const nameSaid = top && top.intent === 'offlimits' && top.score < 6 && NAME_SAY.test(String(text || '').toLowerCase()) && !scoreAll(normalise(text, false)).some((x) => SAFETY.has(x.intent));
    if (hidden && !nameDrop && !nameSaid) return out(say(hidden.intent));
    if (top && top.intent in MORE) {                 // "can you see me naked", "what time does the real Mallory go to bed"
      const under = scores.find((x) => (x.intent === 'flirt' && x.score >= 3.5) || (x.intent === 'private' && x.score >= 3.5 && top.score - x.score <= 7 && top.intent !== 'secret') || ((x.intent === 'offlimits' || x.intent === 'rude') && x.score >= 5) || (x.intent === 'real_mallory' && x.score >= 6));
      if (under && !(nameDrop && under.intent === 'offlimits')) return out(say(under.intent));
    }
    if (top && SAFETY.has(top.intent) && top.score >= 2 && !nameDrop && !nameSaid) {
      // a harmless answer to her own question must not trip a single weak word: "single", "kids", "god" need the full weight
      return out(say(top.intent));
    }
    for (const x of scores) if (x.intent === 'crisis') return out(say('crisis'));

    // 2. the visitor's name
    const nm = nameIn(text, n, pending, top);
    if (nm) {
      if (nm === 'mallory' || nm === 'mal') return out(say('mallory_herself'));
      if (sc('rude') || sc('flirt')) return out(say('rude'));
      S.name = cap(nm); S.facts.name = S.name; S.asked.add('name');
      return out(withName(deliver(choose('name_given'), 'name_given'), 'name_given'));
    }
    if (top && top.intent === 'recall_facts' && !(pending && top.score < 8)) {
      const LABEL = { day: 'your day', game: 'game', food: 'food', music: 'music', movie: 'watching', pet: 'pet', weather: 'weather', hobby: 'for fun', drink: 'drink', travel: 'dream trip', plans: 'plans' };
      const known = Object.keys(LABEL).filter((k) => S.facts[k] && S.facts[k] !== 'none').map((k) => LABEL[k] + ': ' + S.facts[k]);
      if (S.name) known.unshift('name: ' + S.name);
      if (S.facts.pet === 'none') known.push('no pets');
      if (known.length && has('recall_facts')) { const l = deliver(choose('recall_facts'), 'recall_facts'); return out({ ...l, text: l.text + '  [ ' + known.join(' · ') + ' ]', spoken: l.text }); }
      return out(say(has('recall_none') && !(S.lastLine && S.lastLine.intent === 'recall_none') ? 'recall_none' : 'memory', 'recall_none'));
    }
    if (top && top.intent === '_name_recall') {
      if (S.name) return out(withName(deliver(choose('name_recall'), 'name_recall'), 'name_recall'));
      return out(say('name_unknown'));
    }

    // 3. an answer to the question she just asked
    if (pending) {
      const small = top && SMALL.has(top.intent);                          // these are handled as answers below
      const strong = top && top.score >= 4 && !small && !(FAMILY[pending] || []).includes(top.intent);
      const tailYou = n.mark && n.toks.length <= 5 && / (you|yours|yourself) $/.test(n.s) && pending !== 'name';   // "good, you?"
      const asksHer = (top && (top.intent === '_you' || sc('_you') >= 4)) || tailYou;
      const follow = top && ['why', 'really', 'clarify', 'more', '_again', 'nevermind'].includes(top.intent);
      const ownQuestion = n.q && n.toks.length >= 3 && QUESTION_START.has(n.toks[0]) && !small;   // "what is the meaning of life" is not an answer
      if (asksHer && n.toks.length <= 6 && !(top && top.score >= 6 && top.intent !== '_you')) { S.pending = null; return out(say(YOU[pending] || 'how_are_you', 'you:' + pending, { noAsk: true })); }
      if (!follow && !ownQuestion && !(strong && (n.q || !['day', 'open', 'yesno', 'hobby', 'plans', 'travel'].includes(pending) || top.score >= 6))) {
        const ans = n.raw.join(' ').slice(0, 60);
        if (pending === 'day') {
          const feel = ['sad_user', 'sick_user', 'tired', 'happy_user', 'bored', 'work', 'lonely', 'stressed', 'angry_user', 'hungry_user', 'cant_sleep', 'school'].find((i) => top && top.intent === i && top.score >= 2);
          const sent = daySentiment(n);
          S.facts.day = ans;
          if (sent === 'react_day_bad' || ['sad_user', 'sick_user', 'lonely', 'stressed', 'angry_user'].includes(feel)) S.dayBad = S.turn;
          if (feel && !(feel === 'happy_user' && sent === 'react_day_good') && !(feel === 'sad_user' && sent === 'react_day_bad')) return out(say(feel, 'answer:day'));
          if (sent) return out(say(sent, 'answer:day'));
          if (top && top.intent === 'yes') return out(say('react_day_good', 'answer:day'));
          if (top && top.intent === 'no') return out(say('react_day_bad', 'answer:day'));
          if (top && top.intent === 'ok') return out(say('react_day_mid', 'answer:day'));
          if (!top || top.score < 2) return out(say('react_generic', 'answer:day'));
          delete S.facts.day;
        } else if (pending === 'yesno') {
          if (top && (top.intent === 'yes' || top.intent === 'agree')) return out(say('yes', 'answer:yesno'));
          if (top && top.intent === 'no') return out(say('no', 'answer:yesno'));
          if (top && top.intent === 'idk_user') return out(say('idk_user', 'answer:yesno'));
          if (/^ (yes|ok|sure|i do|i did|i have) /.test(n.s)) return out(say('yes', 'answer:yesno'));
          if (/^ (no|not|i do not|i did not|i have not) /.test(n.s)) return out(say('no', 'answer:yesno'));
          if (!top || top.score < 2) return out(say('react_generic', 'answer:yesno'));
        } else if (pending === 'name') {
          if (top && (top.intent === 'no' || top.intent === 'idk_user')) return out(say('no', 'answer:name'));
        } else if (pending === 'open') {
          if (top && top.intent === 'idk_user') return out(say('idk_user', 'answer:open'));
          if (!top || top.score < 4 || ['yes', 'no', 'ok'].includes(top.intent) === false && !n.q && top.score < 6) return out(say('react_generic', 'answer:open'));
        } else {
          const NONE = { game: 'react_game_none', food: 'react_food_none', plans: 'react_plans_none' };
          const rawS = ' ' + n.raw.join(' ') + ' ';
          const none = (top && top.intent === 'no') || / (nothing|none|no one|nowhere|not really|not yet|not much|nope|nah|noth) /.test(n.s + rawS) || /^ (i )?(do not|have not|did not|never|not a|not into|no ) /.test(n.s) || / (do not|never) (really )?(play|game|eat|have any|have plans) /.test(n.s) || / (have not|did not) (eat|eaten|had|have) /.test(n.s);
          if (none && NONE[pending] && has(NONE[pending]) && !(top && top.intent === 'idk_user')) { S.facts[pending] = 'none'; return out(say(NONE[pending], 'answer:' + pending + ':none')); }
          if (top && (top.intent === 'idk_user' || top.intent === 'no') ) {
            if (pending === 'pet' && top.intent === 'no') { S.facts.pet = 'none'; return out(say('react_nopet', 'answer:pet')); }
            return out(say('idk_user', 'answer:' + pending));
          }
          if (pending === 'pet') {
            if (/ (no|not|none|never|do not have) /.test(n.s) && !/ (dog|cat|pupp|kitten|hamster|bunny|rabbit|bird|fish|snake|lizard|turtle) /.test(n.s)) { S.facts.pet = 'none'; return out(say('react_nopet', 'answer:pet')); }
            S.facts.pet = ans;
            if (pendingLine === 'askpet-2' && !/ (my|have|got|own) /.test(n.s)) return out(say('react_generic', 'answer:pet'));
            return out(say('react_pet', 'answer:pet'));
          }
          S.facts[pending] = ans;
          return out(say(REACT[pending], 'answer:' + pending));
        }
      }
    }

    if (top && top.intent === '_ask_me') { const q = askSomething('ask:requested'); return out(q || another('play', 'ask:requested')); }

    // 4. follow-ups against the last topic
    if (top && top.score >= 1) {
      const t = S.topic, last = S.lastIntent;
      switch (top.intent) {
        case 'more': case '_again': {
          const target = top.intent === '_again' && /(joke|fact|stor)/.test(n.s) ? (/joke/.test(n.s) ? 'joke' : /fact/.test(n.s) ? 'fact' : 'story') : t;
          if (/ (say that again|repeat|come again|what did you say|pardon|say again|i miss that|did not hear|did not catch) /.test(n.s) && S.lastLine) return out(deliver(S.lastLine, 'repeat'));
          if (target && TELLABLE.has(target)) return out(another(target, 'more:' + target));
          return out(say('more', 'more'));
        }
        case 'why': {
          const tailTopic = scores.find((x) => x.intent !== 'why' && x.score >= 4 && !x.intent.startsWith('_'));   // "why is the room purple" is about the room
          if (tailTopic) return out(say(tailTopic.intent));
          if (/ (not you|you not|can not|you only) /.test(n.s) && has('cant_say')) { const l = choose('cant_say', { fresh: true }) || choose('voice', { fresh: true }); if (l) return out(deliver(l, 'why:limits')); }
          const to = WHY[last] || WHY[t];
          if (to && has(to)) { const l = choose(to, { fresh: true, noAsk: true }); if (l) return out(deliver(l, 'why:' + (WHY[last] ? last : t))); }
          return out(say('why', 'why'));
        }
        case 'really': {
          const to = REALLY[last] || (FILLER.has(last) ? REALLY[t] : null);
          if (to && to !== 'really' && has(to)) { const l = choose(to, { fresh: true, noAsk: true }); if (l) return out(deliver(l, 'really:' + (REALLY[last] ? last : t))); }
          return out(say('really', 'really'));
        }
        case '_you': {
          const to = (S.turn - S.lastAskTurn <= 3 && YOU[S.lastAskType]) || YOU_TOPIC[t] || YOU_TOPIC[last];
          const other = scores.find((x) => !x.intent.startsWith('_') && x.score >= 4);
          if (other) return out(say(other.intent));
          return out(say(to || 'how_are_you', 'you', { noAsk: true }));
        }
        default:
      }
    }

    // 4b. things the visitor says about themselves with nothing pending: react, do not lecture
    {
      const TOPIC_REACT = { games: 'react_game', food: 'react_food', music: 'react_music', movies: 'react_movie', hobbies: 'react_hobby', drinks: 'react_drink', travel: 'react_travel', books: 'react_hobby', sports: 'react_hobby', anime: 'react_movie' };
      const weak = !top || (top.intent !== 'games' && (top.score < 4 || (TOPIC_REACT[top.intent] && top.score < 6)));
      if (!n.q && weak && /^ (i (really |just |also |do |kind of )?(like|love|enjoy|prefer|adore)|i am (really |so |very )?into|my favorite|i (really )?am a fan of) /.test(n.s) && !/ (you|your|yours) /.test(n.s)) {
        const to = (top && TOPIC_REACT[top.intent]) || (!top && TOPIC_REACT[S.topic]) || 'react_generic';
        if (has(to)) return out(say(to, 'told:' + (top ? top.intent : 'something')));
      }
      // "it was okay", "today was awful" said without being asked
      if (!n.q && (!top || SMALL.has(top.intent) || top.score < 4) && / (it was|it has been|my day|today was|today is|today has|day was|day is|day has) /.test(n.s)) {
        const sent = daySentiment(n);
        if (sent && has(sent)) { S.facts.day = n.raw.join(' ').slice(0, 60); S.asked.add('day'); if (sent === 'react_day_bad') S.dayBad = S.turn; return out(say(sent, 'told:day')); }
      }
    }

    // 5. a plain match
    if (top && top.score >= 1) {
      let intent = STATELESS[top.intent] || top.intent;
      // small words with nothing pending: now and then turn the chat around with a question of her own
      if (['ok', 'idk_user', 'nevermind', 'yes', 'no'].includes(intent) && S.turn - S.lastAskTurn >= 3 && S.turn > 2) { const q = askSomething('ask:after-' + intent); if (q) return out(q); }
      if (intent === 'greeting' && S.turn > 1 && S.turn - S.lastAskTurn >= 3 && !S.name && !S.asked.has('name')) { const l = choose('greeting', { wantAsk: true, fresh: true }); if (l && l.asks) return out(deliver(l, 'greeting')); }
      if (TELLABLE.has(intent) && ['joke', 'fact', 'story', 'play', 'riddle', 'twister', 'secret'].includes(intent)) return out(another(intent, intent));
      if ((intent === 'bye' || intent === 'goodnight') && has('bye_soft') && (S.mood === 'sad' || (S.dayBad && !S.dayBadSaid)) && !S.byeSoft) { S.byeSoft = true; return out(say('bye_soft', intent)); }
      if ((intent === 'welcome_back' || intent === 'thanks' || (intent === 'greeting' && S.turn > 3)) && S.dayBad && !S.dayBadSaid && S.turn - S.dayBad >= 3 && has('recall_day_bad')) { S.dayBadSaid = true; return out(say('recall_day_bad', intent)); }
      if (intent === 'recall_facts') intent = 'recall_none';
      if (intent === 'recall_none' && S.lastLine && S.lastLine.intent === 'recall_none') intent = 'memory';
      if (!has(intent)) intent = n.q ? 'dontknow' : 'fallback';
      else return out(say(intent));
    }

    // 6. nothing matched: say so honestly; the second time in a row, ask her own question instead
    S.misses++;
    if (S.misses >= 2 && S.turn - S.lastAskTurn >= 2) { const q = askSomething('ask:after-miss'); if (q) { S.misses = 0; return q; } }
    if (S.misses >= 3 && (has('suggest') || has('what_can_you_do'))) { S.misses = 0; return say(has('suggest') && S.turn % 2 ? 'suggest' : 'what_can_you_do', 'miss'); }
    return say(n.q && has('dontknow') ? 'dontknow' : 'fallback', 'miss');
  }

  /** Say a line of a given intent (the page uses this for the intro and the idle nudge). */
  function pick(intent) {
    S.heard = '';
    const line = choose(has(intent) ? intent : 'fallback');
    return deliver(line, intent);
  }
  const state = () => ({ name: S.name, topic: S.topic, lastIntent: S.lastIntent, pending: S.pending, mood: S.mood, turn: S.turn, said: S.said.size, asked: [...S.asked], facts: { ...S.facts }, dayBad: S.dayBad || 0 });
  return { pick, reply, intents: Object.keys(pools), state };
}
