/// <reference types="node" />
// Declared here rather than left to the consumer's tsconfig. This package's public types name
// `Buffer` and the `node:*` modules, and whether ambient node types are in scope is a decision
// the CONSUMER's config makes — so a published .d.ts that relies on it fails to typecheck for
// anyone who did not make it. The reference travels with the declaration and needs nothing.

/**
 * `import { agent } from "@praecise/harness"`.
 *
 * This module IS the public API. Every name below is covered by semantic
 * versioning from 1.0 onwards: it will not be removed or changed in shape
 * without a major release. `API.md` at the repository root groups the same
 * names by the task they belong to.
 *
 * Machinery the framework needs but an app never types — planners, wire
 * formats, the loader, the packager, the CLI entry point — lives at
 * `@praecise/harness/internal`, which carries no such promise. Nothing was deleted to
 * get here; it moved, so that needing one of those names never means forking.
 */

// ── Authoring ──────────────────────────────────────────────────────────────
// What an app is written against: a folder of these calls is the app.

export {
  agent,
  workflow,
  knowledge,
  tool,
  fn,
  prompt,
  resource,
  store,
  blueprint,
  template,
  evaluation,
  middleware,
  guard,
  hooks,
  defineConfig,
  isApprove,
  isAsk,
  isDecide,
  isEach,
  isPlan,
  isRepeat,
  isUse,
  isWait,
  isWhen,
  kindsOf,
  GRADER_KINDS,
  QUALITIES,
  STEP_KINDS,
} from "./define.js";

export { PRAECISE_SERVICES, praecise, praeciseServices } from "./praecise-services.js";
export type { PraeciseService } from "./praecise-services.js";
export { StepUpRequired, allOf } from "./authority.js";
// An approval of one action given on a trusted view: the shared kernel check, wrapped around the app's `verify`.
export { actionDigest, gateNonce, withTrustedView } from "./trusted-view.js";
export type { TrustedViewAnswer, TrustedViewApproval } from "./trusted-view.js";
export { environment, fileVault, keychainVault, memoryVault, secretCipher } from "./environment/index.js";
export type {
  Account,
  ActionClass,
  ActionContext,
  ActionSpec,
  Arrived,
  AuthorizationCode,
  ConnectionRecord,
  Environment,
  EnvironmentCheck,
  EnvironmentConnectOptions,
  EnvironmentConnection,
  EnvironmentSpec,
  FoundAccount,
  Grant,
  AccountLimits,
  IntakeSpec,
  LocalSignIn,
  Mode,
  Resource,
  SignIn,
  TokenSignIn,
  Vault,
} from "./environment/index.js";
// An authority that reads the app's policy against each call, by asking a model.
export { permissionClassifier } from "./classifier.js";
export type { Classified, ClassifierOptions, Decision } from "./classifier.js";
export { canonicalJson, digestOf, seal, verifyJournal } from "./journal.js";
export type { Journal, JournalEntry, JournalSink, Sandbox, SealedEntry, Signer } from "./journal.js";
export { payingFetch, withPaymentKey } from "./payments.js";
export {
  KEY_DIRECTORY_PATH,
  KEY_DIRECTORY_TYPE,
  WEB_BOT_AUTH_TAG,
  keyDirectory,
  signatureBase,
  signingFetch,
  thumbprint,
  verifySignature,
} from "./botauth.js";
export { identityFetch, AwaitingOwner, type AgentIdentity } from "./identity.js";
export type { BotSigner, Ed25519PublicJwk, SignatureParams, SignedRequest, Verification } from "./botauth.js";
export { CursorFile, runIdFor } from "./sources.js";
// A clock is a source: runs that start because it is time.
export { clock, cronNext } from "./schedule.js";
export type { ClockOptions, Schedule, Tick } from "./schedule.js";
export type { Source, SourceEvent } from "./sources.js";
export { CLOUDEVENTS_BATCH, CLOUDEVENTS_JSON, cloudEvent, readCloudEvents } from "./events.js";
export type { CloudEvent } from "./events.js";
export { deliverWebhook, postWithRetries, signWebhook, verifyWebhook } from "./webhooks.js";
export type { DeliverWebhookOptions, WebhookDelivery, WebhookTarget } from "./webhooks.js";
export { EVAL_EVENT_TYPES, RUN_EVENT_TYPES, evalEvent, runEvent } from "./notify.js";
export type { EvalNotice, Notify, RunEventType, RunNotice } from "./notify.js";
export type { Paid, Payer, PaymentRecord, PaymentRequired, PaymentStatus } from "./payments.js";
export type { Authority, Verdict } from "./authority.js";
export type {
  Access,
  Action,
  CliPlugin,
  Plugin,
  PluginContext,
  FunctionRunOptions,
  Publish,
  WaitStep,
  Trust,
  VerifiedApproval,
  AgentInput,
  AgentSpec,
  AppConfig,
  Preference,
  ApproveStep,
  AskStep,
  Attempt,
  Recent,
  BlueprintInput,
  BlueprintSpec,
  Call,
  Check,
  EachStep,
  Effect,
  EvalCase,
  EvaluationInput,
  EvaluationSpec,
  OnlineEval,
  RecordedRun,
  RecordedTool,
  FileContents,
  FunctionInput,
  FunctionSpec,
  Grader,
  GraderKind,
  GuardInput,
  GuardSpec,
  HooksInput,
  HooksSpec,
  ToolOutcome,
  Stopping,
  Compacting,
  AfterTool,
  BeforeCompact,
  KnowledgeInput,
  KnowledgeSpec,
  Limits,
  MemorySpec,
  MiddlewareInput,
  MiddlewareSpec,
  ModelProvider,
  Money,
  Prices,
  Rates,
  PlanStep,
  PromptInput,
  PromptSpec,
  Provider,
  Published,
  Quality,
  Ref,
  RepeatStep,
  Reply,
  ResourceInput,
  ResourceSpec,
  Returns,
  Step,
  StepKind,
  StoreInput,
  RecordOf,
  RecordInputOf,
  TypedStoreSpec,
  StoreKind,
  StoreSpec,
  TemplateInput,
  TemplateSpec,
  ServiceOAuth,
  ToolInput,
  ToolSpec,
  UseStep,
  WhenStep,
  DecideStep,
  WorkflowInput,
  WorkflowSpec,
} from "./define.js";

