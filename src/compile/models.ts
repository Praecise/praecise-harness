/**
 * Which models an agent actually runs on.
 *
 * A developer never names a model on an agent. They set `quality`, and this
 * module answers "given the credentials actually present, which models does that
 * mean, and when should each one hand off to the next?"
 *
 * The framework knows exactly one endpoint: Praecise Cloud. It ships no list of
 * other people's model APIs, no base URLs and no model ids — those change on
 * someone else's schedule and belong to the app that chose them. Point at any
 * endpoint you like by adding it to `models` in `praecise.config.ts`; it is a
 * few lines, and it says out loud what your app runs on.
 */

import type { ModelProvider, Quality } from "../define.js";
import { AI_CHAT, onPraeciseAI } from "./cloud-models.js";
import { ROOM } from "../harness/budget.js";
import { priceFor, type Price } from "../harness/cost.js";
import { DECIDE } from "../harness/wire/decide.js";

/**
 * The name of a request shape an endpoint speaks.
 *
 * Three ship — "messages", "chat", "contents", each named after the field it carries its
 * conversation in — and an app may register more. "decide" is the odd one out: it names an
 * endpoint that answers typed questions with probabilities and holds no conversation, so it
 * is never a rung (see `chooseDeciders`). It is a string rather than a union of
 * the three because a closed union made a fourth vendor unreachable without a fork: the
 * `ChatAdapter` interface was public and typechecked, and there was nowhere to put an
 * implementation of it. `adapterFor` refuses an unregistered name and says which are
 * known, so the openness costs nothing at the point of a typo.
 */
export type Wire = string;

export type Env = Record<string, string | undefined>;

/** One resolved rung: a concrete model and the credential that reaches it. */
export interface Rung {
  provider: string;
  wire: Wire;
  model: string;
  baseUrl: string;
  apiKey: string;
  /** Environment variable the credential came from. */
  credentialEnv: string;
  /** The header to send the credential in, where the endpoint does not take a bearer. */
  credentialHeader?: string;
  /** Extra headers this endpoint needs, as the provider declared them. */
  headers?: Record<string, string>;
  /** Fields this endpoint needs that the protocol does not name. */
  body?: Record<string, unknown>;
  /** Which step of the ladder this is, for the record the router keeps. */
  tier: Quality;
  /**
   * The most depth this rung may be asked for, 0..1. A ceiling rather than a
   * setting: how much of it a given request actually uses is decided per
   * request, because most questions handed to a thinking model do not need one.
   */
  effort: number;
  /** How this endpoint takes a request for more depth. */
  depth: "effort" | "budget" | "none";
  /** The words it takes for depth, shallowest first, where the provider named them. */
  levels?: string[];
  /** The most tokens one reply may take, where the provider said. */
  output?: number;
  /** False where the provider said not to mark a prefix for keeping. */
  cache?: boolean;
  /** What it can be sent besides text, where the provider said. */
  takes?: string[];
  /** What the provider said about uploading large attachments, where it said anything. */
  uploads?: boolean | { over?: number; keep?: number };
  /** False where the provider said the endpoint has no batch API. */
  batch?: boolean;
  /** Where a live session with this endpoint is opened, where the provider said. */
  realtime?: NonNullable<ModelProvider["realtime"]>;
  /** What its model charges per million tokens, where the provider said. */
  price?: Price;
  /** The type its own computer tool is declared as, where the provider named one. */
  computer?: string;
  tools: boolean;
  /** Tokens of context this model has, which everything carried is a share of. */
  room: number;
}

// An explicit alternate gateway keeps the short quality names it has always taken.
const CUSTOM: ModelProvider = { speaks: "chat", fast: "fast", balanced: "balanced", best: "best" };

/**
 * Praecise Cloud takes the rung by name and decides the rest. That is the whole
 * point of it: one key, no model ids to keep current, and the choice of what
 * runs happens where it can be changed without a deploy.
 */
const CLOUD: ModelProvider = {
  speaks: "chat",
  fast: "praecise-ai-fast",
  balanced: "praecise-ai-balanced",
  best: "praecise-ai-best",
  takes: ["image"],
  room: 1_048_576,
  batch: false,
  uploads: false,
  cache: false,
};

export interface Chosen {
  name: string;
  provider: ModelProvider;
  apiKey: string;
  baseUrl: string;
  credentialEnv: string;
  viaCloud: boolean;
}

/** The environment variable a provider's key lives in. Defaults to its name. */
export function credentialFor(name: string, provider: ModelProvider): string {
  return provider.credential ?? `${name.toUpperCase().replace(/[^A-Z0-9]+/g, "_")}_API_KEY`;
}

