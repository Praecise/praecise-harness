import type { App } from "../app.js";

export interface Resumed {
  resumed: string[];
  /** Runs stopped mid-side-effect: continuing could repeat the effect, so a person resolves them. */
  held: { run: string; why: string }[];
}

/**
 * After a restart or a new release: every run still marked `running` belongs to a
 * driver that no longer exists, so it is continued from its journal, forward only.
 * Runs waiting at an approval or for an event are left alone; they continue when the
 * answer arrives. A run interrupted inside a side effect is held, not retried.
 */
export async function resumeInterrupted(app: App): Promise<Resumed> {
  const out: Resumed = { resumed: [], held: [] };
  for (const run of await app.runs.list()) {
    if (run.status !== "running") continue;
    try {
      await app.recoverWorkflow(run.id);
      out.resumed.push(run.id);
    } catch (e) {
      out.held.push({ run: run.id, why: (e as Error).message.slice(0, 300) });
    }
  }
  return out;
}
