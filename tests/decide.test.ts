/**
 * Typed decisions: an endpoint that `speaks: "decide"` answers questions with
 * probabilities, and the harness uses the answers.
 *
 * Nothing here touches a network. The decision endpoint is a function standing in for
 * `fetch`; the ladder's models are the scripted endpoint every other test uses.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { agent, workflow } from "../src/define.js";
import { planModels } from "../src/compile/models.js";
import {
  branchOn,
  decide,
  decides,
  deciderFor,
  needsStronger,
  pickEndpoint,
  pickRung,
  probability,
} from "../src/harness/decide.js";
import type { AgentPlan } from "../src/compile/plan.js";
import type { Answer, Harness } from "../src/harness/types.js";
import { createApp } from "../src/sdk.js";
import { resumeRun, startRun, type WorkflowDeps } from "../src/workflow/run.js";
import { RunStore } from "../src/workflow/store.js";
import { stubModel } from "./helpers.js";

type Sent = { url: string; headers: Record<string, string>; body: Record<string, any> };

/** A System One endpoint as a `fetch`: each request takes the next reply, or the last one again. */
function endpoint(replies: (Response | Record<string, unknown> | ((sent: Sent) => Response))[]) {
  const sent: Sent[] = [];
  let at = 0;
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request: Sent = {
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)),
      body: JSON.parse(String(init?.body ?? "{}")),
    };
    sent.push(request);
    const reply = replies[Math.min(at++, replies.length - 1)]!;
    if (typeof reply === "function") return reply(request);
    if (reply instanceof Response) return reply.clone();
    return new Response(JSON.stringify(reply), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetch: fetchImpl, sent };
}

const choice = (picked: string, probabilities: Record<string, number>) => ({
  model: "jev-test",
  answers: { decision: { type: "choice", choice: picked, confidence: probabilities[picked], probabilities } },
  usage: { input_tokens: 12, output_tokens: 1 },
});

const yes = (p: number) => ({
  model: "jev-test",
  answers: { decision: { type: "noul", noul: p } },
  usage: { input_tokens: 9, output_tokens: 1 },
});

const MODELS = {
  judge: { url: "https://jev.test", credential: "JUDGE_KEY", speaks: "decide", fast: "jev-test" },
};
const ENV = { JUDGE_KEY: "judge-secret" };
const quick = { retries: 2, retryDelay: 1 };

