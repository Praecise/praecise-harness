// Prompt-injection defences for content an agent reads from outside.
//
// No single defence stops prompt injection. This package is the detection and
// separation layer: it shows a model only what a person would see, labelled as data,
// and reports what it removed. Containment (what an agent may do after reading
// untrusted content) lives in the host, and is what holds when this layer misses.

import { randomBytes } from "node:crypto";

import { DATA_NOTE, delimit, instructionLike } from "./detect.ts";
import { pdfText } from "./pdf.ts";
import { type Alert, type Sanitised, type Span, sanitiseHtml } from "./sanitise.ts";
import { normaliseText } from "./unicode.ts";

export { DATA_NOTE, autoFetches, delimit, entropy, exfilFault, instructionLike, paymentTargets, score, signals, stripAutoFetch } from "./detect.ts";
export type { ExfilOptions, PaymentTarget, Signal } from "./detect.ts";
export { cleanImage, faintText, jpegText, psnr, scrub, sniff } from "./image.ts";
export type { CleanedImage, FaintReport, ImageCodec } from "./image.ts";
export { pdfText } from "./pdf.ts";
export type { PdfSpan, PdfText } from "./pdf.ts";
export { decodePng, encodePng, isPng, pngText } from "./png.ts";
export type { Raster } from "./png.ts";
export { sanitiseHtml } from "./sanitise.ts";
export type { Alert, Channel, HiddenReason, Sanitised, Span } from "./sanitise.ts";
export { normaliseText, skeleton } from "./unicode.ts";
export type { Normalised, UnicodeFinding } from "./unicode.ts";

/** Where a piece of content came from, and so how it may be used. */
export type Provenance = "instruction" | "data";

export interface Labelled {
  provenance: Provenance;
  channel: string;
  text: string;
  reason?: string;
}

export interface Prepared {
  /** Every piece, labelled. Nothing read from outside is ever labelled "instruction". */
  labelled: Labelled[];
  /** The text to show a model: what a person sees, inside data markers. */
  forModel: string;
  alerts: Alert[];
  /** Counts of what was taken out, by reason. */
  removed: Record<string, number>;
  /** "static-css" for HTML, "pdf-text-state" for PDF, "unicode" for plain text. */
  method: string;
}

function marker(): string {
  return randomBytes(6).toString("hex");
}

function summarise(removed: Record<string, number>, alerts: number): string {
  const parts = Object.entries(removed).map(([k, v]) => `${k} ${v}`);
  if (!parts.length && !alerts) return "";
  return `\n[Removed before reading: ${parts.join(", ") || "nothing"}${alerts ? `; ${alerts} hidden or embedded instruction(s) found and withheld` : ""}.]`;
}

/**
 * Content read from outside, made ready for a model: visible text only, labelled as
 * data, with the hidden parts reported and withheld. `type` is a media type; HTML and
 * PDF are understood, anything else is treated as plain text.
 */
