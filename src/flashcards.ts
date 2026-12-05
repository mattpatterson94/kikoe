import { toHiragana, isJapanese, isKana } from 'wanakana';
import type { Candidate, CandidateGenerator } from './candidates/types';
import type { Correction } from './settings';

// Speech recognition frequently mishears Japanese phonemes as Latin letters or
// English words. Map known mishearings to their hiragana equivalents.
const homonyms: Record<string, string | string[]> = {
  'b': 'び',
  'ezone': 'いぞん',
  'gt': 'じき',
  'g': 'じ',
  'ec2': 'いしつ',
  'ec 2': 'いしつ',
  'ec': 'いし',
  'agar': 'あがる',
  'ol': 'おえる',
  'ob': 'おび',
  'k': 'けい',
  'c': 'し',
  'cd': 'しり',
  'ck': 'しけい',
  'ta': 'た',
  'tar': 'た',
  'tah': 'た',
  'y': 'わい',
  'uber': 'うば',
  'hulu': 'ふる',
  'canyou': 'かんゆう',
  'LINE': 'らい',

  '2': 'つ',
  '3': 'さん',
  '5': 'ご',
  '9': ['きゅう', 'く', 'くう'],
  '10': 'じゅ',
  'x': 'じゅ',
  '1000': 'せん',

  'ワーく': 'わく',
  '西国': 'さいこく',
  '帰って': 'かえって',
  'を呼ぶ': 'およぶ',
  '掌蹠': 'しょうせき',
  '件名': 'けんめい',
  '加藤': 'かとう',
  '貨物線': 'かもつせん',
  '短足': 'たんそく',
  '5回': 'ごかい',
  'けえき': 'けいき',
  '覗いて': 'のぞいて',
  '廃病': 'はいびょう',
  '正観': 'せいかん',
  '借りに': 'かりに',
  '全開': 'ぜんかい',
  '九大': 'きゅうだい',
  '最速': 'さいそく',
  '龍騎': 'りゅうき',
  '流星': 'りゅうせい',
  '京丹': 'きょうたん',
  '広陵': 'こうりょう',
  '招かれる': 'まねかれる',
  '県境': 'けんきょう',
  '胆汁': 'たんじゅう',
  '県名': 'けんめい',
  '長江': 'ちょうこう',
  '性感': 'せいかん',
  '事実': 'じりつ', // 自立 (じりつ) misheard as 事実 (じじつ) — single mora swap

  // Ateji/jukujikun whose reading has no derivable relationship to the
  // individual kanji readings, and which the bundled JMdict can't resolve.
  '台詞': 'せりふ',
  '河豚': 'ふぐ',
  '漢': 'おとこ',
  '銀杏': 'いちょう',
  '烏龍茶': 'うーろんちゃ',
};

// Common English SR mishearings mapped to the correct WaniKani meaning.
// Add entries here as you encounter new ones.
const meaningCorrections: Record<string, string> = {
  'rib cage': 'ribcage',
};

// The card being answered: question type plus the accepted answer sets.
// Built by the per-site adapters (wanikani/bunpro); answer sets may be empty
// while subjects are still loading.
export interface QuestionContext {
  type?: string | null;
  prompt?: string | null;
  category?: string | null;
  readings?: string[];
  meanings?: string[];
}

export type FailureReason = 'not-loaded' | 'wrong-type' | 'no-match' | 'ambiguous-kanji';

export interface Transcript {
  raw: string;
  matched?: string;
  reason?: FailureReason;
  type?: string;
}

export type CheckResult =
  | { success: true; answer: string; transcript: Transcript }
  | { success: false; error: boolean; message?: string; transcript: Transcript };

