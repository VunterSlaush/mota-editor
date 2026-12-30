# ADR-0029 — Remote control from a phone

- Status: accepted (steps 1 to 3 built; step 1 passed on iPhone, so the phone
  app stays on Tauri)
- Date: 2026-12-26
- Relates to: ADR-0001 (Tauri, and lightweight as the product), ADR-0003
  (Clean Architecture layout), ADR-0004 (modes and permissions), ADR-0015
  (quitting and coming back)

## Context

Agents run for minutes, and the user wants to follow and answer them away
from the desk: see the tabs of a computer, read a chat as it happens, send a
prompt, stop a turn, answer an approval. From iPhone and Android, to Mota on
macOS, Windows or Linux, for one user to begin with.

The app is ready for it in one way and not in another. All tab state is in
one `Store`, and what a phone would do is already a use case that takes a
tab id (`SendPrompt`, `CancelTurn`, `RespondPermission`, `RespondQuestion`,
`RespondLink`). But nothing in the app listens on the network today, and
whoever can send a prompt can run code on the computer.

## Decision

**The phone is a second view of the same tabs.** It never owns a session. A
use case, `RemoteControl`, turns `AppState` into a `RemoteView` and phone
commands into calls to the existing use cases. The rest of the core does not
know a phone exists.

**The phone app is a second Tauri app, in `mobile/`.** One codebase for both
platforms, in the language and framework this repo already uses. It reuses
the core's types and the chat components. The QR scanner is Tauri's own
plugin, and so is `opener`, which hands a link to the phone's browser:
without it a webview can only navigate itself away. Only our own command
calls it, and only for web and mail addresses.

**The two are connected by iroh.** Each end has a key, and is found by that
key wherever it is: directly when the network allows it, through a relay
when it does not. The connection is encrypted end to end and each side has
proved its key before a byte of ours is read, so there is no encryption of
our own to get wrong. The code both ends need is one crate,
`src-tauri/remote-link`.

**A phone is paired with a key, not with a link.** The QR code holds the
computer's key, a one-time secret, and where it can be reached now. It works
once and expires after five minutes, and the computer asks before accepting
the phone. From then on the phone's own key is what lets it in. A phone
follows every computer it is paired with, and so can another computer
(ADR-0031).

**What a phone may do is a list, and it is short:** read tabs and chats, send,
stop, take back a prompt that waits in the queue, start a new chat in a tab,
open a folder in a new one, answer approvals, questions, plans and links, and
look through the project's files and the computer's folders (ADR-0030). It gets
no terminal, no settings, no MCP headers, and cannot change a tab's permission
level. Remote control is off until it is turned on, says so on screen while it
is on, and a phone can be removed at any time.

## How it is put together

| Part | Where | What it decides |
|---|---|---|
| What the two ends say | `src/core/entities/remote.ts` | The wire format. The phone app imports it. |
| What a phone sees | `usecases/remoteView.ts` | Tabs in the computer's order, chats without tool output, and the prompts queued behind the turn |
| What a phone may do | `usecases/phoneCommand.ts` | Each command is checked against live state, and refused with a reason |
| What a phone may look at | `usecases/phoneQuestion.ts` | Files of the project, and those the agent pointed to (ADR-0030); the commands of a tab; the names of folders |
| One connected phone | `usecases/phoneSession.ts` | What it has been told, and what comes next |
| Who is connected | `usecases/remoteControl.ts` | On and off, pairing, a command carried out once |
| The network | `src-tauri/src/remote_session.rs` | Passes messages on unread, keeps the key and the list of phones |

Eight choices in there are worth knowing:

- **Updates follow the link, not a clock.** The next one is sent when the
  one before was taken, and holds everything that changed since. A slow link
  gets fewer, larger updates, and a window the system has slowed down is not
  waiting on a timer.
- **An approval carries the work it guards**: the command's text or the
  file's changes, as on the computer. A title is not enough to say yes to.
- **"Cannot change the permission level" is enforced in three places**: the
  options that end all questions are not sent to a phone, are refused if it
  asks for one anyway, and a slash command set up to change the level is
  refused, also as a step of a sequence.
- **A phone that wakes up asks for its chat again.** The answer shows whether
  the link survived, which silence cannot.
- **A file travels ahead of its prompt**, as a command of its own, and the
  prompt names it. It is on its way while the user still types, and is sent
  again by itself when the link breaks. The computer writes it to the temp
  folder, where pasted images go too, so agents get a path as always. The
  phone shrinks pictures first, and 10 MB is the limit.
- **A new chat is the prompt `/clear`**, not a command of its own. It keeps the
  tab's settings, where the button on the computer goes back to the defaults:
  those may include a permission level the tab does not have.
