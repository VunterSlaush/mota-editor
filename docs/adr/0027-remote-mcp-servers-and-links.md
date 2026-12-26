# ADR-0027 — Remote tool servers, and links an agent wants opened

- Status: accepted
- Date: 2026-12-26
- Relates to: ADR-0025 (the elicitation capability), ADR-0012 (extensions —
  whose servers stay stdio)

## Context

Mota could hand an agent an MCP server only as a command to launch. The
servers people now want — issue trackers, design tools, docs — run
somewhere else, are reached over HTTP, and ask the user to sign in.

## Decision

### A server has a transport

`McpServerConfig` gains `transport`, `url` and `headers`. No transport means
stdio, which is what every server saved before this is. An agent that does
not accept HTTP servers is not sent one, and the chat says which was left
out: an agent may refuse the whole session over one server it cannot use.

### Secrets can stay out of the settings file

Settings are a plain JSON file. A header value may name an environment
variable, `Bearer ${LINEAR_TOKEN}`, which the shell fills in as the session
starts, from the login environment it already loads. The value never reaches
the webview. If the variable is not set the server is left out and the
message names it. A secret typed in directly is allowed, with a warning.

### Signing in belongs to the agent

The agent runs the OAuth flow, keeps the tokens and refreshes them. Mota's
part is the one thing an agent cannot do: showing the user a link. It arrives
as a url elicitation, usually with no turn running, so it goes to the session
rather than to a turn, marks the tab as needing input, and survives a Stop.

The address came from an agent and the page may ask for a password. So:

- it is shown whole, with the site named apart from the rest;
- nothing is fetched or opened before the user clicks;
- a disguised name (Punycode), text before an `@`, and an unencrypted
  connection are each pointed out in words;
- anything but `http(s)` cannot be opened.

A link nobody is waiting for any more — withdrawn, answered elsewhere, its
agent gone, or found in an old transcript — says so and loses its buttons.

## Consequences

- Mota holds no tokens and has no OAuth client to maintain.
- Remote servers are not measured in Settings: what they offer depends on an
  account only the agent is signed in to.
- SSE servers are not supported. That transport is deprecated in MCP.

## Alternatives considered

- **Run OAuth in Mota and pass the token as a header.** Works for any agent,
  and makes Mota a credential store that has to refresh tokens inside
  sessions whose servers are fixed when they open.
- **Keep secrets in the OS keychain.** Better than a file, but a dependency,
  and unnecessary for people whose tokens are already in their environment.
