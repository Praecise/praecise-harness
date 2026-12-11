/** E. Signed owner delegation: an agent that asks a person anything carries a certificate from its owner. Mismatch blocks approval. */
import { createPublicKey, verify, sign, type KeyObject } from "node:crypto";
import { lookalikeOf } from "./lookalike.js";

export interface DelegationCert { agentId: string; ownerId: string; agentKey: string; issuedAt: number; notAfter: number; serial: string }
const body = (c: DelegationCert): Buffer => Buffer.from(JSON.stringify([c.agentId, c.ownerId, c.agentKey, c.issuedAt, c.notAfter, c.serial]));
export const signCert = (c: DelegationCert, ownerPrivate: KeyObject): string => sign(null, body(c), ownerPrivate).toString("base64url");

export type Badge = { status: "verified"; agentId: string; ownerId: string } | { status: "blocked"; reason: "unsigned" | "bad_signature" | "wrong_owner" | "wrong_agent" | "revoked" | "expired" | "unknown_owner" | "lookalike_agent" };
export interface Directory { ownerKey(ownerId: string): KeyObject | undefined; revoked(serial: string): boolean; agentNames(): readonly string[] }

export function checkDelegation(claim: { agentId: string; ownerId: string }, cert: DelegationCert | undefined, sig: string | undefined, dir: Directory, now = Date.now()): Badge {
  if (!cert || !sig) return { status: "blocked", reason: "unsigned" };
  const key = dir.ownerKey(cert.ownerId);
  if (!key) return { status: "blocked", reason: "unknown_owner" };
  let sigOk = false;
  try { sigOk = verify(null, body(cert), key, Buffer.from(sig, "base64url")); } catch { sigOk = false; }
  if (!sigOk) return { status: "blocked", reason: "bad_signature" };
  if (cert.ownerId !== claim.ownerId) return { status: "blocked", reason: "wrong_owner" };
  if (cert.agentId !== claim.agentId) return { status: "blocked", reason: "wrong_agent" };
  if (dir.revoked(cert.serial)) return { status: "blocked", reason: "revoked" };
  if (now > cert.notAfter || now < cert.issuedAt) return { status: "blocked", reason: "expired" };
  return { status: "verified", agentId: cert.agentId, ownerId: cert.ownerId };
}
/** For an agent name that has no valid certificate: is it imitating a registered one? */
export const agentLookalike = (name: string, dir: Directory): string | undefined => lookalikeOf(name, dir.agentNames());
export { createPublicKey };
