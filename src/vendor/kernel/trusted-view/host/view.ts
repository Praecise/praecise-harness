// SPDX-License-Identifier: MIT OR Apache-2.0
/// <reference lib="dom" />
// Embeds the trusted view and checks the person's signed decision. Browser code, no dependencies.
//
//   const out = await openTrustedView({ container, request, viewOrigin });   // request: what the service signed
//   if (out.decision === "approved") { ...continue, for example with the passkey step... }
//
// What the page learns: the person's decision, signed by a key the view made when it loaded. The page cannot
// change the decision after it is signed, and cannot make the view show text the service did not sign.
// What it does not learn: that the key belongs to the genuine view. That key is not anchored anywhere yet, so a
// relying server must not treat the decision as proof by itself. Protocol: spec/TRUSTED-VIEW.md.


export interface Statement { descriptor: unknown; transaction: Record<string, unknown>; receipt: Record<string, any> }
export interface BundleRequest { descriptor: unknown; transaction: Record<string, unknown>; bundle: Record<string, any>; receipt_id?: string }
export type ViewRequest = Statement | BundleRequest;

export interface DecisionResult {
  v: 1; nonce: string; decision: "approved" | "rejected" | "invalid"; reason: string | null;
  receipt_id: string | null; descriptor_sha256: string | null; transaction_sha256: string | null; verifier_sha256: string | null;
}
export interface ResultMessage { type: "result"; result_canonical: string; signature: string; public_key: string }
export interface ViewDecision { decision: DecisionResult["decision"]; result: DecisionResult; publicKey: string; verifierSha256: string }

const te = new TextEncoder();
const fromB64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const hex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, "0")).join("");

/** Canonical JSON of the evidence format for what a transaction holds: strings, booleans, null, integers, arrays, objects. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v === "boolean" || typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number") { if (!Number.isSafeInteger(v)) throw new Error("only integers are canonical"); return String(v); }
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
  }
  throw new Error("not JSON");
}
export async function sha256Hex(text: string): Promise<string> { return hex(await crypto.subtle.digest("SHA-256", te.encode(text))); }

export type DecisionCheck = { ok: true; result: DecisionResult } | { ok: false; reason: "signature" | "key" | "nonce" | "shape" | "transaction" | "descriptor" };

/**
 * What the embedding page does with an answer: the signature, the key the view announced when it loaded, its own
 * nonce, and (when given) the hash of the transaction and descriptor it asked about.
 */
export async function verifyDecision(
  m: ResultMessage, expect: { nonce: string; announcedKey: string; transaction?: Record<string, unknown>; descriptor?: unknown },
): Promise<DecisionCheck> {
  if (m?.type !== "result" || typeof m.result_canonical !== "string" || typeof m.signature !== "string" || typeof m.public_key !== "string") return { ok: false, reason: "shape" };
  if (m.public_key !== expect.announcedKey) return { ok: false, reason: "key" };
  let signatureOk = false;
  try {
    const key = await crypto.subtle.importKey("raw", fromB64(m.public_key), { name: "ECDSA", namedCurve: "P-256" }, false, ["verify"]);
    signatureOk = await crypto.subtle.verify({ name: "ECDSA", hash: "SHA-256" }, key, fromB64(m.signature), te.encode(m.result_canonical));
  } catch { signatureOk = false; }
  if (!signatureOk) return { ok: false, reason: "signature" };
  let result: DecisionResult;
  try { result = JSON.parse(m.result_canonical) as DecisionResult; } catch { return { ok: false, reason: "shape" }; }
  if (result?.v !== 1 || !["approved", "rejected", "invalid"].includes(result.decision)) return { ok: false, reason: "shape" };
  if (result.nonce !== expect.nonce) return { ok: false, reason: "nonce" };
  if (expect.transaction !== undefined && result.transaction_sha256 !== (await sha256Hex(canonicalJson(expect.transaction)))) return { ok: false, reason: "transaction" };
  if (expect.descriptor !== undefined && result.decision !== "invalid" && result.descriptor_sha256 !== (await sha256Hex(canonicalJson(expect.descriptor)))) return { ok: false, reason: "descriptor" };
  return { ok: true, result };
}

export interface OpenOptions {
  container: HTMLElement;
  request: ViewRequest;
  /** Where the view is served from; the page accepts messages from nowhere else. */
  viewOrigin: string;
  /** The frame's accessible title. */
  title?: string;
  timeoutMs?: number;
  /** Closes the view and rejects when aborted (the person cancelled). */
  signal?: AbortSignal;
  /** Called once the view has loaded, with the hash of the verifier it runs. */
  onReady?: (info: { verifierSha256: string; keysLoaded: number }) => void;
}

/** Shows the view in a frame, sends the request, and resolves with the verified decision. Rejects if anything does not check out. */
export function openTrustedView(opts: OpenOptions): Promise<ViewDecision> {
  const viewOrigin = opts.viewOrigin;
  const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, "0")).join("");
  const frame = document.createElement("iframe");
  // The view's own origin is kept (it fetches the published keys); the page cannot reach into it because the origins differ.
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  // No delegated features, and the embedding page's address is not sent to the view.
  frame.setAttribute("allow", "");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("title", opts.title ?? "Trusted view");
  frame.setAttribute("referrerpolicy", "no-referrer");
  frame.setAttribute("allow", "");
  frame.style.cssText = "border:0;width:100%;min-height:160px;display:block";
  frame.src = `${viewOrigin}/`;
  opts.container.replaceChildren(frame);
  return new Promise<ViewDecision>((resolve, reject) => {
    let announced: { key: string; verifier: string } | null = null;
    const done = (fn: () => void, close = true) => { window.removeEventListener("message", onMessage); clearTimeout(timer); if (close) frame.remove(); fn(); };
    const timer = setTimeout(() => done(() => reject(new Error("The trusted view did not answer in time."))), opts.timeoutMs ?? 10 * 60_000);
    if (opts.signal) {
      if (opts.signal.aborted) return done(() => reject(new Error("Cancelled.")));
      opts.signal.addEventListener("abort", () => done(() => reject(new Error("Cancelled."))), { once: true });
    }
    function onMessage(e: MessageEvent): void { void handle(e); }
    async function handle(e: MessageEvent): Promise<void> {
      if (e.source !== frame.contentWindow || e.origin !== viewOrigin) return;
      const m = e.data;
      if (m?.type === "size" && Number.isFinite(m.height)) { frame.style.height = `${Math.min(Math.max(Math.ceil(m.height), 160), 1600)}px`; return; }
      if (m?.type === "ready" && !announced) {
        announced = { key: String(m.public_key), verifier: String(m.verifier_sha256) };
        opts.onReady?.({ verifierSha256: announced.verifier, keysLoaded: Number(m.keys_loaded ?? 0) });
        frame.contentWindow!.postMessage({ type: "verify", v: 1, nonce, ...opts.request }, viewOrigin);
      } else if (m?.type === "result" && announced) {
        const checked = await verifyDecision(m, { nonce, announcedKey: announced.key, transaction: opts.request.transaction, descriptor: opts.request.descriptor });
        if (!checked.ok) return done(() => reject(new Error(`The answer from the trusted view did not verify (${checked.reason}).`)));
        done(() => resolve({ decision: checked.result.decision, result: checked.result, publicKey: m.public_key, verifierSha256: announced!.verifier }), false);
      }
    }
    window.addEventListener("message", onMessage);
  });
}
