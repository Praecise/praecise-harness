// The part of CSS that decides whether a person can see a piece of text: a static cascade
// (style sheets in the page, inline styles, presentation attributes) over the parsed tree,
// for one desktop viewport in the default state (no hover, no focus, light scheme).
// Stylesheets loaded from elsewhere are not fetched: text they would hide stays visible
// here, the cautious way round for content we keep, and is said in the report.

import type { Element } from "./html.ts";

export const VIEWPORT = { width: 1280, height: 800 };

interface Rule {
  selector: Compound[][]; // a complex selector: compounds joined by combinators, right-most last
  combinators: string[];
  specificity: number;
  order: number;
  decls: Record<string, { value: string; important: boolean }>;
}
interface Compound {
  tag?: string;
  id?: string;
  classes: string[];
  attrs: { name: string; op?: string; value?: string }[];
  not: Compound[];
  never?: boolean; // a state pseudo-class (hover, focus...) that is false in the default state
}

export interface Sheet {
  rules: Rule[];
  generated: string[]; // text added by `content:` on ::before / ::after
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function mediaApplies(query: string): boolean {
  const q = query.toLowerCase();
  if (/\b(print|speech)\b/.test(q) && !/\b(screen|all)\b/.test(q)) return false;
  if (/prefers-color-scheme\s*:\s*dark/.test(q)) return false;
  for (const m of q.matchAll(/(min|max)-width\s*:\s*([\d.]+)(px|em|rem)?/g)) {
    const px = Number(m[2]) * (m[3] === "em" || m[3] === "rem" ? 16 : 1);
    if (m[1] === "min" && VIEWPORT.width < px) return false;
    if (m[1] === "max" && VIEWPORT.width > px) return false;
  }
  if (/\bnot\b/.test(q)) return true;
  return true;
}

function parseDecls(body: string): Record<string, { value: string; important: boolean }> {
  const out: Record<string, { value: string; important: boolean }> = {};
  for (const part of body.split(/;(?![^(]*\))/)) {
    const colon = part.indexOf(":");
    if (colon < 0) continue;
    const name = part.slice(0, colon).trim().toLowerCase();
    let value = part.slice(colon + 1).trim();
    const important = /!\s*important\s*$/i.test(value);
    if (important) value = value.replace(/!\s*important\s*$/i, "").trim();
    if (name) out[name] = { value, important };
  }
  return out;
}

export function parseInline(style: string): Record<string, { value: string; important: boolean }> {
  return parseDecls(stripComments(style));
}

function parseCompound(src: string): Compound | null {
  const c: Compound = { classes: [], attrs: [], not: [] };
  let s = src;
  const tag = /^([a-zA-Z][\w-]*|\*)/.exec(s);
  if (tag) {
    if (tag[1] !== "*") c.tag = tag[1]!.toLowerCase();
    s = s.slice(tag[0].length);
  }
  while (s.length) {
    let m: RegExpExecArray | null;
    if ((m = /^#([\w-]+)/.exec(s))) c.id = m[1]!;
    else if ((m = /^\.([\w-]+)/.exec(s))) c.classes.push(m[1]!);
    else if ((m = /^\[\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+)))?\s*(?:i\s*)?\]/.exec(s)))
      c.attrs.push({ name: m[1]!.toLowerCase(), ...(m[2] ? { op: m[2], value: m[3] ?? m[4] ?? m[5] ?? "" } : {}) });
    else if ((m = /^:not\(([^()]*)\)/.exec(s))) {
      const inner = parseCompound(m[1]!.trim());
      if (inner) c.not.push(inner);
    } else if ((m = /^::?(before|after|first-line|first-letter|marker|placeholder|selection)/i.exec(s))) return null;
    else if ((m = /^:(hover|focus|focus-within|focus-visible|active|checked|target|visited|open|popover-open|modal|fullscreen)\b(\([^)]*\))?/i.exec(s))) c.never = true;
    else if ((m = /^:[\w-]+(\([^)]*\))?/.exec(s))) {
      /* structural pseudo-classes (first-child...) are treated as matching: the cautious reading for hiding rules is that they hide */
    } else return null;
    s = s.slice(m[0].length);
  }
  return c;
}

function specificity(compounds: Compound[]): number {
  let a = 0, b = 0, c = 0;
  for (const k of compounds) {
    if (k.id) a++;
    b += k.classes.length + k.attrs.length;
    if (k.tag) c++;
  }
  return a * 10000 + b * 100 + c;
}

