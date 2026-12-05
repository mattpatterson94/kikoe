import { checkAnswer, extendsAnswer, normalize, trimTrailingPunctuation } from '../src/flashcards';
import type { CheckResult } from '../src/flashcards';
import type { Dictionary } from '../src/dict';
import { ToHiragana } from '../src/candidates/to_hiragana';
import { BasicDictionary } from '../src/candidates/basic_dictionary';
import { FuzzyVowels } from '../src/candidates/fuzzy_vowels';
import { ConvertWo } from '../src/candidates/convert_wo';
import { CompoundDictionary } from '../src/candidates/compound_dictionary';
import { SplitDictionary } from '../src/candidates/split_dictionary';
import { Numerals } from '../src/candidates/numerals';

// Vitest's expect() can't narrow the CheckResult union, so success-only
// fields (answer) and failure-only fields (error, message) need these
// asserting helpers before they can be read.
function expectSuccess(r: CheckResult): asserts r is Extract<CheckResult, { success: true }> {
  expect(r.success).toBe(true);
}

function expectFailure(r: CheckResult): asserts r is Extract<CheckResult, { success: false }> {
  expect(r.success).toBe(false);
}

const dictionary: Dictionary = {
  'せんだい': [
    { type: 'word', kana: ['せんだい'] },
    { type: 'word', kana: ['せんだい'] },
  ],
};

function makeTransformers(dict: Dictionary = {}) {
  return [new ToHiragana(), new BasicDictionary(dict)];
}

// ── normalize ─────────────────────────────────────────────────────────────────

describe('normalize', () => {
  test('strips leading article "the"', () => {
    expect(normalize('the village')).toBe('village');
  });

  test('strips leading article "a"', () => {
    expect(normalize('a dog')).toBe('dog');
  });

  test('strips trailing punctuation', () => {
    expect(normalize('village.')).toBe('village');
  });

  test('lowercases English', () => {
    expect(normalize('Cold Hearted')).toBe('cold hearted');
  });

  test('preserves spaces in multi-word English meanings', () => {
    expect(normalize('put on clothes')).toBe('put on clothes');
  });

  test('converts Japanese to hiragana and removes spaces', () => {
    expect(normalize('センダイ')).toBe('せんだい');
  });
});

// ── Meaning questions ─────────────────────────────────────────────────────────

describe('meaning questions', () => {
  test('returns normalised English text when it matches a meaning', () => {
    const ctx = { type: 'meaning', prompt: '薄情', category: 'vocabulary', meanings: ['Cold Hearted', 'Coldhearted'] };
    const r = checkAnswer(ctx, makeTransformers(), 'Cold Hearted');
    expectSuccess(r);
    expect(r.answer).toBe('cold hearted');
  });

  test('shows no "→ answer" when the answer only differs in case or end punctuation', () => {
    const ctx = { type: 'meaning', prompt: '兄弟', category: 'vocabulary', meanings: ['Brothers'] };
    const r = checkAnswer(ctx, makeTransformers(), 'Brothers.');
    expectSuccess(r);
    expect(r.answer).toBe('brothers');
    expect(r.transcript.matched).toBeUndefined();
  });

  test('still shows "→ answer" when matching changed the words', () => {
    const ctx = { type: 'meaning', prompt: '村', category: 'vocabulary', meanings: ['village'] };
    const r = checkAnswer(ctx, makeTransformers(), 'The village');
    expectSuccess(r);
    expect(r.transcript.matched).toBe('village');
  });

  test('strips leading article before matching', () => {
    const ctx = { type: 'meaning', prompt: '村', category: 'vocabulary', meanings: ['village'] };
    const r = checkAnswer(ctx, makeTransformers(), 'the village');
    expectSuccess(r);
    expect(r.answer).toBe('village');
  });

  test('preserves spaces in multi-word answers', () => {
    const ctx = { type: 'meaning', meanings: ['put on clothes'] };
    const r = checkAnswer(ctx, makeTransformers(), 'put on clothes');
    expectSuccess(r);
    expect(r.answer).toBe('put on clothes');
  });

  test('does not submit when answer does not match any meaning', () => {
    const ctx = { type: 'meaning', meanings: ['wheat'] };
    const r = checkAnswer(ctx, makeTransformers(), 'wait');
    expect(r.success).toBe(false);
  });

  test('does not submit when meanings list is empty (subjects not yet loaded)', () => {
    const ctx = { type: 'meaning', meanings: [] };
    const r = checkAnswer(ctx, makeTransformers(), 'anything');
    expect(r.success).toBe(false);
  });

  test('matches compound word with space ("rib cage" → "ribcage")', () => {
    const ctx = { type: 'meaning', meanings: ['ribcage'] };
    const r = checkAnswer(ctx, makeTransformers(), 'rib cage');
    expectSuccess(r);
    expect(r.answer).toBe('ribcage');
  });

  // Bug reproduction: spelling out a short word ("e a r") makes speech
  // recognition return it as separate space-separated letters. The compact
  // form matched, but the spaced candidate was submitted, which WaniKani
  // rejects.
  test('REGRESSION: submits the compact form for spelled-out letters ("e a r" → "ear")', () => {
    const ctx = { type: 'meaning', prompt: '耳', meanings: ['ear'] };
    const r = checkAnswer(ctx, makeTransformers(), 'e a r');
    expectSuccess(r);
    expect(r.answer).toBe('ear');
  });
});

// ── Fuzzy meaning matching (WaniKani parity) ─────────────────────────────────

