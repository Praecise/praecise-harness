// Signed page attestation (Praecise Shield page integrity): the open format and its verifier. The same code Shield
// serves as GET /integrity/verify.mjs; spec: https://shield.praecise.com/guides/attestation.md. Web Crypto only.
// A site that publishes it serves https://<origin>/.well-known/praecise-integrity.json, holding a manifest or
// { "manifest": "<https URL of the manifest>" }. It only helps where a site publishes it, and only for agents that check it.

export interface PageAttestation {
  /** Path and query, as fetched by the scan. */
  path: string;
  /** SHA-256 (hex) of canonicalText(visible text) at the scan. */
  visible: string;
  /** When the scan saw it (ISO, whole seconds). */
  scannedAt: string;
}

export interface IntegrityManifest {
  v: 1;
  type: "praecise-page-integrity";
  /** The site's origin (scheme, host, port). A manifest applies only to pages of this origin. */
  origin: string;
  /** The Shield site id. */
  site: string;
  issuedAt: string;
  /** After this the manifest is stale and a verifier says so. */
  expiresAt: string;
  /** Who scanned (the service's origin). */
  scanner: string;
  /** SHA-256 (hex) of the signing key's SPKI. */
  key: string;
  pages: PageAttestation[];
  /** Ed25519 over manifestBody(), base64. */
  sig: string;
}

export type Verdict = "match" | "differs" | "not-listed" | "stale" | "bad-signature" | "wrong-origin" | "malformed";

export interface PageCheck {
  verdict: Verdict;
  /** What the agent should do: read it, or treat the page as not what the owner's scan saw. */
  trust: boolean;
  says: string;
  scannedAt?: string;
}

/** The text a hash is taken over: Unicode NFC, each line's runs of white space made one space, empty lines dropped. */
export function canonicalText(visible: string): string {
  return visible.normalize("NFC").split(/\r?\n/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean).join("\n");
}

/** The exact bytes signed: a JSON array in a fixed order. */
export function manifestBody(m: Omit<IntegrityManifest, "sig">): string {
  return JSON.stringify([m.v, m.type, m.origin, m.site, m.issuedAt, m.expiresAt, m.scanner, m.key, m.pages.map((p) => [p.path, p.visible, p.scannedAt])]);
}

const enc = new TextEncoder();
const hex = (b: ArrayBuffer): string => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");
export async function sha256hex(s: string | Uint8Array): Promise<string> {
  return hex(await crypto.subtle.digest("SHA-256", typeof s === "string" ? enc.encode(s) : (s as Uint8Array<ArrayBuffer>)));
}
function b64(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
function spkiOf(pem: string): Uint8Array<ArrayBuffer> {
  return b64(pem.replace(/-----(BEGIN|END) PUBLIC KEY-----/g, "").replace(/\s+/g, ""));
}

function wellFormed(m: unknown): m is IntegrityManifest {
  const o = m as IntegrityManifest;
  return !!o && o.v === 1 && o.type === "praecise-page-integrity" && typeof o.origin === "string" && typeof o.site === "string" && typeof o.issuedAt === "string" &&
    typeof o.expiresAt === "string" && typeof o.scanner === "string" && typeof o.key === "string" && typeof o.sig === "string" && Array.isArray(o.pages) &&
    o.pages.every((p) => p && typeof p.path === "string" && /^[0-9a-f]{64}$/.test(p.visible) && typeof p.scannedAt === "string");
}

/** Is this manifest signed by this key (PEM, SPKI Ed25519) and not stale at `now`? */
export async function verifyManifest(m: unknown, publicKeyPem: string, now = Date.now()): Promise<{ ok: boolean; verdict: Verdict; says: string }> {
  if (!wellFormed(m)) return { ok: false, verdict: "malformed", says: "This is not a page integrity manifest." };
  const spki = spkiOf(publicKeyPem);
  if ((await sha256hex(spki)) !== m.key) return { ok: false, verdict: "bad-signature", says: "The manifest names a different signing key." };
  let ok = false;
  try {
    const key = await crypto.subtle.importKey("spki", spki, { name: "Ed25519" }, false, ["verify"]);
    const { sig: _s, ...body } = m;
    void _s;
    ok = await crypto.subtle.verify({ name: "Ed25519" }, key, b64(m.sig), enc.encode(manifestBody(body)));
  } catch { ok = false; }
  if (!ok) return { ok: false, verdict: "bad-signature", says: "The signature does not check: do not rely on this manifest." };
  if (Date.parse(m.expiresAt) < now) return { ok: false, verdict: "stale", says: "The manifest is out of date: the owner's scan has not confirmed these pages recently." };
  return { ok: true, verdict: "match", says: "Signed by the scanner and current." };
}

/**
 * Check what an agent read against the manifest. `visibleText` is the text a person sees on the page, as the
 * sanitiser in praecise-core (sanitiseHtml(html).visible) gives it; any extractor that keeps exactly the text a
 * person sees gives the same hash. A page that differs is not what the owner's integrity scan saw: refuse it,
 * or read it as untrusted.
 */
export async function checkPage(m: unknown, publicKeyPem: string, url: string, visibleText: string, now = Date.now()): Promise<PageCheck> {
  const v = await verifyManifest(m, publicKeyPem, now);
  if (!v.ok) return { verdict: v.verdict, trust: false, says: v.says };
  const man = m as IntegrityManifest;
  let u: URL;
  try { u = new URL(url); } catch { return { verdict: "malformed", trust: false, says: "The page address is not valid." }; }
  if (u.origin !== man.origin) return { verdict: "wrong-origin", trust: false, says: "The manifest is for another site." };
  const page = man.pages.find((p) => p.path === u.pathname + u.search);
  if (!page) return { verdict: "not-listed", trust: false, says: "The owner's scan did not cover this page." };
  const got = await sha256hex(canonicalText(visibleText));
  if (got !== page.visible) return { verdict: "differs", trust: false, says: "The page differs from what the owner's scan saw.", scannedAt: page.scannedAt };
  return { verdict: "match", trust: true, says: "The page matches what the owner's scan saw.", scannedAt: page.scannedAt };
}

/** Where a site publishes it. */
export const WELL_KNOWN = "/.well-known/praecise-integrity.json";

/** Read a site's published manifest (directly, or by the pointer it holds). `get` fetches JSON over HTTPS. */
export async function discover(origin: string, get: (url: string) => Promise<unknown>): Promise<IntegrityManifest | null> {
  try {
    const first = await get(new URL(WELL_KNOWN, origin).href);
    const ptr = (first as { manifest?: unknown })?.manifest;
    const m = typeof ptr === "string" && ptr.startsWith("https://") ? await get(ptr) : first;
    return wellFormed(m) ? m : null;
  } catch { return null; }
}