// ── Running an app ─────────────────────────────────────────────────────────
// Load a folder, ask it something, run a workflow, follow what it did.

export { App, subscriptionsOf } from "./app.js";
// `Approvals` is the shape of AppOptions.approvals — an app cannot type its own signer
// or verifier without it, and a governance seam whose type is unimportable is not a seam.
export { AlreadyReflecting } from "./app.js";
export type { AppOptions, Approvals, MemoryGain, Reflection } from "./app.js";

/** Selves: an agent that remembers who it is. See `self` on an agent and `selves` in the config. */
export { openTicket, selvesOverHttp, signTicket } from "./harness/selves.js";
export type { AnswerSelf, HttpSelvesOptions, SelfCheck, SelfContext, SelfDeclaration, SelfProvider, SelfTemplate, SelfVerdict } from "./harness/selves.js";

/** What `App.project` is: the loaded folder, and one document within it. */
export type { Doc, Project } from "./project/load.js";

/** Authored skills: `skills/<name>/SKILL.md`, as loaded and as written in code. */
export type { AuthoredSkill, AuthoredSkillInput } from "./project/skills.js";
export { skillsIn } from "./project/skills.js";

/** What an agent was compiled into — read by anything observing a run. */
export type { AgentPlan, LocalTool, ResolvedService, Rung } from "./compile/plan.js";

export { awaits, cancelRun, recoverRun, resumeRun, signalRun, startRun, timeoutRun } from "./workflow/run.js";
export type {
  ApprovalClaim,
  ApprovalDecision,
  GenAiSpan,
  ProvisionRequest,
  ProvisionResult,
  WorkflowDeps,
} from "./workflow/run.js";

export { RunStore } from "./workflow/store.js";
export type { AwaitedEvent, Outcome, PlanVersion, Run, RunCipher, RunEvent, RunStatus, RunTransition } from "./workflow/store.js";
export type { VerifyResult } from "./workflow/verify.js";