- **The computer says what it can be asked**, so that a newer phone does not
  offer what an older computer would ignore.
- **A development build keeps its own key**, because it may run beside the
  installed app and two ends with one key take each other's phones.

## When the link fails

There is no link to renew: the key outlives every address. What is left:

| What happened | The computer | The phone |
|---|---|---|
| Either side changes network | iroh finds a new path | nothing, or "Reconnecting" |
| Network gone for longer | keeps listening | retries, waiting longer each time, then catches up |
| Computer idle | held awake while remote control is on | — |
| Computer asleep, or app closed | is back when it is back | "Offline", and since when |
| Relays unreachable | says so | same network still works if it has connected before |

The agent keeps working throughout, and an approval waits. Every command
carries an id that the computer remembers, so one sent twice runs once. On
reconnecting, the phone gets a fresh snapshot rather than a replay.

`src-tauri/src/stay_awake.rs` holds the computer awake, with what each system
has for it: `caffeinate` on macOS, `SetThreadExecutionState` on Windows,
`systemd-inhibit` on Linux. The screen still goes dark, none of them outlasts a
closed lid, and all of them end with Mota, also when it crashes. On Windows and
Linux this is still to be tried.

## Steps

Each ends with something that can be tried.

1. **Proof.** A bare phone app that scans a code, connects, survives a
   change of network, and keeps the text box above the keyboard. iPhone
   first, then Android. If typing is not good enough in a webview, stop and
   choose Expo instead. The computer's end is an example program, so Mota
   itself does not change yet.

   On an iPhone, 2026-12-27: paired by scanning, 41 to 50 ms directly and
   210 to 330 ms through a relay, went from one to the other by itself, and
   came back after a break without a new code. Typing was judged good.
   Android is still to be tried.
2. **The computer's side.** Built: the view, the command list, pairing, and a
   panel with the QR code and the paired phones. Still to do: check it on
   Windows with the window minimised for ten minutes.
3. **The phone app.** Built: tabs, live chat, send and stop, approvals,
   questions, plans, links, pictures or files with a prompt, opening the
   project's files, new chats, new tabs, new folders, and a menu of commands
   (`/`) and files (`@`). A link opens in the phone's browser, unless its page
   is on the computer or its sign-in ends there (`localhost`): that one can
   only be declined.
4. **Links that fail.** Every row of the table above, each with a test.
5. **Notifications while the phone app is closed.** Built, through another app:
   ADR-0032.
6. **Later.** Other users.

## Consequences

- iroh is by far the largest dependency Mota has taken: about 6 MB on an
  8 MB app. It buys the encryption, the reconnecting and the reaching of a
  computer behind a router, each of which would otherwise be ours to write.
- iroh's free relays promise no uptime, limit speed, and officially support
  only the latest release, so iroh has to be kept current. They see IP
  addresses, times and amounts, never contents. Shared relays are $19 a
  month and the relay is open source, if that stops being enough.
- A hidden window may be slowed by the system, and the core runs in one.
  macOS freezes it after about five minutes, so that is turned off for the
  main window (`background_throttling`, macOS 14 and later). Tauri cannot do
  so on Windows or Linux, where it needs a workaround.
- iroh has an open Windows bug (#4708) that loses replies when two endpoints
  dial each other. Only the phone dials here. Turning off segmentation
  offload is the way round it if it ever shows.
- The iPhone app is built on a Mac. With a free Apple account it has to be
  reinstalled every seven days. `mobile/scripts/install-on-iphone.sh` does
  that without `tauri ios build`, which insists on Apple's simulator.
- Both apps are on Tauri 2.13 and move together, because they share its
  JavaScript half and its command line tool. 2.11 cannot open an app on
  iOS 27 at all.
- Without a push service the phone learns nothing while its app is closed.

## Alternatives considered

- **ngrok.** Adds almost nothing to the app, but it is a program to install
  and sign in to on every computer, on a public address, with a monthly
  quota (1 GB free), one free address for however many computers, and the
  encryption left to us. The fallback if iroh fails step 1.
- **Tailscale.** Private and solid, but an account and another app on every
  device.
- **A web page instead of an app.** Quicker, but it is not what was asked
  for, and whoever serves the page could change the code that keeps the
  chat private.
- **Swift and Kotlin.** The best result on each phone, for twice the work
  and none of this repo's code.
- **Expo (React Native).** Real native controls and easier notifications,
  but a second toolchain. The fallback if typing fails step 1.
- **Happy, the open-source phone client.** Does this already, for sessions
  it starts itself. It cannot show Mota's tabs.
