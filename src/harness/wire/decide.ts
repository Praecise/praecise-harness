/**
 * The "decide" shape: typed questions in, calibrated probabilities out, no generated text.
 *
 * This is not a conversation, so it is not a `ChatAdapter` and is never on a ladder. It is
 * the System One request: `POST {url}/v1/systemone` with a `state` and a map of named
 * questions, answered with one answer per name. TypeSafe serves it, so do the open
 * decision models (Strands Decider heads and the like) and the Praecise engine's decide
 * route; an endpoint that does is written in the config as `speaks: "decide"`.
 *
 * Three question types are spoken: `choice` (one of several options, a probability for
 * each), `score` (ordered levels, a probability for each) and `noul` (yes or no, the
 * probability of yes). Box and images are out of scope here.
 *
 * It rides the same wire code as every other shape: the credential goes where the
 * endpoint said, declared headers and `body` fields merge the same way, a clock is on
 * the request, and a refusal is a `ProviderError` that says how long to wait.
 */

import { AI_ROOT, onPraeciseAI } from "../../compile/cloud-models.js";
import type { Endpoint } from "./http.js";
import { bearer, send } from "./http.js";

/** The name an endpoint writes in `speaks` to say it answers typed decisions. */
export const DECIDE = "decide";

/** One of several options. `options` may carry a description for each, keyed by option. */
export interface ChoiceQuestion {
  type: "choice";
  instructions?: string;
  options: string[] | Record<string, string>;
}

/** Ordered levels, lowest first. The answer is the expected level. */
export interface ScoreQuestion {
  type: "score";
  instructions?: string;
  levels: string[];
}

/** Yes or no. `criteria` says what each answer means, where it is not obvious. */
export interface NoulQuestion {
  type: "noul";
  instructions?: string;
  criteria?: { true?: string; false?: string };
}

export type DecideQuestion = ChoiceQuestion | ScoreQuestion | NoulQuestion;

/**
 * What an endpoint may say about its own answer, beside the answer. All optional: an
 * endpoint that says none of it is read exactly as before.
 */
export interface DecideSignals {
  /** The endpoint judged its own answer too unsure to act on (wire `abstain`). */
  abstain?: boolean;
  /** How likely its top option was, 0 to 1 (wire `top_probability`). */
  topProbability?: number;
  /** A digest binding the answer to the weights, state, question and probabilities (wire `decision_digest`). */
  digest?: string;
}

export interface ChoiceAnswer extends DecideSignals {
  type: "choice";
  choice: string;
  confidence: number;
  probabilities: Record<string, number>;
}

export interface ScoreAnswer extends DecideSignals {
  type: "score";
  score: number;
  confidence: number;
  probabilities: Record<string, number>;
  legend?: Record<string, string>;
}

export interface NoulAnswer extends DecideSignals {
  type: "noul";
  /** The probability the answer is yes, 0 to 1. */
  noul: number;
}

export type DecideAnswer = ChoiceAnswer | ScoreAnswer | NoulAnswer;

export interface DecideUsage {
  inputTokens: number;
  outputTokens: number;
  /** Input tokens the endpoint says it did not process again, where it says (wire `reused_tokens`). */
  reusedTokens?: number;
}

export interface Decided {
  model: string;
  answers: Record<string, DecideAnswer>;
  usage: DecideUsage;
}

/** Where the request goes and what it carries: an `Endpoint` plus the model and the fields the provider declared. */
export interface DecideRequest extends Endpoint {
  model: string;
  state: unknown;
  questions: Record<string, DecideQuestion>;
  /** Fields the endpoint needs that the protocol does not name. Under what the wire built. */
  body?: Record<string, unknown>;
}

/** Where this surface lives, given whatever base URL an app configured. A base naming a version is used as it stands. */
export function urlFor(baseUrl: string): string {
  if (onPraeciseAI(baseUrl)) return AI_ROOT + "/decisions";
  const root = baseUrl.replace(/\/+$/, "");
  return /\/v\d[^/]*$/.test(root) ? `${root}/systemone` : `${root}/v1/systemone`; // no-v1: third-party (model provider wire)
}