/**
 * Every provider that can actually be reached, in preference order.
 *
 * A declared provider always wins over the cloud — an explicit credential is
 * never quietly overridden. Declaration order is preference order, and because
 * the ladder is walked cheapest-first, declaration order should be cost order:
 * the endpoint you would rather pay for goes last.
 *
 * This returns ALL of them rather than the first, because a ladder is allowed to
 * cross endpoints. Before, a config naming a local gateway and a hosted API got
 * the local one and silently never used the other — the second entry read as a
 * fallback and was in fact decoration. The router already knew how to cross: it
 * carries `provider` and `baseUrl` on every rung and, when an endpoint fails to
 * answer, "skips whatever depth is left on it and crosses outright". The only
 * thing missing was rungs on the far side to cross to.
 */
export function chooseProviders(
  providers: Record<string, ModelProvider> | undefined,
  env: Env,
  prefer?: string,
  deciding = false,
): Chosen[] {
  const entries = Object.entries(providers ?? {});
  const ordered = prefer
    ? [...entries].sort(([a], [b]) => (a === prefer ? -1 : b === prefer ? 1 : 0))
    : entries;

  const reachable: Chosen[] = [];
  for (const [name, provider] of ordered) {
    if (!provider.url) continue;
    // An endpoint that decides has no conversation to hold, so it is never on a ladder; the
    // ones that do hold one are never asked a typed question.
    if ((provider.speaks === DECIDE) !== deciding) continue;
    // An endpoint you host yourself may need no credential at all — a llama.cpp server
    // on the local network is the ordinary case. `credential: ""` says so explicitly.
    // Omitting the field still defaults to NAME_API_KEY, so this branch cannot be
    // reached by forgetting to set a key: it is only reached by declaring, in the
    // config, that this endpoint takes none. Before this, the only way past the check
    // was to invent a dummy value, which reads in a config file like a secret that
    // matters and is a lie about the endpoint.
    if (provider.credential === "") {
      reachable.push({ name, provider, apiKey: "", baseUrl: provider.url, credentialEnv: "", viaCloud: false });
      continue;
    }
    const credentialEnv = credentialFor(name, provider);
    const apiKey = env[credentialEnv];
    if (!apiKey) continue;
    reachable.push({ name, provider, apiKey, baseUrl: provider.url, credentialEnv, viaCloud: false });
  }

  // The cloud is a fallback for an app that declared nothing reachable, not a rung
  // appended to one that did. An app naming its own endpoints has said where its work
  // goes, and quietly adding another vendor to the end of that list would send requests
  // somewhere the config never mentions.
  if (reachable.length || (deciding && entries.length)) return reachable;

  const explicit = env.PRAECISE_API_KEY?.trim();
  const gateway = env.PRAECISE_GATEWAY_URL?.trim().replace(/\/+$/, "");
  const custom = !!gateway && !onPraeciseAI(gateway);
  if (deciding && custom) return [];
  // Project credentials are only used for an otherwise unconfigured app and
  // only at the address attached by the console. An app's own keys win.
  const attached = !entries.length && !custom && onPraeciseAI(env.MODEL_BASE_URL ?? "")
    && env.MODEL_API_KEY?.startsWith("prk_") ? env.MODEL_API_KEY : undefined;
  const key = explicit || attached;
  if (!key) return [];
  // Paid Google calls require an approved personal account. A project
  // credential has no personal approval, even when supplied as the main key.
  const project = key.startsWith("prk_");
  if (project && (custom || deciding)) return [];
  const memory = env.PRAECISE_AI_EMBEDDINGS === "1";
  let provider: ModelProvider;
  if (custom) provider = { ...CUSTOM };
  else if (project) provider = {
    speaks: "chat", fast: "praecise-chat", batch: false, cache: false, uploads: false,
    ...(memory ? { embeds: "praecise-embed" } : {}),
  };
  else if (deciding) provider = { speaks: DECIDE, fast: "praecise-ai-decide" };
  else provider = { ...CLOUD, ...(memory ? { embeds: "praecise-ai-embed" } : {}) };
  return [{
    name: "praecise",
    provider,
    apiKey: key,
    baseUrl: custom ? gateway : AI_CHAT,
    credentialEnv: explicit ? "PRAECISE_API_KEY" : "MODEL_API_KEY",
    viaCloud: true,
  }];
}

/** The endpoints that answer typed decisions and can be reached, in preference order. */
export const chooseDeciders = (providers: Record<string, ModelProvider> | undefined, env: Env): Chosen[] =>
  chooseProviders(providers, env, undefined, true);

/**
 * The single best provider, kept for callers that want one endpoint rather than a
 * ladder — `praecise doctor` reporting what an app is configured against, and anything
 * asking "who would answer this" rather than "who might".
 */
export function chooseProvider(
  providers: Record<string, ModelProvider> | undefined,
  env: Env,
  prefer?: string,
): Chosen | undefined {
  return chooseProviders(providers, env, prefer)[0];
}

/**
 * Why nothing resolved, one line per endpoint the app declared.
 *
 * Empty when the app declared none, and that emptiness is load-bearing: an app
 * with no endpoints has never been configured, which is a first run. An app with
 * endpoints and no rungs was configured and is unreachable, which is a broken
 * deployment — and the two must not look alike to anything downstream, because
 * only one of them is safe to answer with a placeholder.
 */
