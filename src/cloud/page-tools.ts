/**
 * Tools that run in the visitor's own page, offered to the agent only with the person's
 * consent. The page lists what it can do (read the selection, fill a field, open a
 * dialog); the person allows some of them; the agent may call only those, and each call
 * is carried to the page, run there and answered back. Nothing runs in the page unless
 * the person allowed that tool, and a call the page never answers ends in a refusal the
 * agent can read, not a hang.
 */
export interface PageTool { name: string; description: string; input?: Record<string, unknown> }
export interface PageCall { id: string; tool: string; args: unknown }

interface Pending { call: PageCall; resolve: (v: unknown) => void; reject: (e: Error) => void; timer?: unknown }
interface Room { offered: Map<string, PageTool>; allowed: Set<string>; pending: Map<string, Pending>; queue: PageCall[]; waiters: ((c: PageCall) => void)[] }

export class PageTools {
  private readonly rooms = new Map<string, Room>();
  private n = 0;
  private readonly o: { timeoutMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void };
  constructor(o: { timeoutMs?: number; setTimer?: (fn: () => void, ms: number) => unknown; clearTimer?: (t: unknown) => void } = {}) {
    this.o = o;
  }

  private room(id: string): Room {
    let r = this.rooms.get(id);
    if (!r) this.rooms.set(id, (r = { offered: new Map(), allowed: new Set(), pending: new Map(), queue: [], waiters: [] }));
    return r;
  }

  /** The page says what it can do. Offering again replaces the list and drops consent for any tool no longer offered. */
  offer(id: string, tools: PageTool[]): void {
    const r = this.room(id);
    r.offered = new Map(tools.filter((t) => /^[a-z][a-z0-9_]{0,63}$/i.test(t.name)).map((t) => [t.name, t]));
    for (const name of [...r.allowed]) if (!r.offered.has(name)) r.allowed.delete(name);
  }

  /** The person's answer: exactly these tools are allowed, whatever was allowed before. A name never offered is ignored. */
  consent(id: string, allowed: string[]): string[] {
    const r = this.room(id);
    r.allowed = new Set(allowed.filter((n) => r.offered.has(n)));
    return [...r.allowed];
  }

  /** What the agent is shown: only what is both offered and allowed. */
  available(id: string): PageTool[] {
    const r = this.rooms.get(id);
    return r ? [...r.allowed].map((n) => r.offered.get(n)!).filter(Boolean) : [];
  }

  /** The agent calls one. Refused at once if the person has not allowed it. */
  call(id: string, tool: string, args: unknown): Promise<unknown> {
    const r = this.room(id);
    if (!r.offered.has(tool)) return Promise.reject(new Error(`the page offers no tool named ${tool}`));
    if (!r.allowed.has(tool)) return Promise.reject(new Error(`the person has not allowed ${tool} in their page`));
    const call: PageCall = { id: `pc-${++this.n}`, tool, args };
    return new Promise((resolve, reject) => {
      const p: Pending = { call, resolve, reject };
      const set = this.o.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
      p.timer = set(() => { r.pending.delete(call.id); reject(new Error(`the page did not answer ${tool}`)); }, this.o.timeoutMs ?? 30_000);
      r.pending.set(call.id, p);
      const waiter = r.waiters.shift();
      if (waiter) waiter(call); else r.queue.push(call);
    });
  }

  /** The page asks for its next call: at once if one is waiting, else when one comes. */
  next(id: string): Promise<PageCall> {
    const r = this.room(id);
    const c = r.queue.shift();
    return c ? Promise.resolve(c) : new Promise((res) => r.waiters.push(res));
  }

  /** The page returns what a call produced, or says it failed. A tool the person has since withdrawn is refused. */
  answer(id: string, callId: string, outcome: { result?: unknown; error?: string }): boolean {
    const r = this.rooms.get(id);
    const p = r?.pending.get(callId);
    if (!r || !p) return false;
    r.pending.delete(callId);
    (this.o.clearTimer ?? ((t) => clearTimeout(t as NodeJS.Timeout)))(p.timer);
    if (outcome.error !== undefined) p.reject(new Error(String(outcome.error).slice(0, 300)));
    else p.resolve(outcome.result);
    return true;
  }
}
