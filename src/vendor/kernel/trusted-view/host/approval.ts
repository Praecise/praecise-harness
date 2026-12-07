// SPDX-License-Identifier: MIT OR Apache-2.0
// A trusted-view decision as the approval of one action at an enforcement point (spec/TRUSTED-VIEW.md, section 5).
//
// An enforcement point (an agent framework, a guard in front of tool calls, a policy engine) holds an action and
// names it by a digest: the SHA-256 of the action in canonical form. The action is the `transaction` the view
// showed. A decision releases the action only if it passes the host checks, says `approved`, carries the nonce
// of the hold, and its `transaction_sha256` equals the digest.
//
// The decision does not prove which view made it (the announced key is not anchored), so the enforcement point
// keeps its own authentication of the person. Runs wherever WebCrypto does (browsers, Node, workers).

import { canonicalJson, sha256Hex, verifyDecision, type DecisionResult, type ResultMessage } from "./view.ts";

export type ApprovalCheck = { ok: true; result: DecisionResult } | { ok: false; reason: "signature" | "key" | "nonce" | "shape" | "digest" | "decision" };

/** The digest an enforcement point holds for an action: SHA-256 of its canonical form. Rejects if the action has no canonical form (a non-integer number, for one). */
export async function actionDigest(action: Record<string, unknown>): Promise<string> {
  return sha256Hex(canonicalJson(action));
}

/**
 * Checks a signed answer of the view as the approval of the action named by `digest`.
 * `announcedKey` is the key the view announced when it loaded, when the enforcement point was told it; without
 * it the signature is checked under the key the answer carries.
 */
export async function verifyApproval(m: ResultMessage, expect: { nonce: string; digest: string; announcedKey?: string }): Promise<ApprovalCheck> {
  const checked = await verifyDecision(m, { nonce: expect.nonce, announcedKey: expect.announcedKey ?? (typeof m?.public_key === "string" ? m.public_key : "") });
  if (!checked.ok) return { ok: false, reason: checked.reason === "transaction" || checked.reason === "descriptor" ? "shape" : checked.reason };
  if (!/^[0-9a-f]{64}$/.test(expect.digest) || checked.result.transaction_sha256 !== expect.digest) return { ok: false, reason: "digest" };
  if (checked.result.decision !== "approved") return { ok: false, reason: "decision" };
  return { ok: true, result: checked.result };
}
