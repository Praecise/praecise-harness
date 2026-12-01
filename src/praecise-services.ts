/**
 * The Praecise services, ready to give an agent: keys, scan, shield, rpc and mail.
 *
 * The framework ships no list of other people's providers, but Praecise Cloud is the one endpoint it
 * already knows, and these are the services that go with it. Each is an ordinary `tool({ openapi })`:
 * the product's own OpenAPI document, the origin it is served from, and the name of the one variable
 * that carries the key. Nothing here holds a key or a value.
 *
 * On Praecise Cloud nothing is configured by hand: adding the product to the project (its Integrations
 * tab, or POST /api/deployments/{name}/products) sets the key variable and the product's address
 * variable, and `praeciseServices()` reads them. Anywhere else, set the one key variable.
 *
 * ```ts
 * // tools/keys.ts
 * import { praecise } from "@praecise/harness";
 * export default praecise("keys");
 * ```
 */

import { tool, type ToolSpec } from "./define.js";

type Env = Record<string, string | undefined>;

export interface PraeciseService {
  /** The name an agent lists in `tools`. */
  name: "keys" | "scan" | "shield" | "rpc" | "mail";
  product: string;
  /** What it lets the agent do, as the model reads it. */
  description: string;
  /** The variable that carries the key: the one thing to set outside Praecise Cloud. */
  credential: string;
  /** The variable the console sets with the product's address; the default is the public address. */
  urlVariable: string;
  origin: string;
  /** Where the product serves its OpenAPI document, relative to the address. */
  document: string;
}

export const PRAECISE_SERVICES: readonly PraeciseService[] = [
  { name: "keys", product: "Praecise Keys", description: "Sign, verify, encrypt and decrypt with keys held by Praecise Keys. The key itself is never returned.", credential: "KEYS_API_KEY", urlVariable: "PRAECISE_KEYS_URL", origin: "https://keys.praecise.com", document: "/openapi.json" },
  { name: "scan", product: "Praecise Scan", description: "Scan a file for malware before storing or serving it, and read the day's usage.", credential: "SCAN_KEY", urlVariable: "PRAECISE_SCAN_URL", origin: "https://scan.praecise.com", document: "/openapi.json" },
  { name: "shield", product: "Praecise Shield", description: "Check that a person or an agent is who it says, and read an agent's budget and the day's counts.", credential: "SHIELD_SECRET", urlVariable: "PRAECISE_SHIELD_URL", origin: "https://shield.praecise.com", document: "/openapi.json" },
  { name: "rpc", product: "Praecise RPC", description: "Call blockchain nodes on one key and read usage.", credential: "PRAECISE_RPC_KEY", urlVariable: "PRAECISE_RPC_URL", origin: "https://rpc.praecise.com", document: "/openapi.json" },
  { name: "mail", product: "Praecise Inbox", description: "Send and read mail, files, calls and texts for the people the key belongs to.", credential: "PRAECISE_INBOX_KEY", urlVariable: "PRAECISE_INBOX_URL", origin: "https://email.inbox.praecise.com/api", document: "/openapi.json" },
];

const addressOf = (s: PraeciseService, env: Env): string => {
  const set = (env[s.urlVariable] ?? "").trim().replace(/\/+$/, "");
  return /^https:\/\/[^/\s]+(\/[^\s?#]*)?$/.test(set) ? set : s.origin;
};

/** One Praecise service as a `tools/` definition. Its key is read from `credential` when the app runs. */
export function praecise(name: PraeciseService["name"], env: Env = process.env): ToolSpec {
  const s = PRAECISE_SERVICES.find((x) => x.name === name);
  if (!s) throw new Error(`no Praecise service called "${name}"; they are ${PRAECISE_SERVICES.map((x) => x.name).join(", ")}`);
  const origin = addressOf(s, env);
  return tool({ name: s.name, description: s.description, openapi: `${origin}${s.document}`, baseUrl: origin, credential: s.credential });
}

/**
 * Every Praecise service the app has a key for, as `tools/` definitions keyed by name, and the ones it has
 * not, each with the variable to set. A service with no key is left out rather than offered and refused.
 */
export function praeciseServices(env: Env = process.env): { tools: Record<string, ToolSpec>; missing: { name: string; set: string }[] } {
  const tools: Record<string, ToolSpec> = {};
  const missing: { name: string; set: string }[] = [];
  for (const s of PRAECISE_SERVICES) {
    if ((env[s.credential] ?? "").trim()) tools[s.name] = praecise(s.name, env);
    else missing.push({ name: s.name, set: s.credential });
  }
  return { tools, missing };
}
