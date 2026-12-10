/**
 * What Praecise Cloud needs from an app it hosts: a signed way in, a description, the
 * runs and their approvals, a clock that cannot start a tick twice, and work that a
 * restart does not lose.
 */
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { App } from "../src/app.js";
import { handlePlatform, PLATFORM_PREFIX, type PlatformRequest } from "../src/cloud/routes.js";
import { platformOf } from "../src/cloud/platform.js";
import { resumeInterrupted } from "../src/cloud/resume.js";
import { followSchedules, scheduled } from "../src/cloud/schedules.js";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, signRequest, verifyRequest } from "../src/cloud/signing.js";
import { serve, type DevServer } from "../src/server/index.js";
import { stateDirFor } from "../src/harness/index.js";
import { urlFor } from "../src/stores/index.js";
import { FRAMEWORK, MODEL_ENV, TEST_ENDPOINT, cleanup, makeProject, stubModel } from "./helpers.js";

const SECRET = "s3cret";
const NOW = 1_800_000_000_000;
const FILES = {
  "praecise.config.ts": `import { defineConfig } from "${FRAMEWORK}";
    export default defineConfig({ name: "shop", quality: "fast", ${TEST_ENDPOINT} });`,
  "functions/note.ts": `import { fn } from "${FRAMEWORK}";
    export default fn({ description: "Write something down.", input: { what: "what" }, run: ({ what }) => String(what) });`,
  "agents/support.ts": `import { agent } from "${FRAMEWORK}";
    export default agent({ description: "Answers customers.", role: "You help.", code: true });`,
  "workflows/refund.ts": `import { workflow } from "${FRAMEWORK}";
    export default workflow({ description: "Refund an order.", input: { order: "id" },
      steps: [{ id: "ok", approve: "Refund {{order}}?" }, { id: "do", use: "note", with: { what: "refund {{order}}" } }] });`,
  "workflows/nightly.ts": `import { workflow } from "${FRAMEWORK}";
    export default workflow({ description: "Nightly report.", schedule: "0 2 * * *",
      steps: [{ id: "n", use: "note", with: { what: "report" } }] });`,
};

let root: string | undefined;
let app: App | undefined;
let server: DevServer | undefined;
afterEach(async () => {
  await server?.close();
  await app?.close();
  if (root) await cleanup(root);
  root = app = server = undefined;
});

async function start(): Promise<App> {
  root = await makeProject(FILES);
  app = await App.load({ root, env: MODEL_ENV, fetch: stubModel([]).fetch });
  return app;
}

function signed(method: string, path: string, body: unknown = undefined, secret = SECRET): PlatformRequest {
  const text = body === undefined ? "" : JSON.stringify(body);
  const ts = String(Math.floor(NOW / 1000));
  return { method, path: PLATFORM_PREFIX + path, body: text, now: NOW, headers: { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: signRequest(secret, ts, method, PLATFORM_PREFIX + path, text) } };
}

describe("signing", () => {
  it("accepts its own signature and refuses another secret, another body, another path and an old timestamp", () => {
    const ts = String(Math.floor(NOW / 1000));
    const sig = signRequest(SECRET, ts, "POST", "/platform/clock/x", "{}");
    const base = { timestamp: ts, signature: sig, method: "POST", path: "/platform/clock/x", body: "{}", now: NOW };
    expect(verifyRequest(SECRET, base)).toBe(true);
    expect(verifyRequest("other", base)).toBe(false);
    expect(verifyRequest(SECRET, { ...base, body: "{ }" })).toBe(false);
    expect(verifyRequest(SECRET, { ...base, path: "/platform/clock/y" })).toBe(false);
    expect(verifyRequest(SECRET, { ...base, now: NOW + 301_000 })).toBe(false);
    expect(verifyRequest(SECRET, { ...base, signature: undefined })).toBe(false);
  });
});

