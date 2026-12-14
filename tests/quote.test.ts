/**
 * Asking an endpoint what a set of decisions would cost: the request carries no text, an
 * endpoint that does not quote is not an error, and a quote is only used while it holds.
 */
import { describe, expect, it } from "vitest";

import { askQuote, choosePath, evidenceId, quoteStale, quoteUrl, type PlanRequest, type Quote } from "../src/harness/quote.js";
import { ProviderError } from "../src/harness/types.js";

type Sent = { url: string; headers: Record<string, string>; body: Record<string, any> };

function endpoint(reply: (sent: Sent) => Response) {
  const sent: Sent[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: Sent = {
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: JSON.parse(String(init?.body ?? "{}")),
    };
    sent.push(request);
    return reply(request);
  }) as typeof fetch;
  return { at: { baseUrl: "https://engine.test/v1", apiKey: "k", fetch: fetchImpl }, sent };
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const PLAN: PlanRequest = { evidence: evidenceId("tenant-a", { order: 7 }), stateVersion: 3, stateTokens: 2000, questionTokens: [100, 100] };

const wire = (over: Record<string, unknown> = {}) => ({
  evidence: PLAN.evidence,
  state_version: 3,
  issued_ms: 1000,
  expires_ms: 1500,
  queue_ms: 0,
  samples: 12,
  paths: [
    { path: "grouped_in_place", input_tokens: 2200, runtime_ms: 2200, memory_bytes: 210 },
    { path: "grouped", input_tokens: 2200, runtime_ms: 2600, memory_bytes: 410, copy_unpriced: true },
    { path: "separate", input_tokens: 4200, runtime_ms: 4200, memory_bytes: 210 },
  ],
  ...over,
});

describe("an identifier for the evidence", () => {
  it("does not carry the text, and differs by tenant and by state", () => {
    const id = evidenceId("tenant-a", "The parcel arrived broken");
    expect(id).toMatch(/^e-[0-9a-f]{32}$/);
    expect(id).not.toContain("parcel");
    expect(evidenceId("tenant-b", "The parcel arrived broken")).not.toBe(id);
    expect(evidenceId("tenant-a", "The parcel arrived whole")).not.toBe(id);
    expect(evidenceId("tenant-a", "The parcel arrived broken")).toBe(id);
  });
});

describe("asking for a quote", () => {
  it("posts the plan beside the endpoint's own paths, with counts and no text", async () => {
    const e = endpoint(() => json(wire()));
    const quote = await askQuote(e.at, { ...PLAN, deadlineMs: 3000, paths: ["grouped", "grouped_in_place"] });
    expect(e.sent[0]!.url).toBe("https://engine.test/quote");
    expect(quoteUrl("https://engine.test/")).toBe("https://engine.test/quote");
    expect(e.sent[0]!.headers.authorization).toBe("Bearer k");
    expect(e.sent[0]!.body).toEqual({
      evidence: PLAN.evidence, state_version: 3, state_tokens: 2000, question_tokens: [100, 100],
      paths: ["grouped", "grouped_in_place"], deadline_ms: 3000,
    });
    expect(quote).toMatchObject({ evidence: PLAN.evidence, stateVersion: 3, expiresMs: 1500, queueMs: 0, samples: 12 });
    expect(quote!.paths[1]).toEqual({ path: "grouped", inputTokens: 2200, runtimeMs: 2600, memoryBytes: 410, copyUnpriced: true });
  });

  it("returns nothing where the endpoint does not quote, and raises any other refusal", async () => {
    for (const status of [404, 405, 501]) {
      expect(await askQuote(endpoint(() => json({ error: "no" }, status)).at, PLAN)).toBeUndefined();
    }
    await expect(askQuote(endpoint(() => json({ error: "busy" }, 503)).at, PLAN)).rejects.toBeInstanceOf(ProviderError);
  });

  it("refuses text where an identifier belongs, before anything is sent", async () => {
    const e = endpoint(() => json(wire()));
    await expect(askQuote(e.at, { ...PLAN, evidence: "The parcel arrived broken" })).rejects.toThrow(/identifier/);
    await expect(askQuote(e.at, { ...PLAN, questionTokens: [] })).rejects.toThrow(/at least one question/);
    expect(e.sent).toHaveLength(0);
  });

  it("refuses an answer that is not a quote, or is a quote for another plan", async () => {
    await expect(askQuote(endpoint(() => json({ paths: "fast" })).at, PLAN)).rejects.toThrow(/not a quote/);
    await expect(askQuote(endpoint(() => json(wire({ state_version: 4 }))).at, PLAN)).rejects.toThrow(/different plan/);
    await expect(
      askQuote(endpoint(() => json(wire({ paths: [{ path: "grouped", input_tokens: "many", runtime_ms: 1, memory_bytes: 1 }] }))).at, PLAN),
    ).rejects.toThrow(/not a quote/);
  });

  it("leaves out a path it does not know", async () => {
    const quote = await askQuote(
      endpoint(() => json(wire({ paths: [{ path: "parallel_suffixes", input_tokens: 1, runtime_ms: 1, memory_bytes: 1 }, { path: "separate", input_tokens: 2, runtime_ms: 2, memory_bytes: 2 }] }))).at,
      PLAN,
    );
    expect(quote!.paths.map((p) => p.path)).toEqual(["separate"]);
  });
});

describe("choosing from a quote", () => {
  const quote: Quote = {
    evidence: PLAN.evidence, stateVersion: 3, issuedMs: 1000, expiresMs: 1500, queueMs: 0, samples: 12,
    paths: [
      { path: "separate", inputTokens: 4200, runtimeMs: 4200, memoryBytes: 210, meetsDeadline: false },
      { path: "grouped_in_place", inputTokens: 2200, runtimeMs: 2200, memoryBytes: 210, meetsDeadline: true },
      { path: "grouped", inputTokens: 2200, runtimeMs: 2600, memoryBytes: 410, meetsDeadline: true },
    ],
  };
  const now = { nowMs: 1200, stateVersion: 3 };

  it("takes the cheapest path that meets the deadline, within the caller's limits", () => {
    expect(choosePath(quote, now)!.path).toBe("grouped_in_place");
    expect(choosePath(quote, { ...now, allow: ["grouped", "separate"] })!.path).toBe("grouped");
    expect(choosePath(quote, { ...now, allow: ["grouped"], memoryBytes: 300 })).toBeUndefined();
    expect(choosePath(quote, { ...now, allow: ["separate"] })).toBeUndefined();
  });

  it("uses nothing from a quote that ran out, was made for another version, or says come back later", () => {
    expect(quoteStale(quote, 1499, 3)).toBe(false);
    expect(quoteStale(quote, 1500, 3)).toBe(true);
    expect(choosePath(quote, { nowMs: 1500, stateVersion: 3 })).toBeUndefined();
    expect(choosePath(quote, { nowMs: 1200, stateVersion: 4 })).toBeUndefined();
    expect(choosePath({ ...quote, retryAfterMs: 800 }, now)).toBeUndefined();
  });
});
