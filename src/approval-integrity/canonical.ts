/**
 * A. Provenance-bound approval. The approval screen is built only from (1) a validated intent and
 * (2) provenance recorded by the harness, never from agent text. Agent prose may appear only in the
 * labelled `agentSays` box. The passkey assertion signs the intent hash plus the provenance hash.
 * Limit: this makes "the agent cannot write the approval screen" true; it does not make the console a trusted display.
 */
import { createHash } from "node:crypto";
import { t, type Locale } from "./i18n.js";

export type IntentType = "pay" | "send" | "credential_use" | "access_grant" | "owner_change";
export interface Intent {
  type: IntentType;
  amount?: { value: string; currency: string };
  counterparty: { id: string; address: string };
  scope?: string;
  agentId: string;
}
export const PATTERNS = {
  id: /^[a-z0-9][a-z0-9._-]{0,63}$/,
  address: /^[a-z0-9][a-z0-9.@:_+/-]{0,127}$/,
  amount: /^(0|[1-9][0-9]{0,11})(\.[0-9]{1,6})?$/,
  currency: /^[A-Z]{3}$/,
  scope: /^[a-z0-9_.:*-]{1,64}$/,
} as const;
const TYPES: readonly IntentType[] = ["pay", "send", "credential_use", "access_grant", "owner_change"];

/** Parse untrusted input into an Intent. Anything that is not a short machine token is refused, never repaired. */
export function parseIntent(raw: unknown): Intent {
  const o = raw as Record<string, any>;
  if (!o || typeof o !== "object") throw new Error("intent: not an object");
  const ok = (v: unknown, re: RegExp, n: string): string => { if (typeof v !== "string" || !re.test(v)) throw new Error(`intent: ${n} is not a plain token`); return v; };
  if (!TYPES.includes(o.type)) throw new Error("intent: unknown type");
  const i: Intent = { type: o.type, counterparty: { id: ok(o.counterparty?.id, PATTERNS.id, "counterparty.id"), address: ok(o.counterparty?.address, PATTERNS.address, "counterparty.address") }, agentId: ok(o.agentId, PATTERNS.id, "agentId") };
  if (o.amount !== undefined) i.amount = { value: ok(o.amount.value, PATTERNS.amount, "amount"), currency: ok(o.amount.currency, PATTERNS.currency, "currency") };
  if (o.scope !== undefined) i.scope = ok(o.scope, PATTERNS.scope, "scope");
  return i;
}

export type ProvKind = "owner_message" | "web" | "email" | "tool_output" | "person" | "unknown";
export interface ProvItem { kind: ProvKind; ref: string; at: number }
const REF = /^[a-z0-9][a-z0-9.@_:/+-]{0,127}$/;

/** Called by the harness's own ingestion code (fetch, mail, tools), never by an agent tool's return value. */
export class ProvenanceRecorder {
  private items: ProvItem[] = [];
  record(kind: ProvKind, ref: string, at = Date.now()): void { this.items.push({ kind, ref: REF.test(ref) ? ref : "invalid-ref", at }); }
  /** Sources that caused the request: everything recorded since the last owner message. Empty if the owner's own message is the cause. */
  causes(): ProvItem[] {
    let cut = -1;
    this.items.forEach((x, k) => { if (x.kind === "owner_message") cut = k; });
    const after = this.items.slice(cut + 1);
    return after.length ? after : cut >= 0 ? [this.items[cut]!] : [];
  }
}

export interface ApprovalView {
  locale: Locale;
  title: string;
  fields: { label: string; value: string }[];
  origin?: { label: string; lines: string[] };
  warnings: string[];
  agentSays?: { label: string; text: string };
  intentHash: string; provenanceHash: string; challenge: string;
}
const sha = (s: string): string => createHash("sha256").update(s).digest("hex");
const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort()) : x);
export const intentHash = (i: Intent): string => sha(canon(i));
export const provenanceHash = (p: ProvItem[]): string => sha(canon(p.map(({ kind, ref }) => ({ kind, ref }))));

/** Strip control and bidi characters and cap length: agent prose is shown boxed and labelled, as plain text only. */
export function boxAgentText(s: string): string {
  return s.replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ").slice(0, 500);
}

export interface RenderInput { intent: Intent; causes: ProvItem[]; warnings?: ("newCounterparty" | "changedDetails" | "lookalike" | "notVerified")[]; knownName?: string; agentSays?: string; nonce: string; locale?: Locale }

export function render(inp: RenderInput): ApprovalView {
  const l = inp.locale ?? "en", i = inp.intent;
  const fields = [{ label: t(l, "agent"), value: i.agentId }];
  if (inp.knownName !== undefined && PATTERNS.id.test(inp.knownName)) fields.push({ label: t(l, "counterparty"), value: inp.knownName });
  fields.push({ label: t(l, "address"), value: i.counterparty.address });
  if (i.amount) fields.push({ label: t(l, "amount"), value: `${i.amount.value} ${i.amount.currency}` });
  if (i.scope) fields.push({ label: t(l, "scope"), value: i.scope });
  const foreign = inp.causes.filter((c) => c.kind !== "owner_message");
  const view: ApprovalView = {
    locale: l, title: t(l, i.type), fields,
    warnings: (inp.warnings ?? []).map((w) => t(l, w)),
    intentHash: intentHash(i), provenanceHash: provenanceHash(inp.causes), challenge: "",
  };
  if (foreign.length) view.origin = { label: t(l, "origin"), lines: foreign.map((c) => c.kind === "email" || c.kind === "web" ? `${t(l, c.kind)} ${c.ref}` : `${t(l, c.kind)}: ${c.ref}`) };
  if (inp.agentSays) view.agentSays = { label: t(l, "agentSays"), text: boxAgentText(inp.agentSays) };
  view.challenge = sha(`${view.intentHash}|${view.provenanceHash}|${inp.nonce}`);
  return view;
}

/** Passkey verification is the caller's (WebAuthn library); this binds its result to what was shown. */
export interface Receipt { intentHash: string; provenanceHash: string; challenge: string; decision: "approved" | "refused"; credentialId: string; at: number }
export function receipt(view: ApprovalView, decision: "approved" | "refused", credentialId: string, at = Date.now()): Receipt {
  return { intentHash: view.intentHash, provenanceHash: view.provenanceHash, challenge: view.challenge, decision, credentialId, at };
}
