// English (Latin-letter) version of a customer's name, for the admin screens only.
// Customers never see it. Offline, no paid API:
//   Korean (Hangul)            → Revised Romanization, common surname spellings ("김유신" → "Kim Yu-sin")
//   Devanagari (Hindi/Marathi) and the other Indian scripts with the same Unicode layout
//     (Bengali, Gurmukhi, Gujarati, Oriya, Tamil, Telugu, Kannada, Malayalam) → letter table
//     ("रमेश कुमार" → "Ramesh Kumar"); the silent final "a" is dropped for north-Indian scripts
//   Chinese (and Japanese kanji) → pinyin via pinyin-pro ("王小明" → "Wang Xiaoming")
//   Japanese kana              → Hepburn via wanakana ("さくら" → "Sakura")
//   Latin                      → the name itself
// A name in any other script (Arabic, Cyrillic, Thai, …) gives "" (the admin screens then show the
// original only). Order creation must call safeEnglishName(): it never throws.
import { pinyin } from "pinyin-pro";
import { toRomaji } from "wanakana";

const LATIN_ONLY = /^[\p{Script=Latin}\p{N}\p{P}\p{S}\p{Zs}\p{M}]*$/u;
const NON_LATIN_LETTER = /[^\p{Script=Latin}\P{L}]/u; // a letter that isn't Latin
const HANGUL = /[ᄀ-ᇿ㄰-㆏가-힣]/;
const KANA = /[぀-ヿㇰ-ㇿｦ-ﾟ]/;
const HAN = /\p{Script=Han}/u;
const INDIC = /[ऀ-ൿ]/;

/** Capital first letter, rest lower case. */
const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1).toLowerCase() : s);

// ── Korean ──────────────────────────────────────────────────────────────────
const KO_INITIAL = ["g", "kk", "n", "d", "tt", "r", "m", "b", "pp", "s", "ss", "", "j", "jj", "ch", "k", "t", "p", "h"];
const KO_VOWEL = ["a", "ae", "ya", "yae", "eo", "e", "yeo", "ye", "o", "wa", "wae", "oe", "yo", "u", "wo", "we", "wi", "yu", "eu", "ui", "i"];
const KO_FINAL = ["", "k", "k", "k", "n", "n", "n", "t", "l", "k", "m", "l", "l", "l", "p", "l", "m", "p", "p", "t", "t", "ng", "t", "t", "k", "t", "p", "t"];
// The usual English spelling of common surnames (passport / everyday use), else plain RR
const KO_SURNAME: Record<string, string> = {
  김: "Kim", 이: "Lee", 박: "Park", 최: "Choi", 정: "Jung", 강: "Kang", 조: "Cho", 윤: "Yoon", 장: "Jang", 임: "Lim",
  한: "Han", 오: "Oh", 서: "Seo", 신: "Shin", 권: "Kwon", 황: "Hwang", 안: "Ahn", 송: "Song", 류: "Ryu", 유: "Yoo",
  홍: "Hong", 전: "Jeon", 고: "Ko", 문: "Moon", 양: "Yang", 손: "Son", 배: "Bae", 백: "Baek", 허: "Heo", 노: "Noh",
  심: "Shim", 하: "Ha", 곽: "Kwak", 성: "Sung", 차: "Cha", 주: "Joo", 우: "Woo", 구: "Koo", 민: "Min", 진: "Jin",
  나: "Na", 지: "Ji", 엄: "Eom", 채: "Chae", 원: "Won", 천: "Cheon", 방: "Bang", 공: "Kong", 현: "Hyun", 함: "Ham",
  변: "Byun", 염: "Yeom", 여: "Yeo", 추: "Choo", 도: "Do", 소: "So", 석: "Seok", 선: "Sun", 설: "Seol", 마: "Ma",
  길: "Gil", 연: "Yeon", 위: "Wi", 표: "Pyo", 명: "Myung", 기: "Ki", 반: "Ban", 왕: "Wang", 금: "Keum", 옥: "Ok",
  육: "Yuk", 인: "In", 맹: "Maeng", 제: "Je", 모: "Mo", 탁: "Tak", 국: "Kook", 은: "Eun", 용: "Yong", 경: "Kyung",
  봉: "Bong", 태: "Tae", 남: "Nam", 라: "Ra", 예: "Ye", 편: "Pyeon",
  남궁: "Namgung", 황보: "Hwangbo", 제갈: "Jegal", 선우: "Sunwoo", 독고: "Dokgo", 사공: "Sagong", 서문: "Seomun",
};

