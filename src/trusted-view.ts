/**
 * A person's approval given on a trusted view.
 *
 * When the app's authority asks for a person's approval of one action (`stepUp`
 * with a digest), the approval gate takes whatever signature the app's `verify`
 * accepts. That proves who answered. It does not prove what they were shown: the
 * page that asked could have rendered anything.
 *
 * A trusted view closes that gap. It is a small frame from its own origin that
 * renders the action from signed data and signs the person's decision together
 * with the hash of the action it displayed. `withTrustedView` wraps the app's
 * `verify` so that an approval of one action counts only when both hold:
 *
 *   - the view's signed answer says `approved`, carries this gate's nonce, and its
 *     `transaction_sha256` equals the digest the authority named; and
 *   - the app's own `verify` proves who the approver is, as it did before.
 *
 * The check itself is the shared kernel's (`verifyApproval`, trusted view
 * specification, section 5), vendored under `src/vendor/kernel`. The view's key
 * is not anchored anywhere, so the answer never stands in for the identity
 * check: it is always both.
 *
 * Without the wrapper nothing changes: `verify` alone decides, as before. A
 * refusal, and a gate that no authority raised for one action (no digest), also
 * go to `verify` alone.
 *
 * The authority has to name the action the way the view hashes it:
 *
 *     const digest = await actionDigest(action);        // SHA-256 of the canonical form
 *     return { stepUp: "pay 50 to bob", digest };
 *
 * and the page that asks for the approval sends the same `action` to the view as
 * its `transaction`, with `gateNonce(run.id, step)` as the nonce. The decision is
 * then presented as
 *
 *     signature: JSON.stringify({ view: <the view's answer>, by: <what `verify` checks> })
 */

import { actionDigest, verifyApproval } from "./vendor/kernel/trusted-view/host/approval.js";
import type { ResultMessage } from "./vendor/kernel/trusted-view/host/view.js";
import type { ApprovalClaim } from "./workflow/run.js";

export { actionDigest };
export type { ResultMessage as TrustedViewAnswer };

/** What an approval given on a trusted view presents as its `signature`, as JSON text. */
export interface TrustedViewApproval {
  /** The view's signed answer, exactly as the view posted it. */
  view: ResultMessage;
  /** What the app's own `verify` checks to prove who approved. */
  by: string;
}

type Verify = (claim: ApprovalClaim, signature: string) => Promise<string | undefined>;

/** The nonce a trusted view must sign for one approval gate of one run. */
export function gateNonce(runId: string, step: string): string {
  return `${runId}:${step}`;
}

/**
 * Wrap the app's `verify` so that approving one action needs a trusted view's
 * signed answer over that action as well as the proof of who approved.
 */
export function withTrustedView(verify: Verify): Verify {
  return async (claim, signature) => {
    if (!claim.approved || !claim.digest) return verify(claim, signature);
    let presented: Partial<TrustedViewApproval> | null;
    try {
      presented = JSON.parse(signature) as Partial<TrustedViewApproval> | null;
    } catch {
      return undefined;
    }
    if (!presented || typeof presented !== "object" || typeof presented.by !== "string" || !presented.view) return undefined;
    const checked = await verifyApproval(presented.view, { nonce: gateNonce(claim.runId, claim.step), digest: claim.digest });
    if (!checked.ok) return undefined;
    return verify(claim, presented.by);
  };
}