export function unreachableEndpoints(
  providers: Record<string, ModelProvider> | undefined,
  env: Env,
): string[] {
  return Object.entries(providers ?? {}).filter(([, provider]) => provider.speaks !== DECIDE).map(([name, provider]) =>
    !provider.url
      ? `"${name}" declares no \`url\``
      : `"${name}" needs ${credentialFor(name, provider)} to be set${
          env[credentialFor(name, provider)] ? " to something non-empty" : ""
        }`,
  );
}

/**
 * The models each quality is allowed to use, cheapest first.
 *
 * This says how much room there is, not where in it a request lands. Nothing
 * here decides which rung answers: the router does that per request, and more
 * quality means more room for it to work in.
 */
const LADDER: Record<Quality, Quality[]> = {
  fast: ["fast"],
  balanced: ["fast", "balanced"],
  best: ["fast", "balanced", "best"],
};

/** The rung whose model a rung runs on, falling back towards whatever the provider did name. */
function namedFor(provider: ModelProvider, rung: Quality): Quality | undefined {
  return ([rung, "balanced", "best", "fast"] as const).find((key) => {
    const model = provider[key];
    return typeof model === "string" && model.length > 0;
  });
}

export interface PlanModelsOptions {
  env: Env;
  quality: Quality;
  /** Declared providers, in preference order. */
  providers?: Record<string, ModelProvider>;
  /** Force one by name. */
  prefer?: string;
}

/**
 * Turn a quality setting into the concrete rungs to walk. Returns an empty
 * array when nothing is configured — callers fall back to offline mode.
 */
export function planModels(options: PlanModelsOptions): Rung[] {
  const chosen = chooseProviders(options.providers, options.env, options.prefer);
  if (!chosen.length) return [];

  const rungs: Rung[] = [];
  // Two endpoints may serve a model of the same name and they are not the same rung, so
  // what makes a rung distinct includes WHERE it is. Keyed on the endpoint rather than the
  // provider's name because renaming an entry in the config should not change the ladder.
  const seen = new Set<string>();

  // Provider-major: every rung of the first endpoint, then every rung of the next. Tier
  // ordering across endpoints would interleave a dear vendor's cheap model with a cheap
  // vendor's dear one, and "cheapest first" stops meaning anything the moment the rungs
  // being compared are priced by different people.
  for (const entry of chosen) {
    const { provider } = entry;
    const wire = provider.speaks ?? "chat";
    const depth = provider.thinking ?? (wire === "messages" ? "budget" : "none");

    for (const tier of LADDER[options.quality]) {
      const named = namedFor(provider, tier);
      const model = named ? provider[named] : undefined;
      if (!model) continue;
      const price = priceFor(provider.prices, named);

      // A provider that names one model must not be given three rungs of it.
      // Climbing to the same model buys nothing, and the router would spend a
      // request finding that out. Asking it for more depth is a real difference,
      // so that counts as a rung where the endpoint takes such a request at all.
      // The fast rung declines depth BY DEFINITION — an author who asked for fast did not
      // ask for thinking — and that is also what lets one named model become two rungs
      // without the router paying a request to discover they are the same.
      //
      // The consequence is worth knowing: escalating along depth before crossing to another
      // model cannot happen ON a fast rung, because there is no headroom there to climb
      // into. It works from the middle rung up. Raising this is not a one-line change —
      // a non-thinking endpoint may reject a depth argument outright, and the key below
      // decides how many rungs a single-model provider gets — so it is a decision about
      // what "fast" promises, not a tuning constant.
      const effort = tier === "fast" ? 0 : 1;
      const key = `${entry.baseUrl}\u0000${model}\u0000${depth === "none" ? "" : String(effort)}`;
      if (seen.has(key)) continue;
      seen.add(key);

      rungs.push({
        provider: entry.name,
        wire,
        model,
        baseUrl: entry.baseUrl,
        apiKey: entry.apiKey,
        credentialEnv: entry.credentialEnv,
        // Carried per rung rather than looked up later: two endpoints in one ladder may
        // want different headers, and a rung is what a request is actually sent against.
        credentialHeader: provider.credentialHeader,
        headers: provider.headers,
        body: provider.body,
        tier,
        effort,
        depth,
        ...(provider.levels?.length ? { levels: provider.levels } : {}),
        ...(provider.output ? { output: provider.output } : {}),
        ...(provider.cache === false ? { cache: false } : {}),
        ...(provider.takes ? { takes: provider.takes } : {}),
        ...(provider.uploads !== undefined ? { uploads: provider.uploads } : {}),
        ...(provider.batch === false ? { batch: false } : {}),
        ...(provider.realtime ? { realtime: provider.realtime } : {}),
        ...(price ? { price } : {}),
        ...(provider.computer ? { computer: provider.computer } : {}),
        tools: provider.tools ?? true,
        room: provider.room ?? ROOM,
      });
    }
  }
  return rungs;
}
