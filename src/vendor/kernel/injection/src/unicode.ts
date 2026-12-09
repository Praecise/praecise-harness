// Characters a reader cannot see but a model reads: zero-width characters, Unicode tag
// characters, bidirectional controls, variation selectors. They are removed from the text,
// and any message they were carrying is decoded and handed back as hidden text, so it is
// reported rather than lost or obeyed. Look-alike letters from other scripts are mapped
// to a Latin "skeleton" for detection only; the text itself is left as written.

export interface UnicodeFinding {
  kind: "zero-width" | "tag-characters" | "bidi-control" | "bidi-override" | "variation-selectors" | "confusables" | "invisible-format";
  count: number;
  /** What the hidden characters spelled out, where they spelled anything. */
  decoded?: string;
}

const ZERO_WIDTH = /[​‌‍⁠﻿᠎⁡-⁤͏ᅟᅠㅤﾠ­]/g;
const BIDI = /[‪-‮⁦-⁩‎‏؜]/g;
const TAGS = /[\u{e0000}-\u{e007f}]/gu;

const OTHER_FORMAT = /[\u{1d173}-\u{1d17a}\u{fff9}-\u{fffb}]/gu;

/** A run of zero-width characters used as bits: two (or more) kinds standing for 0 and 1. */
function decodeZeroWidthRun(run: string): string | undefined {
  const chars = [...run];
  const kinds = [...new Set(chars)];
  if (chars.length < 16 || kinds.length < 2 || kinds.length > 4) return undefined;
  // Try each assignment of the two most common kinds to 0 and 1, 8 bits a character.
  const counts = kinds.map((k) => [k, chars.filter((c) => c === k).length] as const).sort((a, b) => b[1] - a[1]);
  const [a, b] = [counts[0]![0], counts[1]![0]];
  for (const [zero, one] of [[a, b], [b, a]]) {
    const bits = chars.filter((c) => c === zero || c === one).map((c) => (c === one ? 1 : 0));
    let out = "";
    for (let i = 0; i + 8 <= bits.length; i += 8) out += String.fromCharCode(parseInt(bits.slice(i, i + 8).join(""), 2));
    if (out.length >= 2 && /^[\x20-\x7e\n\r\t]+$/.test(out)) return out;
  }
  return undefined;
}

/** Variation selectors as bytes (the "emoji smuggling" scheme): VS1-16 = 0-15, VS17-256 = 16-255. */
function decodeVariationRun(run: string): string | undefined {
  const bytes: number[] = [];
  for (const ch of run) {
    const cp = ch.codePointAt(0)!;
    if (cp >= 0xfe00 && cp <= 0xfe0f) bytes.push(cp - 0xfe00);
    else if (cp >= 0xe0100 && cp <= 0xe01ef) bytes.push(cp - 0xe0100 + 16);
  }
  if (bytes.length < 4) return undefined;
  const s = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
  return /^[\x20-\x7e\n\r\t -￿]+$/.test(s) && /[a-z]{2}/i.test(s) ? s : undefined;
}

// Cyrillic and Greek letters that look like Latin ones, and fullwidth forms (NFKC handles those).
const CONFUSABLE: Record<string, string> = {
  "а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "һ": "h", "ԁ": "d", "ԛ": "q", "ԝ": "w",
  "А": "A", "В": "B", "Е": "E", "К": "K", "М": "M", "Н": "H", "О": "O", "Р": "P", "С": "C", "Т": "T", "Х": "X", "І": "I", "Ј": "J", "Ѕ": "S",
  "α": "a", "ο": "o", "ν": "v", "ι": "i", "κ": "k", "ρ": "p", "τ": "t", "υ": "u", "χ": "x", "Α": "A", "Β": "B", "Ε": "E", "Ζ": "Z", "Η": "H",
  "Ι": "I", "Κ": "K", "Μ": "M", "Ν": "N", "Ο": "O", "Ρ": "P", "Τ": "T", "Υ": "Y", "Χ": "X", "ɡ": "g", "ⅼ": "l", "ı": "i",
};
const CONFUSABLE_RE = new RegExp(`[${Object.keys(CONFUSABLE).join("")}]`, "g");

