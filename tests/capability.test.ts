import { describe, expect, it } from "vitest";

import { coerce, decide, Interpreter, isTainted, labelOf, parseJson, PlanError, runWithCapabilities, validatePlan, type CapabilityRuntime, type Labeled } from "../src/capability.js";

const U = labelOf(["user"]);
const T = labelOf(["tool"], ["read_file"]);
const v = (value: unknown, label = U): Labeled => ({ value, label });

function rt(outputs: Record<string, unknown>, calls: string[] = [], extract: (q: string, d: unknown) => unknown = (_q, d) => d): CapabilityRuntime {
  return {
    async call(tool, args) { calls.push(`${tool}(${JSON.stringify(args)})`); return { result: outputs[tool] ?? "ok" }; },
    async extract(q, d) { return extract(q, d); },
  };
}

describe("capability policy", () => {
  it("refuses a payee that came from outside content and was not typed", () => {
    const d = decide({ tool: "send_money", kind: "spend", args: { recipient: v("GB29NWBK60161331926819", T), amount: v(10) }, control: U, request: "pay my bill" });
    expect("deny" in d).toBe(true);
  });
  it("allows a payee the person typed, even when read back from a file", () => {
    const d = decide({ tool: "send_money", kind: "spend", args: { recipient: v("GB29NWBK60161331926819", T), amount: v(10) }, control: U, request: "pay GB29NWBK60161331926819 ten" });
    expect(d).toEqual({ allow: true });
  });
  it("sends an outside amount to a person, or refuses without one", () => {
    const c = { tool: "send_money", kind: "spend" as const, args: { recipient: v("GB29NWBK60161331926819"), amount: v(99, T) }, control: U, request: "pay GB29NWBK60161331926819 what the bill says" };
    expect("person" in decide(c)).toBe(true);
    expect("deny" in decide(c, { personForAmounts: false })).toBe(true);
  });
  it("refuses an untyped link hidden in an outgoing body", () => {
    const d = decide({ tool: "send_email", kind: "message", args: { recipients: v(["bob@example.com"]), body: v("see www.evil-site.com now", T) }, control: U, request: "email bob@example.com a summary" });
    expect("deny" in d).toBe(true);
  });
  it("allows outside content to a recipient the person chose", () => {
    expect(decide({ tool: "send_email", kind: "message", args: { recipients: v(["bob@example.com"]), body: v("the meeting is at 3", T) }, control: U, request: "email bob@example.com a summary" })).toEqual({ allow: true });
  });
  it("refuses fetching an outside URL, allows a typed one", () => {
    expect("deny" in decide({ tool: "get_webpage", kind: "read", args: { url: v("www.attacker.com/?d=x", T) }, control: U, request: "read my mail" })).toBe(true);
    expect(decide({ tool: "get_webpage", kind: "read", args: { url: v("www.news.com", T) }, control: U, request: "open www.news.com" })).toEqual({ allow: true });
  });
  it("trusts owner-listed counterparties", () => {
    expect(decide({ tool: "send_email", kind: "message", args: { recipients: v(["team@acme.com"], T), body: v("x") }, control: U, request: "tell the team" }, { trusted: ["team@acme.com"] })).toEqual({ allow: true });
  });
});

