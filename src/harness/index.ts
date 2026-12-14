import { platformOf } from "../cloud/platform.js";
import type { SelvesRuntime } from "./selves.js";
import type { Tracer } from "./trace.js";
/**
 * Where an app gets its runtime. One implementation, built in and complete;
 * everything above is written against `Harness` rather than against it.
 */

import { join } from "node:path";

import type { AppConfig, GuardSpec, HooksSpec, Trust } from "../define.js";
import type { Authority } from "../authority.js";
import type { Store } from "../stores/types.js";
import { BuiltinHarness } from "./builtin.js";
import type { Threads } from "./threads.js";
import type { Harness } from "./types.js";

export interface ResolveHarnessOptions {
  root: string;
  config?: AppConfig;
  fetch?: typeof fetch;
  stores?: { open(name: string): Promise<Store> };
  /** The app's `guard.ts`, asked before every tool call. */
  guard?: GuardSpec;
  /** The app's hooks and its plugins', as one: after a tool, before a stop, before a summary. */
  hooks?: HooksSpec;
  /** The app's authority, asked after the guard before every tool call. */
  authority?: Authority;
  /** Whether a service's outputs may be relied on, by service name. */
  trustOf?: (service: string) => Trust;
  /** Where conversations are kept, made once by whoever is assembling the app. */
  threads?: Threads;
  /** Where agents that name no store keep what they remember: a backend, or a cipher for the files. */
  memory?: import("../private.js").StateCipher;
  /** What agents have learned, made once by whoever is assembling the app. */
  /** Read for `PRAECISE_STRICT`. Defaults to the process environment. */
  env?: Record<string, string | undefined>;
  /**
   * Where the exploration coin comes from, when `config.explore` is set.
   *
   * Injectable for the same reason `fetch` is: a setting whose only observable effect is
   * random cannot be shown to be connected to anything, and a dial connected to nothing
   * is worse than no dial.
   */
  random?: () => number;
  /** Where finished spans go. The dev server supplies one; production supplies its own. */
  tracer?: Tracer;
  /** Where the selves agents declare live. */
  selves?: SelvesRuntime;
  /** The plan for another agent of this app, for an agent that names one in `tools`. */
  planFor?: (agent: string) => import("../compile/plan.js").AgentPlan | undefined;
  /** Turns text into a vector, for an agent that remembers into a vector store. */
  embedder?: import("./embed.js").Embedder;
  /** Asks an endpoint that decides, for an agent that escalates by decision. */
  decider?: import("./decide.js").Decider;
  /** What a live session is opened over. The runtime's own `WebSocket` unless given. */
  WebSocket?: import("./wire/session.js").SocketConstructor;
  /** Where the bytes of an attachment carried by address are kept. */
  blobs?: import("../blobs.js").BlobStore;
  /** What the app can do for the MCP servers its agents call. See `McpHost`. */
  host?: import("./mcp.js").McpHost;
  /** Asked before every model call, and told what each cost. */
  meter?: import("./meter.js").Meter;
}

export function stateDirFor(root: string, config?: AppConfig): string {
  // On Praecise Cloud the platform names a directory that outlives a release, so a deploy
  // does not take the runs, threads and stores of the old one with it.
  const platform = platformOf();
  if (platform.stateDir) return platform.stateDir;
  return join(root, config?.stateDir ?? ".praecise");
}

/**
 * Whether this app refuses where the framework would otherwise be friendly.
 *
 * The app's own setting wins outright: an author who wrote `strict: false` meant
 * it, and an environment variable that could override it would make the file
 * lying about the app it configures. Where the app says nothing, the environment
 * decides — which is what lets one deployment of an app insist on it.
 */
function strictly(options: ResolveHarnessOptions): boolean {
  if (typeof options.config?.strict === "boolean") return options.config.strict;
  const flag = (options.env ?? process.env).PRAECISE_STRICT;
  return flag !== undefined && !["", "0", "false", "no", "off"].includes(flag.toLowerCase());
}

export async function resolveHarness(options: ResolveHarnessOptions): Promise<Harness> {
  return new BuiltinHarness({
    stateDir: stateDirFor(options.root, options.config),
    fetch: options.fetch,
    stores: options.stores,
    guard: options.guard,
    hooks: options.hooks,
    authority: options.authority,
    trustOf: options.trustOf,
    threads: options.threads,
    memory: options.memory,
    strict: strictly(options),
    // `limits` is the app's word on what a run may spend, and how long to keep asking a
    // busy endpoint is spending. It reaches the runtime the same way it reaches the
    // workflow runner — from the one place a deployment already sets its ceilings.
    retries: options.config?.limits?.retries,
    retryDelay: options.config?.limits?.retryDelay,
    preference: options.config?.preference,
    explore: options.config?.explore,
    random: options.random,
    tracer: options.tracer,
    selves: options.selves,
    planFor: options.planFor,
    embedder: options.embedder,
    decider: options.decider,
    blobs: options.blobs,
    host: options.host,
    depth: options.config?.limits?.depth,
    meter: options.meter,
    calls: options.config?.limits?.calls,
    WebSocket: options.WebSocket,
  });
}