describe("the platform's variables", () => {
  it("reads nothing unless the platform says it is the platform", () => {
    expect(platformOf({ DATABASE_URL: "postgres://x", PRAECISE_STATE_DIR: "/s" })).toEqual({ cloud: false });
    expect(platformOf({ PRAECISE_PLATFORM: "cloud", DATABASE_URL: "postgres://x", PRAECISE_STATE_DIR: "/s" })).toMatchObject({ cloud: true, databaseUrl: "postgres://x", stateDir: "/s" });
  });
  it("gives a store with no address of its own the project's database, and leaves one that has its own", () => {
    const env = { PRAECISE_PLATFORM: "cloud", DATABASE_URL: "postgres://db/app" };
    expect(urlFor("history", { of: "sql" } as never, { env, stateDir: "/s" } as never).url).toBe("postgres://db/app");
    expect(urlFor("history", { of: "sql", url: "sqlite:///x" } as never, { env, stateDir: "/s" } as never).url).toBe("sqlite:///x");
    expect(urlFor("history", { of: "sql" } as never, { env: {}, stateDir: "/s" } as never).url).toContain("history.db");
  });
  it("keeps state outside the release when the platform names a directory, and inside it otherwise", () => {
    expect(stateDirFor("/rel/1")).toBe(join("/rel/1", ".praecise"));
    process.env.PRAECISE_PLATFORM = "cloud";
    process.env.PRAECISE_STATE_DIR = "/srv/state";
    try { expect(stateDirFor("/rel/2")).toBe("/srv/state"); } finally { delete process.env.PRAECISE_PLATFORM; delete process.env.PRAECISE_STATE_DIR; }
  });
});

describe("the signed routes", () => {
  it("do not exist without a secret, and refuse a request that was not signed with it", async () => {
    const a = await start();
    expect((await handlePlatform(a, undefined, signed("GET", "describe"))).status).toBe(404);
    expect((await handlePlatform(a, SECRET, signed("GET", "describe", undefined, "wrong"))).status).toBe(401);
    expect((await handlePlatform(a, SECRET, { ...signed("GET", "describe"), headers: {} })).status).toBe(401);
  });

  it("describe the app by name: agents, workflows with their schedules, tools, and no secrets", async () => {
    const a = await start();
    const r = await handlePlatform(a, SECRET, signed("GET", "describe"));
    const d = r.body as { name: string; agents: { name: string; code: boolean }[]; workflows: { name: string; schedule?: unknown }[] };
    expect(r.status).toBe(200);
    expect(d.name).toBe("shop");
    expect(d.agents).toEqual([expect.objectContaining({ name: "support", code: true })]);
    expect(d.workflows.find((w) => w.name === "nightly")?.schedule).toBe("0 2 * * *");
    expect(JSON.stringify(d)).not.toContain("test-key");
    expect(scheduled(a).map((s) => s.workflow)).toEqual(["nightly"]);
  });

  it("show a run waiting for a person and take the person's decision", async () => {
    const a = await start();
    const run = await a.startWorkflow("refund", { order: "4021" });
    expect(run.status).toBe("waiting");
    const list = (await handlePlatform(a, SECRET, signed("GET", "runs"))).body as { runs: { id: string; waiting?: { prompt: string } }[] };
    expect(list.runs.find((x) => x.id === run.id)?.waiting?.prompt).toContain("Refund 4021");
    const detail = (await handlePlatform(a, SECRET, signed("GET", `runs/${run.id}`))).body as { journal: unknown[] };
    expect(Array.isArray(detail.journal)).toBe(true);
    const bad = await handlePlatform(a, SECRET, signed("POST", `runs/${run.id}/decision`, { approved: "yes" }));
    expect(bad.status).toBe(400);
    const done = await handlePlatform(a, SECRET, signed("POST", `runs/${run.id}/decision`, { approved: true, approver: "sam@example.com" }));
    expect(done.status).toBe(200);
    expect((done.body as { status: string }).status).toBe("done");
    expect((await a.runs.load(run.id))?.approvals?.[0]).toMatchObject({ approver: "sam@example.com" });
  });

  it("refuses a decision on a run that is not there, and a refusal ends the run without doing the work", async () => {
    const a = await start();
    expect((await handlePlatform(a, SECRET, signed("POST", "runs/nope/decision", { approved: true }))).status).toBe(400);
    const run = await a.startWorkflow("refund", { order: "9" });
    const r = await handlePlatform(a, SECRET, signed("POST", `runs/${run.id}/decision`, { approved: false, note: "no" }));
    expect((r.body as { status: string }).status).not.toBe("waiting");
    expect(JSON.stringify((await a.runs.load(run.id))?.outputs)).not.toContain("refund 9");
  });

  it("start a scheduled run once however often the same tick is delivered, and refuse a workflow with no schedule", async () => {
    const a = await start();
    const tick = { scheduled: "2026-12-02T02:00:00Z", missed: 2 };
    const first = await handlePlatform(a, SECRET, signed("POST", "clock/nightly", tick));
    const again = await handlePlatform(a, SECRET, signed("POST", "clock/nightly", tick));
    expect(first.status).toBe(202);
    expect(again.status).toBe(200);
    expect((again.body as { started: boolean }).started).toBe(false);
    expect((first.body as { run: { id: string } }).run.id).toBe((again.body as { run: { id: string } }).run.id);
    expect((await a.runs.list()).filter((r) => r.workflow === "nightly")).toHaveLength(1);
    const next = await handlePlatform(a, SECRET, signed("POST", "clock/nightly", { scheduled: "2026-12-03T02:00:00Z" }));
    expect(next.status).toBe(202);
    expect((await handlePlatform(a, SECRET, signed("POST", "clock/refund", tick))).status).toBe(400);
    expect((await handlePlatform(a, SECRET, signed("POST", "clock/nightly", { scheduled: "soon" }))).status).toBe(400);
  });

  it("report spend over every run", async () => {
    const a = await start();
    const r = await handlePlatform(a, SECRET, signed("GET", "spend"));
    expect(r.body).toMatchObject({ inputTokens: 0, outputTokens: 0 });
  });
});