export interface CheckOptions {
  fuzzyMeaning?: boolean;
  corrections?: readonly (Partial<Correction> | null)[];
  // Strict mode (the strict_kanji_readings setting): a single-kanji reading
  // only counts with real evidence of which reading was said (see
  // strictKanjiEvidence). The extra-syllables half of strict mode lives in
  // app.ts, using extendsAnswer below.
  strict?: boolean;
  // Every interim transcript the recognizer showed for this utterance, oldest
  // first. Chrome often shows the kana (じょう) before settling on the kanji
  // (上), and in strict mode that kana is evidence of what was said.
  heardInterims?: readonly string[];
  // Accept a particle answer's pronunciation (わ for は). Only safe where
  // answers are grammar clozes: on WaniKani a lone は is the reading of 歯,
  // 葉 and 刃, where わ is simply wrong.
  particleSounds?: boolean;
}

// CJK ideographs, including the extension A and compatibility blocks that
// speech recognition occasionally emits.
const KANJI_RE = /[㐀-䶿一-鿿豈-﫿]/;

function containsKanji(s: string): boolean {
  return KANJI_RE.test(s);
}

function isSingleKanji(s: string): boolean {
  return [...s].length === 1 && containsKanji(s);
}

// User-defined corrections from settings: an array of { heard, intended }
// pairs. Multiple pairs may share a heard string (like the built-in
// '9': ['きゅう', 'く', 'くう'] homonym), so the lookup maps
// heard → [intended, ...]. Consulted before the built-in tables so users can
// override shipped entries. Blank or malformed pairs are skipped.
// Recognizers end utterances with a full stop or question mark whenever
// they feel like it ("Brothers." one time, "brothers" the next), so a
// correction is saved and looked up without trailing punctuation.
export function trimTrailingPunctuation(s: string): string {
  return s.trim().replace(/[\s.,!?;:。、！？]+$/u, '');
}

function correctionKey(s: string): string {
  return trimTrailingPunctuation(s).toLowerCase();
}

// The "→ answer" shown after the heard words, or nothing when the answer
// only differs from them in case or end punctuation (Brothers → brothers).
function shownAsMatch(answer: string, raw: string): string | undefined {
  return correctionKey(answer) === correctionKey(raw) ? undefined : answer;
}

function buildCorrectionLookup(pairs: readonly (Partial<Correction> | null)[] | undefined): Record<string, string[]> {
  const lookup: Record<string, string[]> = {};
  for (const pair of pairs || []) {
    const heard = correctionKey(pair?.heard ?? '');
    const intended = (pair?.intended ?? '').trim();
    if (!heard || !intended) continue;
    (lookup[heard] = lookup[heard] || []).push(intended);
  }
  return lookup;
}

// Normalise for submission: strip leading articles and trailing punctuation.
// For Japanese: collapse spaces and convert to hiragana.
// For English: keep spaces so multi-word meanings are preserved.
export function normalize(s: string): string {
  const stripped = s.toLowerCase()
    .replace(/^(a|an|the)\s+/i, '')
    .replace(/[.,!?;:]+$/, '')
    // Speech recognition groups large numbers ("600,000"); answers may not.
    .replace(/(\d),(?=\d{3}(?:\D|$))/g, '$1');
  if (isJapanese(stripped)) {
    return toHiragana(stripped.replaceAll(' ', ''));
  }
  return stripped.trim();
}

// Standard edit-distance DP. Used to mirror WaniKani's own fuzzy meaning
// matching (see fuzzyThreshold) so a near-miss answer WaniKani would accept
// isn't rejected locally before it ever reaches the server-side check.
function levenshtein(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prevRow = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const currRow = [i];
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      currRow.push(Math.min(
        prevRow[j] + 1,      // deletion
        currRow[j - 1] + 1,  // insertion
        prevRow[j - 1] + cost, // substitution
      ));
    }
    prevRow = currRow;
  }
  return prevRow[n];
}

// WaniKani's documented fuzzy-matching tolerance, scaled by answer length
// (used by userscripts like Double-Check). Verify against current WK
// behavior before changing.
function fuzzyThreshold(length: number): number {
  if (length <= 3) return 0;
  if (length <= 5) return 1;
  if (length <= 8) return 2;
  return 3;
}

