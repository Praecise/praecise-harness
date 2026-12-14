/**
 * Asking what a set of decisions would cost before running them.
 *
 * Several questions about one state can be run more than one way: each in its own request,
 * together with the state saved once and restored for each question, or together with the
 * state kept in place. Which is cheapest depends on the machine serving them and on what it
 * is doing at that moment, which only the endpoint knows. An endpoint that quotes answers
 * `POST {url}/quote` with what each way would cost now: time in the queue, time to run,
 * memory, and when the quote stops being worth trusting.
 *
 * It is optional on both sides. An endpoint that does not quote answers 404, 405 or 501 and
 * `askQuote` returns nothing, so the same app runs on an ordinary endpoint. A quote reserves
 * nothing and changes no rule: what may run is still decided by the app's own approvals and
 * limits, and the caller sets the deadline.
 *
 * The request carries an identifier for the evidence and token counts, never the text.
 */

import { createHash } from "node:crypto";

import { ProviderError } from "./types.js";
import type { Endpoint } from "./wire/http.js";
import { bearer, send } from "./wire/http.js";

/** A way to run the questions of one request. */
export type QuotePath = "separate" | "grouped" | "grouped_in_place";

/** What is asked to be priced. */
export interface PlanRequest {
  /** An identifier for the evidence, scoped to the tenant: letters, digits and `._:-`. Never the text. */
  evidence: string;
  /** The version of that evidence the questions were prepared against. */
  stateVersion: number;
  /** Tokens of the shared state. */
  stateTokens: number;
  /** Tokens of each question's own part, one per question. */
  questionTokens: number[];
  /** The paths the caller would accept. Absent means any. */
  paths?: QuotePath[];
  /** How long the caller can wait for all the answers, in milliseconds from now. */
  deadlineMs?: number;
  /** Throughput work, which may wait longer in the queue. */
  batch?: boolean;
}

/** One way to run the request, priced. */
export interface PathQuote {
  path: QuotePath;
  inputTokens: number;
  runtimeMs: number;
  memoryBytes: number;
  /** The path copies state and the endpoint could not price the copy. */
  copyUnpriced?: boolean;
  /** Whether queue and runtime together are within the deadline; absent when none was named. */
  meetsDeadline?: boolean;
}

/** An endpoint's answer to a plan. */
export interface Quote {
  evidence: string;
  stateVersion: number;
  issuedMs: number;
  expiresMs: number;
  queueMs: number;
  /** Set when the request would be refused now: come back after this long. */
  retryAfterMs?: number;
  /** What the endpoint's rates rest on: 0 is a built-in prior, 1 is configured rates, more is requests completed there. */
  samples: number;
  /** The offered paths, cheapest runtime first. */
  paths: PathQuote[];
}

const PATHS: ReadonlySet<string> = new Set<QuotePath>(["separate", "grouped", "grouped_in_place"]);

const whole = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

/**
 * An identifier for a state that does not give the state away: a hash of the tenant and the
 * state, so two tenants with the same text do not share one, and the text cannot be read back.
 */
export function evidenceId(tenant: string, state: unknown): string {
  const text = typeof state === "string" ? state : JSON.stringify(state) ?? "";
  return `e-${createHash("sha256").update(`${tenant}\n${text}`).digest("hex").slice(0, 32)}`;
}

