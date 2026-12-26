# ADR-0028 — Subagents as runs, and one view of every agent

- Status: accepted
- Date: 2026-12-26
- Relates to: ADR-0011 (agent-initiated turns — events with no turn), ADR-0018
  (commands in sub-agents), ADR-0025 (the subagents capability)

## Context

Several tabs can work at once and each agent can delegate further. The tab
dots say that something is happening, not what, for how long, or at what
price, and a subagent showed only as whatever it printed into its parent's
chat.

## Decision

### A child session is a run, not a conversation

With the capability advertised, a subagent's updates arrive under its own
session id. Mota keeps a title, a state, timings and its last fifty steps.
Its full output is dropped on purpose: keeping that out of the conversation
is what delegating is for.

Updates are attributed by *known children* — the agent announces each before
anything else about it — and never by "not my session id". During
`session/load` the parent's own updates arrive under an id the tab has not
adopted yet, and the simpler test would have filed a whole conversation under
a subagent. A child's permission requests still reach the user, and say who
is asking.

### Runs belong to the session, not to a turn

A subagent can outlast the turn that sent it. `AgentEventRouter` therefore
delivers run events to the session's subscriber whether or not a turn is in
flight, so that a Stop does not silence them. A tab with a live run counts as
busy: it asks before closing, and it cannot be rewound.

### The view is derived

`runsOverview` is a pure function of the open tabs: one row each, what needs a
person first, with the current step, elapsed time, cost and runs. There is no
new store, no polling and no process. The clock ticks only while something is
running and the panel is open.

## Consequences

- One subagent can be stopped without stopping the turn, where the agent
  allows it. The row changes when the agent confirms, not when asked.
- If the agent process dies its runs are marked lost rather than finished.
- Runs are not saved. After a restart there is nothing to be running.
- Agents without the capability look as they did before.

## Alternatives considered

- **Show the child's transcript.** The protocol has it. It would hold every
  helper's output in memory to answer a question nobody asked; the last steps
  are enough to decide whether to stop one.
- **A separate window.** More to build and to keep in step, when the question
  is usually asked in passing.
