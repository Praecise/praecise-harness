/**
 * Using decisions: typed questions answered with calibrated probabilities.
 *
 * The division of labour is deliberate. An endpoint that `speaks: "decide"` SERVES a
 * decision model: one state and some typed questions in, one forward pass, probabilities
 * out. What to do with them is policy, and policy belongs here, above the endpoint: which
 * option to take, where the line for "unsure" is, when a stronger model is worth paying
 * for, which rung or endpoint a request goes to.
 *
 * Nothing in this file knows an endpoint. `deciderFor` finds the first reachable provider
 * that declared `speaks: "decide"`, the way `embedderFor` finds one that embeds.
 */

import type { DecideStep, ModelProvider, Quality, Step, WhenStep } from "../define.js";
import { chooseDeciders, type Env } from "../compile/models.js";
import { backoff, BACKOFF_MS, PATIENCE_MS, RETRIES, transient } from "./retry.js";
import { ProviderError } from "./types.js";
import { decideWire, type Decided, type DecideQuestion } from "./wire/decide.js";

/** What a decider is asked: one state, named questions. Every question sees the same state. */
export interface DecideCall {
  state: unknown;
  questions: Record<string, DecideQuestion>;
  signal?: AbortSignal;
}

/** Asks an endpoint that decides. Retries a busy endpoint; any other failure is the caller's. */
export type Decider = (call: DecideCall) => Promise<Decided>;

/** How a busy decision endpoint is asked again. The app's `limits.retries` and `limits.retryDelay`. */
export interface DecideRetries {
  retries?: number;
  retryDelay?: number;
}

/**
 * A decider for the first reachable endpoint that speaks `decide`, or none.
 *
 * Credentials, headers, declared `body` fields and the clock are the endpoint's own and
 * are handled by the same wire code every other shape uses. The model is the provider's
 * `fast`, else `balanced`, else `best`: a decision endpoint serves one, and naming it
 * under any of the three is the same as naming it under all.
 */
export function deciderFor(
  providers: Record<string, ModelProvider> | undefined,
  env: Env,
  fetchImpl: typeof fetch,
  limits: DecideRetries = {},
): Decider | undefined {
  const chosen = chooseDeciders(providers, env)[0];
  if (!chosen) return undefined;
  const { provider, apiKey, baseUrl } = chosen;
  const model = provider.fast ?? provider.balanced ?? provider.best;
  if (!model) return undefined;
  const retries = limits.retries ?? RETRIES;
  const delay = limits.retryDelay ?? BACKOFF_MS;

  return async (call) => {
    for (let tried = 0; ; tried++) {
      try {
        return await decideWire({
          baseUrl,
          apiKey,
          ...(provider.credentialHeader ? { credentialHeader: provider.credentialHeader } : {}),
          ...(provider.headers ? { headers: provider.headers } : {}),
          ...(provider.body ? { body: provider.body } : {}),
          ...(call.signal ? { signal: call.signal } : {}),
          fetch: fetchImpl,
          model,
          state: call.state,
          questions: call.questions,
        });
      } catch (error) {
        if (!transient(error) || tried >= retries) throw error;
        const asked = error instanceof ProviderError ? error.retryAfter : undefined;
        await new Promise((resume) => setTimeout(resume, asked ? Math.min(asked, PATIENCE_MS) : backoff(tried, delay)));
      }
    }
  };
}

/** What a decision is asked. */
export interface DecideSpec {
  /** What the decision is about: text, or any JSON the endpoint reads as state. */
  state: unknown;
  /** The options, or each with what it means. */
  options: string[] | Record<string, string>;
  /** What is being decided, in a sentence. */
  instructions?: string;
  signal?: AbortSignal;
}

/**
 * A decision: the option taken and how sure the endpoint was of every one.
 *
 * Plain data on purpose. A workflow records it in the run, so a resume reads it back and
 * does not ask again, and the probabilities are there for whatever threshold the caller
 * wants to hold the choice to.
 */
export interface DecidedChoice<Option extends string = string> {
  choice: Option;
  probabilities: Record<string, number>;
  confidence: number;
  model: string;
}

/** `decide` as an agent's function or an app is handed it: bound to the endpoint, taking only the question. */
export type Decide = <Option extends string = string>(spec: DecideSpec) => Promise<DecidedChoice<Option>>;

const NONE =
  "no endpoint that decides is reachable: declare one under `models` with `speaks: \"decide\"` and its credential";

const QUESTION = "decision";

/** Ask for one typed choice. The option returned is always one of those offered. */
export async function decide<Option extends string = string>(
  decider: Decider | undefined,
  spec: DecideSpec,
): Promise<DecidedChoice<Option>> {
  if (!decider) throw new Error(NONE);
  const offered = Array.isArray(spec.options) ? spec.options : Object.keys(spec.options);
  if (offered.length < 2) throw new Error("a decision needs at least two options");
  const decided = await decider({
    state: spec.state,
    questions: {
      [QUESTION]: {
        type: "choice",
        ...(spec.instructions !== undefined ? { instructions: spec.instructions } : {}),
        options: spec.options,
      },
    },
    ...(spec.signal ? { signal: spec.signal } : {}),
  });
  const answer = decided.answers[QUESTION];
  if (answer?.type !== "choice") throw new Error("the decide endpoint did not answer with a choice");
  if (!offered.includes(answer.choice)) {
    throw new Error(`the decide endpoint chose "${answer.choice}", which is not one of ${offered.join(", ")}`);
  }
  return {
    choice: answer.choice as Option,
    probabilities: answer.probabilities,
    confidence: answer.confidence,
    model: decided.model,
  };
}

