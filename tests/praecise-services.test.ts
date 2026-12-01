import { describe, expect, it } from "vitest";

import { PRAECISE_SERVICES, praecise, praeciseServices } from "../src/index.js";
import { resolveServices } from "../src/compile/services.js";

describe("the Praecise services", () => {
  it("each is an OpenAPI tool at the product's own address, naming one key variable", () => {
    for (const s of PRAECISE_SERVICES) {
      const t = praecise(s.name, {});
      expect(t.openapi).toBe(`${s.origin}${s.document}`);
      expect(t.baseUrl).toBe(s.origin);
      expect(t.credential).toBe(s.credential);
      expect(t.url).toBeUndefined();
    }
  });

  it("on Praecise Cloud, the variables the console set are all it needs", () => {
    const env = { KEYS_API_KEY: "k", PRAECISE_KEYS_URL: "https://keys.cloud.example/", SCAN_KEY: "s", SHIELD_SECRET: "x", PRAECISE_SHIELD_URL: "http://insecure.example" };
    const { tools, missing } = praeciseServices(env);
    expect(Object.keys(tools)).toEqual(["keys", "scan", "shield"]);
    expect(tools.keys?.openapi).toBe("https://keys.cloud.example/openapi.json");
    expect(tools.keys?.baseUrl).toBe("https://keys.cloud.example");
    // An address that is not https is not used; the product's own address is.
    expect(tools.shield?.baseUrl).toBe("https://shield.praecise.com");
    expect(missing).toEqual([{ name: "rpc", set: "PRAECISE_RPC_KEY" }, { name: "mail", set: "PRAECISE_INBOX_KEY" }]);
  });

  it("elsewhere, one key is enough and nothing carries a value", () => {
    const { tools } = praeciseServices({ PRAECISE_RPC_KEY: "secret-value" });
    expect(Object.keys(tools)).toEqual(["rpc"]);
    expect(JSON.stringify(tools)).not.toContain("secret-value");
  });

  it("the compiler accepts them and reads each key from its variable", () => {
    const { tools } = praeciseServices({ KEYS_API_KEY: "kk", SCAN_KEY: "sk" });
    const r = resolveServices(["keys", "scan"], tools, { KEYS_API_KEY: "kk", SCAN_KEY: "sk" });
    expect(r.problems).toEqual([]);
    expect(r.services.map((x) => [x.name, x.apiKey, x.credential])).toEqual([["keys", "kk", "KEYS_API_KEY"], ["scan", "sk", "SCAN_KEY"]]);
    expect(r.services[0]?.openapi).toBe("https://keys.praecise.com/openapi.json");
  });

  it("an unknown name says what the names are", () => {
    // @ts-expect-error not a service
    expect(() => praecise("nope")).toThrow(/keys, scan, shield, rpc, mail/);
  });
});
