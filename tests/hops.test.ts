/**
 * `hops`: a question spread over documents is broken down, each part answered from its own
 * passages with its source, and put together by the agent. Everything that can go wrong
 * comes back as one plain search.
 */

import { afterEach, describe, expect, it } from "vitest";

import { ANSWERING, LOOK_UP, PLANNING, lookUpTool, passagesOf, recallPassages, type Looking } from "../src/harness/hops.js";
import { agent } from "../src/define.js";
import { createApp } from "../src/sdk.js";
import type { App } from "../src/app.js";
import { scriptedModel, type ScriptedRequest } from "../src/testing/index.js";
import { cleanup, makeProject } from "./helpers.js";

const docs = [
  { name: "projects", content: "# Projects\n\n## Aurora\nProject Aurora is led by Dana.\n\n## Basalt\nProject Basalt is led by Eli." },
  { name: "people", content: "# People\n\n## Dana\nDana works from the Larch office.\n\n## Eli\nEli works from the Rowan office." },
];
const QUESTION = "In which city is the office of whoever leads Aurora?";

/** A tool over scripted replies: plans in order, and sub-answers chosen by the question. */
function scripted(plans: unknown[], answers: Record<string, unknown>, over: Partial<Looking> = {}) {
  const calls: { system: string; content: string }[] = [];
  const notes: string[] = [];
  const tool = lookUpTool({
    docs,
    room: 4_000,
    callsLeft: () => Infinity,
    note: (text) => notes.push(text),
    async ask(system, content) {
      calls.push({ system, content });
      const reply = system === PLANNING ? plans.shift() : answers[content.split("\n")[0]!.replace("Question: ", "")];
      if (reply instanceof Error) throw reply;
      return typeof reply === "string" ? reply : JSON.stringify(reply ?? { answer: null, sources: [] });
    },
    ...over,
  });
  const run = async (question = QUESTION): Promise<string> => String(await tool.run({ question }, {} as never));
  const subQuestions = () => calls.filter((call) => call.system === ANSWERING).length;
  return { run, calls, notes, subQuestions };
}

const LEADS = "Who leads Aurora?";
const SITS = "Which office does Dana work from?";
const chain = {
  [LEADS]: { answer: "Dana leads Aurora.", sources: ["projects § Aurora"] },
  [SITS]: { answer: "Dana works from Larch.", sources: ["people § Dana"] },
};

describe("passages", () => {
  it("cuts documents at headings, keeps ids distinct, and cuts long sections", () => {
    const found = passagesOf([{ name: "d", content: `## A\none\n\n## A\ntwo\n\n## Long\n${"word ".repeat(800)}` }]);
    expect(found.map((p) => p.id).slice(0, 2)).toEqual(["d § A", "d § A (2)"]);
    expect(found.filter((p) => p.id.startsWith("d § Long")).length).toBeGreaterThan(1);
    expect(found.every((p) => p.text.length <= 1_600)).toBe(true);
  });

  it("recalls by shared words", () => {
    expect(recallPassages(passagesOf(docs), "Who leads Basalt?")[0]!.id).toBe("projects § Basalt");
  });
});