// Returns the closest accepted meaning within WaniKani's edit-distance
// tolerance for its length, or null if none qualifies.
function closestFuzzyMatch(candidate: string, meanings: string[]): string | null {
  let best: string | null = null;
  let bestDistance = Infinity;
  for (const meaning of meanings) {
    const distance = levenshtein(candidate, meaning);
    if (distance <= fuzzyThreshold(meaning.length) && distance < bestDistance) {
      best = meaning;
      bestDistance = distance;
    }
  }
  return best;
}

// toHiragana expands a katakana chōonpu into a doubled vowel by default
// (ビール → びいる), but WaniKani's accepted readings keep the ー
// (びーる) — compare both forms. Shared by the reading matcher and the
// wrong-type check below.
function kanaForms(kana: string): Set<string> {
  return new Set([
    toHiragana(kana, { convertLongVowelMark: false }),
    toHiragana(kana),
  ]);
}

// Particles are spelled one way and said another: は is "wa", へ is "e", を is
// "o". Speech recognition writes what it hears, so a BunPro cloze whose answer
// is the particle は comes back as わ. The engine's ranked alternatives on the
// final result sometimes include は anyway, but the interim result carries only
// one guess, so without this the early-submit path never matches a particle
// and the user waits out the engine's trailing-silence finalization instead.
const PARTICLE_SOUNDS: Record<string, string> = { 'は': 'わ', 'へ': 'え', 'を': 'お' };

// Particles that combine with a trailing topic は (には, では, からは, …).
const TOPIC_COMBINABLE_PARTICLES = new Set(['に', 'で', 'と', 'から', 'まで', 'より', 'の', 'て']);

// The spoken form of an accepted answer that is a particle, or null. Scoped to
// answers that are unambiguously particles: elsewhere は and へ are ordinary
// syllables (はし, へや), and accepting わし for はし would grade a wrong
// reading as right. を is only ever a particle in modern spelling.
function particlePronunciation(accepted: string): string | null {
  if (PARTICLE_SOUNDS[accepted]) return PARTICLE_SOUNDS[accepted];
  if (accepted.endsWith('は') && TOPIC_COMBINABLE_PARTICLES.has(accepted.slice(0, -1))) {
    return `${accepted.slice(0, -1)}わ`;
  }
  if (accepted.includes('を')) return accepted.replaceAll('を', 'お');
  return null;
}

// Match readings independent of whether the site supplies them in hiragana or
// katakana. WaniKani readings are normally hiragana, while BunPro can expose a
// katakana answer verbatim. Return the site's canonical spelling so that the
// submitted answer is exactly one it advertised as accepted.
// With particleSounds, a particle answer also matches its spoken form.
function matchingReading(kana: string, acceptedReadings: string[], particleSounds = false): string | null {
  const candidateForms = kanaForms(kana);
  return acceptedReadings.find(accepted => {
    const spoken = particleSounds ? particlePronunciation(accepted) : null;
    const forms = [...kanaForms(accepted), ...(spoken ? kanaForms(spoken) : [])];
    return forms.some(form => candidateForms.has(form));
  }) ?? null;
}

// Strict mode's way back in for a kanji transcript. The prompt itself (say
// うえ or じょう, hear 上) proves nothing, but a different kanji the
// recognizer picked as a homophone does: hearing 城 on a 上 card means the
// user said じょう, because 城 can't be read うえ, かみ or any other reading
// of 上. So accept the transcript when its dictionary readings include an
// accepted answer and none of the prompt's other readings, i.e. when no
// wrong reading of the prompt could have produced it. Returns the accepted
// answer, or null when the transcript stays ambiguous.
function homophoneAnswer(
  raw: string,
  prompt: string,
  acceptedReadings: string[],
  candidates: Candidate[],
  transformers: CandidateGenerator[],
  particleSounds: boolean,
): string | null {
  if (!prompt || raw === prompt) return null;
  const heard = dictionaryReadings(candidates);
  if (!heard.length) return null;
  const wrong = dictionaryReadings(generateCandidates(transformers, prompt))
    .filter(r => !matchingReading(r, acceptedReadings, particleSounds));
  if (heard.some(r => matchingReading(r, wrong))) return null;
  for (const r of heard) {
    const answer = matchingReading(r, acceptedReadings, particleSounds);
    if (answer) return answer;
  }
  return null;
}

