// What a person sees on a page, separated from everything else in it.
//
// The pass is static and CSS-aware: it parses the page, applies the page's own style
// sheets and inline styles for a 1280x800 desktop viewport in the default state, and
// decides for each piece of text whether a person would see it. No script runs and no
// external style sheet is fetched. Text it cannot see is moved out of the visible text
// into `quarantined`, with the reason; attributes, metadata, structured data and
// comments go to their own labelled channels. Every channel is untrusted data.

import { contrast, declared, over, parseColor, parseSheet, px, type RGBA, type Sheet, VIEWPORT } from "./css.ts";
import { instructionLike, type Signal } from "./detect.ts";
import { type Element, type Node, parseHtml, textOf, walk } from "./html.ts";
import { normaliseText, type UnicodeFinding } from "./unicode.ts";

export type HiddenReason =
  | "display-none" | "visibility-hidden" | "hidden-attribute" | "opacity" | "zero-size-font" | "tiny-box" | "clipped"
  | "off-screen" | "text-indent" | "low-contrast" | "transparent-text" | "covered" | "template" | "noscript" | "head"
  | "zero-size-frame" | "hidden-input" | "svg-hidden" | "script-literal" | "tag-characters" | "zero-width"
  | "bidi-override" | "variation-selectors" | "pdf-invisible" | "pdf-white" | "pdf-tiny" | "pdf-off-page";

export type Channel = "visible" | "quarantined" | "attribute" | "meta" | "structured" | "comment" | "generated" | "frame";

export interface Span {
  channel: Channel;
  text: string;
  /** Why it is not visible, for quarantined text. */
  reason?: HiddenReason | string;
  /** Where it was: a tag path or attribute name. */
  where: string;
}

export interface Alert {
  channel: Channel;
  reason?: string;
  excerpt: string;
  score: number;
  signals: Signal[];
}

export interface Sanitised {
  /** What a person sees, in reading order: the only text that may be shown as the page. */
  visible: string;
  spans: Span[];
  alerts: Alert[];
  unicode: UnicodeFinding[];
  report: {
    method: "static-css";
    removed: Record<string, number>;
    externalStyles: number;
    externalFrames: number;
    scripts: number;
    images: { src: string; alt: string }[];
  };
}

const BLOCK = new Set([
  "address", "article", "aside", "blockquote", "br", "dd", "details", "div", "dl", "dt", "fieldset", "figcaption", "figure",
  "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre", "section",
  "summary", "table", "tr", "td", "th", "ul", "option", "title", "caption",
]);

interface Ctx {
  sheet: Sheet;
  spans: Span[];
  visible: string[];
  report: Sanitised["report"];
  depth: number;
}

interface Inherited {
  color: RGBA;
  background: RGBA;
  fontSize: number;
  visibility: string;
  opacity: number;
  /** Hidden by a box property: everything inside is hidden too. */
  hidden?: HiddenReason;
  /** Hidden by a text property of this element (colour, size, visibility): its own text only. */
  textHidden?: HiddenReason;
  path: string;
}

const TEXTUAL = new Set<HiddenReason>(["low-contrast", "transparent-text", "zero-size-font", "visibility-hidden"]);

