/** Addressable instances that sleep and wake, state that syncs, and tools that run in the visitor's page. */
import { describe, expect, it } from "vitest";
import { Instances, memoryInstanceStore, type Frame } from "../src/cloud/instances.js";
import { PageTools } from "../src/cloud/page-tools.js";

type S = { n: number };
function make(extra: Partial<ConstructorParameters<typeof Instances<S>>[0]> = {}) {
  const store = memoryInstanceStore();
  const timers: { fn: () => void; ms: number; live: boolean }[] = [];
  let now = 1000;
  const inst = new Instances<S>({
    store, initial: () => ({ n: 0 }), idleMs: 50, now: () => now,
    setTimer: (fn, ms) => { const t = { fn, ms, live: true }; timers.push(t); return t; },
    clearTimer: (t) => { (t as { live: boolean }).live = false; },
    handler: async ({ state, input, reason }) => ({ state: { n: state.n + (reason === "alarm" ? 100 : Number(input ?? 1)) }, result: reason }),
    ...extra,
  });
  return { store, inst, timers, tick: (ms: number) => { now += ms; }, idle: () => timers.filter((t) => t.live).forEach((t) => { t.live = false; t.fn(); }) };
}

describe("instances", () => {
  it("keeps state per address, and one instance's calls do not touch another's", async () => {
    const { inst } = make();
    await inst.call("support/a", 2); await inst.call("support/a", 3); await inst.call("support/b", 7);
    expect((await inst.peek("support/a"))?.state).toEqual({ n: 5 });
    expect((await inst.peek("support/b"))?.state).toEqual({ n: 7 });
    expect((await inst.peek("support/c"))).toBeUndefined();
  });

  it("sleeps when idle and wakes from the store, losing nothing; a second process sees the same state", async () => {
    const { inst, store, idle } = make();
    await inst.call("x/1", 4);
    expect(inst.isAwake("x/1")).toBe(true);
    idle();
    expect(inst.isAwake("x/1")).toBe(false);
    const wakesBefore = inst.wakes;
    await inst.call("x/1", 1);
    expect(inst.wakes).toBe(wakesBefore + 1);
    expect((await inst.peek("x/1"))?.state).toEqual({ n: 5 });
    const other = new Instances<S>({ store, handler: async ({ state }) => ({ state, result: state.n }) });
    expect(await other.call("x/1", null)).toBe(5);
  });

  it("runs the calls to one instance one at a time, in order", async () => {
    const seen: number[] = [];
    const { inst } = make({ handler: async ({ state, input }) => { await new Promise((r) => setTimeout(r, input === 1 ? 20 : 0)); seen.push(Number(input)); return { state: { n: state.n + 1 } }; } });
    await Promise.all([inst.call("q/1", 1), inst.call("q/1", 2), inst.call("q/1", 3)]);
    expect(seen).toEqual([1, 2, 3]);
    expect((await inst.peek("q/1"))?.state).toEqual({ n: 3 });
  });

  it("does not keep state a handler threw away, and carries on afterwards", async () => {
    let boom = true;
    const { inst } = make({ handler: async ({ state }) => { if (boom) { boom = false; throw new Error("no"); } return { state: { n: state.n + 1 } }; } });
    await expect(inst.call("e/1", 1)).rejects.toThrow("no");
    await inst.call("e/1", 1);
    expect((await inst.peek("e/1"))?.state).toEqual({ n: 1 });
  });

  it("wakes on an alarm with nobody asking, once, and never early", async () => {
    const { inst, tick, idle } = make();
    await inst.call("al/1", 1); idle();
    await inst.alarm("al/1", 5000);
    expect(await inst.fireDue()).toEqual([]);
    tick(4500);
    expect(await inst.fireDue()).toEqual(["al/1"]);
    expect(await inst.fireDue()).toEqual([]);
    expect((await inst.peek("al/1"))?.state).toEqual({ n: 101 });
  });

  it("syncs each change to subscribers in order, starting from the state now, until they leave", async () => {
    const { inst } = make();
    await inst.call("s/1", 1);
    const got: Frame<S>[] = [];
    const stop = await inst.subscribe("s/1", (f) => got.push(f));
    await inst.call("s/1", 1); await inst.call("s/1", 1);
    stop();
    await inst.call("s/1", 1);
    expect(got.map((f) => [f.version, f.state.n])).toEqual([[1, 1], [2, 2], [3, 3]]);
  });

  it("refuses an address that is not one", async () => {
    const { inst } = make();
    await expect(inst.call("../etc", 1)).rejects.toThrow("not a valid instance id");
    await expect(inst.call("", 1)).rejects.toThrow("not a valid instance id");
  });
});

