import type { App } from "../app.js";

export interface Description {
  name: string;
  version: string;
  agents: { name: string; description?: string; tools: string[]; skills: string[]; code: boolean }[];
  workflows: { name: string; description?: string; schedule?: unknown; on: string[] }[];
  tools: string[];
  skills: string[];
  stores: { name: string; of?: string }[];
  problems: string[];
}

/** What an app is made of, by name and never by secret: what the platform's project page shows. */
export function describeApp(app: App): Description {
  const p = app.project;
  const list = (v: unknown): string[] => (Array.isArray(v) ? v.map(String) : []);
  return {
    name: app.name,
    version: app.version,
    agents: Object.entries(p.agents).map(([name, a]) => {
      const spec = a as unknown as { description?: string; tools?: unknown; skills?: unknown; code?: unknown };
      return { name, description: spec.description, tools: list(spec.tools), skills: list(spec.skills), code: Boolean(spec.code) };
    }),
    workflows: Object.entries(p.workflows).map(([name, w]) => {
      const spec = w as unknown as { description?: string; schedule?: unknown; on?: unknown };
      return { name, description: spec.description, schedule: spec.schedule, on: list(typeof spec.on === "string" ? [spec.on] : spec.on) };
    }),
    tools: Object.keys(p.tools),
    skills: Object.keys(p.skills ?? {}),
    stores: Object.entries(p.stores).map(([name, s]) => ({ name, of: (s as { of?: string }).of })),
    problems: app.problems,
  };
}