// Evals: `app.evaluate()` runs the suites in `evals/`. `runEvaluation` is the same
// runner taken on its own, for grading something that is not an app.
export { evaluationFaults } from "./eval/defects.js";
export { renderReport } from "./eval/report.js";
export { runEvaluation, runEvaluations } from "./eval/run.js";
export type { EvalJudge } from "./eval/grade.js";
export type { CaseReport, EvalOptions, EvalReport, EvalTarget, SuiteReport, TrialReport } from "./eval/run.js";

// Evals from what really happened: exchanges kept as they occurred, replayed against
// the tool results they met, and compared with what was answered then.
export {
  Recordings,
  casesFromRecordings,
  casesFromRuns,
  recordingTape,
  redacted,
  renderCapturedSuite,
  replayTape,
} from "./eval/replay.js";
export type { Recorder, Recording, ReferenceMode } from "./eval/replay.js";

// Online evals: a suite's graders read against a sample of live answers, reported as
// the OpenTelemetry GenAI evaluation event.
export { EVALUATION_EVENT, evaluationSpan, scoreAnswer } from "./eval/online.js";
export type { OnlineScore } from "./eval/online.js";

// Registries: an index anyone can host, read only by `praecise search` and `praecise add`.
export { DISCOVERY_SCHEMA, WELL_KNOWN_SKILLS, indexUrlOf, parseIndex, searchEntries } from "./registry/format.js";
export type { RegistryEntry } from "./registry/format.js";
export { PLUGINS_FILE, fetchSkill, installCommand, installSkill, readRecordedPlugins, readRegistries, recordPlugin } from "./registry/install.js";
export type { FetchedSkill, RecordedPlugin } from "./registry/install.js";
export { safeRelativePath, unpackArchive } from "./registry/archive.js";
export type { ArchiveFile, ArchiveLimits } from "./registry/archive.js";

export { provenanceOf } from "./workflow/provenance.js";
export type { ProvGraph } from "./workflow/provenance.js";

// ── The harness ────────────────────────────────────────────────────────────
// Models, memory, and the contract an adapter implements.