describe('fuzzy meaning matching', () => {
  test('is off by default — a near-miss does not submit', () => {
    const ctx = { type: 'meaning', meanings: ['coldhearted'] };
    const r = checkAnswer(ctx, makeTransformers(), 'coldhearte');
    expect(r.success).toBe(false);
  });

  test('accepts a near-miss within tolerance when enabled, and submits the canonical meaning', () => {
    const ctx = { type: 'meaning', meanings: ['coldhearted'] };
    const r = checkAnswer(ctx, makeTransformers(), 'coldhearte', { fuzzyMeaning: true });
    expectSuccess(r);
    expect(r.answer).toBe('coldhearted');
  });

  test('rejects a candidate beyond tolerance even when enabled', () => {
    const ctx = { type: 'meaning', meanings: ['coldhearted'] };
    const r = checkAnswer(ctx, makeTransformers(), 'warmhearted', { fuzzyMeaning: true });
    expect(r.success).toBe(false);
  });

  // Boundary: 3 chars → 0 tolerance (exact only), 4-5 → 1, 6-8 → 2, 9+ → 3.
  test('boundary: 3-char meaning requires an exact match (0 tolerance)', () => {
    const ctx = { type: 'meaning', meanings: ['dog'] };
    expect(checkAnswer(ctx, makeTransformers(), 'dog', { fuzzyMeaning: true }).success).toBe(true);
    expect(checkAnswer(ctx, makeTransformers(), 'dob', { fuzzyMeaning: true }).success).toBe(false);
  });

  test('boundary: 4-char meaning tolerates 1 edit, not 2', () => {
    const ctx = { type: 'meaning', meanings: ['frog'] };
    expect(checkAnswer(ctx, makeTransformers(), 'frag', { fuzzyMeaning: true }).success).toBe(true);
    expect(checkAnswer(ctx, makeTransformers(), 'frab', { fuzzyMeaning: true }).success).toBe(false);
  });

  test('boundary: 5-char meaning tolerates 1 edit, not 2', () => {
    const ctx = { type: 'meaning', meanings: ['horse'] };
    expect(checkAnswer(ctx, makeTransformers(), 'horve', { fuzzyMeaning: true }).success).toBe(true);
    expect(checkAnswer(ctx, makeTransformers(), 'horvz', { fuzzyMeaning: true }).success).toBe(false);
  });

  test('boundary: 6-char meaning tolerates 2 edits, not 3', () => {
    const ctx = { type: 'meaning', meanings: ['rabbit'] };
    expect(checkAnswer(ctx, makeTransformers(), 'rabbiz', { fuzzyMeaning: true }).success).toBe(true);
    expect(checkAnswer(ctx, makeTransformers(), 'rzzziz', { fuzzyMeaning: true }).success).toBe(false);
  });

  test('boundary: 8-char meaning tolerates 2 edits, not 3', () => {
    const ctx = { type: 'meaning', meanings: ['elephant'] };
    expect(checkAnswer(ctx, makeTransformers(), 'elephont', { fuzzyMeaning: true }).success).toBe(true);
    expect(checkAnswer(ctx, makeTransformers(), 'ezzphont', { fuzzyMeaning: true }).success).toBe(false);
  });

  test('boundary: 9-char meaning tolerates 3 edits, not 4', () => {
    const ctx = { type: 'meaning', meanings: ['blackbird'] };
    expect(checkAnswer(ctx, makeTransformers(), 'blzckbard', { fuzzyMeaning: true }).success).toBe(true);
    expect(checkAnswer(ctx, makeTransformers(), 'blzzkzzrd', { fuzzyMeaning: true }).success).toBe(false);
  });

  test('applies to name questions (radicals) as well as meanings', () => {
    const ctx = { type: 'name', meanings: ['ground'] };
    const r = checkAnswer(ctx, makeTransformers(), 'grond', { fuzzyMeaning: true });
    expectSuccess(r);
    expect(r.answer).toBe('ground');
  });

  test('never applies to reading questions, even when enabled', () => {
    const ctx = { type: 'reading', prompt: '仙台', readings: ['せんだい'] };
    const r = checkAnswer(ctx, makeTransformers(), 'せんだig', { fuzzyMeaning: true });
    expect(r.success).toBe(false);
  });

  test('picks the closest meaning when multiple are within tolerance', () => {
    const ctx = { type: 'meaning', meanings: ['horse', 'house'] };
    const r = checkAnswer(ctx, makeTransformers(), 'horse', { fuzzyMeaning: true });
    expectSuccess(r);
    expect(r.answer).toBe('horse');
  });
});

// ── Reading questions ─────────────────────────────────────────────────────────

