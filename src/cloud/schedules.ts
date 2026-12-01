import type { App } from "../app.js";
import { clock, type Schedule } from "../schedule.js";
import { runIdFor } from "../sources.js";

export function scheduleOf(raw: unknown): Schedule | undefined {
  if (typeof raw === "string" && raw.trim()) return { cron: raw.trim() };
  if (raw && typeof raw === "object") return raw as Schedule;
  return undefined;
}

/** The workflows that declared a schedule, and the schedule each declared. */
export function scheduled(app: App): { workflow: string; schedule: Schedule }[] {
  const out: { workflow: string; schedule: Schedule }[] = [];
  for (const [workflow, spec] of Object.entries(app.project.workflows)) {
    const schedule = scheduleOf((spec as { schedule?: unknown }).schedule);
    if (schedule) out.push({ workflow, schedule });
  }
  return out;
}

/** The name of the clock a workflow's ticks come from; the same for the platform's and the in-process one. */
export const clockName = (workflow: string) => `schedule:${workflow}`;

/**
 * Run every scheduled workflow from an in-process clock until `signal` aborts. This is
 * what runs a schedule anywhere but Praecise Cloud; on the platform its clock calls
 * `startTick` instead and nothing here runs.
 */
export function followSchedules(app: App, signal: AbortSignal, options: Parameters<typeof clock>[2] = {}): Promise<void> {
  return Promise.all(
    scheduled(app).map(({ workflow, schedule }) =>
      app.follow(clock(clockName(workflow), schedule, options), workflow, { signal, input: (event) => ({ tick: event }) }),
    ),
  ).then(() => undefined);
}

/**
 * One tick from the platform's clock. The run's id comes from the tick, so a tick
 * delivered twice (a retry, a second clock node) finds the run it already started
 * and starts nothing.
 */
export async function startTick(app: App, workflow: string, tick: { scheduled: string; missed?: number }) {
  if (!scheduled(app).some((s) => s.workflow === workflow)) throw new Error(`no scheduled workflow: ${workflow}`);
  const id = runIdFor(workflow, clockName(workflow), tick.scheduled);
  const existing = await app.runs.load(id);
  if (existing) return { run: existing, started: false };
  const run = await app.startWorkflow(workflow, { tick: { scheduled: tick.scheduled, missed: tick.missed ?? 0 } }, { id });
  return { run, started: true };
}