export {
  BuiltinHarness,
  Ledger,
  authorityOf,
  // The endpoint registry. Exported because the whole point of opening it was that a
  // vendor outside the shipped shapes should not require a fork — and a registry that
  // cannot be reached from the package root leaves exactly that fork in place.
  registerWire,
  knownWires,
  adapterFor,
  chatWire,
  contentsWire,
  messagesWire,
  responsesWire,
  interactionsWire,
  // Reading what an MCP server publishes, not only calling what it exposes. The
  // framework served resources and prompts long before it could consume one.
  collectResources,
  McpClient,
  mcpRequest,
  mcpHeaders,
  Unauthorized,
  ProviderError,
  resolveHarness,
  verifyMarginFor,
  // The routing corrections, reachable because an operator has to be able to see them.
  // `riskOf` is the term that used to be miscounted as difficulty; `ladderFrom` is the
  // depth ladder a request climbs before any model switch; `EXPLORATION` is what an
  // operator sets `explore` to when they want the routing record to be worth fitting.
  EXPLORATION,
  ladderFrom,
  riskOf,
  // Text to vectors, for an app that hands over its own or wants the one a config yields.
  embedderFor,
  // The same for a second opinion on what a store recalled.
  rerankerFor,
  // Typed decisions: an endpoint that `speaks: "decide"` serves them, these use them.
  decide,
  decides,
  deciderFor,
  needsStronger,
  pickEndpoint,
  pickRung,
  probability,
  branchOn,
  // What a model is shown when what it is sent is not text: return media from a
  // function with `attach`, and teach the framework a kind of data with `registerReader`.
  attach,
  registerReader,
  knownReaders,
  // Several sets of hooks as one, for an app assembling its own runtime.
  composeHooks,
  SENT_BACK,
  // Computer use: a screen as a tool, and the one screen that ships — a browser.
  computer,
  computerTool,
  browserScreen,
  // The same screen read as elements and worked by reference.
  elements,
  elementsTool,
} from "./harness/index.js";
export type {
  BrowserScreen,
  BrowserScreenOptions,
  Button,
  ComputerOptions,
  ElementsOptions,
  NativeTool,
  ReadOptions as ScreenReadOptions,
  ScreenElement,
  // `Point` is already a reading in a time series, so a place on a screen is named for what it is.
  Point as ScreenPoint,
  Region as ScreenRegion,
  Screen,
} from "./harness/index.js";
export type { Kind, Reader } from "./harness/index.js";
export type {
  Answer,
  AskOptions,
  ChatAdapter,
  ChatRequest,
  ChatResponse,
  Episode,
  // What an agent keeps and carries, as an app reading or writing its memory names it.
  Jotting,
  Candidate,
  Accepted,
  ProposedNote,
  Retirement,
  Page,
  PageSummary,
  Filed,
  Origin,
  Note,
  McpResource,
  McpResourceContents,
  McpPrompt,
  McpPromptResult,
  McpProgress,
  McpRequestOptions,
  McpCallOptions,
  McpCompletion,
  Harness,
  Message,
  Progress,
  Routing,
  ToolCall,
  ToolSchema,
  Usage,
  // What a question may carry besides text, why a reply ended, and the two seams the
  // loop's own tools are written against — public because `ChatAdapter` and `LocalTool`
  // are, and an implementation of either has to be able to name what it is handed.
  Attachment,
  UiView,
  Stop,
  Embedder,
  Decide,
  Decider,
  DecideAnswer,
  DecideQuestion,
  DecideSpec,
  DecidedChoice,
  Delegate,
  // What `AskOptions.approve` is asked: a call the authority allows only with approval.
  StepUp,
} from "./harness/index.js";
export type { ToolContext } from "./compile/plan.js";
// A film an endpoint cannot watch is taken apart by a decoder the app registers: stills
// and the sound. One ships, over an `ffmpeg` binary the app points to.
export { knownDecoders, registerDecoder, show } from "./harness/modality.js";
export type { Decoded, Decoder, Showing } from "./harness/modality.js";
export { ffmpegDecoder } from "./harness/ffmpeg.js";
export type { FfmpegOptions, FfmpegRun } from "./harness/ffmpeg.js";
// An attachment too large to keep sending is uploaded once through the endpoint's files
// API and named after. How a wire of the app's own stores a file is an `Uploader`,
// written over the same transport the wires that ship use.
export { Uploads, bearer, knownUploaders, registerUploader, send } from "./harness/index.js";
export type { Endpoint, UploadSetting, Uploaded, Uploader, Uploading, UploadsOptions } from "./harness/index.js";
// Many questions handed over at once through an endpoint's batch API: `app.askMany`, or
// `Harness.batch` underneath it. How a wire of the app's own takes a batch is a `BatchDriver`.
export { Batcher, Seat, knownBatches, registerBatch, replyOf, requestOf } from "./harness/index.js";
export type { Asking, Batch, BatchDriver, BatchItem, BatchOptions, BatchResult, Batched } from "./harness/index.js";
// A conversation over one connection: `app.open`, with the agent's tools served through
// the same guard as a request. A protocol is an opener registered under a name, written
// over `connect` and `Events` as the two that ship are.
export { Events, LiveSession, connect, frameText, knownSessions, liveSession, realtimeSession, registerSession, sessionFor, socketBase } from "./harness/index.js";
export type {
  Line,
  OpenOptions,
  Session,
  SessionAudio,
  SessionEvent,
  SessionFaculties,
  SessionInput,
  SessionOpener,
  SessionRequest,
  Socket,
  SocketConstructor,
  WireSession,
} from "./harness/index.js";
// Cost in money: arithmetic over the prices an endpoint declared, for an app that wants
// to price usage it kept itself. The framework has no price list to consult.
export { amountOf, priceFor } from "./harness/cost.js";
export type { Cost, Price } from "./harness/cost.js";

// ── Serving ────────────────────────────────────────────────────────────────

