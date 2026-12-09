/**
 * Whether the work running now follows untrusted content, for code below a tool call that
 * cannot be handed it: an outbound fetch that asks a signing service for a signature
 * says so, and that service can hold an action for its owner.
 */

import { AsyncLocalStorage } from "node:async_hooks";

const scope = new AsyncLocalStorage<{ tainted: boolean }>();

/** Run `work` marked as following untrusted content, or not. */
export function withTaint<T>(tainted: boolean, work: () => Promise<T>): Promise<T> {
  return scope.run({ tainted }, work);
}

/** True inside a tool call made after untrusted content was read. */
export function currentlyTainted(): boolean {
  return scope.getStore()?.tainted === true;
}