// What strict mode concluded about a kanji transcript on a single-kanji
// card: the accepted answer it proves, proof that a wrong reading was said,
// or null when it proves neither (the transcript stays ambiguous).
type Evidence = { answer: string } | { wrong: true } | null;

function evidenceFor(reading: string, acceptedReadings: string[], particleSounds: boolean): Evidence {
  const answer = matchingReading(reading, acceptedReadings, particleSounds);
  return answer ? { answer } : { wrong: true };
}

// Kana the recognizer showed live before writing the kanji. Only an interim
// that the final kanji can actually be read as counts, so the kana じょう
// followed by a final 上手 (the user went on to say じょうず) proves nothing
// about 上. The latest such interim wins: earlier ones are partial words.
function interimKanaEvidence(
  heardInterims: readonly string[],
  candidates: Candidate[],
  acceptedReadings: string[],
  particleSounds: boolean,
): Evidence {
  const finalReadings = dictionaryReadings(candidates);
  if (!finalReadings.length) return null;
  for (const interim of [...heardInterims].reverse()) {
    const kana = trimTrailingPunctuation(interim).replaceAll(' ', '');
    if (!kana || !isKana(kana)) continue;
    if (!matchingReading(kana, finalReadings)) continue;
    return evidenceFor(kana, acceptedReadings, particleSounds);
  }
  return null;
}

// Each kana's rendaku forms: か → が, は → ば and ぱ.
const VOICED: Record<string, string[]> = Object.fromEntries(
  ['かが', 'きぎ', 'くぐ', 'けげ', 'こご', 'さざ', 'しじ', 'すず', 'せぜ', 'そぞ',
    'ただ', 'ちぢ', 'つづ', 'てで', 'とど', 'はばぱ', 'ひびぴ', 'ふぶぷ', 'へべぺ', 'ほぼぽ']
    .map(group => [group[0], [...group.slice(1)]]),
);

// The ways a kanji's reading can be spelled inside a compound: rendaku
// voices its first kana unless it starts the word (屋上 keeps じょう, but
// 本棚's 棚 is だな), and a final く/つ/ち/き can double into っ unless it
// ends the word (学校 is がっこう).
function readingInCompound(reading: string, atStart: boolean, atEnd: boolean): string[] {
  const forms = [reading];
  if (!atStart) {
    for (const v of VOICED[reading[0]] ?? []) forms.push(v + reading.slice(1));
  }
  if (!atEnd && /[くつちき]$/.test(reading)) {
    for (const f of [...forms]) forms.push(`${f.slice(0, -1)}っ`);
  }
  return forms;
}

// Strict mode's way to say which reading is meant: a word that uses it, then
// の, then the reading, as in 屋上の上 or じょうずのじょう. A kana tail is
// itself what was said. A kanji tail (the prompt again) is resolved through
// the word: the prompt readings that fit the word's dictionary reading at the
// prompt's position. That only proves something when they all agree, so a
// word with several readings (上手: じょうず, うわて, かみて) stays ambiguous.
const CARRIER_RE = /^(.+?)\s*の\s*(.+)$/u;

