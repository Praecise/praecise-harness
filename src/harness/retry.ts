/**
 * When to ask an endpoint again, shared by everything that talks to one: a ladder rung and a decision.
 */

import { ProviderError } from "./types.js";

/** The longest an endpoint's own "try again in" is honoured for. Past this, another model is quicker. */
export const PATIENCE_MS = 30_000;

/**
 * Whether a failure says "not now" rather than "not this model".
 *
 * A rate limit and a server fault are both temporary properties of an endpoint, not
 * judgements about a rung's competence. Treating them as a reason to climb inverts the
 * economics of the whole ladder: load is exactly when limits are hit, so the cheap rung
 * sheds traffic to the expensive one at the busiest moment, and the bill arrives having
 * been caused by the mechanism meant to control it.
 */
export function transient(error: unknown): boolean {
  if (!(error instanceof ProviderError)) return false;
  // A limit that is about money rather than about the moment does not clear by waiting,
  // and an endpoint that sends one says so in words and sends no time to wait.
  if (error.status === 429 && !error.retryAfter && /spend_limit|insufficient_quota|billing/i.test(error.body)) {
    return false;
  }
  return error.status === 429 || (error.status >= 500 && error.status < 600);
}

/** Attempts against one rung before its failure counts as the rung's, not the moment's. */
export const RETRIES = 2;

/**
 * How long to wait before the first of those.
 *
 * Deliberately short — this default assumes a rate limit clearing, not an outage being
 * waited out, and a request holding a user is not the place to be patient. A deployment
 * whose endpoint is busy for a different reason says so in `limits.retryDelay`: an
 * endpoint that serves one request at a time is busy for as long as the one ahead takes,
 * which is nothing like the same scale.
 */
export const BACKOFF_MS = 200;

/**
 * How long to wait, doubling, with jitter.
 *
 * Jitter is not decoration: without it every request that hit the same limit retries at
 * the same instant and rebuilds the spike that caused it.
 */
export const backoff = (attempt: number, base: number): number =>
  base * 2 ** attempt * (0.5 + Math.random());