/** Where the quote surface lives: beside the endpoint's own paths, under no version. */
export function quoteUrl(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "").replace(/\/v\d[^/]*$/, "")}/quote`;
}

/** A quote read strictly: a field of the wrong type is a failure, never a guess. */
function quoteOf(raw: unknown): Quote {
  const q = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  const issuedMs = whole(q.issued_ms);
  const expiresMs = whole(q.expires_ms);
  const queueMs = whole(q.queue_ms);
  const stateVersion = whole(q.state_version);
  if (typeof q.evidence !== "string" || issuedMs === undefined || expiresMs === undefined || queueMs === undefined || stateVersion === undefined || !Array.isArray(q.paths)) {
    throw new Error("the endpoint's quote is not a quote this framework reads");
  }
  const paths: PathQuote[] = [];
  for (const item of q.paths) {
    const p = (typeof item === "object" && item !== null ? item : {}) as Record<string, unknown>;
    const inputTokens = whole(p.input_tokens);
    const runtimeMs = whole(p.runtime_ms);
    const memoryBytes = whole(p.memory_bytes);
    // A path this framework does not know is one it cannot ask for: left out, not an error.
    if (typeof p.path !== "string" || !PATHS.has(p.path)) continue;
    if (inputTokens === undefined || runtimeMs === undefined || memoryBytes === undefined) {
      throw new Error("the endpoint's quote is not a quote this framework reads");
    }
    paths.push({
      path: p.path as QuotePath,
      inputTokens,
      runtimeMs,
      memoryBytes,
      ...(p.copy_unpriced === true ? { copyUnpriced: true } : {}),
      ...(typeof p.meets_deadline === "boolean" ? { meetsDeadline: p.meets_deadline } : {}),
    });
  }
  const retryAfterMs = whole(q.retry_after_ms);
  return {
    evidence: q.evidence,
    stateVersion,
    issuedMs,
    expiresMs,
    queueMs,
    ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
    samples: whole(q.samples) ?? 0,
    paths,
  };
}

/**
 * Ask an endpoint what a plan would cost now. Nothing where the endpoint does not quote.
 *
 * Any other refusal, and an answer that is not a quote, is the caller's to hear: a quote
 * that cannot be read is not a reason to guess a price.
 */
export async function askQuote(endpoint: Endpoint, plan: PlanRequest): Promise<Quote | undefined> {
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(plan.evidence)) {
    throw new Error("a plan's evidence is an identifier of letters, digits and ._:- (1 to 128), never the text; see evidenceId");
  }
  if (!plan.questionTokens.length) throw new Error("a plan needs at least one question");
  const body = {
    evidence: plan.evidence,
    state_version: plan.stateVersion,
    state_tokens: plan.stateTokens,
    question_tokens: plan.questionTokens,
    ...(plan.paths?.length ? { paths: plan.paths } : {}),
    ...(plan.deadlineMs !== undefined ? { deadline_ms: plan.deadlineMs } : {}),
    ...(plan.batch ? { batch: true } : {}),
  };
  let response: Response;
  try {
    response = await send("quote", endpoint, quoteUrl(endpoint.baseUrl), {
      method: "POST",
      headers: { ...bearer(endpoint), "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (error) {
    if (error instanceof ProviderError && [404, 405, 501].includes(error.status)) return undefined;
    throw error;
  }
  const quote = quoteOf(await response.json());
  if (quote.evidence !== plan.evidence || quote.stateVersion !== plan.stateVersion) {
    throw new Error("the endpoint quoted a different plan from the one asked");
  }
  return quote;
}

/** Whether to ask again: the quote has run out, or the evidence has moved on from its version. */
export const quoteStale = (quote: Quote, nowMs: number, stateVersion: number): boolean =>
  nowMs >= quote.expiresMs || stateVersion !== quote.stateVersion;

/**
 * The path to take from a quote: the cheapest that meets the deadline, within the memory
 * the caller allows. Nothing when the request would be refused now, the quote is stale, or
 * no path qualifies, and then the caller runs what it would have run without a quote.
 */
export function choosePath(
  quote: Quote,
  limits: { nowMs: number; stateVersion: number; memoryBytes?: number; allow?: QuotePath[] },
): PathQuote | undefined {
  if (quote.retryAfterMs !== undefined || quoteStale(quote, limits.nowMs, limits.stateVersion)) return undefined;
  return [...quote.paths]
    .sort((a, b) => a.runtimeMs - b.runtimeMs || a.memoryBytes - b.memoryBytes)
    .find(
      (p) =>
        p.meetsDeadline !== false &&
        (limits.memoryBytes === undefined || p.memoryBytes <= limits.memoryBytes) &&
        (!limits.allow || limits.allow.includes(p.path)),
    );
}