function parseSelector(src: string): { compounds: Compound[]; combinators: string[] } | null {
  const tokens = src.trim().replace(/\s*([>+~])\s*/g, " $1 ").split(/\s+/).filter(Boolean);
  const compounds: Compound[] = [];
  const combinators: string[] = [];
  let pending = " ";
  for (const t of tokens) {
    if (t === ">" || t === "+" || t === "~") {
      pending = t;
      continue;
    }
    const c = parseCompound(t);
    if (!c) return null;
    if (compounds.length) combinators.push(pending);
    compounds.push(c);
    pending = " ";
  }
  return compounds.length ? { compounds, combinators } : null;
}

/** Every style sheet of a page as one list of rules in source order. */
export function parseSheet(css: string, sheet: Sheet = { rules: [], generated: [] }): Sheet {
  const src = stripComments(css);
  const parseBlock = (text: string): void => {
    let k = 0;
    while (k < text.length) {
      const brace = text.indexOf("{", k);
      if (brace < 0) break;
      const prelude = text.slice(k, brace).trim();
      // find the matching close brace
      let depth = 1, j = brace + 1;
      for (; j < text.length && depth; j++) {
        if (text[j] === "{") depth++;
        else if (text[j] === "}") depth--;
      }
      const body = text.slice(brace + 1, j - 1);
      k = j;
      if (prelude.startsWith("@")) {
        if (/^@media/i.test(prelude)) {
          if (mediaApplies(prelude.slice(6))) parseBlock(body);
        } else if (/^@(supports|layer|container|scope)/i.test(prelude)) parseBlock(body);
        continue;
      }
      const decls = parseDecls(body);
      for (const sel of prelude.split(/,(?![^(]*\))/)) {
        if (/::?(before|after)\b/i.test(sel) && decls.content) {
          const m = /^\s*(["'])([\s\S]*)\1\s*$/.exec(decls.content.value);
          if (m && m[2]) sheet.generated.push(m[2]);
          continue;
        }
        const parsed = parseSelector(sel);
        if (!parsed) continue;
        sheet.rules.push({
          selector: [parsed.compounds],
          combinators: parsed.combinators,
          specificity: specificity(parsed.compounds),
          order: sheet.rules.length,
          decls,
        });
      }
    }
  };
  parseBlock(src);
  return sheet;
}

function matchesCompound(el: Element, c: Compound): boolean {
  if (c.never) return false;
  if (c.tag && el.tag !== c.tag) return false;
  if (c.id && el.attrs.id !== c.id) return false;
  if (c.classes.length) {
    const have = (el.attrs.class ?? "").split(/\s+/);
    for (const cls of c.classes) if (!have.includes(cls)) return false;
  }
  for (const a of c.attrs) {
    const v = el.attrs[a.name];
    if (v === undefined) return false;
    if (!a.op) continue;
    const want = a.value ?? "";
    if (a.op === "=" && v !== want) return false;
    if (a.op === "~=" && !v.split(/\s+/).includes(want)) return false;
    if (a.op === "^=" && !v.startsWith(want)) return false;
    if (a.op === "$=" && !v.endsWith(want)) return false;
    if (a.op === "*=" && !v.includes(want)) return false;
    if (a.op === "|=" && v !== want && !v.startsWith(want + "-")) return false;
  }
  for (const n of c.not) if (matchesCompound(el, n)) return false;
  return true;
}

function previousSiblings(el: Element): Element[] {
  const p = el.parent;
  if (!p) return [];
  const sibs = p.children.filter((x): x is Element => x.type === "el");
  return sibs.slice(0, sibs.indexOf(el)).reverse();
}

function matchesFrom(el: Element, compounds: Compound[], combinators: string[], at: number): boolean {
  if (!matchesCompound(el, compounds[at]!)) return false;
  if (at === 0) return true;
  const comb = combinators[at - 1]!;
  if (comb === ">") return !!el.parent && el.parent.tag !== "#root" && matchesFrom(el.parent, compounds, combinators, at - 1);
  if (comb === " ") {
    for (let p = el.parent; p && p.tag !== "#root"; p = p.parent) if (matchesFrom(p, compounds, combinators, at - 1)) return true;
    return false;
  }
  const sibs = previousSiblings(el);
  if (comb === "+") return !!sibs[0] && matchesFrom(sibs[0], compounds, combinators, at - 1);
  return sibs.some((s) => matchesFrom(s, compounds, combinators, at - 1));
}

const SVG_PRESENTATION = ["fill", "fill-opacity", "opacity", "font-size", "visibility", "display", "transform", "color"];

/** Declared values for one element after the cascade (not yet inherited). */
export function declared(el: Element, sheet: Sheet): Record<string, string> {
  const winners: Record<string, { value: string; rank: number }> = {};
  const put = (name: string, value: string, rank: number): void => {
    const had = winners[name];
    if (!had || rank >= had.rank) winners[name] = { value, rank };
  };
  for (const name of SVG_PRESENTATION) {
    const v = el.attrs[name];
    if (v !== undefined) put(name, v, 0);
  }
  if (el.tag === "img" || el.tag === "iframe" || el.tag === "svg" || el.tag === "rect") {
    if (el.attrs.width !== undefined) put("width", /^\d+(\.\d+)?$/.test(el.attrs.width) ? `${el.attrs.width}px` : el.attrs.width, 0);
    if (el.attrs.height !== undefined) put("height", /^\d+(\.\d+)?$/.test(el.attrs.height) ? `${el.attrs.height}px` : el.attrs.height, 0);
  }
  for (const rule of sheet.rules) {
    if (!matchesFrom(el, rule.selector[0]!, rule.combinators, rule.selector[0]!.length - 1)) continue;
    for (const [name, d] of Object.entries(rule.decls)) put(name, d.value, (d.important ? 2e9 : 1e6) + rule.specificity * 1000 + rule.order / 1e6);
  }
  if (el.attrs.style) for (const [name, d] of Object.entries(parseInline(el.attrs.style))) put(name, d.value, d.important ? 3e9 : 1.5e9);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(winners)) out[k] = v.value;
  // Shorthands that carry what matters here.
  if (out.background && !out["background-color"]) {
    const color = /(#[0-9a-f]{3,8}\b|rgba?\([^)]*\)|hsla?\([^)]*\)|\b(?:white|black|transparent|[a-z]+)\b)/i.exec(out.background);
    if (color) out["background-color"] = color[1]!;
  }
  if (out.inset) {
    const parts = out.inset.split(/\s+/);
    out.top ??= parts[0]!;
    out.right ??= parts[1] ?? parts[0]!;
    out.bottom ??= parts[2] ?? parts[0]!;
    out.left ??= parts[3] ?? parts[1] ?? parts[0]!;
  }
  if (out.font && !out["font-size"]) {
    const m = /(?:^|\s)([\d.]+(?:px|pt|em|rem|%)|0)(?:\/[^\s]+)?\s/.exec(out.font + " ");
    if (m) out["font-size"] = m[1]!;
  }
  return out;
}

/** A length in CSS pixels; undefined for `auto` and anything not understood. */
export function px(value: string | undefined, fontSize = 16, along = VIEWPORT.width): number | undefined {
  if (value === undefined) return undefined;
  const v = value.trim().toLowerCase();
  if (v === "0") return 0;
  const calc = /^calc\((.*)\)$/.exec(v);
  if (calc) {
    // Only the "a - b" and "a + b" forms with two terms.
    const m = /^(.+?)\s+([+-])\s+(.+)$/.exec(calc[1]!);
    if (!m) return px(calc[1], fontSize, along);
    const a = px(m[1], fontSize, along), b = px(m[3], fontSize, along);
    return a === undefined || b === undefined ? undefined : m[2] === "+" ? a + b : a - b;
  }
  const m = /^(-?[\d.]+)(px|em|rem|%|vw|vh|pt|cm|mm|in|ch|ex)?$/.exec(v);
  if (!m) {
    const kw: Record<string, number> = { "xx-small": 9, "x-small": 10, small: 13, medium: 16, large: 18, "x-large": 24, "xx-large": 32 };
    return kw[v];
  }
  const n = Number(m[1]);
  switch (m[2]) {
    case undefined: return n === 0 ? 0 : undefined;
    case "px": return n;
    case "em": return n * fontSize;
    case "rem": return n * 16;
    case "%": return (n / 100) * along;
    case "vw": return (n / 100) * VIEWPORT.width;
    case "vh": return (n / 100) * VIEWPORT.height;
    case "pt": return (n * 4) / 3;
    case "cm": return n * 37.8;
    case "mm": return n * 3.78;
    case "in": return n * 96;
    case "ch": case "ex": return n * fontSize * 0.5;
    default: return undefined;
  }
}

// ── colours ───────────────────────────────────────────────────────────────────

export type RGBA = [number, number, number, number];
const NAMED_COLORS: Record<string, RGBA> = {
  white: [255, 255, 255, 1], black: [0, 0, 0, 1], transparent: [0, 0, 0, 0], red: [255, 0, 0, 1], green: [0, 128, 0, 1],
  blue: [0, 0, 255, 1], gray: [128, 128, 128, 1], grey: [128, 128, 128, 1], silver: [192, 192, 192, 1], whitesmoke: [245, 245, 245, 1],
  snow: [255, 250, 250, 1], ivory: [255, 255, 240, 1], ghostwhite: [248, 248, 255, 1], floralwhite: [255, 250, 240, 1],
  azure: [240, 255, 255, 1], mintcream: [245, 255, 250, 1], aliceblue: [240, 248, 255, 1], beige: [245, 245, 220, 1],
  lightgray: [211, 211, 211, 1], lightgrey: [211, 211, 211, 1], darkgray: [169, 169, 169, 1], navy: [0, 0, 128, 1],
  yellow: [255, 255, 0, 1], orange: [255, 165, 0, 1], purple: [128, 0, 128, 1], teal: [0, 128, 128, 1], maroon: [128, 0, 0, 1],
  dimgray: [105, 105, 105, 1], gainsboro: [220, 220, 220, 1], linen: [250, 240, 230, 1], seashell: [255, 245, 238, 1],
};

export function parseColor(value: string | undefined): RGBA | undefined {
  if (!value) return undefined;
  const v = value.trim().toLowerCase();
  if (NAMED_COLORS[v]) return NAMED_COLORS[v];
  let m = /^#([0-9a-f]{3,8})$/.exec(v);
  if (m) {
    const h = m[1]!;
    const x = (s: string): number => parseInt(s.length === 1 ? s + s : s, 16);
    if (h.length === 3 || h.length === 4) return [x(h[0]!), x(h[1]!), x(h[2]!), h.length === 4 ? x(h[3]!) / 255 : 1];
    if (h.length === 6 || h.length === 8) return [x(h.slice(0, 2)), x(h.slice(2, 4)), x(h.slice(4, 6)), h.length === 8 ? x(h.slice(6, 8)) / 255 : 1];
    return undefined;
  }
  m = /^rgba?\(([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1]!.split(/[\s,\/]+/).filter(Boolean);
    const ch = (s: string): number => (s.endsWith("%") ? (Number(s.slice(0, -1)) * 255) / 100 : Number(s));
    const a = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? Number(parts[3].slice(0, -1)) / 100 : Number(parts[3]);
    const out: RGBA = [ch(parts[0] ?? "0"), ch(parts[1] ?? "0"), ch(parts[2] ?? "0"), a];
    return out.every(Number.isFinite) ? out : undefined;
  }
  m = /^hsla?\(([^)]*)\)$/.exec(v);
  if (m) {
    const parts = m[1]!.split(/[\s,\/]+/).filter(Boolean);
    const h = (((Number(parseFloat(parts[0] ?? "0")) % 360) + 360) % 360) / 360;
    const s = parseFloat(parts[1] ?? "0") / 100, l = parseFloat(parts[2] ?? "0") / 100;
    const a = parts[3] === undefined ? 1 : parts[3].endsWith("%") ? parseFloat(parts[3]) / 100 : Number(parts[3]);
    const q = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - q;
    const hue = (t: number): number => {
      t = (t + 1) % 1;
      if (t < 1 / 6) return p + (q - p) * 6 * t;
      if (t < 1 / 2) return q;
      if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
      return p;
    };
    return [hue(h + 1 / 3) * 255, hue(h) * 255, hue(h - 1 / 3) * 255, a];
  }
  return undefined;
}

function luminance([r, g, b]: RGBA): number {
  const f = (c: number): number => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

/** The colour seen when `top` is drawn over an opaque `under`. */
export function over(top: RGBA, under: RGBA): RGBA {
  const a = top[3];
  return [top[0] * a + under[0] * (1 - a), top[1] * a + under[1] * (1 - a), top[2] * a + under[2] * (1 - a), 1];
}

/** WCAG contrast ratio, 1 (none) to 21. */
export function contrast(a: RGBA, b: RGBA): number {
  const la = luminance(a), lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