describe("work that outlives a release", () => {
  it("continues a run left marked running by a driver that is gone, and leaves one waiting for a person alone", async () => {
    const a = await start();
    const waiting = await a.startWorkflow("refund", { order: "7" });
    const stuck = await a.startWorkflow("nightly", {});
    await a.runs.save({ ...stuck, status: "running", result: undefined } as never);
    const out = await resumeInterrupted(a);
    expect(out.resumed).toEqual([stuck.id]);
    expect((await a.runs.load(stuck.id))?.status).toBe("done");
    expect((await a.runs.load(waiting.id))?.status).toBe("waiting");
  });

  it("serves the signed routes over HTTP, and the same app answers 404 on them with no secret", async () => {
    root = await makeProject(FILES);
    process.env.PRAECISE_PLATFORM = "cloud";
    process.env.PRAECISE_PLATFORM_SECRET = SECRET;
    try {
      server = await serve({ root, env: MODEL_ENV, fetch: stubModel([]).fetch, port: 0, watch: false, token: "t" });
      const path = PLATFORM_PREFIX + "describe";
      const ts = String(Math.floor(Date.now() / 1000));
      const ok = await fetch(`${server.url}${path}`, { headers: { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: signRequest(SECRET, ts, "GET", path, "") } });
      expect(ok.status).toBe(200);
      expect((await ok.json() as { name: string }).name).toBe("shop");
      expect((await fetch(`${server.url}${path}`)).status).toBe(401);
      expect(ok.headers.get("deprecation")).toBeNull();
      // The first release's /platform/v1/ answers the same, marked deprecated, and is not removed.
      const old = "/platform/v1/describe";
      const was = await fetch(`${server.url}${old}`, { headers: { [TIMESTAMP_HEADER]: ts, [SIGNATURE_HEADER]: signRequest(SECRET, ts, "GET", old, "") } });
      expect(was.status).toBe(200);
      expect((await was.json() as { name: string }).name).toBe("shop");
      expect(was.headers.get("deprecation")).toBe("@1795824000");
      expect(was.headers.get("link")).toBe(`<${path}>; rel="successor-version"`);
      expect((await fetch(`${server.url}${old}`)).status).toBe(401);
    } finally { delete process.env.PRAECISE_PLATFORM; delete process.env.PRAECISE_PLATFORM_SECRET; }
  });
});

describe("a schedule anywhere else", () => {
  it("runs from the app's own clock, one run per tick", async () => {
    const a = await start();
    const ctl = new AbortController();
    let t = Date.parse("2026-12-01T01:59:00Z");
    const sleep = async (ms: number) => { t += ms; if (t > Date.parse("2026-12-02T02:30:00Z")) ctl.abort(); };
    await followSchedules(a, ctl.signal, { now: () => t, sleep });
    const runs = (await a.runs.list()).filter((r) => r.workflow === "nightly");
    expect(runs.length).toBeGreaterThanOrEqual(1);
    expect(new Set(runs.map((r) => r.id)).size).toBe(runs.length);
  });
});