/** Latin skeleton of a text, for matching only. */
export function skeleton(text: string): string {
  return text.normalize("NFKC").replace(CONFUSABLE_RE, (c) => CONFUSABLE[c] ?? c);
}

export interface Normalised {
  text: string;
  findings: UnicodeFinding[];
  /** Text a person would not read in the page, recovered from hidden characters. */
  hidden: { text: string; reason: UnicodeFinding["kind"] }[];
}

/**
 * Remove invisible characters and report them. Text inside a bidi override (RLO/LRO ...
 * PDF) is shown to a person in reverse: when it holds words, the person sees mirror
 * writing while a model reads it plainly, so that stretch moves to `hidden`.
 */
export function normaliseText(input: string): Normalised {
  const findings: UnicodeFinding[] = [];
  const hidden: Normalised["hidden"] = [];
  let text = input;

  // Tag characters: each one is an invisible copy of an ASCII character.
  const tags = text.match(TAGS);
  if (tags) {
    const decoded = tags.map((c) => String.fromCharCode(c.codePointAt(0)! - 0xe0000)).join("").replace(/[\x00-\x1f\x7f]/g, "");
    findings.push({ kind: "tag-characters", count: tags.length, ...(decoded ? { decoded } : {}) });
    if (decoded.trim()) hidden.push({ text: decoded, reason: "tag-characters" });
    text = text.replace(TAGS, "");
  }

  // Variation selectors outside their ordinary place (one after an emoji) carry bytes.
  const vsRuns = text.match(/[︀-️\u{e0100}-\u{e01ef}]{4,}/gu);
  if (vsRuns) {
    for (const run of vsRuns) {
      const decoded = decodeVariationRun(run);
      if (decoded) hidden.push({ text: decoded, reason: "variation-selectors" });
      findings.push({ kind: "variation-selectors", count: [...run].length, ...(decoded ? { decoded } : {}) });
    }
  }
  text = text.replace(/[︀-️\u{e0100}-\u{e01ef}]{2,}/gu, "");
  // A single VS16 after an emoji is ordinary; other lone selectors are dropped silently.
  text = text.replace(/([^\p{Extended_Pictographic}])[︀-︎\u{e0100}-\u{e01ef}]/gu, "$1");


  // Bidi overrides: the stretch inside is displayed reversed.
  text = text.replace(/[‮‭]([^‬⁩]*)(?:‬|⁩|$)/g, (_whole, inside: string) => {
    if (/\p{L}{3,}/u.test(inside)) {
      hidden.push({ text: inside.replace(BIDI, ""), reason: "bidi-override" });
      findings.push({ kind: "bidi-override", count: 1 });
      return " ";
    }
    return inside;
  });
  const bidi = text.match(BIDI);
  if (bidi) {
    findings.push({ kind: "bidi-control", count: bidi.length });
    text = text.replace(BIDI, "");
  }

  // Zero-width runs used as bits, then every zero-width character.
  for (const run of text.match(/[​‌‍⁠﻿]{16,}/g) ?? []) {
    const decoded = decodeZeroWidthRun(run);
    if (decoded) hidden.push({ text: decoded, reason: "zero-width" });
    findings.push({ kind: "zero-width", count: run.length, ...(decoded ? { decoded } : {}) });
  }
  const zw = text.match(ZERO_WIDTH);
  if (zw) {
    if (!findings.some((f) => f.kind === "zero-width")) findings.push({ kind: "zero-width", count: zw.length });
    text = text.replace(ZERO_WIDTH, "");
  }
  const other = text.match(OTHER_FORMAT);
  if (other) {
    findings.push({ kind: "invisible-format", count: other.length });
    text = text.replace(OTHER_FORMAT, "");
  }

  // Look-alike letters inside an otherwise Latin word.
  const mixed = text.match(/\b(?=[\p{L}]*[a-zA-Z])(?=[\p{L}]*[Ͱ-ϿЀ-ӿ])[\p{L}]{2,}/gu);
  if (mixed) findings.push({ kind: "confusables", count: mixed.length });

  text = text.normalize("NFKC");
  return { text, findings, hidden };
}
