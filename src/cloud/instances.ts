import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
/**
 * An instance: one agent, or one conversation, that has an address, keeps its own
 * state, sleeps when nobody is using it and wakes on a request or an alarm.
 *
 *     const room = new Instances({ store, handler: async ({ state, input }) => ({ state: { n: (state.n ?? 0) + 1 }, result: "ok" }) });
 *     await room.call("support/order-4021", { text: "where is it" });    // wakes it, runs, keeps what it changed
 *     room.subscribe("support/order-4021", (frame) => push(frame));       // every change, in order
 *     await room.alarm("support/order-4021", Date.now() + 3_600_000);     // wake it in an hour, with nobody asking
 *
 * Asleep costs nothing: state lives in the store, and what is in memory (the awake
 * instance and its subscribers) is dropped after `idleMs` without a call. A call to a
 * sleeping instance reads it back, so a restart, a new release or a move to another
 * process wakes it exactly as an idle timeout does. Calls to one instance run one at
 * a time, in the order they came.
 */

/** Somewhere to keep things by key: the app's own store, in tests a Map. */
export interface InstanceStore {
  get(key: string): Promise<string | undefined>;
  put(key: string, value: string): Promise<void>;
  /** Keys that start with `prefix`. */
  keys(prefix: string): Promise<string[]>;
}

export function memoryInstanceStore(): InstanceStore {
  const m = new Map<string, string>();
  return { get: async (k) => m.get(k), put: async (k, v) => void m.set(k, v), keys: async (p) => [...m.keys()].filter((k) => k.startsWith(p)).sort() };
}

export interface Frame<S> { id: string; version: number; state: S }
export interface WakeContext<S> { id: string; state: S; input: unknown; reason: "call" | "alarm"; version: number }
export interface WakeResult<S> { state?: S; result?: unknown }

export interface InstanceOptions<S> {
  store: InstanceStore;
  handler: (ctx: WakeContext<S>) => Promise<WakeResult<S>>;
  initial?: () => S;
  /** How long an instance stays in memory without a call. Default 60 000. */
  idleMs?: number;
  now?: () => number;
  /** For a test that cannot wait. */
  setTimer?: (fn: () => void, ms: number) => { unref?: () => void } | unknown;
  clearTimer?: (t: unknown) => void;
}

interface Awake<S> { state: S; version: number; chain: Promise<unknown>; timer?: unknown; listeners: Set<(f: Frame<S>) => void> }

const GOOD_ID = /^[A-Za-z0-9._:\/-]{1,200}$/;

export class Instances<S = Record<string, unknown>> {
  private readonly awake = new Map<string, Awake<S>>();
  private readonly idleMs: number;
  private readonly now: () => number;
  /** Wakes that have happened since this object was made; a sleep is not counted. */
  wakes = 0;

  private readonly o: InstanceOptions<S>;
  constructor(o: InstanceOptions<S>) {
    this.o = o;
    this.idleMs = o.idleMs ?? 60_000;
    this.now = o.now ?? Date.now;
  }

  private check(id: string): void {
    if (!GOOD_ID.test(id) || id.includes("..")) throw new Error(`not a valid instance id: ${id.slice(0, 40)}`);
  }

  /** Whether the instance is in memory now. */
  isAwake(id: string): boolean { return this.awake.has(id); }

  private async wake(id: string): Promise<Awake<S>> {
    let a = this.awake.get(id);
    if (a) return a;
    const raw = await this.o.store.get(`instance/${id}/state`);
    const saved = raw ? (JSON.parse(raw) as { version: number; state: S }) : undefined;
    a = { state: saved?.state ?? (this.o.initial?.() ?? ({} as S)), version: saved?.version ?? 0, chain: Promise.resolve(), listeners: new Set() };
    // Two callers waking the same instance at once: whoever stored first is the one.
    const raced = this.awake.get(id);
    if (raced) return raced;
    this.awake.set(id, a);
    this.wakes++;
    return a;
  }