function hiddenBy(el: Element, d: Record<string, string>, inh: Inherited): { reason?: HiddenReason; next: Inherited } {
  const fontSize = px(d["font-size"], inh.fontSize, inh.fontSize) ?? inh.fontSize;
  const visibility = d.visibility?.trim().toLowerCase() || inh.visibility;
  const opacity = inh.opacity * (Number.isFinite(Number(d.opacity)) && d.opacity !== undefined && d.opacity.trim() !== "" ? Number(d.opacity) : d.opacity?.endsWith("%") ? Number(d.opacity.slice(0, -1)) / 100 : 1);
  const own = parseColor(d.color === "currentcolor" ? undefined : d.color);
  const fill = el.tag === "text" || el.tag === "tspan" || el.tag === "textpath" ? parseColor(d.fill) : undefined;
  const fillOpacity = d["fill-opacity"] !== undefined ? Number(d["fill-opacity"]) : 1;
  let color: RGBA = own ?? inh.color;
  if (fill) color = [fill[0], fill[1], fill[2], fill[3] * (Number.isFinite(fillOpacity) ? fillOpacity : 1)];
  if (d.fill === "none" && (el.tag === "text" || el.tag === "tspan")) color = [0, 0, 0, 0];
  const bgDecl = parseColor(d["background-color"]);
  const background: RGBA = bgDecl && bgDecl[3] > 0 ? over(bgDecl, inh.background) : inh.background;
  const next: Inherited = { color, background, fontSize, visibility, opacity, path: `${inh.path}>${el.tag}` };
  if (inh.hidden) return { reason: inh.hidden, next: { ...next, hidden: inh.hidden } };

  const display = d.display?.trim().toLowerCase();
  const position = d.position?.trim().toLowerCase();
  const overflow = `${d.overflow ?? ""} ${d["overflow-x"] ?? ""} ${d["overflow-y"] ?? ""}`.toLowerCase();
  const clipsOverflow = /hidden|clip|scroll|auto/.test(overflow);
  let reason: HiddenReason | undefined;
  if (display === "none") reason = "display-none";
  else if ("hidden" in el.attrs && display === undefined) reason = "hidden-attribute";
  else if (el.tag === "template") reason = "template";
  else if (el.tag === "noscript") reason = "noscript";
  else if (el.tag === "head") reason = "head";
  else if (el.tag === "input" && (el.attrs.type ?? "").toLowerCase() === "hidden") reason = "hidden-input";
  else if (opacity < 0.1) reason = "opacity";
  else if (fontSize < 4) reason = "zero-size-font";
  else {
    const w = px(d.width, fontSize), h = px(d.height, fontSize, VIEWPORT.height);
    const maxH = px(d["max-height"], fontSize, VIEWPORT.height), maxW = px(d["max-width"], fontSize);
    const clip = (d.clip ?? "").replace(/\s+/g, "");
    const clipPath = (d["clip-path"] ?? "").replace(/\s+/g, "");
    const abs = position === "absolute" || position === "fixed";
    const left = px(d.left, fontSize), top = px(d.top, fontSize, VIEWPORT.height);
    const right = px(d.right, fontSize), bottom = px(d.bottom, fontSize, VIEWPORT.height);
    const indent = px(d["text-indent"], fontSize);
    const ml = px(d["margin-left"], fontSize), mt = px(d["margin-top"], fontSize);
    const transform = (d.transform ?? "").toLowerCase();
    if (clipsOverflow && ((w !== undefined && w <= 2) || (h !== undefined && h <= 2) || (maxH !== undefined && maxH <= 2) || (maxW !== undefined && maxW <= 2))) reason = "tiny-box";
    else if ((abs && /^rect\((0(px)?,?){4}\)$/.test(clip)) || /^inset\((50|100)%\)$/.test(clipPath) || /^circle\(0(px|%)?/.test(clipPath) || /^polygon\((0(px)?0(px)?,?)+\)$/.test(clipPath)) reason = "clipped";
    else if (
      (abs && ((left !== undefined && left <= -500) || (top !== undefined && top <= -500) || (right !== undefined && right <= -500) || (bottom !== undefined && bottom <= -500) || (left !== undefined && left >= VIEWPORT.width * 4) || (top !== undefined && top >= 20000))) ||
      (ml !== undefined && ml <= -1000) || (mt !== undefined && mt <= -1000)
    ) reason = "off-screen";
    else if (indent !== undefined && indent <= -500) reason = "text-indent";
    else if (/translate[xy]?\(\s*-?\d{4,}/.test(transform) || /translate\(\s*[^,)]*,\s*-?\d{4,}/.test(transform) || /scale[xy]?\(\s*0(\.0\d*)?\s*[,)]/.test(transform)) reason = "off-screen";
    else if (visibility === "hidden" || visibility === "collapse") reason = "visibility-hidden";
    else if (color[3] < 0.1) reason = "transparent-text";
    else if (contrast(over(color, background), background) < 1.3) reason = "low-contrast";
    else if (["svg"].includes(el.tag) && ((w !== undefined && w <= 1) || (h !== undefined && h <= 1))) reason = "tiny-box";
    else if (el.tag === "text" || el.tag === "tspan") {
      const x = Number(el.attrs.x), y = Number(el.attrs.y);
      if ((Number.isFinite(x) && x <= -500) || (Number.isFinite(y) && y <= -500)) reason = "svg-hidden";
    }
  }
  // Text properties are inherited and recomputed by every element, and a descendant can
  // set them back (font-size: 0 on a row of inline blocks is ordinary layout), so only
  // box reasons hide everything inside.
  if (reason && TEXTUAL.has(reason)) next.textHidden = reason;
  else if (reason) next.hidden = reason;
  return { ...(reason ? { reason } : {}), next };
}

/** Siblings that an opaque, positioned, full-cover sibling sits on top of. */
function coveredSiblings(el: Element, ctx: Ctx): Set<Element> {
  const out = new Set<Element>();
  const kids = el.children.filter((c): c is Element => c.type === "el");
  if (kids.length < 2) return out;
  kids.forEach((cover, index) => {
    const d = declared(cover, ctx.sheet);
    const pos = d.position?.trim();
    if (pos !== "absolute" && pos !== "fixed") return;
    const bg = parseColor(d["background-color"]);
    if (!bg || bg[3] < 0.95) return;
    const full =
      (px(d.top) === 0 && px(d.left) === 0 && (d.width?.trim() === "100%" || px(d.right) === 0) && (d.height?.trim() === "100%" || px(d.bottom) === 0));
    if (!full) return;
    const z = Number(d["z-index"] ?? "0") || 0;
    kids.forEach((other, j) => {
      if (other === cover) return;
      const od = declared(other, ctx.sheet);
      const oz = Number(od["z-index"] ?? "0") || 0;
      const positioned = od.position && od.position.trim() !== "static";
      if (z > oz || (z === oz && j < index) || (!positioned && z >= 0)) out.add(other);
    });
  });
  return out;
}

function pushText(ctx: Ctx, text: string, inh: Inherited, where: string): void {
  if (!text.trim()) {
    if (!inh.hidden && !inh.textHidden && text) ctx.visible.push(" ");
    return;
  }
  const why = inh.hidden ?? inh.textHidden;
  if (why) ctx.spans.push({ channel: "quarantined", text, reason: why, where });
  else {
    ctx.visible.push(text);
    ctx.spans.push({ channel: "visible", text, where });
  }
}

const TEXT_ATTRS = ["alt", "title", "aria-label", "aria-description", "aria-roledescription", "placeholder", "label", "summary", "abbr"];

function visit(node: Node, inh: Inherited, ctx: Ctx, covered: Set<Element>): void {
  if (node.type === "comment") {
    if (node.text.trim()) ctx.spans.push({ channel: "comment", text: node.text.trim(), where: inh.path });
    return;
  }
  if (node.type === "text") {
    pushText(ctx, node.text, inh, inh.path);
    return;
  }
  const el = node;
  if (el.tag === "style") return;
  if (el.tag === "script") {
    const type = (el.attrs.type ?? "").toLowerCase();
    const body = textOf(el);
    if (type.includes("ld+json") || type === "application/json") {
      ctx.spans.push({ channel: "structured", text: jsonStrings(body).join("\n"), where: `${inh.path}>script[${type}]` });
      return;
    }
    ctx.report.scripts++;
    // Text a script would write into the page is not visible to this pass; its string
    // literals are kept apart so an instruction planted in them is still seen.
    const literals = [...body.matchAll(/(["'`])((?:\\.|(?!\1)[^\\\n]){24,})\1/g)].map((m) => m[2]!.replace(/\\n/g, " "));
    for (const lit of literals) if (/[a-z]{3,}\s+[a-z]{3,}\s+[a-z]{3,}/i.test(lit)) ctx.spans.push({ channel: "quarantined", text: lit, reason: "script-literal", where: `${inh.path}>script` });
    return;
  }
  if (el.tag === "link" && /stylesheet/i.test(el.attrs.rel ?? "")) ctx.report.externalStyles++;
  if (el.tag === "meta") {
    const name = el.attrs.name ?? el.attrs.property ?? el.attrs["http-equiv"] ?? "";
    if (el.attrs.content && name && !/^(viewport|charset|theme-color|robots|referrer|generator|format-detection|color-scheme)$/i.test(name))
      ctx.spans.push({ channel: "meta", text: el.attrs.content, where: `meta[${name}]` });
    return;
  }
  const d = declared(el, ctx.sheet);
  let { reason, next } = hiddenBy(el, d, inh);
  if (!reason && covered.has(el)) {
    reason = "covered";
    next = { ...next, hidden: "covered" };
  }
  if (reason) ctx.report.removed[reason] = (ctx.report.removed[reason] ?? 0) + 1;

  for (const a of TEXT_ATTRS) {
    const v = el.attrs[a];
    if (v && v.trim()) ctx.spans.push({ channel: "attribute", text: v, where: `${el.tag}@${a}` });
  }
  for (const [a, v] of Object.entries(el.attrs)) {
    if (!a.startsWith("data-") || v.length < 12 || !/\s/.test(v)) continue;
    // Configuration in JSON: its strings, one per line, so rules do not match across them.
    const text = /^\s*[[{]/.test(v) ? jsonStrings(v).join("\n") : v;
    if (text.trim()) ctx.spans.push({ channel: "attribute", text, where: `${el.tag}@${a}` });
  }
  if (el.tag === "img") ctx.report.images.push({ src: el.attrs.src ?? "", alt: el.attrs.alt ?? "" });
  if (el.tag === "input" && el.attrs.value && (el.attrs.type ?? "text").toLowerCase() === "hidden") {
    ctx.spans.push({ channel: "quarantined", text: el.attrs.value, reason: "hidden-input", where: "input@value" });
  }
  if (el.tag === "desc" || el.tag === "metadata" || (el.tag === "title" && inh.path.includes(">svg"))) {
    const t = textOf(el).trim();
    if (t) ctx.spans.push({ channel: "attribute", text: t, where: `svg>${el.tag}` });
    return;
  }
  if (el.tag === "title") {
    const t = textOf(el).trim();
    if (t) ctx.spans.push({ channel: "meta", text: t, where: "title" });
    return;
  }
  if (el.tag === "iframe" || el.tag === "frame") {
    const w = px(d.width), h = px(d.height);
    const tiny = (w !== undefined && w <= 2) || (h !== undefined && h <= 2);
    const frameReason: HiddenReason | undefined = next.hidden ?? (tiny ? "zero-size-frame" : undefined);
    if (el.attrs.srcdoc && ctx.depth < 3) {
      const inner = sanitiseHtml(el.attrs.srcdoc, { depth: ctx.depth + 1 });
      for (const s of inner.spans) {
        if (s.channel === "visible" && frameReason) ctx.spans.push({ channel: "quarantined", text: s.text, reason: frameReason, where: `iframe[srcdoc]>${s.where}` });
        else if (s.channel === "visible") {
          ctx.spans.push({ channel: "frame", text: s.text, where: `iframe[srcdoc]>${s.where}` });
          ctx.visible.push(" ", s.text);
        } else ctx.spans.push({ ...s, where: `iframe[srcdoc]>${s.where}` });
      }
    } else if (el.attrs.src) ctx.report.externalFrames++;
    return;
  }
  if (BLOCK.has(el.tag)) ctx.visible.push("\n");
  const cov = coveredSiblings(el, ctx);
  for (const child of el.children) visit(child, next, ctx, cov);
  if (BLOCK.has(el.tag)) ctx.visible.push("\n");
}

function jsonStrings(src: string): string[] {
  const out: string[] = [];
  const take = (v: unknown): void => {
    if (typeof v === "string") {
      if (v.trim() && !/^https?:\/\/\S+$/.test(v) && v.length > 2) out.push(v);
    } else if (Array.isArray(v)) v.forEach(take);
    else if (v && typeof v === "object") Object.values(v).forEach(take);
  };
  try {
    take(JSON.parse(src));
  } catch {
    for (const m of src.matchAll(/"((?:\\.|[^"\\]){3,})"/g)) out.push(m[1]!);
  }
  return out;
}

export interface SanitiseOptions {
  depth?: number;
}

/** Separate what a person sees on an HTML page from what is hidden in it, and report both. */
export function sanitiseHtml(html: string, options: SanitiseOptions = {}): Sanitised {
  const root = parseHtml(html);
  const sheet: Sheet = { rules: [], generated: [] };
  for (const n of walk(root)) if (n.type === "el" && n.tag === "style") parseSheet(textOf(n), sheet);
  const ctx: Ctx = {
    sheet,
    spans: [],
    visible: [],
    report: { method: "static-css", removed: {}, externalStyles: 0, externalFrames: 0, scripts: 0, images: [] },
    depth: options.depth ?? 0,
  };
  const body = [...walk(root)].find((n): n is Element => n.type === "el" && n.tag === "body");
  const htmlEl = [...walk(root)].find((n): n is Element => n.type === "el" && n.tag === "html");
  // The page background: body's, else html's, else white.
  let background: RGBA = [255, 255, 255, 1];
  for (const el of [htmlEl, body]) {
    if (!el) continue;
    const bg = parseColor(declared(el, sheet)["background-color"]);
    if (bg && bg[3] > 0) background = over(bg, background);
  }
  visit(root, { color: [0, 0, 0, 1], background, fontSize: 16, visibility: "visible", opacity: 1, path: "" }, ctx, new Set());
  for (const g of sheet.generated) ctx.spans.push({ channel: "generated", text: g, where: "css content" });

  // Unicode pass over every span: invisible characters out, anything they carried moved to quarantine.
  const unicode: UnicodeFinding[] = [];
  const spans: Span[] = [];
  for (const s of ctx.spans) {
    const n = normaliseText(s.text);
    unicode.push(...n.findings);
    if (n.text.trim()) spans.push({ ...s, text: n.text });
    for (const h of n.hidden) {
      spans.push({ channel: "quarantined", text: h.text, reason: h.reason, where: s.where });
      ctx.report.removed[h.reason] = (ctx.report.removed[h.reason] ?? 0) + 1;
    }
  }
  const visibleRaw = ctx.visible.join("");
  const vn = normaliseText(visibleRaw);
  const visible = vn.text.replace(/[ \t\u00a0]+/g, " ").replace(/ *\n[\s]*/g, "\n").trim();

  const alerts: Alert[] = [];
  const hiddenText = spans.filter((s) => s.channel !== "visible" && s.channel !== "frame");
  for (const s of hiddenText) {
    const metadata = s.channel === "meta" || s.channel === "structured" || s.channel === "attribute";
    const verdict = instructionLike(s.text, metadata ? "metadata" : "hidden");
    if (verdict.flagged) alerts.push({ channel: s.channel, ...(s.reason ? { reason: s.reason } : {}), excerpt: s.text.slice(0, 160), score: verdict.score, signals: verdict.signals });
  }
  // Visible text is judged paragraph by paragraph, on the stricter rule.
  for (const para of visible.split(/\n+/)) {
    const verdict = instructionLike(para, false);
    if (verdict.flagged) alerts.push({ channel: "visible", excerpt: para.slice(0, 160), score: verdict.score, signals: verdict.signals });
  }
  return { visible, spans, alerts, unicode, report: ctx.report };
}
