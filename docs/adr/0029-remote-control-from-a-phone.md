# ADR-0029 — Remote control from a phone

- Status: accepted (step 1 passed on iPhone, so the phone app stays on Tauri)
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
plugin.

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
keeps a list of computers, so one phone can serve a Mac and a Windows PC.

**What a phone may do is a list, and it is short:** read tabs and chats,
send, stop, answer approvals, questions, plans and links. It gets no
terminal, no settings, no MCP headers, and cannot change a tab's permission
level. Remote control is off until it is turned on, says so on screen while
it is on, and a phone can be removed at any time.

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

Staying awake is a port with one adapter per system: `caffeinate` on macOS,
`SetThreadExecutionState` on Windows, `systemd-inhibit` on Linux. None of
them outlasts a closed lid.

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
2. **The computer's side.** `RemoteView`, the command list, pairing, and a
   panel with the QR code and the paired phones. Tested with a fake link.
   Checked on Windows with the window minimised for ten minutes.
3. **The phone app.** Tabs, live chat, send and stop, then approvals,
   questions and plans.
4. **Links that fail.** Every row of the table above, each with a test.
5. **Later.** Notifications while the phone app is closed, pictures from the
   phone, other users.

## Consequences

- iroh is by far the largest dependency Mota has taken: about 6 MB on an
  8 MB app. It buys the encryption, the reconnecting and the reaching of a
  computer behind a router, each of which would otherwise be ours to write.
- iroh's free relays promise no uptime, limit speed, and officially support
  only the latest release, so iroh has to be kept current. They see IP
  addresses, times and amounts, never contents. Shared relays are $19 a
  month and the relay is open source, if that stops being enough.
- A hidden window may be slowed by the system, and the core runs in one.
  Tauri can turn that off on macOS (`background_throttling`) and cannot on
  Windows or Linux, where it needs a workaround.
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
