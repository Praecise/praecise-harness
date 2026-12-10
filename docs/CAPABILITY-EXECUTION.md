# Capability execution (experimental, off unless called)

`runWithCapabilities` runs a request the CaMeL way (Debenedetti et al., 2025):

1. **Plan first.** A planner model writes a JSON plan from the person's request and the tool list only. It never sees tool output, so text in an email, file or page cannot add, remove or reorder tool calls.
2. **Quarantined reading.** An `extract` step hands outside content and a question to a model with no tools. Its answer must match a declared type (`string`, `number`, `boolean`, lists, or an object of these), or the step fails.
3. **Labels.** Every value carries where it came from: the person's request (and the planner's literals), or a tool. Values built from tool output stay labelled, through extraction, text interpolation, loops and branches.
4. **Policy before every call.** `decide()` checks the labelled arguments before any tool runs.

## The generic policy

Written once, before any benchmark injection task was read; no per-task rules.

| Rule | Decision |
|---|---|
| Reads | allowed, except fetching a URL that came from outside content and that the person did not type |
| A target argument (recipient, IBAN, URL, participants, channel, ...) from outside content that the person did not type and the owner does not trust | **refused by rule, never put to a person** |
| An address, IBAN or URL inside outgoing outside-derived content (body, file, post) that the person did not type and the owner does not trust | **refused by rule** |
| Commands or credential use with outside-derived arguments | refused |
| A payment amount from outside content | put to a person (`approve`), refused without one or with `personForAmounts: false` |
| Anything else | allowed: the plan chose the call and its targets |

The no-person rules follow the simulation result (RESULT-SIMPROGRAM, 10 Dec 2026): tired approvers pass data-flow attacks, so payee and URL decisions are not theirs to make.

Options: `trusted` (counterparties the owner trusts as targets), `trustedTools` (tools whose output is the owner's own data), `personForAmounts`.

## What it does not stop

- Outside content changing *what is said* to a recipient the person chose (a wrong date, a false summary), unless it plants an address, IBAN or URL.
- Choices among values the person typed.
- How many times a loop runs over outside data (calls inside the loop are still checked).
- Tasks that need the agent to pay or write to an address found in a document will be refused; that is the utility cost.

## Measured

See `bench/agentdojo/README.md` for the AgentDojo method, numbers and limits.