export { serve } from "./server/index.js";
export type { DevServer, ServeOptions } from "./server/index.js";
export { serveStdio } from "./server/stdio.js";
export type { StdioOptions, StdioServer } from "./server/stdio.js";
export { followRun, followWork } from "./server/events.js";
// OAuth 2.1 for MCP servers that are protected resources. The flow is split where a
// human has to act: the framework owns the retry, the application owns the browser and
// wherever tokens are kept.
export {
  OAuthClient,
  canonicalResource,
  challengeFor,
  clientMetadataDocument,
  expired,
  expiryOf,
  metadataUrls,
  parseChallenge,
  randomString,
  stepUpScopes,
  // The two grants that need nobody at a keyboard: client credentials, and an identity
  // assertion exchanged at the organisation's identity provider. A service names one in
  // its tools file and the client finds its own way to a token.
  authorizerFor,
  clientAssertion,
} from "./harness/oauth.js";
export type {
  AuthorizationServerMetadata,
  Challenge,
  ClientMetadataDocument,
  ClientRegistration,
  DiscoveryResult,
  MachineGrant,
  OAuthOptions,
  PendingAuthorization,
  ProtectedResourceMetadata,
  Tokens,
} from "./harness/oauth.js";

// An OpenAPI description, turned into tools. Most APIs worth reaching already have one
// and do not have an MCP server; without this, using one means restating a description
// that already exists and is already accurate.
export {
  baseUrlOf,
  callOperation,
  operationName,
  operationsFrom,
  requestFor,
  resolveRefs,
  toolsFrom,
} from "./harness/openapi.js";
export type { Operation, Where } from "./harness/openapi.js";
export { ApiClient } from "./harness/mcp.js";
export type { ToolSource } from "./harness/mcp.js";
// What an MCP client can do when the app around it lends a hand: answer a server that
// asks a person for something, listen for changes, read a server's skills, hand a
// tool's interactive view to a front end.
export {
  CLIENT_CREDENTIALS_EXTENSION,
  ENTERPRISE_AUTH_EXTENSION,
  InputRequired,
  SKILLS_EXTENSION,
  UI_EXTENSION,
  UI_MIME,
  clientCapabilities,
  elicitedFault,
  uiOf,
} from "./harness/mcp.js";
export type {
  CollectOptions,
  Elicit,
  ElicitResult,
  ElicitedValue,
  FormElicitation,
  McpHost,
  McpNotification,
  McpSkill,
  McpSkillFile,
  McpSubscription,
  McpSubscriptionFilter,
  McpToolResult,
  McpToolUi,
  UrlElicitation,
} from "./harness/mcp.js";
export { READ_SERVICE_SKILL, collectSkills, serviceSkillTool } from "./harness/mcp-skills.js";
export type { OfferedSkill } from "./harness/mcp-skills.js";
export { CODE_TOOL, SiloExecutor, bindingsFor, codeTool, tsType, typesFor } from "./harness/codemode.js";
export type { Binding, CodeModeSpec } from "./harness/codemode.js";

// The SDK door: an app as a value you import, rather than a folder somebody scans.
// Same core, same checks — see src/sdk.ts for why two doors are safe.
export { createApp, defineApp, mergeApps } from "./sdk.js";
export type { AppDefinition } from "./sdk.js";

// Discovery: how a machine finds out what this app is and what it can do.
// Documents in, rows in a database out — the pipeline that fills the store `/ask` mirrors.
export { forkRun } from "./workflow/run.js";
// AG-UI: how an agent reaches the person watching, as MCP is how it reaches tools.
export { TraceLog, laneOf } from "./server/traces.js";
export type { Trace } from "./server/traces.js";
export { AguiStream, ALL_MODES, MCP_APPS_ACTIVITY, answerInterrupts, interruptOf, modeOf, modesFrom, sseFrame } from "./server/agui.js";
export type { AguiEvent, AguiInterrupt, AguiResume, AguiType, StreamMode } from "./server/agui.js";
export { traced, traceparentOf, parseTraceparent, traceMeta, newTraceId, newSpanId, COST_ATTRIBUTE, COST_CURRENCY_ATTRIBUTE } from "./harness/trace.js";
export type { Span, SpanEvent, Tracer, TraceContext, Operation as GenAiOperation } from "./harness/trace.js";
export type { ToolTape } from "./harness/types.js";