/** Bind a decider so the question is all that is left to say. Undefined where no endpoint decides. */
export const decides = (decider: Decider | undefined): Decide =>
  ((spec: DecideSpec) => decide(decider, spec)) as Decide;

/** Ask a yes-or-no question and get the probability of yes. */
export async function probability(
  decider: Decider | undefined,
  spec: { state: unknown; instructions: string; signal?: AbortSignal },
): Promise<number> {
  if (!decider) throw new Error(NONE);
  const decided = await decider({
    state: spec.state,
    questions: { [QUESTION]: { type: "noul", instructions: spec.instructions } },
    ...(spec.signal ? { signal: spec.signal } : {}),
  });
  const answer = decided.answers[QUESTION];
  if (answer?.type !== "noul") throw new Error("the decide endpoint did not answer with a yes-or-no probability");
  return answer.noul;
}

/** The probability of yes at which an answer is judged to need the next rung, unless the app says otherwise. */
export const ESCALATE_ABOVE = 0.5;

/**
 * Whether an answer needs a stronger model, as a decision model judges it.
 *
 * One forward pass over the request and the answer, in place of asking the same model
 * again and comparing: no generated text, and the same cost whatever the answer's length.
 */
export async function needsStronger(
  decider: Decider,
  turn: { asked: string; answer: string; above?: number; signal?: AbortSignal },
): Promise<{ escalate: boolean; probability: number }> {
  const p = await probability(decider, {
    state: { request: turn.asked, answer: turn.answer },
    instructions:
      "Is this answer wrong, incomplete or unreliable enough that a stronger model should answer the request instead?",
    ...(turn.signal ? { signal: turn.signal } : {}),
  });
  return { escalate: p >= (turn.above ?? ESCALATE_ABOVE), probability: p };
}

/** What a router helper hands back: the decision, and the options to ask with. */
export interface Routed<Fragment> {
  decision: DecidedChoice;
  ask: Fragment;
}

const TIERS: Record<Quality, string> = {
  fast: "a small, quick model is enough",
  balanced: "a mid-sized model is needed",
  best: "the strongest model is needed",
};

/**
 * Pick a rung before the call. The result is the `floor` and `ceiling` of an ask, both
 * the rung chosen, so the request starts there and goes no higher.
 *
 * A bound on what the agent already declared, never a way past it: a rung the agent does
 * not have is the nearest it does, exactly as for a caller that names one.
 */
export async function pickRung(
  decideWith: Decide,
  spec: { state: unknown; instructions?: string; rungs?: Quality[]; signal?: AbortSignal },
): Promise<Routed<{ floor: Quality; ceiling: Quality }>> {
  const rungs = spec.rungs ?? (["fast", "balanced", "best"] as Quality[]);
  const decision = await decideWith<Quality>({
    state: spec.state,
    instructions: spec.instructions ?? "Which model does this request need?",
    options: Object.fromEntries(rungs.map((rung) => [rung, TIERS[rung]])),
    ...(spec.signal ? { signal: spec.signal } : {}),
  });
  return { decision, ask: { floor: decision.choice, ceiling: decision.choice } };
}

/**
 * Pick an endpoint before the call, by the name it has under `models`. The result is the
 * `endpoint` of an ask, which keeps only the rungs that endpoint serves.
 */
export async function pickEndpoint(
  decideWith: Decide,
  spec: { state: unknown; endpoints: Record<string, string>; instructions?: string; signal?: AbortSignal },
): Promise<Routed<{ endpoint: string }>> {
  const decision = await decideWith({
    state: spec.state,
    instructions: spec.instructions ?? "Which endpoint should answer this request?",
    options: spec.endpoints,
    ...(spec.signal ? { signal: spec.signal } : {}),
  });
  return { decision, ask: { endpoint: decision.choice } };
}

/**
 * A decision and the branch it takes, as two steps to spread into a workflow's `steps`.
 *
 * The first is a `decide` step with this id; the second a `when` step, `<id>_branch`,
 * over `{{<id>.choice}}`, with one case per option. The decision is a step's output like
 * any other, so a run resumed after it reads it back from the run and does not ask again.
 * The options are the keys of `is` unless given, and an option without a case takes
 * `otherwise`, or nothing. In a workflow that names `after`, pass it here: the decision
 * waits for it and the branch waits for the decision.
 */
export function branchOn(spec: {
  id: string;
  /** What is being decided, in a sentence. */
  decide: string;
  /** What it is decided about. Interpolated. */
  state: string | Record<string, unknown>;
  is: Record<string, Step[]>;
  options?: string[] | Record<string, string>;
  otherwise?: Step[];
  after?: string[];
}): [DecideStep, WhenStep] {
  return [
    {
      id: spec.id,
      decide: spec.decide,
      state: spec.state,
      options: spec.options ?? Object.keys(spec.is),
      ...(spec.after ? { after: spec.after } : {}),
    },
    {
      id: `${spec.id}_branch`,
      when: `{{${spec.id}.choice}}`,
      is: spec.is,
      ...(spec.otherwise ? { otherwise: spec.otherwise } : {}),
      ...(spec.after ? { after: [spec.id] } : {}),
    },
  ];
}
