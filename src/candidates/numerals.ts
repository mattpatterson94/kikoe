import kansuji from 'kansuji';
import { ToWords } from 'to-words';
import { isJapanese, toHiragana } from 'wanakana';
import type { Candidate, CandidateGenerator } from './types';
import type { Dictionary, DictionaryEntry, WordEntry } from '../dict';

function anyJapanese(s: string): boolean {
  return s.split('').some(c => isJapanese(c));
}

// TODO: create dictionary class and move this there (duplicated from
// basic_dictionary.ts)
function lookup(dictionary: Dictionary, s: string): DictionaryEntry[] {
  return dictionary[s] || [];
}

// Irregular day-of-month readings (六日 → むいか, 二十日 → はつか, …) are
// whole-word JMdict entries keyed by the kanji spelling, but that spelling
// only exists after kansuji conversion. Running a stage early (see `order`)
// lets BasicDictionary see that spelling too, but the lookup stays here so
// this generator resolves day counters on its own.
function dictionaryReadings(dictionary: Dictionary, kanjiForm: string): string[] {
  return lookup(dictionary, kanjiForm)
    .filter((entry): entry is WordEntry => entry.type === 'word')
    .flatMap(entry => entry.kana.map(k => toHiragana(k)));
}

// Ways each digit is read; index 0 is unused.
const DIGITS = [[''], ['いち'], ['に'], ['さん'], ['よん', 'し'], ['ご'], ['ろく'], ['なな', 'しち'], ['はち'], ['きゅう', 'く']];

// Readings of 十, 百 and 千 times each digit, including the sound changes
// (さんびゃく, はっせん) that per-kanji readings can't produce.
const TENS = DIGITS.map((readings, d) => d === 1 ? ['じゅう'] : readings.map(r => r + 'じゅう'));
const HUNDREDS = [[''], ['ひゃく'], ['にひゃく'], ['さんびゃく'], ['よんひゃく'], ['ごひゃく'], ['ろっぴゃく'], ['ななひゃく'], ['はっぴゃく'], ['きゅうひゃく']];
const THOUSANDS = [[''], ['せん', 'いっせん'], ['にせん'], ['さんぜん'], ['よんせん'], ['ごせん'], ['ろくせん'], ['ななせん'], ['はっせん'], ['きゅうせん']];

function combine(heads: string[], tails: string[]): string[] {
  return heads.flatMap(head => tails.map(tail => head + tail));
}

function belowTenThousand(n: number): string[] {
  return [
    THOUSANDS[Math.floor(n / 1000)],
    HUNDREDS[Math.floor(n / 100) % 10],
    n % 100 >= 10 ? TENS[Math.floor(n / 10) % 10] : [''],
    DIGITS[n % 10],
  ].reduce(combine);
}

// Recognizers write a spoken number as digits (よんじゅうに → 42). Its kanji
// form alone isn't enough: 四十二 isn't in JMdict, and CompoundDictionary's
// capped per-kanji combinations never get as far as よんじゅうに. Single digits
// and 十 are left to the dictionary.
function numberReadings(n: number): string[] {
  if (!Number.isInteger(n) || n <= 10 || n >= 1e8) return [];
  const man = Math.floor(n / 1e4);
  const rest = belowTenThousand(n % 1e4);
  return man ? combine(combine(belowTenThousand(man), ['まん']), rest) : rest;
}

export class Numerals implements CandidateGenerator {
  // Runs a stage ahead of the dictionary transformers so they see the kanji
  // form it produces. Speech recognition writes counted words with digits
  // (三十代 comes back as 30代), and only the kanji spelling can be read by
  // the dictionary/compound lookups — in the same stage they only ever saw
  // the digit form, so the card could never match.
  order = -1;
  dictionary: Dictionary;

  constructor(dictionary: Dictionary = {}) {
    this.dictionary = dictionary;
  }

  getCandidates(raw: string): Candidate[] {
    // Include comma grouping (e.g. "10,000") so large numbers aren't cut
    // off at the first comma and misconverted.
    const match = raw.match(/[\d,]*\d/);
    if (!match) {
      return [];
    }
    const candidates: Candidate[] = [];
    const type = 'numeral';
    const part = match[0];
    const digits = part.replace(/,/g, '');

    if (!anyJapanese(raw)) {
      const toWords = new ToWords();
      const converted = toWords.convert(Number(digits));
      const data = raw.replace(part, converted);
      candidates.push({ data, type });
    }

    if (raw === part || anyJapanese(raw)) {
      const converted = kansuji(digits);
      const data = raw.replace(part, converted);
      candidates.push({ data, type });

      for (const reading of dictionaryReadings(this.dictionary, data)) {
        candidates.push({ data: reading, type: 'numeral dictionary' });
      }
      if (raw === part) {
        for (const reading of numberReadings(Number(digits))) {
          candidates.push({ data: reading, type: 'numeral reading' });
        }
      }
    }

    return candidates;
  }
}