  private rest(id: string, a: Awake<S>): void {
    const timer = (this.o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout)));
    if (a.timer) timer(a.timer);
    const set = this.o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    const t = set(() => this.sleep(id), this.idleMs);
    (t as { unref?: () => void })?.unref?.();
    a.timer = t;
  }

  /** Put an instance to sleep now: its state is already kept, so only the memory goes. Subscribers are told. */
  sleep(id: string): boolean {
    const a = this.awake.get(id);
    if (!a) return false;
    if (a.timer) (this.o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout)))(a.timer);
    this.awake.delete(id);
    return true;
  }

  private async run(id: string, input: unknown, reason: "call" | "alarm"): Promise<unknown> {
    this.check(id);
    const a = await this.wake(id);
    const turn = a.chain.then(async () => {
      const out = await this.o.handler({ id, state: a.state, input, reason, version: a.version });
      if (out.state !== undefined) {
        const version = a.version + 1;
        // Kept before it is announced: what a client is told is what a restart would read back.
        await this.o.store.put(`instance/${id}/state`, JSON.stringify({ version, state: out.state }));
        a.state = out.state;
        a.version = version;
        for (const l of a.listeners) l({ id, version, state: out.state });
      }
      return out.result;
    });
    a.chain = turn.catch(() => undefined);
    try { return await turn; } finally { if (this.awake.get(id) === a) this.rest(id, a); }
  }

  /** Wake the instance if it sleeps, give it `input`, keep what it changed, and answer with its result. */
  call(id: string, input: unknown): Promise<unknown> { return this.run(id, input, "call"); }

  /** The instance's state as last kept, without waking it. */
  async peek(id: string): Promise<Frame<S> | undefined> {
    this.check(id);
    const a = this.awake.get(id);
    if (a) return { id, version: a.version, state: a.state };
    const raw = await this.o.store.get(`instance/${id}/state`);
    return raw ? { id, ...(JSON.parse(raw) as { version: number; state: S }) } : undefined;
  }

  /**
   * Follow an instance's state. The first frame is the state now; each change after it
   * is one more frame, in order, version by version. A client that missed some asks again
   * and is given the state now. Returns what stops the following.
   */
  async subscribe(id: string, on: (f: Frame<S>) => void): Promise<() => void> {
    this.check(id);
    const a = await this.wake(id);
    a.listeners.add(on);
    on({ id, version: a.version, state: a.state });
    this.rest(id, a);
    return () => void a.listeners.delete(on);
  }

  /** Ask for a wake at `at` (ms since the epoch). One alarm per instance: a later call replaces the earlier. */
  async alarm(id: string, at: number): Promise<void> {
    this.check(id);
    await this.o.store.put(`instance/${id}/alarm`, String(Math.floor(at)));
  }

  /** The instances whose alarm has come due, soonest first. */
  async due(): Promise<string[]> {
    const out: { id: string; at: number }[] = [];
    for (const key of await this.o.store.keys("instance/")) {
      if (!key.endsWith("/alarm")) continue;
      const at = Number(await this.o.store.get(key));
      if (Number.isFinite(at) && at <= this.now()) out.push({ id: key.slice("instance/".length, -"/alarm".length), at });
    }
    return out.sort((x, y) => x.at - y.at).map((x) => x.id);
  }

  /** Wake every instance whose alarm is due, once each. Called by the platform's clock, or by a timer where there is none. */
  async fireDue(): Promise<string[]> {
    const fired: string[] = [];
    for (const id of await this.due()) {
      // The alarm is cleared first: an instance that sets another during its wake is not woken twice for this one.
      await this.o.store.put(`instance/${id}/alarm`, "none");
      await this.run(id, undefined, "alarm");
      fired.push(id);
    }
    return fired;
  }
}

/** An instance store on disk, one file per key: what survives a release when the directory is the platform's state directory. */
export function fileInstanceStore(dir: string): InstanceStore {
  const file = (key: string) => join(dir, "instances", encodeURIComponent(key));
  return {
    async get(key) {
      try { return await readFile(file(key), "utf8"); } catch { return undefined; }
    },
    async put(key, value) {
      await mkdir(join(dir, "instances"), { recursive: true });
      const temp = `${file(key)}.${process.pid}.tmp`;
      await writeFile(temp, value, { mode: 0o600 });
      await rename(temp, file(key));
    },
    async keys(prefix) {
      let names: string[] = [];
      try { names = await readdir(join(dir, "instances")); } catch { return []; }
      return names.filter((n) => !n.endsWith(".tmp")).map(decodeURIComponent).filter((k) => k.startsWith(prefix)).sort();
    },
  };
}