describe("speaks: decide", () => {
  it("sends the System One request and reads the choice with every probability", async () => {
    const jev = endpoint([choice("refund", { refund: 0.7, exchange: 0.2, other: 0.1 })]);
    const ask = deciderFor(MODELS, ENV, jev.fetch, quick);

    const taken = await decide(ask, {
      state: "I want my money back for the broken kettle",
      instructions: "What does the customer want?",
      options: { refund: "money back", exchange: "a replacement", other: "anything else" },
    });

    expect(taken).toEqual({
      choice: "refund",
      probabilities: { refund: 0.7, exchange: 0.2, other: 0.1 },
      confidence: 0.7,
      model: "jev-test",
    });
    expect(jev.sent).toHaveLength(1);
    expect(jev.sent[0]!.url).toBe("https://jev.test/v1/systemone");
    expect(jev.sent[0]!.headers.authorization).toBe("Bearer judge-secret");
    expect(jev.sent[0]!.body).toEqual({
      model: "jev-test",
      state: "I want my money back for the broken kettle",
      questions: {
        decision: {
          type: "choice",
          instructions: "What does the customer want?",
          criteria: { refund: "money back", exchange: "a replacement", other: "anything else" },
        },
      },
    });
  });

  it("names plain options as their own descriptions, and keeps a base that already names a version", async () => {
    const jev = endpoint([choice("b", { a: 0.1, b: 0.9 })]);
    const ask = deciderFor({ judge: { ...MODELS.judge, url: "https://jev.test/v1/" } }, ENV, jev.fetch, quick);
    await decide(ask, { state: { n: 1 }, options: ["a", "b"] });
    expect(jev.sent[0]!.url).toBe("https://jev.test/v1/systemone");
    expect(jev.sent[0]!.body.questions.decision.criteria).toEqual({ a: "a", b: "b" });
    expect(jev.sent[0]!.body.state).toEqual({ n: 1 });
  });

  it("puts the credential where the endpoint said, adds its headers, and lets its body fill gaps only", async () => {
    const jev = endpoint([choice("a", { a: 0.6, b: 0.4 })]);
    const ask = deciderFor(
      {
        judge: {
          ...MODELS.judge,
          credentialHeader: "x-api-key",
          headers: { "typesafe-danger-zone-long-context": "true" },
          body: { temperature: 0, model: "ignored" },
        },
      },
      ENV,
      jev.fetch,
      quick,
    );
    await decide(ask, { state: "s", options: ["a", "b"] });
    const { headers, body } = jev.sent[0]!;
    expect(headers["x-api-key"]).toBe("judge-secret");
    expect(headers.authorization).toBeUndefined();
    expect(headers["typesafe-danger-zone-long-context"]).toBe("true");
    expect(body.temperature).toBe(0);
    expect(body.model).toBe("jev-test");
  });

  it("asks an endpoint that takes no credential without one", async () => {
    const jev = endpoint([choice("a", { a: 0.6, b: 0.4 })]);
    const ask = deciderFor({ judge: { ...MODELS.judge, credential: "" } }, {}, jev.fetch, quick);
    await decide(ask, { state: "s", options: ["a", "b"] });
    expect(jev.sent[0]!.headers.authorization).toBeUndefined();
  });

  it("reads score and yes-or-no answers", async () => {
    const jev = endpoint([
      {
        model: "jev-test",
        answers: {
          tone: { type: "score", score: 2.4, confidence: 0.8, legend: { "1": "rude", "2": "curt" }, probabilities: { "1": 0.1, "2": 0.9 } },
          fine: { type: "noul", noul: 0.12 },
        },
        usage: { input_tokens: 30, output_tokens: 2 },
      },
    ]);
    const ask = deciderFor(MODELS, ENV, jev.fetch, quick)!;
    const decided = await ask({
      state: "thanks, that will do",
      questions: {
        tone: { type: "score", levels: ["rude", "curt", "warm"] },
        fine: { type: "noul", instructions: "Is it fine?", criteria: { true: "fine", false: "not fine" } },
      },
    });
    expect(decided.answers.tone).toMatchObject({ type: "score", score: 2.4, probabilities: { "2": 0.9 } });
    expect(decided.answers.fine).toEqual({ type: "noul", noul: 0.12 });
    expect(decided.usage).toEqual({ inputTokens: 30, outputTokens: 2 });
    expect(jev.sent[0]!.body.questions.tone).toEqual({ type: "score", criteria: ["rude", "curt", "warm"] });
    expect(jev.sent[0]!.body.questions.fine).toEqual({
      type: "noul",
      instructions: "Is it fine?",
      criteria: { true: "fine", false: "not fine" },
    });
  });

  it("refuses a choice outside the options, a missing answer and a missing endpoint", async () => {
    const off = deciderFor(MODELS, ENV, endpoint([choice("zzz", { zzz: 1 })]).fetch, quick);
    await expect(decide(off, { state: "s", options: ["a", "b"] })).rejects.toThrow(/not one of a, b/);

    const empty = deciderFor(MODELS, ENV, endpoint([{ model: "m", answers: {}, usage: {} }]).fetch, quick);
    await expect(decide(empty, { state: "s", options: ["a", "b"] })).rejects.toThrow(/did not answer the question "decision"/);

    await expect(decide(undefined, { state: "s", options: ["a", "b"] })).rejects.toThrow(/speaks: "decide"/);
    await expect(decide(off, { state: "s", options: ["only"] })).rejects.toThrow(/at least two/);
    expect(deciderFor(undefined, ENV, endpoint([]).fetch)).toBeUndefined();
    expect(deciderFor(MODELS, {}, endpoint([]).fetch)).toBeUndefined();
  });

  it("asks a busy endpoint again, but not one that refused the request", async () => {
    const busy = new Response("slow down", { status: 429, headers: { "retry-after-ms": "1" } });
    const jev = endpoint([busy, busy, choice("a", { a: 0.9, b: 0.1 })]);
    const taken = await decide(deciderFor(MODELS, ENV, jev.fetch, quick), { state: "s", options: ["a", "b"] });
    expect(taken.choice).toBe("a");
    expect(jev.sent).toHaveLength(3);

    const refused = endpoint([new Response("no such model", { status: 400 })]);
    await expect(decide(deciderFor(MODELS, ENV, refused.fetch, quick), { state: "s", options: ["a", "b"] })).rejects.toThrow(/400/);
    expect(refused.sent).toHaveLength(1);

    const down = endpoint([new Response("down", { status: 503 })]);
    await expect(
      decide(deciderFor(MODELS, ENV, down.fetch, { retries: 1, retryDelay: 1 }), { state: "s", options: ["a", "b"] }),
    ).rejects.toThrow(/503/);
    expect(down.sent).toHaveLength(2);
  });

  it("is never a rung on a ladder", () => {
    const rungs = planModels({
      env: { ...ENV, HOUSE_KEY: "k" },
      quality: "best",
      providers: { ...MODELS, house: { url: "https://models.test", credential: "HOUSE_KEY", speaks: "messages", fast: "small", best: "large" } },
    });
    expect(rungs.length).toBeGreaterThan(0);
    expect(rungs.every((rung) => rung.provider === "house")).toBe(true);
    expect(planModels({ env: ENV, quality: "best", providers: MODELS })).toEqual([]);
  });
});

