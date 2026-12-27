# ADR-0031 — Several computers at once, and one computer from another

- Status: accepted (not tried on Windows yet)
- Date: 2026-12-27
- Relates to: ADR-0029 (remote control from a phone), ADR-0030 (files and
  pages on the phone)

## Context

ADR-0029 built one phone that follows one computer. Its user has a Mac and a
Windows PC, runs agents on both, and wants two more things: both computers on
the phone, and the tabs of the PC on the Mac.

The second is the first with a different screen. What a computer needs in
order to follow another is what the phone app already has: a key of its own, a
list of computers, a link that comes back by itself, and screens for tabs,
chats, approvals and files.

## Decision

**A device follows all its computers at the same time.** One link each, one
after another in one list on the home screen, so that an approval that waits
on either is seen without choosing a computer first. The alternative, a switch
between computers, hides exactly what the user opened the app for.

**To the computer that is followed, another computer is a phone.** It pairs
the same way, is asked about the same way, may do the same short list of
things, and is removed in the same place. There is no second protocol and no
second set of permissions. The code keeps the word "phone" for whoever
follows; what the user reads says "device".

**The desktop app shows the phone app's screens, in a window of its own.**
`other-computers.html` starts the same components as the phone app, without
the camera. The tabs of another computer do not go among this computer's own
tabs: those have a terminal, files to edit, settings and git, none of which a
follower gets, and every use case would have to ask where its tab lives.

**A computer is paired by copying the code**, because it has nothing to scan
with. It is the text of the QR code: used once, gone after five minutes, and
the other computer still asks before it lets anyone in.

## How it is put together

| Part | Where | What it does |
|---|---|---|
| The follower's end of the link | `src-tauri/remote-link` (`following`, `session`, `memory`) | One endpoint, one session per computer, the list of computers |
| The same for a window | `src-tauri/remote-view` | Tauri commands and events, and `page://` (ADR-0030) |
| All computers on screen | `mobile/src/fleet.ts` | A `Follower` for each, with its own state and unanswered commands |
| The window | `src-tauri/src/other_computers.rs` | Opens it, and ends the links when it closes |

Three choices in there are worth knowing:

- **A computer that follows uses another key than when it is followed**, in a
  folder of its own. Two ends with one key take each other's connections. It
  also means that two computers that follow each other never dial each other
  from the same two endpoints, which is what iroh loses replies over on
  Windows (#4708).
- **The links live as long as the window.** Following costs nothing until it
  is opened. The price is that nothing is heard from the other computer while
  it is closed.
- **The list of one computer is still read**, so a phone paired before this
  does not have to pair again.

## Consequences

- No new dependency, and one new crate, `remote-view`. The phone app's Rust
  half is now little more than the list of its plugins.
- The desktop's bundle has a second page of about 34 kB, which is loaded only
  when the window is opened.
- `src-tauri` has a page that comes from `mobile/src`, so a change to the
  phone's screens is a change to the desktop app.
- **HTML pages are shown only where Tauri keeps its key from them.** That is
  so on macOS and iOS. On Windows it gives the key to every frame, and on
  Android to pages like these, so there a page is handed to another app
  instead. `MAY_BE_SHOWN` in `remote-view/src/pages.rs` decides.
- Both computers need a version of Mota with this in it, and remote control
  has to be on in the one that is followed.
- The follower gets no terminal and cannot open a project or start a chat on
  the other computer, as on the phone.

## Alternatives considered

- **Tabs of another computer among one's own.** What it should perhaps become,
  but it touches every use case for something that has not been used yet.
- **Following in the background, with a mark on the main window** when another
  computer waits. Worth adding if the window turns out to be closed most of
  the time.
- **Remote desktop.** Exists and shows everything, but it is slow over a
  relay, and is a screen of another computer rather than its agents.
