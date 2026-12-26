# ADR-0025 — Staying on ACP v1, and asking it for more

- Status: accepted
- Date: 2026-12-26
- Relates to: ADR-0005 (ACP sessions), ADR-0026, ADR-0027, ADR-0028 (what
  the new capabilities are for)

## Context

The client had not changed since September, and the protocol had. ACP v2
exists, and going to it looked like the way to catch up: cost reporting,
rewinding, remote tool servers, subagents.

Reading the two schemas side by side said otherwise. Every one of those can
be had on v1, behind a capability the client has to advertise, and Mota
advertised none of them. v2 itself is a preview (`2.0.0-beta.9`) that its
maintainers ask clients to keep opt-in. Claude's adapter serves it, and
Codex's does in 2.18.0; the Codex adapter this was tested with, 1.11.0, does
not.

## Decision

**Negotiate v1, and advertise what v1 can already do:** `elicitation` (form
and url), `session.cursors`, `session.rewind` and `subagents`. What an agent
offers back is recorded in `AgentCaps`, and a feature the agent does not
offer is absent rather than attempted.

**Cost is the agent's own figure.** `usage_update` may carry a cost: the
session's running total. It is stored as reported, and a turn's cost is the
difference between the totals before and after it (`costBetween`). A turn
says nothing when that difference would be a guess:

- the first total seen in a conversation that was already under way — after
  a resume it covers everything before the resume too;
- a total lower than the last one, which is an agent that began counting
  again, not a refund.

It is always labelled "at list price". On a subscription nobody is billed
it, and presenting it as a bill would be wrong.

## Consequences

- Claude reports cost, and only on a turn's last update. Codex reports none,
  so a Codex tab shows none. Nothing is estimated to fill the gap.
- A parent's total includes its subagents', so they are not added on top.
- `billing_log.rs` stays: Insights needs history from before this and from
  sessions Mota never ran.
- The spec now keeps `session/rewind` for v2, still as a draft. Claude's
  adapter serves it on v1 as well (0.119.2), and may stop. Rewinding a
  conversation would then stop working and say so; files and everything else
  do not depend on it. Codex offers it on v2 only.

## Alternatives considered

- **Move to v2 now.** It would add things v1 lacks: a list of the work still
  running after a turn, each item stoppable on its own; Codex conversation
  rewind; retries that cannot send a prompt twice; diffs that can say
  "renamed" or "deleted". But a connection is v2 or it is not, so none of it
  comes without handling every changed message, on a schema still moving, and
  v1 has to stay for agents that speak nothing else. Look again when v2 is
  stable, when Claude's adapter drops rewind on v1, or when background work
  is wanted sooner — in that case as an opt-in setting that falls back to v1.
- **Price the tokens ourselves.** Insights already does, for the past. Live,
  the agent knows which model, cache tier and subagent each token went to,
  and we would be guessing.
