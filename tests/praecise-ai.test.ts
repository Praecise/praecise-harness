import { describe, expect, it } from "vitest";
import { chooseProviders, planModels } from "../src/compile/models.js";
import { AI_CHAT, AI_ROOT } from "../src/compile/cloud-models.js";
import { deciderFor } from "../src/harness/decide.js";
import { embedderFor } from "../src/harness/embed.js";
import { chatWire } from "../src/harness/wire/chat.js";

const project = { MODEL_BASE_URL: AI_CHAT + "/", MODEL_API_KEY: "prk_projectFixture" };
const personal = { PRAECISE_API_KEY: "test-key" };

describe("Praecise AI", () => {
  it("uses the managed Cloud address and names the task, leaving the model ID to Cloud", async () => {
    const plan = planModels({ env: personal, quality: "best" });
    expect(plan.map((r) => r.model)).toEqual(["praecise-ai-fast", "praecise-ai-balanced", "praecise-ai-best"]);
    const first = plan[0]!;
    expect(first).toMatchObject({ baseUrl: AI_CHAT, credentialEnv: "PRAECISE_API_KEY", wire: "chat", batch: false, uploads: false });
    expect(AI_CHAT).toBe("https://console.praecise.cloud/api/models/v1"); // no-v1: third-party (OpenAI-compatible wire)
    const result = await chatWire({
      apiKey: first.apiKey, model: first.model, baseUrl: first.baseUrl, effort: first.effort, system: "", messages: [{ role: "user", content: "Hello" }],
      fetch: async (url, init) => {
        expect(String(url)).toBe(AI_CHAT + "/chat/completions");
        expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + personal.PRAECISE_API_KEY);
        expect(init?.redirect).toBe("error");
        expect(JSON.parse(String(init?.body)).model).toBe("praecise-ai-fast");
        return Response.json({ choices: [{ message: { role: "assistant", content: "Hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 4, completion_tokens: 1 } });
      },
    });
    expect(result.text).toBe("Hello");
  });

  it("keeps attached project keys on general routes without inheriting personal approval", async () => {
    const plan = planModels({ env: project, quality: "best" });
    expect(plan.map((r) => r.model)).toEqual(["praecise-chat"]);
    expect(plan[0]).toMatchObject({ baseUrl: AI_CHAT, credentialEnv: "MODEL_API_KEY" });
    expect(deciderFor(undefined, project, fetch)).toBeUndefined();
    expect(chooseProviders(undefined, { ...project, PRAECISE_API_KEY: project.MODEL_API_KEY })[0]?.provider.fast).toBe("praecise-chat");
    expect(chooseProviders(undefined, { PRAECISE_API_KEY: project.MODEL_API_KEY, PRAECISE_GATEWAY_URL: "https://other.invalid" })).toEqual([]);
    const embed = embedderFor(undefined, { ...project, PRAECISE_AI_EMBEDDINGS: "1" }, async (url, init) => {
      expect(url).toBe(AI_CHAT + "/embeddings");
      expect(JSON.parse(String(init?.body)).model).toBe("praecise-embed");
      return Response.json({ data: [{ index: 0, embedding: [1] }] });
    });
    expect(await embed!(["harbour"])).toEqual([[1]]);
  });

  it("keeps explicitly configured endpoint behavior and isolates project credentials", () => {
    const other = { ...project, PRAECISE_GATEWAY_URL: "https://other.invalid/" };
    expect(chooseProviders(undefined, other)).toEqual([]);
    expect(chooseProviders(undefined, { ...project, MODEL_BASE_URL: AI_CHAT + ".invalid" })).toEqual([]);
    expect(chooseProviders(undefined, { ...project, MODEL_API_KEY: "unrelated" })).toEqual([]);
    expect(chooseProviders(undefined, { OPENAI_API_KEY: "unrelated", OPENAI_BASE_URL: AI_CHAT })).toEqual([]);
    expect(chooseProviders(undefined, { ...project, ...personal })[0]).toMatchObject({ baseUrl: AI_CHAT, credentialEnv: "PRAECISE_API_KEY" });
    expect(chooseProviders(undefined, { ...other, ...personal })[0]).toMatchObject({ baseUrl: "https://other.invalid", apiKey: personal.PRAECISE_API_KEY, provider: { fast: "fast" } });
    const providers = { local: { url: "http://localhost:9000", credential: "", fast: "local" } };
    expect(chooseProviders(providers, project).map((entry) => entry.name)).toEqual(["local"]);
    expect(chooseProviders({ local: { ...providers.local, credential: "OTHER" } }, project)).toEqual([]);
    expect(deciderFor(providers, project, fetch)).toBeUndefined();
    expect(deciderFor(undefined, { ...other, ...personal }, fetch)).toBeUndefined();
  });

  it("uses the Cloud decision route, serialises object state and reads metering", async () => {
    const decide = deciderFor(undefined, personal, async (url, init) => {
      expect(url).toBe(AI_ROOT + "/decisions");
      expect(init?.redirect).toBe("error");
      const sent = JSON.parse(String(init?.body));
      expect(sent.input).toBe('{"colour":"green"}');
      expect(sent.state).toBeUndefined();
      expect(sent.model).toBe("praecise-ai-decide");
      expect(Object.keys(sent.questions)).toEqual(["lamp"]);
      return Response.json({ model: "actual-id", answers: { lamp: { type: "noul", noul: 0.99 } }, usage: { prompt_tokens: 20, completion_tokens: 0 } });
    });
    const result = await decide!({ state: { colour: "green" }, questions: { lamp: { type: "noul", instructions: "Is the lamp green?" } } });
    expect(result.answers.lamp).toMatchObject({ type: "noul", noul: 0.99 });
    expect(result.model).toBe("actual-id");
    expect(result.usage).toEqual({ inputTokens: 20, outputTokens: 0 });
  });

  it("only embeds memories on request and keeps the order across 32-text batches", async () => {
    expect(embedderFor(undefined, project, fetch)).toBeUndefined();
    const counts: number[] = [];
    const embed = embedderFor(undefined, { ...personal, PRAECISE_AI_EMBEDDINGS: "1" }, async (url, init) => {
      expect(String(url)).toBe(AI_CHAT + "/embeddings");
      expect(init?.redirect).toBe("error");
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("praecise-ai-embed");
      counts.push(body.input.length);
      return Response.json({ data: body.input.map((value: string, index: number) => ({ index, embedding: [Number(value)] })).reverse() });
    });
    const input = Array.from({ length: 65 }, (_, i) => String(i));
    expect(await embed!(input)).toEqual(input.map((v) => [Number(v)]));
    expect(counts).toEqual([32, 32, 1]);
  });
});
