/**
 * How Praecise Cloud proves a request to an app it hosts.
 *
 * The platform holds one secret per project and sends it in no request: each call
 * carries a timestamp and `sha256=` + HMAC(secret, `${timestamp}.${METHOD} ${path}.${body}`).
 * The app checks the signature, that the timestamp is within five minutes, and
 * nothing else about the caller. The secret is `PRAECISE_PLATFORM_SECRET`; where it
 * is not set the platform routes answer 404, so an app run anywhere else exposes none.
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export const TIMESTAMP_HEADER = "x-praecise-timestamp";
export const SIGNATURE_HEADER = "x-praecise-signature";
export const SKEW_SECONDS = 300;

export function signRequest(secret: string, timestamp: string, method: string, path: string, body: string): string {
  return "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${method.toUpperCase()} ${path}.${body}`).digest("hex");
}

export function verifyRequest(
  secret: string,
  input: { timestamp: unknown; signature: unknown; method: string; path: string; body: string; now?: number },
): boolean {
  const { timestamp, signature } = input;
  if (typeof timestamp !== "string" || typeof signature !== "string" || !/^\d{1,12}$/.test(timestamp)) return false;
  const now = Math.floor((input.now ?? Date.now()) / 1000);
  if (Math.abs(now - Number(timestamp)) > SKEW_SECONDS) return false;
  const want = Buffer.from(signRequest(secret, timestamp, input.method, input.path, input.body));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}