function koSyllable(ch: string): string {
  const c = ch.codePointAt(0)!;
  if (c < 0xac00 || c > 0xd7a3) return ""; // lone jamo etc.: skipped
  const i = c - 0xac00;
  return KO_INITIAL[Math.floor(i / 588)] + KO_VOWEL[Math.floor((i % 588) / 28)] + KO_FINAL[i % 28];
}
/** Given name: syllables joined with "-" ("유신" → "Yu-sin"); a single syllable stays one word. */
const koGiven = (w: string) => cap(Array.from(w).map(koSyllable).filter(Boolean).join("-"));
/** Whole name split into words; Korean words are handled together so the surname can be found. */
function korean(words: string[]): string[] {
  const out = [...words];
  const ko = words.map((w, i) => (HANGUL.test(w) ? i : -1)).filter(i => i >= 0);
  if (ko.length === 1) {
    const w = words[ko[0]], chars = Array.from(w);
    // One word of 2–4 syllables: surname (1 or 2 syllables) + given name
    if (chars.length >= 2 && chars.length <= 4) {
      const two = chars.length >= 3 && KO_SURNAME[chars[0] + chars[1]] ? 2 : 1;
      const sur = chars.slice(0, two).join("");
      out[ko[0]] = `${KO_SURNAME[sur] || cap(chars.slice(0, two).map(koSyllable).join(""))} ${koGiven(chars.slice(two).join(""))}`;
    } else out[ko[0]] = koGiven(w);
    return out;
  }
  // Several Korean words ("김 유신"): a first word that is a surname keeps its usual spelling
  ko.forEach((i, n) => { out[i] = n === 0 && KO_SURNAME[words[i]] ? KO_SURNAME[words[i]] : koGiven(words[i]); });
  return out;
}

// ── Indian scripts (all share Devanagari's layout inside their 128-character block) ──
const INDIC_BLOCKS: { base: number; dropFinalA: boolean }[] = [
  { base: 0x0900, dropFinalA: true },  // Devanagari (Hindi, Marathi, …)
  { base: 0x0980, dropFinalA: true },  // Bengali
  { base: 0x0a00, dropFinalA: true },  // Gurmukhi
  { base: 0x0a80, dropFinalA: true },  // Gujarati
  { base: 0x0b00, dropFinalA: true },  // Oriya
  { base: 0x0b80, dropFinalA: false }, // Tamil
  { base: 0x0c00, dropFinalA: false }, // Telugu
  { base: 0x0c80, dropFinalA: false }, // Kannada
  { base: 0x0d00, dropFinalA: false }, // Malayalam
];
const IN_VOWEL: Record<number, string> = { 0x05: "a", 0x06: "aa", 0x07: "i", 0x08: "ii", 0x09: "u", 0x0a: "uu", 0x0b: "ri", 0x0c: "li", 0x0d: "e", 0x0e: "e", 0x0f: "e", 0x10: "ai", 0x11: "o", 0x12: "o", 0x13: "o", 0x14: "au", 0x60: "ri", 0x61: "li" };
const IN_MATRA: Record<number, string> = { 0x3e: "aa", 0x3f: "i", 0x40: "ii", 0x41: "u", 0x42: "uu", 0x43: "ri", 0x44: "ri", 0x45: "e", 0x46: "e", 0x47: "e", 0x48: "ai", 0x49: "o", 0x4a: "o", 0x4b: "o", 0x4c: "au", 0x62: "li", 0x63: "li" };
const IN_CONS: Record<number, string> = {
  0x15: "k", 0x16: "kh", 0x17: "g", 0x18: "gh", 0x19: "n", 0x1a: "ch", 0x1b: "chh", 0x1c: "j", 0x1d: "jh", 0x1e: "n",
  0x1f: "t", 0x20: "th", 0x21: "d", 0x22: "dh", 0x23: "n", 0x24: "t", 0x25: "th", 0x26: "d", 0x27: "dh", 0x28: "n", 0x29: "n",
  0x2a: "p", 0x2b: "ph", 0x2c: "b", 0x2d: "bh", 0x2e: "m", 0x2f: "y", 0x30: "r", 0x31: "r", 0x32: "l", 0x33: "l", 0x34: "zh",
  0x35: "v", 0x36: "sh", 0x37: "sh", 0x38: "s", 0x39: "h",
  0x58: "q", 0x59: "kh", 0x5a: "gh", 0x5b: "z", 0x5c: "r", 0x5d: "rh", 0x5e: "f", 0x5f: "y",
};
const NUKTA: Record<string, string> = { k: "q", kh: "kh", g: "gh", j: "z", ph: "f", d: "r", dh: "rh" };
const MALAYALAM_CHILLU: Record<number, string> = { 0x0d54: "m", 0x0d55: "y", 0x0d56: "zh", 0x0d7a: "n", 0x0d7b: "n", 0x0d7c: "r", 0x0d7d: "l", 0x0d7e: "l", 0x0d7f: "k" };