describe("a router that decides before the call", () => {
  it("picks a rung and hands back a floor and a ceiling that pin it", async () => {
    const jev = endpoint([choice("best", { fast: 0.05, balanced: 0.15, best: 0.8 })]);
    const routed = await pickRung(decides(deciderFor(MODELS, ENV, jev.fetch, quick)), { state: "prove the lemma" });
    expect(routed.ask).toEqual({ floor: "best", ceiling: "best" });
    expect(routed.decision.probabilities.best).toBe(0.8);
    expect(Object.keys(jev.sent[0]!.body.questions.decision.criteria)).toEqual(["fast", "balanced", "best"]);
  });

  it("picks an endpoint by name", async () => {
    const jev = endpoint([choice("local", { local: 0.9, hosted: 0.1 })]);
    const routed = await pickEndpoint(decides(deciderFor(MODELS, ENV, jev.fetch, quick)), {
      state: "summarise this note",
      endpoints: { local: "private and quick", hosted: "large and slow" },
    });
    expect(routed.ask).toEqual({ endpoint: "local" });
  });
});

/** An agent app over a two-rung ladder, whose models say `weak` then `strong`. */
async function ladder(root: string, escalate: boolean, jev: ReturnType<typeof endpoint>, models = true) {
  const model = stubModel([{ text: "weak" }, { text: "strong" }, { text: "unused" }]);
  const both = (async (input: RequestInfo | URL, init?: RequestInit) =>
    String(input).includes("systemone") ? jev.fetch(input, init) : model.fetch(input, init)) as typeof fetch;
  const app = await createApp(
    {
      root,
      config: {
        models: {
          house: { url: "https://models.test", credential: "HOUSE_KEY", speaks: "messages", fast: "small", balanced: "mid" },
          ...(models ? MODELS : {}),
        },
      },
      agents: { a: agent({ role: "Help.", quality: "balanced", ...(escalate ? { escalate: "decision" as const } : {}) }) },
    },
    { env: { HOUSE_KEY: "k", ...ENV }, fetch: both },
  );
  return { app, model };
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "praecise-decide-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

describe("escalate: decision", () => {
  it("sends the answer up a rung when the decision endpoint says it needs more", async () => {
    const jev = endpoint([yes(0.93)]);
    const { app, model } = await ladder(root, true, jev);
    const answered = await app.ask("a", "hello there");
    expect(answered.text).toBe("strong");
    expect(model.calls.map((call) => call.model)).toEqual(["small", "mid"]);
    expect(jev.sent).toHaveLength(1);
    expect(jev.sent[0]!.body.state).toEqual({ request: "hello there", answer: "weak" });
    expect(jev.sent[0]!.body.questions.decision.type).toBe("noul");
  });

  it("keeps the answer when it is judged sound, and the line can be moved", async () => {
    const jev = endpoint([yes(0.2)]);
    const { app, model } = await ladder(root, true, jev);
    expect((await app.ask("a", "hello there")).text).toBe("weak");
    expect(model.calls).toHaveLength(1);

    const jev2 = endpoint([yes(0.2)]);
    const near = await needsStronger(deciderFor(MODELS, ENV, jev2.fetch, quick)!, { asked: "q", answer: "a", above: 0.1 });
    expect(near).toEqual({ escalate: true, probability: 0.2 });
  });

  it("stands on the answer it has when the decision endpoint fails", async () => {
    const jev = endpoint([new Response("bad request", { status: 400 })]);
    const { app } = await ladder(root, true, jev);
    const answered = await app.ask("a", "hello there");
    expect(answered.text).toBe("weak");
  });

  it("leaves the ladder as it always was when the agent did not ask for it", async () => {
    const jev = endpoint([yes(0.99)]);
    const withEndpoint = await ladder(root, false, jev);
    const a = await withEndpoint.app.ask("a", "hello there");
    expect(jev.sent).toHaveLength(0);

    const none = endpoint([yes(0.99)]);
    const withoutEndpoint = await ladder(root, false, none, false);
    const b = await withoutEndpoint.app.ask("a", "hello there");

    expect(a.text).toBe(b.text);
    expect(a.path).toEqual(b.path);
    expect(withEndpoint.model.calls.map((call) => call.model)).toEqual(withoutEndpoint.model.calls.map((call) => call.model));
  });

  it("falls back to the default and says so where no endpoint decides", async () => {
    const none = endpoint([yes(0.99)]);
    const { app, model } = await ladder(root, true, none, false);
    const answered = await app.ask("a", "hello there");
    expect(answered.notes?.join("\n")).toMatch(/no endpoint that decides is reachable/);
    expect(none.sent).toHaveLength(0);
    expect(model.calls.length).toBeGreaterThan(0);
  });

  it("restricts an ask to one endpoint, as a decision picked it", async () => {
    const jev = endpoint([yes(0)]);
    const { app, model } = await ladder(root, false, jev);
    await app.ask("a", "hello", { endpoint: "house" });
    expect(model.calls).toHaveLength(1);
    const unknown = await app.ask("a", "hello", { endpoint: "nowhere" });
    expect(unknown.notes?.join("\n")).toMatch(/no model of this agent is on "nowhere"/);
  });
});

describe("a decide step in a workflow", () => {
  let dir: string;
  let store: RunStore;
  let asked: string[];
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "praecise-decide-wf-"));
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
  const answer = (text: string): Answer => ({
    text, path: ["stub"], toolCalls: [], harness: "stub",
    usage: { inputTokens: 0, outputTokens: 0, cachedTokens: 0, decidingTokens: 0 },
  });
  const harness: Harness = {
    name: "stub",
    async ask(_plan, input) {
      asked.push(input);
      return answer(`done: ${input}`);
    },
  };

  const SPEC = workflow({
    name: "triage",
    input: { message: "what the customer wrote" },
    steps: [
      ...branchOn({
        id: "kind",
        decide: "What does the customer want?",
        state: "{{message}}",
        is: {
          refund: [{ id: "pay", ask: "refund them" }],
          exchange: [{ id: "ship", ask: "send a new one" }],
        },
      }),
      { id: "sign", approve: "release?" },
      { id: "after", ask: "close the ticket" },
    ],
  });

  it("branches on the decision, records it in the run, and does not ask again on a resume", async () => {
    const jev = endpoint([choice("exchange", { refund: 0.25, exchange: 0.75 })]);
    const decideNow = decides(deciderFor(MODELS, ENV, jev.fetch, quick));
    const deps: WorkflowDeps = { harness, store, planFor: async () => plan, callTool: async () => "ok", decide: decideNow };

    const paused = await startRun(SPEC, { message: "this kettle arrived cracked, send another" }, deps, { id: "t1" });
    expect(paused.status).toBe("waiting");
    expect(paused.outputs.kind).toMatchObject({ choice: "exchange", probabilities: { refund: 0.25, exchange: 0.75 }, model: "jev-test" });
    expect(asked).toEqual(["send a new one"]);
    expect(jev.sent).toHaveLength(1);
    expect(jev.sent[0]!.body.state).toBe("this kettle arrived cracked, send another");

    // A later drive reads the recorded decision from the run: the endpoint is not asked again.
    const done = await resumeRun("t1", { approved: true }, SPEC, deps);
    expect(done.status).toBe("done");
    expect(jev.sent).toHaveLength(1);
    expect(asked).toEqual(["send a new one", "close the ticket"]);
  });

  it("fails the run, saying why, where the app has no endpoint that decides", async () => {
    const deps: WorkflowDeps = { harness, store, planFor: async () => plan, callTool: async () => "ok" };
    const run = await startRun(SPEC, { message: "hi" }, deps, { id: "t2" });
    expect(run.status).toBe("failed");
    expect(run.error).toMatch(/speaks: "decide"/);
  });

  it("refuses a decision between fewer than two options before anything is spent", async () => {
    const bad = workflow({ name: "bad", steps: [{ id: "d", decide: "which?", state: "x", options: ["only"] }] });
    const deps: WorkflowDeps = { harness, store, planFor: async () => plan, callTool: async () => "ok" };
    await expect(startRun(bad, {}, deps)).rejects.toThrow(/fewer than two/);
  });
});

describe("probability", () => {
  it("returns the chance of yes", async () => {
    const jev = endpoint([yes(0.31)]);
    expect(await probability(deciderFor(MODELS, ENV, jev.fetch, quick), { state: "s", instructions: "ok?" })).toBe(0.31);
  });
});
