# ADR-0035 — What is left of the plan comes from the agent

- Status: accepted
- Date: 2026-12-29
- Relates to: ADR-0029 (remote control from a phone)

## Context

Whoever runs agents on a subscription is stopped by its limits: so much in
five hours, so much in a week. Mota said nothing about them. The first word
was an agent that refused to go on.

Three places know:

- The provider's own usage page, behind an address that is not documented and
  a sign-in that belongs to the agent.
- The agent's session logs. Codex writes its limits there and Claude does not,
  in a format nobody promised to keep.
- The agent itself. ACP has a draft for it, `quota/status` and
  `quota/status_update`: pools with a percentage used and a time at which each
  starts over. claude-agent-acp 0.120.1 speaks it, and so does codex-acp 2.18.0
  (1.11.0 does not).

## Decision

- **Mota asks the agent, and only the agent.** Once as a session starts, and
  only one that advertises `quota`. After that the agent tells by itself.
- **They are kept per provider, not per tab.** They hold for the account, and
  whichever tab heard last is right. They are not saved: after a start they
  are asked for again, and old ones would mislead.
- **One number is in view, the limit that ends first.** Only the first pool
  counts for it. The others hold for one model, or for usage bought on top,
  and may not concern the next prompt; they are in the list behind the number.
- **A limit that has started over is not shown** until the agent speaks of it
  again.
- **A phone gets them with the list of tabs**, as an optional field.

## Consequences

- No sign-in, key or cookie of the user's is read, and no address is called
  that the agent would not call anyway. Asking costs no tokens.
- An older adapter says nothing, and then neither does Mota. Settings → Usage
  says why. The same goes for an account that pays per token.
- The draft can still change. Everything that knows its shape is in
  `agent_core::plan_limits`, and what it cannot read counts as not said.
- A balance, such as Codex credits, has no percentage and is left out.
