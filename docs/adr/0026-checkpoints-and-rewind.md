# ADR-0026 — Checkpoints of the files, and rewinding a chat

- Status: accepted
- Date: 2026-12-26
- Relates to: ADR-0008 (spawn only through argv), ADR-0025 (the cursor
  capability), ADR-0014 (subtasks — several tabs on one folder)

## Context

When a turn goes wrong the way back was by hand: `git checkout` what you can
name, delete what you notice, and either argue with an agent that still
believes in its approach or lose the conversation. Discarding from the
Changes panel is all or nothing, and takes the user's own uncommitted work
along with the agent's.

## Decision

Hovering a prompt offers *Rewind to before this message*: the files, the
conversation, or both.

### Files are Mota's, conversation is the agent's

They are two mechanisms because they are two different things. Files are
snapshotted by Mota, so they come back for any agent. The conversation lives
in the agent, and only the agent can forget part of it — through a cursor it
named, valid only in the session that named it. Each half can be unavailable
on its own, and the dialog says which and why.

The first prompt gets no cursor and needs none: before it there was nothing,
so going back there starts a new chat.

### A checkpoint is an unreferenced commit

Before each turn starts, `checkpoint.rs` stages the whole folder into a
throwaway index, starting from a copy of the user's, and writes a commit no
ref points to. The user's index, branches, stash and hooks are never
involved. Starting from their index is also what makes it cheap: git already
knows which files have not changed. Measured at 70–180 ms, the upper end on
a repository of 30,000 files.

Git collects unreferenced commits after about two weeks. That is the
retention policy, and it needs no code.

The turn waits for the snapshot, because afterwards the files are no longer
what they were. A snapshot that fails, or takes over ten seconds, is skipped
without a word: having no way back is not a reason not to send the prompt.

### Nothing is lost that was not saved first

- A restore begins with a checkpoint of the present, so it can be undone, and
  the row that reports it carries the Undo.
- A file whose present contents were not saved is never written over or
  deleted. It is listed as left alone.
- What was previewed is what happens. The preview names the exact state it
  described, and the restore refuses if the files have moved on.
- It waits while anything is working in the tab, or, for files, in any tab on
  the same folder.

Files go first, being the half that can be undone. If the agent then refuses,
the conversation is intact and the message says one half worked.

## Consequences

- **Only in a git repository.** Elsewhere the conversation can still go back.
- **Not covered:** ignored files, nested repositories and submodules, and
  untracked files over 10 MB. `.env` is safe from a restore, and is not
  brought back by one.
- **An untracked secret that is not ignored is copied into `.git`** as a loose
  object until it is collected. It never leaves the machine: nothing refers
  to it, so nothing pushes it.
- **Line endings are git's.** With `core.autocrlf` on, the default of Git for
  Windows, a restored text file gets Windows line endings, as it would from
  `git stash`.
- After restoring only the files the agent still believes in its edits. The
  dialog says so.
- An agent refuses cursors from before its last compaction. Codex has none in
  the version tested, so a Codex conversation can only start over.
- The files are the folder's, not the turn's: edits made by hand, or by
  another tab, since the prompt go back as well. The preview lists them.

## Alternatives considered

- **`git stash`.** It is the user's, it is a stack, and it changes the tree to
  take the picture.
- **Undo the edits the agent reported.** Misses everything done by a command,
  which is most of what goes wrong.
- **A shadow repository in the app's own folder.** Works outside git, and
  stores every project twice. The place to go if non-git folders matter.