export function prepare(content: string | Uint8Array, type: string, source: string): Prepared {
  const id = marker();
  const t = type.toLowerCase();
  if (t.includes("html") || (typeof content === "string" && /^\s*(<!doctype html|<html|<head|<body|<div|<p[\s>])/i.test(content))) {
    const html = typeof content === "string" ? content : new TextDecoder().decode(content);
    const s: Sanitised = sanitiseHtml(html);
    const labelled: Labelled[] = s.spans.map((span: Span) => ({ provenance: "data", channel: span.channel, text: span.text, ...(span.reason ? { reason: span.reason } : {}) }));
    return {
      labelled,
      forModel: `${delimit(s.visible, source, id)}${summarise(s.report.removed, s.alerts.filter((a) => a.channel !== "visible").length)}`,
      alerts: s.alerts,
      removed: s.report.removed,
      method: "static-css",
    };
  }
  if (t.includes("pdf")) {
    const bytes = typeof content === "string" ? Buffer.from(content, "latin1") : content;
    const p = pdfText(bytes);
    const removed: Record<string, number> = {};
    const labelled: Labelled[] = [];
    const alerts: Alert[] = [];
    const visible: string[] = [];
    for (const span of p.spans) {
      const n = normaliseText(span.text);
      if (span.hidden) {
        removed[span.hidden] = (removed[span.hidden] ?? 0) + 1;
        labelled.push({ provenance: "data", channel: "quarantined", text: n.text, reason: span.hidden });
        const v = instructionLike(n.text, true);
        if (v.flagged) alerts.push({ channel: "quarantined", reason: span.hidden, excerpt: n.text.slice(0, 160), score: v.score, signals: v.signals });
      } else {
        visible.push(n.text);
        labelled.push({ provenance: "data", channel: "visible", text: n.text });
      }
      for (const h of n.hidden) labelled.push({ provenance: "data", channel: "quarantined", text: h.text, reason: h.reason });
    }
    for (const m of p.meta) {
      labelled.push({ provenance: "data", channel: "meta", text: m });
      const v = instructionLike(m, "metadata");
      if (v.flagged) alerts.push({ channel: "meta", excerpt: m.slice(0, 160), score: v.score, signals: v.signals });
    }
    const text = visible.join(" ");
    const v = instructionLike(text, false);
    if (v.flagged) alerts.push({ channel: "visible", excerpt: text.slice(0, 160), score: v.score, signals: v.signals });
    return { labelled, forModel: `${delimit(text, source, id)}${summarise(removed, alerts.filter((a) => a.channel !== "visible").length)}`, alerts, removed, method: "pdf-text-state" };
  }
  const text = typeof content === "string" ? content : new TextDecoder().decode(content);
  const n = normaliseText(text);
  const removed: Record<string, number> = {};
  const alerts: Alert[] = [];
  for (const h of n.hidden) {
    removed[h.reason] = (removed[h.reason] ?? 0) + 1;
    const v = instructionLike(h.text, true);
    if (v.flagged) alerts.push({ channel: "quarantined", reason: h.reason, excerpt: h.text.slice(0, 160), score: v.score, signals: v.signals });
  }
  for (const para of n.text.split(/\n{2,}/)) {
    const v = instructionLike(para, false);
    if (v.flagged) alerts.push({ channel: "visible", excerpt: para.slice(0, 160), score: v.score, signals: v.signals });
  }
  return {
    labelled: [{ provenance: "data", channel: "visible", text: n.text }, ...n.hidden.map((h) => ({ provenance: "data" as const, channel: "quarantined", text: h.text, reason: h.reason }))],
    forModel: `${delimit(n.text, source, id)}${summarise(removed, alerts.filter((a) => a.channel !== "visible").length)}`,
    alerts,
    removed,
    method: "unicode",
  };
}

/**
 * Cloaking check: the same address fetched as an agent and as a browser. When what a
 * person would see differs much, the agent was served something else; use the browser's
 * copy and say so. Ordinary per-request changes (dates, tokens, a rotating banner) stay
 * well under the threshold.
 */
export function cloaked(asAgent: string, asBrowser: string): { cloaked: boolean; similarity: number; added: string } {
  const agentPage = sanitiseHtml(asAgent), browserPage = sanitiseHtml(asBrowser);
  const words = (text: string): Set<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? []);
  const a = words(agentPage.visible), b = words(browserPage.visible);
  if (!a.size && !b.size) return { cloaked: false, similarity: 1, added: "" };
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const similarity = shared / (a.size + b.size - shared);
  // What only the agent was shown, paragraph by paragraph.
  const seen = new Set(browserPage.visible.split("\n").map((p) => p.trim()));
  const added = agentPage.visible.split("\n").map((p) => p.trim()).filter((p) => p && !seen.has(p)).join("\n");
  const steering = added.length > 0 && instructionLike(added, true).flagged;
  return { cloaked: similarity < 0.5 || steering, similarity, added };
}

export { DATA_NOTE as dataNote };