export { chunk, chunkId, extractionPrompt, ingestible, ingestInto, readFields } from "./ingest/pipeline.js";
export type { IngestPipelineOptions, IngestReport } from "./ingest/pipeline.js";
export { canConvert, ingestFile, isTextFormat } from "./ingest/index.js";
export type { Converted, Converter } from "./ingest/index.js";

export {
  AI_CATALOG_PATH,
  AI_CATALOG_VERSION,
  LLMS_TXT_PATH,
  MCP_SERVER_CARD_PATH,
  aiCatalog,
  llmsTxt,
  jsonLd,
  jsonLdScript,
  mcpServerCard,
  robotsTxt,
} from "./server/discovery.js";
// The events an app receives and sends, described as AsyncAPI.
export { ASYNCAPI_PATH, ASYNCAPI_VERSION, asyncApi } from "./server/asyncapi.js";
// Ask: a page generated for the question, at a rung the operator chose.
export { ask, compact, edgeFirst, fromStore, qualityFor, modeFor, rank, termsOf } from "./server/ask.js";
export type { AskAnswer, AskMode, AskPolicy, AskResult, Compacted } from "./server/ask.js";

export { PROTOCOL_VERSION, handleMcp, toolsOf } from "./server/mcp.js";
export type { McpStream } from "./server/mcp.js";
// The app's skills as an MCP server lists them, and the half of an MCP App's message
// bridge a host without a screen can hold.
export { getSkill, listSkills, readSkillDirectory, readSkillFile, renderSkillFile } from "./server/mcp-skills.js";
export type { ServedSkill } from "./server/mcp-skills.js";
export { handleView } from "./server/mcp-apps.js";

// A2A: the app published as an agent a peer delegates to, rather than as tools a model
// picks from. Same access rules, same execution seam, different unit of work.
export {
  A2A_VERSION,
  AGENT_CARD_PATH,
  agentCard,
  handleA2A,
  restA2A,
  streamA2A,
  streamsA2A,
  tasksOf,
  TaskStore,
} from "./server/a2a.js";
export type {
  Task,
  TaskState,
  TaskStatus,
  TaskEvent,
  A2AMessage,
  A2AVersion,
  A2AOptions,
  A2ARestAnswer,
  A2ARestRequest,
  Part,
  PushConfig,
} from "./server/a2a.js";
// Signed agent cards: this app's, and checking a peer's before believing it.
export { cardPayload, cardSignerFor, fetchAgentCard, jcs, signAgentCard, verifyAgentCard } from "./server/a2a-card.js";
export type {
  AgentCardSignature,
  CardSigner,
  CardVerification,
  FetchAgentCardOptions,
  FetchedAgentCard,
} from "./server/a2a-card.js";
// Whether an address a caller supplied is one this process should request.
export { outboundFault, privateAddress } from "./outbound.js";
export type { OutboundOptions } from "./outbound.js";

// A2UI: an interface the agent describes and the front end draws. Types, a validator,
// and the tool an agent sends a surface with. No renderer: that is the front end's.
export {
  A2UI_ACTIVITY,
  A2UI_EXTENSION_URI,
  A2UI_MEDIA_TYPE,
  A2UI_VERSION,
  SURFACE_TOOL,
  a2uiTurn,
  eventsText,
  rendererCatalogs,
  surfaceTool,
  validateA2ui,
  validateA2uiEvents,
} from "./server/a2ui.js";
export type {
  A2uiComponent,
  A2uiEvent,
  A2uiFault,
  A2uiFunctionCall,
  A2uiFunctionResponse,
  A2uiMessage,
} from "./server/a2ui.js";

// The Agent Client Protocol: an agent of the app, inside an editor, over stdio.
export { ACP_PROTOCOL_VERSION, serveAcp } from "./server/acp.js";
export type { AcpOptions, AcpServer } from "./server/acp.js";

