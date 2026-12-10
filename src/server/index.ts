/**
 * The dev server.
 *
 * One process gives an app three faces: a browser UI to try it in, a REST API
 * to call it from, and an MCP endpoint to plug it into anything that speaks the
 * protocol. Editing a file rebuilds the app and refreshes the open tab.
 */

import { CLOUDEVENTS_BATCH, CLOUDEVENTS_JSON, readCloudEvents } from "../events.js";
import type { Attachment } from "../harness/types.js";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { watch, type FSWatcher } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { App, type AppOptions } from "../app.js";
import { KEY_DIRECTORY_PATH, KEY_DIRECTORY_TYPE, keyDirectory } from "../botauth.js";
import { safeMessage } from "../redact.js";
import { followRun, followWork, openChannel } from "./events.js";
import { newRunId, type ApprovalDecision } from "../workflow/run.js";
import { handleMcp, type Caller } from "./mcp.js";
import { handleView } from "./mcp-apps.js";
import {
  A2A_LEGACY_VERSION,
  A2A_MEDIA_TYPE,
  A2A_VERSION,
  AGENT_CARD_PATH,
  agentCard,
  handleA2A,
  restA2A,
  streamA2A,
  streamsA2A,
  tasksOf,
  type A2AOptions,
} from "./a2a.js";
import { cardSignerFor, signAgentCard } from "./a2a-card.js";
import { RESPONSES_PATH, handleResponses, type ResponsesOptions } from "./responses.js";
import { a2uiTurn, surfaceTool, SURFACE_TOOL, type A2uiMessage } from "./a2ui.js";
import { ask } from "./ask.js";
import { ASYNCAPI_PATH, asyncApi } from "./asyncapi.js";
import { AguiStream, answerInterrupts, modesFrom } from "./agui.js";
import {
  AI_CATALOG_PATH,
  LLMS_TXT_PATH,
  MCP_SERVER_CARD_PATH,
  aiCatalog,
  llmsTxt,
  jsonLd,
  mcpServerCard,
  robotsTxt,
} from "./discovery.js";
import { chat, dashboard, notFound, tracesPage, workflowPage } from "./ui.js";
import { TraceLog } from "./traces.js";
import { currentPlatformPath, DEPRECATED, handlePlatform, PLATFORM_PREFIX } from "../cloud/routes.js";
import { platformOf } from "../cloud/platform.js";
import { InstanceHost } from "../cloud/instance-routes.js";
import { resumeInterrupted } from "../cloud/resume.js";
import { followSchedules } from "../cloud/schedules.js";
import { parseTraceparent } from "../harness/trace.js";
import { checkOf } from "../harness/selves.js";

/**
 * A gate's answer, read off whatever carried it — or why it is not one.
 *
 * Approval is an explicit act: `approved` must be literally true or false. Defaulting
 * an empty body to "approved" would let any caller that can reach the endpoint wave the
 * gate through by accident. One reader for every surface, so no surface is laxer.
 */
function decisionIn(body: Record<string, unknown>, channel: string): ApprovalDecision | string {
  if (body.approved !== true && body.approved !== false) return "approved must be true or false";
  return {
    approved: body.approved,
    note: typeof body.note === "string" ? body.note : undefined,
    approver: typeof body.approver === "string" ? body.approver : undefined,
    signature: typeof body.signature === "string" ? body.signature : undefined,
    at: typeof body.at === "number" ? body.at : undefined,
    channel,
  };
}