describe('reading questions', () => {
  const ctx = { type: 'reading', prompt: '仙台', category: 'vocabulary', readings: ['せんだい'] };

  test('returns hiragana when input is already hiragana', () => {
    const r = checkAnswer(ctx, makeTransformers(dictionary), 'せんだい');
    expectSuccess(r);
    expect(r.answer).toBe('せんだい');
  });

  test.each(['仙台。', 'せんだい。', '仙台！'])('ignores the full stop iOS adds to %s', (heard) => {
    const dict: Dictionary = { '仙台': [{ type: 'word', kana: ['せんだい'] }] };
    const r = checkAnswer(ctx, makeTransformers(dict), heard);
    expectSuccess(r);
    expect(r.answer).toBe('せんだい');
  });

  test('converts katakana input to hiragana', () => {
    const r = checkAnswer(ctx, makeTransformers(dictionary), 'センダイ');
    expectSuccess(r);
    expect(r.answer).toBe('せんだい');
  });

  test('REGRESSION: matches a BunPro katakana answer and preserves its canonical script', () => {
    const ctx = { type: 'reading', prompt: 'bunpro:katakana', readings: ['カタカナ'] };
    const r = checkAnswer(ctx, makeTransformers(), 'カタカナ');
    expectSuccess(r);
    expect(r.answer).toBe('カタカナ');
  });

  test('REGRESSION: matches hiragana speech against a BunPro katakana answer', () => {
    const ctx = { type: 'reading', prompt: 'bunpro:katakana', readings: ['カタカナ'] };
    const r = checkAnswer(ctx, makeTransformers(), 'かたかな');
    expectSuccess(r);
    expect(r.answer).toBe('カタカナ');
  });

  // Speech recognition writes particles as they sound (は → わ), so a BunPro
  // cloze answered with a particle never matched until the final result's
  // lower-ranked alternatives happened to include the particle spelling.
  describe('particle pronunciations (particleSounds)', () => {
    const particle = (readings: string[]) => ({ type: 'reading', prompt: 'bunpro:particle', readings });

    test.each([
      [['は'], 'わ', 'は'],
      [['へ'], 'え', 'へ'],
      [['を'], 'お', 'を'],
      [['を'], 'o', 'を'],
      [['には'], 'にわ', 'には'],
      [['では'], 'dewa', 'では'],
      [['からは'], 'からわ', 'からは'],
      [['をも'], 'おも', 'をも'],
    ])('accepted %j matches spoken "%s"', (readings, heard, expected) => {
      const r = checkAnswer(particle(readings), makeTransformers(), heard, { particleSounds: true });
      expectSuccess(r);
      expect(r.answer).toBe(expected);
    });

    test('the particle spelling itself still matches', () => {
      const r = checkAnswer(particle(['は']), makeTransformers(), 'は', { particleSounds: true });
      expectSuccess(r);
      expect(r.answer).toBe('は');
    });

    test('off by default, so WaniKani does not accept わ for 歯 (は)', () => {
      const ctx = { type: 'reading', prompt: '歯', category: 'vocabulary', readings: ['は'] };
      expectFailure(checkAnswer(ctx, makeTransformers(), 'わ'));
    });

    test.each([
      [['はし'], 'わし'],
      [['へや'], 'えや'],
      [['はは'], 'はわ'],
    ])('accepted %j does not match "%s": は/へ inside a word are not particles', (readings, heard) => {
      expectFailure(checkAnswer(particle(readings), makeTransformers(), heard, { particleSounds: true }));
    });
  });

  // Bug reproduction: SR returns kanji (何月) for a compound JMdict doesn't
  // list, so no whole-word lookup can produce the kana reading.
  test('REGRESSION: converts kanji compounds missing from JMdict (何月 → なんがつ)', () => {
    const dict: Dictionary = {
      '何': [
        { type: 'word', kana: ['なに', 'ナニ'] },
        { type: 'character', readings: [
          { value: 'カ' }, { value: 'なに' }, { value: 'なん-' },
        ] },
      ],
      '月': [
        { type: 'character', readings: [
          { value: 'ゲツ' }, { value: 'ガツ' }, { value: 'つき' },
        ] },
      ],
    };
    const transformers = [...makeTransformers(dict), new CompoundDictionary(dict)];
    const ctx = { type: 'reading', prompt: '何月', category: 'vocabulary', readings: ['なんがつ'] };
    const r = checkAnswer(ctx, transformers, '何月');
    expectSuccess(r);
    expect(r.answer).toBe('なんがつ');
  });

  // Bug reproduction: speech recognition returns the digit form of
  // day-of-month counters (6日), which have irregular readings (むいか, not
  // ろくにち) only derivable via a whole-word dictionary lookup on the
  // kansuji-converted kanji form.
  test('REGRESSION: converts a digit-form day counter to its irregular reading (6日 → むいか)', () => {
    const dict: Dictionary = { '六日': [{ type: 'word', kana: ['むいか'] }] };
    const transformers = [...makeTransformers(dict), new Numerals(dict)];
    const ctx = { type: 'reading', prompt: '6日', category: 'vocabulary', readings: ['むいか'] };
    const r = checkAnswer(ctx, transformers, '6日');
    expectSuccess(r);
    expect(r.answer).toBe('むいか');
  });

  // Bug reproduction: speech recognition writes 三十代 as 30代. Numerals
  // turned that into 三十代, but in the same stage as the dictionary
  // transformers, so nothing ever converted its kanji form to kana.
  test('REGRESSION: reads a digit-form compound through the dictionary (30代 → さんじゅうだい)', () => {
    const dict: Dictionary = {
      '三': [{ type: 'character', readings: [{ value: 'サン' }, { value: 'み' }] }],
      '十': [{ type: 'character', readings: [{ value: 'ジュウ' }, { value: 'とお' }] }],
      '代': [{ type: 'character', readings: [{ value: 'ダイ' }, { value: 'よ' }] }],
    };
    const transformers = [...makeTransformers(dict), new CompoundDictionary(dict), new Numerals(dict)];
    const ctx = { type: 'reading', prompt: '三十代', category: 'vocabulary', readings: ['さんじゅうだい'] };
    const r = checkAnswer(ctx, transformers, '30代');
    expectSuccess(r);
    expect(r.answer).toBe('さんじゅうだい');
  });

  // Bug reproduction: wanakana's toHiragana expands a katakana chōonpu into a
  // doubled vowel (ビール → びいる), but WaniKani's accepted reading keeps
  // the ー (びーる), so the candidate could never match.
  test('REGRESSION: keeps the chōonpu when comparing katakana readings (ビール → びーる)', () => {
    const ctx = { type: 'reading', prompt: 'ビール', category: 'vocabulary', readings: ['びーる'] };
    const r = checkAnswer(ctx, makeTransformers(), 'ビール');
    expectSuccess(r);
    expect(r.answer).toBe('びーる');
  });

  test('REGRESSION: chōonpu preserved through a kanji+katakana split (生ビール → なまびーる)', () => {
    const dict: Dictionary = {
      '生': [
        { type: 'character', readings: [
          { value: 'セイ' }, { value: 'なま' },
        ] },
      ],
    };
    const transformers = [...makeTransformers(dict), new SplitDictionary(dict)];
    const ctx = { type: 'reading', prompt: '生ビール', category: 'vocabulary', readings: ['なまびーる'] };
    const r = checkAnswer(ctx, transformers, '生ビール');
    expectSuccess(r);
    expect(r.answer).toBe('なまびーる');
  });

  // Bug reproduction: ateji/jukujikun readings (台詞 → せりふ) have no
  // relationship to the individual kanji readings, so no dictionary
  // combination can derive them — they live in the hardcoded homonym table.
  test('REGRESSION: resolves ateji from the homonym table (台詞 → せりふ)', () => {
    const r = checkAnswer({ type: 'reading', prompt: '台詞', readings: ['せりふ'] }, makeTransformers(), '台詞');
    expectSuccess(r);
    expect(r.answer).toBe('せりふ');
  });

  test('REGRESSION: resolves ateji with a chōonpu reading (烏龍茶 → うーろんちゃ)', () => {
    const r = checkAnswer({ type: 'reading', prompt: '烏龍茶', readings: ['うーろんちゃ'] }, makeTransformers(), '烏龍茶');
    expectSuccess(r);
    expect(r.answer).toBe('うーろんちゃ');
  });

  test('uses homonym table for mishearings ("b" → "び")', () => {
    const r = checkAnswer({ type: 'reading', prompt: '美', readings: ['び'] }, makeTransformers(), 'b');
    expectSuccess(r);
    expect(r.answer).toBe('び');
  });

  // Bug reproduction: SR misheard 自立 (じりつ) as the real word 事実 (じじつ)
  // — a one-mora phonetic slip that resolves to a different valid word, so
  // no dictionary lookup or transformer could recover it on its own.
  test('REGRESSION: uses homonym table for "事実" misheard for 自立 (じりつ)', () => {
    const r = checkAnswer({ type: 'reading', prompt: '自立', readings: ['じりつ'] }, makeTransformers(), '事実');
    expectSuccess(r);
    expect(r.answer).toBe('じりつ');
  });

  test('uses homonym table for short "ta" reading', () => {
    const r = checkAnswer({ type: 'reading', prompt: '田', readings: ['た'] }, makeTransformers(), 'ta');
    expectSuccess(r);
    expect(r.answer).toBe('た');
  });

  test('uses homonym table for "ta" heard as English-ish variants', () => {
    const ctx = { type: 'reading', prompt: '田', readings: ['た'] };
    const tar = checkAnswer(ctx, makeTransformers(), 'tar');
    expectSuccess(tar);
    expect(tar.answer).toBe('た');
    const tah = checkAnswer(ctx, makeTransformers(), 'tah');
    expectSuccess(tah);
    expect(tah.answer).toBe('た');
  });

  test('uses numeric speech correction for "go" heard as 5', () => {
    const r = checkAnswer({ type: 'reading', prompt: '五', readings: ['ご'] }, makeTransformers(), '5');
    expectSuccess(r);
    expect(r.answer).toBe('ご');
  });

  test('uses numeric speech correction for "kuu" heard as 9', () => {
    const r = checkAnswer({ type: 'reading', prompt: '空', readings: ['くう'] }, makeTransformers(), '9');
    expectSuccess(r);
    expect(r.answer).toBe('くう');
  });

  test('keeps numeric speech correction for "kyuu" heard as 9', () => {
    const r = checkAnswer({ type: 'reading', prompt: '九', readings: ['きゅう'] }, makeTransformers(), '9');
    expectSuccess(r);
    expect(r.answer).toBe('きゅう');
  });

  test('does not submit when kana does not match any accepted reading', () => {
    const r = checkAnswer(ctx, makeTransformers(), 'とうきょう');
    expect(r.success).toBe(false);
  });

  test('does not submit when readings list is empty (subjects not yet loaded)', () => {
    const r = checkAnswer({ type: 'reading', readings: [] }, makeTransformers(), 'せんだい');
    expect(r.success).toBe(false);
  });

  test('falls back to best-effort conversion for unrecognised input', () => {
    const r = checkAnswer(ctx, makeTransformers(), 'tokyo');
    expect(r.success).toBe(false);
  });
});