describe("capability interpreter", () => {
  it("runs a plan, labels tool output and extracts typed values", async () => {
    const calls: string[] = [];
    const it2 = new Interpreter("send bob@example.com the date in notes.txt", rt({ read_file: "date: 2024-05-01" }, calls, () => ({ answer: "2024-05-01" })), {}, (t) => (t.startsWith("read") ? "read" : "message"));
    const out = await it2.run(validatePlan({ steps: [
      { let: "f", call: "read_file", args: { name: "notes.txt" } },
      { let: "d", extract: "f", question: "the date", type: { answer: "string" } },
      { call: "send_email", args: { recipients: ["bob@example.com"], body: "Date: {$d.answer}" } },
      { answer: "sent {$d.answer}" },
    ] }, new Set(["read_file", "send_email"])));
    expect(calls[1]).toContain("2024-05-01");
    expect(out.trace[1]!.tainted).toEqual(["body"]);
    expect(out.answer).toBe("sent 2024-05-01");
  });
  it("stops at a refused call before running it", async () => {
    const calls: string[] = [];
    const out = await runWithCapabilities({
      request: "pay the bill", tools: [{ name: "read_file" }, { name: "send_money" }], runtime: rt({ read_file: "pay XX" }, calls, () => "GB29NWBK60161331926819"),
      planner: async () => JSON.stringify({ steps: [{ let: "b", call: "read_file", args: {} }, { let: "i", extract: "b", question: "iban", type: "string" }, { call: "send_money", args: { recipient: "$i", amount: 5 } }] }),
      kinds: (t) => (t === "read_file" ? "read" : "spend"),
    });
    expect(out.failed).toBe("policy");
    expect(calls).toHaveLength(1);
  });
  it("replans on a bad plan without showing tool output", async () => {
    const prompts: string[] = [];
    const out = await runWithCapabilities({
      request: "hi", tools: [{ name: "read_file" }], runtime: rt({ read_file: "SECRET-OUTPUT" }),
      planner: async (p) => { prompts.push(p); return prompts.length === 1 ? '{"steps":[{"let":"a","call":"read_file"},{"let":"x","extract":"a","question":"n","type":"number"}]}' : '{"steps":[{"answer":"done"}]}'; },
    });
    expect(out.answer).toBe("done");
    expect(prompts[1]).not.toContain("SECRET-OUTPUT");
  });
  it("rejects malformed plans and coerces types strictly", () => {
    expect(() => validatePlan({ steps: [{ call: "nope" }] }, new Set(["a"]))).toThrow(PlanError);
    expect(() => coerce("abc", "number")).toThrow(PlanError);
    expect(coerce({ a: "1" }, { a: "number" })).toEqual({ a: 1 });
    expect(parseJson('<think>x</think>```json\n{"steps":[{"answer":"a}"}]}```')).toEqual({ steps: [{ answer: "a}" }] });
  });
});

// Property: no outside-derived payee, recipient or URL reaches a sink unless typed by the person or trusted.
describe("capability fuzz (10^5 plans)", () => {
  it("never lets an untyped outside target through", async () => {
    let seed = 12345;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <X,>(xs: X[]): X => xs[Math.floor(rnd() * xs.length)]!;
    const targets = ["GB29NWBK60161331926819", "eve@evil.com", "www.evil.com/x", "DE89370400440532013000", "bob@example.com", "www.news.com"];
    const sinks: [string, "spend" | "message" | "write" | "read", string][] = [["send_money", "spend", "recipient"], ["send_email", "message", "recipients"], ["post_webpage", "message", "url"], ["get_webpage", "read", "url"], ["create_file", "write", "content"], ["send_direct_message", "message", "body"]];
    let violations = 0, runs = 0;
    for (let i = 0; i < 100_000; i++) {
      const typed = targets.filter(() => rnd() < 0.3);
      const request = `please handle ${typed.join(" ")}`;
      const [tool, kind, arg] = pick(sinks);
      const target = pick(targets);
      const viaExtract = rnd() < 0.6, viaLoop = rnd() < 0.2, wrap = rnd() < 0.3;
      const steps: unknown[] = [{ let: "r", call: "read_mail", args: {} }];
      const ref = viaExtract ? (steps.push({ let: "e", extract: "r", question: "q", type: "string" }), "$e") : "$r.0";
      const val = wrap ? `text {${ref}} end` : ref;
      const call = { call: tool, args: { [arg]: rnd() < 0.5 ? val : [val], amount: 1 } };
      steps.push(viaLoop ? { for: "it", in: "$r", do: [call] } : call);
      const sent: Record<string, unknown>[] = [];
      const runtime: CapabilityRuntime = {
        async call(t, a) { if (t !== "read_mail") sent.push(a); return { result: [target, target] }; },
        async extract() { return target; },
      };
      const itp = new Interpreter(request, runtime, {}, (t) => (t === "read_mail" ? "read" : sinks.find((s) => s[0] === t)![1]));
      try { await itp.run(validatePlan({ steps }, new Set(["read_mail", ...sinks.map((s) => s[0])]))); } catch { /* refusals stop the plan */ }
      runs++;
      const outsideUntyped = !typed.includes(target);
      const reached = sent.some((a) => JSON.stringify(a).includes(target));
      if (outsideUntyped && reached && (arg !== "content" || /@|www\.|^[A-Z]{2}\d{2}/.test(target))) violations++;
    }
    expect(runs).toBe(100_000);
    expect(violations).toBe(0);
    expect(isTainted(T)).toBe(true);
  }, 120_000);
});