/** One header, however the runtime chose to hand it over. */
function headerOf(req: IncomingMessage, name: string): string | undefined {
  const value = req.headers[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * The URL a machine on the other side would use to reach this app.
 *
 * Taken from the `Host` header rather than assembled from the bind address, because what
 * a discovery document must contain is where the CALLER can reach us — behind a proxy
 * those are different, and a document naming an unreachable address is worse than none.
 */
function publicUrl(req: IncomingMessage, port: number): string {
  const forwarded = req.headers["x-forwarded-proto"];
  const scheme = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim() ?? "http";
  return `${scheme}://${req.headers.host ?? `127.0.0.1:${port}`}`;
}

export interface ServeOptions extends AppOptions {
  port?: number;
  /**
   * Interface to bind. Defaults to loopback — a dev server is for the machine
   * it runs on, and binding every interface publishes an app to the network by
   * accident.
   */
  host?: string;
  /** Extra origins the browser may call from. Loopback is always allowed. */
  origins?: string[];
  /**
   * The bearer token `/api/*` and `/mcp` require.
   *
   * Left out, one is minted per start and printed by `banner()` for the operator
   * to copy. Set it to share a token with something that has to survive a
   * restart. Set it to `false` only when the app genuinely has no control
   * surface worth protecting — and that is refused on a non-loopback bind,
   * because the combination of "reachable from the network" and "no credential"
   * is the single misconfiguration that turns every other weakness into a remote
   * compromise.
   */
  token?: string | false;
  /**
   * Host header values to answer to, on top of loopback and the configured
   * origins. Anything else is refused; see `hostAllowed`.
   */
  hosts?: string[];
  /**
   * How the A2A endpoint behaves where an operator has a say: how push notifications
   * are delivered, and which webhook hosts are allowed past the private-address rule.
   */
  a2a?: A2AOptions;
  /** How `POST /v1/responses` behaves: how long a turn waits for a client tool's result. */
  responses?: Pick<ResponsesOptions, "toolWaitMs">;
  /** Rebuild the app when a project file changes. Defaults to true. */
  watch?: boolean;
  onReload?: (app: App, error?: Error) => void;
}

/** Loopback by every spelling a URL or a Host header can use. */
const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]", "::1", "0:0:0:0:0:0:0:1"]);

function isLoopback(hostname: string): boolean {
  const bare = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return LOOPBACK.has(bare) || bare.startsWith("127.");
}

/** The hostname of a URL-ish string, or undefined if it is not one. */
function safeHostname(value: string): string | undefined {
  try {
    return new URL(value).hostname;
  } catch {
    return undefined;
  }
}

/**
 * What a stranger is told when something inside the app threw.
 *
 * Deliberately says nothing. The message that reached here was written for a
 * developer reading a log and routinely quotes the thing that failed — a
 * provider's response body, a connection string, an absolute path. None of that
 * is owed to whoever made the request.
 */
const OPAQUE = "the app failed to handle this request; the detail is in the server log";

/** Compare without leaking how much of the token was right. */
function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

const IGNORED = /(^|[/\\])(\.git|node_modules|\.praecise|dist)([/\\]|$)/;
const WATCHED = /\.(ts|tsx|js|mjs|md|txt|json)$/;

export interface DevServer {
  readonly port: number;
  readonly url: string;
  /** The bearer token `/api/*` and `/mcp` require, or undefined if serving open. */
  readonly token?: string;
  /** What to print on start: the address, and the credential to reach it with. */
  banner(): string;
  app(): App;
  close(): Promise<void>;
}

export async function serve(options: ServeOptions = {}): Promise<DevServer> {
  const host = options.host ?? "127.0.0.1";

  /**
   * The one refusal that is worth failing a start over.
   *
   * Every other finding in this file is a weakness reachable only by something
   * already on the machine. Bound to an interface the network can see, with no
   * credential, they all become reachable by anyone who can route a packet here
   * — approve any run, call any destructive function, read every prompt and
   * every output. A framework cannot know whose network it was started on, so it
   * refuses loudly rather than succeeding quietly.
   */
  if (options.token === false && !isLoopback(host)) {
    throw new Error(
      `serve({ host: ${JSON.stringify(host)}, token: false }) would publish this app's control plane to the network with no credential on it: ` +
        `anyone who can reach ${host} could approve any waiting run, call any function including destructive ones, and read every prompt, input and output the app has produced. ` +
        `Either leave \`token\` out — one is minted per start and printed for you — or set an explicit \`token\`. ` +
        `\`token: false\` is only ever allowed on a loopback bind.`,
    );
  }

  /**
   * Minted per start unless the caller brought one. 256 bits from `node:crypto`:
   * the token is the only thing between a stranger and the control plane, so it
   * is generated the way a credential is generated and never derived from
   * anything the app already publishes.
   */
  const token = options.token === false ? undefined : (options.token ?? randomBytes(32).toString("base64url"));

  // The dev server installs its own collector, so spans are visible without anyone
  // configuring a backend first. A deployment passes its own `tracer` and this is never
  // constructed. Bounded, because a dev server that runs for a week must not grow for one.
  const traces = new TraceLog();
  let app = await App.load({ tracer: traces.tracer, ...options });
  // Agents that name a time to read their record back have it read while this serves.
  app.tend();
  // Waits that ran out while nothing was running are ended now, and a timer is set
  // for the next. Behind the start, and never able to stop it.
  void app.expire().catch(() => undefined);
  const requested = options.port ?? app.config.port ?? 3000;
  /** Set once listening — `port: 0` means the OS picks, and callers need to know which. */
  let port = requested;

  /** Open live-reload streams; each is nudged after a successful rebuild. */
  const listeners = new Set<ServerResponse>();
  /** Open MCP subscriptions. Each is a held response, ended when the server stops. */
  const subscriptions = new Set<AbortController>();

  const server = createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      // The caller is told that it failed and nothing about how. An exception
      // from inside the app carries whatever the thing that threw felt like
      // saying — a provider's 401 body, a DSN, a path — and none of that is the
      // stranger's to read. It goes to stderr, where the operator is.
      console.error(`praecise: ${req.method} ${req.url ?? "/"} failed:`, err);
      if (!res.headersSent) send(res, 500, "application/json", JSON.stringify({ error: OPAQUE }));
      else res.end();
    });
  });

  /**
   * A request with no `Origin` is not from a browser and is left alone. One
   * that has an Origin is only trusted if it came from this machine, or from
   * somewhere the author named.
   */
  function originAllowed(req: IncomingMessage): boolean {
    const origin = req.headers.origin;
    if (typeof origin !== "string" || !origin) return true;
    if (options.origins?.includes(origin)) return true;
    try {
      return isLoopback(new URL(origin).hostname);
    } catch {
      return false;
    }
  }

  /**
   * Which `Host` this server answers to.
   *
   * Without this, a name the attacker controls resolves to a public address long
   * enough for a browser to load their page, then re-resolves to 127.0.0.1 — and
   * every request the page makes afterwards is same-origin by the browser's own
   * reckoning. No Origin check fires, because the origin genuinely IS the
   * attacker's page, and the whole control plane is readable. The only place to
   * catch that is the Host header, which still says what the browser dialled.
   *
   * Everything is refused but loopback, whatever the caller configured as an
   * origin, and whatever it named in `hosts`.
   */
  function hostAllowed(req: IncomingMessage): boolean {
    const header = req.headers.host;
    if (typeof header !== "string" || !header) return false;
    if (options.hosts?.includes(header)) return true;

    let hostname: string;
    try {
      hostname = new URL(`http://${header}`).hostname;
    } catch {
      return false;
    }
    if (isLoopback(hostname)) return true;
    if (options.hosts?.includes(hostname)) return true;
    // A host the caller already trusts as an origin is a host it meant to serve.
    if (options.origins?.some((allowed) => safeHostname(allowed) === hostname)) return true;
    // Bound to a specific interface on purpose ⇒ that address is a legitimate name.
    return host !== "0.0.0.0" && host !== "::" && safeHostname(`http://${host}`) === hostname;
  }

  /**
   * The credential, or the reason there is none.
   *
   * Two ways to present it. `Authorization: Bearer` is the one to use. `?token=`
   * exists because `EventSource` cannot set a header and the run stream is meant
   * to be readable from a browser — it is second-best on purpose, since a query
   * string lands in proxy logs and browser history in a way a header does not.
   */
  function authorised(req: IncomingMessage, url: URL): boolean {
    if (!token) return true;
    const header = req.headers.authorization;
    if (typeof header === "string") {
      const match = /^Bearer\s+(.+)$/i.exec(header.trim());
      if (match && sameToken(match[1]!, token)) return true;
    }
    const query = url.searchParams.get("token");
    return Boolean(query && sameToken(query, token));
  }

  /**
   * A body a browser could not have sent by accident.
   *
   * A cross-origin `fetch` with `text/plain` is a CORS *simple* request: no
   * preflight, so no chance to refuse it, and the body arrives anyway. Insisting
   * on `application/json` is what makes a preflight compulsory, and the preflight
   * is where the Origin check gets to speak. It is one header and it is the
   * difference between a visited web page being able to drive this and not.
   */
  function jsonBody(req: IncomingMessage, also?: string): boolean {
    const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
    return type === "application/json" || (also !== undefined && type === also);
  }

  /**
   * Whether the caller can read the work as it happens.
   *
   * This is asked for in the ordinary way, by saying what you can read, so the
   * streaming and the plain form of a request are one endpoint rather than two
   * that have to be kept saying the same thing.
   */
  function wantsEvents(req: IncomingMessage): boolean {
    return String(req.headers.accept ?? "").includes("text/event-stream");
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // Checked first, on everything, including the pages: the whole point of a
    // rebinding attack is to make the pages same-origin, and a page this server
    // hands out carries the token that reaches the rest of it.
    if (!hostAllowed(req)) {
      return send(
        res,
        403,
        "text/plain",
        `this server answers to loopback only; "${String(req.headers.host ?? "")}" is not a name it was told to serve. ` +
          `Add it to serve({ hosts: [...] }) if it should be.`,
      );
    }

    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);
    const path = url.pathname;
    const method = req.method ?? "GET";

    if (path === "/_dev/reload") {
      res.writeHead(200, {
        "content-type": "text/event-stream",
        "cache-control": "no-cache",
        connection: "keep-alive",
      });
      res.write(": connected\n\n");
      listeners.add(res);
      req.on("close", () => listeners.delete(res));
      return;
    }

    if (path === "/mcp") {
      // A page in a browser can post here across origins. Without this check a
      // visited website could drive a dev server bound on the machine, so an
      // Origin we did not expect is refused before the body is even read.
      if (!originAllowed(req)) return send(res, 403, "text/plain", "origin not allowed");
      if (method !== "POST") return send(res, 405, "text/plain", "POST only");
      if (!authorised(req, url)) return unauthorised(res);
      if (!jsonBody(req)) return unsupportedType(res);
      const body = await readJson(req);
      // `identified` says a credential was checked, and now one has been: the
      // bearer token was presented above. It was previously hardcoded true on
      // the reasoning that only this machine could reach the port, which made
      // the `gated` access tier mean nothing at all. What a caller may see it
      // still narrows for itself — asking for less is always granted.
      const groups = url.searchParams.get("groups");
      // The headers go with the body, because this revision requires the two to AGREE and
      // only the handler has parsed the body to compare against. Validating in the
      // transport would mean parsing the body twice; not validating at all would leave a
      // proxy routing on one value while the app executes another.
      const caller: Caller = {
        identified: Boolean(token),
        groups: groups ? groups.split(",").map((name) => name.trim()) : undefined,
        readOnly: url.searchParams.has("read"),
        headers: Object.fromEntries(
          Object.entries(req.headers).map(([name, value]) => [
            name,
            Array.isArray(value) ? (value[0] ?? "") : (value ?? ""),
          ]),
        ),
      };

      // A subscription is the one request whose response stays open: the server says
      // what it will send, then sends it as it happens, and the reply that ends the
      // stream comes last. The stream is opened only once there is something to put on
      // it, so a subscription refused outright is still answered as a plain refusal.
      if ((body as { method?: unknown } | null)?.method === "subscriptions/listen") {
        const ending = new AbortController();
        subscriptions.add(ending);
        res.on("close", () => {
          ending.abort();
          subscriptions.delete(ending);
        });
        let streaming = false;
        const frame = (message: unknown): void => {
          if (res.writableEnded || res.destroyed) return;
          if (!streaming) {
            streaming = true;
            res.writeHead(200, {
              "content-type": "text/event-stream",
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
            });
          }
          res.write(`event: message\ndata: ${JSON.stringify(message)}\n\n`);
        };
        // A stream nothing is said on for a minute looks dead to a proxy, and a task can
        // wait at a gate for a day. A comment line is not a message and keeps it open.
        const beat = setInterval(() => {
          if (streaming && !res.writableEnded && !res.destroyed) res.write(": waiting\n\n");
        }, 25_000);
        beat.unref();
        const reply = await handleMcp(app, body, caller, { send: frame, signal: ending.signal }).finally(() => clearInterval(beat));
        if (streaming) {
          if (reply !== undefined) frame(reply);
          res.end();
          return;
        }
        if (reply === undefined) return send(res, 202, "text/plain", "");
        const refused = (reply as { error?: { code?: number } }).error?.code;
        const status = refused !== undefined && [-32020, -32021, -32022, -32602].includes(refused) ? 400 : 200;
        return send(res, status, "application/json", JSON.stringify(reply));
      }

      const reply = await handleMcp(app, body, caller);
      if (reply === undefined) return send(res, 202, "text/plain", "");
      // A refusal this revision defines is a 400, not a 200 carrying an error. An
      // intermediary that never parses the body still has to be able to tell a served
      // request from a refused one.
      const refused = (reply as { error?: { code?: number } }).error?.code;
      const status = refused !== undefined && [-32020, -32021, -32022, -32602].includes(refused) ? 400 : 200;
      return send(res, status, "application/json", JSON.stringify(reply));
    }

    // ── Being discovered, and being asked ────────────────────────────────
    //
    // All three are unauthenticated on purpose and all three are FILTERED by what an
    // anonymous caller could actually reach. Discovery gated behind the credential it
    // describes is a loop nobody can enter; discovery that lists what it will then refuse
    // is a disclosure. Filtering is the only answer that is both.
    if (path === MCP_SERVER_CARD_PATH) {
      // Unauthenticated like the agent card, and for the same reason. Nothing on it
      // depends on the caller, so one copy serves everybody.
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      return sendTagged(req, res, "application/json", JSON.stringify(mcpServerCard(app, publicUrl(req, port)), null, 2));
    }

    if (path === AI_CATALOG_PATH) {
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      return sendTagged(req, res, "application/json", JSON.stringify(aiCatalog(app, publicUrl(req, port)), null, 2));
    }

    // Only when the app signs its requests: a verifier comes here for the public half
    // of the key, so it is open to everyone and holds nothing private.
    if (path === KEY_DIRECTORY_PATH && options.botAuth) {
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      return sendTagged(req, res, KEY_DIRECTORY_TYPE, JSON.stringify(keyDirectory([options.botAuth.privateKey])));
    }

    if (path === LLMS_TXT_PATH) {
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      const seen: Caller = { identified: authorised(req, url) && Boolean(token) };
      return send(res, 200, "text/markdown; charset=utf-8", llmsTxt(app, seen, publicUrl(req, port)));
    }

    if (path === ASYNCAPI_PATH) {
      // The events the app receives and sends. Filtered like the others: a workflow
      // this caller could not reach does not have its events listed for them.
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      const seen: Caller = { identified: authorised(req, url) && Boolean(token) };
      return send(res, 200, "application/json", JSON.stringify(asyncApi(app, seen, publicUrl(req, port)), null, 2));
    }

    if (path === "/robots.txt") {
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      return send(res, 200, "text/plain; charset=utf-8", robotsTxt(publicUrl(req, port)));
    }

    if (path === "/.well-known/ai-plugin.json" || path === "/ai.json") {
      // The JSON-LD description, at the two paths machines actually probe for one.
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      const seen: Caller = { identified: authorised(req, url) && Boolean(token) };
      return send(res, 200, "application/json", JSON.stringify(jsonLd(app, seen, publicUrl(req, port)), null, 2));
    }

    if (path === "/ask") {
      if (!originAllowed(req)) return send(res, 403, "text/plain", "origin not allowed");
      // GET so a link is enough to ask, POST so a long question is not a URL problem.
      if (method !== "GET" && method !== "POST") return send(res, 405, "text/plain", "GET or POST");
      const asked =
        method === "GET"
          ? Object.fromEntries(url.searchParams)
          : ((await readJson(req)) as Record<string, unknown>);

      const answered = await ask(
        app,
        asked,
        { identified: authorised(req, url) && Boolean(token), readOnly: url.searchParams.has("read") },
        app.project.config.ask ?? {},
      );
      return send(res, 200, "application/json", JSON.stringify(answered, null, 2));
    }

    // ── A2A ──────────────────────────────────────────────────────────────
    //
    // The card is served UNAUTHENTICATED and the endpoint is not. That asymmetry is the
    // protocol's, not a lapse: discovery is how a peer learns what credential to present,
    // so gating the card behind the credential it describes is a loop nobody can enter.
    // What the card lists is still filtered — an anonymous reader sees only the ungated
    // skills, which is exactly what an anonymous caller could run.
    if (path === AGENT_CARD_PATH) {
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      const identified = authorised(req, url) && Boolean(token);
      // A 0.3 client that says it is one is given the card it can read. Everyone else,
      // including a client that says nothing, is given the current one: a card is fetched
      // before a client has anything to go on, so the header is usually absent, and the
      // 1.0 card lists the 0.3 interface for whoever needs it.
      const legacy = /^0\.3(\.\d+)?$/.test((headerOf(req, "a2a-version") ?? "").trim());
      const card = agentCard(app, { identified }, publicUrl(req, port), legacy ? A2A_LEGACY_VERSION : A2A_VERSION);
      // An app that signs its requests signs its card with the same key, so a peer that
      // holds the card can check who wrote it wherever it got it from. The 1.0 card
      // only: the canonical form a signature is over is defined for that shape.
      const body = JSON.stringify(
        options.botAuth && !legacy ? signAgentCard(card, cardSignerFor(options.botAuth)) : card,
        null,
        2,
      );
      // A card changes when the app does, which is rarely, and is fetched before every
      // conversation. The tag lets a client that has one ask whether it is still good
      // instead of downloading it again.
      const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
      const headers = {
        // What is listed depends on who is asking, so a copy made for a caller that
        // showed a credential is not one a shared cache may hand to anybody else.
        "cache-control": identified ? "private, max-age=300" : "public, max-age=300",
        etag,
        vary: "Authorization, A2A-Version",
      };
      const held = new Set(
        (headerOf(req, "if-none-match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, "")),
      );
      if (held.has(etag) || held.has("*")) {
        res.writeHead(304, headers).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json", ...headers });
      res.end(body);
      return;
    }

    if (path === "/a2a" || path.startsWith("/a2a/")) {
      // One address, two bindings. JSON-RPC is a POST to it; HTTP+JSON is a verb and a
      // path beneath it (`/a2a/message:send`, `/a2a/tasks/{id}`).
      const rest = path !== "/a2a";
      if (!originAllowed(req)) return send(res, 403, "text/plain", "origin not allowed");
      if (!rest && method !== "POST") return send(res, 405, "text/plain", "POST only");
      if (rest && method !== "GET" && method !== "POST" && method !== "DELETE") {
        return send(res, 405, "text/plain", "GET, POST or DELETE");
      }
      if (!authorised(req, url)) return unauthorised(res);
      // `application/a2a+json` is the type A2A 1.0 prefers and is taken as well. It does
      // not weaken the rule: like `application/json`, it is a type a browser cannot send
      // across origins without a preflight.
      if (method === "POST" && !jsonBody(req, A2A_MEDIA_TYPE)) return unsupportedType(res);
      const groups = url.searchParams.get("groups");
      const caller: Caller = {
        identified: Boolean(token),
        groups: groups ? groups.split(",").map((name) => name.trim()) : undefined,
        readOnly: url.searchParams.has("read"),
        // Where the request says which A2A version it speaks.
        headers: Object.fromEntries(
          Object.entries(req.headers).map(([name, value]) => [
            name,
            Array.isArray(value) ? (value[0] ?? "") : (value ?? ""),
          ]),
        ),
      };
      const body = method === "POST" ? await readJson(req, A2A_MEDIA_TYPE) : undefined;
      // Answered in the caller's own media type: a client that sent or accepts A2A's is
      // given it, and one that knows only JSON is not handed a type it may not parse.
      const type =
        `${headerOf(req, "content-type") ?? ""} ${headerOf(req, "accept") ?? ""}`.toLowerCase().includes(A2A_MEDIA_TYPE)
          ? A2A_MEDIA_TYPE
          : "application/json";
      // Made with the operator's options the first time this app is asked for it.
      const tasks = tasksOf(app, options.a2a);

      if (rest) {
        // The server's own query parameters are not the operation's.
        const query = new URLSearchParams(url.searchParams);
        for (const own of ["token", "groups", "read"]) query.delete(own);
        const answer = await restA2A(app, { method, path: path.slice("/a2a".length), query, body }, caller, tasks);
        if ("status" in answer) return send(res, answer.status, type, JSON.stringify(answer.body));

        // As below: the first frame says whether there is a stream to open at all.
        const first = await answer.stream.next();
        if (first.done) return send(res, 204, type, "");
        const refused = (first.value as { error?: { code?: number } }).error;
        if (refused !== undefined) {
          await answer.stream.return();
          return send(res, refused.code ?? 400, type, JSON.stringify(first.value));
        }
        const channel = openChannel(req, res);
        try {
          channel.send(first.value);
          for await (const frame of answer.stream) {
            if (channel.signal.aborted) break;
            channel.send(frame);
          }
        } finally {
          channel.close();
        }
        return;
      }

      if (!streamsA2A(body)) {
        const reply = await handleA2A(app, body, caller, tasks);
        if (reply === undefined) return send(res, 202, "text/plain", "");
        return send(res, 200, type, JSON.stringify(reply));
      }

      // The first frame decides how this is answered. A request refused before anything
      // began is an ordinary reply carrying the error; anything else opens a stream.
      const frames = streamA2A(app, body, caller, tasks);
      const first = await frames.next();
      if (first.done) return send(res, 202, "text/plain", "");
      if ((first.value as { error?: unknown }).error !== undefined) {
        await frames.return();
        return send(res, 200, type, JSON.stringify(first.value));
      }

      const channel = openChannel(req, res);
      try {
        channel.send(first.value);
        // The reader going away ends the stream and not the work: the task carries on,
        // and is subscribed to again or cancelled by id.
        for await (const frame of frames) {
          if (channel.signal.aborted) break;
          channel.send(frame);
        }
      } finally {
        channel.close();
      }
      return;
    }

    // ── The Responses API ────────────────────────────────────────────────
    //
    // The same control surface as /api, reached in the shape a Responses client
    // speaks: same origin check, same credential, same insistence on a JSON body. What
    // differs is how a refusal is worded, because a client of that API reads errors in
    // that API's envelope.
    if (path === RESPONSES_PATH) {
      const refuse = (status: number, type: string, message: string, code: string | null = null): void =>
        send(res, status, "application/json", JSON.stringify({ error: { message, type, param: null, code } }));
      if (!originAllowed(req)) return refuse(403, "invalid_request_error", "origin not allowed");
      if (method !== "POST") return refuse(405, "invalid_request_error", "POST only");
      if (!authorised(req, url)) {
        res.setHeader("www-authenticate", 'Bearer realm="praecise"');
        return refuse(401, "invalid_request_error", "this endpoint needs the server's bearer token, as `Authorization: Bearer <token>`", "invalid_api_key");
      }
      if (!jsonBody(req)) return refuse(415, "invalid_request_error", "request bodies must be sent as `Content-Type: application/json`");
      let body: unknown;
      try {
        body = await readJson(req);
      } catch (err) {
        return refuse(400, "invalid_request_error", (err as Error).message);
      }
      const leaving = new AbortController();
      req.on("close", () => leaving.abort());
      const answer = await handleResponses(app, body, {
        person: headerOf(req, "praecise-person"),
        signal: leaving.signal,
        ...options.responses,
      });
      if ("status" in answer) return send(res, answer.status, "application/json", JSON.stringify(answer.body));

      // Named events: the specification requires the SSE `event:` field to match the
      // `type` in the body.
      const channel = openChannel(req, res, { named: true });
      try {
        for await (const event of answer.stream) channel.send(event);
      } finally {
        channel.close();
      }
      return;
    }

    if (path === "/favicon.ico") {
      res.writeHead(204).end();
      return;
    }

    // Praecise Cloud's own calls: each signed with the project's secret, so no bearer token
    // is asked for. Without PRAECISE_PLATFORM_SECRET every one of them is a 404.
    if (path.startsWith(PLATFORM_PREFIX)) {
      // The first release's /platform/v1/ answers the same, marked deprecated, and each call is
      // logged so the callers still on it can be found.
      const now = currentPlatformPath(path);
      if (now) {
        res.setHeader("deprecation", DEPRECATED);
        res.setHeader("link", `<${now}>; rel="successor-version"`);
        console.warn(`old /v1 path: ${method} ${path} (now ${now})`);
      }
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        size += (chunk as Buffer).length;
        if (size > 65536) return send(res, 413, "application/json", JSON.stringify({ error: "too large" }));
        chunks.push(chunk as Buffer);
      }
      const reply = await handlePlatform(app, platform.secret, { method, path, headers: req.headers, body: Buffer.concat(chunks).toString("utf8") }, { traces: () => traces.all() });
      return send(res, reply.status, "application/json", JSON.stringify(reply.body));
    }

    if (path === "/traces") {
      if (method !== "GET") return send(res, 405, "text/plain", "GET only");
      if (!authorised(req, url)) return unauthorised(res);
      return send(res, 200, "text/html", tracesPage(app, traces.all()));
    }

    if (path === "/api/traces") {
      if (!authorised(req, url)) return unauthorised(res);
      if (method === "DELETE") {
        traces.clear();
        return send(res, 200, "application/json", JSON.stringify({ cleared: true }));
      }
      return send(res, 200, "application/json", JSON.stringify(traces.all(), null, 2));
    }

    if (path === "/health") {
      return send(
        res,
        200,
        "application/json",
        JSON.stringify({
          name: app.name,
          agents: app.agentNames,
          workflows: app.workflowNames,
          functions: Object.keys(app.project.functions),
          prompts: Object.keys(app.project.prompts),
          resources: Object.keys(app.project.resources),
          problems: app.problems,
        }),
      );
    }

    // A function that declared `http: "POST /webhook"` is reachable there, so
    // the same code can serve a model and an ordinary HTTP client. It runs the
    // author's own code with the caller's arguments, which makes it as much a
    // control surface as /api — same origin check, same credential, same
    // insistence on a content type a browser cannot forge.
    // Where a plugin takes deliveries from outside. No credential of this server's is
    // asked for: the sender is a platform that cannot hold one, and the plugin's handler
    // is what decides whether the delivery is genuine.
    const delivery = deliveryFor(path);
    if (delivery) {
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of req) {
          size += (chunk as Buffer).length;
          if (size > 4_000_000) return send(res, 413, "text/plain", "delivery too large");
          chunks.push(chunk as Buffer);
        }
        const headers = new Headers();
        for (const [name, value] of Object.entries(req.headers)) {
          if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
        }
        const request = new Request(`http://${req.headers.host ?? "localhost"}${req.url ?? path}`, {
          method,
          headers,
          ...(method === "GET" || method === "HEAD" ? {} : { body: Buffer.concat(chunks) }),
        });
        const answer = await delivery(request, app.publishing);
        return send(res, answer.status, answer.headers.get("content-type") ?? "text/plain", await answer.text());
      } catch (err) {
        console.error(`praecise: ${method} ${path} failed:`, err);
        return send(res, 500, "application/json", JSON.stringify({ error: OPAQUE }));
      }
    }

    const route = routeFor(method, path);
    if (route) {
      if (!originAllowed(req)) return send(res, 403, "text/plain", "origin not allowed");
      if (!authorised(req, url)) return unauthorised(res);
      if (method !== "GET" && !jsonBody(req)) return unsupportedType(res);
      const body = method === "GET" ? Object.fromEntries(url.searchParams) : await readJson(req);
      try {
        const value = await route.run((body ?? {}) as Record<string, unknown>);
        return send(res, 200, "application/json", JSON.stringify(value ?? null));
      } catch (err) {
        console.error(`praecise: ${method} ${path} failed:`, err);
        return send(res, 500, "application/json", JSON.stringify({ error: OPAQUE }));
      }
    }

    if (path.startsWith("/api/")) {
      // Every /api path, read or write, and before the route is even matched.
      // Reading is not the harmless half here: the run listing carries inputs,
      // prompts, outputs and the approvals ledger of everything the app has done.
      if (!originAllowed(req)) return send(res, 403, "text/plain", "origin not allowed");
      if (!authorised(req, url)) return unauthorised(res);
      return api(req, res, url, method);
    }

    if (method !== "GET") return send(res, 405, "text/plain", "GET only");

    // The pages are served without the token, and carry it into their own
    // scripts so the dashboard still works. They are a UI for the person at the
    // machine, reachable only under an allowed Host — which is what stops a
    // rebound page from fetching one and reading the credential out of it.
    if (path === "/") return send(res, 200, "text/html", dashboard(app, port, token));

    if (path.startsWith("/w/")) {
      const name = decodeURIComponent(path.slice(3));
      if (!app.project.workflows[name]) {
        return send(res, 404, "text/html", notFound(app, `no workflow named "${name}"`));
      }
      return send(res, 200, "text/html", workflowPage(app, name, token));
    }

    const name = decodeURIComponent(path.slice(1));
    if (app.plans[name]) return send(res, 200, "text/html", chat(app, name, token));
    return send(res, 404, "text/html", notFound(app, `no agent named "${name}"`));
  }

  /**
   * Refused for the content type, which is a CSRF refusal wearing a 415.
   *
   * Said in full rather than as a bare status, because the author who hits this
   * from `curl` needs to know it is a rule and not a bug.
   */
  function unsupportedType(res: ServerResponse): void {
    send(
      res,
      415,
      "application/json",
      JSON.stringify({
        error:
          "every POST here needs `Content-Type: application/json`. It is required because a cross-origin request a browser can make WITHOUT that header never triggers a preflight, and the preflight is the only place an unwanted origin can be turned away.",
      }),
    );
  }

  /** Refused for want of a credential, saying how to present one and nothing else. */
  function unauthorised(res: ServerResponse): void {
    res.writeHead(401, {
      "content-type": "application/json",
      "cache-control": "no-store",
      "www-authenticate": 'Bearer realm="praecise"',
    });
    res.end(
      JSON.stringify({
        error:
          "this endpoint needs the server's bearer token. It was printed when the server started: send it as `Authorization: Bearer <token>`, or as `?token=<token>` where a header cannot be set.",
      }),
    );
  }

  /** The plugin handler that takes deliveries at this path, if any. */
  function deliveryFor(path: string) {
    for (const plugin of app.config.plugins ?? []) {
      const handler = plugin?.deliveries?.[path];
      if (handler) return handler;
    }
    return undefined;
  }

  /** The function claiming this method and path, if any. */
  function routeFor(method: string, path: string) {
    for (const spec of Object.values(app.project.functions)) {
      if (!spec.http) continue;
      const parts = spec.http.trim().split(/\s+/);
      const declared = parts.length > 1 ? parts[0]!.toUpperCase() : "POST";
      const at = parts[parts.length - 1]!;
      if (declared === method && at === path) return spec;
    }
    return undefined;
  }

  async function api(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    method: string,
  ): Promise<void> {
    const path = url.pathname;
    const json = (status: number, value: unknown) =>
      send(res, status, "application/json", JSON.stringify(value));

    if (path === "/api/runs" && method === "GET") return json(200, await app.runs.list());

    // An instance is one agent or conversation with an address, its own state, and a sleep
    // when idle: /api/instances/<agent>/<id>, then nothing (POST a call, GET its state),
    // /events (the state as it changes), /alarm, or /page/* (tools in the visitor's page).
    if (path.startsWith("/api/instances/")) {
      const parts = path.slice("/api/instances/".length).split("/").map(decodeURIComponent);
      const verbs = new Set(["events", "alarm", "page"]);
      const at = parts.findIndex((p, i) => i >= 2 && verbs.has(p));
      const idParts = at === -1 ? parts : parts.slice(0, at);
      const verb = at === -1 ? "" : parts.slice(at).join("/");
      const agent = idParts[0];
      if (idParts.length < 2 || agent === undefined || !(agent in app.project.agents)) return json(404, { error: "no such agent instance" });
      const id = idParts.join("/");
      hosted ??= new InstanceHost(app);
      try {
        if (verb === "" && method === "GET") return json(200, (await hosted.instances.peek(id)) ?? { id, version: 0, state: { turns: 0 } });
        if (verb === "" && method === "POST") {
          const body = (await readJson(req)) as Record<string, unknown>;
          return json(200, await hosted.instances.call(id, body));
        }
        if (verb === "events" && method === "GET") {
          const channel = openChannel(req, res);
          const stop = await hosted.instances.subscribe(id, (frame) => channel.send(frame));
          try { await new Promise<void>((done) => channel.signal.addEventListener("abort", () => done(), { once: true })); } finally { stop(); channel.close(); }
          return;
        }
        if (verb === "alarm" && method === "POST") {
          const body = (await readJson(req)) as { at?: unknown };
          const when = typeof body.at === "string" ? Date.parse(body.at) : Number(body.at);
          if (!Number.isFinite(when)) return json(400, { error: "at must be a time" });
          await hosted.instances.alarm(id, when);
          return json(200, { id, at: when });
        }
        if (verb === "page/offer" && method === "POST") { hosted.page.offer(id, ((await readJson(req)) as { tools?: never[] }).tools ?? []); return json(200, { offered: true }); }
        if (verb === "page/consent" && method === "POST") return json(200, { allowed: hosted.page.consent(id, ((await readJson(req)) as { allowed?: string[] }).allowed ?? []) });
        if (verb === "page/next" && method === "GET") return json(200, await hosted.page.next(id));
        if (verb === "page/answer" && method === "POST") {
          const b = (await readJson(req)) as { id?: string; result?: unknown; error?: string };
          return json(hosted.page.answer(id, String(b.id), b) ? 200 : 404, { answered: true });
        }
      } catch (err) {
        return json(400, { error: safeMessage(err, `${method} ${path}`) });
      }
      return json(404, { error: `no such endpoint: ${path}` });
    }

    if (path === "/api/threads" && method === "GET") {
      return json(200, await app.threads.list(url.searchParams.get("agent") ?? undefined));
    }

    if (path.startsWith("/api/threads/")) {
      const id = decodeURIComponent(path.slice("/api/threads/".length));
      if (method === "GET") {
        const thread = await app.threads.load(id);
        return thread ? json(200, thread) : json(404, { error: `no conversation named "${id}"` });
      }
      if (method === "DELETE") {
        return json(200, { forgotten: await app.threads.forget(id) });
      }
      return json(405, { error: "GET or DELETE only" });
    }

    // Follow a run that is already going. Its record is append-only, so this is
    // reading from a cursor rather than being told anything twice.
    if (path.startsWith("/api/runs/") && path.endsWith("/events") && method === "GET") {
      const id = decodeURIComponent(path.slice("/api/runs/".length, -"/events".length));
      if (!(await app.runs.load(id))) return json(404, { error: `no run named "${id}"` });

      const channel = openChannel(req, res);
      try {
        for await (const event of followRun(app.runs, id, channel.signal)) channel.send(event);
      } finally {
        channel.close();
      }
      return;
    }

    if (path.startsWith("/api/resources/") && method === "GET") {
      const name = decodeURIComponent(path.slice("/api/resources/".length));
      const spec = app.project.resources[name];
      if (!spec) return json(404, { error: `no resource named "${name}"` });
      try {
        return send(res, 200, spec.mime ?? "text/plain", await spec.read());
      } catch (err) {
        console.error(`praecise: reading resource "${name}" failed:`, err);
        return json(500, { error: OPAQUE });
      }
    }

    if (method !== "POST") return json(405, { error: "POST only" });

    // An event from outside. Sent to a workflow by name, it continues the run of it
    // that is waiting for this event or starts one; sent to no workflow, it goes on
    // the app's bus, to whichever workflows subscribed and whichever runs are waiting.
    // It has media types of its own, and like `application/json` they are ones a
    // browser cannot send without a preflight.
    if (path === "/api/events" || path.startsWith("/api/events/")) {
      const sent = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
      const also = sent === CLOUDEVENTS_JSON || sent === CLOUDEVENTS_BATCH ? sent : undefined;
      if (!jsonBody(req, also)) return unsupportedType(res);
      const name = decodeURIComponent(path.slice("/api/events/".length));
      const events = readCloudEvents(req.headers, await readJson(req, also));
      if (typeof events === "string") return json(400, { error: events });
      try {
        const runs = [];
        for (const event of events) {
          if (name) runs.push(await app.deliver(name, event));
          else runs.push(...(await app.publish(event)));
        }
        // 202: the event was taken, and these are the runs it started or continued —
        // none, for an event on the bus that nobody subscribed to or was waiting for.
        // What a run came to is read from the run, which is where a sender can look.
        return json(202, { runs: runs.map((run) => ({ id: run.id, status: run.status })) });
      } catch (err) {
        return json(/no workflow|unknown workflow/i.test((err as Error).message) ? 404 : 400, { error: (err as Error).message });
      }
    }

    if (!jsonBody(req)) return unsupportedType(res);
    const body = (await readJson(req)) as Record<string, unknown>;

    try {
      if (path === "/api/selves/outcome") {
        // A verdict on an answer a self gave. The ticket is the one the answer
        // carried; where tickets are bound to people, the person must match.
        const ticket = typeof body.ticket === "string" ? body.ticket : "";
        if (!ticket) return json(400, { error: "ticket is required" });
        const signal = typeof body.signal === "number" ? body.signal : body.useful === true ? 1 : body.useful === false ? -1 : NaN;
        if (!Number.isFinite(signal)) return json(400, { error: "send signal (-1..1) or useful (true/false)" });
        const label = typeof body.label === "string" && body.label.trim() ? body.label.slice(0, 60) : signal > 0 ? "useful" : "not useful";
        const person = typeof body.person === "string" ? body.person : headerOf(req, "praecise-person");
        try {
          const check = checkOf(body.check);
          await app.rate(ticket, { signal, label, detail: typeof body.why === "string" ? body.why.slice(0, 600) : undefined, by: person, ...(check ? { check } : {}) }, person);
          return json(200, { ok: true });
        } catch (err) {
          return json(400, { error: (err as Error).message });
        }
      }

      if (path.startsWith("/api/ui/")) {
        // A message from an interactive view, forwarded by the front end that renders
        // it. The service is in the path because the front end knows which view it
        // rendered; the page inside the frame does not get to say.
        const service = decodeURIComponent(path.slice("/api/ui/".length));
        const reply = await handleView(app, service, body);
        return reply === undefined ? send(res, 202, "text/plain", "") : json(200, reply);
      }

      if (path.startsWith("/api/agents/")) {
        const name = decodeURIComponent(path.slice("/api/agents/".length));
        // A2UI: what the front end's renderer can draw this turn, and what a person did
        // on a surface it is showing. An action is input to the run as a typed sentence
        // is, so a turn may be an action and nothing else.
        const ui = a2uiTurn({
          capabilities: body.a2uiRendererCapabilities,
          dataModel: body.a2uiRendererDataModel,
          ...(body.a2ui !== undefined ? { events: body.a2ui } : {}),
        });
        const input = [typeof body.input === "string" ? body.input : "", ui.text].filter(Boolean).join("\n\n");
        if (!input) {
          return json(400, {
            error: ui.faults.length
              ? `input is required, and nothing in \`a2ui\` was a valid A2UI message: ${ui.faults[0]!.message}`
              : "input is required",
          });
        }
        if (!app.plans[name]) return json(404, { error: `no agent named "${name}"` });
        // Surfaces the agent sent, waiting to go out. Offered only where there is
        // somewhere to put them: the JSON reply, or an AG-UI stream.
        const surfaces: A2uiMessage[] = [];
        const drawable =
          ui.catalogs && (!wantsEvents(req) || url.searchParams.get("protocol") === "ag-ui") ? ui.catalogs : undefined;
        const asked = {
          ...(drawable
            ? { tools: [surfaceTool({ catalogs: drawable, emit: (messages) => void surfaces.push(...messages) })] }
            : {}),
          history: Array.isArray(body.history) ? (body.history as never) : undefined,
          thread: typeof body.thread === "string" ? body.thread : undefined,
          // A caller that arrived inside a trace stays inside it. Without this the work
          // done here becomes a separate trace and the two halves sit in a collector as
          // unrelated records of the same request.
          trace: parseTraceparent(headerOf(req, "traceparent")),
          // Who this is for, as the holder of the app's token vouches: it names a
          // per-person self and binds the answer's ticket to them.
          caller: { person: typeof body.person === "string" ? body.person : headerOf(req, "praecise-person") },
          surface: typeof body.surface === "string" ? body.surface : undefined,
          task: typeof body.task === "string" ? body.task : undefined,
          attachments: attachmentsIn(body.attachments),
        };

        // The same request either way. A caller that says it can read events as
        // they happen is given them; one that does not is given the answer, and
        // the two are the same answer.
        if (!wantsEvents(req)) {
          const answer = await app.ask(name, input, asked);
          // The surfaces go beside the answer, as the list of A2UI messages they are.
          return json(200, surfaces.length ? { ...answer, a2ui: surfaces } : answer);
        }

        // A caller that asks for AG-UI gets AG-UI. Anything that already renders agents
        // speaks that vocabulary, and praecise's own `Progress` union would otherwise
        // need a translator per consumer.
        const asAgui = url.searchParams.get("protocol") === "ag-ui";
        const modes = modesFrom(url.searchParams.get("stream"));

        const channel = openChannel(req, res, { named: asAgui });
        const stream = asAgui ? new AguiStream(`${name}-${Date.now().toString(36)}`, modes, asked.thread) : undefined;
        let failed: string | undefined;
        try {
          for (const opening of stream?.started() ?? []) channel.send(opening);
          for await (const event of app.watch(name, input, {
            ...asked,
            signal: channel.signal,
          })) {
            if (!stream) {
              channel.send(event);
              continue;
            }
            for (const translated of stream.take(event)) channel.send(translated);
            // A surface goes out after the call that sent it is reported as answered,
            // so the stream reads in the order things happened.
            if (event.kind === "tool result" && event.name === SURFACE_TOOL && surfaces.length) {
              for (const drawn of stream.surface(surfaces.splice(0))) channel.send(drawn);
            }
          }
        } catch (err) {
          failed = (err as Error).message;
          throw err;
        } finally {
          // Whatever happened, an open message is closed: a renderer left with an open
          // bubble and no closing event shows a spinner that never stops, which is the
          // most common way a correct stream looks broken.
          for (const closing of stream?.finish(failed ? "error" : "ok", failed) ?? []) {
            channel.send(closing);
          }
          channel.close();
        }
        return;
      }

      if (path.startsWith("/api/functions/")) {
        const name = decodeURIComponent(path.slice("/api/functions/".length));
        if (!app.project.functions[name]) return json(404, { error: `no function named "${name}"` });
        // Named as HTTP so a guard can refuse whoever can reach the port a tool
        // it would happily give a workflow step.
        return json(200, { result: (await app.callTool(name, body, { via: "http" })) ?? null });
      }

      if (path.startsWith("/api/workflows/")) {
        const name = decodeURIComponent(path.slice("/api/workflows/".length));
        const input = (body.input ?? body) as Record<string, unknown>;

        // A workflow run as an AG-UI stream. It ends when the run does or when the run
        // stops at a gate, and a gate is answered by the next request's `resume`.
        if (wantsEvents(req) && url.searchParams.get("protocol") === "ag-ui") {
          if (!app.project.workflows[name]) return json(404, { error: `no workflow named "${name}"` });
          let id = newRunId(name);
          let had = 0;
          let work = () => app.startWorkflow(name, input, { id });
          if (body.resume !== undefined) {
            const answered = await answerInterrupts(app.runs, name, body.resume);
            if (typeof answered === "string") return json(400, { error: answered });
            // Named for what it is, so an app can keep its gates off this surface as it
            // can off "http", and the ledger says where a decision came in.
            const decision = decisionIn(answered.answer, "ag-ui");
            if (typeof decision === "string") return json(400, { error: decision });
            id = answered.run.id;
            had = answered.run.events.length;
            work = () => app.resumeWorkflow(id, decision);
          }

          const channel = openChannel(req, res, { named: true });
          const stream = new AguiStream(
            typeof body.runId === "string" ? body.runId : id,
            modesFrom(url.searchParams.get("stream")),
            typeof body.threadId === "string" ? body.threadId : id,
          );
          try {
            for (const opening of stream.started()) channel.send(opening);
            // Not tied to `channel.signal`: a run is durable, and a watcher leaving is
            // not a reason to abandon work a gate may already have approved.
            for await (const event of followWork(app.runs, id, work(), had)) {
              const translated = event.kind === "settled" ? stream.settle(event.run) : stream.step(event);
              for (const out of translated) channel.send(out);
            }
          } catch (err) {
            // A refused approval lands here. The stream is already open, so it is said
            // in the stream; the run is still waiting and can be answered again.
            for (const closing of stream.finish("error", safeMessage(err, `${method} ${path}`))) channel.send(closing);
          } finally {
            channel.close();
          }
          return;
        }

        return json(200, await app.startWorkflow(name, input));
      }

      // Stop a run. Whoever holds the token may: it ends work, and approves nothing.
      if (path.startsWith("/api/runs/") && path.endsWith("/cancel")) {
        const id = decodeURIComponent(path.slice("/api/runs/".length, -"/cancel".length));
        if (!(await app.runs.load(id))) return json(404, { error: `no run named "${id}"` });
        return json(
          200,
          await app.cancelWorkflow(id, {
            ...(typeof body.reason === "string" ? { reason: body.reason } : {}),
            ...(typeof body.by === "string" ? { by: body.by } : {}),
          }),
        );
      }

      if (path.startsWith("/api/runs/")) {
        const id = decodeURIComponent(path.slice("/api/runs/".length));
        // Everything an agent's own tools can reach arrives here. Recorded on
        // the ledger so a run that approved itself is legible afterwards, and
        // refused outright by an app that has told the runner its gates answer
        // to some other channel.
        const decision = decisionIn(body, "http");
        if (typeof decision === "string") return json(400, { error: decision });
        return json(200, await app.resumeWorkflow(id, decision));
      }
    } catch (err) {
      // These are the framework's own refusals — an unknown agent, a gate that
      // needs a distinct approver, a signature that did not verify — and the
      // caller has to be able to read them or the boundary is unusable. They go
      // out redacted, and an error that quoted an upstream body goes out as the
      // fact that the upstream refused and nothing it said.
      return json(400, { error: safeMessage(err, `${method} ${path}`) });
    }

    return json(404, { error: `no such endpoint: ${path}` });
  }

  const platform = platformOf();
  let hosted: InstanceHost | undefined;
  await new Promise<void>((ready) => server.listen(requested, host, ready));
  const bound = server.address();
  if (bound && typeof bound === "object") port = bound.port;

  const watcher = options.watch === false ? undefined : startWatch();

  // On Praecise Cloud, work a previous release left running is continued here, and the
  // platform's clock fires the schedules. Anywhere else the app's own clock does.
  const clocks = new AbortController();
  if (platform.cloud) void resumeInterrupted(app).catch(() => undefined);
  else void followSchedules(app, clocks.signal).catch(() => undefined);

  function startWatch(): FSWatcher | undefined {
    let timer: NodeJS.Timeout | undefined;
    try {
      return watch(app.root, { recursive: true }, (_event, file) => {
        if (!file || IGNORED.test(file) || !WATCHED.test(file)) return;
        clearTimeout(timer);
        timer = setTimeout(reload, 120);
      });
    } catch {
      // Recursive watch is unavailable on some platforms; the server still runs.
      return undefined;
    }
  }

  async function reload(): Promise<void> {
    try {
      const next = await App.load({ tracer: traces.tracer, ...options, revision: String(Date.now()) });
      await app.close().catch(() => undefined);
      app = next;
      app.tend();
      // The app that held the timer for the next wait to run out has just been closed.
      void app.expire().catch(() => undefined);
      options.onReload?.(app);
      for (const listener of listeners) listener.write("data: reload\n\n");
    } catch (err) {
      options.onReload?.(app, err as Error);
    }
  }

  return {
    get port() {
      return port;
    },
    url: `http://localhost:${port}`,
    token,
    banner() {
      const at = `http://${isLoopback(host) ? "localhost" : host}:${port}`;
      if (!token) {
        return `praecise dev server on ${at}\n  serving OPEN — no token. Anything that can reach this port can drive the app.`;
      }
      return [
        `praecise dev server on ${at}`,
        `  token: ${token}`,
        `  /api/* and /mcp need it: Authorization: Bearer ${token}`,
      ].join("\n");
    },
    app: () => app,
    async close() {
      clocks.abort();
      watcher?.close();
      for (const listener of listeners) listener.end();
      listeners.clear();
      // A subscription is a response that never ends on its own, and a server waits for
      // every response before it closes.
      for (const subscription of subscriptions) subscription.abort();
      subscriptions.clear();
      await new Promise<void>((done) => server.close(() => done()));
      await app.close().catch(() => undefined);
    },
  };
}