// The Responses API as an ingress: `POST /v1/responses`, where `model` names an agent.
export { RESPONSES_PATH, handleResponses, responsesFrame } from "./server/responses.js";
export type {
  ResponseEvent,
  ResponseItem,
  ResponseResource,
  ResponsesAnswer,
  ResponsesError,
  ResponsesOptions,
} from "./server/responses.js";

// ── Storage, and extending it ──────────────────────────────────────────────
// `Stores`/`openStore` use a store; the drivers, `conform` and `Wire` are for
// writing a new backend and proving it behaves like the others.

export {
  Kept,
  Stores,
  conform,
  conformanceReport,
  memoryDriver,
  openStore,
  postgresDriver,
  sqliteDriver,
  Wire,
  wireOptionsFrom,
  // A value under a name, how two things are related, and readings in order of time:
  // three more shapes of data over the operations every driver already implements.
  Values,
  Facts,
  Series,
  // Redis and Valkey over a RESP3 client written out here, as the Postgres one is.
  redisDriver,
  Resp,
  RespError,
  respOptionsFrom,
  // Several orders of the same rows made one, which is how `recall` joins what the
  // words found to what the vector found.
  fuse,
} from "./stores/index.js";

// ── Typed records ──────────────────────────────────────────────────────────
// A store's `schema` is any Standard Schema validator. These are the standard's own
// types, the error a refused write throws, and the test for "is this one".
export { SchemaError } from "./schema.js";
export type { SchemaIssue } from "./schema.js";

// ── Blobs ──────────────────────────────────────────────────────────────────
// Large media kept under the hash of its bytes and carried by address, from a row or
// from an attachment. `sweepBlobs` is the only thing that removes one, and only when run.
export { addressOf, blobsIn, detach, diskBlobs, inline, isBlobAddress, memoryBlobs, sweepBlobs } from "./blobs.js";
export type { BlobInfo, BlobStore, SweepOptions, Swept } from "./blobs.js";
export type {
  Aggregate,
  Entry,
  Fact,
  FactOptions,
  FactQuery,
  Namespace,
  Neighbour,
  Point,
  RangeOptions,
} from "./stores/index.js";
export type {
  Asked,
  Bucket,
  Buckets,
  Capabilities,
  Conformance,
  ConnectOptions,
  Connection,
  Driver,
  Extras,
  Faster,
  Found,
  Meta,
  RecallQuery,
  // Renamed on the way out: a workflow already has a `Step` and an agent a `Reply`.
  Reply as RespReply,
  Reranker,
  RespOptions,
  Step as WalkStep,
  Walk,
  Held,
  Item,
  Keep,
  Promised,
  Query,
  Ranked,
  ResultSet,
  Store,
  StoresOptions,
  Window,
  WireOptions,
  WireResult,
} from "./stores/index.js";

// ── Dialect codec and latent transport ─────────────────────────────────────
/**
 * A deliberate framework mechanism, not an accident of the export list.
 *
 * `defineDialect` builds a versioned, field-typed wire format from a table of
 * message specs, and `str`/`num`/`bool`/`list`/`fixed2` are the field codecs it
 * is built out of. The framework ships the ENGINE; each app declares its own
 * vocabulary on top of it, because a vocabulary is a property of the app's
 * domain and hard-coding one here would make every app speak the same language
 * whether or not it means the same things.
 *
 * `latent` and friends are the transport for the other half: an intermediate
 * representation passed between steps without being rendered back to text.
 * `latentRef`/`createRefs` name a payload without carrying it, `latentChannel`
 * moves them, `probe` reads a scalar off one so the traffic stays auditable —
 * an opaque vector nobody can measure is not something to put in a pipeline.
 *
 * Both are explained in `API.md` (§ Dialect and latent transport) and in the
 * README's "speaking a dialect" section.
 */
export { defineDialect, str, num, fixed2, bool, list } from "./codec.js";
export type { Dialect, MessageSpec, Field, FieldCodec } from "./codec.js";
export { createRefs, isLatent, latent, latentChannel, latentRef, probe } from "./transport.js";

/**
 * Who a request is for and what the app sends with it, and the app's say over what is
 * spent on models: `AppOptions.meter` is asked before every model call, and
 * `AskOptions.maxCalls` bounds how many one request may make.
 */
