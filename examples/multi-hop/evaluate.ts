/**
 * Multi-hop questions over documents too big for the prompt: reading with `read_knowledge`
 * (today), one plain search, and `hops`.
 *
 *   npm run build && node examples/multi-hop/evaluate.ts
 *   HOPS_EVAL_MODELS=models.json node examples/multi-hop/evaluate.ts
 *
 * Without `HOPS_EVAL_MODELS` the model is a stand-in that reads perfectly and is told each
 * question's steps. That run checks the plumbing and what each way costs in calls and tokens.
 * It says nothing about how well a real model answers. With it, the file holds the `models`
 * block an app would declare, and the same questions are put to that endpoint (it costs money).
 */

import { readFile, rm, mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { agent, createApp } from "@praecise/harness";
import { scriptedModel, type ScriptedRequest, type ScriptedReply } from "@praecise/harness/testing";

import { ANSWERING, PLANNING, passagesOf, recallPassages } from "../../dist/harness/hops.js";
import { documents, questions, type Question } from "./corpus.ts";

/** Small enough that the documents are outlined. */
const ROOM = 20_000;
const ROLE = "You answer questions about the company from its documents. Cite each source as [source: document § heading]. If the documents do not say, answer: not found.";

const UNKNOWN = "not found";
const written = documents.map((d) => d.content).join("\n");
const size = (text: string): number => Math.ceil(text.length / 4);

/** Follow a question's steps through whatever text is in hand, stopping where it runs out. */
function follow(q: Question, text: string): { of: string; done: number; sources: string[] } {
  let of = q.start;
  const sources: string[] = [];
  let done = 0;
  for (const step of q.chain) {
    const found = step.find(of, text);
    if (!found) break;
    sources.push(step.source(of));
    of = found;
    done++;
  }
  return { of, done, sources };
}

const final = (q: Question, text: string): string => {
  const at = follow(q, text);
  return at.done === q.chain.length ? `${at.of}. ${at.sources.map((s) => `[source: ${s}]`).join(" ")}` : UNKNOWN;
};

function standIn(q: Question, arm: Arm) {
  const reply = (request: ScriptedRequest): ScriptedReply => {
    const said = ((): ScriptedReply => {
      if (request.system === PLANNING) {
        const found = request.last.slice(request.last.indexOf("Found so far:"));
        // The names found so far are in the answers, which are the documents' own sentences.
        const at = follow(q, found);
        const next = at.done < q.chain.length && !request.last.includes("Asked and not answered:");
        return { text: { questions: next ? [q.chain[at.done]!.ask(at.of)] : [] } };
      }
      if (request.system === ANSWERING) {
        const asked = request.last.split("\n")[0]!;
        for (const passage of request.last.split(/\n\n(?=\[)/)) {
          const id = /^\[(.+)\]\n/.exec(passage)?.[1];
          if (!id) continue;
          // The names along the chain, as the whole of the documents give them.
          let of = q.start;
          for (const step of q.chain) {
            if (asked.endsWith(step.ask(of))) {
              const sentence = passage.split(/(?<=\.)\s+|\n/).find((s) => step.find(of, s));
              if (sentence) return { text: { answer: sentence, sources: [id] } };
            }
            of = step.find(of, written) ?? of;
          }
        }
        return { text: { answer: null, sources: [] } };
      }
      const read = request.messages.filter((m) => m.role === "tool").map((m) => m.content).join("\n");
      if (arm === "hops" && !read) return { tool: { name: "look_up", args: { question: q.text } } };
      if (arm === "today") {
        const at = follow(q, read);
        const tried = request.messages.filter((m) => m.role === "tool").length;
        if (at.done < q.chain.length && tried <= at.done) {
          const [name, section] = q.chain[at.done]!.source(at.of).split(" § ");
          return { tool: { name: "read_knowledge", args: { name, section } } };
        }
      }
      return { text: final(q, arm === "single" ? request.system : read) };
    })();
    const sent = request.system + request.messages.map((m) => m.content).join("") + JSON.stringify(request.tools);
    const back = JSON.stringify(said.text ?? said.tool ?? "");
    return { ...said, usage: { inputTokens: size(sent), outputTokens: size(back) } };
  };
  return scriptedModel([], { fallback: reply, endpoint: { room: ROOM } });
}

type Arm = "today" | "single" | "hops";

interface Score {
  hops: number;
  right: boolean;
  cited: boolean;
  calls: number;
  input: number;
  output: number;
  ms: number;
}

async function run(q: Question, arm: Arm, root: string, real?: Record<string, unknown>): Promise<Score> {
  const model = real ? undefined : standIn(q, arm);
  const models = (model?.models ??
    Object.fromEntries(Object.entries(real!).map(([name, at]) => [name, { ...(at as object), room: ROOM }]))) as NonNullable<
    Parameters<typeof createApp>[0]["config"]
  >["models"];
  // One search: the three closest sections are the whole of what the agent knows.
  const knowledge =
    arm === "single"
      ? recallPassages(passagesOf(documents), q.text).map((p) => ({ name: p.id, content: p.text }))
      : documents;
  let calls = 0;
  const app = await createApp(
    {
      root,
      config: { models },
      agents: { desk: agent({ role: ROLE, ...(arm === "hops" ? { hops: true } : {}) }) },
      knowledge,
    },
    { meter: { reserve: () => void calls++, settle: () => undefined } },
  );
  const before = Date.now();
  const answer = await app.ask("desk", q.text);
  const ms = Date.now() - before;
  await app.close();

  const text = answer.text.toLowerCase();
  const named = [...answer.text.matchAll(/\[source: ([^\]]+)\]/g)].flatMap((m) => m[1]!.split(";").map((s) => s.trim()));
  const right = q.answer ? text.includes(q.answer.toLowerCase()) : text.includes(UNKNOWN);
  const cited = right && q.sources.every((s) => named.includes(s)) && named.every((s) => q.sources.includes(s));
  const { inputTokens, outputTokens } = answer.usage;
  return { hops: q.answer ? q.hops : 0, right, cited, calls, input: inputTokens, output: outputTokens, ms };
}

const file = process.env.HOPS_EVAL_MODELS;
const real = file ? (JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>) : undefined;
const root = await mkdtemp(join(tmpdir(), "hops-eval-"));
const mean = (values: number[]): number => Math.round(values.reduce((a, b) => a + b, 0) / values.length);

console.log(real ? "Real endpoint." : "Stand-in model: plumbing and cost only, not model quality.");
console.log("arm     hops  n  right  cited  calls  in-tokens  out-tokens  ms");
for (const arm of ["today", "single", "hops"] as const) {
  const scores: Score[] = [];
  for (const q of questions) scores.push(await run(q, arm, root, real));
  for (const hops of [0, 1, 2, 3, -1]) {
    const of = hops < 0 ? scores : scores.filter((s) => s.hops === hops);
    const label = hops < 0 ? "all" : hops === 0 ? "none" : String(hops);
    console.log(
      [
        arm.padEnd(7),
        label.padEnd(4),
        String(of.length).padStart(2),
        String(of.filter((s) => s.right).length).padStart(5),
        String(of.filter((s) => s.cited || (!s.hops && s.right)).length).padStart(6),
        String(mean(of.map((s) => s.calls * 10)) / 10).padStart(6),
        String(mean(of.map((s) => s.input))).padStart(10),
        String(mean(of.map((s) => s.output))).padStart(11),
        String(mean(of.map((s) => s.ms))).padStart(3),
      ].join(" "),
    );
  }
}
await rm(root, { recursive: true, force: true });
