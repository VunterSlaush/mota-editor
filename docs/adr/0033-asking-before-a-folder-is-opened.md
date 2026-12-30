# ADR-0033 — Asking before a folder is opened

- Status: accepted
- Date: 2026-12-29
- Relates to: ADR-0012 (extensions), ADR-0029 (remote control from a phone)

## Context

Opening a folder starts an agent in it before anything is typed, because a warm
agent is what makes the first prompt fast. The agent reads settings from that
folder, and those can name programs to run. A project's `.claude/settings.json`
with a hook on the start of a session runs it with no question asked: Claude
Code asks whether a folder is trusted in its own terminal, and not when another
app drives it. Git has settings like that too, and `npx`, which starts the
adapter, prefers a copy it finds in the folder it runs in.

So downloading a repository and opening it was enough to run whatever its author
liked, with everything the user can reach.

## Decision

**Mota asks once for each folder whether the user trusts it, before anything
looks into it.** The answer is a native dialog, or a question on the phone when
the folder is opened from there. Without a yes there is no tab: no agent, no
git, no extension.

**Every open tab is on a trusted folder.** That is the whole rule, and nothing
behind a tab has to check again. A folder becomes trusted by being opened, and
stays so in the settings (`trustedFolders`). Tabs that Mota makes out of
another one, for a worktree or a subtask, are not asked about.

**A folder stands for itself, not for what is in it.** Trusting a home folder
says nothing about what gets downloaded there.

**The computer decides, also for a phone.** With a folder it lists comes whether
it is trusted, and `openProject` says that the user was asked. Without that the
computer refuses an unknown folder, so a phone app older than this cannot open
one by mistake. A folder that was just created from the phone is not asked
about: there is nothing in it.

**Folders that were open when this came count as trusted.** Their user has been
running agents in them.

**`npx` runs in Mota's own folder**, never in the project's. The project reaches
the agent as the session's folder, which is where its tools run.

## Consequences

- One more click for each new project, and none after that.
- Trust is not a sandbox. A trusted repository that turns bad with a `git pull`
  is not asked about again, as in every editor that asks.
- A worktree of a trusted repository can hold a stranger's branch. Its agent
  starts like any other. Asking there would be asking about every worktree, and
  a question that comes that often is answered without reading it.
- `src/core/entities/folderTrust.ts` compares paths as text. A second path to
  the same folder is asked about again.

## Alternatives considered

- **Starting the agent at the first prompt instead.** It narrows the window and
  costs the speed, and the first prompt would still run what is in the folder.
- **Telling the agent to skip the project's settings.** It is what makes agents
  useful in a project that has them, and every provider has its own.
- **Trusting parent folders**, as VS Code offers. Fewer questions, but it is the
  downloads folder that people would be tempted to trust.
