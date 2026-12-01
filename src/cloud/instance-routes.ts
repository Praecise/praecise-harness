import type { App } from "../app.js";
import { fileInstanceStore, Instances, type InstanceStore } from "./instances.js";
import { PageTools } from "./page-tools.js";

export interface InstanceState { turns: number; last?: string }

/** One agent or conversation per address: `/api/instances/<agent>/<id>`, each with its own thread and state. */
export class InstanceHost {
  readonly instances: Instances<InstanceState>;
  readonly page = new PageTools();
  constructor(app: App, store: InstanceStore = fileInstanceStore(app.stateDir)) {
    this.instances = new Instances<InstanceState>({
      store,
      initial: () => ({ turns: 0 }),
      handler: async ({ id, state, input, reason }) => {
        const agent = id.split("/")[0]!;
        const text = reason === "alarm" ? "(scheduled wake)" : String((input as { text?: unknown } | undefined)?.text ?? "");
        if (reason === "alarm" && !text) return {};
        const answer = await app.ask(agent, text, { thread: id });
        return { state: { turns: state.turns + 1, last: answer.text.slice(0, 2000) }, result: answer };
      },
    });
  }
}
