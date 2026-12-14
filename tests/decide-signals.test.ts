/**
 * What a decision endpoint says about its own answer, and what the harness does with it:
 * an unsure answer is never taken as a choice, a workflow stops before a branch, a person
 * may release it, and decisions about one state may be asked together.
 *
 * Nothing here touches a network: the endpoint is a function standing in for `fetch`.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { workflow } from "../src/define.js";
import type { AgentPlan } from "../src/compile/plan.js";
import {
  branchOn,
  decide,
  decides,
  deciderFor,
  DecisionAbstained,
  groupDecisions,
  needsStronger,
  probability,
  type Decider,
} from "../src/harness/decide.js";
import { yieldOf, type Decision } from "../src/harness/routing.js";
import type { Answer, Harness } from "../src/harness/types.js";
import { resumeRun, startRun, type WorkflowDeps } from "../src/workflow/run.js";
import { RunStore } from "../src/workflow/store.js";

type Sent = { body: Record<string, any> };

function endpoint(replies: (Record<string, unknown> | ((sent: Sent) => Record<string, unknown>))[]) {
  const sent: Sent[] = [];
  let at = 0;
  const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const request: Sent = { body: JSON.parse(String(init?.body ?? "{}")) };
    sent.push(request);
    const reply = replies[Math.min(at++, replies.length - 1)]!;
    const body = typeof reply === "function" ? reply(request) : reply;
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fetchImpl, sent };
}

const MODELS = { judge: { url: "https://jev.test", credential: "JUDGE_KEY", speaks: "decide", fast: "jev-test" } };
const ENV = { JUDGE_KEY: "judge-secret" };
const quick = { retries: 0, retryDelay: 1 };
const OPTIONS = ["refund", "exchange"];

const choice = (picked: string, probabilities: Record<string, number>, extra: Record<string, unknown> = {}) => ({
  model: "jev-test",
  answers: { decision: { type: "choice", choice: picked, confidence: probabilities[picked], probabilities, ...extra } },
  usage: { input_tokens: 12, output_tokens: 1 },
});
const unsure = (digest = "d1", picked = "exchange") =>
  choice(picked, { refund: 0.48, exchange: 0.52 }, { abstain: true, top_probability: 0.52, decision_digest: digest });

describe("what the endpoint says about its own answer", () => {
  it("carries the top probability and the digest on a decision it stood by", async () => {
    const jev = endpoint([choice("refund", { refund: 0.9, exchange: 0.1 }, { top_probability: 0.9, decision_digest: "abc" })]);
    const taken = await decide(deciderFor(MODELS, ENV, jev.fetch, quick), { state: "s", options: OPTIONS });
    expect(taken).toMatchObject({ choice: "refund", topProbability: 0.9, digest: "abc" });
    expect(taken.reviewed).toBeUndefined();
  });

  it("reads an endpoint that says none of it exactly as before, and ignores fields of the wrong type", async () => {
    const jev = endpoint([
      choice("refund", { refund: 0.9, exchange: 0.1 }),
      choice("refund", { refund: 0.9, exchange: 0.1 }, { abstain: "yes", top_probability: "high", decision_digest: 7 }),
    ]);
    const decider = deciderFor(MODELS, ENV, jev.fetch, quick);
    expect(await decide(decider, { state: "s", options: OPTIONS })).toEqual({
      choice: "refund", probabilities: { refund: 0.9, exchange: 0.1 }, confidence: 0.9, model: "jev-test",
    });
    expect(await decide(decider, { state: "s", options: OPTIONS })).toEqual({
      choice: "refund", probabilities: { refund: 0.9, exchange: 0.1 }, confidence: 0.9, model: "jev-test",
    });
  });

  it("reads the tokens an endpoint says it reused", async () => {
    const jev = endpoint([{ ...choice("refund", { refund: 0.9, exchange: 0.1 }), usage: { input_tokens: 40, output_tokens: 1, reused_tokens: 30 } }]);
    const decided = await deciderFor(MODELS, ENV, jev.fetch, quick)!({ state: "s", questions: { decision: { type: "choice", options: OPTIONS } } });
    expect(decided.usage).toEqual({ inputTokens: 40, outputTokens: 1, reusedTokens: 30 });
  });

  it("never hands back an abstained answer as a choice", async () => {
    const jev = endpoint([unsure()]);
    const failed = await decide(deciderFor(MODELS, ENV, jev.fetch, quick), { state: "s", options: OPTIONS }).catch((e) => e);
    expect(failed).toBeInstanceOf(DecisionAbstained);
    expect(failed).toMatchObject({ leaning: "exchange", topProbability: 0.52, digest: "d1", model: "jev-test", probabilities: { refund: 0.48, exchange: 0.52 } });
    expect(failed.message).toMatch(/abstained.*52\.0%/);
  });

  it("raises on an abstained yes-or-no, and a judge that cannot tell sends the answer up", async () => {
    const reply = { model: "jev-test", answers: { decision: { type: "noul", noul: 0.4, abstain: true, top_probability: 0.6 } }, usage: {} };
    const decider = deciderFor(MODELS, ENV, endpoint([reply]).fetch, quick)!;
    await expect(probability(decider, { state: "s", instructions: "ok?" })).rejects.toBeInstanceOf(DecisionAbstained);
    // 0.4 is under the line, so a judge that stood by it would keep the answer.
    expect(await needsStronger(decider, { asked: "q", answer: "a" })).toEqual({ escalate: true, probability: 0.4, abstained: true });
  });
});

describe("decisions about one state, asked together", () => {
  const answering = (sent: Sent) => ({
    model: "jev-test",
    answers: Object.fromEntries(
      Object.keys(sent.body.questions).map((name, i) => [
        name,
        { type: "choice", choice: i % 2 ? "exchange" : "refund", confidence: 0.8, probabilities: { refund: i % 2 ? 0.2 : 0.8, exchange: i % 2 ? 0.8 : 0.2 } },
      ]),
    ),
    usage: { input_tokens: 20, output_tokens: 2 },
  });

  it("sends one request for calls that are ready together, and gives each its own answer and the group", async () => {
    const jev = endpoint([answering]);
    const grouped = groupDecisions(deciderFor(MODELS, ENV, jev.fetch, quick)!);
    const [a, b] = await Promise.all([
      decide(grouped, { state: { order: 7 }, options: OPTIONS, instructions: "first" }),
      decide(grouped, { state: { order: 7 }, options: OPTIONS, instructions: "second" }),
    ]);
    expect(jev.sent).toHaveLength(1);
    expect(Object.keys(jev.sent[0]!.body.questions)).toEqual(["q0", "q1"]);
    expect(jev.sent[0]!.body.questions.q1.instructions).toBe("second");
    expect([a.choice, b.choice]).toEqual(["refund", "exchange"]);
    expect(a.group).toEqual(b.group);
    expect(a.group).toMatchObject({ size: 2 });
  });

  it("asks a different state, and a call that is alone, on its own and unchanged", async () => {
    const jev = endpoint([answering]);
    const grouped = groupDecisions(deciderFor(MODELS, ENV, jev.fetch, quick)!);
    const [a, b] = await Promise.all([
      decide(grouped, { state: { order: 7 }, options: OPTIONS }),
      decide(grouped, { state: { order: 8 }, options: OPTIONS }),
    ]);
    expect(jev.sent).toHaveLength(2);
    expect(Object.keys(jev.sent[0]!.body.questions)).toEqual(["decision"]);
    expect(a.group).toBeUndefined();
    expect(b.group).toBeUndefined();
  });

  it("splits at the cap, and a failed request fails every caller in it", async () => {
    const jev = endpoint([answering]);
    const grouped = groupDecisions(deciderFor(MODELS, ENV, jev.fetch, quick)!, { most: 2 });
    await Promise.all([1, 2, 3, 4].map(() => decide(grouped, { state: "same", options: OPTIONS })));
    expect(jev.sent.map((s) => Object.keys(s.body.questions).length)).toEqual([2, 2]);

    const broken: Decider = async () => {
      throw new Error("endpoint down");
    };
    const failing = groupDecisions(broken);
    const results = await Promise.allSettled([
      decide(failing, { state: "same", options: OPTIONS }),
      decide(failing, { state: "same", options: OPTIONS }),
    ]);
    expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
  });

  it("raises an abstained answer for the caller it belongs to only", async () => {
    const jev = endpoint([
      (sent: Sent) => {
        const reply = answering(sent) as any;
        reply.answers.q1.abstain = true;
        return reply;
      },
    ]);
    const grouped = groupDecisions(deciderFor(MODELS, ENV, jev.fetch, quick)!);
    const results = await Promise.allSettled([
      decide(grouped, { state: "same", options: OPTIONS }),
      decide(grouped, { state: "same", options: OPTIONS }),
    ]);
    expect(results[0]!.status).toBe("fulfilled");
    expect((results[1] as PromiseRejectedResult).reason).toBeInstanceOf(DecisionAbstained);
    expect((results[1] as PromiseRejectedResult).reason.group).toMatchObject({ size: 2 });
  });
});

describe("an abstained decision in a workflow", () => {
  let dir: string;
  let store: RunStore;
  let asked: string[];
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "praecise-decide-signals-"));
    store = new RunStore(dir);
    asked = [];
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const plan: AgentPlan = {
    name: "test", description: "test", quality: "fast", instructions: "",
    rungs: [], services: [], locals: [], memory: false, problems: [],
  };
  const harness: Harness = {
    name: "stub",
    async ask(_plan, input) {
      asked.push(input);
      return {
        text: `done: ${input}`, path: ["stub"], toolCalls: [], harness: "stub",
        usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, decidingTokens: 0 },
      } as Answer;
    },
  };
  const spec = (review?: true | { within?: number }) =>
    workflow({
      name: "triage",
      input: { message: "what the customer wrote" },
      steps: [
        ...branchOn({
          id: "kind",
          decide: "What does the customer want?",
          state: "{{message}}",
          is: { refund: [{ id: "pay", ask: "refund them" }], exchange: [{ id: "ship", ask: "send a new one" }] },
          ...(review ? { review } : {}),
        }),
      ],
    });
  const depsFor = (fetchImpl: typeof fetch): WorkflowDeps => ({
    harness, store, planFor: async () => plan, callTool: async () => "ok",
    decide: decides(deciderFor(MODELS, ENV, fetchImpl, quick)),
  });

  it("stops before any branch, and says why", async () => {
    const run = await startRun(spec(), { message: "hm" }, depsFor(endpoint([unsure()]).fetch), { id: "a1" });
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/could not decide.*abstained.*"exchange".*52\.0%.*No branch was taken/);
    expect(run.events.some((e) => e.kind === "abstained" && e.step === "kind")).toBe(true);
    expect(asked).toEqual([]);
  });

  it("waits for a person where the step asks for a review, and an approval releases what they were shown", async () => {
    const deps = depsFor(endpoint([unsure()]).fetch);
    const paused = await startRun(spec(true), { message: "hm" }, deps, { id: "a2" });
    expect(paused.status).toBe("waiting");
    expect(paused.waitingFor).toMatchObject({ step: "kind:review" });
    expect(paused.waitingFor!.prompt).toMatch(/unsure.*"exchange".*52\.0%/);
    expect(asked).toEqual([]);

    const done = await resumeRun("a2", { approved: true, approver: "sam" }, spec(true), deps);
    expect(done.status).toBe("done");
    expect(done.outputs.kind).toMatchObject({ choice: "exchange", reviewed: true, digest: "d1", topProbability: 0.52 });
    expect(asked).toEqual(["send a new one"]);
  });

  it("takes no branch when the review is rejected", async () => {
    const deps = depsFor(endpoint([unsure()]).fetch);
    await startRun(spec(true), { message: "hm" }, deps, { id: "a3" });
    const ended = await resumeRun("a3", { approved: false }, spec(true), deps);
    expect(ended.status).not.toBe("waiting");
    expect(ended.outputs.kind).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it("puts a decision that differs from what was reviewed to review again", async () => {
    // The first drive shows d1; when the run continues the endpoint leans the other way.
    const deps = depsFor(endpoint([unsure("d1", "exchange"), unsure("d2", "refund")]).fetch);
    await startRun(spec(true), { message: "hm" }, deps, { id: "a4" });
    const again = await resumeRun("a4", { approved: true, approver: "sam" }, spec(true), deps);
    expect(again.status).toBe("waiting");
    expect(again.waitingFor!.prompt).toMatch(/"refund"/);
    expect(asked).toEqual([]);

    const done = await resumeRun("a4", { approved: true, approver: "kim" }, spec(true), deps);
    expect(done.outputs.kind).toMatchObject({ choice: "refund", reviewed: true, digest: "d2" });
    expect(asked).toEqual(["refund them"]);
  });

  it("does not release a review that came after its time ran out", async () => {
    const deps = depsFor(endpoint([unsure()]).fetch);
    await startRun(spec({ within: 0.01 }), { message: "hm" }, deps, { id: "a5" });
    await new Promise((r) => setTimeout(r, 40));
    const late = await resumeRun("a5", { approved: true, approver: "sam" }, spec({ within: 0.01 }), deps);
    expect(late.status).toBe("failed");
    expect(late.error).toMatch(/reviewed after its 0\.01 s ran out/);
    expect(asked).toEqual([]);
  });
});

describe("what checks cost and what they bought", () => {
  const row = (over: Partial<Decision>): Decision => ({
    at: 0, agent: "a", shape: {} as Decision["shape"], difficulty: 0, entry: 0, rungs: 2,
    propensity: 1, explored: false, verified: false, climbed: false, settled: 0, ...over,
  });
  const broken = { malformed: true, toolErrors: 0 };
  const sound = { malformed: false, toolErrors: 0 };

  it("counts a fix only where one can be shown, and prices it", () => {
    const y = yieldOf([
      row({}), // no check
      row({ verified: true, checkTokens: 100 }), // checked, no climb
      row({ verified: true, climbed: true, before: broken, after: sound, settled: 1, checkTokens: 300 }),
      row({ climbed: true, before: sound, after: sound, changed: 0, settled: 1, checkTokens: 200 }),
      row({ climbed: true, before: sound, after: sound, changed: 0.6, settled: 1 }),
    ]);
    expect(y).toEqual({ checked: 4, justified: 1, wasted: 1, unproven: 1, tokens: 600, tokensPerFix: 600 });
  });

  it("gives no price per fix where nothing was fixed", () => {
    expect(yieldOf([row({ verified: true, checkTokens: 50 })]).tokensPerFix).toBeUndefined();
  });
});