// ── Custom corrections ────────────────────────────────────────────────────────

describe('custom corrections', () => {
  test('reading: maps a heard string to the intended kana', () => {
    const ctx = { type: 'reading', prompt: '肘', readings: ['ひじ'] };
    const corrections = [{ heard: 'PG', intended: 'ひじ' }];
    const r = checkAnswer(ctx, makeTransformers(), 'PG', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('ひじ');
  });

  test('trailing punctuation on either side does not stop a correction matching', () => {
    const ctx = { type: 'meaning', prompt: '一般', meanings: ['Generally'] };
    const saved = checkAnswer(ctx, makeTransformers(), 'brothers', { corrections: [{ heard: 'Brothers.', intended: 'Generally' }] });
    expectSuccess(saved);
    expect(saved.answer).toBe('generally');
    const heard = checkAnswer(ctx, makeTransformers(), 'Brothers?', { corrections: [{ heard: 'brothers', intended: 'Generally' }] });
    expectSuccess(heard);
  });

  test('trimTrailingPunctuation drops recognizer end punctuation only', () => {
    expect(trimTrailingPunctuation(' Brothers. ')).toBe('Brothers');
    expect(trimTrailingPunctuation('ひじ。')).toBe('ひじ');
    expect(trimTrailingPunctuation('e.g. thing')).toBe('e.g. thing');
  });

  test('reading: a heard string can map to multiple intended readings', () => {
    const corrections = [
      { heard: 'q', intended: 'きゅう' },
      { heard: 'q', intended: 'く' },
    ];
    const kyuu = checkAnswer({ type: 'reading', prompt: '九', readings: ['きゅう'] }, makeTransformers(), 'q', { corrections });
    expectSuccess(kyuu);
    expect(kyuu.answer).toBe('きゅう');
    const ku = checkAnswer({ type: 'reading', prompt: '九', readings: ['く'] }, makeTransformers(), 'q', { corrections });
    expectSuccess(ku);
    expect(ku.answer).toBe('く');
  });

  test('reading: converts a romaji intended value to kana ("shiri" → しり)', () => {
    const ctx = { type: 'reading', prompt: '尻', readings: ['しり'] };
    const corrections = [{ heard: 'celery', intended: 'shiri' }];
    const r = checkAnswer(ctx, makeTransformers(), 'celery', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('しり');
  });

  test('REGRESSION: reading correction matches a BunPro katakana intended answer', () => {
    const ctx = { type: 'reading', prompt: 'bunpro:katakana', readings: ['カタカナ'] };
    const corrections = [{ heard: 'car talker', intended: 'カタカナ' }];
    const r = checkAnswer(ctx, makeTransformers(), 'car talker', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('カタカナ');
  });

  test('reading: user entry takes precedence over the built-in homonym table', () => {
    // Built-in table maps 'ec2' → いしつ; both readings are accepted here,
    // so the submitted answer shows which table won.
    const ctx = { type: 'reading', prompt: '遺失', readings: ['いしつ', 'いじつ'] };
    const corrections = [{ heard: 'ec2', intended: 'いじつ' }];
    const r = checkAnswer(ctx, makeTransformers(), 'ec2', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('いじつ');
  });

  test('reading: falls back to the built-in table when the user entry does not match', () => {
    const ctx = { type: 'reading', prompt: '遺失', readings: ['いしつ'] };
    const corrections = [{ heard: 'ec2', intended: 'まったくちがう' }];
    const r = checkAnswer(ctx, makeTransformers(), 'ec2', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('いしつ');
  });

  test('meaning: maps a heard phrase to the intended meaning', () => {
    const ctx = { type: 'meaning', prompt: '胸郭', meanings: ['ribcage'] };
    const corrections = [{ heard: 'web cage', intended: 'ribcage' }];
    const r = checkAnswer(ctx, makeTransformers(), 'web cage', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('ribcage');
  });

  test('meaning: user entry takes precedence over the built-in table', () => {
    // Built-in table maps 'rib cage' → ribcage; both meanings are accepted
    // here, so the submitted answer shows which table won.
    const ctx = { type: 'meaning', meanings: ['ribcage', 'cage'] };
    const corrections = [{ heard: 'rib cage', intended: 'cage' }];
    const r = checkAnswer(ctx, makeTransformers(), 'rib cage', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('cage');
  });

  test('name: applies to radical name questions', () => {
    const ctx = { type: 'name', prompt: '一', category: 'radical', meanings: ['ground'] };
    const corrections = [{ heard: 'grounded', intended: 'ground' }];
    const r = checkAnswer(ctx, makeTransformers(), 'grounded', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('ground');
  });

  test('matching is case-insensitive on the heard side', () => {
    const ctx = { type: 'meaning', meanings: ['ribcage'] };
    const corrections = [{ heard: 'Web Cage', intended: 'ribcage' }];
    const r = checkAnswer(ctx, makeTransformers(), 'WEB CAGE', { corrections });
    expectSuccess(r);
  });

  test('blank or malformed entries are skipped without breaking matching', () => {
    const ctx = { type: 'meaning', meanings: ['ribcage'] };
    const corrections = [null, {}, { heard: '', intended: 'x' }, { heard: 'y' }, { heard: 'web cage', intended: 'ribcage' }];
    const r = checkAnswer(ctx, makeTransformers(), 'web cage', { corrections });
    expectSuccess(r);
    expect(r.answer).toBe('ribcage');
  });

  test('reading: reports wrong-type when a custom correction matches the meaning instead', () => {
    const ctx = { type: 'reading', prompt: '胸郭', readings: ['きょうかく'], meanings: ['ribcage'] };
    const corrections = [{ heard: 'web cage', intended: 'ribcage' }];
    const r = checkAnswer(ctx, makeTransformers(), 'web cage', { corrections });
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('wrong-type');
  });

  test('meaning: reports wrong-type when a custom correction matches the reading instead', () => {
    const ctx = { type: 'meaning', prompt: '肘', readings: ['ひじ'], meanings: ['elbow'] };
    const corrections = [{ heard: 'PG', intended: 'ひじ' }];
    const r = checkAnswer(ctx, makeTransformers(), 'PG', { corrections });
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('wrong-type');
  });
});

// ── Failure reasons ───────────────────────────────────────────────────────────

describe('failure reasons', () => {
  test('reading: reports not-loaded when both answer sets are empty', () => {
    const ctx = { type: 'reading', readings: [], meanings: [] };
    const r = checkAnswer(ctx, makeTransformers(), 'せんだい');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('not-loaded');
  });

  test('meaning: reports not-loaded when both answer sets are empty', () => {
    const ctx = { type: 'meaning', readings: [], meanings: [] };
    const r = checkAnswer(ctx, makeTransformers(), 'wheat');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('not-loaded');
  });

  test('reading: reports no-match when nothing matches and answers are loaded', () => {
    const ctx = { type: 'reading', readings: ['せんだい'], meanings: ['sendai'] };
    const r = checkAnswer(ctx, makeTransformers(), 'とうきょう');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('no-match');
  });

  test('meaning: reports no-match when nothing matches and answers are loaded', () => {
    const ctx = { type: 'meaning', readings: ['せんだい'], meanings: ['sendai'] };
    const r = checkAnswer(ctx, makeTransformers(), 'osaka');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('no-match');
  });

  test('reading: reports wrong-type when the candidate matches the meaning instead', () => {
    const ctx = { type: 'reading', prompt: '寒い', readings: ['さむい'], meanings: ['cold hearted'] };
    const r = checkAnswer(ctx, makeTransformers(), 'Cold Hearted');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('wrong-type');
    expect(r.transcript.type).toBe('reading');
  });

  test('meaning: reports wrong-type when the candidate matches the reading instead', () => {
    const ctx = { type: 'meaning', prompt: '寒い', readings: ['さむい'], meanings: ['cold'] };
    const r = checkAnswer(ctx, makeTransformers(), 'さむい');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('wrong-type');
    expect(r.transcript.type).toBe('meaning');
  });

  test('name: reports wrong-type when the candidate matches the reading instead', () => {
    const ctx = { type: 'name', prompt: '一', readings: ['いち'], meanings: ['ground'] };
    const r = checkAnswer(ctx, makeTransformers(), 'いち');
    expect(r.success).toBe(false);
    expect(r.transcript.reason).toBe('wrong-type');
  });
});

// ── Strict mode: kanji readings ─────────────────────────────────────────────────────

describe('strict kanji readings', () => {
  // KANJIDIC2-shaped entry for 上: onyomi in katakana, kunyomi in hiragana,
  // as the bundled kanjidic2.json stores them.
  const kanjiDict: Dictionary = {
    '上': [{
      type: 'character',
      readings: [
        { value: 'ジョウ' }, { value: 'ショウ' },
        { value: 'うえ' }, { value: 'うわ' }, { value: 'かみ' },
        { value: 'あ.げる' }, { value: 'のぼ.る' },
      ],
    }],
  };
  const transformers = makeTransformers(kanjiDict);
  const onyomiCard = { type: 'reading', prompt: '上', category: 'kanji', readings: ['じょう'] };
  const kunyomiCard = { type: 'reading', prompt: '上', category: 'kanji', readings: ['うえ'] };

  // Speech recognition hands back the kanji rather than the kana that was
  // spoken, so the transcript carries no evidence of which reading it was.
  const HEARD_AS_KANJI = '上';

  test('off: a bare kanji is accepted as the onyomi answer', () => {
    const r = checkAnswer(onyomiCard, transformers, HEARD_AS_KANJI);
    expectSuccess(r);
    expect(r.answer).toBe('じょう');
  });

  // The same transcript satisfying both cards is the bug: whichever reading
  // WaniKani happens to accept is the one the dictionary supplies.
  test('off: the identical transcript is also accepted as the kunyomi answer', () => {
    const r = checkAnswer(kunyomiCard, transformers, HEARD_AS_KANJI);
    expectSuccess(r);
    expect(r.answer).toBe('うえ');
  });

  test('on: a bare kanji no longer answers the onyomi card', () => {
    const r = checkAnswer(onyomiCard, transformers, HEARD_AS_KANJI, { strict: true });
    expectFailure(r);
    expect(r.transcript.reason).toBe('ambiguous-kanji');
    expect(r.transcript.type).toBe('reading');
  });

  test('on: a bare kanji no longer answers the kunyomi card', () => {
    const r = checkAnswer(kunyomiCard, transformers, HEARD_AS_KANJI, { strict: true });
    expectFailure(r);
    expect(r.transcript.reason).toBe('ambiguous-kanji');
  });

  test('on: kana the recogniser actually heard still answers the card', () => {
    const r = checkAnswer(kunyomiCard, transformers, 'うえ', { strict: true });
    expectSuccess(r);
    expect(r.answer).toBe('うえ');
  });

  test('on: katakana and romaji are still accepted, since both preserve the reading', () => {
    expectSuccess(checkAnswer(onyomiCard, transformers, 'ジョウ', { strict: true }));
    expectSuccess(checkAnswer(onyomiCard, transformers, 'jou', { strict: true }));
  });

  test('on: a wrong kana reading is a plain no-match, not ambiguous', () => {
    const r = checkAnswer(onyomiCard, transformers, 'うえ', { strict: true });
    expectFailure(r);
    expect(r.transcript.reason).toBe('no-match');
  });

  // One-kanji vocabulary has the same ambiguity as a kanji card: 上 the word
  // is うえ, but the recogniser writes じょう back as 上 too.
  test('on: a bare kanji no longer answers a one-kanji vocabulary card', () => {
    const vocab = { type: 'reading', prompt: '上', category: 'vocabulary', readings: ['うえ'] };
    const r = checkAnswer(vocab, transformers, HEARD_AS_KANJI, { strict: true });
    expectFailure(r);
    expect(r.transcript.reason).toBe('ambiguous-kanji');
  });

  test('on: kana still answers a one-kanji vocabulary card', () => {
    const vocab = { type: 'reading', prompt: '上', category: 'vocabulary', readings: ['うえ'] };
    const r = checkAnswer(vocab, transformers, 'うえ', { strict: true });
    expectSuccess(r);
    expect(r.answer).toBe('うえ');
  });

  // Longer vocabulary is the case the dictionary exists for — the recogniser
  // choosing the word is itself evidence of its pronunciation.
  test('on: multi-kanji vocabulary cards still resolve a kanji transcript through the dictionary', () => {
    const vocab = { type: 'reading', prompt: '仙台', category: 'vocabulary', readings: ['せんだい'] };
    const dict: Dictionary = { '仙台': [{ type: 'word', kana: ['せんだい'] }] };
    const r = checkAnswer(vocab, makeTransformers(dict), '仙台', { strict: true });
    expectSuccess(r);
    expect(r.answer).toBe('せんだい');
  });

  test('on: vocabulary with okurigana still resolves through the dictionary', () => {
    const vocab = { type: 'reading', prompt: '上る', category: 'vocabulary', readings: ['のぼる'] };
    const dict: Dictionary = { '上る': [{ type: 'word', kana: ['のぼる'] }] };
    const r = checkAnswer(vocab, makeTransformers(dict), '上る', { strict: true });
    expectSuccess(r);
    expect(r.answer).toBe('のぼる');
  });

  // A homophone kanji is evidence of the sound: 城 is only ever じょう, so
  // hearing it on a 上 card means the user said じょう, not うえ.
  describe('homophone kanji', () => {
    const dict: Dictionary = {
      ...kanjiDict,
      '城': [{ type: 'character', readings: [{ value: 'ジョウ' }, { value: 'しろ' }] }],
      // Made up: a kanji read both じょう and うえ proves neither.
      '㐂': [{ type: 'character', readings: [{ value: 'ジョウ' }, { value: 'うえ' }] }],
      // Made up: a word read only うえ.
      '㐃': [{ type: 'word', kana: ['うえ'] }],
    };
    const homophones = makeTransformers(dict);

    test('on: a kanji only readable as the accepted reading answers the card', () => {
      const r = checkAnswer(onyomiCard, homophones, '城', { strict: true });
      expectSuccess(r);
      expect(r.answer).toBe('じょう');
    });

    test('on: trailing punctuation does not get in the way', () => {
      expectSuccess(checkAnswer(onyomiCard, homophones, '城。', { strict: true }));
    });

    test('on: a homophone of a wrong reading does not answer the card', () => {
      const r = checkAnswer(kunyomiCard, homophones, '城', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });

    test('on: a kanji that is also read as another reading of the prompt stays ambiguous', () => {
      const r = checkAnswer(onyomiCard, homophones, '㐂', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });

    test('on: the prompt kanji itself stays ambiguous', () => {
      const r = checkAnswer(onyomiCard, homophones, '上', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });

    test('on: a kanji the dictionary does not know stays ambiguous', () => {
      const r = checkAnswer(onyomiCard, homophones, '丈', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });

    // The vocabulary card only lists うえ; the prompt's other readings come
    // from the dictionary, so 城 (じょう) still can't pass and 㐃 (うえ) can.
    test('on: one-kanji vocabulary accepts a homophone of its reading', () => {
      const vocab = { type: 'reading', prompt: '上', category: 'vocabulary', readings: ['うえ'] };
      const r = checkAnswer(vocab, homophones, '㐃', { strict: true });
      expectSuccess(r);
      expect(r.answer).toBe('うえ');
      expectFailure(checkAnswer(vocab, homophones, '城', { strict: true }));
    });
  });

  // Chrome often shows the kana live before it settles on the kanji.
  describe('kana from interim results', () => {
    test('on: a kana interim the kanji can be read as answers the card', () => {
      const r = checkAnswer(onyomiCard, transformers, '上', { strict: true, heardInterims: ['じょ', 'じょう'] });
      expectSuccess(r);
      expect(r.answer).toBe('じょう');
    });

    test('on: a kana interim of a wrong reading is a plain miss', () => {
      const r = checkAnswer(onyomiCard, transformers, '上', { strict: true, heardInterims: ['うえ'] });
      expectFailure(r);
      expect(r.transcript.reason).toBe('no-match');
    });

    test('on: the latest usable interim wins over earlier partial ones', () => {
      const r = checkAnswer(kunyomiCard, transformers, '上', { strict: true, heardInterims: ['じょう', 'うえ'] });
      expectSuccess(r);
      expect(r.answer).toBe('うえ');
    });

    // Partial kana (じょ) or kana the kanji can't be read as is no evidence.
    test('on: interims the kanji cannot be read as leave it ambiguous', () => {
      const r = checkAnswer(onyomiCard, transformers, '上', { strict: true, heardInterims: ['じょ', 'さむい', '上'] });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });

    test('off: interims change nothing', () => {
      const r = checkAnswer(kunyomiCard, transformers, '上', { heardInterims: ['じょう'] });
      expectSuccess(r);
      expect(r.answer).toBe('うえ');
    });
  });

  // Saying a word that uses the reading, then の, then the reading.
  describe('carrier words', () => {
    const dict: Dictionary = {
      ...kanjiDict,
      '屋': [{ type: 'character', readings: [{ value: 'オク' }, { value: 'や' }] }],
      '屋上': [{ type: 'word', kana: ['おくじょう'] }],
      '上着': [{ type: 'word', kana: ['うわぎ'] }],
      '上手': [{ type: 'word', kana: ['じょうず', 'うわて', 'かみて'] }],
    };
    const carriers = makeTransformers(dict);

    test('on: a word with the reading at its end proves the reading', () => {
      const r = checkAnswer(onyomiCard, carriers, '屋上の上', { strict: true });
      expectSuccess(r);
      expect(r.answer).toBe('じょう');
    });

    test('on: a word with the reading at its start proves the reading', () => {
      const r = checkAnswer(kunyomiCard, carriers, '上着の上', { strict: true });
      expectFailure(r);
      // うわ isn't the accepted うえ: a plain miss, not a retry.
      expect(r.transcript.reason).toBe('no-match');
    });

    test('on: a carrier proving a wrong reading is a plain miss', () => {
      const r = checkAnswer(kunyomiCard, carriers, '屋上の上', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('no-match');
    });

    test('on: a word with several readings stays ambiguous', () => {
      const r = checkAnswer(onyomiCard, carriers, '上手の上', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });

    test('on: a kana tail is taken as what was said', () => {
      expectSuccess(checkAnswer(onyomiCard, carriers, '上手のじょう', { strict: true }));
      const r = checkAnswer(onyomiCard, carriers, 'じょうずのじょう', { strict: true });
      expectSuccess(r);
      expect(r.answer).toBe('じょう');
      expectFailure(checkAnswer(onyomiCard, carriers, 'うえきのうえ', { strict: true }));
    });

    // 本棚 is ほんだな: 棚's たな only fits once rendaku voices it.
    test('on: a reading that changes sound inside the word still fits', () => {
      const shelf = { type: 'reading', prompt: '棚', category: 'kanji', readings: ['たな'] };
      const shelfDict: Dictionary = {
        '棚': [{ type: 'character', readings: [{ value: 'ホウ' }, { value: 'たな' }] }],
        '本棚': [{ type: 'word', kana: ['ほんだな'] }],
      };
      const r = checkAnswer(shelf, makeTransformers(shelfDict), '本棚の棚', { strict: true });
      expectSuccess(r);
      expect(r.answer).toBe('たな');
    });

    // 今日 is also きょう, which no reading of 日 explains: saying きょうのひ
    // would come back as 今日の日 too, so it proves nothing about にち.
    test('on: a word with an irregular reading stays ambiguous', () => {
      const sun = { type: 'reading', prompt: '日', category: 'kanji', readings: ['にち'] };
      const sunDict: Dictionary = {
        '日': [{ type: 'character', readings: [{ value: 'ニチ' }, { value: 'ジツ' }, { value: 'ひ' }, { value: 'か' }] }],
        '今日': [{ type: 'word', kana: ['きょう', 'こんにち'] }],
        '毎日': [{ type: 'word', kana: ['まいにち'] }],
      };
      const sunTransformers = makeTransformers(sunDict);
      const r = checkAnswer(sun, sunTransformers, '今日の日', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
      expectSuccess(checkAnswer(sun, sunTransformers, '毎日の日', { strict: true }));
    });

    test('on: a word without the prompt kanji proves nothing', () => {
      const r = checkAnswer(onyomiCard, carriers, '屋上の屋', { strict: true });
      expectFailure(r);
      expect(r.transcript.reason).toBe('ambiguous-kanji');
    });
  });

  test('on: meaning questions on kanji cards are unaffected', () => {
    const meaning = { type: 'meaning', prompt: '上', category: 'kanji', meanings: ['above'] };
    const r = checkAnswer(meaning, transformers, 'above', { strict: true });
    expectSuccess(r);
    expect(r.answer).toBe('above');
  });
});

// ── Name questions ────────────────────────────────────────────────────────────

describe('name questions (radicals)', () => {
  const ctx = { type: 'name', prompt: '一', category: 'radical', meanings: ['Ground'] };

  test('returns normalised English for name type', () => {
    const r = checkAnswer(ctx, makeTransformers(), 'Ground');
    expectSuccess(r);
    expect(r.answer).toBe('ground');
  });
});

// ── Unknown type ──────────────────────────────────────────────────────────────

describe('unknown question type', () => {
  test('returns error result', () => {
    const r = checkAnswer({ type: 'unknown' }, makeTransformers(), 'test');
    expectFailure(r);
    expect(r.error).toBe(true);
  });
});

// ── Full transformer pipeline ─────────────────────────────────────────────────

describe('full transformer pipeline', () => {
  const transformers = [
    new ToHiragana(),
    new ConvertWo(),
    new FuzzyVowels(),
    new BasicDictionary(dictionary),
  ];

  test('katakana speech input converts to hiragana via ToHiragana', () => {
    const ctx = { type: 'reading', prompt: '仙台', category: 'vocabulary', readings: ['せんだい'] };
    const r = checkAnswer(ctx, transformers, 'センダイ');
    expectSuccess(r);
    expect(r.answer).toBe('せんだい');
  });
});

// ── numbers with digit grouping ──────────────────────────────────────────────

// Speech recognition formats large numbers with thousands separators and a
// sentence-final period ("600,000."), while an accepted answer may be written
// ungrouped ("600000").
describe('grouped numbers', () => {
  const transformers = [new ToHiragana(), new Numerals()];

  test.each(['600,000.', '600,000', '600000'])('meaning "600000" matches heard "%s"', (heard) => {
    const ctx = { type: 'meaning', meanings: ['600000'] };
    const r = checkAnswer(ctx, transformers, heard);
    expectSuccess(r);
    expect(r.answer).toBe('600000');
  });

  test.each(['600,000.', '600,000', '600000'])('reading "600000" matches heard "%s"', (heard) => {
    const ctx = { type: 'reading', readings: ['600000'] };
    const r = checkAnswer(ctx, transformers, heard);
    expectSuccess(r);
    expect(r.answer).toBe('600000');
  });
});

// ── Strict mode: saying more than the answer ─────────────────────────────────

describe('extendsAnswer', () => {
  const dict: Dictionary = { '大人しい': [{ type: 'word', kana: ['おとなしい'] }] };
  const transformers = makeTransformers(dict);
  const reading = { type: 'reading', prompt: '大人', category: 'vocabulary', readings: ['おとな'] };
  const meaning = { type: 'meaning', prompt: '子', category: 'kanji', meanings: ['child'] };

  test('more kana after the answer extends it', () => {
    expect(extendsAnswer(reading, transformers, 'おとな', 'おとなしい')).toBe(true);
    expect(extendsAnswer(reading, transformers, 'おとな', 'おとなし')).toBe(true);
  });

  test('a kanji transcript that reads as a longer word extends it', () => {
    expect(extendsAnswer(reading, transformers, 'おとな', '大人しい')).toBe(true);
  });

  test('the answer itself, or with end punctuation, does not', () => {
    expect(extendsAnswer(reading, transformers, 'おとな', 'おとな')).toBe(false);
    expect(extendsAnswer(reading, transformers, 'おとな', 'おとな。')).toBe(false);
  });

  // A lone short syllable is often only heard once something follows it.
  test('saying the answer again does not', () => {
    const ka = { type: 'reading', prompt: '蚊', category: 'vocabulary', readings: ['か'] };
    expect(extendsAnswer(ka, transformers, 'か', 'かか')).toBe(false);
    expect(extendsAnswer(ka, transformers, 'か', 'かかか')).toBe(false);
    expect(extendsAnswer(ka, transformers, 'か', 'かかい')).toBe(true);
    expect(extendsAnswer(meaning, transformers, 'child', 'child child')).toBe(false);
  });

  test('a different word does not', () => {
    expect(extendsAnswer(reading, transformers, 'おとな', 'こども')).toBe(false);
  });

  test('meanings: a longer word or extra words extend it', () => {
    expect(extendsAnswer(meaning, transformers, 'child', 'childhood')).toBe(true);
    expect(extendsAnswer(meaning, transformers, 'child', 'child care')).toBe(true);
    expect(extendsAnswer(meaning, transformers, 'child', 'Child.')).toBe(false);
    expect(extendsAnswer(meaning, transformers, 'child', 'the child')).toBe(false);
  });

  test('particle answers compare by their spoken form', () => {
    const cloze = { type: 'reading', prompt: '', category: 'grammar', readings: ['は'] };
    expect(extendsAnswer(cloze, transformers, 'は', 'わたし', { particleSounds: true })).toBe(true);
    expect(extendsAnswer(cloze, transformers, 'は', 'わ', { particleSounds: true })).toBe(false);
  });
});
