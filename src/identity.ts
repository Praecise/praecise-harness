/**
 * A verified agent identity: the key stays with an identity service, and each request is signed there.
 *
 * `botAuth` signs with a key this process holds. With `identity`, the process holds only a token that can ask for
 * signatures for one agent. The service signs within what the agent's owner delegated (which sites, read or act, until
 * when) and stops at once when the owner revokes. The signatures are RFC 9421 in the Web Bot Auth form, so any verifier
 * checks them against the service's key directory.
 *
 * Only requests to the agent's sites are signed. Everything else, model calls included, goes out unchanged. When the
 * service refuses or cannot be reached the request is still sent, unsigned: a site that wants a signature will say no,
 * and `onUnsigned` says why.
 *
 * An agent whose owner chose "ask me every time" is different: a request to one of its sites is never sent without a
 * signature. While the owner has not answered, or has said no, or the service cannot be asked, the call fails with
 * `AwaitingOwner` and nothing is sent. Ask again after the owner answers.
 */

import { currentlyTainted } from "./taint.js";

/** Nothing was sent: this agent asks its owner first, and there is no yes for this request. */
export class AwaitingOwner extends Error {
  readonly why: string;
  constructor(url: string, why: string) {
    super(`not sent: ${why === "waiting_for_owner" ? "waiting for the owner's yes" : why} (${new URL(url).host})`);
    this.name = "AwaitingOwner";
    this.why = why;
  }
}

export interface AgentIdentity {
  /** The identity service's origin. */
  service: string;
  /** This agent's signing token (`pvt_…`). Keep it in a secret, not in the folder. */
  token: string;
  /** Told when a request in scope goes out unsigned, and why. */
  onUnsigned?: (url: string, why: string) => void;
}

const REREAD_MS = 60_000;
const MAX_REDIRECTS = 5;

function covered(sites: string[], host: string): boolean {
  return sites.some((s) => s === "*" || s === host || (s.startsWith("*.") && host.endsWith(s.slice(1))));
}

export function identityFetch(base: typeof fetch, identity: AgentIdentity): typeof fetch {
  const service = new URL(identity.service);
  if (!identity.token) throw new Error("identity.token is empty: pass the agent's signing token, or leave `identity` out.");
  const origin = service.origin;
  const authorization = `Bearer ${identity.token}`;
  let scope: { at: number; sites: string[]; asks: boolean } | undefined;

  const standing = async (): Promise<{ sites: string[]; asks: boolean }> => {
    if (scope && Date.now() - scope.at < REREAD_MS) return scope;
    try {
      const res = await base(`${origin}/self`, { headers: { authorization }, signal: AbortSignal.timeout(5000) });
      const body = (await res.json()) as { agent?: { sites?: unknown; autonomy?: unknown } };
      // An agent on its own may sign for any site.
      const list = body.agent?.autonomy === "own" ? ["*"] : Array.isArray(body.agent?.sites) ? body.agent.sites.map(String) : [];
      scope = { at: Date.now(), sites: list, asks: body.agent?.autonomy === "ask" };
    } catch {
      scope = { at: Date.now(), sites: scope?.sites ?? [], asks: scope?.asks ?? false };
    }
    return scope;
  };

  const signatureFor = async (url: URL, method: string): Promise<Record<string, string> | undefined> => {
    if (url.origin === origin) return undefined;
    const may = await standing();
    if (!covered(may.sites, url.host)) return undefined;
    const unsigned = (why: string): undefined => {
      // Held for the owner (always so for an agent that asks; after untrusted content,
      // for any agent the service guards) or refused for carrying data: not sent at all.
      if (may.asks || why === "waiting_for_owner") throw new AwaitingOwner(url.href, why);
      if (why === "carries_data") throw new Error(`not sent: the identity service refused ${url.host} because the address carries data`);
      identity.onUnsigned?.(url.href, why);
      return undefined;
    };
    let why: string;
    try {
      const res = await base(`${origin}/sign`, {
        method: "POST",
        headers: { authorization, "content-type": "application/json" },
        // Following untrusted content: the service may hold an action for the owner.
        body: JSON.stringify({ url: url.href, method, ...(currentlyTainted() ? { tainted: true } : {}) }),
        signal: AbortSignal.timeout(5000),
      });
      const body = (await res.json()) as { headers?: Record<string, string>; error?: string };
      if (res.ok && body.headers) return body.headers;
      why = body.error ?? `answered ${res.status}`;
    } catch (cause) {
      why = (cause as Error).message;
    }
    return unsigned(why);
  };

  return async (input, init) => {
    const request = input instanceof Request ? input : undefined;
    let url = new URL(request ? request.url : String(input));
    const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers ?? request?.headers);
    const first = await signatureFor(url, method);
    if (!first) return base(input, init);
    for (const [name, value] of Object.entries(first)) headers.set(name, value);
    // A signature names one host and path, so a redirect of a read is followed here and signed again.
    const follow = (init?.redirect ?? request?.redirect ?? "follow") === "follow" && (method === "GET" || method === "HEAD");
    let response = await base(input, { ...init, headers, ...(follow ? { redirect: "manual" as const } : {}) });
    for (let hop = 0; follow && hop < MAX_REDIRECTS && response.status >= 300 && response.status < 400; hop++) {
      const location = response.headers.get("location");
      if (!location) break;
      const next = new URL(location, url);
      const nextHeaders = new Headers(headers);
      for (const name of ["signature", "signature-input", "signature-agent"]) nextHeaders.delete(name);
      if (next.origin !== url.origin) for (const name of ["authorization", "cookie"]) nextHeaders.delete(name);
      url = next;
      for (const [name, value] of Object.entries((await signatureFor(url, method)) ?? {})) nextHeaders.set(name, value);
      response = await base(url, { method, headers: nextHeaders, redirect: "manual", ...(init?.signal ? { signal: init.signal } : {}) });
    }
    return response;
  };
}