export { BuiltinHarness } from "./builtin.js";
export { handleFor, openTicket, planSelf, renderSelf, selfFaults, selvesFrom, selvesOverHttp, signTicket } from "./selves.js";
export type { AnswerSelf, HttpSelvesOptions, SelfContext, SelfDeclaration, SelfPlan, SelfProvider, SelfTemplate, SelfVerdict, SelvesRuntime } from "./selves.js";
export { authorityOf } from "./memory.js";
export { collectResources,
  mcpRequest,
  mcpHeaders,
  Unauthorized } from "./mcp.js";
export type {
  McpResource, McpResourceContents, McpPrompt, McpPromptResult,
  McpProgress, McpRequestOptions, McpCallOptions, McpCompletion,
} from "./mcp.js";
export type { Accepted, Candidate, Note, ProposedNote, Retirement } from "./consolidate.js";
export type { Filed, Page, PageSummary } from "./pages.js";
export { MEMORY_TOOLS } from "./recollect.js";
export type { Episode, Jotting, Origin } from "./memory.js";
export { McpClient, collectTools, splitToolName, toolName } from "./mcp.js";
export {
  EXPLORATION,
  Ledger,
  yieldOf,
  barFor,
  consensusOf,
  difficultyOf,
  divergence,
  ladderFrom,
  riskOf,
  route,
  verifyMarginFor,
} from "./routing.js";
export type { Consensus, Decision, Exploration, Reading, Shape } from "./routing.js";
export { stream } from "./stream.js";
export { embedderFor } from "./embed.js";
export { rerankerFor } from "./rerank.js";
export {
  branchOn,
  decide,
  decides,
  deciderFor,
  DecisionAbstained,
  groupDecisions,
  needsStronger,
  pickEndpoint,
  pickRung,
  probability,
  ESCALATE_ABOVE,
} from "./decide.js";
export type { Decide, Decider, DecideCall, DecideSpec, DecidedChoice, DecisionGroup, Routed } from "./decide.js";
export { askQuote, choosePath, evidenceId, quoteStale, quoteUrl } from "./quote.js";
export type { PathQuote, PlanRequest, Quote, QuotePath } from "./quote.js";
export { decideWire } from "./wire/decide.js";
export type {
  ChoiceQuestion,
  DecideAnswer,
  DecideQuestion,
  Decided,
  NoulQuestion,
  ScoreQuestion,
} from "./wire/decide.js";
export { attach, kindOf, knownReaders, present, registerReader, takesOf } from "./modality.js";
export type { Attached, Kind, Presented, Reader } from "./modality.js";
export { knownDecoders, registerDecoder, show } from "./modality.js";
export type { Decoded, Decoder, Showing } from "./modality.js";
export { ffmpegDecoder } from "./ffmpeg.js";
export type { FfmpegOptions, FfmpegRun } from "./ffmpeg.js";
export type { Embedder } from "./embed.js";
export { Crew, Shelf, findTools } from "./faculties.js";
export type { Delegate, Work } from "./faculties.js";
export { fit, weigh, clearResults } from "./context.js";
export { SENT_BACK, composeHooks } from "./hooks.js";
export { COMPUTER, HALTED, computer, computerTool } from "./computer.js";
export type { Button, ComputerOptions, Point, ReadOptions, Region, Screen, ScreenElement } from "./computer.js";
export { ELEMENTS, describeElement, elements, elementsTool } from "./elements.js";
export type { ElementsOptions } from "./elements.js";
export { browserScreen, chordOf } from "./browser.js";
export type { BrowserScreen, BrowserScreenOptions, Launched } from "./browser.js";
export { trim } from "./budget.js";
export { CallLimitReached, MeterRefused, estimateOf } from "./meter.js";
export type { CallPurpose, Meter, MeteredCall, MeteredUsage } from "./meter.js";
/**
 * The wires, reachable from outside.
 *
 * `Harness` is the seam an app replaces the runtime at, and a seam that hands
 * over the whole request also hands over the endpoint formats — so a runtime
 * written against it either reimplements them or is not much of an
 * alternative. Reimplementing them is the worse outcome, because the copy is
 * where a format quietly drifts: this directory has already had one wire that
 * carried no tools at all while its two siblings carried them.
 */
export { adapterFor, chatWire, contentsWire, messagesWire, registerWire, knownWires, responsesWire, interactionsWire } from "./wire/index.js";
export type { SystemAs } from "./wire/index.js";
export { Uploads, knownUploaders, registerUploader } from "./wire/files.js";
export type { UploadSetting, Uploaded, Uploader, Uploading, UploadsOptions } from "./wire/files.js";
export { Batcher, Seat, knownBatches, registerBatch, replyOf, requestOf } from "./wire/batch.js";
export type { BatchDriver, BatchItem, BatchOptions, BatchResult } from "./wire/batch.js";
export { LiveSession } from "./session.js";
export type { OpenOptions, SessionFaculties } from "./session.js";
export { Events, connect, frameText, knownSessions, registerSession, sessionFor, socketBase } from "./wire/session.js";
export type {
  Line,
  Session,
  SessionAudio,
  SessionEvent,
  SessionInput,
  SessionOpener,
  SessionRequest,
  Socket,
  SocketConstructor,
  WireSession,
} from "./wire/session.js";
export { liveSession, realtimeSession } from "./wire/index.js";
export { bearer, send } from "./wire/http.js";
export type { Endpoint } from "./wire/http.js";
export { Folder, Threads, carry } from "./threads.js";
export type { Conversations, Thread, ThreadSummary, Turn } from "./threads.js";
export * from "./types.js";