/** A question as the endpoint takes it. Options become the `criteria` object the protocol names. */
function wireQuestion(question: DecideQuestion): Record<string, unknown> {
  const instructions = question.instructions === undefined ? {} : { instructions: question.instructions };
  if (question.type === "choice") {
    const criteria = Array.isArray(question.options)
      ? Object.fromEntries(question.options.map((option) => [option, option]))
      : question.options;
    return { type: "choice", ...instructions, criteria };
  }
  if (question.type === "score") return { type: "score", ...instructions, criteria: question.levels };
  return { type: "noul", ...instructions, ...(question.criteria ? { criteria: question.criteria } : {}) };
}

const num = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) ? value : undefined;

function numbers(value: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (typeof value === "object" && value !== null) {
    for (const [key, p] of Object.entries(value)) {
      const n = num(p);
      if (n !== undefined) out[key] = n;
    }
  }
  return out;
}

/** What the endpoint said about its own answer. A field of the wrong type is left out, never guessed. */
function signalsOf(answer: Record<string, unknown>): DecideSignals {
  const top = num(answer.top_probability);
  return {
    ...(answer.abstain === true ? { abstain: true } : {}),
    ...(top !== undefined ? { topProbability: top } : {}),
    ...(typeof answer.decision_digest === "string" && answer.decision_digest ? { digest: answer.decision_digest } : {}),
  };
}

/** One answer, read strictly: an answer missing the field its type promises is a failure, not a guess. */
function answerOf(name: string, raw: unknown): DecideAnswer {
  const answer = (typeof raw === "object" && raw !== null ? raw : {}) as Record<string, unknown>;
  if (answer.type === "choice" && typeof answer.choice === "string") {
    return {
      type: "choice",
      choice: answer.choice,
      confidence: num(answer.confidence) ?? 0,
      probabilities: numbers(answer.probabilities),
      ...signalsOf(answer),
    };
  }
  const score = num(answer.score);
  if (answer.type === "score" && score !== undefined) {
    return {
      type: "score",
      score,
      confidence: num(answer.confidence) ?? 0,
      probabilities: numbers(answer.probabilities),
      ...(typeof answer.legend === "object" && answer.legend !== null
        ? { legend: answer.legend as Record<string, string> }
        : {}),
      ...signalsOf(answer),
    };
  }
  const yes = num(answer.noul);
  if (answer.type === "noul" && yes !== undefined) return { type: "noul", noul: yes, ...signalsOf(answer) };
  throw new Error(`the decide endpoint's answer to "${name}" is not an answer this framework reads`);
}

/** Ask the questions once, on a clock. Retrying is the caller's, as it is for a conversation. */
export async function decideWire(request: DecideRequest): Promise<Decided> {
  const cloud = onPraeciseAI(request.baseUrl);
  const body = {
    ...request.body,
    model: request.model,
    ...(cloud
      ? { input: typeof request.state === "string" ? request.state : JSON.stringify(request.state) }
      : { state: request.state }),
    questions: Object.fromEntries(Object.entries(request.questions).map(([name, q]) => [name, wireQuestion(q)])),
  };
  const response = await send(DECIDE, request, urlFor(request.baseUrl), {
    method: "POST",
    headers: { ...bearer(request), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const payload = (await response.json()) as {
    model?: string;
    answers?: Record<string, unknown>;
    usage?: { input_tokens?: number; output_tokens?: number; reused_tokens?: number; prompt_tokens?: number; completion_tokens?: number };
  };
  const answers: Record<string, DecideAnswer> = {};
  for (const name of Object.keys(request.questions)) {
    if (!payload.answers || !(name in payload.answers)) {
      throw new Error(`the decide endpoint did not answer the question "${name}"`);
    }
    answers[name] = answerOf(name, payload.answers[name]);
  }
  return {
    model: payload.model ?? request.model,
    answers,
    usage: {
      inputTokens: payload.usage?.input_tokens ?? payload.usage?.prompt_tokens ?? 0,
      outputTokens: payload.usage?.output_tokens ?? payload.usage?.completion_tokens ?? 0,
      ...(num(payload.usage?.reused_tokens) !== undefined ? { reusedTokens: payload.usage!.reused_tokens! } : {}),
    },
  };
}