function carrierEvidence(
  raw: string,
  prompt: string,
  acceptedReadings: string[],
  transformers: CandidateGenerator[],
  particleSounds: boolean,
): Evidence {
  const m = CARRIER_RE.exec(raw.replace(/[。、]/g, ''));
  if (!m || !prompt) return null;
  const [, word, tail] = m;
  const promptReadings = [
    ...dictionaryReadings(generateCandidates(transformers, prompt)),
    ...acceptedReadings.map(r => toHiragana(r)),
  ];
  if (isKana(tail)) {
    return matchingReading(tail, promptReadings) ? evidenceFor(tail, acceptedReadings, particleSounds) : null;
  }
  if (tail !== prompt) return null;
  const chars = [...word];
  const index = chars.indexOf(prompt);
  if (chars.length < 2 || index < 0) return null;
  const atStart = index === 0;
  const atEnd = index === chars.length - 1;
  const wordReadings = generateCandidates(transformers, word)
    .filter(c => c.type === 'dictionary' && isKana(c.data))
    .map(c => toHiragana(c.data));
  if (!wordReadings.length) return null;
  const fitsReading = (w: string, forms: string[]) => forms.some(f =>
    atStart ? w.startsWith(f) : atEnd ? w.endsWith(f) : w.slice(1, -1).includes(f));
  const readings = [...new Set(promptReadings)].filter(Boolean);
  // Every way the word can be read has to be explained by some reading of
  // the prompt, or the user may have said one that isn't: 今日 is きょう as
  // well as こんにち, and きょう says nothing about 日.
  const fits = new Set<string>();
  for (const w of wordReadings) {
    // A reading spelled as-is beats one that needs a sound change to fit:
    // 屋上 (おくじょう) is じょう, not しょう voiced to じょう.
    const exact = readings.filter(r => fitsReading(w, [r]));
    const fitting = exact.length ? exact : readings.filter(r => fitsReading(w, readingInCompound(r, atStart, atEnd)));
    if (!fitting.length) return null;
    for (const r of fitting) fits.add(r);
  }
  if (!fits.size) return null;
  const accepted = [...fits].filter(r => matchingReading(r, acceptedReadings, particleSounds));
  if (accepted.length === fits.size) return evidenceFor(accepted[0], acceptedReadings, particleSounds);
  if (accepted.length === 0) return { wrong: true };
  return null;
}

// Strict mode's evidence for a kanji transcript, strongest first: a different
// kanji that only the accepted reading could produce, kana shown live before
// the kanji, or a carrier word (屋上の上).
function strictKanjiEvidence(
  raw: string,
  prompt: string,
  acceptedReadings: string[],
  candidates: Candidate[],
  transformers: CandidateGenerator[],
  particleSounds: boolean,
  heardInterims: readonly string[],
): Evidence {
  const homophone = homophoneAnswer(raw, prompt, acceptedReadings, candidates, transformers, particleSounds);
  if (homophone) return { answer: homophone };
  return carrierEvidence(raw, prompt, acceptedReadings, transformers, particleSounds)
    ?? (raw === prompt || isSingleKanji(raw)
      ? interimKanaEvidence(heardInterims, candidates, acceptedReadings, particleSounds)
      : null);
}

// Whether `said` is `expected` with more after it. Saying the answer again
// (かか for か) doesn't count: a lone short syllable often isn't recognized
// until something follows it, so repeating it is how users get it heard.
function saidMoreThan(said: string, expected: string): boolean {
  if (said.length <= expected.length || !said.startsWith(expected)) return false;
  return said !== expected.repeat(said.length / expected.length);
}