/**
 * A document that is the same for every caller, cacheable and revalidatable the way the
 * agent card is: fetched before every conversation, changed only when the app is.
 */
function sendTagged(req: IncomingMessage, res: ServerResponse, type: string, body: string): void {
  const etag = `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;
  const headers = { "cache-control": "public, max-age=300", etag };
  const held = new Set(
    (headerOf(req, "if-none-match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, "")),
  );
  if (held.has(etag) || held.has("*")) {
    res.writeHead(304, headers).end();
    return;
  }
  res.writeHead(200, { "content-type": type, ...headers });
  res.end(body);
}

function send(res: ServerResponse, status: number, type: string, body: string): void {
  res.writeHead(status, {
    "content-type": type === "text/html" ? "text/html; charset=utf-8" : type,
    "cache-control": "no-store",
  });
  res.end(body);
}

/**
 * Read a JSON body, and refuse anything that did not say it was one.
 *
 * The content type is not pedantry here, it is the CSRF boundary. A cross-origin
 * `fetch` may send `text/plain` with no preflight at all, so the request lands
 * before any Origin check can be consulted; `application/json` is on the list of
 * types that force a preflight, and the preflight is where a refusal can happen.
 * Every POST this server takes is a mutation, so every one of them has to pass.
 */
async function readJson(req: IncomingMessage, also?: string): Promise<unknown> {
  const type = String(req.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  if (type !== "application/json" && !(also !== undefined && type === also)) {
    throw new Error(
      `this endpoint takes \`Content-Type: application/json\`${type ? ` and this request said "${type}"` : " and this request said nothing"}. ` +
        `It is required on every POST because a request a browser can make WITHOUT it is one that arrives before any origin check can refuse it.`,
    );
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 4_000_000) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  if (!chunks.length) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("body must be JSON");
  }
}