describe("tools in the visitor's page", () => {
  const tools = [{ name: "read_selection", description: "The selected text." }, { name: "fill_field", description: "Fill a field." }];
  it("shows the agent only what the page offered and the person allowed", () => {
    const p = new PageTools();
    p.offer("c1", tools);
    expect(p.available("c1")).toEqual([]);
    expect(p.consent("c1", ["read_selection", "delete_everything"])).toEqual(["read_selection"]);
    expect(p.available("c1").map((t) => t.name)).toEqual(["read_selection"]);
  });
  it("refuses a call the person did not allow, and one the page never offered", async () => {
    const p = new PageTools();
    p.offer("c1", tools); p.consent("c1", ["read_selection"]);
    await expect(p.call("c1", "fill_field", {})).rejects.toThrow("has not allowed");
    await expect(p.call("c1", "other", {})).rejects.toThrow("offers no tool");
  });
  it("carries an allowed call to the page and the answer back, and a failure back as a refusal", async () => {
    const p = new PageTools();
    p.offer("c1", tools); p.consent("c1", ["read_selection", "fill_field"]);
    const asked = p.call("c1", "read_selection", { max: 10 });
    const call = await p.next("c1");
    expect(call).toMatchObject({ tool: "read_selection", args: { max: 10 } });
    expect(p.answer("c1", call.id, { result: "hello" })).toBe(true);
    expect(await asked).toBe("hello");
    const failing = p.call("c1", "fill_field", {});
    const second = await p.next("c1");
    p.answer("c1", second.id, { error: "no such field" });
    await expect(failing).rejects.toThrow("no such field");
    expect(p.answer("c1", second.id, { result: 1 })).toBe(false);
  });
  it("drops consent for a tool the page stops offering, and ends a call the page never answers", async () => {
    const timers: (() => void)[] = [];
    const p = new PageTools({ setTimer: (fn) => (timers.push(fn), 1), clearTimer: () => undefined });
    p.offer("c1", tools); p.consent("c1", ["read_selection"]);
    p.offer("c1", [tools[1]!]);
    expect(p.available("c1")).toEqual([]);
    p.offer("c1", tools); p.consent("c1", ["read_selection"]);
    const hung = p.call("c1", "read_selection", {});
    timers[0]!();
    await expect(hung).rejects.toThrow("did not answer");
  });
});

describe("instances over HTTP", () => {
  it("answers a call on its own thread, keeps its state in a file across a restart, and syncs changes to a listener", async () => {
    const { serve } = await import("../src/server/index.js");
    const { makeProject, cleanup, FRAMEWORK, TEST_ENDPOINT, MODEL_ENV, stubModel, TEST_TOKEN } = await import("./helpers.js");
    const root = await makeProject({
      "praecise.config.ts": `import { defineConfig } from "${FRAMEWORK}"; export default defineConfig({ name: "shop", quality: "fast", ${TEST_ENDPOINT} });`,
      "agents/support.ts": `import { agent } from "${FRAMEWORK}"; export default agent({ description: "Helps.", role: "You help." });`,
    });
    const start = () => serve({ root, env: MODEL_ENV, fetch: stubModel([{ text: "one" }, { text: "two" }, { text: "three" }]).fetch, port: 0, watch: false, token: TEST_TOKEN });
    const H = { authorization: `Bearer ${TEST_TOKEN}`, "content-type": "application/json" };
    let server = await start();
    try {
      const at = (u: string) => `${u}/api/instances/support/order-4021`;
      const base = at(server.url);
      const events = await fetch(`${base}/events`, { headers: H });
      const reader = events.body!.getReader();
      const read = async () => new TextDecoder().decode((await reader.read()).value);
      expect(await read()).toContain('"version":0');
      const a = await (await fetch(base, { method: "POST", headers: H, body: JSON.stringify({ text: "hi" }) })).json() as { text: string };
      expect(a.text).toBe("one");
      expect(await read()).toContain('"turns":1');
      await reader.cancel();
      await server.close();
      server = await start();
      const state = await (await fetch(at(server.url), { headers: H })).json() as { version: number; state: { turns: number; last: string } };
      expect(state).toMatchObject({ version: 1, state: { turns: 1, last: "one" } });
      expect((await fetch(`${server.url}/api/instances/nobody/x`, { headers: H })).status).toBe(404);
      expect((await fetch(at(server.url))).status).toBe(401);
    } finally { await server.close(); await cleanup(root); }
  });
});
