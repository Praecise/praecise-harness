import { describe, expect, it } from "vitest";
import { identityFetch } from "../src/identity.js";

const SERVICE = "https://agents.example";

function world(sign: { status: number; body: unknown }) {
  const seen: { url: string; signature: string | null }[] = [];
  const base = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === `${SERVICE}/self`) return Response.json({ agent: { sites: ["shop.example", "*.partner.example"] } });
    if (url === `${SERVICE}/sign`) return Response.json(sign.body, { status: sign.status });
    seen.push({ url, signature: new Headers(init?.headers).get("signature") });
    if (url === "https://shop.example/old") return new Response(null, { status: 302, headers: { location: "https://elsewhere.example/new" } });
    return new Response("ok");
  }) as typeof fetch;
  return { base, seen };
}

describe("identityFetch", () => {
  it("signs only the agent's sites, and drops the signature on a redirect out of them", async () => {
    const w = world({ status: 200, body: { headers: { signature: "sig1=:AA==:" } } });
    const f = identityFetch(w.base, { service: SERVICE, token: "pvt_x" });
    await f("https://model.example/chat");
    await f("https://a.partner.example/x");
    await f("https://shop.example/old");
    expect(w.seen.map((s) => [s.url, s.signature !== null])).toEqual([
      ["https://model.example/chat", false],
      ["https://a.partner.example/x", true],
      ["https://shop.example/old", true],
      ["https://elsewhere.example/new", false],
    ]);
  });

  it("sends unsigned and says why when the service refuses", async () => {
    const w = world({ status: 403, body: { error: "agent_revoked" } });
    const why: string[] = [];
    const f = identityFetch(w.base, { service: SERVICE, token: "pvt_x", onUnsigned: (_u, r) => why.push(r) });
    await f("https://shop.example/");
    expect(why).toEqual(["agent_revoked"]);
    expect(w.seen[0]!.signature).toBeNull();
  });
});