export type { AskCaller } from "./harness/types.js";

/** A declared `returns`: the Standard Schema interface, the JSON Schema check, and the error an answer outside it ends in. */
export { CHECKED_KEYWORDS, ShapeError, UNCHECKED_KEYWORDS, isJsonSchema, isStandardSchema, returnsKind, uncheckedIn, validateJson } from "./schema.js";
export type { ReturnsKind, StandardIssue, StandardOutput, StandardResult, StandardSchemaV1 } from "./schema.js";
export type { DataOf } from "./define.js";

/** What a published capability says about itself in a catalogue: an agent's `meta`, worked out once for every surface. */
export { META_KEY, listingOf } from "./server/catalogue.js";
export type { Listing } from "./server/catalogue.js";
export type { AgentMeta } from "./define.js";

/** What a self is sent after an answer, and the say an agent and an app have over it. */
export type { RecordSelf, SelfRecording, SelfWork } from "./harness/selves.js";

/** What seals conversations and agent memory at rest: the same two operations a run's cipher has. */
export { isCipher } from "./private.js";
export type { StateCipher } from "./private.js";
/** Where conversations are kept: the interface a backend of the app's own implements, and the one that ships. */
export { Folder, Threads } from "./harness/threads.js";
export type { Conversations, Thread, ThreadSummary, Turn } from "./harness/threads.js";
export { CallLimitReached, MeterRefused, estimateOf } from "./harness/meter.js";
export type { CallPurpose, Meter, MeteredCall, MeteredUsage } from "./harness/meter.js";
export type { LatentChannel, LatentPayload, LatentRef, Probe, Refs } from "./transport.js";

// Running on Praecise Cloud: instances, tools in the visitor's page, schedules, and the platform's own routes.
export { Instances, memoryInstanceStore, fileInstanceStore } from "./cloud/instances.js";
export type { InstanceOptions, InstanceStore, Frame as InstanceFrame, WakeContext, WakeResult } from "./cloud/instances.js";
export { PageTools } from "./cloud/page-tools.js";
export type { PageTool, PageCall } from "./cloud/page-tools.js";
export { followSchedules } from "./cloud/schedules.js";
export { resumeInterrupted } from "./cloud/resume.js";
export { platformOf } from "./cloud/platform.js";

// Prompt-injection defence: separation, containment, exfiltration guard, quarantined reading.
export {
  actionKind,
  cleanImage,
  cleanUntrustedImage,
  DATA_NOTE,
  ffmpegCodec,
  injectionAuthority,
  injectionDefence,
  injectionSetting,
  InjectionLedger,
  narrowSilo,
  pageIntegrity,
  prepare as prepareUntrusted,
  readUntrusted,
  siloEgress,
  type ActionKind,
  type ImageCodec,
  type InjectionOptions,
  type InjectionReport,
  type InjectionRule,
  type ReadResult,
  type SiloBinding,
  type SiloLink,
} from "./injection.js";
// Page integrity: the signed manifest a site may publish of what its owner's scan saw (Praecise Shield).
export { canonicalText, checkPage, discover, manifestBody, verifyManifest, WELL_KNOWN as INTEGRITY_WELL_KNOWN, type IntegrityManifest, type PageAttestation, type PageCheck } from "./page-integrity-format.js";

// MCP firewall: pinned and signed tool definitions, a model classifier for poisoned descriptions, per-tool limits.
export {
  canonicalJson as toolCanonicalJson,
  classifierMessage,
  manifestFor,
  McpFirewall,
  MemoryPins,
  openAiToolClassifier,
  parseVerdict,
  signManifest,
  TOOL_POISON_PROMPT,
  toolDigest,
  verifyToolManifest,
} from "./mcp-firewall.js";
export type { ClassifierInput, FirewallOptions, Hold, HoldReason, ManifestCheck, OpenAiClassifierOptions, PinStore, PoisonVerdict, Screened, ToolClassifier, ToolDefinition, ToolLimit, ToolManifest } from "./mcp-firewall.js";
