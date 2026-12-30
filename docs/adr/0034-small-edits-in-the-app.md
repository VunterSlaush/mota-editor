# ADR-0034 — Small edits happen in the app

- Status: accepted; supersedes ADR-0016's "clicking a file leaves the app", and
  ADR-0019's "read-only", "every other kind still leaves" and "no generic
  `read_file`"
- Date: 2026-12-29
- Relates to: ADR-0001 (lightweight is the product), ADR-0030 (files and pages
  on the phone), ADR-0029 (remote control from a phone)

## Context

ADR-0016 and ADR-0019 kept an editor out: this app drives agents, and the
editor you already have is better at being one. Both hold for writing code. They
do not hold for the change that is one word long. A wrong value in a `.env`, a
sentence in a README, a line the agent nearly got right: today that means
leaving for another app, or spending a prompt on it.

What was turned down was a second product, with tabs, highlighting and
language servers. What is missing is a text box with a save button.

## Decision

**A text box, and no more.** `FileModal` shows one file at a time in the modal
markdown already had. No highlighting, no line numbers, no file tabs, and no new
dependency. It does the two things without which code cannot be typed at all:
Tab indents the way the file does, and Enter keeps the indent. The default app
stays one click away, in the window and in the row's menu.

**The name decides where a click goes** (`opensIn` in `entities/fileTree.ts`):

| Kind | Opens |
|---|---|
| Markdown | here as a page, with the text behind a button |
| Pictures, HTML | in the system's own app: they are there to be looked at |
| Everything else | here as text |

A file that turns out not to be text (a zero byte, not UTF-8, over 2 MiB) goes
to the system instead, so a PDF still opens as a PDF. The same rule now covers
the files named in the chat and in Source control.

**A save never writes over something newer without asking.** An agent is usually
at work in the same folder. Reading gives the text and a hash of it; saving
gives the hash back, and the disk is compared with it first. When they differ
nothing is written, and the window offers the two ways on. A hash and not the
date: switching branches and back changes every date and no file. Between the
comparison and the write there is a moment left in which an agent could write;
closing it would take a lock that no agent asks for.

**The file is written into, not replaced.** Writing a new file and renaming it
over the old one is safer against a power cut, and is what the app's own files
get. It would also take away the file's permissions, turn a link into a copy,
and write to a file marked read-only. Those are the project's, not ours.

**Line endings come back as they were.** A text box knows one kind. The file's
usual one is put back on saving, so a mixed file comes back with one kind.

**Nothing is lost by closing.** Escape, a click beside the window and quitting
ask first when there are unsaved changes. The window belongs to the shell and
not to a tab, because a phone can switch or close tabs while somebody types.

**Two commands that reach any text file in the project.** `read_project_text`
and `write_project_text` replace `read_project_markdown`. Both go through
`confine_to_project`, so a link or a `..` in a hostile repository leads nowhere.
Only the window can call them: a phone's commands are a list of their own
(ADR-0029), and this is not on it.

## Consequences

- Clicking a `.ts` file no longer opens the editor you have. It is one click
  further, on the button or in the menu. If that turns out to be the wrong way
  round for some, a setting for it is a line in `opensIn`.
- The app can now lose somebody's work, which is why it asks in three places.
- A long file has no search of its own in the window yet.

## Alternatives considered

- **CodeMirror or Monaco.** Highlighting, search and line numbers, for between
  a hundred kilobytes and several megabytes and a dependency to keep current.
  Worth asking again when people do more here than small changes.
- **An "Edit" item in the menu, and clicks as they were.** Nobody would find it.
- **Saving while typing.** The agent reads the same files: it would see every
  half-typed word.