describe("breaking a question down", () => {
  it("asks one part, builds the next on what came back, and keeps each source", async () => {
    const t = scripted([{ questions: [LEADS] }, { questions: [SITS] }, { questions: [] }], chain);
    const text = await t.run();
    expect(text).toContain("Dana leads Aurora. [source: projects § Aurora]");
    expect(text).toContain("Dana works from Larch. [source: people § Dana]");
    expect(t.calls.filter((c) => c.system === PLANNING)[1]!.content).toContain("Dana leads Aurora.");
    expect(t.notes[0]).toContain("looked up 2 question(s), 2 answered");
  });

  it("calls no model when one search carries the question", async () => {
    const t = scripted([], {});
    expect(await t.run("Is Project Aurora led by Dana?")).toContain("One search was enough.");
    expect(t.calls).toHaveLength(0);
  });

  it("drops an answer that names no passage it was shown, and says what was not found", async () => {
    const t = scripted([{ questions: [LEADS, SITS] }, { questions: [] }], {
      ...chain,
      [SITS]: { answer: "Dana works from Oak.", sources: ["offices § Oak"] },
    });
    const text = await t.run();
    expect(text).not.toContain("Oak");
    expect(text).toContain(`Not found: ${SITS}`);
  });

  it("stops after three rounds, three a round, and at the budget over repeated calls", async () => {
    const many = (n: number) => ({ questions: Array.from({ length: 5 }, (_, i) => `Aurora ${n}.${i}?`) });
    const anything = new Proxy({}, { get: () => ({ answer: "Yes.", sources: ["projects § Aurora"] }) });
    const t = scripted([many(1), many(2), many(3), many(4)], anything);
    await t.run();
    expect(t.subQuestions()).toBe(6);
    expect(await t.run()).toContain("no room left");
    expect(t.subQuestions()).toBe(6);

    const wide = scripted([many(1), many(2), many(3), many(4)], anything, { questions: 99, room: 40_000 });
    await wide.run();
    expect(wide.subQuestions()).toBe(9);
  });

  it("asks fewer where the room is small", async () => {
    const t = scripted([{ questions: [LEADS, SITS] }], chain, { room: 250 });
    await t.run();
    expect(t.subQuestions()).toBe(1);
  });

  it("does not ask the same thing twice, and stops at a round that finds nothing", async () => {
    const repeated = scripted([{ questions: [LEADS] }, { questions: [LEADS] }], chain);
    await repeated.run();
    expect(repeated.subQuestions()).toBe(1);
    const nothing = scripted([{ questions: ["Aurora colour?"] }, { questions: [LEADS] }], chain);
    expect(await nothing.run()).toContain("found nothing");
    expect(nothing.subQuestions()).toBe(1);
  });

  it("leaves calls for the answer", async () => {
    let made: () => number = () => 0;
    const t = scripted([{ questions: [LEADS, SITS] }, { questions: [SITS] }], chain, { callsLeft: () => 4 - made() });
    made = () => t.calls.length;
    await t.run();
    expect(t.subQuestions()).toBe(1);
    const none = scripted([], chain, { callsLeft: () => 3 });
    expect(await none.run()).toContain("no room left");
    expect(none.calls).toHaveLength(0);
  });

  it.each([
    ["the planner fails", [new Error("down")], chain],
    ["the planner talks instead", ["let me think"], chain],
    ["a sub-answer fails", [{ questions: [LEADS] }], { [LEADS]: new Error("down") }],
    ["nothing is answered", [{ questions: [LEADS] }], {}],
  ])("falls back to one search when %s", async (_, plans, answers) => {
    const text = await scripted([...plans], answers).run();
    expect(text).toContain("The closest passages:");
    expect(text).toContain("[projects § Aurora]");
  });
});

describe("an agent with hops", () => {
  let root: string | undefined;
  let app: App | undefined;
  afterEach(async () => {
    await app?.close();
    if (root) await cleanup(root);
  });

  const filler = "Nothing to record this period. ".repeat(400);
  const big = docs.map((d) => ({ ...d, content: `${d.content}\n\n## Notes on ${d.name}\n${filler}` }));

  const reply = (request: ScriptedRequest) => {
    if (request.system === PLANNING) {
      return { text: { questions: request.last.includes("Dana leads") ? [SITS] : [LEADS] } };
    }
    if (request.system === ANSWERING) return { text: chain[request.last.includes(SITS) ? SITS : LEADS]! };
    if (request.messages.at(-1)!.role === "tool") return "Larch [source: people § Dana]";
    return request.tools.some((tool) => tool.name === LOOK_UP)
      ? { tool: { name: LOOK_UP, args: { question: QUESTION } } }
      : "no tool";
  };

  const start = async (spec: { hops?: boolean }, knowledge = big) => {
    root = await makeProject({});
    const model = scriptedModel([], { fallback: reply, endpoint: { room: 20_000 } });
    const purposes: string[] = [];
    app = await createApp(
      { root, config: { models: model.models }, agents: { a: agent({ role: "You answer.", ...spec }) }, knowledge },
      { meter: { reserve: (call) => void purposes.push(call.purpose), settle: () => undefined } },
    );
    return { app, model, purposes };
  };

  it("looks up, answers itself from the findings, and counts every call", async () => {
    const { app, model, purposes } = await start({ hops: true });
    const answer = await app.ask("a", QUESTION);
    expect(answer.text).toBe("Larch [source: people § Dana]");
    expect(answer.toolCalls.map((call) => call.name)).toEqual([LOOK_UP]);
    expect(purposes.filter((p) => p === "lookup").length).toBeGreaterThanOrEqual(4);
    expect(model.requests.at(-1)!.last).toContain("[source: projects § Aurora]");
    expect(answer.usage.inputTokens).toBe(10 * model.requests.length);
  });

  it("is off unless asked for", async () => {
    const { app } = await start({});
    expect((await app.ask("a", QUESTION)).text).toBe("no tool");
  });

  it("gives no tool when the documents fit the prompt", async () => {
    const { app } = await start({ hops: true }, docs);
    expect((await app.ask("a", QUESTION)).text).toBe("no tool");
  });

  it("holds to the request's call limit", async () => {
    const { app, model } = await start({ hops: true });
    await app.ask("a", QUESTION, { maxCalls: 3 });
    expect(model.requests.length).toBeLessThanOrEqual(3);
  });

  it("reads only the documents the request was narrowed to", async () => {
    const { app, model } = await start({ hops: true });
    await app.ask("a", QUESTION, { allow: { knows: ["projects"] } });
    expect(model.requests.every((request) => !request.last.includes("Larch office"))).toBe(true);
  });
});
