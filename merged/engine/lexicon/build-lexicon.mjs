// Builds lexicon/cmudict.mlex.txt from a "word PH0 PH1 ..." CMU dictionary text (first pronunciation per word).
// usage: node build-lexicon.mjs <cmudict.txt> [out]
// Format (see parseLexicon in ../speech.js): line 1 is "#mlex1 ...", other "#" lines are comments, then one word per line:
//   <P><suffix>\t<codes>
// P      one character, char code 48 + number of leading letters shared with the previous word (front coding)
// codes  one character per phone, char code 48 + index into: 24 consonants, then the 15 vowels with stress 0, 1, 2
import { readFileSync, writeFileSync } from 'node:fs';

const CONS = 'B CH D DH F G HH JH K L M N NG P R S SH T TH V W Y Z ZH'.split(' ');
const VOWELS = 'AA AE AH AO AW AY EH ER EY IH IY OW OY UH UW'.split(' ');
const code = new Map();
CONS.forEach((p, i) => code.set(p, String.fromCharCode(48 + i)));
for (let s = 0; s < 3; s++) VOWELS.forEach((p, i) => code.set(p + s, String.fromCharCode(48 + 24 + s * 15 + i)));

const [src, out = new URL('cmudict.mlex.txt', import.meta.url).pathname] = process.argv.slice(2);
const words = new Map();
for (const line of readFileSync(src, 'utf8').split('\n')) {
  if (!line || line[0] === '#' || line.startsWith(';;;')) continue;
  const parts = line.trim().split(/\s+/);
  let w = parts[0].toLowerCase();
  const k = w.indexOf('(');                       // "word(2)": alternative pronunciation, the first one wins
  if (k > 0) w = w.slice(0, k);
  if (!/^[a-z][a-z']*$/.test(w) || words.has(w)) continue;
  const enc = parts.slice(1).map(p => code.get(p));
  if (!enc.length || enc.includes(undefined)) continue;
  words.set(w, enc.join(''));
}
const sorted = [...words.keys()].sort();
const lines = [
  '#mlex1 CMU Pronouncing Dictionary, compact form: first pronunciation, front-coded words, one character per phone (stress kept).',
  '# Copyright (C) 1993-2015 Carnegie Mellon University. BSD-2-Clause, see LICENSE-cmudict.txt beside this file.',
  '# Source: cmusphinx/cmudict as redistributed by OpenIris (viewer/lexicon/cmudict.txt). Built by build-lexicon.mjs; decoded by parseLexicon in ../speech.js.'
];
let prev = '';
for (const w of sorted) {
  let n = 0;
  while (n < w.length && n < prev.length && n < 60 && w[n] === prev[n]) n++;
  lines.push(String.fromCharCode(48 + n) + w.slice(n) + '\t' + words.get(w));
  prev = w;
}
writeFileSync(out, lines.join('\n') + '\n');
console.log(sorted.length + ' words -> ' + out);