type Unit = { c: string; v: string; implicit: boolean; nasal: boolean; conjunct: boolean } // consonant(s) + vowel
function indicWord(w: string): string {
  const cps = Array.from(w).map(ch => ch.codePointAt(0)!);
  const block = INDIC_BLOCKS.find(b => cps.some(c => c >= b.base && c < b.base + 0x80)) || INDIC_BLOCKS[0];
  const units: Unit[] = [];
  let cluster = "", clusterCount = 0; // consonants joined by virama, waiting for a vowel
  const flushCluster = (v: string, implicit: boolean) => {
    units.push({ c: cluster, v, implicit, nasal: false, conjunct: clusterCount > 1 }); cluster = ""; clusterCount = 0;
  };
  let out = "";
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    if (MALAYALAM_CHILLU[cp]) { if (units.length) units[units.length - 1].v += MALAYALAM_CHILLU[cp]; else out += MALAYALAM_CHILLU[cp]; continue; }
    const b = INDIC_BLOCKS.find(x => cp >= x.base && cp < x.base + 0x80);
    if (!b) { if (cluster) flushCluster("", false); units.push({ c: String.fromCodePoint(cp), v: "", implicit: false, nasal: false, conjunct: false }); continue; }
    const o = cp - b.base;
    if (IN_CONS[o] !== undefined) {
      let c = IN_CONS[o];
      if (cps[i + 1] === b.base + 0x3c) { c = NUKTA[c] ?? c; i++; } // nukta
      // ज्ञ is said "gy" ("ज्ञानेश" → "Gyanesh")
      if (o === 0x1e && cluster.endsWith("j")) { cluster = cluster.slice(0, -1) + "g"; c = "y"; }
      const next = cps[i + 1] !== undefined ? cps[i + 1] - b.base : -1;
      cluster += c; clusterCount++;
      if (next === 0x4d) { i++; continue; } // virama: joins the next consonant (or ends the word with no vowel)
      if (IN_MATRA[next] !== undefined) { flushCluster(IN_MATRA[next], false); i++; continue; }
      flushCluster("a", true);
      continue;
    }
    if (IN_VOWEL[o] !== undefined) { if (cluster) flushCluster("", false); units.push({ c: "", v: IN_VOWEL[o], implicit: false, nasal: false, conjunct: false }); continue; }
    if (o === 0x01 || o === 0x02) { if (units.length) units[units.length - 1].nasal = true; continue; } // candrabindu / anusvara
    if (o === 0x03) { if (units.length) units[units.length - 1].v += "h"; continue; } // visarga
    if (o >= 0x66 && o <= 0x6f) { units.push({ c: String(o - 0x66), v: "", implicit: false, nasal: false, conjunct: false }); continue; }
    // anything else (avagraha, signs) is skipped
  }
  if (cluster) flushCluster("", false); // word ends in a virama
  if (!units.length) return out;

  if (block.dropFinalA) {
    // 1) the final inherent "a" is silent, unless the word is one syllable or ends in a conjunct ("मित्र" → "mitra")
    const last = units[units.length - 1];
    if (last.implicit && !last.nasal && units.length > 1 && !last.conjunct) last.v = "";
    // 2) a medial inherent "a" between vowel+consonant and consonant+vowel is silent ("कमला" → "kamla")
    for (let i = units.length - 2; i >= 1; i--) {
      const u = units[i], prev = units[i - 1], next = units[i + 1];
      if (!u.implicit || u.nasal || u.conjunct || !u.c || u.c.length > 3) continue;
      if (!prev.v || prev.nasal) continue;              // needs a vowel before the consonant
      if (!next.c || !next.v || next.conjunct) continue; // and consonant + vowel after it
      if (i === units.length - 2 && !units[units.length - 1].v) continue;
      u.v = "";
    }
  }
  // Spelling: long vowels as the usual English spellings of names — "ee"/"oo" inside a word, "i"/"u" in the
  // last syllable ("दीपक" → "Deepak", "पाटील" → "Patil", "लक्ष्मी" → "Lakshmi")
  const lastVoiced = units[units.length - 1].v ? units.length - 1 : units.length - 2;
  units.forEach((u, i) => {
    const end = i >= lastVoiced;
    let v = u.v;
    if (v === "aa") v = "a";
    else if (v === "ii") v = end ? "i" : "ee";
    else if (v === "uu") v = end ? "u" : "oo";
    else if (v.startsWith("aa")) v = "a" + v.slice(2);
    out += u.c + v + (u.nasal ? (/^[pbm]/.test(units[i + 1]?.c || "") ? "m" : "n") : "");
  });
  return out;
}

