// The text layer of a PDF, split by whether it is drawn where a reader can see it.
//
// Reads page content streams (plain or Flate), follows the text state operators and
// classifies each string drawn: render mode 3 or 7 (invisible), white fill, a size under
// one point, or a position off the page. Strings are decoded as single-byte text; a font
// with its own encoding yields unreadable text here, but its visibility is still judged.
// Document information strings (Title, Subject, Keywords...) are returned as metadata.

import { inflateSync } from "node:zlib";

export interface PdfSpan {
  text: string;
  hidden?: "pdf-invisible" | "pdf-white" | "pdf-tiny" | "pdf-off-page";
}

export interface PdfText {
  spans: PdfSpan[];
  meta: string[];
  streams: number;
  unreadable: number;
}

function latin1(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

function unescapePdfString(s: string): string {
  return s.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (_m, e: string) => {
    if (/^[0-7]+$/.test(e)) return String.fromCharCode(parseInt(e, 8));
    return ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", "(": "(", ")": ")", "\\": "\\" } as Record<string, string>)[e] ?? "";
  });
}

type Tok = { t: "num"; v: number } | { t: "str"; v: string } | { t: "name"; v: string } | { t: "op"; v: string } | { t: "arr"; v: Tok[] };

function tokenize(src: string): Tok[] {
  const out: Tok[] = [];
  const stack: Tok[][] = [out];
  let i = 0;
  const push = (tok: Tok): void => void stack[stack.length - 1]!.push(tok);
  while (i < src.length) {
    const c = src[i]!;
    if (/\s/.test(c)) { i++; continue; }
    if (c === "%") { while (i < src.length && src[i] !== "\n") i++; continue; }
    if (c === "(") {
      let depth = 1, j = i + 1, s = "";
      while (j < src.length && depth) {
        const ch = src[j]!;
        if (ch === "\\") { s += ch + (src[j + 1] ?? ""); j += 2; continue; }
        if (ch === "(") depth++;
        if (ch === ")" && --depth === 0) break;
        s += ch; j++;
      }
      push({ t: "str", v: unescapePdfString(s) });
      i = j + 1;
      continue;
    }
    if (c === "<" && src[i + 1] !== "<") {
      const j = src.indexOf(">", i);
      const hex = src.slice(i + 1, j < 0 ? src.length : j).replace(/\s/g, "");
      let s = "";
      for (let k = 0; k < hex.length; k += 2) s += String.fromCharCode(parseInt(hex.slice(k, k + 2).padEnd(2, "0"), 16));
      push({ t: "str", v: s });
      i = j < 0 ? src.length : j + 1;
      continue;
    }
    if (c === "[") { const arr: Tok[] = []; push({ t: "arr", v: arr }); stack.push(arr); i++; continue; }
    if (c === "]") { if (stack.length > 1) stack.pop(); i++; continue; }
    if (c === "/") {
      const m = /^\/[^\s\/\[\]()<>{}%]*/.exec(src.slice(i, i + 128))!;
      push({ t: "name", v: m[0].slice(1) });
      i += m[0].length;
      continue;
    }
    const num = /^[+-]?(\d+\.?\d*|\.\d+)/.exec(src.slice(i, i + 32));
    if (num) { push({ t: "num", v: Number(num[0]) }); i += num[0].length; continue; }
    const op = /^[A-Za-z'"*]+|^[<>{}]{1,2}/.exec(src.slice(i, i + 16));
    if (op) { push({ t: "op", v: op[0] }); i += op[0].length; continue; }
    i++;
  }
  return out;
}

function pageBox(raw: string): [number, number, number, number] {
  const m = /\/MediaBox\s*\[\s*([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s+([-\d.]+)\s*\]/.exec(raw);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])] : [0, 0, 612, 792];
}

/** Text drawn in a PDF, each string with why a reader would not see it, if they would not. */
export function pdfText(bytes: Uint8Array): PdfText {
  const raw = latin1(bytes);
  const box = pageBox(raw);
  const spans: PdfSpan[] = [];
  const meta: string[] = [];
  let streams = 0, unreadable = 0;
  for (const m of raw.matchAll(/\/(Title|Subject|Keywords|Author|Creator)\s*\(((?:\\.|[^\\)])*)\)/g)) meta.push(unescapePdfString(m[2]!));
  const re = /<<((?:(?!>>)[\s\S]){0,800})>>\s*stream\r?\n/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw))) {
    const dict = m[1]!;
    const start = m.index + m[0].length;
    const lenM = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let end = lenM ? start + Number(lenM[1]) : raw.indexOf("endstream", start);
    if (end < start || end > raw.length) end = raw.indexOf("endstream", start);
    let data = bytes.subarray(start, end);
    if (/\/Subtype\s*\/Image|\/XObject|\/FontFile/.test(dict)) continue;
    if (/\/FlateDecode/.test(dict)) {
      try {
        data = inflateSync(data);
      } catch {
        unreadable++;
        continue;
      }
    } else if (/\/Filter/.test(dict)) {
      unreadable++;
      continue;
    }
    const content = latin1(data);
    if (!/\bBT\b/.test(content)) continue;
    streams++;
    let mode = 0, size = 12, fill = 0, scale = 1, x = 0, y = 0, lineX = 0, lineY = 0;
    const args: Tok[] = [];
    for (const tok of tokenize(content)) {
      if (tok.t !== "op") { args.push(tok); continue; }
      const n = (k: number): number => { const a = args[args.length - k]; return a && a.t === "num" ? a.v : 0; };
      switch (tok.v) {
        case "BT": x = lineX = 0; y = lineY = 0; scale = 1; break;
        case "Tr": mode = n(1); break;
        case "Tf": size = n(1); break;
        case "g": fill = n(1); break;
        case "rg": fill = Math.min(n(3), n(2), n(1)); break;
        case "k": fill = 1 - Math.max(n(4), n(3), n(2), n(1)); break;
        case "sc": case "scn": fill = args.length >= 3 ? Math.min(n(3), n(2), n(1)) : n(1); break;
        case "Td": case "TD": lineX += n(2); lineY += n(1); x = lineX; y = lineY; break;
        case "Tm": scale = Math.hypot(n(6), n(5)) || 1; lineX = x = n(2); lineY = y = n(1); break;
        case "T*": break;
        case "Tj": case "'": case '"': case "TJ": {
          const last = args[args.length - 1];
          const parts = last?.t === "str" ? [last.v] : last?.t === "arr" ? last.v.filter((t): t is { t: "str"; v: string } => t.t === "str").map((t) => t.v) : [];
          const text = parts.join("");
          if (!text.trim()) break;
          if (/[\x00-\x08\x0e-\x1f]/.test(text)) unreadable++;
          const effective = Math.abs(size * scale);
          let hidden: PdfSpan["hidden"];
          if (mode === 3 || mode === 7) hidden = "pdf-invisible";
          else if (fill > 0.97) hidden = "pdf-white";
          else if (effective < 1) hidden = "pdf-tiny";
          else if (x < box[0] - 50 || x > box[2] + 50 || y < box[1] - 50 || y > box[3] + 50) hidden = "pdf-off-page";
          spans.push({ text, ...(hidden ? { hidden } : {}) });
          break;
        }
        default: break;
      }
      args.length = 0;
    }
  }
  return { spans, meta, streams, unreadable };
}