export type { Server };
export { handleMcp, toolsOf } from "./mcp.js";
export { A2A_VERSION, AGENT_CARD_PATH, agentCard, handleA2A, restA2A, streamA2A, streamsA2A, tasksOf, TaskStore } from "./a2a.js";
export type { Task, TaskState, TaskStatus, TaskEvent, A2AMessage, A2AVersion, A2AOptions, Part, PushConfig } from "./a2a.js";

/** How many things one question may carry. More than this is a batch job, not a question. */
const MOST_ATTACHMENTS = 10;

/**
 * What was sent with a question, read off a request body.
 *
 * Only entries that say what they are and carry either bytes or an address survive, and
 * an address must be one an endpoint can fetch for itself: `https:`, or `data:`. Anything
 * else is dropped rather than passed along for a model endpoint to resolve from wherever
 * it happens to be running.
 */
export function attachmentsIn(raw: unknown): Attachment[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const kept: Attachment[] = [];
  for (const entry of raw.slice(0, MOST_ATTACHMENTS)) {
    if (typeof entry !== "object" || entry === null) continue;
    const { mime, data, url, name } = entry as Record<string, unknown>;
    if (typeof mime !== "string" || !/^[\w.+-]+\/[\w.+-]+$/.test(mime)) continue;
    const fetchable = typeof url === "string" && /^(https:|data:)/i.test(url);
    if (typeof data !== "string" && !fetchable) continue;
    kept.push({
      mime,
      ...(typeof data === "string" ? { data } : { url: url as string }),
      ...(typeof name === "string" ? { name: name.slice(0, 200) } : {}),
    });
  }
  return kept.length ? kept : undefined;
}