// ── Chinese / Japanese ──────────────────────────────────────────────────────
const ZH_TWO_CHAR_SURNAMES = new Set(["欧阳", "歐陽", "司马", "司馬", "诸葛", "諸葛", "上官", "东方", "東方", "皇甫", "尉迟", "尉遲", "公孙", "公孫", "慕容", "令狐", "夏侯", "长孙", "長孫", "宇文", "司徒", "澹台", "轩辕", "軒轅"]);
function chinese(w: string): string {
  const chars = Array.from(w);
  const sy = (t: string, surname: boolean) => pinyin(t, { toneType: "none", type: "array", ...(surname ? { surname: "head" as const } : {}) }) as string[];
  const hanOnly = chars.every(ch => HAN.test(ch));
  if (hanOnly && chars.length >= 2 && chars.length <= 4) {
    const two = chars.length >= 3 && ZH_TWO_CHAR_SURNAMES.has(chars[0] + chars[1]) ? 2 : 1;
    const all = sy(w, true);
    return `${cap(all.slice(0, two).join(""))} ${cap(all.slice(two).join(""))}`;
  }
  // mixed or long: each run of Han characters becomes one word
  return w.replace(/\p{Script=Han}+/gu, run => " " + cap(sy(run, false).join("")) + " ").trim();
}
function japanese(w: string): string {
  const r = toRomaji(w); // kana → romaji; kanji stay as they are
  return cap(HAN.test(r) ? chinese(r) : r);
}

/** Splits a name into words and converts each. Throws on unexpected errors (use safeEnglishName). */
export function toEnglishName(name: unknown): string {
  const s = String(name ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  if (!s) return "";
  if (LATIN_ONLY.test(s)) return s;
  const words = s.split(" ");
  let out = words.some(w => HANGUL.test(w)) ? korean(words) : [...words];
  out = out.map((w, i) => {
    if (HANGUL.test(words[i])) return w; // done above
    if (KANA.test(w)) return japanese(w);
    if (HAN.test(w)) return chinese(w);
    if (INDIC.test(w)) return w.split(/(?=[^ऀ-ൿ])|(?<=[^ऀ-ൿ])/).map(p => (INDIC.test(p) ? cap(indicWord(p)) : p)).join("");
    return w;
  });
  const res = out.join(" ").replace(/\s+/g, " ").trim();
  return NON_LATIN_LETTER.test(res) || !/\p{L}/u.test(res) ? "" : res; // another script → no English name
}

// Small cache: the admin lists convert the same names again and again
const cache = new Map<string, string>();
const CACHE_MAX = 5000;

/** Never throws: any error → "" and a warning (the order and the screen go on with the original name). */
export function safeEnglishName(name: unknown): string {
  const key = String(name ?? "");
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let v = "";
  try { v = englishName.convert(key); }
  catch (err) { console.warn(`[nameEnglish] could not convert a customer name: ${(err as Error)?.message || err}`); return ""; }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(key, v);
  return v;
}

/** Indirection so a test can make the conversion fail (the order must still be saved). */
export const englishName = { convert: toEnglishName, clearCache: () => cache.clear() };