// Whether a transcript is the accepted answer with more said after it: the
// matched おとな when the user went on to say おとなしい, or "child" heard as
// "childhood". Strict mode uses this to stop an early match (an interim, or a
// lower-ranked alternative) from grading a longer, different answer as right.
export function extendsAnswer(
  context: QuestionContext,
  transformers: CandidateGenerator[],
  answer: string,
  transcript: string,
  { particleSounds = false }: { particleSounds?: boolean } = {},
): boolean {
  const raw = trimTrailingPunctuation(transcript);
  if (!raw || !answer) return false;
  if (context.type === 'reading') {
    const spoken = particleSounds ? particlePronunciation(answer) : null;
    const answerForms = [...kanaForms(answer), ...(spoken ? kanaForms(spoken) : [])];
    const heard = generateCandidates(transformers, raw.replaceAll(' ', ''))
      .map(c => c.data)
      .filter(d => isKana(d));
    for (const f of kanaForms(raw)) if (isKana(f)) heard.push(f);
    return heard.some(h => [...kanaForms(h)].some(hf =>
      answerForms.some(a => saidMoreThan(hf, a))));
  }
  const said = normalize(raw).replaceAll(' ', '');
  const expected = normalize(answer).replaceAll(' ', '');
  return !!expected && saidMoreThan(said.replace(/[.,!?;:'"-]/g, ''), expected);
}

// The kana readings the dictionary lists for a transcript, without the
// fuzzy, split or compound guesses the other transformers add.
function dictionaryReadings(candidates: Candidate[]): string[] {
  return candidates.filter(c => c.type === 'dictionary' && isKana(c.data)).map(c => c.data);
}

// Whether any candidate resolves to one of the accepted readings — used to
// detect a meaning-question answer that was actually the reading (or vice
// versa), so the failure can be reported as "wrong type" instead of a bare
// non-match.
function matchesAnyReading(
  candidates: Candidate[],
  acceptedReadings: string[],
  customLookup: Record<string, string[]> = {},
): boolean {
  if (!acceptedReadings.length) return false;
  for (const c of candidates) {
    if (isKana(c.data)) {
      if (matchingReading(c.data, acceptedReadings)) return true;
    }
    for (const intended of customLookup[correctionKey(c.data)] || []) {
      if (matchingReading(intended, acceptedReadings)) return true;
    }
    const h = homonyms[c.data.toLowerCase()];
    const hReadings = Array.isArray(h) ? h : (h ? [h] : []);
    if (hReadings.some(r => matchingReading(r, acceptedReadings))) return true;
  }
  return false;
}

// Whether any candidate resolves to one of the accepted meanings — the
// meaning-side counterpart of matchesAnyReading, used for the same wrong-type
// detection on reading questions.
function matchesAnyMeaning(
  candidates: Candidate[],
  normalizedMeanings: string[],
  customLookup: Record<string, string[]> = {},
): boolean {
  if (!normalizedMeanings.length) return false;
  for (const c of candidates) {
    const custom = customLookup[correctionKey(c.data)] || [];
    const corrected = meaningCorrections[c.data.toLowerCase()] ?? c.data;
    for (const text of [...custom, corrected]) {
      const norm = normalize(text);
      if (normalizedMeanings.includes(norm)) return true;
      if (normalizedMeanings.includes(norm.replaceAll(' ', ''))) return true;
    }
  }
  return false;
}

// Classifies why a failed match happened, so the UI can show something more
// useful than a bare rejection:
// - 'not-loaded': subjects haven't arrived yet (both answer sets are empty).
// - 'wrong-type': the candidate matches the *other* answer set (e.g. spoke
//   the meaning on a reading question) — the most actionable case.
// - 'no-match': heard something, but nothing matched either answer set.
function failureReason(
  candidates: Candidate[],
  context: QuestionContext,
  customLookup: Record<string, string[]> = {},
): FailureReason {
  const readings = context.readings || [];
  const meanings = context.meanings || [];
  if (readings.length === 0 && meanings.length === 0) return 'not-loaded';
  if (context.type === 'reading' && matchesAnyMeaning(candidates, meanings.map(normalize), customLookup)) {
    return 'wrong-type';
  }
  if ((context.type === 'meaning' || context.type === 'name') && matchesAnyReading(candidates, readings, customLookup)) {
    return 'wrong-type';
  }
  return 'no-match';
}

function generateCandidates(transformers: CandidateGenerator[], raw: string): Candidate[] {
  const candidates: Candidate[] = [{ type: 'raw', data: raw }];
  const byOrder = new Map<number, CandidateGenerator[]>();
  for (const t of transformers) {
    const group = byOrder.get(t.order);
    if (group) {
      group.push(t);
    } else {
      byOrder.set(t.order, [t]);
    }
  }
  const keys = [...byOrder.keys()].sort((a, b) => a - b);
  for (const key of keys) {
    const ts = byOrder.get(key) ?? [];
    const newCandidates: Candidate[] = [];
    for (const t of ts) {
      for (const c of candidates) {
        newCandidates.push(...t.getCandidates(c.data));
      }
    }
    candidates.push(...newCandidates);
  }
  return candidates;
}

// Prepare the best answer to submit to WaniKani for server-side validation.
// For reading questions: find the first Japanese candidate (converted to
// hiragana). The homonym table handles common speech-recognition mishearings
// (e.g. "b" → "び"). For meaning/name questions: submit normalised English.
export function checkAnswer(
  context: QuestionContext,
  transformers: CandidateGenerator[],
  transcript: string,
  opts: CheckOptions = {},
): CheckResult {
  // Some recognizers (iOS SpeechTranscriber) end every final with a full
  // stop, and 麦。 or 大人。 would otherwise miss the dictionary entirely.
  const raw = trimTrailingPunctuation(transcript);
  const { type } = context;
  const { fuzzyMeaning = false, corrections = [], strict = false, particleSounds = false, heardInterims = [] } = opts;
  const customLookup = buildCorrectionLookup(corrections);
  const candidates = generateCandidates(transformers, raw);

  if (type === 'reading') {
    const acceptedReadings = (context.readings || []);

    // When the prompt is a single kanji, the question *is* which reading to
    // produce, so a transcript that came back as kanji can't answer it.
    // Japanese speech recognition writes spoken readings back as kanji (say
    // うえ or じょう, hear 上), and the dictionary transformers then expand
    // that kanji into every reading it has — one of which is always the
    // accepted one. Matching on that grades the card correct whichever
    // reading was actually spoken. The kana is the only evidence of what the
    // user said, so when strict mode is on, require it rather than
    // reconstructing a reading from the prompt character. This covers kanji
    // cards and one-kanji vocabulary (上 うえ, 人 ひと, 日 ひ), which have the
    // same ambiguity. Longer vocabulary is unaffected: the recogniser picking
    // 大人 is itself evidence the user said おとな.
    const singleKanjiPrompt = context.category === 'kanji' || isSingleKanji(context.prompt ?? '');
    if (strict && singleKanjiPrompt && containsKanji(raw)) {
      // A *different* kanji, a kana interim or a carrier word can still be
      // evidence (see strictKanjiEvidence).
      const evidence = strictKanjiEvidence(raw, context.prompt ?? '', acceptedReadings, candidates, transformers, particleSounds, heardInterims);
      if (evidence && 'answer' in evidence) {
        return { success: true, answer: evidence.answer, transcript: { raw, matched: evidence.answer } };
      }
      return {
        success: false,
        error: false,
        transcript: { raw, reason: evidence ? 'no-match' : 'ambiguous-kanji', type: 'reading' },
      };
    }

    for (const c of candidates) {
      // isKana is strict: only pure hiragana/katakana passes.
      // isJapanese would also match kanji, but toHiragana can't convert kanji
      // to kana — submitting kanji would always be rejected by WaniKani.
      if (isKana(c.data)) {
        const answer = matchingReading(c.data, acceptedReadings, particleSounds);
        if (answer) {
          return {
            success: true,
            answer,
            transcript: { raw, matched: shownAsMatch(answer, raw) },
          };
        }
      }
      // User corrections first, so they can override the built-in homonyms.
      // kanaForms also converts a romaji intended value ("shiri" → しり).
      for (const intended of customLookup[correctionKey(c.data)] || []) {
        const answer = matchingReading(intended, acceptedReadings, particleSounds);
        if (answer) {
          return { success: true, answer, transcript: { raw, matched: answer } };
        }
      }
      const h = homonyms[c.data.toLowerCase()];
      const readings = Array.isArray(h) ? h : (h ? [h] : []);
      const matched = readings.map(reading => matchingReading(reading, acceptedReadings, particleSounds)).find(Boolean);
      if (matched) {
        return { success: true, answer: matched, transcript: { raw, matched } };
      }
    }
    // An accepted answer that isn't kana at all (a BunPro cloze of "600000")
    // can only match the transcript literally, give or take the punctuation
    // and digit grouping the recognizer adds.
    const literal = acceptedReadings.find(accepted => normalize(accepted) === normalize(raw));
    if (literal) {
      return { success: true, answer: literal, transcript: { raw } };
    }
    // Fallback: try converting raw (works for romaji like "shita" → "した").
    for (const fallback of kanaForms(raw)) {
      const answer = isKana(fallback) ? matchingReading(fallback, acceptedReadings, particleSounds) : null;
      if (answer) {
        return { success: true, answer, transcript: { raw } };
      }
    }
    // A carrier said all in kana (じょうずのじょう) never reaches the kanji
    // branch above, but its kana tail is just as much evidence.
    if (strict && singleKanjiPrompt) {
      const evidence = carrierEvidence(raw, context.prompt ?? '', acceptedReadings, transformers, particleSounds);
      if (evidence && 'answer' in evidence) {
        return { success: true, answer: evidence.answer, transcript: { raw, matched: evidence.answer } };
      }
    }
    return {
      success: false,
      error: false,
      transcript: { raw, reason: failureReason(candidates, context, customLookup), type: 'reading' },
    };
  }

  if (type === 'meaning' || type === 'name') {
    const normalizedMeanings = (context.meanings || []).map(normalize);

    // Returns the string that should actually be submitted, or null if
    // nothing matches. Compound words ("rib cage") and spelled-out letters
    // ("e a r") both match only after removing spaces — submit that
    // space-free form, not the spaced candidate, or WaniKani rejects it.
    // Exact match is always tried first; fuzzy matching (when enabled) only
    // kicks in as a fallback, and submits the canonical accepted meaning
    // rather than the misheard candidate — the server-side check is what
    // actually grades, so submitting anything else it might reject is unsafe.
    function matchingAnswer(norm: string): string | null {
      if (normalizedMeanings.length === 0) return null;
      if (normalizedMeanings.includes(norm)) return norm;
      const compact = norm.replaceAll(' ', '');
      if (normalizedMeanings.includes(compact)) return compact;
      if (fuzzyMeaning) {
        const fuzzy = closestFuzzyMatch(norm, normalizedMeanings) ?? closestFuzzyMatch(compact, normalizedMeanings);
        if (fuzzy) return fuzzy;
      }
      return null;
    }

    for (const c of candidates) {
      // Apply SR corrections before normalizing — user corrections first,
      // so they can override the built-in table.
      const custom = customLookup[correctionKey(c.data)] || [];
      const corrected = meaningCorrections[c.data.toLowerCase()] ?? c.data;
      for (const text of [...custom, corrected]) {
        const norm = normalize(text);
        const answer = matchingAnswer(norm);
        if (answer !== null) {
          return {
            success: true,
            answer,
            transcript: { raw, matched: shownAsMatch(answer, raw) },
          };
        }
      }
    }
    // No candidate matched — don't submit.
    return {
      success: false,
      error: false,
      transcript: { raw, reason: failureReason(candidates, context, customLookup), type },
    };
  }

  return {
    success: false,
    error: true,
    message: 'unknown question type',
    transcript: { raw: '!! unknown type !!' },
  };
}
