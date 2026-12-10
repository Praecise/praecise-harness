import type { App } from "../app.js";
import { describeApp } from "./describe.js";
import { startTick } from "./schedules.js";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, verifyRequest } from "./signing.js";

/** The signed routes' prefix. Praecise's own paths carry no version. */
export const PLATFORM_PREFIX = "/platform/";
/**
 * The first release's prefix. It keeps answering exactly the same and is not removed: the console of
 * that release, and anything else still calling it, keeps working. Its answers are marked deprecated.
 */
export const OLD_PLATFORM_PREFIX = "/platform/v1/"; // no-v1: alias
/** When the /v1 paths were marked deprecated (RFC 9745): 28 Nov 2026. */
export const DEPRECATED = "@1795824000";
/** The path that stays for an old /platform/v1/ path, or undefined for any other path. */
export const currentPlatformPath = (path: string): string | undefined =>
  path.startsWith(OLD_PLATFORM_PREFIX) ? PLATFORM_PREFIX + path.slice(OLD_PLATFORM_PREFIX.length) : undefined;

export interface PlatformRequest {
  method: string;
  path: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  now?: number;
}
export interface PlatformReply { status: number; body: unknown }

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);

function summary(run: any) {
  return {
    id: run.id, workflow: run.workflow, status: run.status,
    waiting: run.waitingFor && !run.waitingFor.event ? { step: run.waitingFor.step, prompt: run.waitingFor.prompt, requires: run.waitingFor.requires } : undefined,
    usage: run.usage, journal: run.journal?.entries?.length ?? 0, approvals: run.approvals?.length ?? 0,
  };
}

/**
 * The routes Praecise Cloud's console calls on an app it hosts, all signed with the
 * project's secret (see signing.ts). With no secret set every one is a 404: an app
 * that is not on the platform exposes nothing here.
 */
export async function handlePlatform(app: App, secret: string | undefined, req: PlatformRequest, extra: { traces?: () => unknown } = {}): Promise<PlatformReply> {
  if (!secret) return { status: 404, body: { error: "not found" } };
  const ok = verifyRequest(secret, { timestamp: one(req.headers[TIMESTAMP_HEADER]), signature: one(req.headers[SIGNATURE_HEADER]), method: req.method, path: req.path, body: req.body, now: req.now });
  if (!ok) return { status: 401, body: { error: "the platform's signature did not verify" } };
  const rest = (currentPlatformPath(req.path) ?? req.path).slice(PLATFORM_PREFIX.length).split("/").map(decodeURIComponent);
  let input: any = {};
  if (req.body) try { input = JSON.parse(req.body); } catch { return { status: 400, body: { error: "the body is not JSON" } }; }
  const [a, b, c] = rest;
  try {
    if (a === "describe" && req.method === "GET") return { status: 200, body: describeApp(app) };
    if (a === "runs" && !b && req.method === "GET") return { status: 200, body: { runs: (await app.runs.list()).map(summary) } };
    if (a === "runs" && b && !c && req.method === "GET") {
      const run = await app.runs.load(b);
      return run ? { status: 200, body: { ...summary(run), outputs: Object.keys(run.outputs), journal: run.journal?.entries ?? [], approvalLog: run.approvals ?? [] } } : { status: 404, body: { error: "no such run" } };
    }
    if (a === "runs" && b && c === "decision" && req.method === "POST") {
      if (typeof input.approved !== "boolean") return { status: 400, body: { error: "approved must be true or false" } };
      const run = await app.resumeWorkflow(b, { approved: input.approved, approver: typeof input.approver === "string" ? input.approver : undefined, note: typeof input.note === "string" ? input.note : undefined, channel: "platform" } as any);
      return { status: 200, body: summary(run) };
    }
    if (a === "spend" && req.method === "GET") {
      const total: Record<string, number> = {}; let input_ = 0, output = 0;
      for (const r of await app.runs.list()) { input_ += r.usage.inputTokens; output += r.usage.outputTokens; for (const [k, v] of Object.entries(r.usage.cost ?? {})) total[k] = (total[k] ?? 0) + v; }
      return { status: 200, body: { inputTokens: input_, outputTokens: output, cost: total } };
    }
    if (a === "traces" && req.method === "GET") return { status: 200, body: extra.traces?.() ?? [] };
    if (a === "clock" && b && req.method === "POST") {
      if (typeof input.scheduled !== "string" || Number.isNaN(Date.parse(input.scheduled))) return { status: 400, body: { error: "scheduled must be an RFC 3339 time" } };
      const r = await startTick(app, b, { scheduled: input.scheduled, missed: Number(input.missed) || 0 });
      return { status: r.started ? 202 : 200, body: { started: r.started, run: summary(r.run) } };
    }
  } catch (e) {
    return { status: 400, body: { error: (e as Error).message.slice(0, 300) } };
  }
  return { status: 404, body: { error: "no such platform route" } };
}
